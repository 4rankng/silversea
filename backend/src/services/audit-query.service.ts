import { Role } from '@tingting/shared';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { db } from '../db';
import * as s from '../db/schema';
import { ApiError } from '../errors';

interface AuditQueryParams {
  page: number;
  limit: number;
  category?: string;
  search?: string;
  sortBy?: AuditLogSortKey;
  sortDir?: 'asc' | 'desc';
  viewer: {
    userId: number;
    role: Role;
  };
}

// Server-side sort keys for the audit log table — one per data column (STT is
// a row index). userName re-uses the coalesce expression the select projects;
// NULLs last in both directions comes from the wrapper at the orderBy site.
export const AUDIT_LOG_SORT_KEYS = ['timestamp', 'userName', 'message'] as const;
export type AuditLogSortKey = (typeof AUDIT_LOG_SORT_KEYS)[number];

const AUDIT_USER_NAME_SQL = sql<string | null>`coalesce(${s.auditLogs.actorName}, ${s.users.fullName}, ${s.users.username})`;

const AUDIT_SORT_SQL: Record<AuditLogSortKey, SQL> = {
  timestamp: sql`${s.auditLogs.timestamp}`,
  userName: AUDIT_USER_NAME_SQL,
  message: sql`${s.auditLogs.message}`,
};

type AuditCategory = 'trip' | 'config' | 'finance' | 'auth' | 'penalty';

const AUDIT_VIEWER_ROLES = new Set([Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT]);

const FINANCE_EXPLICIT_EVENTS = [
  'PAYMENT_RECEIVED',
  'ADJUSTMENT_CREATED',
  'DRIVER_SALARY_RECORDED',
  'PROFIT_DISTRIBUTED',
  'TRIP_EXPENSE_APPROVED',
  'TRIP_EXPENSE_REJECTED',
  // SIL-888 — the accountant's inline Số tiền / Số HĐ edit on the Chi phí Ops
  // board writes EXPENSE_ACCOUNTING_UPDATED (and its reject twin) with the
  // hydrated before/after — QA saw the edit succeed and the audit feed stay
  // silent because no domain arm listed the domain.
  'EXPENSE_ACCOUNTING_UPDATED',
  'EXPENSE_ACCOUNTING_REJECTED',
];

const AUTH_EVENTS = [
  'USER_LOGIN',
  'USER_LOGOUT',
  'LOGIN_FAILED',
  'ACCESS_DENIED',
];

const PENALTY_EVENTS = [
  'PENALTY_CREATED',
  'PENALTY_CANCELED',
];

const FINANCE_ENTITY_TYPES = [
  'finance',
  'payments',
  'payment_receipt',
  'payment-receipt',
  'adjustments',
  'expenses',
  'trip-expenses',
  'salary',
  'salary-periods',
  'debt',
  'payables',
  'advances',
  'settlements',
  'advance-settlements',
  'billing_document',
  'billing-documents',
  'debt_offset',
  'credit_override',
  'customer-email-logs',
  // SIL-1012 — the deposit-tracker domain (màn cược): the KT amount edit
  // writes DEPOSIT_TRACKER_UPDATED with entity 'deposit_refund_tracker', and
  // the request-level audit row for PATCH /api/accounting/deposits/:id/dates
  // lands as entity 'accounting' (extractAuditEntityType keeps the first path
  // segment). Neither matched ANY domain arm, so the accountant feed and its
  // search dropped the row the moment it was written — 0 matches on a message
  // the DB provably holds. Accounting-domain writes are the accountant's own
  // ledger: they group under the finance tab.
  'deposit_refund_tracker',
  'accounting',
  // SIL-888 — the expense-accounting domain: the service row rides entity
  // 'expense_accounting_source' and the request-level row (POST
  // /api/expense-accounting/entries/:kind/:id/update) rides entity
  // 'expense-accounting' — neither matched ANY arm, so the accountant feed
  // dropped exactly the rows that name WHO moved the amount/invoice.
  'expense_accounting_source',
  'expense-accounting',
];

const FINANCE_PATH_PREFIXES = [
  '/api/finance',
  '/api/payments',
  '/api/adjustments',
  '/api/debt',
  '/api/payables',
  '/api/expenses',
  '/api/advances',
  '/api/settlements',
  '/api/admin/advance-settlements',
  '/api/salary',
  '/api/salary-periods',
  '/api/reports/receivables',
  '/api/reports/payables',
  '/api/reports/statement',
  '/api/reports/supplier-statement',
  // SIL-1012 — the request-level audit rows carry the request path in the
  // payload; without this prefix the deposits PATCH row (path
  // /api/accounting/deposits/:id/dates) stayed outside the finance domain
  // even with its entity listed.
  '/api/accounting',
  // SIL-888 — same arm for the expense-accounting request-level rows: path
  // /api/expense-accounting/... never matched '/api/expenses' ('expenses' ≠
  // 'expense-accounting'), so the middleware row stayed outside the domain.
  '/api/expense-accounting',
];

// SIL-851 — lot-domain audit rows (shipments + the CUS workspace writes on a
// lot: chứng từ, container lines, custody, khóa lô) are accounting-visible
// domain: kế toán owns the lot money state and must see WHO changed WHAT on a
// teammate's edit (old→new). The lot domain groups under the 'trip' category
// ('Chuyến đi' — the operational freight tab); matchesKnownCategory('config')
// excludes it so the category tabs stay a partition (QA round 5: both tabs
// showed 0 because SHIPMENT_UPDATED matched no category arm at all).
const SHIPMENT_AUDIT_ENTITY_TYPES = ['shipments', 'shipment'];

const SHIPMENT_AUDIT_PATH_PREFIXES = [
  '/api/shipments/',
  '/api/cus-workspace/',
];

function eventSql(event: string): SQL {
  return sql`${s.auditLogs.payload}->>'event' = ${event}`;
}

function entityTypeSql(entityType: string): SQL {
  return sql`${s.auditLogs.entityType} = ${entityType}`;
}

function pathPrefixSql(prefix: string): SQL {
  return sql`${s.auditLogs.payload}->>'path' LIKE ${`${prefix}%`}`;
}

function buildOrCondition(parts: SQL[]): SQL {
  return sql`(${sql.join(parts, sql` OR `)})`;
}

function financeDomainCondition(): SQL {
  const predicates: SQL[] = [];
  for (const event of FINANCE_EXPLICIT_EVENTS) predicates.push(eventSql(event));
  for (const entityType of FINANCE_ENTITY_TYPES) predicates.push(entityTypeSql(entityType));
  for (const prefix of FINANCE_PATH_PREFIXES) predicates.push(pathPrefixSql(prefix));
  return buildOrCondition(predicates);
}

function shipmentDomainCondition(): SQL {
  const predicates: SQL[] = [];
  for (const entityType of SHIPMENT_AUDIT_ENTITY_TYPES) predicates.push(entityTypeSql(entityType));
  for (const prefix of SHIPMENT_AUDIT_PATH_PREFIXES) predicates.push(pathPrefixSql(prefix));
  return buildOrCondition(predicates);
}

/** JS mirror of shipmentDomainCondition() for the response mapper: the same
 * row split decides accountant redaction, so both must never drift (SIL-851). */
function isShipmentLotDomainRow(entityType: string | null, path: string): boolean {
  if (entityType !== null && SHIPMENT_AUDIT_ENTITY_TYPES.includes(entityType)) return true;
  return SHIPMENT_AUDIT_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

// SIL-1012 + SIL-888 — rows keep their FULL payload for the accountant (the
// same ruling shape as SIL-851's lot-domain exception): the service row
// stores the edit as payload.before/after and the request-level row rides
// the request path — redacting them down to the event envelope would hide
// exactly the old→new the feed exists to name. SIL-1012 added the
// deposit-tracker domain (màn cược); SIL-888 adds the expense-accounting
// domain (the inline Số tiền / Số HĐ edit on the Chi phí Ops board stores
// the hydrated before/after sources).
const ACCOUNTANT_FULL_PAYLOAD_ENTITY_TYPES = ['deposit_refund_tracker', 'expense_accounting_source'];
const ACCOUNTANT_FULL_PAYLOAD_PATH_PREFIXES = ['/api/accounting/deposits', '/api/expense-accounting'];

function isAccountantFullPayloadDomainRow(entityType: string | null, path: string): boolean {
  if (entityType !== null && ACCOUNTANT_FULL_PAYLOAD_ENTITY_TYPES.includes(entityType)) return true;
  return ACCOUNTANT_FULL_PAYLOAD_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function accountantAssignmentCondition(userId: number): SQL {
  const directCustomerId = sql`coalesce(
    ${s.auditLogs.payload}#>>'{body,customerId}',
    ${s.auditLogs.payload}#>>'{body,customer_id}',
    case
      when ${s.auditLogs.payload}#>>'{body,entityType}' = 'CUSTOMER'
      then ${s.auditLogs.payload}#>>'{body,entityId}'
      else null
    end
  )`;
  const directTripId = sql`coalesce(
    ${s.auditLogs.payload}#>>'{body,tripId}',
    ${s.auditLogs.payload}#>>'{body,trip_id}'
  )`;
  const path = sql`coalesce(${s.auditLogs.payload}->>'path', '')`;
  const isPaymentReceiptPath = sql`(
    ${path} like '/api/payments/receive%'
    or ${path} like '/api/payments/receipts/%'
  )`;
  const isBillingDocumentPath = sql`${path} like '/api/finance/billing-documents%'`;
  const isDebtOffsetPath = sql`${path} like '/api/finance/debt-offsets%'`;
  const isCreditOverridePath = sql`${path} like '/api/finance/credit-overrides%'`;
  const matchesDirectCustomer = sql`exists (
    select 1
    from ${s.userCustomerLinks} assigned_customer
    where assigned_customer.user_id = ${userId}
      and assigned_customer.customer_id::text = ${directCustomerId}
  )`;
  const matchesDirectTrip = sql`exists (
    select 1
    from ${s.trips} scoped_trip
    inner join ${s.userCustomerLinks} assigned_trip_customer
      on assigned_trip_customer.customer_id = scoped_trip.customer_id
    where assigned_trip_customer.user_id = ${userId}
      and scoped_trip.id::text = ${directTripId}
  )`;
  const matchesTripEntity = sql`exists (
    select 1
    from ${s.trips} scoped_entity_trip
    inner join ${s.userCustomerLinks} assigned_entity_customer
      on assigned_entity_customer.customer_id = scoped_entity_trip.customer_id
    where assigned_entity_customer.user_id = ${userId}
      and scoped_entity_trip.id = ${s.auditLogs.entityId}
      and ${s.auditLogs.entityType} in ('trips', 'trip')
  )`;
  const matchesTripExpenseEntity = sql`exists (
    select 1
    from ${s.tripExpenses} scoped_expense
    inner join ${s.trips} scoped_expense_trip on scoped_expense_trip.id = scoped_expense.trip_id
    inner join ${s.userCustomerLinks} assigned_expense_customer
      on assigned_expense_customer.customer_id = scoped_expense_trip.customer_id
    where assigned_expense_customer.user_id = ${userId}
      and scoped_expense.id = ${s.auditLogs.entityId}
      and ${s.auditLogs.entityType} in ('trip-expenses', 'forwarder-expenses')
  )`;
  const matchesPaymentReceipt = sql`exists (
    select 1
    from ${s.paymentReceipts} scoped_receipt
    inner join ${s.userCustomerLinks} assigned_receipt_customer
      on assigned_receipt_customer.customer_id = scoped_receipt.customer_id
    where assigned_receipt_customer.user_id = ${userId}
      and scoped_receipt.id = ${s.auditLogs.entityId}
      and (
        ${s.auditLogs.entityType} in ('payments', 'payment_receipt', 'payment-receipt')
        or ${isPaymentReceiptPath}
      )
  )`;
  const matchesBillingDocument = sql`exists (
    select 1
    from ${s.billingDocuments} scoped_document
    inner join ${s.userCustomerLinks} assigned_document_customer
      on assigned_document_customer.customer_id = scoped_document.entity_id
    where assigned_document_customer.user_id = ${userId}
      and scoped_document.id = ${s.auditLogs.entityId}
      and scoped_document.entity_type = 'CUSTOMER'
      and (
        ${s.auditLogs.entityType} in ('billing_document', 'billing-documents', 'finance')
        or ${isBillingDocumentPath}
      )
  )`;
  const matchesDebtOffset = sql`exists (
    select 1
    from ${s.debtOffsets} scoped_offset
    inner join ${s.userCustomerLinks} assigned_offset_customer
      on assigned_offset_customer.customer_id = scoped_offset.customer_id
    where assigned_offset_customer.user_id = ${userId}
      and scoped_offset.id = ${s.auditLogs.entityId}
      and (
        ${s.auditLogs.entityType} in ('debt_offset', 'debt-offsets')
        or ${isDebtOffsetPath}
      )
  )`;
  const matchesCreditOverride = sql`exists (
    select 1
    from ${s.creditOverrideRequests} scoped_override
    inner join ${s.userCustomerLinks} assigned_override_customer
      on assigned_override_customer.customer_id = scoped_override.customer_id
    where assigned_override_customer.user_id = ${userId}
      and scoped_override.id = ${s.auditLogs.entityId}
      and (
        ${s.auditLogs.entityType} in ('credit_override', 'credit-overrides')
        or ${isCreditOverridePath}
      )
  )`;
  const isCustomerBoundFinanceRow = sql`(
    ${directCustomerId} is not null
    or ${directTripId} is not null
    or ${s.auditLogs.entityType} in (
      'trips',
      'trip',
      'trip-expenses',
      'forwarder-expenses',
      'payments',
      'payment_receipt',
      'payment-receipt',
      'billing_document',
      'billing-documents',
      'debt_offset',
      'debt-offsets',
      'credit_override',
      'credit-overrides',
      'customer-email-logs'
    )
    or ${isPaymentReceiptPath}
    or ${isBillingDocumentPath}
    or ${isDebtOffsetPath}
    or ${isCreditOverridePath}
  )`;

  return sql`(
    not ${isCustomerBoundFinanceRow}
    or ${matchesDirectCustomer}
    or ${matchesDirectTrip}
    or ${matchesTripEntity}
    or ${matchesTripExpenseEntity}
    or ${matchesPaymentReceipt}
    or ${matchesBillingDocument}
    or ${matchesDebtOffset}
    or ${matchesCreditOverride}
  )`;
}

function matchesKnownCategory(category: string): SQL {
  if (category === 'trip') {
    // Lot-domain rows (SHIPMENT_UPDATED on a lot, CUS-workspace writes) group
    // under 'Chuyến đi' — the operational freight tab — not 'config'; the JS
    // mapper classifyAuditCategory() must keep mirroring this split.
    return sql`(${s.auditLogs.payload}->>'event' LIKE 'TRIP_%' OR ${s.auditLogs.payload}->>'event' = 'STATUS_CHANGED' OR ${shipmentDomainCondition()})`;
  }
  if (category === 'finance') {
    return financeDomainCondition();
  }
  if (category === 'penalty') {
    return sql`${s.auditLogs.payload}->>'event' IN ('PENALTY_CREATED', 'PENALTY_CANCELED')`;
  }
  if (category === 'auth') {
    return sql`${s.auditLogs.payload}->>'event' IN ('USER_LOGIN', 'USER_LOGOUT', 'LOGIN_FAILED', 'ACCESS_DENIED')`;
  }
  if (category === 'config') {
    return sql`(${s.auditLogs.payload}->>'event' IN ('ENTITY_CREATED', 'ENTITY_UPDATED', 'ENTITY_DELETED') AND NOT ${financeDomainCondition()} AND NOT ${shipmentDomainCondition()})`;
  }
  return sql`FALSE`;
}

function extractTopLevelString(payload: Record<string, unknown> | null | undefined, key: string): string | undefined {
  if (!payload || typeof payload[key] !== 'string') return undefined;
  const value = payload[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function extractTopLevelNumber(payload: Record<string, unknown> | null | undefined, key: string): number | undefined {
  if (!payload || typeof payload[key] !== 'number') return undefined;
  return payload[key] as number;
}

function extractTopLevelBoolean(payload: Record<string, unknown> | null | undefined, key: string): boolean | undefined {
  if (!payload || typeof payload[key] !== 'boolean') return undefined;
  return payload[key] as boolean;
}

/** The bill/ticket code a row belongs to, when the payload itself names one
 *  (request-level rows carry it in the sanitized body). Rows whose bill lives
 *  only on the deposit tracker resolve it through the select join instead. */
function extractBillNumber(payload: Record<string, unknown> | null | undefined): string | null {
  const direct = extractTopLevelString(payload, 'billNumber');
  if (direct) return direct;
  const body = payload?.['body'];
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    return extractTopLevelString(body as Record<string, unknown>, 'billNumber') ?? null;
  }
  return null;
}

function redactPayloadForAccountant(payload: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  return {
    event: extractTopLevelString(payload, 'event'),
    statusCode: extractTopLevelNumber(payload, 'statusCode'),
    outcome: extractTopLevelString(payload, 'outcome'),
    failed: extractTopLevelBoolean(payload, 'failed'),
    idempotencyKeyPresent: extractTopLevelBoolean(payload, 'idempotencyKeyPresent'),
  };
}

function classifyAuditCategory(row: {
  action: string;
  entityType: string | null;
  path: string;
}): AuditCategory {
  if (FINANCE_EXPLICIT_EVENTS.includes(row.action)) return 'finance';
  if (PENALTY_EVENTS.includes(row.action)) return 'penalty';
  if (AUTH_EVENTS.includes(row.action)) return 'auth';
  if (row.action.startsWith('TRIP_') || row.action === 'STATUS_CHANGED') return 'trip';
  // Mirror of matchesKnownCategory('trip'): the lot domain groups under
  // 'Chuyến đi'. Must stay ahead of the finance entityType/path check so the
  // tab filters and the row badges can never disagree (SIL-851 QA round 5).
  if (isShipmentLotDomainRow(row.entityType, row.path)) return 'trip';
  if ((row.entityType && FINANCE_ENTITY_TYPES.includes(row.entityType)) || FINANCE_PATH_PREFIXES.some((prefix) => row.path.startsWith(prefix))) {
    return 'finance';
  }
  return 'config';
}

function assertViewer(viewer: AuditQueryParams['viewer']) {
  if (!AUDIT_VIEWER_ROLES.has(viewer.role)) {
    throw new ApiError(403, 'Vai trò không được xem nhật ký người dùng');
  }
}

export async function queryAuditLogs(params: AuditQueryParams) {
  const { page, limit, category, search, sortBy, sortDir, viewer } = params;
  assertViewer(viewer);

  const conditions: SQL[] = [
    sql`coalesce(${s.auditLogs.payload}->>'event', '') != 'ACCESS_DENIED'`,
  ];

  if (category) {
    conditions.push(matchesKnownCategory(category));
  }

  if (viewer.role === Role.ACCOUNTANT) {
    // SIL-851 — the accountant sees the finance domain AND the lot domain:
    // a teammate's lot edit (SHIPMENT_UPDATED with field old→new) was being
    // filtered out before search ever ran, so /audit-logs searches returned 0.
    // Lot-domain rows pass UNCONDITIONALLY — the accountant's lot surfaces
    // (chot-debit board) are not customer-link scoped, and a PUT body often
    // carries customerId that would otherwise trip the finance assignment
    // check; finance rows keep their assignment scoping untouched.
    conditions.push(sql`(${shipmentDomainCondition()} OR (${financeDomainCondition()} AND ${accountantAssignmentCondition(viewer.userId)}))`);
  }

  if (search && search.trim()) {
    const searchPattern = `%${search.trim()}%`;
    // SIL-1012 — the bill number of a deposit edit lives ONLY on the tracker
    // row (the audit row stores before/after), so a bill search needs this
    // join. It is a per-row PK lookup, placed BEFORE the payload arm so
    // `payload::text ILIKE` (a full detoast per row) is reached only when no
    // cheaper arm matched. The payload arm itself stays LAST and unchanged —
    // SIL-851's old→new-value search lives inside payload.changes.
    const matchesDepositTrackerBill = sql`exists (
      select 1 from ${s.depositRefundTrackers} bill_tracker
      where bill_tracker.id = ${s.auditLogs.entityId}
        and ${s.auditLogs.entityType} = 'deposit_refund_tracker'
        and bill_tracker.bill_number ILIKE ${searchPattern}
    )`;
    // SIL-1012 — the payload arm reads the WHOLE stored JSON (it used to read
    // only payload.changes), so a search can reach the request-level fields —
    // the bill number of a deposit row lives in payload.body.billNumber, and
    // QA searching it got 0 matches while the row sat in the DB.
    conditions.push(sql`(${s.users.fullName} ILIKE ${searchPattern} OR ${s.users.username} ILIKE ${searchPattern} OR ${s.auditLogs.message} ILIKE ${searchPattern} OR ${s.auditLogs.payload}->>'event' ILIKE ${searchPattern} OR ${matchesDepositTrackerBill} OR coalesce(${s.auditLogs.payload}::text, '') ILIKE ${searchPattern})`);
  }

  const items = await db.select({
    id: s.auditLogs.id,
    timestamp: s.auditLogs.timestamp,
    userId: s.auditLogs.userId,
    userName: AUDIT_USER_NAME_SQL,
    username: s.users.username,
    userDeletedAt: s.users.deletedAt,
    userIdExists: s.users.id,
    message: s.auditLogs.message,
    entityType: s.auditLogs.entityType,
    payload: s.auditLogs.payload,
    ipAddress: s.auditLogs.ipAddress,
    // SIL-1012 — the bill number of a deposit edit lives on the tracker row,
    // never on the audit row: surface it so the detail drawer can name WHICH
    // bill the old→new belongs to (and QA can eye-search it).
    billNumber: s.depositRefundTrackers.billNumber,
  }).from(s.auditLogs)
    .leftJoin(s.users, eq(s.auditLogs.userId, s.users.id))
    .leftJoin(s.depositRefundTrackers, and(
      eq(s.depositRefundTrackers.id, s.auditLogs.entityId),
      entityTypeSql('deposit_refund_tracker'),
    ))
    .where(and(...conditions))
    .orderBy(...(
      sortBy
        ? [
            sql`${AUDIT_SORT_SQL[sortBy]} ${sortDir === 'desc' ? sql`desc` : sql`asc`} nulls last`,
            desc(s.auditLogs.id),
          ]
        : [desc(s.auditLogs.id)]
    ))
    .limit(limit).offset((page - 1) * limit);

  const [countRow] = await db.select({ count: sql<number>`count(*)` })
    .from(s.auditLogs)
    .leftJoin(s.users, eq(s.auditLogs.userId, s.users.id))
    .where(and(...conditions));

  return {
    items: items.map(i => {
      let displayName = i.userName || i.username || 'Người dùng';
      const isDeleted = i.userDeletedAt !== null || (i.userId !== null && i.userIdExists === null);
      if (isDeleted) {
        displayName = `${displayName} (Đã xóa)`;
      }
      const action = (typeof i.payload?.event === 'string' ? i.payload.event : '') || '';
      const path = (typeof i.payload?.path === 'string' ? i.payload.path : '') || '';
      const accountantView = viewer.role === Role.ACCOUNTANT;
      // SIL-851 — the AC names the changed field + old→new, which live in the
      // payload (`changes`, actor fields) the accountant redaction strips.
      // Lot-domain rows keep their full payload + path (SIL-1012 adds the
      // deposit-tracker rows, whose old→new is payload.before/after); finance
      // rows keep the redaction; ipAddress stays accountant-hidden in both.
      const accountantLotDomain = accountantView && isShipmentLotDomainRow(i.entityType, path);
      const accountantFullPayload = accountantLotDomain
        || (accountantView && isAccountantFullPayloadDomainRow(i.entityType, path));
      const category = classifyAuditCategory({
        action,
        entityType: i.entityType,
        path,
      });
      const visiblePayload = accountantFullPayload ? i.payload : accountantView ? redactPayloadForAccountant(i.payload) : i.payload;
      return {
        id: i.id,
        userId: i.userId,
        userName: displayName,
        action,
        category,
        method: accountantFullPayload ? (typeof i.payload?.method === 'string' ? i.payload.method : '') || '' : accountantView ? '' : (typeof i.payload?.method === 'string' ? i.payload.method : '') || '',
        path: accountantFullPayload ? path : accountantView ? '' : path,
        message: i.message,
        timestamp: i.timestamp,
        payload: visiblePayload,
        // SIL-1012 — WHICH bill the old→new belongs to: resolved from the
        // tracker row via the select join, falling back to the payload the
        // viewer may already see (request-level rows carry body.billNumber).
        billNumber: i.billNumber ?? extractBillNumber(visiblePayload),
        ipAddress: accountantView ? null : i.ipAddress,
      };
    }),
    total: Number(countRow?.count ?? 0),
    page,
    pageSize: limit,
  };
}

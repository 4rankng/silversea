/**
 * User service — CRUD operations for user management.
 * Extracted from routes/auth.ts to separate user lifecycle from auth flow.
 *
 * Driver profiles (`drivers` table) are managed alongside their linked user:
 * creating/updating/deleting a DRIVER-role user creates/upserts/soft-deletes
 * the linked `drivers` row in the same transaction. `listUsers` LEFT-JOINs the
 * driver profile so the /users page can render salary/truck inline.
 */
import bcrypt from 'bcryptjs';
import { db } from '../db';
import { foldUsersKpiCounts } from './user-kpi-counts';
import { driverDeliveryEligibility } from './driver-delivery-eligibility';
import {
  users,
  drivers,
  customers,
  shipments,
  businessUnits,
  userCustomerLinks,
  userBusinessUnitLinks,
  userShipmentLinks,
  truckDriverAssignments,
} from '../db/schema';
import { eq, isNull, sql, or, and, ne, inArray, ilike, asc, desc } from 'drizzle-orm';
import { CustomerAccountType, Role } from '@tingting/shared';
import { ApiError } from '../errors';
import { escapeLikeTerm } from '../lib/format';
import { getEnforcer } from '../casbin/enforcer';
import {
  cascadeDeleteUserLinks,
  lockActiveBusinessUnitIds,
  lockActiveCustomerIds,
  lockShipmentRows,
  lockUserRowForUpdate,
} from './application-relationship.service';
import {
  lockApplicationOwnedUniquenessSet,
  type ApplicationOwnedUniquenessLock,
} from './application-owned-uniqueness.service';

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const USER_FIELDS = {
  id: users.id, username: users.username, email: users.email, phone: users.phone,
  role: users.role, status: users.status, fullName: users.fullName, createdAt: users.createdAt,
  updatedAt: users.updatedAt,
  customerId: users.customerId,
  customerAccountType: users.customerAccountType,
  employeeCode: users.employeeCode,
};

/** User fields + the linked driver profile (LEFT JOIN). Driver-* are null when no profile row. */
export const USER_WITH_DRIVER_FIELDS = {
  ...USER_FIELDS,
  driverId: drivers.id,
  driverName: drivers.name,
  driverPhone: drivers.phone,
  // Truck pairing comes from the assignment table (drivers.assignedTruckId is
  // deprecated, read-only) — the response field stays for API compatibility.
  assignedTruckId: truckDriverAssignments.truckId,
  baseSalary: drivers.baseSalary,
  socialInsurance: drivers.socialInsurance,
  driverStatus: drivers.status,
};

/** Shared LEFT JOIN condition for linking a driver profile to a user. */
const driverJoin = () => and(eq(drivers.userId, users.id), isNull(drivers.deletedAt));
const activeTruckAssignmentJoin = () => and(
  eq(truckDriverAssignments.driverId, drivers.id),
  isNull(truckDriverAssignments.endsAt),
  eq(truckDriverAssignments.role, 'PRIMARY'),
);

/** DSP-01 — the SHARED delivery-eligibility verdict on the users wire, so the
 *  Admin panel and the dispatch plan chip can never disagree again (the QA
 *  case: Admin said "Đang liên kết" while Dispatch refused the same profile —
 *  each surface checked a partial tuple). The tuple's userId IS this row's id
 *  (the join is drivers.userId = users.id). */
function withDriverLinkVerdict<T extends {
  id: number;
  driverStatus?: string | null;
  status?: string | null;
  role?: string | null;
  deletedAt?: Date | string | null;
}>(row: T): T & { driverLinkLabel: string | null; driverLinkMessage: string | null } {
  if (row.driverStatus == null) return { ...row, driverLinkLabel: null, driverLinkMessage: null };
  const verdict = driverDeliveryEligibility(
    { deletedAt: null, status: row.driverStatus ?? null, userId: row.id },
    { deletedAt: row.deletedAt ?? null, status: row.status ?? null, role: row.role ?? '' },
  );
  return {
    ...row,
    driverLinkLabel: verdict.ok ? null : verdict.label,
    driverLinkMessage: verdict.ok ? null : verdict.message,
  };
}

/** Select a user row with its optional driver profile, scoped by an optional extra where clause. */
function selectUserWithDriver(q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0], extraWhere?: ReturnType<typeof eq> | ReturnType<typeof and>) {
  return q.select(USER_WITH_DRIVER_FIELDS)
    .from(users)
    .leftJoin(drivers, driverJoin())
    .leftJoin(truckDriverAssignments, activeTruckAssignmentJoin())
    .where(extraWhere);
}

type CustomerLinkInput = {
  customerId?: number | null;
  customerIds?: number[] | null;
  customerAccountType?: CustomerAccountType;
  businessUnitIds?: number[] | null;
  shipmentIds?: number[] | null;
  assignmentAdminOnly?: boolean;
};

function normalizeCustomerIds(input: CustomerLinkInput): number[] {
  const rawIds = input.customerIds != null
    ? input.customerIds
    : input.customerId != null
      ? [input.customerId]
      : [];
  return [...new Set(rawIds.filter((id): id is number => id != null && Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
}

function hasExplicitCustomerScopeInput(data: CustomerLinkInput): boolean {
  return data.customerIds !== undefined || data.customerId !== undefined;
}

function normalizeCustomerAccountTypeForScope(
  role: string,
  customerAccountType: (typeof users.customerAccountType.enumValues)[number] | CustomerAccountType,
  customerIds: number[],
  allowLegacyMultiEntityCompatibility: boolean,
): CustomerAccountType {
  const normalizedCustomerAccountType = customerAccountType === CustomerAccountType.AGENCY
    ? CustomerAccountType.AGENCY
    : customerAccountType === CustomerAccountType.CORPORATE_GROUP
      ? CustomerAccountType.CORPORATE_GROUP
      : CustomerAccountType.SINGLE_ENTITY;
  if (role !== Role.CUSTOMER) {
    return CustomerAccountType.SINGLE_ENTITY;
  }
  if (
    allowLegacyMultiEntityCompatibility
    && normalizedCustomerAccountType === CustomerAccountType.SINGLE_ENTITY
    && customerIds.length > 1
  ) {
    // Q16 permits multi-entity access only for an explicit exception account.
    // Migration 0164 repairs historical rows, but keep non-scope edits safe for
    // any untouched pre-migration mismatch still present at runtime.
    return CustomerAccountType.CORPORATE_GROUP;
  }
  return normalizedCustomerAccountType;
}

function driverBusinessUnitIds(
  role: string,
  businessUnitIds: number[],
): number[] {
  return role === Role.DRIVER ? businessUnitIds : [];
}

function canonicalIdentity(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase();
  return normalized ? normalized : null;
}

type UserIdentity = Pick<typeof users.$inferSelect, 'username' | 'email' | 'phone'>;

function userIdentityLocks(identity: UserIdentity): ApplicationOwnedUniquenessLock[] {
  return (['username', 'email', 'phone'] as const).flatMap((field) => {
    const value = canonicalIdentity(identity[field]);
    return value ? [{ scope: `users.${field}`, parts: [value] }] : [];
  });
}

async function assertUserIdentityAvailable(
  tx: Tx,
  next: UserIdentity,
  options: { previous?: UserIdentity; excludeUserId?: number } = {},
): Promise<void> {
  await lockApplicationOwnedUniquenessSet(tx, [
    ...userIdentityLocks(options.previous ?? { username: null, email: null, phone: null }),
    ...userIdentityLocks(next),
  ]);
  const clauses = (['username', 'email', 'phone'] as const).flatMap((field) => {
    const value = canonicalIdentity(next[field]);
    return value ? [sql`lower(btrim(${users[field]})) = ${value}`] : [];
  });
  if (clauses.length === 0) return;
  const activeIdentity = and(isNull(users.deletedAt), or(...clauses));
  const where = options.excludeUserId == null
    ? activeIdentity
    : and(ne(users.id, options.excludeUserId), activeIdentity);
  const [conflict] = await tx.select({ id: users.id }).from(users).where(where).limit(1);
  if (conflict) throw new ApiError(409, 'Tên đăng nhập, email hoặc số điện thoại đã tồn tại');
}

type BusinessUnitIdentity = Pick<typeof businessUnits.$inferSelect, 'code' | 'name'>;

function businessUnitIdentityLocks(identity: BusinessUnitIdentity): ApplicationOwnedUniquenessLock[] {
  return (['code', 'name'] as const).flatMap((field) => {
    const value = canonicalIdentity(identity[field]);
    return value ? [{ scope: `business_units.${field}`, parts: [value] }] : [];
  });
}

async function assertBusinessUnitIdentityAvailable(
  tx: Tx,
  next: BusinessUnitIdentity,
  options: { previous?: BusinessUnitIdentity; excludeId?: number } = {},
): Promise<void> {
  await lockApplicationOwnedUniquenessSet(tx, [
    ...businessUnitIdentityLocks(options.previous ?? { code: null, name: '' }),
    ...businessUnitIdentityLocks(next),
  ]);
  const code = canonicalIdentity(next.code);
  const name = canonicalIdentity(next.name);
  const identityClause = or(
    ...(code ? [sql`lower(btrim(${businessUnits.code})) = ${code}`] : []),
    ...(name ? [sql`lower(btrim(${businessUnits.name})) = ${name}`] : []),
  );
  if (!identityClause) return;
  const where = options.excludeId == null
    ? identityClause
    : and(ne(businessUnits.id, options.excludeId), identityClause);
  const [conflict] = await tx.select({ id: businessUnits.id }).from(businessUnits).where(where).limit(1);
  if (conflict) throw new ApiError(409, 'Mã hoặc tên đơn vị phụ trách đã tồn tại', undefined, { code: 'DUPLICATE_CODE' });
}

async function loadCustomerIds(
  q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: number,
  primaryCustomerId: number | null,
): Promise<number[]> {
  const rows = await q.select({ customerId: customers.id })
    .from(customers)
    .leftJoin(userCustomerLinks, and(
      eq(userCustomerLinks.customerId, customers.id),
      eq(userCustomerLinks.userId, userId),
    ))
    .where(and(
      isNull(customers.deletedAt),
      or(
        eq(userCustomerLinks.userId, userId),
        eq(customers.id, primaryCustomerId ?? -1),
      ),
    ))
    .orderBy(customers.id);
  return rows.map((row) => row.customerId);
}

async function loadUsersCustomerIdsMap(
  q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  userIds: number[],
): Promise<Map<number, number[]>> {
  if (userIds.length === 0) return new Map();
  const rows = await q.select({
    userId: userCustomerLinks.userId,
    customerId: userCustomerLinks.customerId,
  }).from(userCustomerLinks)
    .innerJoin(customers, eq(userCustomerLinks.customerId, customers.id))
    .where(and(
      inArray(userCustomerLinks.userId, userIds),
      isNull(customers.deletedAt),
    ))
    .orderBy(userCustomerLinks.userId, userCustomerLinks.customerId);
  const map = new Map<number, number[]>();
  for (const row of rows) {
    const current = map.get(row.userId) ?? [];
    current.push(row.customerId);
    map.set(row.userId, current);
  }
  return map;
}

async function loadBusinessUnitIds(
  q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: number,
): Promise<number[]> {
  const rows = await q.select({ businessUnitId: userBusinessUnitLinks.businessUnitId })
    .from(userBusinessUnitLinks)
    .innerJoin(businessUnits, eq(userBusinessUnitLinks.businessUnitId, businessUnits.id))
    .where(and(
      eq(userBusinessUnitLinks.userId, userId),
      eq(businessUnits.status, 'ACTIVE'),
    ))
    .orderBy(userBusinessUnitLinks.businessUnitId);
  return rows.map((row) => row.businessUnitId);
}

async function loadUsersBusinessUnitIdsMap(
  q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  userIds: number[],
): Promise<Map<number, number[]>> {
  if (userIds.length === 0) return new Map();
  const rows = await q.select({
    userId: userBusinessUnitLinks.userId,
    businessUnitId: userBusinessUnitLinks.businessUnitId,
  }).from(userBusinessUnitLinks)
    .innerJoin(businessUnits, eq(userBusinessUnitLinks.businessUnitId, businessUnits.id))
    .where(and(
      inArray(userBusinessUnitLinks.userId, userIds),
      eq(businessUnits.status, 'ACTIVE'),
    ))
    .orderBy(userBusinessUnitLinks.userId, userBusinessUnitLinks.businessUnitId);
  const map = new Map<number, number[]>();
  for (const row of rows) {
    const current = map.get(row.userId) ?? [];
    current.push(row.businessUnitId);
    map.set(row.userId, current);
  }
  return map;
}

async function loadShipmentIds(
  q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: number,
): Promise<number[]> {
  const rows = await q.select({ shipmentId: userShipmentLinks.shipmentId })
    .from(userShipmentLinks)
    .innerJoin(shipments, eq(userShipmentLinks.shipmentId, shipments.id))
    .where(and(
      eq(userShipmentLinks.userId, userId),
      isNull(shipments.deletedAt),
    ))
    .orderBy(userShipmentLinks.shipmentId);
  return rows.map((row) => row.shipmentId);
}

async function loadUsersShipmentIdsMap(
  q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  userIds: number[],
): Promise<Map<number, number[]>> {
  if (userIds.length === 0) return new Map();
  const rows = await q.select({
    userId: userShipmentLinks.userId,
    shipmentId: userShipmentLinks.shipmentId,
  }).from(userShipmentLinks)
    .innerJoin(shipments, eq(userShipmentLinks.shipmentId, shipments.id))
    .where(and(
      inArray(userShipmentLinks.userId, userIds),
      isNull(shipments.deletedAt),
    ))
    .orderBy(userShipmentLinks.userId, userShipmentLinks.shipmentId);
  const map = new Map<number, number[]>();
  for (const row of rows) {
    const current = map.get(row.userId) ?? [];
    current.push(row.shipmentId);
    map.set(row.userId, current);
  }
  return map;
}

async function validateCustomerIds(tx: Tx, customerIds: number[]) {
  await lockActiveCustomerIds(tx, customerIds);
}

async function validateBusinessUnitIds(tx: Tx, businessUnitIds: number[]) {
  await lockActiveBusinessUnitIds(tx, businessUnitIds);
}

async function validateShipmentIds(
  tx: Tx,
  shipmentIds: number[],
  options?: {
    businessUnitIds?: number[];
    allowExistingTerminalShipmentIds?: readonly number[];
  },
) {
  if (shipmentIds.length === 0) return;
  const allowExistingTerminalShipmentIds = new Set(options?.allowExistingTerminalShipmentIds ?? []);
  const businessUnitIds = options?.businessUnitIds;
  const rows = await lockShipmentRows(tx, shipmentIds);
  const terminalShipment = rows.find(
    (row) => (
      (row.status === 'COMPLETED' || row.status === 'CANCELED')
      && !allowExistingTerminalShipmentIds.has(row.id)
    ),
  );
  if (terminalShipment) {
    throw new ApiError(400, 'Chỉ được gán lô hàng chưa kết thúc');
  }
  const invalid = businessUnitIds === undefined
    ? undefined
    : rows.find((row) =>
      row.responsibleUnitId == null || !businessUnitIds.includes(row.responsibleUnitId),
    );
  if (businessUnitIds !== undefined && invalid) {
    throw new ApiError(400, 'Lô hàng liên kết phải thuộc một đơn vị phụ trách đã gán cho nhân viên chứng từ');
  }
}

async function syncCustomerLinks(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: number,
  customerIds: number[],
) {
  await tx.delete(userCustomerLinks).where(eq(userCustomerLinks.userId, userId));
  if (customerIds.length === 0) return;
  await tx.insert(userCustomerLinks).values(customerIds.map((customerId) => ({
    userId,
    customerId,
  })));
}

async function syncBusinessUnitLinks(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: number,
  businessUnitIds: number[],
) {
  await tx.delete(userBusinessUnitLinks).where(eq(userBusinessUnitLinks.userId, userId));
  if (businessUnitIds.length === 0) return;
  await tx.insert(userBusinessUnitLinks).values(businessUnitIds.map((businessUnitId) => ({
    userId,
    businessUnitId,
  })));
}

async function syncShipmentLinks(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: number,
  shipmentIds: number[],
) {
  await tx.delete(userShipmentLinks).where(eq(userShipmentLinks.userId, userId));
  if (shipmentIds.length === 0) return;
  await tx.insert(userShipmentLinks).values(shipmentIds.map((shipmentId) => ({
    userId,
    shipmentId,
  })));
}

function addScopeIds<T extends { customerId: number | null }>(
  row: T,
  customerIds: number[],
  businessUnitIds: number[],
  shipmentIds: number[],
) {
  return {
    ...row,
    customerIds,
    businessUnitIds,
    shipmentIds,
    customerId: row.customerId != null && customerIds.includes(row.customerId)
      ? row.customerId
      : customerIds[0] ?? null,
  };
}

async function attachCustomerIdsToUsers<T extends { id: number; customerId: number | null }>(
  q: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0],
  rows: T[],
) {
  const userIds = rows.map((row) => row.id);
  const [customerMap, businessUnitMap, shipmentMap] = await Promise.all([
    loadUsersCustomerIdsMap(q, userIds),
    loadUsersBusinessUnitIdsMap(q, userIds),
    loadUsersShipmentIdsMap(q, userIds),
  ]);
  return rows.map((row) => addScopeIds(
    row,
    customerMap.get(row.id) ?? [],
    businessUnitMap.get(row.id) ?? [],
    shipmentMap.get(row.id) ?? [],
  ));
}

/**
 * Authenticate a user by identifier (username, email, or phone) and password.
 * Returns the full user row (without passwordHash) on success, or throws ApiError(401) on failure.
 */
export async function authenticate(identifier: string, password: string) {
  const [user] = await db.select().from(users).where(
    or(eq(users.username, identifier), eq(users.email, identifier), eq(users.phone, identifier))
  ).limit(1);

  if (!user || user.deletedAt || user.status !== 'ACTIVE') {
    throw new ApiError(401, 'Thông tin đăng nhập không hợp lệ');
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    throw new ApiError(401, 'Thông tin đăng nhập không hợp lệ');
  }

  const { passwordHash, deletedAt, ...userPublic } = user;
  void passwordHash; void deletedAt;
  // ENV-02 — the three scope reads are independent (same parallel shape as
  // attachCustomerIdsToUsers): a cold-cache login pays max() of the three
  // instead of their sum, one of the upstream-slow legs the 504 window
  // exposed. The bcrypt compare above stays sequential — it is CPU, not IO.
  const [customerIds, businessUnitIds, shipmentIds] = await Promise.all([
    loadCustomerIds(db, user.id, user.customerId),
    loadBusinessUnitIds(db, user.id),
    loadShipmentIds(db, user.id),
  ]);
  return addScopeIds(userPublic, customerIds, businessUnitIds, shipmentIds);
}

/** Optional list params. When omitted the endpoint keeps its historical full-list behavior. */
export type ListUsersParams = {
  search?: string;
  role?: string;
  page?: number;
  limit?: number;
  sortBy?: 'name' | 'role' | 'status' | 'date';
  sortOrder?: 'asc' | 'desc';
};

/** Aggregates for the /users KPI cards and role-filter pills, over the requester's full visible set. */
export interface UsersListCounts {
  total: number;
  staffCount: number;
  driverCount: number;
  /** Tài khoản cổng khách hàng (Role.CUSTOMER) còn hoạt động — SIL-1315. */
  customerCount: number;
  inactiveCount: number;
  byRole: Record<string, number>;
}

const USERS_LIST_MAX_LIMIT = 500;

/**
 * List users, each joined with its optional driver profile. Non-ADMIN requesters cannot see ADMIN accounts.
 * Search/filter/sort/pagination run in SQL when params are given; `total` is the filtered count
 * (equals the visible-set size when no params are passed). `counts` always covers the full visible set.
 */
export async function listUsers(requesterRole?: string, params: ListUsersParams = {}) {
  const visibilityWhere = requesterRole !== Role.ADMIN
    ? and(isNull(users.deletedAt), ne(users.role, Role.ADMIN))
    : isNull(users.deletedAt);

  const conditions = [visibilityWhere];
  if (params.role) {
    conditions.push(eq(users.role, params.role as (typeof users.role.enumValues)[number]));
  }
  const search = params.search?.trim();
  if (search) {
    const term = `%${escapeLikeTerm(search)}%`;
    conditions.push(or(
      ilike(users.username, term),
      ilike(users.fullName, term),
      ilike(users.email, term),
      ilike(users.phone, term),
    ));
  }
  const where = and(...conditions);

  const page = typeof params.page === 'number' && Number.isInteger(params.page) && params.page > 0
    ? params.page
    : 1;
  const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0
    ? Math.min(params.limit, USERS_LIST_MAX_LIMIT)
    : USERS_LIST_MAX_LIMIT;

  const dir = params.sortOrder === 'desc' ? desc : asc;
  const orderBy = params.sortBy === 'name'
    ? [dir(sql`lower(coalesce(${users.fullName}, ${users.username}, ''))`)]
    : params.sortBy === 'role'
      ? [dir(users.role)]
      : params.sortBy === 'status'
        ? [dir(users.status)]
        : params.sortBy === 'date'
          ? [dir(users.createdAt)]
          : undefined;

  const rowsQuery = selectUserWithDriver(db, where);
  // Default id ASC when the caller passes no sortBy (card 20260930_242): the
  // users list was heap order, so page 1 membership was nondeterministic on a
  // database carrying many test-fixture rows — the e2e harness had to filter
  // by role to find the demo accounts reliably.
  const items = await (orderBy ? rowsQuery.orderBy(...orderBy) : rowsQuery.orderBy(asc(users.id)))
    .limit(limit)
    .offset((page - 1) * limit);

  const includeAssignmentMetadata = requesterRole === Role.ADMIN || requesterRole === Role.MANAGER;
  const withLinks = (includeAssignmentMetadata
    ? await attachCustomerIdsToUsers(db, items)
    : items.map((row) => ({
      ...row,
      customerIds: [],
      businessUnitIds: [],
      shipmentIds: [],
    }))).map(withDriverLinkVerdict);

  const [countRows, [filteredRow]] = await Promise.all([
    db.select({
      role: users.role,
      status: users.status,
      count: sql<number>`count(*)::int`,
    }).from(users).where(visibilityWhere).groupBy(users.role, users.status),
    db.select({ value: sql<number>`count(*)::int` }).from(users).where(where),
  ]);

  // SIL-1315 — các nhóm KPI là phân vùng cộng lại đúng bằng tổng (kể cả tài
  // khoản OPS/CUS/DISPATCHER/CUSTOMER trước đây lọt khỏi mọi nhóm) — xem
  // foldUsersKpiCounts.
  const counts = foldUsersKpiCounts(countRows);

  const units = await listBusinessUnits();
  return {
    items: withLinks,
    total: filteredRow?.value ?? withLinks.length,
    businessUnits: units,
    counts,
  };
}


/** Personnel roster projection for the finance-facing Danh sách nhân sự
 * page. The page's menu audience is office staff (ADMIN/MANAGER/ACCOUNTANT),
 * but /auth/users is an admin surface — this read returns exactly the roster
 * columns (no salary, login or assignment metadata).
 *
 * Scope: EVERY staff account (Lái xe, Vận hành giao nhận, Chứng từ, Điều vận,
 * Kế toán, Quản trị / Quản lý) — KB §6.4/§6.5 (24/11): the roster is the
 * personnel directory and must name every department. This SUPERSEDES the
 * 2026-10-09 ruling that reduced THIS projection to DRIVER rows only; that
 * ruling's actual subject — chấm công / lương stay driver-only — is
 * untouched (it lives on /timesheet, /salary and the attendance services, not
 * here). Customer portal accounts (Role.CUSTOMER) are not personnel and
 * never appear.
 *
 * Business units render ACTIVE-only (ticket 171026123000, owner ruling
 * 2026-10-17): "Ngừng sử dụng" must actually hide a unit from the Bộ phận
 * column and the "Lọc theo bộ phận" dropdown, while the /users management
 * surfaces keep listing INACTIVE units unchanged. */
export async function listHrRoster() {
  // SIL-812 — hồ sơ lái xe sống ở bảng `drivers` (code, phone), không phải
  // users: tài khoản lái xe chỉ tạo với username + họ tên nên users.employee_
  // code/email/phone gần như rỗng (dev: 0/45 mã NV, 5/45 SĐT) và cả 4 cột
  // Mã NV / Email / Điện thoại rơi '—'. COALESCE theo thứ tự ưu tiên
  // Users → Drivers; drivers không có cột email nên Email chỉ từ users.
  const rows = await db.select({
    id: users.id,
    employeeCode: sql<string | null>`coalesce(${users.employeeCode}, ${drivers.code})`,
    fullName: users.fullName,
    email: users.email,
    phone: sql<string | null>`coalesce(${users.phone}, ${drivers.phone})`,
    status: users.status,
    role: users.role,
  }).from(users)
    // SIL-812 — deletedAt guard: drivers rows are soft-deleted (a user can
    // have a retired profile plus a re-created one under the same userId;
    // the partial unique index only constrains live rows). Without the guard
    // the join duplicates the roster row or leaks the retired profile's
    // code/phone.
    .leftJoin(drivers, and(eq(drivers.userId, users.id), isNull(drivers.deletedAt)))
    // KB §6.4/§6.5 (24/11): the roster names every department's personnel, so
    // the role filter no longer narrows to DRIVER. CUSTOMER (the customer
    // portal accounts) is not staff and stays out.
    .where(and(isNull(users.deletedAt), ne(users.role, Role.CUSTOMER)))
    .orderBy(asc(users.id));

  // ACTIVE-filtered link load (join business_units.status) — the roster never
  // exposes a link to a deactivated unit.
  const unitsByUser = await loadUsersBusinessUnitIdsMap(db, rows.map((r) => r.id));

  const units = (await listBusinessUnits()).filter((unit) => unit.status === 'ACTIVE');
  return {
    items: rows.map((r) => ({ ...r, businessUnitIds: unitsByUser.get(r.id) ?? [] })),
    total: rows.length,
    businessUnits: units,
  };
}

/** Create a new user with hashed password. DRIVER-role users also get a linked drivers row. */
export async function createUserWithTx(tx: Tx, data: {
  username?: string;
  email?: string;
  phone?: string;
  fullName?: string;
  employeeCode?: string;
  password: string;
  role: string;
  status?: string;
  baseSalary?: number;
  socialInsurance?: number;
  customerId?: number | null;
  customerIds?: number[] | null;
  customerAccountType?: CustomerAccountType;
  businessUnitIds?: number[] | null;
  shipmentIds?: number[] | null;
  assignmentAdminOnly?: boolean;
}) {
  const passwordHash = await bcrypt.hash(data.password, 10);
  const customerIds = normalizeCustomerIds(data);
  const businessUnitIds = [...new Set((data.businessUnitIds ?? []).filter((id): id is number => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
  const shipmentIds = [...new Set((data.shipmentIds ?? []).filter((id): id is number => Number.isInteger(id) && id > 0))].sort((a, b) => a - b);
  if (data.role !== Role.CUSTOMER && customerIds.length > 0) {
    if (data.role !== Role.ACCOUNTANT) {
      throw new ApiError(400, 'Chỉ tài khoản khách hàng hoặc kế toán mới được liên kết khách hàng');
    }
  }
  if (data.role === Role.CUSTOMER) {
    const accountType = data.customerAccountType ?? CustomerAccountType.SINGLE_ENTITY;
    if (data.assignmentAdminOnly && accountType !== CustomerAccountType.SINGLE_ENTITY) {
      throw new ApiError(403, 'Chỉ quản trị viên mới có thể cấp phạm vi khách hàng nhiều pháp nhân');
    }
    if (accountType === CustomerAccountType.SINGLE_ENTITY && customerIds.length > 1) {
      throw new ApiError(400, 'Tài khoản khách hàng thông thường chỉ được liên kết một pháp nhân');
    }
    const effectiveStatus = data.status ?? 'ACTIVE';
    if (effectiveStatus !== 'INACTIVE' && customerIds.length === 0) {
      throw new ApiError(400, 'Tài khoản khách hàng ACTIVE phải có ít nhất một khách hàng liên kết');
    }
    await validateCustomerIds(tx, customerIds);
  } else if (data.role === Role.ACCOUNTANT) {
    if (data.assignmentAdminOnly && customerIds.length > 0) {
      throw new ApiError(403, 'Chỉ quản trị viên mới có thể quản lý phạm vi khách hàng của kế toán');
    }
    await validateCustomerIds(tx, customerIds);
    if (businessUnitIds.length > 0 || shipmentIds.length > 0) {
      throw new ApiError(400, 'Kế toán chỉ được liên kết phạm vi khách hàng');
    }
  } else if (data.role === Role.DRIVER) {
    if (data.assignmentAdminOnly && businessUnitIds.length > 0) {
      throw new ApiError(403, 'Chỉ quản trị viên mới có thể quản lý đơn vị tính lương của lái xe');
    }
    await validateBusinessUnitIds(tx, businessUnitIds);
    if (shipmentIds.length > 0) {
      throw new ApiError(400, 'Lái xe không được liên kết lô hàng');
    }
  } else if (data.role === Role.OPS) {
    if (data.assignmentAdminOnly && shipmentIds.length > 0) {
      throw new ApiError(403, 'Chỉ quản trị viên mới có thể quản lý lô hàng của nhân viên giao nhận');
    }
    if (customerIds.length > 0 || businessUnitIds.length > 0) {
      throw new ApiError(400, 'Nhân viên giao nhận chỉ được liên kết trực tiếp với lô hàng');
    }
    await validateShipmentIds(tx, shipmentIds);
    if ((data.status ?? 'ACTIVE') !== 'INACTIVE' && shipmentIds.length === 0) {
      throw new ApiError(400, 'Tài khoản giao nhận ACTIVE phải có ít nhất một lô hàng được giao');
    }
  } else if (businessUnitIds.length > 0 || shipmentIds.length > 0) {
    throw new ApiError(400, 'Vai trò này không được liên kết đơn vị phụ trách hoặc lô hàng');
  }
  const identity = {
    username: data.username?.trim() || null,
    email: data.email?.trim() || null,
    phone: data.phone?.trim() || null,
  };
  await assertUserIdentityAvailable(tx, identity);
  const [created] = await tx.insert(users).values({
    ...identity,
    fullName: data.fullName || null,
    employeeCode: data.employeeCode?.trim() || null,
    passwordHash,
    role: data.role as (typeof users.role.enumValues)[number],
    status: data.status ?? 'ACTIVE',
    customerId: data.role === Role.CUSTOMER ? customerIds[0] ?? null : null,
    customerAccountType: data.role === Role.CUSTOMER
      ? data.customerAccountType ?? CustomerAccountType.SINGLE_ENTITY
      : CustomerAccountType.SINGLE_ENTITY,
  }).returning(USER_FIELDS);

  await syncCustomerLinks(
    tx,
    created.id,
    data.role === Role.CUSTOMER || data.role === Role.ACCOUNTANT
      ? customerIds
      : [],
  );
  await syncBusinessUnitLinks(tx, created.id, driverBusinessUnitIds(data.role, businessUnitIds));
  await syncShipmentLinks(
    tx,
    created.id,
    data.role === Role.OPS ? shipmentIds : [],
  );

  if (data.role === Role.DRIVER) {
    // QA 28/11 finding 11 — the account previously shipped as a bare users
    // row, so every driver-portal read 404'd (getDriverByUserId →
    // NoDriverProfileError: "Không thể tải hành trình" forever) and the
    // payroll/timesheet driver lists (which select the drivers table)
    // returned zero rows for the same person. Provision the profile with the
    // account: the portal then serves an empty journey list, and Admin
    // completes the master data (license, salary) in the Drivers catalog.
    // The partial unique index (drivers_active_user_uniq_idx) guards the
    // one-active-profile-per-account invariant.
    await tx.insert(drivers).values({
      userId: created.id,
      name: data.fullName?.trim() || identity.username || identity.email || `Lái xe #${created.id}`,
      phone: identity.phone,
      // QA 28/11 F19 — the profile mirrors the account's Mã NV at creation
      // (HR roster reads drivers.code; the editor saves users.employeeCode).
      code: data.employeeCode?.trim() || null,
      baseSalary: data.baseSalary != null ? String(data.baseSalary) : null,
      socialInsurance: data.socialInsurance != null ? String(data.socialInsurance) : null,
      status: 'ACTIVE',
    });
  }

  const [withDriver] = await selectUserWithDriver(tx, eq(users.id, created.id)).limit(1);
  const customerIdsAfterSave = await loadCustomerIds(tx, created.id, created.customerId);
  const businessUnitIdsAfterSave = await loadBusinessUnitIds(tx, created.id);
  const shipmentIdsAfterSave = await loadShipmentIds(tx, created.id);
  return withDriverLinkVerdict(addScopeIds(withDriver, customerIdsAfterSave, businessUnitIdsAfterSave, shipmentIdsAfterSave));
}

/** Create a new user. DRIVER accounts get a default drivers profile (QA 28/11 finding 11). */
export async function createUser(data: {
  username?: string;
  email?: string;
  phone?: string;
  fullName?: string;
  password: string;
  role: string;
  status?: string;
  baseSalary?: number;
  socialInsurance?: number;
  customerId?: number | null;
  customerIds?: number[] | null;
  customerAccountType?: CustomerAccountType;
  businessUnitIds?: number[] | null;
  shipmentIds?: number[] | null;
  assignmentAdminOnly?: boolean;
}) {
  return db.transaction((tx) => createUserWithTx(tx, data));
}

/** Build a driver-profile SET record from partial data. Returns empty object when no fields changed. */
function buildDriverUpdateSet(data: {
  fullName?: string; phone?: string;
  baseSalary?: number; socialInsurance?: number;
  status?: string;
  /** QA 28/11 F19 — Mã nhân viên is authored in the Users editor but the HR
   *  roster (and driver master data) reads drivers.code, so the users-side
   *  value mirrors onto the live profile row whenever one exists. */
  employeeCode?: string;
}): Record<string, unknown> {
  const set: Record<string, unknown> = { updatedAt: sql`now()` };
  if (data.fullName) set.name = data.fullName;
  if (data.phone !== undefined) set.phone = data.phone || null;
  if (data.baseSalary !== undefined) set.baseSalary = String(data.baseSalary);
  if (data.socialInsurance !== undefined) set.socialInsurance = String(data.socialInsurance);
  if (data.status !== undefined) set.status = data.status;
  if (data.employeeCode !== undefined) set.code = data.employeeCode?.trim() || null;
  return Object.keys(set).length > 1 ? set : {};
}

/** Update user fields. Existing driver bindings are updated; an unbound DRIVER account is backfilled (finding 11). */
export async function updateUserWithTx(id: number, data: {
  role?: string;
  status?: string;
  password?: string;
  username?: string;
  fullName?: string;
  email?: string;
  phone?: string;
  employeeCode?: string;
  baseSalary?: number;
  socialInsurance?: number;
  customerId?: number | null;
  customerIds?: number[] | null;
  customerAccountType?: CustomerAccountType;
  businessUnitIds?: number[] | null;
  shipmentIds?: number[] | null;
  /** If true, throws 403 when target user is not DRIVER — used for accountant scoping. */
  requireDriverTarget?: boolean;
  assignmentAdminOnly?: boolean;
}, tx: Tx) {
  // Hash password outside transaction — CPU-intensive work should not hold a DB connection.
  const passwordHash = data.password ? await bcrypt.hash(data.password, 10) : undefined;

  const [existing] = await tx.select({
    role: users.role,
    customerId: users.customerId,
    customerAccountType: users.customerAccountType,
    status: users.status,
    username: users.username,
    email: users.email,
    phone: users.phone,
  }).from(users)
    .where(and(eq(users.id, id), isNull(users.deletedAt))).limit(1).for('update');
  if (!existing) throw new ApiError(404, 'Không tìm thấy người dùng');

  // Driver-target check inside the transaction to avoid TOCTOU race.
  if (data.requireDriverTarget && existing.role !== Role.DRIVER) {
    throw new ApiError(403, 'Kế toán chỉ có thể chỉnh sửa lái xe');
  }

  const effectiveRole = data.role ?? existing.role;
  const effectiveStatus = data.status ?? existing.status;
  const requestedCustomerAccountType = effectiveRole === Role.CUSTOMER
    ? data.customerAccountType ?? existing.customerAccountType
    : CustomerAccountType.SINGLE_ENTITY;
  if (data.assignmentAdminOnly && data.customerAccountType !== undefined) {
    throw new ApiError(403, 'Chỉ quản trị viên mới có thể thay đổi loại tài khoản khách hàng');
  }
  const explicitCustomerLinkUpdate = hasExplicitCustomerScopeInput(data);
  const existingCustomerIds = await loadCustomerIds(tx, id, existing.customerId);
  const explicitBusinessUnitUpdate = data.businessUnitIds !== undefined;
  const explicitShipmentUpdate = data.shipmentIds !== undefined;
  const existingBusinessUnitIds = await loadBusinessUnitIds(tx, id);
  const existingShipmentIds = await loadShipmentIds(tx, id);
  let nextCustomerIds = existingCustomerIds;
  let nextBusinessUnitIds = existingBusinessUnitIds;
  let nextShipmentIds = existingShipmentIds;
  let effectiveCustomerAccountType = CustomerAccountType.SINGLE_ENTITY;

  if (
    effectiveRole !== Role.CUSTOMER
    && effectiveRole !== Role.ACCOUNTANT
    && effectiveRole !== Role.DRIVER
    && effectiveRole !== Role.OPS
  ) {
    if (explicitCustomerLinkUpdate && normalizeCustomerIds(data).length > 0) {
      throw new ApiError(400, 'Chỉ tài khoản khách hàng hoặc kế toán mới được liên kết khách hàng');
    }
    if (explicitBusinessUnitUpdate && (data.businessUnitIds ?? []).length > 0) {
      throw new ApiError(400, 'Vai trò này không được liên kết đơn vị phụ trách');
    }
    if (explicitShipmentUpdate && (data.shipmentIds ?? []).length > 0) {
      throw new ApiError(400, 'Vai trò này không được liên kết lô hàng');
    }
    nextCustomerIds = [];
    nextBusinessUnitIds = [];
    nextShipmentIds = [];
  } else if (effectiveRole === Role.CUSTOMER) {
    nextBusinessUnitIds = [];
    nextShipmentIds = [];
    if (explicitCustomerLinkUpdate) {
      nextCustomerIds = normalizeCustomerIds(data);
      if (effectiveStatus !== 'INACTIVE' && nextCustomerIds.length === 0) {
        throw new ApiError(400, 'Tài khoản khách hàng ACTIVE phải có ít nhất một khách hàng liên kết');
      }
      await validateCustomerIds(tx, nextCustomerIds);
    } else if (effectiveStatus !== 'INACTIVE' && nextCustomerIds.length === 0) {
      throw new ApiError(400, 'Tài khoản khách hàng ACTIVE phải có ít nhất một khách hàng liên kết');
    }
    effectiveCustomerAccountType = normalizeCustomerAccountTypeForScope(
      effectiveRole,
      requestedCustomerAccountType,
      nextCustomerIds,
      data.customerAccountType === undefined
        && !explicitCustomerLinkUpdate
        && data.role === undefined,
    );
    if (
      effectiveCustomerAccountType === CustomerAccountType.SINGLE_ENTITY
      && nextCustomerIds.length > 1
    ) {
      throw new ApiError(400, 'Tài khoản khách hàng thông thường chỉ được liên kết một pháp nhân');
    }
  } else if (effectiveRole === Role.ACCOUNTANT) {
    nextBusinessUnitIds = [];
    nextShipmentIds = [];
    if (explicitBusinessUnitUpdate && (data.businessUnitIds ?? []).length > 0) {
      throw new ApiError(400, 'Kế toán chỉ được liên kết phạm vi khách hàng');
    }
    if (explicitShipmentUpdate && (data.shipmentIds ?? []).length > 0) {
      throw new ApiError(400, 'Kế toán chỉ được liên kết phạm vi khách hàng');
    }
    if (data.assignmentAdminOnly && explicitCustomerLinkUpdate) {
      throw new ApiError(403, 'Chỉ quản trị viên mới có thể quản lý phạm vi khách hàng của kế toán');
    }
    if (explicitCustomerLinkUpdate) {
      nextCustomerIds = normalizeCustomerIds(data);
      await validateCustomerIds(tx, nextCustomerIds);
    }
  } else if (effectiveRole === Role.DRIVER) {
      nextCustomerIds = [];
      nextShipmentIds = [];
      if (explicitCustomerLinkUpdate && normalizeCustomerIds(data).length > 0) {
        throw new ApiError(400, 'Lái xe không được liên kết khách hàng');
      }
      if (explicitBusinessUnitUpdate) {
        if (data.assignmentAdminOnly) {
          throw new ApiError(403, 'Chỉ quản trị viên mới có thể quản lý đơn vị tính lương của lái xe');
        }
        nextBusinessUnitIds = [...new Set((data.businessUnitIds ?? []).filter((value): value is number => Number.isInteger(value) && value > 0))].sort((a, b) => a - b);
        await validateBusinessUnitIds(tx, nextBusinessUnitIds);
      }
      if (explicitShipmentUpdate && (data.shipmentIds ?? []).length > 0) {
        throw new ApiError(400, 'Lái xe không được liên kết lô hàng');
      }
    } else if (effectiveRole === Role.OPS) {
      nextCustomerIds = [];
      nextBusinessUnitIds = [];
      if (explicitCustomerLinkUpdate && normalizeCustomerIds(data).length > 0) {
        throw new ApiError(400, 'Nhân viên giao nhận không được liên kết khách hàng');
      }
      if (explicitBusinessUnitUpdate && (data.businessUnitIds ?? []).length > 0) {
        throw new ApiError(400, 'Nhân viên giao nhận không được liên kết đơn vị phụ trách');
      }
      if (data.assignmentAdminOnly && explicitShipmentUpdate) {
        throw new ApiError(403, 'Chỉ quản trị viên mới có thể quản lý lô hàng của nhân viên giao nhận');
      }
      if (explicitShipmentUpdate) {
        nextShipmentIds = [...new Set((data.shipmentIds ?? []).filter((value): value is number => Number.isInteger(value) && value > 0))].sort((a, b) => a - b);
        // Preserve historical trip visibility on already-linked terminal shipments;
        // only newly added assignments must still be open.
        await validateShipmentIds(tx, nextShipmentIds, {
          allowExistingTerminalShipmentIds: existingShipmentIds,
        });
      }
      if (effectiveStatus !== 'INACTIVE' && nextShipmentIds.length === 0) {
        throw new ApiError(400, 'Tài khoản giao nhận ACTIVE phải có ít nhất một lô hàng được giao');
      }
  }

  const updates: Record<string, unknown> = { updatedAt: sql`now()` };
  if (data.role !== undefined) updates.role = data.role as (typeof users.role.enumValues)[number];
  if (data.status !== undefined) updates.status = data.status;
  if (passwordHash) updates.passwordHash = passwordHash;
  if (data.username !== undefined) updates.username = data.username;
  if (data.fullName !== undefined) updates.fullName = data.fullName || null;
  if (data.employeeCode !== undefined) updates.employeeCode = data.employeeCode || null;
  if (data.email !== undefined) updates.email = data.email || null;
  if (data.phone !== undefined) updates.phone = data.phone || null;
  updates.customerId = effectiveRole === Role.CUSTOMER ? nextCustomerIds[0] ?? null : null;
  updates.customerAccountType = effectiveCustomerAccountType;

  await assertUserIdentityAvailable(tx, {
    username: data.username !== undefined ? data.username : existing.username,
    email: data.email !== undefined ? data.email || null : existing.email,
    phone: data.phone !== undefined ? data.phone || null : existing.phone,
  }, {
    previous: existing,
    excludeUserId: id,
  });

  await tx.update(users).set(updates)
    .where(eq(users.id, id));
  await syncCustomerLinks(tx, id, nextCustomerIds);
  await syncBusinessUnitLinks(tx, id, driverBusinessUnitIds(effectiveRole, nextBusinessUnitIds));
  await syncShipmentLinks(
    tx,
    id,
    effectiveRole === Role.OPS ? nextShipmentIds : [],
  );

  if (effectiveRole === Role.DRIVER) {
    const [existingDriver] = await tx.select({ id: drivers.id })
      .from(drivers).where(and(eq(drivers.userId, id), isNull(drivers.deletedAt))).limit(1);

    if (existingDriver) {
      const driverSet = buildDriverUpdateSet(data);
      if (Object.keys(driverSet).length > 0) {
        await tx.update(drivers).set(driverSet).where(eq(drivers.id, existingDriver.id));
      }
    } else {
      // QA 28/11 finding 11 — self-heal accounts provisioned before
      // create-time provisioning existed: an unbound DRIVER account made the
      // whole portal 404 (NoDriverProfileError). The next admin save backfills
      // the default profile; master data is completed in the Drivers catalog.
      const [account] = await tx.select({ fullName: users.fullName, username: users.username, email: users.email, phone: users.phone })
        .from(users).where(eq(users.id, id)).limit(1);
      await tx.insert(drivers).values({
        userId: id,
        name: data.fullName?.trim() || account?.fullName?.trim() || account?.username || account?.email || `Lái xe #${id}`,
        phone: data.phone !== undefined ? (data.phone || null) : account?.phone ?? null,
        // QA 28/11 F19 — the backfilled profile carries the authored Mã NV so
        // the HR roster's users→drivers COALESCE shows it immediately.
        code: data.employeeCode?.trim() || null,
        status: 'ACTIVE',
      });
    }
  } else if (data.role !== undefined && data.role !== existing.role) {
    await tx.update(drivers).set({ deletedAt: sql`now()`, status: 'INACTIVE' })
      .where(and(eq(drivers.userId, id), isNull(drivers.deletedAt)));
  }

  const [withDriver] = await selectUserWithDriver(tx, eq(users.id, id)).limit(1);
  const customerIdsAfterSave = await loadCustomerIds(tx, id, withDriver.customerId);
  const businessUnitIdsAfterSave = await loadBusinessUnitIds(tx, id);
  const shipmentIdsAfterSave = await loadShipmentIds(tx, id);
  return withDriverLinkVerdict(addScopeIds(withDriver, customerIdsAfterSave, businessUnitIdsAfterSave, shipmentIdsAfterSave));
}

/** Update user fields. Existing driver bindings are updated; an unbound DRIVER account is backfilled (finding 11). */
export async function updateUser(id: number, data: {
  role?: string;
  status?: string;
  password?: string;
  username?: string;
  fullName?: string;
  email?: string;
  phone?: string;
  employeeCode?: string;
  baseSalary?: number;
  socialInsurance?: number;
  customerId?: number | null;
  customerIds?: number[] | null;
  customerAccountType?: CustomerAccountType;
  businessUnitIds?: number[] | null;
  shipmentIds?: number[] | null;
  requireDriverTarget?: boolean;
  assignmentAdminOnly?: boolean;
}) {
  return db.transaction((tx) => updateUserWithTx(id, data, tx));
}

/** Soft-delete a user and its linked driver profile (if any). */
export async function deleteUserWithTx(id: number, currentUserId: number, tx: Tx) {
  if (id === currentUserId) throw new ApiError(400, 'Không thể xóa tài khoản đang đăng nhập');
  const existing = await lockUserRowForUpdate(tx, id, 'Không tìm thấy người dùng');
  if (existing.deletedAt != null) {
    throw new ApiError(404, 'Không tìm thấy người dùng');
  }
  const [deleted] = await tx.update(users)
    .set({ deletedAt: sql`now()`, status: 'INACTIVE', updatedAt: sql`now()` })
    .where(and(eq(users.id, id), isNull(users.deletedAt)))
    .returning({ id: users.id, updatedAt: users.updatedAt, status: users.status, deletedAt: users.deletedAt });
  if (!deleted) throw new ApiError(404, 'Không tìm thấy người dùng');
  await tx.update(drivers).set({ deletedAt: sql`now()`, status: 'INACTIVE' })
    .where(and(eq(drivers.userId, id), isNull(drivers.deletedAt)));
  await cascadeDeleteUserLinks(tx, id);
  return deleted;
}

/** Soft-delete a user and its linked driver profile (if any). */
export async function deleteUser(id: number, currentUserId: number) {
  await db.transaction((tx) => deleteUserWithTx(id, currentUserId, tx));
}

/** Get current user profile (including driver profile if DRIVER role). */
export async function getUserProfile(userId: number) {
  const [user] = await db.select(USER_FIELDS).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw new ApiError(404, 'Không tìm thấy người dùng');
  const customerIds = await loadCustomerIds(db, userId, user.customerId);
  const businessUnitIds = await loadBusinessUnitIds(db, userId);
  const shipmentIds = await loadShipmentIds(db, userId);
  const userWithLinks = addScopeIds(user, customerIds, businessUnitIds, shipmentIds);

  if (user.role === 'DRIVER') {
    const [driver] = await db.select().from(drivers)
      .where(and(eq(drivers.userId, user.id), isNull(drivers.deletedAt))).limit(1);
    return { ...userWithLinks, driver: driver || null };
  }
  return userWithLinks;
}

export async function updateProfileWithTx(
  userId: number,
  data: { username?: string; fullName?: string; email?: string; phone?: string },
  tx: Tx,
) {
  const [existing] = await tx.select({
    id: users.id,
    username: users.username,
    email: users.email,
    phone: users.phone,
  }).from(users).where(eq(users.id, userId)).limit(1).for('update');
  if (!existing) throw new ApiError(404, 'Không tìm thấy người dùng');

  await assertUserIdentityAvailable(tx, {
    username: data.username !== undefined ? data.username : existing.username,
    email: data.email !== undefined ? data.email || null : existing.email,
    phone: data.phone !== undefined ? data.phone || null : existing.phone,
  }, {
    previous: existing,
    excludeUserId: userId,
  });

  const updates: Record<string, unknown> = { updatedAt: sql`now()` };

  if (data.username !== undefined) updates.username = data.username;

  if (data.fullName !== undefined) updates.fullName = data.fullName || null;
  if (data.email !== undefined) updates.email = data.email || null;
  if (data.phone !== undefined) updates.phone = data.phone || null;

  const [updated] = await tx.update(users).set(updates)
    .where(eq(users.id, userId))
    .returning(USER_FIELDS);

  if (!updated) throw new ApiError(404, 'Không tìm thấy người dùng');

  const driverSet = buildDriverUpdateSet({ fullName: data.fullName, phone: data.phone });
  if (Object.keys(driverSet).length > 0) {
    await tx.update(drivers).set(driverSet)
      .where(and(eq(drivers.userId, userId), isNull(drivers.deletedAt)));
  }

  return updated;
}

/** Change password for current user (transactional variant). */
export async function changePasswordWithTx(
  userId: number,
  currentPassword: string,
  nextPasswordHash: string,
  tx: Tx,
) {
  const [user] = await tx.select({ passwordHash: users.passwordHash })
    .from(users).where(eq(users.id, userId)).limit(1).for('update');
  if (!user) throw new ApiError(404, 'Không tìm thấy người dùng');
  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  // 400, not 401: a wrong current password is a field-validation failure —
  // the session token is still valid, and a 401 here makes the FE's global
  // session-expiry handler log the user out mid-dialog.
  if (!valid) throw new ApiError(400, 'Mật khẩu hiện tại không đúng');
  await tx.update(users).set({ passwordHash: nextPasswordHash, updatedAt: sql`now()` })
    .where(eq(users.id, userId));
}

/** Resolve display name for a user (prefers driver name for DRIVER role). */
export async function resolveDisplayName(user: { id: number; role: string; fullName: string | null; username: string | null }): Promise<string> {
  let displayName = user.fullName;
  if (user.role === 'DRIVER') {
    const [d] = await db.select({ name: drivers.name }).from(drivers).where(eq(drivers.userId, user.id)).limit(1);
    if (d?.name) displayName = d.name;
  }
  return displayName || user.username || 'Người dùng';
}

export async function getCapabilities(role: string): Promise<string[]> {
  const enforcer = getEnforcer();
  const capabilities: string[] = [];
  // 'manage_users' = full user management (ADMIN/MANAGER only). Accountants gain
  // limited users access (driver-only edits) via casbin, but must NOT receive the
  // manage_users capability — the frontend gates full management UI on it.
  if (role !== Role.ACCOUNTANT && await enforcer.enforce(role, 'users', 'write')) {
    capabilities.push('manage_users');
  }
  if (await enforcer.enforce(role, 'shipments', 'read')) capabilities.push('shipments.read');
  if (await enforcer.enforce(role, 'shipments', 'write')) capabilities.push('shipments.write');
  if (role === Role.CUSTOMER) capabilities.push('customer_portal');
  if (role === Role.DRIVER) capabilities.push('driver_portal');
  if (role === Role.OPS) capabilities.push('forwarder_portal');

  if (await enforcer.enforce(role, 'recoverable_costs', 'read')) capabilities.push('recoverable_costs.read');
  if (await enforcer.enforce(role, 'recoverable_costs', 'write')) capabilities.push('recoverable_costs.request');
  if (await enforcer.enforce(role, 'financial', 'read')) {
    capabilities.push('receivables.read', 'payables.read', 'profitability.read');
  }
  if (await enforcer.enforce(role, 'treasury', 'read')) capabilities.push('treasury.read');
  if (await enforcer.enforce(role, 'treasury', 'write')) capabilities.push('treasury.operate');
  if (role === Role.ADMIN || role === Role.MANAGER) {
    capabilities.push('executive_dashboard.read');
  }
  return capabilities;
}

export async function listBusinessUnits() {
  return db.select({
    id: businessUnits.id,
    code: businessUnits.code,
    name: businessUnits.name,
    status: businessUnits.status,
    createdAt: businessUnits.createdAt,
    updatedAt: businessUnits.updatedAt,
  }).from(businessUnits)
    .orderBy(businessUnits.name);
}

export async function createBusinessUnitWithTx(
  data: { code?: string | null; name: string; status?: string },
  tx: Tx,
) {
  const identity = { code: data.code?.trim() || null, name: data.name.trim() };
  await assertBusinessUnitIdentityAvailable(tx, identity);
  const [created] = await tx.insert(businessUnits).values({
    ...identity,
    status: data.status ?? 'ACTIVE',
  }).returning();
  return created;
}

export async function createBusinessUnit(data: { code?: string | null; name: string; status?: string }) {
  return db.transaction((tx) => createBusinessUnitWithTx(data, tx));
}

export async function updateBusinessUnitWithTx(
  id: number,
  data: { code?: string | null; name?: string; status?: string },
  tx: Tx,
) {
  const [existing] = await tx.select()
    .from(businessUnits)
    .where(eq(businessUnits.id, id))
    .for('update')
    .limit(1);
  if (!existing) throw new ApiError(404, 'Không tìm thấy đơn vị phụ trách');

  const nextIdentity = {
    code: data.code !== undefined ? data.code?.trim() || null : existing.code,
    name: data.name !== undefined ? data.name.trim() : existing.name,
  };
  await assertBusinessUnitIdentityAvailable(tx, nextIdentity, {
    previous: existing,
    excludeId: id,
  });

  const updates: Record<string, unknown> = { updatedAt: sql`now()` };
  if (data.code !== undefined) updates.code = nextIdentity.code;
  if (data.name !== undefined) updates.name = nextIdentity.name;
  if (data.status !== undefined) updates.status = data.status;
  const [updated] = await tx.update(businessUnits).set(updates)
    .where(eq(businessUnits.id, id))
    .returning();
  return updated;
}

export async function updateBusinessUnit(
  id: number,
  data: { code?: string | null; name?: string; status?: string },
) {
  return db.transaction((tx) => updateBusinessUnitWithTx(id, data, tx));
}

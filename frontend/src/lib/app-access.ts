import { Role } from '@tingting/shared';

/**
 * Which roles may REACH the combined-invoice tracking page.
 *
 * Card 20260928_178 asks for this to be verifiable "bằng test phân quyền,
 * không chỉ bằng việc ẩn menu" — by a role test, not by hiding a menu item.
 * Hiding the link proves nothing about the route: the URL is still typed, the
 * item is still reachable, and a refactor that drops a role from the guard
 * would leave the nav looking identical. So the admitted set is a named
 * policy here and the route asks this function, which means a test can pin
 * the policy itself.
 *
 * The split inside the page is deliberate and separate: reaching the page is
 * read access (CUS included), while WRITING is `WRITE_ROLES` on the page,
 * mirroring the server's `requireRoles` gate on write endpoints. Keep the two
 * distinct — widening this list grants CUS the tracker, and only that.
 */
export const INVOICE_TRACKING_ROLES: readonly Role[] = [
  Role.ADMIN,
  Role.MANAGER,
  Role.ACCOUNTANT,
  Role.CUS,
];

/**
 * True when `role` may open /accounting/invoice-tracking.
 *
 * `role` is a plain string, not `Role`, because that is what
 * `getModernRole(user?.role)` actually returns — it is a legacy shim mapping
 * CLERK→CUS and FORWARDER→OPS, and its declared return type is `string`. The
 * route guard used to compare that string against `Role.*` inline, which worked
 * but was untyped; the type error surfaced the moment the comparison moved into
 * a named function. `Role` is a string enum, so membership still compares the
 * same way — this just admits what is really being passed instead of casting.
 */
export function canViewInvoiceTracking(role: string | null | undefined): boolean {
  return role != null && INVOICE_TRACKING_ROLES.includes(role as Role);
}

/**
 * Which roles may REACH the phiếu-thu tracking page (SIL-1465, CR-012
 * CR12-04). Same policy-pin shape as INVOICE_TRACKING_ROLES minus the CUS
 * read-only seat: receipt/expense money is internal, customers never see it.
 * ADMITTED = ADMIN/MANAGER/ACCOUNTANT; the route asks this function so a
 * role test can pin the policy, not just the hidden menu item.
 */
export const RECEIPT_TRACKING_ROLES: readonly Role[] = [
  Role.ADMIN,
  Role.MANAGER,
  Role.ACCOUNTANT,
];

/** True when `role` may open /accounting/receipt-tracking. Same string-role
 *  shim awareness as canViewInvoiceTracking: getModernRole returns a plain
 *  string, and Role is a string enum, so membership compares the same way. */
export function canViewReceiptTracking(role: string | null | undefined): boolean {
  return role != null && RECEIPT_TRACKING_ROLES.includes(role as Role);
}

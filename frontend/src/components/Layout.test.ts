import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Role } from '@tingting/shared';

import {
  getNavItems,
  getNavSections,
  getDefaultOpenSection,
  PRIMARY_SECTION_BY_ROLE,
  resolveInitialSidebarOpen,
  resolveSidebarOpenAtMount,
  COMPACT_DESKTOP_MEDIA_QUERY,
  getPageTitle,
  autoCollapseKeys,
} from './Layout';
import { titleForPath } from '../lib/routes';
import { expenseAccountingViewsFor } from '../features/expense-accounting/ExpenseAccountingWorkspace';

describe('getNavItems', () => {
  it.each([
    [Role.ADMIN, [
      ['Tổng quan', '/dashboard'],
      ['Tổng quan lô hàng', '/shipments'],
      // SIL-1073 (KB Ch3 §3.5.4): the Nợ chứng từ control screen sits beside
      // the lot list it drills into.
      ['Nợ chứng từ', '/shipments/document-debt'],
      ['Kế hoạch tổng quát', '/dispatch'],
      ['Sổ chuyến đi', '/trips'],
      ['Đội xe', '/fleet'],
      ['Báo cáo lãi lỗ', '/finance'],
      ['Phân chia lợi nhuận', '/profit'],
      ['Sổ quỹ / Ngân hàng', '/finance/treasury'],
      ['Kiểm soát lô hàng', '/accounting/chot-debit'],
      ['Ghép bộ Debit', '/accounting/ghep-bo-debit'],
      ['Công nợ phải thu', '/debt'],
      ['Công nợ phải trả', '/payables'],
      ['Chi phí phát sinh', '/expenses'],
      ['Tạm ứng & hoàn ứng', '/advances'],
      ['Đối soát chi phí', '/accounting/hoan-ung'],
      ['Theo dõi hóa đơn', '/accounting/invoice-tracking'],
      ['Theo dõi hoàn cược', '/accounting/deposit-tracker'],
      ['Theo dõi phiếu thu', '/accounting/receipt-tracking'],
      ['Kiểm soát phơi phiếu', '/accounting/phoi-phieu'],
      ['Lương & Chấm công', '/salary'],
      ['Chấm công lái xe', '/timesheet'],
      ['Tổng hợp xếp lệnh tháng', '/timesheet/bao-cao'],
      ['Danh sách nhân sự', '/hr/roster'],
      ['Kỷ luật', '/penalties'],
      ['Khách hàng', '/customers'],
      ['Nhà cung cấp', '/suppliers'],
      ['Tuyến đường', '/config/routes'],
      ['Nhà máy / Kho', '/config/factories'],
      ['Cảng / Bãi', '/config/ports'],
      ['Bảng giá cước', '/config/pricing-tables'],
      ['Trung tâm quản trị', '/admin-center'],
      ['Người dùng', '/users'],
      ['Nhật ký người dùng', '/audit-logs'],
      ['Cài đặt ứng dụng', '/config/app-settings'],
      ['Cấu hình hệ thống', '/config'],
    ]],
    [Role.MANAGER, [
      ['Tổng quan', '/dashboard'],
      ['Tổng quan lô hàng', '/shipments'],
      // SIL-1073 — same operations row as ADMIN: Nợ chứng từ beside the lot list.
      ['Nợ chứng từ', '/shipments/document-debt'],
      ['Kế hoạch tổng quát', '/dispatch'],
      ['Sổ chuyến đi', '/trips'],
      ['Đội xe', '/fleet'],
      ['Báo cáo lãi lỗ', '/finance'],
      ['Phân chia lợi nhuận', '/profit'],
      ['Sổ quỹ / Ngân hàng', '/finance/treasury'],
      ['Công nợ phải thu', '/debt'],
      ['Công nợ phải trả', '/payables'],
      ['Chi phí phát sinh', '/expenses'],
      ['Tạm ứng & hoàn ứng', '/advances'],
      ['Đối soát chi phí', '/accounting/hoan-ung'],
      ['Theo dõi phiếu thu', '/accounting/receipt-tracking'],
      ['Lương & Chấm công', '/salary'],
      ['Chấm công lái xe', '/timesheet'],
      ['Tổng hợp xếp lệnh tháng', '/timesheet/bao-cao'],
      ['Danh sách nhân sự', '/hr/roster'],
      ['Kỷ luật', '/penalties'],
      ['Khách hàng', '/customers'],
      ['Nhà cung cấp', '/suppliers'],
      ['Tuyến đường', '/config/routes'],
      ['Nhà máy / Kho', '/config/factories'],
      ['Cảng / Bãi', '/config/ports'],
      ['Bảng giá cước', '/config/pricing-tables'],
      ['Người dùng', '/users'],
      ['Nhật ký người dùng', '/audit-logs'],
      ['Cấu hình hệ thống', '/config'],
    ]],
    [Role.ACCOUNTANT, [
      ['Tổng quan', '/accounting'],
      ['Theo dõi hóa đơn', '/accounting/invoice-tracking'],
      ['Theo dõi hoàn cược', '/accounting/deposit-tracker'],
      ['Theo dõi phiếu thu', '/accounting/receipt-tracking'],
      ['Kiểm soát phơi phiếu', '/accounting/phoi-phieu'],
      ['Sổ quỹ / Ngân hàng', '/finance/treasury'],
      ['Kiểm soát lô hàng', '/accounting/chot-debit'],
      ['Ghép bộ Debit', '/accounting/ghep-bo-debit'],
      ['Công nợ phải thu', '/debt'],
      ['Công nợ phải trả', '/payables'],
      ['Chi phí phát sinh', '/expenses'],
      ['Tạm ứng & hoàn ứng', '/advances'],
      ['Đối soát chi phí', '/accounting/hoan-ung'],
      ['Lương & Chấm công', '/salary'],
      ['Chấm công lái xe', '/timesheet'],
      ['Đối chiếu chấm công', '/timesheet/doi-chieu'],
      ['Tổng hợp xếp lệnh tháng', '/timesheet/bao-cao'],
      ['Giá dầu theo kỳ', '/config/fuel-price-periods'],
      ['Điều khoản cước theo tuyến', '/config/freight-rate-terms'],
      ['Báo cáo lãi lỗ', '/finance'],
      ['Phân chia lợi nhuận', '/profit'],
      ['Sổ chuyến đi', '/trips'],
      ['Đội xe', '/fleet'],
      ['Kỷ luật', '/penalties'],
      ['Tổng quan lô hàng', '/shipments'],
      // SIL-1073 — Nợ chứng từ is the accountant's operations-row tail, right
      // before the system section (KB §1.2.1 keeps /users out of this menu).
      ['Nợ chứng từ', '/shipments/document-debt'],
      // KB §1.2.1 (audit 24/11) supersedes the 2026-11-19 ruling: kế toán is
      // blocked from the user-management screen — no /users entry, and the
      // casbin `users read` row is gone so nav and server agree.
      ['Nhật ký người dùng', '/audit-logs'],
    ]],
    [Role.DRIVER, [
      ['Hành trình', '/my-trips'],
      ['Thông báo', '/notifications'],
      ['Thu nhập', '/my-earnings'],
      ['Kỷ luật', '/my-penalties'],
    ]],
    [Role.OPS, [
      ['Tổng quan Ops', '/ops'],
      ['Kế hoạch làm hàng', '/ops/orders'],
      ['Theo dõi phương tiện', '/ops/fleet-tracking'],
      ['Quỹ tạm ứng', '/ops/wallet'],
      ['Tạm ứng', '/my-advances'],
      ['Phiếu thanh toán', '/my-settlements'],
    ]],
    [Role.CUS, [
      ['Tổng quan lô hàng', '/shipments'],
      ['Chi tiết lô hàng', '/shipments-detail'],
      ['Chi phí - Quyết toán', '/shipments-debit'],
      // SIL-1073/1107: Nợ chứng từ opens to CUS (team-scoped read) — nav must
      // match the 4-role access the route admits.
      ['Nợ chứng từ', '/shipments/document-debt'],
      ['Theo dõi hóa đơn', '/accounting/invoice-tracking'],
      // Card 20260922_29: Theo dõi hoàn cược removed for CUS — the route
      // guard admits only ADMIN/MANAGER/ACCOUNTANT; nav must not advertise
      // a path the role cannot open.
      ['Chi phí thu hộ cần đối soát', '/recoverable-costs'],
      ['Khách hàng & Đối tác', '/config/customers'],
      ['Tuyến đường', '/config/routes'],
      ['Giá dầu theo kỳ', '/config/fuel-price-periods'],
      ['Nhà máy / Kho', '/config/factories'],
    ]],
    [Role.DISPATCHER, [
      ['Kế hoạch tổng quát', '/dispatch'],
      ['Kế hoạch Chi tiết Xe', '/dispatch-detail'],
      // SIL-694 (id 806): trips open to dispatcher — nav stops omitting it.
      ['Sổ chuyến đi', '/trips'],
      ['Danh mục Xe nội bộ', '/fleet/vehicles'],
      ['Danh mục Tài xế', '/fleet/drivers'],
      ['Xe ngoài', '/fleet/external'],
      ['Nhà thầu', '/suppliers'],
      ['Khách hàng & Đối tác', '/config/customers'],
      ['Tuyến đường', '/config/routes'],
      ['Nhà máy / Kho', '/config/factories'],
      ['Chấm công lái xe', '/timesheet'],
      // SIL-836: the monthly report opens to Điều vận with Kế toán.
      ['Tổng hợp xếp lệnh tháng', '/timesheet/bao-cao'],
    ]],
    [Role.CUSTOMER, [
      ['Lô hàng của tôi', '/portal/shipments'],
      ['Giấy báo nợ', '/portal/debit-notes'],
      ['Sao kê công nợ', '/portal/statement'],
    ]],
  ] as const)('matches the approved exact label and path matrix for %s', (role, expected) => {
    const actual = getNavItems(role, undefined, undefined, ['treasury.read', 'recoverable_costs.read'])
      .map(({ label, path }) => [label, path]);
    expect(actual).toEqual(expected);
  });

  // qa2-008: single source of truth — a sidebar item's label must BE the
  // title of the page it opens (topbar/breadcrumb authority). If a catalog
  // title changes, this pin forces the matrix above to move with it instead
  // of letting the two drift apart again.
  it.each([
    Role.ADMIN,
    Role.MANAGER,
    Role.ACCOUNTANT,
    Role.DISPATCHER,
    Role.CUS,
    Role.OPS,
    Role.DRIVER,
    Role.CUSTOMER,
  ] as const)('derives every sidebar label from the nav-config title for %s', (role) => {
    const items = getNavItems(role, undefined, undefined, ['treasury.read', 'recoverable_costs.read']);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(item.label, `${role} ${item.key} (${item.path})`).toBe(titleForPath(item.path, role));
    }
  });

  it('omits live-route tracking from the dispatcher sidebar without changing its route', () => {
    const items = getNavItems(Role.DISPATCHER);
    expect(items.some((item) => item.path === '/dispatch/live-tracking')).toBe(false);
  });

  it('keeps the Ops navigation usable for legacy FORWARDER sessions', () => {
    expect(getNavItems('FORWARDER')).toEqual(getNavItems(Role.OPS));
    expect(getNavSections('FORWARDER')).toEqual(getNavSections(Role.OPS));
    expect(getDefaultOpenSection('FORWARDER')).toBe('my-work');
  });

  it('puts the dedicated accounting home first for ACCOUNTANT', () => {
    const items = getNavItems(Role.ACCOUNTANT);
    expect(items[0]).toMatchObject({ key: 'accounting', path: '/accounting', label: 'Tổng quan' });
    expect(getNavItems(Role.MANAGER).some((item) => item.key === 'accounting')).toBe(false);
  });

  it('orders sidebar sections around each office role workflow per spec', () => {
    // Spec §5.10 — the single "Công nợ & Dòng tiền" group is split into the
    // 4 spec danh mục, in the slot the old group occupied (after Báo cáo,
    // before Nhân sự).
    // Spec §III.1 — ADMIN/MANAGER section order:
    // Vận hành → Báo cáo → Phơi phiếu → Công nợ vận tải → Quỹ → Khác →
    // Nhân sự → Danh mục → Hệ thống
    expect(getNavSections(Role.ADMIN).map((section) => section.label)).toEqual([
      'Vận hành', 'Báo cáo', 'Phơi phiếu', 'Công nợ vận tải', 'Quỹ', 'Khác',
      'Nhân sự', 'Danh mục', 'Hệ thống',
    ]);
    expect(getNavSections(Role.MANAGER).map((section) => section.label)).toEqual([
      'Vận hành', 'Báo cáo', 'Phơi phiếu', 'Công nợ vận tải', 'Quỹ', 'Khác',
      'Nhân sự', 'Danh mục', 'Hệ thống',
    ]);
    // Spec §III.2 — ACCOUNTANT: the 4 danh mục first, then "Giá & cước" (the
    // pricing master data), Báo cáo → Vận hành liên quan → Hệ thống.
    // "Giá & cước" is deliberately NOT "Danh mục": the spec's own 4 groups
    // already use that word, so a 5th group sharing it reads as a duplicate.
      // Owner ruling 2026-10-12 (QA2-008): Nhan su (Luong & Cham cong,
      // Danh sach nhan su) rides after the 4 danh muc for ACCOUNTANT too.
    expect(getNavSections(Role.ACCOUNTANT).map((section) => section.label)).toEqual([
        'Phơi phiếu', 'Công nợ vận tải', 'Quỹ', 'Khác', 'Nhân sự',
        'Giá & cước', 'Báo cáo', 'Vận hành liên quan', 'Hệ thống',
      ]);
  });

  it('offers the accountant no adminOnly-bounced destination', () => {
    // App.tsx bounces ACCOUNTANT off every adminOnly route (and the
    // non-dispatcher /suppliers branch). Each of these nav keys used to be a
    // silent dead link that re-rendered /accounting unchanged.
    // 'salary' is NOT in this set: /salary is guarded by `officeStaffOnly`,
    // which admits ACCOUNTANT (App.tsx), and GET /api/salary answers 200 for
    // an accountant session. Do not re-add it here.
    // 'trips', 'fleet' and 'penalties' LEFT this set on 2026-10-12 (QA2-002):
    // they are officeStaffOnly/tripDetailOnly, both of which admit ACCOUNTANT
    // by design, so omitting them only hid destinations the deep link already
    // reached. Follow the /salary precedent in 3614f54e, not this list.
    const deadKeys = ['customers', 'suppliers', 'config-pricing'];
    const items = getNavItems(Role.ACCOUNTANT, undefined, undefined, ['treasury.read']);
    for (const key of deadKeys) {
      expect(items.some((item) => item.key === key), key).toBe(false);
    }
    // Every remaining accountant destination must stay reachable: only
    // financeReader/officeStaff/shipmentReader-guarded paths survive
    // (/users left on KB §1.2.1, audit 24/11 — kế toán blocked). The
    // document-debt screen rides the shipment-reader gate (SIL-1073).
    expect(items.map((item) => item.path)).toEqual([
      '/accounting', '/accounting/invoice-tracking', '/accounting/deposit-tracker', '/accounting/receipt-tracking', '/accounting/phoi-phieu', '/finance/treasury', '/accounting/chot-debit', '/accounting/ghep-bo-debit', '/debt', '/payables', '/expenses', '/advances', '/accounting/hoan-ung', '/salary', '/timesheet', '/timesheet/doi-chieu', '/timesheet/bao-cao',
      '/config/fuel-price-periods', '/config/freight-rate-terms',
      '/finance', '/profit', '/trips', '/fleet', '/penalties', '/shipments', '/shipments/document-debt', '/audit-logs',
    ]);
  });

  it('removes the inaccessible dispatch route from the accountant sidebar', () => {
    expect(getNavItems(Role.ACCOUNTANT).some((item) => item.key === 'dispatch')).toBe(false);
    expect(getNavItems(Role.MANAGER).some((item) => item.key === 'dispatch')).toBe(true);
  });

  it('keeps the approved operations order while omitting unavailable actions', () => {
    // Spec §III.1 ADMIN/MANAGER operations order:
    // Tổng quan lô hàng → Nợ chứng từ (SIL-1073) → Phân bổ Phương tiện →
    // Sổ chuyến đi → Quản lý Đội xe
    const adminOperations = getNavItems(Role.ADMIN)
      .filter((item) => item.section === 'operations')
      .map((item) => item.key);
    const accountantOperations = getNavItems(Role.ACCOUNTANT)
      .filter((item) => item.section === 'operations')
      .map((item) => item.key);
    expect(adminOperations).toEqual(['shipments', 'document-debt', 'dispatch', 'trips', 'fleet']);
    // QA2-002: trips/fleet/penalties are officeStaffOnly/tripDetailOnly, both
    // of which admit ACCOUNTANT — the accountant operations row now mirrors the
    // admin set minus 'dispatch' (which no accountant may open), with the
    // SIL-1073 document-debt screen tailing the row.
    expect(accountantOperations).toEqual(['trips', 'fleet', 'penalties', 'shipments', 'document-debt']);
  });

  it('keeps every role menu structurally complete and free of duplicate destinations', () => {
    for (const role of Object.values(Role)) {
      const items = getNavItems(role, undefined, undefined, ['treasury.read', 'recoverable_costs.read']);
      const sections = new Set(getNavSections(role).map((section) => section.key));
      const keys = items.map((item) => item.key);
      expect(new Set(keys).size, role).toBe(keys.length);
      expect(items.every((item) => !item.section || sections.has(item.section)), role).toBe(true);
    }
  });

  it('keeps every sidebar label Vietnamese-only without parenthetical aliases', () => {
    for (const role of Object.values(Role)) {
      const labels = getNavItems(role, undefined, undefined, ['treasury.read', 'recoverable_costs.read'])
        .map((item) => item.label);
      expect(labels.some((label) => /[()]/.test(label)), role).toBe(false);
      expect(labels.some((label) => /\b(Fleet|Approve|Audit|Subcontractors|Debit Notes)\b/i.test(label)), role).toBe(false);
    }
  });

  it('keeps Tổng Quan Kế Toán as the accountant’s only sidebar home', () => {
    const items = getNavItems(Role.ACCOUNTANT, undefined, undefined, ['executive_dashboard.read']);
    expect(items.filter((item) => !item.section).map((item) => item.label)).toEqual(['Tổng quan']);
    expect(items.some((item) => item.key === 'dashboard')).toBe(false);
  });
  it('includes audit logs for ACCOUNTANT in the shared office nav source', () => {
    const items = getNavItems(Role.ACCOUNTANT);
    expect(items.some((item) => item.key === 'audit-logs' && item.path === '/audit-logs')).toBe(true);
  });

  it('exposes the phoi-phieu control page to ACCOUNTANT and ADMIN only (20260922_5)', () => {
    for (const role of [Role.ADMIN, Role.ACCOUNTANT]) {
      expect(getNavItems(role).find((item) => item.key === 'phoi-phieu'), role)
        .toEqual(expect.objectContaining({ label: 'Kiểm soát phơi phiếu', path: '/accounting/phoi-phieu' }));
    }
    for (const role of [Role.MANAGER, Role.DISPATCHER, Role.CUS, Role.OPS, Role.DRIVER, Role.CUSTOMER]) {
      expect(getNavItems(role).some((item) => item.key === 'phoi-phieu'), role).toBe(false);
    }
  });

  it('exposes the Kiểm soát lô hàng board to ACCOUNTANT and ADMIN only (20260921_21; ticket 18/11 renames it sentence-case and puts it ABOVE Công nợ phải thu)', () => {
    for (const role of [Role.ADMIN, Role.ACCOUNTANT]) {
      expect(getNavItems(role).find((item) => item.key === 'chot-debit'), role)
        .toEqual(expect.objectContaining({ label: 'Kiểm soát lô hàng', path: '/accounting/chot-debit', section: 'accounting-cong-no' }));
    }
    for (const role of [Role.MANAGER, Role.DISPATCHER, Role.CUS, Role.OPS, Role.DRIVER, Role.CUSTOMER]) {
      expect(getNavItems(role).some((item) => item.key === 'chot-debit'), role).toBe(false);
    }
  });

  it('exposes Ghép bộ Debit immediately BELOW Kiểm soát lô hàng for ADMIN and ACCOUNTANT (ticket 18/11 Task 2.3)', () => {
    for (const role of [Role.ADMIN, Role.ACCOUNTANT]) {
      const items = getNavItems(role);
      const merge = items.find((item) => item.key === 'ghep-bo-debit');
      expect(merge, role).toEqual(expect.objectContaining({ label: 'Ghép bộ Debit', path: '/accounting/ghep-bo-debit', section: 'accounting-cong-no' }));
      expect(items.findIndex((item) => item.key === 'ghep-bo-debit'), role)
        .toBe(items.findIndex((item) => item.key === 'chot-debit') + 1);
    }
    for (const role of [Role.MANAGER, Role.DISPATCHER, Role.CUS, Role.OPS, Role.DRIVER, Role.CUSTOMER]) {
      expect(getNavItems(role).some((item) => item.key === 'ghep-bo-debit'), role).toBe(false);
    }
  });

  it('shows the pending-advance approval tab to the approving office roles only', () => {
    // KP-148 — bước phê duyệt tạm ứng quay lại: tab "Tạm ứng chờ duyệt" hiện
    // cho vai trò có quyền duyệt (ACCOUNTANT/ADMIN/MANAGER) và không hiện cho OPS.
    expect(expenseAccountingViewsFor(Role.ACCOUNTANT).some((view) => view.id === 'pending-advances' && view.label === 'Tạm ứng chờ duyệt')).toBe(true);
    expect(expenseAccountingViewsFor(Role.ADMIN).some((view) => view.id === 'pending-advances')).toBe(true);
    expect(expenseAccountingViewsFor(Role.OPS).some((view) => view.id === 'pending-advances')).toBe(false);
  });

  it('uses one canonical advance workspace item for office roles', () => {
    const items = getNavItems(Role.ADMIN);
    expect(items.filter((item) => item.key === 'advances')).toEqual([
      expect.objectContaining({
        label: 'Tạm ứng & hoàn ứng',
        path: '/advances',
      }),
    ]);
    expect(items.some((item) => item.key === 'advance-settlements')).toBe(false);
  });

  it('keeps admin-only app settings out of the ACCOUNTANT nav', () => {
    const items = getNavItems(Role.ACCOUNTANT);
    expect(items.some((item) => item.key === 'app-settings')).toBe(false);
  });

  it('gives CUS a shipment-first scoped workflow without broad finance links', () => {
    // recoverable-costs left the CUS clerk's hands (2026-09-06): the role no
    // longer carries recoverable_costs.* capabilities (policy.csv), so the
    // default CUS capability set must render no reconciliation entry.
    const items = getNavItems(Role.CUS, undefined, undefined, []);
    expect(items[0]).toEqual(expect.objectContaining({ key: 'shipments', path: '/shipments' }));
    expect(items.some((item) => item.key === 'recoverable-costs')).toBe(false);
    expect(items.some((item) => ['debt', 'payables', 'treasury', 'profit'].includes(item.key))).toBe(false);
  });

  it('shows CUS only the document-ops and catalog items without the recoverable-costs capability', () => {
    const items = getNavItems(Role.CUS);
    expect(items.map(({ key }) => key)).toEqual(['shipments', 'shipment-containers', 'shipment-debit', 'document-debt', 'invoice-tracking', 'customers', 'config-routes', 'config-fuel-price-periods', 'config-factories']);
    expect(items[1]).toEqual(expect.objectContaining({ key: 'shipment-containers', path: '/shipments-detail' }));
  });

  it('shows workflow links when the role has the required capability', () => {
    expect(getNavItems(Role.ACCOUNTANT, undefined, undefined, ['treasury.read'])
      .some((item) => item.key === 'treasury')).toBe(true);
  });

  it('keeps the executive dashboard out of the active ACCOUNTANT workspace', () => {
    const items = getNavItems(Role.ACCOUNTANT, undefined, undefined, ['treasury.read']);
    expect(items.some((item) => item.key === 'dashboard')).toBe(false);
    expect(items[0]).toEqual(expect.objectContaining({ key: 'accounting' }));
  });
});

describe('kế toán danh mục (spec 5.10)', () => {
  const PHƠI_PHIEU = 'accounting-phoi-phieu';
  const CÔNG_NỢ = 'accounting-cong-no';
  const QUỸ = 'accounting-quy';
  const KHÁC = 'accounting-khac';
  const DANH_MỤC = [PHƠI_PHIEU, CÔNG_NỢ, QUỸ, KHÁC] as const;

  const itemsFor = (role: Role, section: string) =>
    getNavItems(role, undefined, undefined, ['treasury.read', 'recoverable_costs.read'])
      .filter((item) => item.section === section)
      .map((item) => item.key);

  it('gives the 4 danh mục their exact spec labels for every accounting role', () => {
    for (const role of [Role.ADMIN, Role.MANAGER, Role.ACCOUNTANT]) {
      const labelled = getNavSections(role)
        .filter((section) => (DANH_MỤC as readonly string[]).includes(section.key))
        .map((section) => section.label);
      expect(labelled, role).toEqual(['Phơi phiếu', 'Công nợ vận tải', 'Quỹ', 'Khác']);
    }
  });

  it('routes every spec screen to its spec danh mục', () => {
    expect(itemsFor(Role.ADMIN, PHƠI_PHIEU)).toEqual([
      'expenses', 'advances', 'hoan-ung', 'invoice-tracking', 'deposit-tracker', 'receipt-tracking', 'phoi-phieu',
    ]);
    // Ticket 18/11 Task 2.1 — 'Kiểm soát lô hàng' TRÊN 'Công nợ phải thu'
    // (supersedes SIL-772's after-receivables order); Task 2.3 — 'Ghép bộ
    // Debit' ngay dưới nó.
    expect(itemsFor(Role.ADMIN, CÔNG_NỢ)).toEqual(['chot-debit', 'ghep-bo-debit', 'debt', 'payables']);
    expect(itemsFor(Role.ADMIN, QUỸ)).toEqual(['treasury']);
    // Owner ruling 2026-10-12 (QA2-008): the HR items moved to Nhân sự —
    // the Khác danh mục is empty for the sidebar and self-hides.
    expect(itemsFor(Role.ADMIN, KHÁC)).toEqual([]);
    expect(itemsFor(Role.ADMIN, 'hr')).toEqual(['salary', 'timesheet', 'timesheet-report', 'hr-roster', 'penalties']);

    expect(itemsFor(Role.MANAGER, PHƠI_PHIEU)).toEqual(['expenses', 'advances', 'hoan-ung', 'receipt-tracking']);
    expect(itemsFor(Role.MANAGER, CÔNG_NỢ)).toEqual(['debt', 'payables']);
    expect(itemsFor(Role.MANAGER, QUỸ)).toEqual(['treasury']);
    expect(itemsFor(Role.MANAGER, KHÁC)).toEqual([]);
    expect(itemsFor(Role.MANAGER, 'hr')).toEqual(['salary', 'timesheet', 'timesheet-report', 'hr-roster', 'penalties']);

    expect(itemsFor(Role.ACCOUNTANT, KHÁC)).toEqual([]);
    expect(itemsFor(Role.ACCOUNTANT, 'hr')).toEqual(['salary', 'timesheet', 'timesheet-reconciliation', 'timesheet-report']);

    expect(itemsFor(Role.ACCOUNTANT, PHƠI_PHIEU)).toEqual([
      'invoice-tracking', 'deposit-tracker', 'receipt-tracking', 'phoi-phieu',
      'expenses', 'advances', 'hoan-ung',
    ]);
    expect(itemsFor(Role.ACCOUNTANT, CÔNG_NỢ)).toEqual(['chot-debit', 'ghep-bo-debit', 'debt', 'payables']);
    expect(itemsFor(Role.ACCOUNTANT, QUỸ)).toEqual(['treasury']);
  });

  it('loses no spec screen and double-places none across the 4 danh mục', () => {
    // Owner ruling 2026-10-12 (QA2-008): salary + hr-roster moved to the HR
    // group, so the danh-muc union no longer carries them — but they must
    // still exist exactly once somewhere for every role that can reach them.
    const expected: Record<string, string[]> = {
      [Role.ADMIN]: [
        'phoi-phieu', 'expenses', 'invoice-tracking', 'deposit-tracker', 'receipt-tracking', 'advances',
        'hoan-ung', 'chot-debit', 'ghep-bo-debit', 'debt', 'payables', 'treasury',
      ],
      [Role.MANAGER]: [
        'expenses', 'advances', 'hoan-ung', 'receipt-tracking', 'debt', 'payables', 'treasury',
      ],
      [Role.ACCOUNTANT]: [
        'phoi-phieu', 'expenses', 'invoice-tracking', 'deposit-tracker', 'receipt-tracking', 'advances',
        'hoan-ung', 'chot-debit', 'ghep-bo-debit', 'debt', 'payables', 'treasury',
      ],
    };
    for (const [role, expectedKeys] of Object.entries(expected)) {
      const union = DANH_MỤC.flatMap((section) => itemsFor(role as Role, section));
      expect([...union].sort(), role).toEqual([...expectedKeys].sort());
      // No screen may be counted twice (or thrice) by the split.
      expect(new Set(union).size, role).toBe(union.length);
      const allKeys = getNavItems(role as Role).map((item) => item.key);
      // The HR roster left the accountant seat — personnel PII is MANAGER+.
      expect(allKeys.filter(k => k === 'salary' || k === 'hr-roster').sort(), role)
        .toEqual(role === Role.ACCOUNTANT ? ['salary'] : ['hr-roster', 'salary']);
    }
  });

  it('keeps each role’s pricing master data out of the 4 danh mục but still rendered', () => {
    // config-fuel-price-periods / config-freight-rate-terms are ACCOUNTANT-only
    // pricing master data, not a spec danh mục — they sit in 'Giá & cước'.
    for (const section of DANH_MỤC) {
      expect(itemsFor(Role.ACCOUNTANT, section)).not.toContain('config-fuel-price-periods');
      expect(itemsFor(Role.ACCOUNTANT, section)).not.toContain('config-freight-rate-terms');
    }
    expect(itemsFor(Role.ACCOUNTANT, 'master-data')).toEqual([
      'config-fuel-price-periods', 'config-freight-rate-terms',
    ]);
  });

  it('leaves the CUS invoice-tracking entry in the CUS reconciliation group', () => {
    // CUS is not an accounting role: the read-only invoice page stays where
    // it was, and the CUS menu must not gain any accounting danh mục.
    const cusInvoice = getNavItems(Role.CUS).find((item) => item.key === 'invoice-tracking');
    expect(cusInvoice).toEqual(expect.objectContaining({ path: '/accounting/invoice-tracking' }));
    expect(cusInvoice?.section).toBe('reconciliation');
    for (const section of DANH_MỤC) {
      expect(itemsFor(Role.CUS, section), section).toEqual([]);
    }
  });

  it('grants the 4 danh mục only to the roles that own accounting screens', () => {
    for (const role of [Role.CUS, Role.DISPATCHER, Role.OPS, Role.DRIVER, Role.CUSTOMER]) {
      const keys = getNavSections(role).map((section) => section.key);
      for (const section of DANH_MỤC) {
        expect(keys, `${role}/${section}`).not.toContain(section);
      }
    }
  });

  it('renders nothing for a danh mục the role has no item in', () => {
    // The section stays listed for the role, but filters to zero items, which
    // Sidebar skips. Reachable via the capability gate: without
    // `treasury.read` the Quỹ danh mục owns no item.
    expect(getNavSections(Role.ADMIN).map((section) => section.key)).toContain(QUỸ);
    expect(getNavItems(Role.ADMIN, undefined, undefined, [])
      .filter((item) => item.section === QUỸ)).toEqual([]);
  });

  it('gives ACCOUNTANT a non-empty Khác danh mục holding Lương & Chấm công and Danh sách nhân sự', () => {
    // Spec §5.10 puts bảng chấm công + bảng lương in KHÁC. /salary is guarded
    // by `officeStaffOnly` in App.tsx, which admits ACCOUNTANT, so the entry is
    // a real destination and the danh mục must not render empty for them.
    // Danh sách nhân sự left the accountant seat — the roster is personnel PII
    // (MANAGER+ only; the API refuses the accountant read).
    expect(itemsFor(Role.ACCOUNTANT, KHÁC)).toEqual([]);
    expect(itemsFor(Role.ACCOUNTANT, 'hr')).toEqual(['salary', 'timesheet', 'timesheet-reconciliation', 'timesheet-report']);
    expect(getNavSections(Role.ACCOUNTANT).map((section) => section.key)).toContain(KHÁC);
  });
});

describe('getPageTitle', () => {
  it('uses dispatcher language for the shared supplier route', () => {
    expect(getPageTitle('/suppliers', Role.DISPATCHER)).toBe('Nhà thầu');
    expect(getPageTitle('/suppliers', Role.ADMIN)).toBe('Nhà cung cấp');
  });
});

describe('getDefaultOpenSection / PRIMARY_SECTION_BY_ROLE', () => {
  it('covers every supported role with a primary section per spec §II', () => {
    // ADMIN/MANAGER → Vận hành; ACCOUNTANT → Phơi phiếu (the first of the
    // 4 accounting danh mục, spec §5.10 — the old 'financials' group is
    // gone); DISPATCHER → Điều độ Phương tiện; CUS → Nghiệp vụ Chứng từ;
    // OPS/DRIVER → Công việc của tôi; CUSTOMER → Portal.
    expect(PRIMARY_SECTION_BY_ROLE).toEqual({
      ADMIN: 'operations',
      MANAGER: 'operations',
      ACCOUNTANT: 'accounting-phoi-phieu',
      DISPATCHER: 'dispatch-planning',
      CUS: 'document-ops',
      OPS: 'my-work',
      DRIVER: 'my-work',
      CUSTOMER: 'portal',
    });
  });

  it.each([
    [Role.ADMIN, 'operations'],
    [Role.MANAGER, 'operations'],
    [Role.ACCOUNTANT, 'accounting-phoi-phieu'],
    [Role.DISPATCHER, 'dispatch-planning'],
    [Role.CUS, 'document-ops'],
    [Role.OPS, 'my-work'],
    [Role.DRIVER, 'my-work'],
    [Role.CUSTOMER, 'portal'],
  ] as const)('returns the spec-defined primary section for %s', (role, expected) => {
    expect(getDefaultOpenSection(role)).toBe(expected);
  });

  it('keeps every role primary section inside that role’s rendered section list', () => {
    for (const role of Object.values(Role)) {
      const primary = getDefaultOpenSection(role);
      if (!primary) continue;
      expect(getNavSections(role).map((section) => section.key), role).toContain(primary);
    }
  });

  it('returns undefined for unknown / empty role so callers can fall back', () => {
    expect(getDefaultOpenSection(undefined)).toBeUndefined();
    expect(getDefaultOpenSection('')).toBeUndefined();
    expect(getDefaultOpenSection('NOT_A_ROLE' as unknown as Role)).toBeUndefined();
  });
});

describe('resolveInitialSidebarOpen / COMPACT_DESKTOP_MEDIA_QUERY', () => {
  it('starts with the sidebar open only on wide desktop viewports (≥1440px)', () => {
    expect(resolveInitialSidebarOpen(1920)).toBe(true);
    expect(resolveInitialSidebarOpen(1440)).toBe(true);
    expect(resolveInitialSidebarOpen(1439)).toBe(false);
    expect(resolveInitialSidebarOpen(1280)).toBe(false);
    expect(resolveInitialSidebarOpen(1024)).toBe(false);
  });

  it('scopes the compact-desktop range to 1024–1439px so mobile (≤1023px) stays untouched', () => {
    expect(COMPACT_DESKTOP_MEDIA_QUERY).toBe('(min-width: 1024px) and (max-width: 1439px)');
  });
});

// SIL-990 — the stored open choice is a DESKTOP preference. Reading it into
// the drawer parked a 248px pane + the dark overlay over the page on every
// load at 768px and at 390px (audit tablet 25/11, Mục 0.1).
describe('resolveSidebarOpenAtMount — the drawer band never starts open', () => {
  it('ignores a stored "pinned open" choice below 1024px', () => {
    expect(resolveSidebarOpenAtMount('1', true, 768)).toBe(false);
    expect(resolveSidebarOpenAtMount('1', true, 390)).toBe(false);
    expect(resolveSidebarOpenAtMount('0', true, 768)).toBe(false);
  });

  it('honours the stored choice on the desktop rail', () => {
    expect(resolveSidebarOpenAtMount('1', false, 1440)).toBe(true);
    expect(resolveSidebarOpenAtMount('0', false, 1440)).toBe(false);
  });

  it('falls back to the viewport default when no choice was stored', () => {
    expect(resolveSidebarOpenAtMount(null, false, 1440)).toBe(true);
    expect(resolveSidebarOpenAtMount(null, false, 1280)).toBe(false);
    expect(resolveSidebarOpenAtMount(null, true, 1440)).toBe(false);
  });
});

// ── SIL-840 — rail Kế toán giữ mở mọi nhóm (miễn fit-collapse) ──────────────
// P0 16/11 (ngocntm): fit-collapse thu về đúng 1 nhóm mở tại load, Quỹ /
// Nhân sự / Giá & cước / Báo cáo rơi vào trạng thái đóng — QA đọc đó là
// "đang ẩn / không mở được màn con". Vai trò KẾ TOÁN không bao giờ fit-collapse.
describe('autoCollapseKeys — SIL-840 exemption', () => {
  const accountantSections = [
    'accounting-phoi-phieu', 'accounting-cong-no', 'accounting-quy', 'accounting-khac',
    'hr', 'master-data', 'reports', 'operations', 'system',
  ] as const;

  it('the accountant rail collapses nothing even when the content overflows the nav', () => {
    expect(autoCollapseKeys(Role.ACCOUNTANT, true, accountantSections, 'accounting-phoi-phieu')).toEqual([]);
    expect(autoCollapseKeys('ACCOUNTANT', true, accountantSections, undefined)).toEqual([]);
  });

  it('every other role keeps the fit-collapse — all sections but the preferred one', () => {
    expect(autoCollapseKeys(Role.ADMIN, true, accountantSections, 'accounting-phoi-phieu'))
      .toEqual(['accounting-cong-no', 'accounting-quy', 'accounting-khac', 'hr', 'master-data', 'reports', 'operations', 'system']);
    expect(autoCollapseKeys(Role.MANAGER, true, ['operations', 'reports', 'system'], 'operations'))
      .toEqual(['reports', 'system']);
    expect(autoCollapseKeys(Role.DRIVER, true, ['my-work'], 'my-work')).toEqual([]);
  });

  it('content that fits collapses nothing for any role', () => {
    expect(autoCollapseKeys(Role.ADMIN, false, accountantSections, 'operations')).toEqual([]);
    expect(autoCollapseKeys(Role.ACCOUNTANT, false, accountantSections, 'accounting-phoi-phieu')).toEqual([]);
    expect(autoCollapseKeys(undefined, true, accountantSections, 'operations'))
      .toEqual(['accounting-phoi-phieu', 'accounting-cong-no', 'accounting-quy', 'accounting-khac', 'hr', 'master-data', 'reports', 'system']);
  });
});

// ── SIL-1067 — /dispatch-detail page entry must not park focus ──────────────
// The fullwidth-sidebar policy closes the sidebar as a NAVIGATION side
// effect. Before the fix it shared the drawer's user-close path, whose
// mobile branch returned focus to the ≡ toggle — so loading /dispatch-detail
// at 390/360 landed document.activeElement on "Mở menu điều hướng" with its
// 2px :focus-visible ring stuck on. The wiring contract: the policy hook
// receives the focus-free close; the user's own drawer close keeps the
// opener-return (the mobile ✕/Esc contract).
const layoutSource = readFileSync(resolve(process.cwd(), 'src/components/Layout.tsx'), 'utf8');

describe('SIL-1067 — the dispatch-detail entry close never restores focus', () => {
  it('wires the fullwidth-sidebar policy to the focus-free close', () => {
    expect(layoutSource).toMatch(
      /useDispatchFullwidthSidebar\(location\.pathname, closeSidebarOnPolicyEntry\)/,
    );
  });

  it('the policy close carries no focus restore; the user close keeps it', () => {
    const policyBody = layoutSource.match(
      /const closeSidebarOnPolicyEntry = useCallback\(\(\) => \{([\s\S]*?)\}, \[\]\);/,
    )?.[1] ?? '';
    expect(policyBody, 'the policy close callback must exist').not.toBe('');
    expect(policyBody).not.toMatch(/menuButtonRef|\.focus\(/);

    // The drawer's ✕/Esc close keeps its SIL opener-return contract.
    const userCloseBody = layoutSource.match(
      /const closeSidebar = useCallback\(\(\) => \{([\s\S]*?)\}, \[\]\);/,
    )?.[1] ?? '';
    expect(userCloseBody, 'the user close callback must exist').not.toBe('');
    expect(userCloseBody).toMatch(/menuButtonRef\.current\?\.focus\(\)/);
  });
});

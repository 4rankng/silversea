import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ShipmentCusContainerFlatResponse, ShipmentCusWorkspaceDetail } from '@tingting/shared';
import { formatVietnamDateInput } from '../lib/shipment-operations';

// This page renders several segmented datetime fields (5 inputs + trigger
// each); full-workspace tests sit at the 5s default boundary.
vi.setConfig({ testTimeout: 15000 });

const { apiGet, apiPost, apiPut, toastMock } = vi.hoisted(() => ({ apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), toastMock: vi.fn() }));
vi.mock('../components/shared/Toast', () => ({
  useToast: () => ({ toast: toastMock }),
  // SIL-335: useCusDetail mount calls useToastOptional() for the best-effort
  // carrier-catalog warning — same mock recipe the SIL-555/629 drawer fixes adopted.
  useToastOptional: () => ({ toast: toastMock }),
}));
vi.mock('../lib/api', () => ({
  api: { get: apiGet, post: apiPost, put: apiPut },
  ApiError: class ApiError extends Error {
    constructor(public readonly status: number, public readonly raw: unknown, message: string) { super(message); }
  },
}));

import { ApiError } from '../lib/api';
import ShipmentContainersPage from './ShipmentContainersPage';

const today = formatVietnamDateInput(new Date());
const tomorrow = formatVietnamDateInput(new Date(Date.now() + 86_400_000));
const directContainerAccess = {
  operationalSiteId: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
  containerNumber: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
  containerTypeId: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
  cargoWeightKg: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
  cargoVolumeCbm: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
  routeId: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
  liftSiteId: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
  dropoffSiteId: { mode: 'DIRECT' as const, reason: 'Có thể sửa.' },
};
const directShipmentAccess = Object.fromEntries([
  'customerId', 'factoryName', 'routeId', 'deliveryLocation', 'blNumber', 'bookingRef', 'declarationNumber', 'tradeDirection', 'shippingLineName',
  'packageCount', 'packageType', 'cargoWeightKg', 'cargoVolumeCbm', 'customsCutoffAt', 'closingAt', 'plannedReturnAt', 'customerNotes', 'operationalNotes',
].map((key) => [key, { mode: 'DIRECT', reason: 'Có thể sửa.' }])) as ShipmentCusWorkspaceDetail['summary']['fieldAccess'];
const response: ShipmentCusContainerFlatResponse = {
  page: 1,
  limit: 20,
  total: 2,
  totalPages: 1,
  filterOptions: { customers: [{ id: 7, name: 'Công ty Silver Sea' }] },
  items: [
    {
      id: 11, shipmentId: 1, shipmentVersion: 4, ordinal: 1, customerId: 7, isAdHoc: false,
      customerName: 'Công ty Silver Sea',
      // Ticket 18/11 Task 1.2 — creator rides the wire; fixture owns none.
      creatorName: null, creatorCode: null,
      factoryName: 'Nhà máy Hải Phòng', routeName: 'Đình Vũ → Hải Phòng',
      billOrBookNumber: 'BILL-12345', declarationNumber: 'TK-001', shippingLineName: 'MSC', isCombined: true, classification: 'COMBINED', direction: 'IMPORT',
      containerNumber: 'CONT-001', containerTypeLabel: '40HC', dispatchStatus: 'AWAITING_VEHICLE', carrierName: 'SilverSea', carrierType: null, plateNumber: '30H-123.45',
      tripId: null, tripStatus: null, tripDepartureDate: null,
      actualTruckNo: null, billingTruckNo: null, revVehicleClassCode: null, costVehicleClassCode: null,
      liftSite: 'Bãi CY', dropoffSite: 'Nhà máy Hải Phòng', transportDate: today, closingAt: null, plannedReturnAt: `${today}T08:00:00.000Z`, customerAppointmentAt: null,
      customerNotes: 'Lưu ca sáng', operationalNotes: 'Ưu tiên cổng 2', shipmentScheduleEditable: false, shipmentNotesEditable: false,
      informationStatus: 'COMPLETE', missingFields: [],
      raw: { containerNumber: 'CONT-001', containerTypeId: 1, cargoWeightKg: '25000', cargoVolumeCbm: '52.5' }, fieldAccess: directContainerAccess,
      shipmentFieldAccess: directShipmentAccess,
      carrierEditable: false, plateEditable: false, liftSiteEditable: false, dropoffSiteEditable: false, routeEditable: false, customerAppointmentEditable: false, scheduleEditable: false,
    },
    {
      id: 12, shipmentId: 2, shipmentVersion: 7, ordinal: 1, customerId: 7, isAdHoc: false,
      customerName: 'Công ty Silver Sea', creatorName: null, creatorCode: null,
      factoryName: 'Nhà máy Hưng Yên', routeName: 'Cảng → Hưng Yên',
      billOrBookNumber: 'BOOK-67890', declarationNumber: null, shippingLineName: 'CMA CGM', isCombined: false, classification: 'DOUBLE', direction: 'EXPORT',
      containerNumber: 'CONT-002', containerTypeLabel: '20DC', dispatchStatus: 'AWAITING_VEHICLE', carrierName: null, carrierType: null, plateNumber: null,
      tripId: null, tripStatus: null, tripDepartureDate: null,
      actualTruckNo: null, billingTruckNo: null, revVehicleClassCode: null, costVehicleClassCode: null,
      liftSite: null, dropoffSite: null, transportDate: null, closingAt: null, plannedReturnAt: null, customerAppointmentAt: null,
      customerNotes: null, operationalNotes: null, shipmentScheduleEditable: true, shipmentNotesEditable: true,
      informationStatus: 'MISSING', missingFields: [
        { code: 'TRANSPORT_DATE', label: 'Ngày vận chuyển' },
        { code: 'LIFT_SITE', label: 'Điểm nhận hàng' },
        { code: 'DROPOFF_SITE', label: 'Điểm trả hàng' },
        { code: 'APPOINTMENT', label: 'Lịch hẹn' },
      ],
      raw: { containerNumber: 'CONT-002', containerTypeId: 2, cargoWeightKg: null, cargoVolumeCbm: null }, fieldAccess: directContainerAccess,
      shipmentFieldAccess: directShipmentAccess,
      carrierEditable: true, plateEditable: true, liftSiteEditable: true, dropoffSiteEditable: true, routeEditable: true, customerAppointmentEditable: true, scheduleEditable: true,
    },
  ],
};

const detail = {
  summary: {
    id: 2, version: 7, transportDate: null, closingAt: null, plannedReturnAt: null,
    customerNotes: null, operationalNotes: null, operational: { transportDateEditable: true },
    raw: { customerId: 7, factoryName: 'Nhà máy Hưng Yên', routeId: 2, deliveryLocation: null, blNumber: null, bookingRef: 'BOOK-67890', declarationNumber: null, tradeDirection: 'EXPORT', shippingLineName: 'CMA CGM', packageCount: null, packageType: null, cargoWeightKg: null, cargoVolumeCbm: null, customsCutoffAt: null, closingAt: null, plannedReturnAt: null, customerNotes: null, operationalNotes: null, declarationId: null, declarationIssuedAt: null, declarationScope: null, declarationNote: null },
    fieldAccess: directShipmentAccess,
  },
  containers: [{
    id: 12, ordinal: 1, containerNumber: 'CONT-002', liftSiteId: 31, liftSite: 'Bãi CY', dropoffSiteId: 32, dropoffSite: 'Nhà máy Hưng Yên',
    externalCarrierId: null, externalCarrierVehicleId: null, plateNumber: null, customerAppointmentAt: null, shipmentVersion: 7,
    permissions: { carrierEditable: true, plateEditable: true, containerTypeEditable: true, liftSiteEditable: true, dropoffSiteEditable: true, customerAppointmentEditable: true },
    raw: { containerNumber: 'CONT-002', containerTypeId: 2, cargoWeightKg: null, cargoVolumeCbm: null },
    fieldAccess: { ...directContainerAccess, carrierType: { mode: 'DIRECT', reason: 'Có thể sửa.' }, externalCarrierId: { mode: 'DIRECT', reason: 'Có thể sửa.' }, externalCarrierVehicleId: { mode: 'DIRECT', reason: 'Có thể sửa.' }, plateNumber: { mode: 'DIRECT', reason: 'Có thể sửa.' }, liftSiteId: { mode: 'DIRECT', reason: 'Có thể sửa.' }, dropoffSiteId: { mode: 'DIRECT', reason: 'Có thể sửa.' }, customerAppointmentAt: { mode: 'DIRECT', reason: 'Có thể sửa.' } },
  }],
  selectors: {
    routes: [{ id: 2, name: 'Cảng → Hưng Yên', label: 'Cảng → Hưng Yên' }],
    operationalSites: [
      { id: 31, siteType: 'WAREHOUSE', code: 'CY', name: 'Bãi CY', label: 'CY · Bãi CY' },
      { id: 32, siteType: 'FACTORY', code: 'HY', name: 'Nhà máy Hưng Yên', label: 'HY · Nhà máy Hưng Yên' },
      { id: 33, siteType: 'WAREHOUSE', code: 'DV', name: 'Cảng Đình Vũ', label: 'DV · Cảng Đình Vũ' },
    ],
    externalCarriers: [{ id: 41, name: 'Nhà xe Bắc', shortName: null, label: 'Nhà xe Bắc' }],
    carrierVehicles: [{ id: 51, carrierId: 41, licensePlate: '15C-123.45', label: '15C-123.45' }],
    containerTypes: [],
    ports: [
      { id: 31, code: 'CY', name: 'Bãi CY', label: 'CY · Bãi CY' },
      { id: 32, code: 'HY', name: 'Cảng Hưng Yên', label: 'HY · Cảng Hưng Yên' },
      { id: 33, code: 'DV', name: 'Cảng Đình Vũ', label: 'DV · Cảng Đình Vũ' },
    ],
  },
} as unknown as ShipmentCusWorkspaceDetail;

beforeEach(() => {
  window.localStorage.clear();
  apiGet.mockReset();
  apiPost.mockReset();
  apiPut.mockReset();
});

describe('ShipmentContainersPage — DOCX container workboard', () => {
  it('loads today by default and renders the seven multi-line groups with warning semantics', async () => {
    // SIL-863: the explicit empty stored choice restores the FULL column set
    // (Ghi chú included) — this test reads the notes cell; the spec-TEN
    // default has its own test below.
    window.localStorage.setItem('cus-containers-hidden-cols', '[]');
    apiGet.mockResolvedValueOnce(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    expect(await screen.findByText('CONT-001')).toBeTruthy();
    // Ghi chú is now BEFORE Trạng thái (customer feedback L2 — 24/08/2026,
    // re-applied after a rebase). FB-113 v2: the documents group is four
    // headed columns in the QA order (Số Bill/Booking → Số tờ khai →
    // Nhập/Xuất → Hãng tàu).
    const headers = screen.getAllByRole('columnheader').map((el) => el.textContent);
    expect(headers).toEqual([
      // SIL-945 (KB §3.1.7): the group band row leads the columnheader
      // order; its leaf sub-columns sit between Phân xe and Ghi chú.
      'Cước đầu ra',
      'Cước đầu vào',
      'Phí chi hộ',
      'Khách hàng & lộ trình',
      'Bill/Booking',
      'Số tờ khai',
      'Nhập/Xuất',
      'Hãng tàu',
      'Thông số container',
      'Nâng / hạ',
      'Lịch trình',
      'Phân xe',
      'Vận chuyển',
      'Làm hàng',
      'Phát sinh',
      'Tổng cước',
      'Vận chuyển',
      'Làm hàng',
      'Phát sinh',
      'Tổng cước',
      'CSHT',
      'Nâng',
      'Hạ',
      'Khác',
      'Ghi chú',
      'Trạng thái',
    ]);
    // Card 171026182554 (supersedes FB-086's 2026-10-14 restoration): the
    // workboard no longer composes containers — add/remove lives ONLY in the
    // /shipments drawer. No row carries either button, and with no
    // copy-eligible row in this fixture the Thao tác column is gone too.
    expect(screen.queryByRole('columnheader', { name: 'Thao tác' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm container cùng lô/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Xóa container/ })).toBeNull();
    expect(screen.queryByTestId('add-container-form')).toBeNull();
    expect(screen.getByRole('columnheader', { name: 'Trạng thái' })).toBeTruthy();
    // Dispatch status badge now lives in the Trạng thái column, not the container cell
    const awaitingRow = screen.getByText('CONT-001').closest('tr');
    expect(awaitingRow).toBeTruthy();
    if (!awaitingRow) throw new Error('Expected CONT-001 row to be present');
    const statusCell = awaitingRow.querySelector('td[data-label="Trạng thái"]');
    expect(statusCell).toBeTruthy();
    expect(statusCell?.textContent).toContain('Chờ phân xe');
    // The container cell no longer carries the dispatch status badge
    const containerCell = awaitingRow.querySelector('td[data-label="Thông số container"]');
    expect(containerCell?.querySelector('.shipment-container-ledger__dispatch-badge')).toBeNull();
    // SIL-1135: the classification label reads beside the schedule (Lịch
    // trình cell), not inside the container cell.
    const scheduleCell = awaitingRow.querySelector('td[data-label="Lịch trình"]');
    expect(scheduleCell?.querySelector('.shipment-container-ledger__container-classification')?.textContent).toBe('Kết hợp');
    const unassignedRow = screen.getByText('CONT-002').closest('tr');
    const unassignedScheduleCell = unassignedRow?.querySelector('td[data-label="Lịch trình"]');
    expect(unassignedScheduleCell?.querySelector('.shipment-container-ledger__container-classification')?.textContent).toBe('Kẹp');
    expect(screen.getByText('TK-001')).toBeTruthy();
    // Owner ruling 10/12/2026: the documents group keeps ONE trigger — the
    // Số tờ khai cell (SIL-477's cell-click law). Bill/Booking, Nhập/Xuất
    // and Hãng tàu render display-only; the editor behind Số tờ khai already
    // carries those fields.
    const documentsTriggers = screen.getAllByRole('button', { name: /^Chỉnh sửa ô chứng từ và hãng tàu CONT-001/ });
    expect(documentsTriggers).toHaveLength(1);
    expect(documentsTriggers.every((trigger) => trigger.querySelector('[data-icon]') === null)).toBe(true);
    const declarationTableCell = documentsTriggers[0]!.closest('td');
    expect(declarationTableCell?.getAttribute('data-label')).toBe('Số tờ khai');
    expect(declarationTableCell?.textContent).toContain('TK-001');
    expect(within(declarationTableCell!).getAllByRole('button')).toEqual([documentsTriggers[0]]);
    const cont001Row = screen.getByText('CONT-001').closest('tr');
    const billTableCell = cont001Row?.querySelector<HTMLElement>('td[data-label="Bill/Booking"]');
    expect(billTableCell?.classList.contains('shipment-container-ledger__editable-cell')).toBe(false);
    expect(billTableCell?.textContent).toContain('BILL-12345');
    expect(within(billTableCell!).queryByRole('button', { name: /^Chỉnh sửa/ })).toBeNull();
    expect(cont001Row?.querySelector('td[data-label="Nhập/Xuất"]')?.textContent).toContain('Nhập');
    expect(cont001Row?.querySelector('td[data-label="Hãng tàu"]')?.textContent).toContain('MSC');
    expect(screen.getByText('Đóng kết hợp')).toBeTruthy();
    expect(screen.getByText('Lưu ca sáng')).toBeTruthy();
    // The date gap is consolidated into the schedule column: the attention
    // stat and the missing-transport-date chip both carry the same label.
    expect(screen.getAllByText('Thiếu ngày vận chuyển').length).toBeGreaterThanOrEqual(2);
    const identityCell = screen.getByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-001/ });
    expect(identityCell.textContent).toContain('Công ty Silver Sea');
    const missingDateIdentityCell = screen.getByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/ });
    // Missing-data summary stays compact: the full list collapses behind a
    // count disclosure; expanding reveals jump-to-editor items in list order.
    // Card 20260922_24: the bare "Thiếu dữ liệu" label is gone — the toggle
    // names the missing set ("Thiếu N thông tin" / "Thiếu <field>").
    const warningToggle = screen.getByRole('button', { name: /Thiếu \d+ thông tin/ });
    const rowWarning = warningToggle.closest<HTMLElement>('.shipment-container-ledger__row-warning');
    expect(rowWarning).toBeTruthy();
    if (!rowWarning) throw new Error('Expected the missing-fields warning wrapper');
    expect(warningToggle.classList.contains('shipment-container-ledger__missing-fields-toggle')).toBe(true);
    expect(warningToggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText('Điểm nhận hàng')).toBeNull();
    fireEvent.click(warningToggle);
    expect(warningToggle.getAttribute('aria-expanded')).toBe('true');
    const missingFieldsList = rowWarning.querySelector('.shipment-container-ledger__missing-fields-list');
    expect(missingFieldsList).toBeTruthy();
    expect(missingFieldsList?.getAttribute('aria-label')).toBe('Thông tin còn thiếu');
    expect(Array.from(missingFieldsList!.querySelectorAll('.shipment-container-ledger__missing-fields-item')).map((item) => item.textContent)).toEqual([
      'Ngày vận chuyển',
      'Điểm nhận hàng',
      'Điểm trả hàng',
      'Lịch hẹn',
    ]);
    expect(rowWarning.textContent).not.toContain(',');
    // The missing-fields warning lives in the multiline Trạng thái stack
    // (badge + warning), not in the identity cell.
    const missingDateStatusCell = unassignedRow!.querySelector('td[data-label="Trạng thái"]');
    expect(missingDateStatusCell?.contains(rowWarning)).toBe(true);
    expect(missingDateStatusCell?.querySelector('.shipment-container-ledger__multiline')?.lastElementChild).toBe(rowWarning);
    expect(missingDateIdentityCell.contains(rowWarning)).toBe(false);
    expect(identityCell.querySelector('[data-icon]')).toBeNull();
    // SIL-477: the FB-109 v2 Sửa button is gone from every row — the cell
    // trigger is the only affordance, and it stays icon-free (asserted via
    // [data-icon] above).
    expect(screen.queryByRole('button', { name: /Sửa tờ khai container/ })).toBeNull();
    expect(screen.getByText((_, element) => element?.classList.contains('ds-pagination__summary') === true && element.textContent === 'Trang này có 2 / 2 container phù hợp')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Danh sách container' })).toBeTruthy();
    expect(screen.queryByText('Sổ điều hành container')).toBeNull();
    expect(screen.queryByText('Mỗi dòng là một container. Lịch trình và ghi chú thuộc toàn lô; điểm nâng hạ và phân xe thuộc từng container.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Áp dụng' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'Tất cả' })).toBeTruthy();
    expect(document.querySelector('.shipment-container-ledger__route i')).toBeNull();
    expect(screen.queryByText(/Tìm theo 4–5 ký tự cuối|Tự động lọc khi nhập đủ 4–5 ký tự cuối/)).toBeNull();
    expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${today}`);
  });

  // SIL-863 Bảng 2 (ticket 18/11) → SIL-872 (CR-009.1 4.1): the table
  // opens on the spec's default columns — Ghi chú is a Cột-picker opt-in
  // (defaultHidden) and the FB-086 Thao tác column is retired. SIL-945
  // (KB §3.1.7) later added the three freight bands (Cước đầu ra /
  // Cước đầu vào / Phí chi hộ) to the default set.
  it('opens the ledger on the spec default columns (Ghi chú rides the Cột picker)', async () => {
    apiGet.mockResolvedValueOnce(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    expect(await screen.findByText('CONT-001')).toBeTruthy();
    const headers = screen.getAllByRole('columnheader').map((el) => el.textContent);
    expect(headers).toEqual([
      'Cước đầu ra',
      'Cước đầu vào',
      'Phí chi hộ',
      'Khách hàng & lộ trình',
      'Bill/Booking',
      'Số tờ khai',
      'Nhập/Xuất',
      'Hãng tàu',
      'Thông số container',
      'Nâng / hạ',
      'Lịch trình',
      'Phân xe',
      'Vận chuyển',
      'Làm hàng',
      'Phát sinh',
      'Tổng cước',
      'Vận chuyển',
      'Làm hàng',
      'Phát sinh',
      'Tổng cước',
      'CSHT',
      'Nâng',
      'Hạ',
      'Khác',
      'Trạng thái',
    ]);
    expect(screen.queryByRole('columnheader', { name: 'Ghi chú' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Thao tác' })).toBeNull();
  });

  // Office request 2026-09-18: rows per page is choosable up to 200, and the
  // choice rides in the URL like every other workboard param.
  it('reads rows-per-page from the URL for the container workboard too', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/shipments-detail?dateScope=all&limit=200']}><ShipmentContainersPage /></MemoryRouter>);

    expect(await screen.findByText('CONT-001')).toBeTruthy();
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/shipments/cus-workspace/containers?page=1&limit=200'));
  });

  it('sorts columns server-side through URL params with aria-sort tracking', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/shipments-detail?dateScope=all']}><ShipmentContainersPage /></MemoryRouter>);

    expect(await screen.findByText('CONT-001')).toBeTruthy();
    expect(apiGet).toHaveBeenCalledWith('/shipments/cus-workspace/containers?page=1&limit=20');

    const containerHeader = screen.getByRole('button', { name: 'Thông số container' });
    expect(screen.getByRole('columnheader', { name: /Thông số container/ }).getAttribute('aria-sort')).toBe('none');

    // First click sorts ascending, refetching with both params in one pass.
    fireEvent.click(containerHeader);
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/shipments/cus-workspace/containers?page=1&limit=20&sortBy=containerNumber&sortDir=asc'));
    // The ledger remounts after each refetch (skeleton swap), so re-query the
    // header rather than holding a detached node.
    expect(screen.getByRole('columnheader', { name: /Thông số container/ }).getAttribute('aria-sort')).toBe('ascending');

    // Second click flips to descending; the header stays the active column.
    fireEvent.click(screen.getByRole('button', { name: 'Thông số container' }));
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/shipments/cus-workspace/containers?page=1&limit=20&sortBy=containerNumber&sortDir=desc'));
    expect(screen.getByRole('columnheader', { name: /Thông số container/ }).getAttribute('aria-sort')).toBe('descending');
  });

  it('can show all dates and return to today', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('tab', { name: 'Tất cả' }));
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/shipments/cus-workspace/containers?page=1&limit=20'));
    fireEvent.click(screen.getByRole('tab', { name: 'Hôm nay' }));
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${today}`));
  });

  it('keeps date shortcuts actionable in one stable row and announces the selected range', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);
    await screen.findByText('CONT-001');
    // The presets ride the shared boxed Tabs primitive (operator ruling
    // 2026-09-27); the reset stays a standalone button at the row's right edge.
    const presetGroup = screen.getByRole('tablist', { name: 'Lọc nhanh theo ngày' });
    // The ranges ride the BAR's own presets slot (not the page's), and while the
    // strip fits two rows every criterion rides the bar itself — the `Bộ lọc`
    // trigger exists only once the measured mode folds them, so it is absent
    // here (card 20260927_152: the fold is measured, never hardcoded).
    expect(document.querySelector('.filter-bar__presets')?.contains(presetGroup)).toBe(true);
    expect(screen.queryByRole('button', { name: /^Bộ lọc/ })).toBeNull();
    const todayBtn = within(presetGroup).getByRole('tab', { name: 'Hôm nay' });
    const tomorrowBtn = within(presetGroup).getByRole('tab', { name: 'Hôm sau' });
    const allBtn = within(presetGroup).getByRole('tab', { name: 'Tất cả' });
    const resetBtn = screen.getByRole('button', { name: 'Xóa bộ lọc' });
    for (const button of [todayBtn, tomorrowBtn, allBtn, resetBtn]) expect(button).toBeEnabled();
    expect(todayBtn).toHaveAttribute('aria-selected', 'true');
    expect(tomorrowBtn).toHaveAttribute('aria-selected', 'false');
    expect(allBtn).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(tomorrowBtn);
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${tomorrow}&transportDateTo=${tomorrow}`));
    expect(tomorrowBtn).toHaveAttribute('aria-selected', 'true');
    expect(todayBtn).toHaveAttribute('aria-selected', 'false');
    expect(allBtn).toHaveAttribute('aria-selected', 'false');

    fireEvent.click(allBtn);
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/shipments/cus-workspace/containers?page=1&limit=20'));
    expect(allBtn).toHaveAttribute('aria-selected', 'true');
    expect(todayBtn).toHaveAttribute('aria-selected', 'false');
    expect(tomorrowBtn).toHaveAttribute('aria-selected', 'false');
    // Even when the URL is unfiltered, reset must clear a local invalid draft.
    // Card 20260925_6: the per-input labels trimmed to "Từ ngày" / "Đến ngày"
    // (the combined "Từ ngày vận chuyển" / "Đến ngày vận chuyển" label now
    // lives on the pair shell — the inputs themselves are short).
    const from = screen.getByLabelText('Từ ngày');
    fireEvent.change(from, { target: { value: '31/02/2026' } });
    fireEvent.blur(from);
    expect(from).toBeInvalid();
    fireEvent.click(resetBtn);
    await waitFor(() => expect(screen.getByLabelText('Từ ngày')).toHaveValue(''));
    expect(screen.getByLabelText('Từ ngày')).toBeValid();
    for (const button of [todayBtn, tomorrowBtn, allBtn, resetBtn]) expect(button).toBeEnabled();
  });

  it('renders every fulfillment classification with its canonical Vietnamese label', async () => {
    apiGet.mockResolvedValueOnce({
      ...response,
      total: 4,
      totalPages: 1,
      items: [
        { ...response.items[0], containerNumber: 'CLASS-SINGLE', isCombined: false, classification: 'SINGLE' as const },
        { ...response.items[1], containerNumber: 'CLASS-DOUBLE', classification: 'DOUBLE' as const },
        { ...response.items[0], id: 13, containerNumber: 'CLASS-COMBINED', classification: 'COMBINED' as const },
        { ...response.items[1], id: 14, containerNumber: 'CLASS-LCL', classification: 'LCL' as const },
      ],
    });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CLASS-LCL');
    expect([...document.querySelectorAll('.shipment-container-ledger__container-classification')].map((element) => element.textContent)).toEqual([
      'Đơn', 'Kẹp', 'Kết hợp', 'Lẻ',
    ]);
  });

  it('renders the container-search illustration for a filtered empty result', async () => {
    apiGet.mockResolvedValueOnce({ ...response, total: 0, totalPages: 0, items: [] });
    render(<MemoryRouter initialEntries={['/?searchSuffix=ZZZZZ']}><ShipmentContainersPage /></MemoryRouter>);

    const emptyState = (await screen.findByText('Không có container phù hợp')).closest<HTMLElement>('.ds-empty-state');
    expect(emptyState).toBeTruthy();
    const illustration = document.querySelector<HTMLImageElement>('.ds-empty-state__illustration');
    expect(illustration?.getAttribute('src')).toBe('/assets/illustrations/empty-container-search-v1.png');
    expect(within(emptyState!).getByRole('button', { name: 'Xóa bộ lọc' })).toBeTruthy();
  });

  it('keeps a single pending container row in the ledger before pagination', async () => {
    apiGet.mockResolvedValueOnce({ ...response, total: 1, totalPages: 1, items: [{ ...response.items[1], transportDate: today }] });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    const container = await screen.findByText('CONT-002');
    const row = container.closest('tr');
    const ledger = row?.closest('.shipment-container-ledger');
    const pagination = ledger?.querySelector('.ds-pagination');
    expect(row).toBeTruthy();
    expect(row?.textContent).toContain('Chờ phân xe');
    expect(pagination).toBeTruthy();
    if (!row || !pagination) throw new Error('Expected the pending row and pagination to render');
    expect(row.compareDocumentPosition(pagination) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps a fully read-only document group as a labelled value, not an editable cell', async () => {
    const readOnlyDocuments = {
      ...directShipmentAccess,
      blNumber: { mode: 'READ_ONLY' as const, reason: 'Lô hàng đã khóa.' },
      bookingRef: { mode: 'READ_ONLY' as const, reason: 'Lô hàng đã khóa.' },
      tradeDirection: { mode: 'READ_ONLY' as const, reason: 'Lô hàng đã khóa.' },
      shippingLineName: { mode: 'READ_ONLY' as const, reason: 'Lô hàng đã khóa.' },
      // Card 261013200312: tờ khai joined the documents group — a group is
      // only fully read-only when every one of its five keys is closed.
      declarationNumber: { mode: 'READ_ONLY' as const, reason: 'Lô hàng đã khóa.' },
    };
    apiGet.mockResolvedValueOnce({
      ...response,
      items: response.items.map((row) => row.id === 12 ? { ...row, shipmentFieldAccess: readOnlyDocuments } : row),
    });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    const documentCell = screen.getByText('BOOK-67890').closest('td');
    expect(documentCell?.getAttribute('data-label')).toBe('Bill/Booking');
    expect(documentCell?.classList.contains('shipment-container-ledger__editable-cell')).toBe(false);
    expect(within(documentCell!).queryByRole('button', { name: /Chỉnh sửa ô chứng từ và hãng tàu CONT-002/ })).toBeNull();
    // FB-109 v2: a fully read-only group also loses the Sửa affordance, and
    // the value cells keep their labelled placeholders.
    const cont2Row = screen.getByText('CONT-002').closest('tr');
    const cont2DeclarationCell = cont2Row?.querySelector<HTMLElement>('td[data-label="Số tờ khai"]');
    expect(cont2DeclarationCell?.textContent).toContain('Chưa có tờ khai');
    expect(within(cont2DeclarationCell!).queryByRole('button', { name: /Sửa tờ khai/ })).toBeNull();
  });

  it('presents today\'s unassigned vehicle as an amber operational state, not a destructive error', async () => {
    apiGet.mockResolvedValueOnce({
      ...response,
      items: response.items.map((item) => item.id === 12 ? { ...item, transportDate: today } : item),
    });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    // Card 20260922_24: the vehicle cell no longer repeats the dispatch state
    // as a badge (one concept, one place) — the amber CELL tint is the
    // attention cue and the line names exactly what is missing.
    const pendingVehicleCell = (await screen.findByText('Chưa phân xe')).closest('td');
    expect(pendingVehicleCell?.className).toContain('shipment-container-ledger__vehicle-pending');
    expect(pendingVehicleCell?.textContent).toContain('Chưa gán biển số');
    expect(within(pendingVehicleCell!).queryByText('Chờ phân xe')).toBeNull();
    expect(within(pendingVehicleCell!).getByRole('button', { name: /^Chỉnh sửa phân xe CONT-002/ })).toBeEnabled();
    // "Chưa gán biển số" is a status label, not an action: it renders as a
    // badge span with no button chrome of its own.
    const plateChip = screen.getByText('Chưa gán biển số');
    expect(plateChip.tagName).toBe('SPAN');
    expect(plateChip.className).not.toContain('button');
  });

  it('keeps a trip-bound vehicle cell read-only', async () => {
    apiGet.mockResolvedValueOnce(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    const vehicleCell = (await screen.findByText('30H-123.45')).closest('td');
    expect(vehicleCell?.getAttribute('data-label')).toBe('Phân xe');
    expect(vehicleCell?.classList.contains('shipment-container-ledger__editable-cell')).toBe(false);
    expect(within(vehicleCell!).queryByRole('button', { name: /Chỉnh sửa phân xe CONT-001/ })).toBeNull();
  });

  it('opens value-cell editors with click, Enter, and Space without pencil controls', async () => {
    // Endpoint-aware (not queued): each editor open re-fetches its shipment
    // detail, and the exact call count across the four phases is incidental.
    apiGet.mockImplementation((url: string) =>
      String(url).includes('/containers?')
        ? Promise.resolve(response)
        : Promise.resolve(detail),
    );
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    const clickTrigger = await screen.findByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/ });
    expect(clickTrigger.textContent).toContain('Công ty Silver Sea');
    expect(clickTrigger.querySelector('[data-icon]')).toBeNull();
    fireEvent.click(clickTrigger);
    const clickEditor = (await screen.findByLabelText('Nhà máy')).closest('.shipment-container-ledger__inline-editor')!;
    fireEvent.keyDown(clickEditor, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/ })));

    const enterTrigger = screen.getByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/ });
    fireEvent.keyDown(enterTrigger, { key: 'Enter', code: 'Enter' });
    fireEvent.keyUp(enterTrigger, { key: 'Enter', code: 'Enter' });
    const enterEditor = (await screen.findByLabelText('Nhà máy')).closest('.shipment-container-ledger__inline-editor')!;
    fireEvent.keyDown(enterEditor, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/ })));

    const spaceTrigger = screen.getByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/ });
    fireEvent.keyDown(spaceTrigger, { key: ' ', code: 'Space' });
    fireEvent.keyUp(spaceTrigger, { key: ' ', code: 'Space' });
    expect(await screen.findByLabelText('Nhà máy')).toBeTruthy();
    const spaceEditor = (await screen.findByLabelText('Nhà máy')).closest('.shipment-container-ledger__inline-editor')!;
    fireEvent.keyDown(spaceEditor, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(spaceTrigger));
    // The cancel completes asynchronously: wait until the editor unmounts so
    // the triggers re-enable before the next phase presses one.
    await waitFor(() => expect(document.querySelector('.shipment-container-ledger__inline-editor')).toBeNull());
    // SIL-477 (supersedes FB-109 v2): with the Sửa button gone, the Số tờ
    // khai cell's own click trigger is the only way in — clicking it opens
    // the documents editor, and Escape restores focus onto that trigger.
    const declTrigger = screen.getAllByRole('button', { name: /^Chỉnh sửa ô chứng từ và hãng tàu CONT-002/ })
      .find((button) => button.closest('td')?.getAttribute('data-label') === 'Số tờ khai');
    expect(declTrigger).toBeTruthy();
    fireEvent.click(declTrigger!);
    const declEditor = (await screen.findByLabelText('Số Booking')).closest('.shipment-container-ledger__inline-editor')!;
    fireEvent.keyDown(declEditor, { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(declTrigger));
    expect(screen.queryByRole('button', { name: /Sửa tờ khai container/ })).toBeNull();
  });

  it('marks every editable detail cell as a full-cell editor target', async () => {
    // SIL-863: Ghi chú is default-hidden (spec ten-column table); an explicit
    // empty stored choice restores the pre-spec full column set for this test.
    window.localStorage.setItem('cus-containers-hidden-cols', '[]');
    apiGet.mockResolvedValueOnce(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    const editableControls = [
      /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/,
      /^Chỉnh sửa ô chứng từ và hãng tàu CONT-002/,
      /^Chỉnh sửa ô thông số container CONT-002/,
      /^Chỉnh sửa điểm nâng hạ CONT-002/,
      /^Chỉnh sửa lịch trình CONT-002/,
      /^Chỉnh sửa phân xe CONT-002/,
      /^Chỉnh sửa ghi chú CONT-002/,
    ];

    for (const name of editableControls) {
      // Owner ruling 10/12/2026: the documents group's single trigger lives
      // on the Số tờ khai cell — every mode owns exactly one trigger.
      const triggers = screen.getAllByRole('button', { name });
      expect(triggers).toHaveLength(1);
      for (const trigger of triggers) {
        const cell = trigger.closest<HTMLElement>('th, td');
        expect(cell?.classList.contains('shipment-container-ledger__editable-cell')).toBe(true);
        expect(cell?.querySelector('.shipment-container-ledger__cell-editor')).toContain(trigger);
      }
    }
  });

  it('SISPROD-CUS-ACCESS shows linked-trip ports read-only while keeping container identity editable', async () => {
    const linkedRow = {
      ...response.items[1],
      dispatchStatus: 'CREATED' as const,
      routeEditable: false,
      liftSiteEditable: false,
      dropoffSiteEditable: false,
      fieldAccess: {
        ...directContainerAccess,
        routeId: { mode: 'READ_ONLY' as const, reason: 'Container đã có chuyến thực tế.' },
        liftSiteId: { mode: 'READ_ONLY' as const, reason: 'Container đã có chuyến thực tế.' },
        dropoffSiteId: { mode: 'READ_ONLY' as const, reason: 'Container đã có chuyến thực tế.' },
      },
    };
    apiGet.mockResolvedValueOnce({ ...response, items: [linkedRow], total: 1 });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    expect(screen.queryByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Chỉnh sửa ô thông số container CONT-002/ })).toBeEnabled();
    expect(document.querySelector('[data-label="Nâng / hạ"] .shipment-container-ledger__cell-trigger--read-only')).not.toBeNull();
    expect(apiGet).toHaveBeenCalledTimes(1);
    expect(apiPost).not.toHaveBeenCalled();
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('opens an editor from the cell\'s single control', async () => {
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    const trigger = await screen.findByRole('button', { name: /^Chỉnh sửa ô thông số container CONT-002/ });
    const cell = trigger.closest('td');
    expect(cell).toBeTruthy();
    expect(within(cell!).getAllByRole('button')).toEqual([trigger]);
    fireEvent.click(trigger);

    expect(await screen.findByLabelText('Số container')).toBeTruthy();
  });

  it('labels shipment notes by recipient and sends driverNotes on save', async () => {
    // SIL-863: Ghi chú is default-hidden; the explicit empty choice shows it.
    window.localStorage.setItem('cus-containers-hidden-cols', '[]');
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(response);
    apiPut.mockResolvedValueOnce({ id: 2, version: 8 });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: /^Chỉnh sửa ghi chú CONT-002/ }));
    fireEvent.change(await screen.findByLabelText('Ghi chú cho khách hàng'), { target: { value: 'Khách nhận lúc 10h' } });
    fireEvent.change(screen.getByLabelText('Ghi chú cho lái xe'), { target: { value: 'Vào cổng số 2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu ghi chú CONT-002' }));

    await waitFor(() => expect(apiPut).toHaveBeenCalledWith('/shipments/2', {
      expectedVersion: 7,
      customerNotes: 'Khách nhận lúc 10h',
      driverNotes: 'Vào cổng số 2',
    }));
  });

  it('uses labeled touch actions while retaining accessible save and cancel controls', async () => {
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));

    const save = await screen.findByRole('button', { name: 'Lưu hành trình CONT-002' });
    const cancel = screen.getByRole('button', { name: 'Hủy hành trình CONT-002' });
    expect(save.className).toContain('shipment-container-ledger__edit-action');
    expect(cancel.className).toContain('shipment-container-ledger__edit-action');
    expect(save.querySelector('[data-icon="leading"]')).toBeTruthy();
    expect(cancel.querySelector('[data-icon="leading"]')).toBeTruthy();
    expect(save.textContent).toContain('Lưu');
    expect(cancel.textContent).toContain('Hủy');
    const editor = save.closest('.shipment-container-ledger__inline-editor');
    expect(editor?.id).toBe('shipment-detail-edit-route-12-editor');
    expect(editor?.closest('.shipment-container-ledger__editor-row')).toBeNull();
    expect(editor?.parentElement?.className).toContain('shipment-container-ledger__cell-editor');
    const hint = screen.getByText('Enter để lưu · Esc để hủy');
    expect(hint.closest('.shipment-container-ledger__editor-footer')).toContain(save);
  });

  it('releases the full-height click target while its editor shares the cell', async () => {
    // The trigger fills its cell so the whole cell is clickable. Once the editor
    // opens in the same cell, a 100% trigger inflates to the cell's full height
    // and pushes an in-flow editor past the bottom edge — off-screen in the
    // stacked card layout. The release is keyed on the trigger's expanded state,
    // not on a breakpoint, so a new media/container block cannot reintroduce it.
    const css = readFileSync(resolve(process.cwd(), 'src/pages/ShipmentContainersPage.css'), 'utf8');
    const expandedRule = css.match(
      /\.shipment-container-ledger__editable-cell > \.shipment-container-ledger__cell-editor > \.shipment-container-ledger__cell-trigger--expanded\s*\{([^}]*)\}/,
    )?.[1];
    expect(expandedRule).toBeDefined();
    expect(expandedRule).toMatch(/height:\s*auto;/);
    expect(expandedRule).toMatch(/min-height:\s*0;/);
    // The release must outrank the full-height rule it corrects.
    expect(css.indexOf('.shipment-container-ledger__cell-trigger--expanded')).toBeGreaterThan(
      css.indexOf('.shipment-container-ledger__editable-cell > .shipment-container-ledger__cell-editor > .shipment-container-ledger__cell-trigger {'),
    );

    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    const trigger = screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ });
    expect(trigger.className).not.toContain('shipment-container-ledger__cell-trigger--expanded');

    fireEvent.click(trigger);
    await screen.findByRole('button', { name: 'Lưu hành trình CONT-002' });

    // The CSS hook above only works while the markup keeps carrying it.
    expect(trigger.className).toContain('shipment-container-ledger__cell-trigger--expanded');
  });

  it('passes URL-backed customer, direction, date, and suffix filters to the flat endpoint', async () => {
    apiGet.mockResolvedValueOnce(response);
    render(<MemoryRouter initialEntries={['/?transportDateFrom=2026-08-01&transportDateTo=2026-08-31&customerId=7&direction=IMPORT&searchSuffix=abcde']}><ShipmentContainersPage /></MemoryRouter>);

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/shipments/cus-workspace/containers?page=1&limit=20&searchSuffix=ABCDE&transportDateFrom=2026-08-01&transportDateTo=2026-08-31&customerId=7&direction=IMPORT'));
    await screen.findByText('CONT-001');
    const filtersRegion = document.querySelector('.shipments-detail-filters') as HTMLElement;
    expect(within(filtersRegion).getByRole('button', { name: /Khách hàng/i })).toHaveTextContent('Công ty Silver Sea');
  });

  it('ignores malformed or inverted URL filters instead of sending an invalid API query', async () => {
    apiGet.mockResolvedValueOnce(response);
    render(<MemoryRouter initialEntries={['/?page=-2&transportDateFrom=2026-08-31&transportDateTo=2026-08-01&customerId=7.5&direction=SIDEWAYS&searchSuffix=ABC!']}><ShipmentContainersPage /></MemoryRouter>);

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${today}`));
    expect(await screen.findByRole('region', { name: 'Danh sách container' })).toBeTruthy();
  });

  it('applies date, customer, direction, and valid suffix changes immediately', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-001');
    // The from/to group is two independent fields (card 20260927_150): each is
    // labelled on its own, and editing ONE side writes a CLOSED ordered pair —
    // the untouched end takes the scope's end (today) when that keeps the
    // range ordered (SIL-434), so the range is never implicit.
    fireEvent.change(screen.getByLabelText('Từ ngày'), { target: { value: '15/08/2026' } });
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=2026-08-15&transportDateTo=${today}`));

    const filtersRegion2 = document.querySelector('.shipments-detail-filters') as HTMLElement;
    fireEvent.click(within(filtersRegion2).getByRole('button', { name: /Khách hàng/i }));
    fireEvent.click(screen.getByRole('option', { name: 'Công ty Silver Sea' }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=2026-08-15&transportDateTo=${today}&customerId=7`));

    fireEvent.click(within(filtersRegion2).getByRole('button', { name: /Nhập \/ Xuất/i }));
    fireEvent.click(screen.getByRole('option', { name: 'Nhập' }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=2026-08-15&transportDateTo=${today}&customerId=7&direction=IMPORT`));

    fireEvent.change(screen.getByLabelText(/Container, Bill\/Booking, mã lô, tờ khai hoặc khách hàng/i), { target: { value: 'abcd' } });
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&searchSuffix=ABCD&transportDateFrom=2026-08-15&transportDateTo=${today}&customerId=7&direction=IMPORT`));
  });

  it('keeps filter actions together and clears active filters without a redundant summary', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/?transportDateFrom=2026-08-15&customerId=7&direction=IMPORT&searchSuffix=abcd']}><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-001');
    const actionGroup = screen.getByRole('tablist', { name: 'Lọc nhanh theo ngày' });
    expect(actionGroup).toBeTruthy();
    expect(within(actionGroup).getByRole('tab', { name: 'Tất cả' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Xóa bộ lọc' })).toBeTruthy();
    expect(screen.queryByText('Đang lọc')).toBeNull();
    expect(screen.queryByText(/Ngày vận chuyển:/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/shipments/cus-workspace/containers?page=1&limit=20'));
  });

  it('backs the Trạng thái (điều xe) filter in the URL and sends it only to the container endpoint', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/?dispatchStatus=AWAITING_VEHICLE']}><ShipmentContainersPage /></MemoryRouter>);

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${today}&dispatchStatus=AWAITING_VEHICLE`));
    await screen.findByText('CONT-001');
    // The status list is long enough that UuiSelectField renders it as a searchable combobox.
    expect(screen.getByRole('combobox', { name: /Trạng thái/i })).toHaveValue('Chờ phân xe');
    expect(screen.getAllByText('Chờ phân xe').length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith('/shipments/cus-workspace/containers?page=1&limit=20'));
  });

  it('ignores a malformed dispatchStatus value instead of sending an invalid query', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/?dispatchStatus=FOO']}><ShipmentContainersPage /></MemoryRouter>);

    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${today}`));
  });

  it('offers every ledger badge status in the Trạng thái filter and sends the selected value', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-001');
    fireEvent.click(screen.getByRole('combobox', { name: /Trạng thái/i }));
    for (const label of ['Chờ phân xe', 'Đã tạo chuyến', 'Đang chạy', 'Hoàn thành']) {
      expect(screen.getByRole('option', { name: label })).toBeTruthy();
    }

    fireEvent.click(screen.getByRole('option', { name: 'Hoàn thành' }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${today}&dispatchStatus=COMPLETED`));
  });

  it('applies only valid suffixes — pattern-violating drafts never reach the endpoint', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);
    await screen.findByText('CONT-001');
    const input = screen.getByLabelText(/Container, Bill\/Booking, mã lô, tờ khai hoặc khách hàng/i);
    // Mid-typing prefixes of a valid reference apply nothing; a pattern-
    // violating draft is never issued as a filtered request.
    fireEvent.change(input, { target: { value: 'AB-' } });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(apiGet).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: 'ABC!' } });
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(apiGet).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: 'ABCDEF' } });
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(expect.stringContaining('searchSuffix=ABCDEF')));
  });

  it('accepts the full container/Bill number, not only a 4-5 char suffix (2026-09-09 report)', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);
    await screen.findByText('CONT-001');
    const input = screen.getByLabelText(/Container, Bill\/Booking, mã lô, tờ khai hoặc khách hàng/i);
    fireEvent.change(input, { target: { value: 'MSCU6639870' } });
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(expect.stringContaining('searchSuffix=MSCU6639870')));
  });

  it('shows load failure separately from empty data and offers retry', async () => {
    apiGet.mockRejectedValueOnce(new Error('boom'));
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText('Thử lại')).toBeTruthy();
    expect(screen.queryByText('Chưa có container')).toBeNull();
  });

  it('uses the master-data port catalog instead of customer operational sites for lift and drop', async () => {
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));
    fireEvent.click(await screen.findByLabelText('Cảng nâng'));

    expect(await screen.findByRole('option', { name: 'HY · Cảng Hưng Yên' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: 'HY · Nhà máy Hưng Yên' })).toBeNull();
  });

  it('saves lift/drop through the existing idempotent optimistic container mutation', async () => {
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(response);
    apiPost.mockResolvedValueOnce({ line: detail.containers[0] });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    const routeTrigger = screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ });
    fireEvent.click(routeTrigger);
    const liftField = await screen.findByLabelText('Cảng nâng');
    expect(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }).getAttribute('aria-expanded')).toBe('true');
    const editor = liftField.closest('.shipment-container-ledger__inline-editor');
    expect(editor?.id).toBe('shipment-detail-edit-route-12-editor');
    expect(editor?.closest('.shipment-container-ledger__editor-row')).toBeNull();
    fireEvent.click(liftField);
    fireEvent.click(screen.getByRole('option', { name: 'DV · Cảng Đình Vũ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/shipments/cus-workspace/2/containers/12', {
      expectedShipmentVersion: 7, liftSiteId: 33, dropoffSiteId: 32,
    }, { headers: { 'Idempotency-Key': expect.any(String) } }));
  });

  it('edits the previously read-only identity and document cells through the shipment authority', async () => {
    // CUS-12 (SIL-1373, landed 601df84d) — the documents editor renders the
    // 'Hãng tàu' field only for an FCL lot while the identity editor swaps to
    // site-picking for FCL; so the identity phase keeps the fixture's plain
    // lot and only the post-save refreshes carry the FCL mode (the suite was
    // red at HEAD: the plain lot hid the field the docs phase edits).
    const fclDetail = { ...detail, summary: { ...detail.summary, cargoMode: 'FCL' } };
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(response)
      .mockResolvedValueOnce(fclDetail).mockResolvedValueOnce(response)
      .mockResolvedValueOnce(fclDetail).mockResolvedValueOnce(response);
    apiPut.mockResolvedValue({ version: 8, changeMode: 'DIRECT', changeRequestId: null });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa ô khách hàng và lộ trình CONT-002/ }));
    const factoryName = await screen.findByLabelText('Nhà máy');
    fireEvent.change(factoryName, { target: { value: 'Nhà máy mới' } });
    fireEvent.keyDown(factoryName, { key: 'Enter', code: 'Enter' });
    await waitFor(() => expect(apiPut).toHaveBeenCalledWith('/shipments/2', expect.objectContaining({ expectedVersion: 7, factoryName: 'Nhà máy mới' })));

    // The documents editor opens from the Số tờ khai trigger — the group's
    // single trigger (owner ruling 10/12/2026; Bill/Booking and the rest of
    // the documents columns are display-only).
    fireEvent.click((await screen.findAllByRole('button', { name: /^Chỉnh sửa ô chứng từ và hãng tàu CONT-002/ }))[0]!);
    const documentEditor = (await screen.findByLabelText('Số Booking')).closest<HTMLElement>('.shipment-container-ledger__inline-editor')!;
    fireEvent.click(within(documentEditor).getByRole('button', { name: /Nhập \/ Xuất/ }));
    // The UUI listbox portals to the body — query it outside the editor scope.
    fireEvent.click(await screen.findByRole('option', { name: 'Nhập' }));
    fireEvent.change(within(documentEditor).getByLabelText('Số Bill'), { target: { value: 'BILL-NEW' } });
    fireEvent.change(within(documentEditor).getByLabelText('Hãng tàu'), { target: { value: 'ONE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu chứng từ và hãng tàu CONT-002' }));
    await waitFor(() => expect(apiPut).toHaveBeenLastCalledWith('/shipments/2', {
      expectedVersion: 7,
      blNumber: 'BILL-NEW',
      bookingRef: null,
      tradeDirection: 'IMPORT',
      shippingLineName: 'ONE',
    }));
  });

  it('edits container identity and cargo through the idempotent container authority', async () => {
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(response);
    apiPost.mockResolvedValueOnce({ line: detail.containers[0] });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa ô thông số container CONT-002/ }));
    fireEvent.change(await screen.findByLabelText('Số container'), { target: { value: 'MSCU1234566' } });
    fireEvent.change(screen.getByLabelText('Trọng lượng (kg)'), { target: { value: '12500.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu thông số container CONT-002' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/shipments/cus-workspace/2/containers/12', {
      expectedShipmentVersion: 7,
      containerNumber: 'MSCU1234566',
      containerTypeId: 2,
      cargoWeightKg: '12500.5',
      cargoVolumeCbm: null,
    }, { headers: { 'Idempotency-Key': expect.any(String) } }));
  });

  it('keeps the same idempotency key when a route save is retried and supports Escape cancel', async () => {
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(response);
    apiPost.mockRejectedValueOnce(new Error('Mạng tạm thời gián đoạn')).mockResolvedValueOnce({ line: detail.containers[0] });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));
    fireEvent.click(await screen.findByLabelText('Cảng nâng'));
    fireEvent.click(screen.getByRole('option', { name: 'DV · Cảng Đình Vũ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));
    expect(await screen.findByText('Mạng tạm thời gián đoạn')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiPost.mock.calls[0]?.[2]?.headers?.['Idempotency-Key']).toBe(apiPost.mock.calls[1]?.[2]?.headers?.['Idempotency-Key']);

    apiGet.mockResolvedValueOnce(detail);
    fireEvent.click(await screen.findByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));
    const editor = (await screen.findByLabelText('Cảng nâng')).closest('.shipment-container-ledger__inline-editor')!;
    fireEvent.keyDown(editor, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Hủy hành trình CONT-002' })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ })));
  });

  it('saves the selected container schedule without changing the whole shipment', async () => {
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(response);
    apiPost.mockResolvedValueOnce({ line: detail.containers[0] });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa lịch trình CONT-002/ }));
    fireEvent.change(await screen.findByLabelText('Ngày đóng hàng'), { target: { value: '22/08/2026' } });
    fireEvent.change(screen.getByLabelText('Giờ đóng hàng'), { target: { value: '09:30' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu lịch trình CONT-002' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/shipments/cus-workspace/2/containers/12', {
      expectedShipmentVersion: 7,
      customerAppointmentAt: '2026-08-22T09:30:00+07:00',
    }, { headers: { 'Idempotency-Key': expect.any(String) } }));
  });

  it('edits the selected container appointment without exposing a shipment-level delivery date', async () => {
    const appointmentAt = '2026-08-22T03:15:00.000Z';
    apiGet.mockResolvedValueOnce({
      ...response,
      items: response.items.map((row) => row.id === 12 ? { ...row, transportDate: null, customerAppointmentAt: appointmentAt } : row),
    }).mockResolvedValueOnce({
      ...detail,
      containers: [{ ...detail.containers[0], customerAppointmentAt: appointmentAt }],
    }).mockResolvedValueOnce(response);
    apiPost.mockResolvedValueOnce({ line: { ...detail.containers[0], customerAppointmentAt: '2026-08-23T03:15:00.000Z' } });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: /^Chỉnh sửa lịch trình CONT-002/ }));
    // Segmented date field: anchor to the DD slot exactly — the sibling
    // segments carry 'Tháng/Năm — …' names that also contain the label.
    const appointmentDate = await screen.findByLabelText(/^Ngày (đóng|trả) hàng$/);
    const appointmentGroup = (appointmentDate as HTMLElement).closest('[data-seg-part="date"]')!;
    const appointmentSeg = (key: string) => appointmentGroup.querySelector<HTMLInputElement>(`input[data-seg="${key}"]`)!;
    expect((appointmentDate as HTMLInputElement).value).toBe('22');
    expect(appointmentSeg('mm2').value).toBe('08');
    expect(appointmentSeg('yyyy').value).toBe('2026');
    expect(screen.queryByLabelText('Ngày vận chuyển')).toBeNull();
    fireEvent.change(appointmentDate, { target: { value: '23/08/2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu lịch trình CONT-002' }));

    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/shipments/cus-workspace/2/containers/12', {
      expectedShipmentVersion: 7,
      customerAppointmentAt: '2026-08-23T10:15:00+07:00',
    }, { headers: { 'Idempotency-Key': expect.any(String) } }));
    expect(apiPut).not.toHaveBeenCalled();
  });

  it('does not render a redundant customer-appointment row in the detail ledger', async () => {
    const appointmentResponse = {
      ...response,
      items: response.items.map((row) => row.id === 12 ? { ...row, customerAppointmentAt: '2026-08-22T03:15:00.000Z' } : row),
    };
    apiGet.mockResolvedValueOnce(appointmentResponse).mockResolvedValueOnce(detail);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    expect(screen.queryByText(/Hẹn khách/)).toBeNull();
    expect(screen.queryByRole('button', { name: /giờ hẹn khách/ })).toBeNull();
  });

  it('represents an internal-fleet assignment without forcing an external carrier', async () => {
    const ownDetail = {
      ...detail,
      containers: [{ ...detail.containers[0], carrierType: 'OWN', carrierName: 'SilverSea', permissions: { ...detail.containers[0].permissions, plateEditable: false } }],
    } as unknown as ShipmentCusWorkspaceDetail;
    // SIL-167: the OWN vehicle editor also fetches the own-fleet plate list
    // (dispatch-fleet TRUCK) — a catch-all keeps that third GET deterministic.
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(ownDetail)
      .mockResolvedValue({ items: [], total: 0, limit: 50, nextCursor: null });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa phân xe CONT-002/ }));

    expect((await screen.findByLabelText('Nhà xe')).textContent).toContain('Đội xe SilverSea');
    // CUS plans the internal plate too (Cap_nhat_UI_va_logic 1.3): the input
    // renders for OWN, gated by permissions, and the plan-semantics note rides
    // its own seam — the sentence itself is trimmed freely (card 20260930_216).
    expect(screen.getByTestId('plate-plan-note')).toBeTruthy();
    const plateInput = screen.getByLabelText('Biển số xe') as HTMLInputElement;
    expect(plateInput.disabled).toBe(true);
  });

  it('enables the internal-fleet plate input when permissions allow', async () => {
    const ownEditableDetail = {
      ...detail,
      containers: [{ ...detail.containers[0], carrierType: 'OWN', carrierName: 'SilverSea', permissions: { ...detail.containers[0].permissions, plateEditable: true } }],
    } as unknown as ShipmentCusWorkspaceDetail;
    // SIL-167: catch-all for the OWN editor's own-fleet plate fetch.
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(ownEditableDetail)
      .mockResolvedValue({ items: [], total: 0, limit: 50, nextCursor: null });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa phân xe CONT-002/ }));

    const plateInput = await screen.findByLabelText('Biển số xe') as HTMLInputElement;
    expect(plateInput.disabled).toBe(false);
  });

  it('reloads and rebases an inline editor after an optimistic conflict', async () => {
    const refreshedDetail = {
      ...detail,
      summary: { ...detail.summary, version: 8 },
      containers: [{ ...detail.containers[0], shipmentVersion: 8, dropoffSiteId: 33, dropoffSite: 'Cảng Đình Vũ' }],
    } as unknown as ShipmentCusWorkspaceDetail;
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(refreshedDetail).mockResolvedValueOnce(response);
    apiPost.mockRejectedValueOnce(new ApiError(409, {}, 'Lô hàng vừa thay đổi.')).mockResolvedValueOnce({ line: refreshedDetail.containers[0] });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));
    fireEvent.click(await screen.findByLabelText('Cảng nâng'));
    fireEvent.click(screen.getByRole('option', { name: 'DV · Cảng Đình Vũ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));

    await waitFor(() => expect(screen.getAllByRole('status').some((element) => element.textContent?.includes('Đã tải bản mới nhất'))).toBe(true));
    expect(screen.getByRole('button', { name: 'Hủy hành trình CONT-002' })).toBeTruthy();
    expect(screen.getByLabelText('Cảng hạ').textContent).toContain('DV · Cảng Đình Vũ');
    fireEvent.click(screen.getByLabelText('Cảng nâng'));
    fireEvent.click(screen.getByRole('option', { name: 'DV · Cảng Đình Vũ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));
    await waitFor(() => expect(apiPost).toHaveBeenLastCalledWith('/shipments/cus-workspace/2/containers/12', {
      expectedShipmentVersion: 8,
      liftSiteId: 33,
      dropoffSiteId: 33,
    }, { headers: { 'Idempotency-Key': expect.any(String) } }));
  });

  it('keeps the route draft and shows a domain 409 inline instead of treating it as stale data', async () => {
    const domainMessage = 'Hình thức hàng FCL/LCL chưa được xác định.';
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail);
    apiPost.mockRejectedValueOnce(new ApiError(409, { error: domainMessage }, domainMessage));
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));
    fireEvent.click(await screen.findByLabelText('Cảng nâng'));
    fireEvent.click(screen.getByRole('option', { name: 'DV · Cảng Đình Vũ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(domainMessage);
    expect(screen.getByRole('button', { name: 'Hủy hành trình CONT-002' })).toBeTruthy();
    expect(screen.getByLabelText('Cảng nâng').textContent).toContain('DV · Cảng Đình Vũ');
    expect(screen.queryByText(/Đã tải bản mới nhất/)).toBeNull();
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it('treats a newer change-request 409 as stale data and rebases the editor', async () => {
    const refreshedDetail = {
      ...detail,
      summary: { ...detail.summary, version: 8 },
    } as unknown as ShipmentCusWorkspaceDetail;
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(refreshedDetail).mockResolvedValueOnce(response);
    apiPost.mockRejectedValueOnce(new ApiError(409, {}, 'Lô hàng đã có yêu cầu thay đổi mới hơn. Vui lòng tải lại.'));
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));
    fireEvent.click(await screen.findByLabelText('Cảng nâng'));
    fireEvent.click(screen.getByRole('option', { name: 'DV · Cảng Đình Vũ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));

    await waitFor(() => expect(screen.getAllByRole('status').some((element) => element.textContent?.includes('Đã tải bản mới nhất'))).toBe(true));
    expect(apiGet).toHaveBeenCalledTimes(3);
  });

  it('closes a stale editor when refreshed permissions become read-only', async () => {
    const readOnlyDetail = {
      ...detail,
      summary: { ...detail.summary, version: 8, operational: { transportDateEditable: false } },
      containers: [{
        ...detail.containers[0],
        shipmentVersion: 8,
        permissions: { ...detail.containers[0].permissions, liftSiteEditable: false, dropoffSiteEditable: false },
      }],
    } as unknown as ShipmentCusWorkspaceDetail;
    apiGet.mockResolvedValueOnce(response).mockResolvedValueOnce(detail).mockResolvedValueOnce(readOnlyDetail);
    apiPost.mockRejectedValueOnce(new ApiError(409, {}, 'Lô hàng vừa thay đổi.'));
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    fireEvent.click(screen.getByRole('button', { name: /^Chỉnh sửa điểm nâng hạ CONT-002/ }));
    fireEvent.click(await screen.findByLabelText('Cảng nâng'));
    fireEvent.click(screen.getByRole('option', { name: 'DV · Cảng Đình Vũ' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu hành trình CONT-002' }));

    expect(await screen.findByText('Quyền chỉnh sửa vừa thay đổi. Dòng này đã chuyển sang chỉ đọc.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Hủy hành trình CONT-002' })).toBeNull();
  });

  it('hides the "Chưa có ghi chú cho..." placeholders when both notes are empty', async () => {
    apiGet.mockResolvedValueOnce(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-002');
    // CONT-002 has customerNotes=null and operationalNotes=null
    // The "Chưa có ghi chú cho khách hàng" and "Chưa có ghi chú cho lái xe"
    // placeholders must NOT appear to avoid UI clutter.
    expect(screen.queryByText('Chưa có ghi chú cho khách hàng')).toBeNull();
    expect(screen.queryByText('Chưa có ghi chú cho lái xe')).toBeNull();
  });

  it('keeps the "Ghi chú" cell compact: only the present note lines render when one of the notes is empty', async () => {
    const partialNotesResponse: ShipmentCusContainerFlatResponse = {
      ...response,
      items: response.items.map((item) => item.id === 11
        ? { ...item, customerNotes: 'Lưu ca sáng', operationalNotes: null }
        : item),
    };
    apiGet.mockResolvedValueOnce(partialNotesResponse);
    // SIL-863: Ghi chú is default-hidden; the explicit empty choice shows it.
    window.localStorage.setItem('cus-containers-hidden-cols', '[]');
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-001');
    // Customer note is set; only that line is shown. The empty operational
    // note must not show its "Chưa có ghi chú cho lái xe" placeholder.
    expect(screen.getByText('Lưu ca sáng')).toBeTruthy();
    expect(screen.queryByText('Chưa có ghi chú cho lái xe')).toBeNull();
  });

  // Card 171026182554 (supersedes FB-086's 2026-10-14 restoration): the
  // workboard must not compose containers anymore — one composition surface
  // (the /shipments drawer) avoids the optimistic-version race. The former
  // add/remove flows are now absence assertions; the underlying endpoints
  // stay live for the drawer.
  it('offers no inline add/remove container actions (card 171026182554)', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-001');
    expect(screen.queryByRole('button', { name: /Thêm container cùng lô/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Xóa container/ })).toBeNull();
    expect(screen.queryByTestId('add-container-form')).toBeNull();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it('renders a lot-level row with no container actions (card 171026182554: no row has them)', async () => {
    const lotLevelResponse: ShipmentCusContainerFlatResponse = {
      ...response,
      total: 1,
      items: [{ ...response.items[0]!, id: 13, containerNumber: null, containerTypeLabel: null, isLotLevel: true }],
    };
    apiGet.mockResolvedValueOnce(lotLevelResponse);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    // SIL-1526 D2 invariant (a4591ccc): a container-less COMBINED lot keeps a
    // neutral identity — the strip reads "lô <B/L>", never "Lô hàng lẻ".
    await screen.findByText('lô BILL-12345');
    expect(screen.queryByText('Lô hàng lẻ')).toBeNull();
    expect(screen.queryByRole('button', { name: /Thêm container cùng lô/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Xóa container/ })).toBeNull();
  });

  it('names the unassigned remainder on a partly assigned lot (CR-011.2 Q2)', async () => {
    const lotRow = {
      ...response.items[0]!,
      id: -50, shipmentId: 50, ordinal: 1, containerNumber: null, containerTypeLabel: null, isLotLevel: true,
      billOrBookNumber: 'LOT-PARTIAL', carrierName: 'SilverSea', plateNumber: null, actualTruckNo: '36K-111.22',
    };
    const assigned = { ...response.items[0]!, id: 51, shipmentId: 50, ordinal: 2, containerNumber: 'CONT-50A', carrierName: 'SilverSea', plateNumber: '30H-123.45', billOrBookNumber: 'LOT-PARTIAL' };
    const unassigned = { ...response.items[1]!, id: 52, shipmentId: 50, ordinal: 3, containerNumber: 'CONT-50B', carrierName: null, plateNumber: null, billOrBookNumber: 'LOT-PARTIAL' };
    apiGet.mockResolvedValueOnce({ ...response, total: 3, items: [lotRow, assigned, unassigned] });
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

    await screen.findByText('CONT-50B');
    // 1 of the lot's 2 containers carries a carrier/plate — the two-line
    // phân xe cell names the remainder instead of staying silent.
    expect(screen.getByText('Còn 1 cont chưa phân xe')).toBeTruthy();
  });

});

describe('Trạng thái dữ liệu filter (20260917_3)', () => {
  it('reads informationStatus=MISSING from the URL, refetches with it, and raises the filter badge', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/shipments-detail?dateScope=all&informationStatus=MISSING']}><ShipmentContainersPage /></MemoryRouter>);
    expect(await screen.findByText('CONT-001')).toBeTruthy();
    const listUrl = String(apiGet.mock.lastCall?.[0] ?? '');
    expect(listUrl).toContain('informationStatus=MISSING');
    expect(screen.getByRole('button', { name: /Trạng thái dữ liệu/i })).toHaveTextContent('Chưa cập nhật');
    // The control reflects the active state (react-aria Select — interaction
    // itself is exercised by the browser rung; jsdom cannot press it).
    expect(screen.getAllByText('Chưa cập nhật').length).toBeGreaterThan(0);
  });

  it('Xóa lọc clears informationStatus, the badge, and refetches without the param', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={['/shipments-detail?dateScope=all&informationStatus=MISSING']}><ShipmentContainersPage /></MemoryRouter>);
    expect(await screen.findByText('CONT-001')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xóa bộ lọc' }));
    await waitFor(() => {
      const url = String(apiGet.mock.lastCall?.[0] ?? '');
      expect(url).not.toContain('informationStatus');
    });
    expect(screen.queryByRole('button', { name: /Trạng thái dữ liệu/i })).toHaveTextContent('Tất cả');
  });
});

describe('workboard day rollover (tab left open past Vietnam midnight)', () => {
  it('rolls the default date filter and the "Hôm nay chờ phân xe" rail at the boundary', async () => {
    vi.useFakeTimers();
    try {
      // 2026-09-16T16:30Z = 23:30 on the Vietnam wall clock, so the boundary is
      // 30 minutes away. The single row's transport date is the NEXT Vietnam
      // day and it carries no carrier, so the rail must flip 0 → 1.
      vi.setSystemTime(new Date('2026-09-16T16:30:00.000Z'));
      apiGet.mockResolvedValue({
        ...response,
        items: [{ ...response.items[1], id: 13, containerNumber: 'CONT-ROLL', transportDate: '2026-09-17', carrierName: null, plateNumber: null }],
      });
      render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);

      const settle = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
      await settle();
      expect(String(apiGet.mock.lastCall?.[0] ?? '')).toContain('transportDateFrom=2026-09-16&transportDateTo=2026-09-16');
      const railValue = () => screen.getByText('Hôm nay chờ phân xe').nextElementSibling?.textContent;
      expect(railValue()).toBe('0');

      await act(async () => { await vi.advanceTimersByTimeAsync(31 * 60 * 1000); });
      await settle();
      expect(String(apiGet.mock.lastCall?.[0] ?? '')).toContain('transportDateFrom=2026-09-17&transportDateTo=2026-09-17');
      expect(railValue()).toBe('1');
    } finally {
      vi.useRealTimers();
    }
  });
});

// SIL-434 (Muse wave-2 FAIL, 07/11/2026): the date fields carry the
// OPERATOR's own range; the page's default scope (today) is a query fact and
// never a field value. The scope's Đến used to sit in the Đến field, so the
// shared group's max bound refused every future Từ typed FIRST — the typed Từ
// never reached the page, and the next Đến edit wrote the scope's Từ instead
// (transportDateFrom=<today>, 93 rows for a 10/11..10/11 range that holds 26).
// These pins fix BOTH entry orders and the display≡query mirror. Each field
// is three segments (Ngày/Tháng/Năm) sharing the field label, so a composed
// display is asserted part by part.
describe('SIL-434 — first-pick date edits are never reset to the scope default', () => {
  const plus3 = formatVietnamDateInput(new Date(Date.now() + 3 * 86_400_000));
  const plus5 = formatVietnamDateInput(new Date(Date.now() + 5 * 86_400_000));
  const isoToText = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
  const plus3Text = isoToText(plus3);
  const plus5Text = isoToText(plus5);
  const expectDisplayed = (field: 'Từ ngày' | 'Đến ngày', iso: string) => {
    expect(screen.getByLabelText(field)).toHaveValue(iso.slice(8, 10));
    expect(screen.getByLabelText(`Tháng — ${field}`)).toHaveValue(iso.slice(5, 7));
    expect(screen.getByLabelText(`Năm — ${field}`)).toHaveValue(iso.slice(0, 4));
  };
  const typeInto = (field: 'Từ ngày' | 'Đến ngày', text: string) => {
    fireEvent.change(screen.getByLabelText(field), { target: { value: text } });
  };

  it('keeps a future Từ typed first: the query closes at the operator\'s own end, never today (QA repro)', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);
    await screen.findByText('CONT-001');

    typeInto('Từ ngày', plus3Text);
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${plus3}&transportDateTo=${plus3}`));
    // Display mirrors the applied query — the typed value must not silently
    // diverge from what the grid actually filtered (the wave-2 defect).
    expectDisplayed('Từ ngày', plus3);
    expectDisplayed('Đến ngày', plus3);

    typeInto('Đến ngày', plus5Text);
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${plus3}&transportDateTo=${plus5}`));
  });

  it('keeps the To-first order correct: Đến first closes at the scope end, then Từ overrides it', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter><ShipmentContainersPage /></MemoryRouter>);
    await screen.findByText('CONT-001');

    typeInto('Đến ngày', plus3Text);
    // A missing end takes the scope's end while the pair stays ordered.
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${plus3}`));

    typeInto('Từ ngày', plus3Text);
    // The max bound is now the operator's OWN Đến — the pick must land.
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${plus3}&transportDateTo=${plus3}`));
    expectDisplayed('Từ ngày', plus3);
    expectDisplayed('Đến ngày', plus3);
  });

  it('refills a cleared end with the scope default visibly — the range never goes implicit', async () => {
    apiGet.mockResolvedValue(response);
    render(<MemoryRouter initialEntries={[`/?transportDateFrom=${plus3}&transportDateTo=${plus3}`]}><ShipmentContainersPage /></MemoryRouter>);
    await screen.findByText('CONT-001');

    // Clearing composes only when every segment is empty (the canonical goes
    // empty and the field emits the clear).
    typeInto('Từ ngày', '');
    fireEvent.change(screen.getByLabelText('Tháng — Từ ngày'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Năm — Từ ngày'), { target: { value: '' } });
    await waitFor(() => expect(apiGet).toHaveBeenLastCalledWith(`/shipments/cus-workspace/containers?page=1&limit=20&transportDateFrom=${today}&transportDateTo=${plus3}`));
    expectDisplayed('Từ ngày', today);
  });
});

describe('view-only documents cells on the workboard (Bill/Booking · Nhập/Xuất · Hãng tàu)', () => {
  it('a click on those cells neither routes to the lot editor nor opens a popup; Số tờ khai still opens the documents editor with every field', async () => {
    const fclDetail = { ...detail, summary: { ...detail.summary, cargoMode: 'FCL' } };
    apiGet.mockImplementation((url: string) =>
      String(url).includes('/containers?') ? Promise.resolve(response) : Promise.resolve(fclDetail),
    );
    render(
      <MemoryRouter initialEntries={['/shipments-detail']}>
        <Routes>
          <Route path="/shipments-detail" element={<ShipmentContainersPage />} />
          <Route path="/shipments/:id/edit" element={<div data-testid="lot-edit-page">Sửa lô</div>} />
        </Routes>
      </MemoryRouter>,
    );

    const row = (await screen.findByText('CONT-002')).closest('tr')!;
    for (const label of ['Bill/Booking', 'Nhập/Xuất', 'Hãng tàu'] as const) {
      const td = row.querySelector<HTMLElement>(`td[data-label="${label}"]`)!;
      expect(within(td).queryByRole('button')).toBeNull();
      fireEvent.click(td.querySelector<HTMLElement>('strong, b, span')!);
      fireEvent.click(td);
    }

    // Still on the workboard: no route to the lot editor, no popup.
    expect(screen.queryByTestId('lot-edit-page')).toBeNull();
    expect(document.querySelector('.shipment-container-ledger__inline-editor')).toBeNull();

    // Số tờ khai stays the one way in: its editor carries every documents field.
    const declCell = row.querySelector<HTMLElement>('td[data-label="Số tờ khai"]')!;
    fireEvent.click(within(declCell).getByRole('button', { name: /^Chỉnh sửa ô chứng từ và hãng tàu CONT-002/ }));
    const editor = (await screen.findByLabelText('Số Booking')).closest<HTMLElement>('.shipment-container-ledger__inline-editor')!;
    expect(within(editor).getByLabelText('Số tờ khai')).toBeTruthy();
    expect(within(editor).getByRole('button', { name: /Nhập \/ Xuất/ })).toBeTruthy();
    expect(within(editor).getByLabelText('Hãng tàu')).toBeTruthy();
    expect(within(editor).getByLabelText('Số cont')).toBeTruthy();
    expect(screen.queryByTestId('lot-edit-page')).toBeNull();
  });
});

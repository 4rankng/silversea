import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../components/shared/Toast';
import { ReducedMotionProvider } from '../../hooks/usePrefersReducedMotion';

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  quickCreate: vi.fn(),
  sites: vi.fn(),
  // Card 261022093245: the shared Kho (CFS/Cảng) catalog — a separate client
  // call, so its mock stands apart from the customer-scoped sites list.
  sharedWarehouseSites: vi.fn(),
  saveContainers: vi.fn(),
  createDeclaration: vi.fn(),
  updateDeclaration: vi.fn(),
  deleteDeclaration: vi.fn(),
  updateShipment: vi.fn(),
  getShipmentDetail: vi.fn(),
  // Customer feedback 2026-09-07 — duplicate Bill/Booking guard. The
  // pre-flight check is debounced, so the mock needs to return a promise
  // that resolves to an empty conflicts array or the form will hang.
  checkDuplicate: vi.fn().mockResolvedValue([]),
  createRoute: vi.fn(),
  createCustomer: vi.fn(),
  createContainerType: vi.fn(),
  createSite: vi.fn(),
  // FB-114 171026185348: the dialog apply persists to the shared catalog
  // before touching the form; echo the name like the server does.
  createShippingLine: vi.fn(async (name: string) => ({ id: 9, name, created: true })),
}));

vi.mock('../../api/tripClient', () => ({ tripClient: { getBootstrap: mocks.bootstrap } }));

// Prod's CustomerCreateDialog invalidates the catalog blob via useQueryClient
// after creating a customer — renderPage provides a real QueryClientProvider.
// The page's tests render the workspace without a QueryClientProvider; the
// preview card's useQuery would throw — stub the component like the APIs above.
vi.mock('../../features/shipments/create/FreightPreviewCard', () => ({ FreightPreviewCard: () => null }));
vi.mock('../../api/configClient', () => ({
  configClient: {
    createRoute: mocks.createRoute,
    createCustomer: mocks.createCustomer,
    createContainerType: mocks.createContainerType,
  },
}));
vi.mock('../../api/shipmentClient', () => ({
  quickCreateShipment: mocks.quickCreate,
  listOperationalSites: mocks.sites,
  listSharedWarehouseSites: mocks.sharedWarehouseSites,
  createOperationalSite: mocks.createSite,
  saveShipmentContainers: mocks.saveContainers,
  createShipmentDeclaration: mocks.createDeclaration,
  updateShipmentDeclaration: mocks.updateDeclaration,
  deleteShipmentDeclaration: mocks.deleteDeclaration,
  updateShipment: mocks.updateShipment,
  getShipmentDetail: mocks.getShipmentDetail,
  checkShipmentReferenceDuplicate: mocks.checkDuplicate,
  createShippingLine: mocks.createShippingLine,
}));

// The duplicate guard reads its own thin client (kept off shipmentClient to
// hold that file's frozen ceiling) — route its lookup through the same mock.
vi.mock('../../api/shipmentDuplicateClient', () => ({
  checkShipmentReferenceDuplicate: mocks.checkDuplicate,
}));

vi.mock('../../components/UI', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/UI')>();
  const { createContext } = await import('react');
  return ({
  ...actual,
  Modal: ({ isOpen, onClose, title, children, footer }: {
    isOpen: boolean; onClose?: () => void; title?: string; children: React.ReactNode; footer?: React.ReactNode;
  }) => isOpen ? <div role="dialog" aria-label={title}>{children}{footer}<button type="button" onClick={onClose}>Đóng</button></div> : null,
  Drawer: ({ isOpen, onClose, title, children }: {
    isOpen: boolean; onClose?: () => void; title?: string; children: React.ReactNode;
  }) => isOpen ? <div role="dialog" aria-label={title}>{children}<button type="button" onClick={onClose}>Đóng</button></div> : null,
  ModalCompactContext: createContext(false),
  });
});

import ClerkShipmentCreatePage from './ClerkShipmentCreatePage';
import { configure } from '@testing-library/react';

const longCustomerName = 'Công ty Cổ phần Vận tải và Logistics Biển Bắc';

const bootstrap = {
  customers: [{ id: 7, name: longCustomerName }],
  routes: [{ id: 11, name: 'Cát Lái — Sóng Thần' }],
  ports: [{ id: 21, name: 'Cảng Cát Lái' }, { id: 22, name: 'Cảng ICD Sóng Thần' }],
  containerTypes: [{ id: 31, code: '40HC', name: 'Container 40 feet cao' }],
  cargoTypes: [{ id: 32, code: 'LCL', name: 'Hàng lẻ' }],
  externalCarriers: [],
};

const sites = [
  { id: 41, customerId: 7, code: 'NM01', name: 'Nhà máy Long Minh', siteType: 'FACTORY', routeId: 11, address: 'Bình Dương', googleMapsUrl: 'https://maps.google.com/example', contactName: 'Anh Nam', contactPhone: '0901000000', liftFeeInvoiceName: 'Long Minh', liftFeeInvoiceAddress: 'Bình Dương', liftFeeTaxCode: '3700000000', strictRules: 'Gọi điện trước khi vào', version: 1 },
  { id: 42, customerId: 7, code: 'KHO01', name: 'Kho Long Minh', siteType: 'WAREHOUSE', routeId: null, address: 'Bình Dương', googleMapsUrl: null, contactName: null, contactPhone: null, liftFeeInvoiceName: null, liftFeeInvoiceAddress: null, liftFeeTaxCode: null, strictRules: null, version: 1 },
];

function renderPage() {
  // CustomerCreateDialog (rendered by this page) reads useQueryClient at
  // mount — the harness needs a provider with fresh per-test caching.
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<MemoryRouter initialEntries={['/shipments/new']}><QueryClientProvider client={client}><ReducedMotionProvider><ToastProvider><Routes>
    <Route path="/shipments/new" element={<ClerkShipmentCreatePage />} />
    <Route path="/shipments" element={<div data-testid="shipment-list" />} />
    <Route path="/shipments/:id" element={<div data-testid="shipment-detail" />} />
  </Routes></ToastProvider></ReducedMotionProvider></QueryClientProvider></MemoryRouter>);
}

/** SIL-552: the TRỌNG LƯỢNG line is a ghost trigger — open the row's
 *  floating editor, type, Enter commits (the shared Enter/Lưu guard). */
function fillWeight(row: number, value: string) {
  fireEvent.click(screen.getAllByRole('button', { name: /Chỉnh sửa trọng lượng — dòng \d+/ })[row]!);
  const input = screen.getByLabelText(`Trọng lượng (kg) — dòng ${row + 1}`) as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

/** Opens row `row`'s weight editor and returns its seeded input value. */
function weightValue(row: number): string {
  fireEvent.click(screen.getAllByRole('button', { name: /Chỉnh sửa trọng lượng — dòng \d+/ })[row]!);
  return (screen.getByLabelText(`Trọng lượng (kg) — dòng ${row + 1}`) as HTMLInputElement).value;
}

async function choose(label: string, value: string) {
  const labelElement = Array.from(document.querySelectorAll('label')).find((element) => element.textContent?.trim().startsWith(label));
  const nativeSelect = labelElement?.parentElement?.querySelector('select');
  if (nativeSelect instanceof HTMLSelectElement) {
    fireEvent.change(nativeSelect, { target: { value } });
    return;
  }
  // The field's own dropdown trigger: a LISTBOX-opening button named for the
  // field (RAC Select's trigger is value text + label). The name alone cannot
  // disambiguate — the factory detail-peek action ("Xem chi tiết nhà máy Nhà
  // máy Long Minh", aria-haspopup="dialog", 20261002_268) also carries the
  // field label, and once a factory was picked the loose name regex chose IT:
  // choose() opened the detail dialog instead of the listbox and the option
  // wait below timed out with the factory catalog intact but never opened
  // (TC-CUS-FACTORY-SEARCH-07). Only a listbox trigger can satisfy this
  // branch's own contract — it is what renders [role="option"].
  const selectButton = screen
    .queryAllByRole('button', { name: new RegExp(label) })
    .find((button) => button.getAttribute('aria-haspopup') === 'listbox');
  if (selectButton) {
    fireEvent.click(selectButton);
    const option = await waitFor(() => {
      const match = document.querySelector<HTMLElement>(`[role="option"][id$="-option-${value}"]`);
      if (!match) throw new Error(`Không tìm thấy lựa chọn ${value} trong trường ${label}`);
      return match;
    });
    fireEvent.click(option);
    await waitFor(() => expect(selectButton).toHaveAttribute('aria-expanded', 'false'));
    return;
  }
  const combobox = screen.getByRole('combobox', { name: new RegExp(`^${label}`) });
  fireEvent.focus(combobox);
  fireEvent.keyDown(combobox, { key: 'ArrowDown' });
  const option = await waitFor(() => {
    const match = document.querySelector<HTMLElement>(`[role="option"][id$="-option-${value}"]`);
    if (!match) throw new Error(`Không tìm thấy lựa chọn ${value} trong trường ${label}`);
    return match;
  });
  fireEvent.click(option);
  await waitFor(() => expect(document.querySelector(`[role="option"][id$="-option-${value}"]`)).toBeNull());
}

// K2.16 (SIL-1080): switching customer while a nhà máy/kho is set holds the
// pick behind the "Đổi khách hàng?" confirm dialog — clearing is never
// silent. The held selection keeps the suggestion popover open, and
// react-aria's ariaHideOutside parks aria-hidden on the whole page (jsdom has
// no pointer-outside, so the popover never closes) — the dialog buttons here,
// and every query the callers make afterwards, must read through hidden: true.
async function switchCustomerThroughConfirmDialog(value: string) {
  const combobox = screen.getByRole('combobox', { name: new RegExp('^Khách hàng') });
  fireEvent.focus(combobox);
  fireEvent.keyDown(combobox, { key: 'ArrowDown' });
  const option = await waitFor(() => {
    const match = document.querySelector<HTMLElement>(`[role="option"][id$="-option-${value}"]`);
    if (!match) throw new Error(`Không tìm thấy lựa chọn ${value} trong trường Khách hàng`);
    return match;
  });
  fireEvent.click(option);
  // The warning MUST exist before the switch applies — this lookup is the
  // no-silent-clearing pin (K2.16); the dialog's both branches are pinned in
  // ShipmentCreateWorkspace.sil1080.test.tsx.
  fireEvent.click(await screen.findByRole('button', { name: 'Đổi khách hàng', hidden: true }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Đổi khách hàng', hidden: true })).toBeNull());
}

// 2026-09-22 (FE item-6 audit, LEAD ruling): rotating ~5s-timeout flake at
// fresh checkouts under machine load — 45 tests × heavy workspace imports.
// Per-file timeout budget, NOT a suite-lightening: assertions unchanged.
// Card 20260930_237: async queries (findBy*) ride the 1s Testing Library
// default, which loses races across this file's combobox interaction chains
// under ambient box load. Per-file async budget, same query contracts.
configure({ asyncUtilTimeout: 15000 });

// Card 20260930_237: the rotating-flake family re-measured — members cost
// 5.0-9.3s solo (SEARCH-09 cases) and trip the 15s budget under ambient box
// load. Budget raised to 30s, still per-file; the three heaviest chains
// carry their own 60s contracts below.
describe('ClerkShipmentCreatePage', { timeout: 30_000 }, () => {
  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: vi.fn().mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })) });
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.bootstrap.mockResolvedValue(bootstrap);
    mocks.sites.mockResolvedValue(sites);
    // Shared catalog mirror: WAREHOUSE rows only (the BE scope=shared shape).
    mocks.sharedWarehouseSites.mockResolvedValue(sites.filter((site) => site.siteType === 'WAREHOUSE'));
    mocks.quickCreate.mockResolvedValue({ id: 90, version: 1 });
    mocks.saveContainers.mockResolvedValue({ shipmentVersion: 2, items: [], upsertedIds: [], changeMode: 'DIRECT', changeRequestId: null });
    mocks.createDeclaration.mockResolvedValue({ id: 1 });
    mocks.updateDeclaration.mockResolvedValue({ id: 1 });
    // The guard's lookup is a plain promise consumer — after the blanket
    // mockReset it must keep resolving to [] or the form crashes on .then.
    mocks.checkDuplicate.mockResolvedValue([]);
    mocks.updateShipment.mockResolvedValue({ id: 90, version: 2 });
    mocks.getShipmentDetail.mockResolvedValue({ shipment: { id: 90, version: 1 } });
    mocks.createRoute.mockResolvedValue({
      id: 12,
      name: 'Cảng Cái Mép — KCN Mỹ Phước',
      shortName: 'Cái Mép — Mỹ Phước',
      distanceKm: 95,
      isMountain: false,
      fixedFuelAllowance: null,
      tollsStations: null,
      driverSalary: null,
      defaultLegs: null,
      createdAt: '2026-08-18T00:00:00.000Z',
      updatedAt: '2026-08-18T00:00:00.000Z',
      deletedAt: null,
    });
    mocks.createCustomer.mockResolvedValue({
      id: 8,
      name: 'Công ty TNHH Thương mại Phú Cường',
      shortName: 'Phú Cường',
      taxCode: '0312345678',
      partnerId: null,
      contactPerson: 'Chị Lan',
      phone: '0909123456',
      contactInfo: null,
      creditLimit: null,
      creditWarningThreshold: null,
      paymentTermDays: null,
      fuelSurchargeSharePct: null,
      paymentDatePolicy: 'NEXT_BUSINESS_DAY',
      status: 'ACTIVE',
      isCarrier: false,
      debitNoteMode: 'MONTHLY',
      debitNoteTemplateId: null,
      linkedSupplierId: null,
      createdAt: '2026-08-29T00:00:00.000Z',
      updatedAt: '2026-08-29T00:00:00.000Z',
      deletedAt: null,
    });
  });

  it('shows the head + footer twin bars (KB §3.2.7) without the superseded dispatch action', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    // SIL-917 (KB §3.2.7, audit 24/11 — supersedes SIL-510 for the create
    // worksheet): the head cluster rides the topline with the plain names;
    // the fixed bottom bar keeps its "(cuối trang)" twin labels.
    expect(screen.getByRole('heading', { level: 1, name: 'Tạo lô hàng' })).toBeTruthy();
    const topline = document.querySelector('.csc-topline')!;
    expect(topline.querySelectorAll('button')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Tạo lô hàng' }).closest('.csc-topline')).toBe(topline);
    const bar = document.querySelector('.csc-form-actions')!;
    expect(bar).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tạo lô hàng (cuối trang)' }).closest('.csc-form-actions')).toBe(bar);
    expect(screen.getByRole('button', { name: 'Tạo lô hàng' })).toHaveClass('min-h-11');
    expect(screen.getByRole('button', { name: 'Huỷ' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Lưu nháp' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Lưu bản nháp|Gửi sang điều phối/ })).toBeNull();
    expect(document.querySelector('.csc-action-bar')).toBeNull();
  });

  it('uses the approved Vietnamese cargo-mode copy while payloads keep FCL/LCL wire values', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    // Card 20260930_237 async budget + card 20260930_241 rider (be86e189,
    // user directive): the Loại hàng control reads 'Hàng FCL' — the lengthy
    // 'Hàng nguyên container (Cont)' copy is retired, so the old no-FCL-jargon
    // assertion is superseded by the approved short copy below. Wire values
    // stay FCL/LCL (asserted via the payload below).
    expect(await screen.findByText('Hàng FCL')).toBeTruthy();
    expect(await screen.findByText('Hàng lẻ')).toBeTruthy();

    await choose('Khách hàng', '7');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalled());
    expect(mocks.quickCreate.mock.calls[0][0].cargoMode).toBe('FCL');
  });

  it('renders one data-flag checkbox treatment and states why Bill/Booking is locked', async () => {
    const { container } = renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    // Card 20260922_31: every boolean data flag on the form — Lệnh chạy
    // ngoài, Có cược container, Đóng kết hợp — wears the SAME plain inline
    // checkbox treatment, and no other flag treatment survives in the DOM.
    // SIL-643 (id 748): the TC5 per-row Phân loại radios are GONE — the chip
    // family is back to the three boolean flags alone.
    const flagLabels = Array.from(container.querySelectorAll('label.csc-flag-checkbox'));
    expect(flagLabels.map((label) => label.textContent?.trim())).toEqual([
      'Lệnh chạy ngoài',
      'Có cược container',
      'Đóng kết hợp',
    ]);
    expect(flagLabels.filter((label) => label.querySelector('input[type="checkbox"]') !== null)).toHaveLength(3);
    expect(flagLabels.filter((label) => label.querySelector('input[type="radio"]') !== null)).toHaveLength(0);
    expect(container.querySelectorAll('.csc-combined-toggle, .csc-adhoc-toggle, .csc-adhoc-toggle--chip')).toHaveLength(0);
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(3);

    // The required Bill/Booking field is locked before a trade direction is
    // picked — and says why, instead of sitting there silently disabled.
    const booking = container.querySelector<HTMLInputElement>('[data-field-id="shipment-booking-ref"] input');
    expect(booking?.disabled).toBe(true);
    expect(container.querySelector('[data-field-id="shipment-booking-ref"]')?.textContent)
      .toContain('Chọn Hình thức xuất nhập khẩu trước');

    // Choosing the direction unlocks the field and retires the reason.
    await choose('Hình thức xuất nhập khẩu', 'EXPORT');
    await waitFor(() => expect(booking?.disabled).toBe(false));
    expect(container.querySelector('[data-field-id="shipment-booking-ref"]')?.textContent)
      .not.toContain('Chọn Hình thức xuất nhập khẩu trước');
  });

  it('labels notes by recipient and sends driver notes through the canonical API field', async () => {
    renderPage();
    // SIL-611: the notes pair is the form's LAST band, titled "Ghi chú",
    // below Thông tin hàng.
    const notesHeading = await screen.findByRole('heading', { name: 'Ghi chú' });
    const notesSection = notesHeading.closest('#shipment-section-notes');
    expect(notesSection).toBeTruthy();
    expect(document.querySelector('#shipment-section-cargo')!.compareDocumentPosition(
      notesSection!,
    ) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Ghi chú cho khách hàng'), { target: { value: 'Khách cần bản scan' } });
    fireEvent.change(screen.getByLabelText('Ghi chú cho lái xe'), { target: { value: 'Gọi bảo vệ trước khi vào' } });
    await choose('Khách hàng', '7');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));

    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(expect.objectContaining({
      customerNotes: 'Khách cần bản scan',
      driverNotes: 'Gọi bảo vệ trước khi vào',
    }), expect.any(String)));
    expect(mocks.quickCreate.mock.calls[0][0]).not.toHaveProperty('operationalNotes');
  });

  it('keeps a whitespace seam between the section title and the first sub-label (card 071026204720)', async () => {
    // Text-level flattens (textContent) carry no block boundaries — the notes
    // section's title and the first sub-label must not run on as "Ghi chúGhi
    // chú cho khách hàng" the way the staging retest read. The pin is
    // label-agnostic on purpose: the card protects the SEAM, not one
    // particular first label. Asserting a hardcoded first label made the pin
    // go stale the moment a field moved (SIL-611 relocated the band below
    // Thông tin hàng wholesale).
    const { container } = renderPage();
    await screen.findByRole('heading', { name: 'Ghi chú' });
    const section = container.querySelector('#shipment-section-notes');
    const text = section?.textContent ?? '';
    // No run-on: the title must never be immediately followed by a non-space.
    expect(text).not.toMatch(/Ghi chú(?=\S)/);
    // And something must actually follow it after the seam.
    expect(text).toMatch(/Ghi chú\s+\S/);
  });

  it('renders long customer names in the customer-specific dropdown treatment', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    const combobox = screen.getByRole('combobox', { name: /^Khách hàng/ });
    fireEvent.focus(combobox);
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });

    const option = await screen.findByRole('option', { name: longCustomerName });
    expect(option.className).toContain('csc-customer-option');
    expect(document.querySelector('.csc-customer-popover')).toBeTruthy();
    expect(combobox.closest('.csc-customer-field')).toBeTruthy();
  });

  it('keeps the customer combobox open on focus so typing filters the dropdown', async () => {
    // Spec: the customer field is a proper combobox. Focusing the field
    // pops the overlay (production: openOnPress + menuTrigger=focus);
    // jsdom needs an explicit ArrowDown to drive the keyboard handler
    // the same way. The typed text stays in the input — `form.customerId`
    // only updates when the user actually picks a row.
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    const combobox = screen.getByRole('combobox', { name: /^Khách hàng/ }) as HTMLInputElement;
    // Open the popover first (the long-name test covers unfiltered list);
    // here we just confirm the searchable wiring doesn't regress — the
    // overlay still opens on focus + ArrowDown.
    fireEvent.focus(combobox);
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(await screen.findByRole('option', { name: longCustomerName })).toBeTruthy();
  });

  it('uses an application-styled menu for every shipment-create select', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    const tradeDirection = screen.getByRole('button', { name: /Hình thức xuất nhập khẩu/ });
    expect(tradeDirection.tagName).not.toBe('SELECT');
    const accessibilitySelect = tradeDirection.closest('.csc-select-field')?.querySelector('select');
    expect(accessibilitySelect).toHaveAttribute('tabindex', '-1');

    fireEvent.click(tradeDirection);
    expect(tradeDirection).toHaveAttribute('aria-expanded', 'true');
    expect((await screen.findByRole('listbox')).closest('.csc-select-popover')).toBeTruthy();

    fireEvent.click(screen.getByRole('option', { name: 'Nhập khẩu' }));
    await waitFor(() => expect(tradeDirection).toHaveAttribute('aria-expanded', 'false'));
    await waitFor(() => expect(tradeDirection).toHaveFocus());

    tradeDirection.focus();
    fireEvent.click(tradeDirection);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape', code: 'Escape' });
    await waitFor(() => expect(tradeDirection).toHaveAttribute('aria-expanded', 'false'));
    await waitFor(() => expect(tradeDirection).toHaveFocus());
  });

  it('adds a custom shipping line through the visible add action', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    // FB-114 (171026122150 + verify-fail 171026185348): the pencil action
    // NAMES THE LOT ("Đặt tên hãng tàu cho lô này") and persists the name to
    // the shared catalog server-side; the field hint states both effects.
    const addButton = screen.getByRole('button', { name: 'Đặt tên hãng tàu cho lô này' });
    fireEvent.click(addButton);

    const dialog = await screen.findByRole('dialog', { name: 'Đặt tên hãng tàu cho lô này' });
    const nameAction = dialog.querySelector('.csc-shipping-line-dialog__name-action');
    expect(nameAction).toContainElement(within(dialog).getByLabelText('Tên hãng tàu'));
    expect(nameAction).toContainElement(within(dialog).getByRole('button', { name: 'Áp dụng' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Áp dụng' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Vui lòng nhập tên hãng tàu');

    fireEvent.change(within(dialog).getByLabelText('Tên hãng tàu'), { target: { value: '  Ocean Network Express  ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Áp dụng' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Đặt tên hãng tàu cho lô này' })).toBeNull());
    // Persist first (trimmed), then the lot field.
    expect(mocks.createShippingLine).toHaveBeenCalledWith('Ocean Network Express');
    expect((screen.getByRole('combobox', { name: /^Hãng tàu/ }) as HTMLInputElement).value).toBe('Ocean Network Express');
    // SIL-499: the 2-sentence usage hint is gone (§8 lecturing-copy ban) —
    // the pencil affordance keeps its honest aria naming instead.
    expect(screen.queryByText(/Danh mục hãng tàu lấy từ Nhà cung cấp/)).toBeNull();
    expect(addButton).toHaveFocus();
  });

  it('keeps the current shipping line when the add dialog is cancelled', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    const shippingLine = screen.getByRole('combobox', { name: /^Hãng tàu/ });
    fireEvent.change(shippingLine, { target: { value: 'MSC' } });
    const addButton = screen.getByRole('button', { name: 'Đặt tên hãng tàu cho lô này' });
    fireEvent.click(addButton);

    const dialog = await screen.findByRole('dialog', { name: 'Đặt tên hãng tàu cho lô này' });
    fireEvent.change(within(dialog).getByLabelText('Tên hãng tàu'), { target: { value: 'ONE' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Đặt tên hãng tàu cho lô này' })).toBeNull());
    expect((shippingLine as HTMLInputElement).value).toBe('MSC');
    expect(addButton).toHaveFocus();
  });

  it('creates and selects a route from the visible shipment-intake action', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await screen.findByRole('heading', { name: 'Điểm vận hành & tuyến' });

    const addButton = screen.getByRole('button', { name: 'Thêm tuyến đường' });
    fireEvent.click(addButton);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm tuyến đường' });
    const distanceAction = dialog.querySelector('.route-create-dialog__distance-action');
    expect(distanceAction).toContainElement(within(dialog).getByLabelText('Khoảng cách (km)'));
    expect(distanceAction).toContainElement(within(dialog).getByRole('button', { name: 'Thêm tuyến đường' }));

    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm tuyến đường' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Vui lòng nhập tên đầy đủ');

    fireEvent.change(within(dialog).getByLabelText('Tên đầy đủ'), { target: { value: '  Cảng Cái Mép — KCN Mỹ Phước  ' } });
    fireEvent.change(within(dialog).getByLabelText('Tên ngắn'), { target: { value: '  Cái Mép — Mỹ Phước  ' } });
    fireEvent.change(within(dialog).getByLabelText('Khoảng cách (km)'), { target: { value: '95' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm tuyến đường' }));

    await waitFor(() => expect(mocks.createRoute).toHaveBeenCalledWith({
      name: 'Cảng Cái Mép — KCN Mỹ Phước',
      shortName: 'Cái Mép — Mỹ Phước',
      distanceKm: 95,
      isMountain: false,
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm tuyến đường' })).toBeNull());
    expect((screen.getByRole('combobox', { name: /^Tuyến đường/ }) as HTMLInputElement).value).toBe('Cái Mép — Mỹ Phước');
    expect(addButton).toHaveFocus();
  });

  it('keeps the selected route when route creation is cancelled', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await screen.findByRole('heading', { name: 'Điểm vận hành & tuyến' });
    await choose('Tuyến đường', '11');

    const addButton = screen.getByRole('button', { name: 'Thêm tuyến đường' });
    fireEvent.click(addButton);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm tuyến đường' });
    fireEvent.change(within(dialog).getByLabelText('Tên đầy đủ'), { target: { value: 'Không lưu' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm tuyến đường' })).toBeNull());
    expect((screen.getByRole('combobox', { name: /^Tuyến đường/ }) as HTMLInputElement).value).toBe('Cát Lái — Sóng Thần');
    expect(mocks.createRoute).not.toHaveBeenCalled();
    expect(addButton).toHaveFocus();
  });

  it('creates and selects a customer from the visible shipment-intake action', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    const addButton = screen.getByRole('button', { name: 'Thêm khách hàng' });
    fireEvent.click(addButton);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm khách hàng' });

    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm khách hàng' }));
    expect(within(dialog).getByRole('alert').textContent).toContain('Vui lòng nhập tên khách hàng');

    fireEvent.change(within(dialog).getByLabelText('Tên khách hàng'), { target: { value: '  Công ty TNHH Thương mại Phú Cường  ' } });
    fireEvent.change(within(dialog).getByLabelText('Mã số thuế'), { target: { value: '0312345678' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm khách hàng' }));

    await waitFor(() => expect(mocks.createCustomer).toHaveBeenCalledWith({
      name: 'Công ty TNHH Thương mại Phú Cường',
      taxCode: '0312345678',
      contactPerson: undefined,
      phone: undefined,
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm khách hàng' })).toBeNull());
    expect((screen.getByRole('combobox', { name: /^Khách hàng/ }) as HTMLInputElement).value).toBe('Công ty TNHH Thương mại Phú Cường');
    expect(addButton).toHaveFocus();
  });

  it('keeps the selected customer when customer creation is cancelled', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');

    const addButton = screen.getByRole('button', { name: 'Thêm khách hàng' });
    fireEvent.click(addButton);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm khách hàng' });
    fireEvent.change(within(dialog).getByLabelText('Tên khách hàng'), { target: { value: 'Không lưu' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Đóng' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm khách hàng' })).toBeNull());
    expect((screen.getByRole('combobox', { name: /^Khách hàng/ }) as HTMLInputElement).value).toBe(longCustomerName);
    expect(mocks.createCustomer).not.toHaveBeenCalled();
    expect(addButton).toHaveFocus();
  });

  it('picks up a customer created elsewhere once the tab regains focus, without a reload', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    expect(mocks.bootstrap).toHaveBeenCalledTimes(1);

    mocks.bootstrap.mockResolvedValue({
      ...bootstrap,
      customers: [...bootstrap.customers, { id: 8, name: 'Công ty TNHH Thương mại Phú Cường' }],
    });
    fireEvent(window, new Event('focus'));

    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
    const combobox = screen.getByRole('combobox', { name: /^Khách hàng/ });
    fireEvent.focus(combobox);
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(await screen.findByRole('option', { name: 'Công ty TNHH Thương mại Phú Cường' })).toBeTruthy();
  });

  it('keeps a locally-created customer when revalidation returns a scoped list without it', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });

    const addButton = screen.getByRole('button', { name: 'Thêm khách hàng' });
    fireEvent.click(addButton);
    const dialog = await screen.findByRole('dialog', { name: 'Thêm khách hàng' });
    mocks.createCustomer.mockResolvedValueOnce({
      ...bootstrap.customers[0]!,
      id: 9,
      name: 'Công ty TNHH Chưa Gán Scope',
    });
    fireEvent.change(within(dialog).getByLabelText('Tên khách hàng'), { target: { value: 'Công ty TNHH Chưa Gán Scope' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm khách hàng' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm khách hàng' })).toBeNull());
    expect((screen.getByRole('combobox', { name: /^Khách hàng/ }) as HTMLInputElement).value).toBe('Công ty TNHH Chưa Gán Scope');

    // Clerk-scope bootstrap still lacks the row (an admin has to assign it);
    // revalidation must merge, not replace — the selected value may not be
    // yanked out from under the form.
    mocks.bootstrap.mockResolvedValue(bootstrap);
    fireEvent(window, new Event('focus'));

    await waitFor(() => expect(mocks.bootstrap).toHaveBeenCalledTimes(2));
    expect((screen.getByRole('combobox', { name: /^Khách hàng/ }) as HTMLInputElement).value).toBe('Công ty TNHH Chưa Gán Scope');
    const combobox = screen.getByRole('combobox', { name: /^Khách hàng/ });
    fireEvent.focus(combobox);
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    expect(await screen.findByRole('option', { name: 'Công ty TNHH Chưa Gán Scope' })).toBeTruthy();
  });

  it('requires a customer before creating a shipment', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    const customer = screen.getByRole('combobox', { name: /^Khách hàng/ });
    await waitFor(() => expect(customer).toHaveFocus());
    expect(customer).toHaveAttribute('aria-invalid', 'true');
    // Focusing the invalid customer opens its options and temporarily hides
    // sibling regions from assistive technology. Dismiss it to read the field
    // error. SIL-627: the "Cần bổ sung" panel is retired — the same DRAFT
    // copy paints per-field under the customer field.
    fireEvent.keyDown(customer, { key: 'Escape' });
    await waitFor(() => {
      const field = document.querySelector('[data-field="shipment-customer"]');
      expect(field?.textContent).toContain('Chọn khách hàng để tạo lô hàng');
    });
    expect(screen.queryByText(/Cần bổ sung/)).toBeNull();
    expect(mocks.quickCreate).not.toHaveBeenCalled();
  });

  it('creates a customer-only shipment without a manual dispatch request', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(expect.objectContaining({ customerId: 7, cargoMode: 'FCL' }), expect.any(String)));
    // Card 20260930_237: the post-create shipment-list render rides the 1s
    // default findBy budget and lost that race under parallel load; explicit
    // 15s polling budget, same element contract.
    expect(await screen.findByTestId('shipment-detail', {}, { timeout: 15000 })).toBeTruthy();
  });

  it('Tạo lô hàng runs the full intake validation instead of the customer-only draft gate', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    fireEvent.click(screen.getByRole('button', { name: 'Tạo lô hàng' }));
    // The satisfied customer field is not enough for the CREATE intent: the
    // rest of the missing intake data paints per-field (SIL-627 retired the
    // summary banner) and nothing is saved.
    await waitFor(() => {
      expect(document.body.textContent).toContain('Chọn hình thức nhập khẩu hoặc xuất khẩu');
    });
    expect(screen.queryByText(/Cần bổ sung/)).toBeNull();
    expect(document.querySelector('.csc-validation-summary')).toBeNull();
    expect(mocks.quickCreate).not.toHaveBeenCalled();
  });

  it('SIL-521 + SIL-701: không còn ô Số tờ khai CẤP LÔ — per-cont column rides containers[]', async () => {
    // Supersede VID-CUS-04 + card 328 pins: the chip strip and its draft/
    // dedupe/retry machinery are retired — lot-level tờ khai is gone for
    // good (SIL-521 điểm 4). Owner ruling 30/10 (SIL-701/SIL-600) REVERSES
    // the per-cont half of the old pin: the create form now carries a
    // per-cont SỐ TỜ KHAI column that enters at create time through
    // `containers[].declarationNumber` — never a lot-level key, never a
    // shipment_declarations entity.
    mocks.quickCreate.mockResolvedValue({ id: 90, version: 1 });
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');

    // Per-cont inputs exist inside the container sheet (SIL-600)…
    expect(screen.getAllByLabelText('Số tờ khai').length).toBeGreaterThanOrEqual(1);
    // …while every lot-level channel stays retired.
    expect(document.querySelector('[data-field-id="shipment-declarations"]')).toBeNull();
    expect(document.querySelector('.csc-declaration-strip')).toBeNull();
    // …while the per-cont column is present and writable at create time.
    await choose('Loại container', '31');
    const declarationInput = screen.getByLabelText('Số tờ khai') as HTMLInputElement;
    fireEvent.change(declarationInput, { target: { value: 'TK-SIL701-01' } });

    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledTimes(1));
    const body = mocks.quickCreate.mock.calls[0][0] as Record<string, unknown>;
    expect(body).not.toHaveProperty('declarationNumber');
    expect(body).not.toHaveProperty('declarationNumbers');
    expect(body.containers).toEqual([
      expect.objectContaining({ containerTypeId: 31, declarationNumber: 'TK-SIL701-01' }),
    ]);
    expect(mocks.createDeclaration).not.toHaveBeenCalled();
    expect(mocks.updateDeclaration).not.toHaveBeenCalled();
    expect(mocks.deleteDeclaration).not.toHaveBeenCalled();
    expect(await screen.findByTestId('shipment-detail', {}, { timeout: 15000 })).toBeTruthy();
  });

  it('hides the FCL volume field and copies the previous container when adding a row', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    expect(screen.queryByLabelText('Thể tích (m³)')).toBeNull();
    fireEvent.change(screen.getByLabelText('Số container'), { target: { value: 'MSCU6639870' } });
    fillWeight(0, '12000');
    fireEvent.change(screen.getByLabelText('Giờ — Ngày giờ đóng trả'), { target: { value: '09:30' } });
    fireEvent.change(screen.getByLabelText('Ngày — Ngày giờ đóng trả'), { target: { value: '20/08/2026' } });

    fireEvent.click(screen.getByRole('button', { name: 'Thêm container' }));

    expect(screen.getAllByLabelText('Số container').map((field) => (field as HTMLInputElement).value)).toEqual(['MSCU6639870', '']);
    expect([weightValue(0), weightValue(1)]).toEqual(['12000', '12000']);
    expect(screen.getAllByLabelText('Giờ — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(['09', '09']);
    expect(screen.getAllByLabelText('Phút — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(['30', '30']);
    expect(screen.getAllByLabelText('Ngày — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(['20', '20']);
    expect(screen.getAllByLabelText('Tháng — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(['08', '08']);
    expect(screen.getAllByLabelText('Năm — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(['2026', '2026']);
  });

  it('removes the FCL shipment-level factory/route section and keeps each container route independent', async () => {
    mocks.bootstrap.mockResolvedValue({
      ...bootstrap,
      routes: [...bootstrap.routes, { id: 12, name: 'Cái Mép — Mỹ Phước' }],
    });
    // A factory WITHOUT a configured route keeps the manual route channel
    // open (KB §3.2 exception) — the manual pick's entry point under the
    // SIL-1155 factory-route lock.
    mocks.sites.mockResolvedValue([...sites, { ...sites[0], id: 43, name: 'Nhà máy không tuyến', routeId: null }]);
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    expect(screen.queryByRole('heading', { name: 'Điểm vận hành & tuyến' })).toBeNull();
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent?.replace(/ \*$/, ''))).toContain('Tuyến đường');
    await choose('Khách hàng', '7');
    await choose('Nhà máy', '43');
    // SIL-1155: the route opens only once a factory exists.
    await choose('Tuyến đường', '12');
    await choose('Nhà máy', '41');
    // MasterDataNhaMay §3.2: the factory owns the route — choosing nhà máy 41
    // (routeId 11) overrides the manual route-12 pick and locks the cell to
    // the factory's configured route.
    expect(screen.getByText('Cát Lái — Sóng Thần', { selector: '.csc-container-cell__display' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(
      expect.objectContaining({ routeId: null, operationalSiteId: null, containers: [expect.objectContaining({ routeId: 11, operationalSiteId: 41 })] }),
      expect.any(String),
    ));
    expect(mocks.saveContainers).not.toHaveBeenCalled();
  });

  it('TC-CUS-FACTORY-SEARCH-02 searches the factory code and saves the selected factory ID', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    await choose('Khách hàng', '7');
    const factory = screen.getByRole('combobox', { name: 'Nhà máy' });
    fireEvent.focus(factory);
    fireEvent.keyDown(factory, { key: 'ArrowDown' });
    fireEvent.change(factory, { target: { value: '  nm01  ' } });
    const option = await screen.findByRole('option', { name: /Nhà máy Long Minh/ });
    // The code still MATCHES the query but is no longer rendered in the option:
    // the search chain bloated every row of the dropdown (20260917_13).
    expect(option).not.toHaveTextContent('NM01');
    expect(factory).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(option);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(
      expect.objectContaining({ containers: [expect.objectContaining({ operationalSiteId: 41, routeId: 11 })] }),
      expect.any(String),
    ));
    expect(mocks.saveContainers).not.toHaveBeenCalled();
  });

  // Card 20260930_237: the customer-change → factory/route clear-down chain
  // measured 18.0s in a full run, and this file's heavy combobox family
  // reaches 25.0s solo (VID replace=true). Explicit 60s contract (~2.4x
  // the solo peak, the house drawer-deadline ratio).
  it('TC-CUS-FACTORY-SEARCH-05 clears each previous factory and its derived route when customer changes', { timeout: 60000 }, async () => {
    mocks.bootstrap.mockResolvedValue({
      ...bootstrap,
      customers: [...bootstrap.customers, { id: 8, name: 'Khách hàng khác' }],
    });
    mocks.sites.mockImplementation((id: number) => Promise.resolve(id === 7 ? sites : []));
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    await choose('Khách hàng', '7');
    await choose('Nhà máy', '41');
    fillWeight(0, '12000');
    fireEvent.click(screen.getByRole('button', { name: 'Thêm container' }));
    expect(screen.getAllByRole('combobox', { name: 'Nhà máy' })).toHaveLength(2);
    // K2.16: the switch to "Khách hàng khác" is gated behind the confirm
    // dialog; confirming "Đổi khách hàng" is what applies the clearing.
    await switchCustomerThroughConfirmDialog('8');
    for (const factory of screen.getAllByRole('combobox', { name: 'Nhà máy', hidden: true })) {
      expect(factory).toHaveValue('');
    }
    for (const route of screen.getAllByRole('combobox', { name: 'Tuyến đường', hidden: true })) {
      expect(route).toHaveValue('');
      // SIL-1155 (HOT-01): with no factory the FCL route locks again —
      // it only opens for a chosen factory without its own route.
      expect(route).toBeDisabled();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(
      expect.objectContaining({ containers: [
        expect.objectContaining({ operationalSiteId: null, routeId: null }),
        expect.objectContaining({ operationalSiteId: null, routeId: null }),
      ] }),
      expect.any(String),
    ));
    expect(mocks.saveContainers).not.toHaveBeenCalled();
  });

  it('TC-CUS-FACTORY-SEARCH-07 preserves the factory catalog and selection when the same customer is selected again', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    await choose('Khách hàng', '7');
    await choose('Nhà máy', '41');
    await choose('Khách hàng', '7');

    const factory = screen.getByRole('combobox', { name: /^Nhà máy/ });
    expect(factory).toHaveValue('Nhà máy Long Minh');
    expect(screen.getByRole('combobox', { name: /^Tuyến đường/ })).toBeDisabled();
    // Reopen and select again to prove the catalog still exists, rather
    // than only asserting a stale selected label that survives an empty list.
    await choose('Nhà máy', '41');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(
      expect.objectContaining({ containers: [expect.objectContaining({ operationalSiteId: 41, routeId: 11 })] }),
      expect.any(String),
    ));
    expect(mocks.saveContainers).not.toHaveBeenCalled();
  });

  it('TC-CUS-FACTORY-SEARCH-08 clears the LCL factory-derived route when customer changes', async () => {
    mocks.bootstrap.mockResolvedValue({
      ...bootstrap,
      customers: [...bootstrap.customers, { id: 8, name: 'Khách hàng khác' }],
    });
    mocks.sites.mockImplementation((id: number) => Promise.resolve(id === 7 ? sites : []));
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await choose('Khách hàng', '7');
    await choose('Nhà máy', '41');
    expect(screen.getByRole('combobox', { name: /^Tuyến đường/ })).toHaveValue('Cát Lái — Sóng Thần');
    expect(screen.getByRole('combobox', { name: /^Tuyến đường/ })).toBeDisabled();

    // K2.16: gated switch — confirm "Đổi khách hàng" first, then the LCL
    // factory and its derived route are gone.
    await switchCustomerThroughConfirmDialog('8');
    expect(screen.getByRole('combobox', { name: /^Nhà máy/, hidden: true })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: /^Tuyến đường/, hidden: true })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: /^Tuyến đường/, hidden: true })).not.toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(expect.objectContaining({
      customerId: 8, cargoMode: 'LCL', operationalSiteId: null, routeId: null,
    }), expect.any(String)));
  });

  it.each(['FCL', 'LCL'])('TC-CUS-FACTORY-SEARCH-08 preserves a manually selected %s route when customer changes', async (mode) => {
    mocks.bootstrap.mockResolvedValue({
      ...bootstrap,
      customers: [...bootstrap.customers, { id: 8, name: 'Khách hàng khác' }],
      routes: [...bootstrap.routes, { id: 12, name: 'Cái Mép — Mỹ Phước' }],
    });
    mocks.sites.mockImplementation((id: number) => Promise.resolve(id === 7
      ? [{ ...sites[0], routeId: null }]
      : []));
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    if (mode === 'LCL') fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await choose('Khách hàng', '7');
    await choose('Nhà máy', '41');
    await choose('Tuyến đường', '12');

    // K2.16: gated switch — confirm "Đổi khách hàng"; the manually chosen
    // route is not factory-derived, so it survives the customer switch.
    await switchCustomerThroughConfirmDialog('8');
    expect(screen.getByRole('combobox', { name: /^Nhà máy/, hidden: true })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: /^Tuyến đường/, hidden: true })).toHaveValue('Cái Mép — Mỹ Phước');
    // SIL-1155 (HOT-01): the FCL row re-locks without a factory; the LCL
    // band keeps its own catalog-prerequisite flow (route stays open).
    if (mode === 'FCL') {
      expect(screen.getByRole('combobox', { name: /^Tuyến đường/, hidden: true })).toBeDisabled();
    } else {
      expect(screen.getByRole('combobox', { name: /^Tuyến đường/, hidden: true })).not.toBeDisabled();
    }
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    if (mode === 'LCL') {
      await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(expect.objectContaining({
        customerId: 8, operationalSiteId: null, routeId: 12,
      }), expect.any(String)));
    } else {
      await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(expect.objectContaining({
        containers: [expect.objectContaining({ operationalSiteId: null, routeId: 12 })],
      }), expect.any(String)));
    }
    expect(mocks.saveContainers).not.toHaveBeenCalled();
  });

  it('shows a resting container value as table text and activates its editor from the full cell', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    const input = screen.getByLabelText('Số container') as HTMLInputElement;
    // SIL-508: the SỐ line is a stacked line inside the merged SỐ CONTAINER
    // group cell — its value-first cell is the line element, not a td.
    const cell = input.closest<HTMLElement>('.csc-container-cell');
    expect(cell).not.toBeNull();
    expect(within(cell!).getByText('Nhập số container')).toBeTruthy();

    fireEvent.click(cell!);
    expect(input).toHaveFocus();

    fireEvent.change(input, { target: { value: 'MSCU6639870' } });
    fireEvent.blur(input);
    expect(within(cell!).getByText('MSCU6639870')).toBeTruthy();
  });

  it('restores the value that a container text cell had when Escape cancels editing', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    const input = screen.getByLabelText('Số container') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'MSCU6639870' } });
    fireEvent.blur(input);

    act(() => input.focus());
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'MSCU0000000' } });
    fireEvent.keyDown(input, { key: 'Escape' });

    expect(input.value).toBe('MSCU6639870');
    expect(input).not.toHaveFocus();
  });

  it('commits a container text cell and returns to display mode on Enter', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    const input = screen.getByLabelText('Số container') as HTMLInputElement;
    const cell = input.closest('td');
    act(() => input.focus());
    expect(input).toHaveFocus();
    fireEvent.change(input, { target: { value: 'MSCU6639870' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(input.value).toBe('MSCU6639870');
    expect(input).not.toHaveFocus();
    expect(within(cell!).getByText('MSCU6639870')).toBeTruthy();
  });

  it('renders every populated container field as a compact localized table value', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    await choose('Khách hàng', '7');
    await choose('Loại container', '31');
    await choose('Cảng nâng', '21');
    await choose('Cảng hạ', '22');
    const table = screen.getByRole('table', { name: 'Danh sách container' });
    const row = within(table).getAllByRole('row')[1];
    const factory = within(row).getByRole('combobox', { name: 'Nhà máy' });
    fireEvent.focus(factory);
    fireEvent.keyDown(factory, { key: 'ArrowDown' });
    const factoryOption = await waitFor(() => {
      const match = document.querySelector<HTMLElement>('[role="option"][id$="-option-41"]');
      if (!match) throw new Error('Không tìm thấy nhà máy 41');
      return match;
    });
    fireEvent.click(factoryOption);
    fillWeight(0, '12000.5');
    fireEvent.change(screen.getByLabelText('Giờ — Ngày giờ đóng trả'), { target: { value: '09:30' } });
    fireEvent.change(screen.getByLabelText('Ngày — Ngày giờ đóng trả'), { target: { value: '20/08/2026' } });
    fireEvent.blur(screen.getByLabelText('Ngày — Ngày giờ đóng trả'));

    const displayedValue = (text: string) => within(row).getByText(text, { selector: '.csc-container-cell__display' });
    // SIL-552: LOẠI + TRỌNG LƯỢNG display in the ghost line's value lane.
    const ghostValue = (text: string) => within(row).getByText(text, { selector: '.csc-fline__value' });
    expect(ghostValue('40HC').closest('button')).toHaveAttribute('title', '40HC — Container 40 feet cao');
    expect(displayedValue('Cảng Cát Lái')).toBeTruthy();
    expect(displayedValue('Cảng ICD Sóng Thần')).toBeTruthy();
    expect(displayedValue('Nhà máy Long Minh')).toBeTruthy();
    // SIL-930 (KB §3.7.4 K3.99): the weight ghost line displays tấn via the
    // shared formatWeight — 12000,5 kg → "12,001 tấn" (the 3-fraction-digit
    // cap rounds the sub-kg tail at the 4th tấn digit).
    expect(ghostValue('12,001 tấn')).toBeTruthy();
    expect(screen.getByLabelText('Giờ — Ngày giờ đóng trả')).toHaveValue('09');
    expect(screen.getByLabelText('Phút — Ngày giờ đóng trả')).toHaveValue('30');
    expect(screen.getByLabelText('Ngày — Ngày giờ đóng trả')).toHaveValue('20');
    expect(screen.getByLabelText('Tháng — Ngày giờ đóng trả')).toHaveValue('08');
    expect(screen.getByLabelText('Năm — Ngày giờ đóng trả')).toHaveValue('2026');
    // SIL-597 (ticket 697): the appointment cell is value-first — its resting
    // display lane carries the formatted value like every sibling cell, never
    // the forced input frames (the ex-`alwaysVisible` mode is gone).
    expect(displayedValue('20/08/2026 09:30')).toBeTruthy();
  });

  it('shows each container type code once in the selector', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    // Loại container is a SearchableField (combobox) since 2026-09-06 so the
    // catalog can be extended inline from the create-shipment form.
    const combobox = screen.getByRole('combobox', { name: /Loại container/ });
    fireEvent.focus(combobox);
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    const option = await waitFor(() => {
      const match = document.querySelector<HTMLElement>('[role="option"][id$="-option-31"]');
      if (!match) throw new Error('Không tìm thấy loại container 31');
      return match;
    });

    expect(option).toHaveTextContent('40HC');
    expect(option).not.toHaveTextContent('Container 40 feet cao');
    expect(option.textContent?.match(/40HC/g)).toHaveLength(1);
  });

  it('adds the requested number of container rows with a default of one', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    fillWeight(0, '12000');
    fireEvent.change(screen.getByLabelText('Giờ — Ngày giờ đóng trả'), { target: { value: '09:30' } });
    fireEvent.change(screen.getByLabelText('Ngày — Ngày giờ đóng trả'), { target: { value: '20/08/2026' } });

    const addCount = screen.getByRole('spinbutton', { name: 'Số container cần thêm' });
    expect((addCount as HTMLInputElement).value).toBe('1');
    fireEvent.change(addCount, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm container' }));

    expect(screen.getAllByLabelText('Số container')).toHaveLength(4);
    expect([weightValue(0), weightValue(1), weightValue(2), weightValue(3)]).toEqual(['12000', '12000', '12000', '12000']);
    expect(screen.getAllByLabelText('Giờ — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(Array(4).fill('09'));
    expect(screen.getAllByLabelText('Phút — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(Array(4).fill('30'));
    expect(screen.getAllByLabelText('Ngày — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(Array(4).fill('20'));
    expect(screen.getAllByLabelText('Tháng — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(Array(4).fill('08'));
    expect(screen.getAllByLabelText('Năm — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(Array(4).fill('2026'));

    fireEvent.change(addCount, { target: { value: '0' } });
    expect(screen.getByRole('button', { name: 'Thêm container' })).toBeDisabled();
  });

  // REQ-22 REVERSED (ticket 221026173728, 22/10; SIL-488 — the workspace
  // gap of reversal 093c5334): "Thêm container" inherits the previous row's
  // shared fields — route, factory, ports, weight and the schedule window —
  // but the two per-container identifiers stay empty: Số container and
  // Loại cont ("Chọn loại") for the operator's own pick.
  it('copies the previous row into every added container except Số container and Loại cont', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    // Fill row 1 completely while it is the only row (the choose helper
    // resolves one combobox per label). The customer rides first — the site
    // catalog (Nhà máy 41) loads per customer. SIL-1155: the factory pick
    // comes first and its configured route (11) auto-fills the locked cell —
    // the inherited value every added row must mirror.
    await choose('Khách hàng', '7');
    await choose('Loại container', '31');
    const table = screen.getByRole('table', { name: 'Danh sách container' });
    const firstRow = within(table).getAllByRole('row')[1];
    const factory = within(firstRow).getByRole('combobox', { name: 'Nhà máy' });
    fireEvent.focus(factory);
    fireEvent.keyDown(factory, { key: 'ArrowDown' });
    const factoryOption = await waitFor(() => {
      const match = document.querySelector<HTMLElement>('[role="option"][id$="-option-41"]');
      if (!match) throw new Error('Không tìm thấy nhà máy 41');
      return match;
    });
    fireEvent.click(factoryOption);
    await choose('Cảng nâng', '21');
    await choose('Cảng hạ', '22');
    fillWeight(0, '12000.5');
    fireEvent.change(screen.getByLabelText('Giờ — Ngày giờ đóng trả'), { target: { value: '09:30' } });
    fireEvent.change(screen.getByLabelText('Ngày — Ngày giờ đóng trả'), { target: { value: '20/08/2026' } });
    fireEvent.blur(screen.getByLabelText('Ngày — Ngày giờ đóng trả'));

    const addCount = screen.getByRole('spinbutton', { name: 'Số container cần thêm' });
    fireEvent.change(addCount, { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm container' }));

    expect(screen.getAllByLabelText('Số container')).toHaveLength(4);
    // The blank inherited fields: every Số container, row 1 included…
    expect(screen.getAllByLabelText('Số container').map((field) => (field as HTMLInputElement).value)).toEqual(['', '', '', '']);
    // Rows 2/3/4 mirror row 1 on the shared columns: route, factory, ports,
    // weight…
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(4);
    const displayValue = (row: HTMLElement, text: string) => within(row).getByText(text, { selector: '.csc-container-cell__display' });
    // SIL-552: LOẠI + TRỌNG LƯỢNG display in the ghost line's value lane.
    const ghostValue = (row: HTMLElement, text: string) => within(row).getByText(text, { selector: '.csc-fline__value' });
    for (const row of rows) {
      expect(displayValue(row, 'Cát Lái — Sóng Thần')).toBeTruthy();
      expect(displayValue(row, 'Nhà máy Long Minh')).toBeTruthy();
      expect(displayValue(row, 'Cảng Cát Lái')).toBeTruthy();
      expect(displayValue(row, 'Cảng ICD Sóng Thần')).toBeTruthy();
      // SIL-930 (KB §3.7.4 K3.99): the weight ghost line displays tấn —
      // 12000,5 kg → "12,001 tấn".
      expect(ghostValue(row, '12,001 tấn')).toBeTruthy();
    }
    // …and Loại cont stays blank on the ADDED rows (placeholder "Chọn loại")
    // while row 1 keeps its own pick.
    expect(ghostValue(rows[0]!, '40HC')).toBeTruthy();
    for (const row of rows.slice(1)) {
      expect(ghostValue(row, 'Chọn loại')).toBeTruthy();
      expect(within(row).queryByText('40HC', { selector: '.csc-fline__value' })).toBeNull();
    }
    // …and the schedule window rides too.
    expect(screen.getAllByLabelText('Giờ — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(Array(4).fill('09'));
    expect(screen.getAllByLabelText('Ngày — Ngày giờ đóng trả').map((field) => (field as HTMLInputElement).value)).toEqual(Array(4).fill('20'));
  });

  // Card D.4 (18/10) completed by 181026200700: the "Lịch & ghi chú" section
  // is REMOVED as a whole from the hàng lẻ form and the leftover
  // "Thêm ngày giao" button is retired — the block is exactly ONE
  // always-visible "Ngày giao hàng" field. The customs cutoff joins the
  // FCL-vessel fields (hạn hạ container / trả container) in never rendering
  // for hàng lẻ, and both note fields render for FCL only — their state
  // survives mode switches (pinned in the workspace toggle suite).
  it('replaces the LCL Lịch & ghi chú section with one always-visible Ngày giờ đóng trả field (SIL-587)', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    await choose('Hình thức xuất nhập khẩu', 'IMPORT');
    fireEvent.change(screen.getByLabelText(/^Số Bill\/Booking/), { target: { value: 'BL-LCL-SCHED' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await screen.findByRole('heading', { name: 'Điểm vận hành & tuyến' });

    // The section chrome AND the add button are gone for hàng lẻ — one
    // datetime field (SIL-587: "Ngày giờ đóng trả", ngày + giờ).
    expect(screen.queryByRole('heading', { name: 'Lịch & ghi chú' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Thêm ngày giao hàng' })).toBeNull();
    const lclSchedule = document.querySelector('[data-field-id="shipment-lcl-closing-at"]');
    expect(lclSchedule).toBeTruthy();
    // SIL-637 retired the visible label; SIL-639 restores it INLINE (label
    // trái, control phải — same row as "Loại hàng *"). The [data-split-
    // datetime] group's aria-label keeps the plain name for screen readers.
    expect(lclSchedule!.querySelector('[data-split-datetime]')?.getAttribute('aria-label')).toBe('Ngày giờ đóng trả');
    const inlineLabel = lclSchedule!.querySelector('.split-datetime__label');
    expect(inlineLabel, 'SIL-639 restores the visible inline label').toBeTruthy();
    expect(inlineLabel!.textContent).toContain('Ngày giờ đóng trả');
    expect(inlineLabel!.textContent).toContain('*');
    expect(lclSchedule!.textContent).not.toContain('Ngày giao hàng');
    expect(lclSchedule!.querySelectorAll('input[data-seg="hh"], input[data-seg="dd"]').length).toBe(2);
    expect(document.getElementById('shipment-expected-delivery')).toBeNull();
    // No extra-delivery repeater: exactly one field, no "Ngày giao bổ sung".
    expect(screen.queryByLabelText('Ngày giao bổ sung')).toBeNull();
    expect(screen.queryByLabelText(/Hạn hoàn tất hải quan/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Hạn hạ container tại cảng/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/Thời điểm trả container/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Ghi chú cho khách hàng')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Ghi chú cho lái xe')).not.toBeInTheDocument();
  });

  it('suggests common packaging formats while keeping Quy cách đóng gói free-text on the LCL form', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    await choose('Hình thức xuất nhập khẩu', 'IMPORT');
    fireEvent.change(screen.getByLabelText(/^Số Bill\/Booking/), { target: { value: 'BL-LCL-FREE' } });

    // Switch to LCL so the Quy cách field appears (it lives in the LCL form).
    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await screen.findByRole('heading', { name: 'Điểm vận hành & tuyến' });

    const packageType = screen.getByRole('combobox', { name: 'Quy cách đóng gói' });
    // Focus opens the suggestion menu (searchable variant, card 211026130415)
    // and typing filters the common formats; a quick pick commits the option.
    // The explicit ArrowDown mirrors the house combobox test contract (see the
    // Loại container test below) so the collection materializes
    // deterministically under jsdom timing.
    fireEvent.focus(packageType);
    fireEvent.change(packageType, { target: { value: 'Pal' } });
    fireEvent.keyDown(packageType, { key: 'ArrowDown' });
    const option = await screen.findByRole('option', { name: 'Pallet' }, { timeout: 3000 });
    fireEvent.click(option);
    expect((packageType as HTMLInputElement).value).toBe('Pallet');

    // Any custom value the customer uses still types through — the 2026-09-06
    // free-text guarantee carried into the combobox.
    fireEvent.change(packageType, { target: { value: 'Thùng carton 5 lớp' } });
    expect((packageType as HTMLInputElement).value).toBe('Thùng carton 5 lớp');
  });

  // Round 19 ("để trưởng gọi ý giống nhà máy - sau thêm trường cố định"):
  // the suggestion list is the shared curated vocabulary — every
  // manufacturer-style format the customer enumerated must be offered.
  it('offers the full factory-style packaging vocabulary from the shared constant', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    await choose('Hình thức xuất nhập khẩu', 'IMPORT');
    fireEvent.change(screen.getByLabelText(/^Số Bill\/Booking/), { target: { value: 'BL-LCL-PKG' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await screen.findByRole('heading', { name: 'Điểm vận hành & tuyến' });

    const packageType = screen.getByRole('combobox', { name: 'Quy cách đóng gói' });
    // Opening the menu without typing lists every curated option (the FB-079
    // contract: click/arrow still opens the full list).
    fireEvent.focus(packageType);
    fireEvent.keyDown(packageType, { key: 'ArrowDown' });
    for (const suggestion of ['Thùng gỗ', 'Pallet', 'Roll', 'Carton', 'Box', 'Crate', 'Khung', 'Bao', 'Can']) {
      // Sequential awaits: jsdom combobox timing needs each option to settle.
      const option = await screen.findByRole('option', { name: suggestion }, { timeout: 3000 });
      expect(option).toBeTruthy();
    }
  });

  // Helpdesk 2026-10-13 (ops Tiếp Vu): "PHẦN HÀNG LẺ: CHỖ NGÀY GIAO DỰ KIẾN
  // THAY LUÔN LÀ NGÀY GIAO HÀNG". The shipment-level delivery date only
  // renders on the LCL path, so the rename is unconditional — the field id
  // and the lclClosingAt wire name stay put. OpsOrdersPage's own
  // day-plan filter keeps its separate "Ngày giao dự kiến" label.
  it('labels the LCL-only schedule field "Ngày giờ đóng trả" (SIL-587)', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    // FCL never shows the shipment-level schedule field (its table header
    // "Ngày giờ đóng trả" is the per-container column, a different surface —
    // assert by the LCL field wrapper, not by generic text).
    expect(document.querySelector('[data-field-id="shipment-lcl-closing-at"]')).toBeNull();

    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    // Card D.4 + 181026200700 + SIL-587: no "Lịch & ghi chú" heading on the
    // hàng lẻ form — the datetime is ONE always-visible field, no add
    // control.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Thêm ngày giao hàng' })).toBeNull());
    const field = await waitFor(() => {
      const node = document.querySelector('[data-field-id="shipment-lcl-closing-at"]');
      expect(node).toBeTruthy();
      return node!;
    });

    // QA1-007: the label carries the visual required mark; the datetime host
    // renders the giờ segment under the same group label. (The FCL container
    // table's own "Ngày giờ đóng trả" column is unrelated vocabulary — the
    // LCL field is identified by its wrapper id.)
    // SIL-637 retired the visible label; SIL-639 restores it INLINE (label
    // trái, control phải — same row as "Loại hàng *"), mark included. The
    // group's aria-label and the two segment inputs stay.
    expect(field.querySelector('[data-split-datetime]')?.getAttribute('aria-label')).toBe('Ngày giờ đóng trả');
    const inlineLabel = field.querySelector('.split-datetime__label');
    expect(inlineLabel, 'SIL-639 restores the visible inline label').toBeTruthy();
    expect(inlineLabel!.textContent).toContain('Ngày giờ đóng trả');
    expect(inlineLabel!.textContent).toContain('*');
    expect(field.querySelectorAll('input[data-seg="hh"]').length).toBe(1);
    expect(screen.queryByText('Ngày giao dự kiến')).toBeNull();
    expect(screen.queryByText('Ngày giao hàng')).toBeNull();
  });

  // Helpdesk 2026-10-13 (ops Tiếp Vu): "hàng lẻ: phần thể tích (cbm) k bắt
  // buộc cần nhập" — leaving Thể tích (CBM) blank must still create the LCL
  // lot, and the wire payload carries cargoVolumeCbm: null (never 0).
  it('creates an LCL lot with CBM left blank, sending cargoVolumeCbm: null', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    await choose('Hình thức xuất nhập khẩu', 'IMPORT');
    fireEvent.change(screen.getByLabelText(/^Số Bill\/Booking/), { target: { value: 'BL-LCL-NO-CBM' } });

    fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await screen.findByRole('heading', { name: 'Điểm vận hành & tuyến' });
    await choose('Tuyến đường', '11');
    // FB-105: a hàng lẻ lot of a catalog customer now requires BOTH operating
    // points — the Nhà máy and the Kho (CFS/Cảng).
    await choose('Nhà máy', '41');
    await choose('Kho lấy hàng', '42');
    // FB-079: Quy cách is a suggestion combobox that still takes free text —
    // a direct change commits the value without opening the menu.
    fireEvent.change(screen.getByRole('combobox', { name: 'Quy cách đóng gói' }), { target: { value: 'Pallet' } });
    // QA1-007: the two required LCL cargo labels carry the visual mark now —
    // prefix regex keeps the match on the label text proper.
    fireEvent.change(screen.getByLabelText(/Số lượng/), { target: { value: '8' } });
    // CTO 02/12 (SIL-1523): the LCL intake takes weight in KG uniformly —
    // the label names the input unit and the model stores the value as entered.
    fireEvent.change(screen.getByLabelText(/Trọng lượng \(kg\)/), { target: { value: '1200' } });
    // Thể tích (CBM) stays blank on purpose. "Tạo lô hàng" runs the full
    // CREATE intake validation (prod round-16), so the schedule datetime must
    // be set — SIL-587: the field is always visible and segmented; a complete
    // giờ + ngày commit fills the wire value in one pass.
    const lclSchedule = document.querySelector('[data-field-id="shipment-lcl-closing-at"]')!;
    const seg = (key: string) => lclSchedule.querySelector<HTMLInputElement>(`input[data-seg="${key}"]`)!;
    fireEvent.change(seg('hh'), { target: { value: '14' } });
    fireEvent.change(seg('mm'), { target: { value: '30' } });
    fireEvent.change(seg('dd'), { target: { value: '20' } });
    fireEvent.change(seg('mm2'), { target: { value: '09' } });
    fireEvent.change(seg('yyyy'), { target: { value: '2026' } });

    fireEvent.click(screen.getByRole('button', { name: 'Tạo lô hàng' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(
      expect.objectContaining({ cargoMode: 'LCL', cargoVolumeCbm: null }),
      expect.any(String),
    ));
  });

  // TC-CUS-CREATE-020: Loại container gets a "+ Thêm" sibling so CUS can
  // extend the container-type catalog inline from the create-shipment form
  // without bouncing out to /config/container-types.
  it('creates a new container type from the FCL cell dropdown create option and selects it into the row', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    // Type into the Loại container combobox: the create option lives at the
    // end of the listbox (2026-09-20 card 20260920_26 — no row "+ Thêm").
    const typeCell = screen.getByRole('combobox', { name: /Loại container/ }).closest('td')!;
    const combobox = within(typeCell as HTMLElement).getByRole('combobox', { name: /Loại container/ });
    fireEvent.focus(combobox);
    fireEvent.keyDown(combobox, { key: 'ArrowDown' });
    fireEvent.change(combobox, { target: { value: '45HC' } });

    const createOption = await screen.findByRole('option', { name: '+ Thêm' }, { timeout: 3000 });
    fireEvent.click(createOption);

    const dialog = await screen.findByRole('dialog', { name: 'Thêm loại container' });

    // react-aria in jsdom can produce label/input id mismatches that defeat
    // getByLabelText inside a custom Modal mock. Target the input by walking
    // the label's `for` attribute, but fall back to containment inside the
    // CURRENT dialog node — the create-option flow re-mounts the dialog
    // (initialCode effect) and react-aria rotates the generated ids, so a
    // document-wide getElementById can land on an unrelated field.
    function setFieldByLabel(container: HTMLElement, labelText: string, value: string) {
      const label = Array.from(container.querySelectorAll('label')).find((el) => el.textContent?.trim().startsWith(labelText));
      if (!label) throw new Error(`Không tìm thấy label "${labelText}"`);
      const scoped = label.closest('div')?.querySelector('input');
      const input = scoped ?? document.getElementById(label.getAttribute('for') ?? '');
      if (!input) throw new Error(`Không tìm thấy input cho label "${labelText}"`);
      fireEvent.change(input, { target: { value } });
    }
    setFieldByLabel(dialog, 'Mã loại container', '45HC');
    setFieldByLabel(dialog, 'Tên loại container', "Container 45' High Cube");

    mocks.createContainerType.mockResolvedValueOnce({
      id: 99,
      code: '45HC',
      name: "Container 45' High Cube",
    });

    // Re-mount-safe submit: the initialCode effect re-renders the dialog, so
    // find the submit button through a fresh query at click time. Query the
    // button directly — with the row "+ Thêm" removed, the dialog's submit is
    // the only element carrying this accessible name (the Modal mock can
    // leave the dialog itself aria-hidden in jsdom).
    fireEvent.click(screen.getByRole('button', { name: 'Thêm loại container', hidden: true }));

    await waitFor(() => expect(mocks.createContainerType).toHaveBeenCalledWith({
      code: '45HC',
      name: "Container 45' High Cube",
      notes: undefined,
    }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Thêm loại container' })).toBeNull());

    // The new row is auto-selected into the cell that asked for it.
    const typeCombobox = screen.getByRole('combobox', { name: /Loại container/ }) as HTMLInputElement;
    expect(typeCombobox.value).toBe('45HC');
  });

  it('uses the container records as the only FCL quantity control', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    expect(screen.queryByLabelText('Số lượng cont')).toBeNull();
    const table = screen.getByRole('table', { name: 'Danh sách container' });
    // SIL-701 (owner ruling 30/10): SỐ TỜ KHAI is a per-cont column right
    // after the SỐ CONTAINER group (drawer parity, SIL-508/552 family);
    // SIL-643 (id 748, owner 01/11) REMOVED the TC5 Phân loại column — the
    // sheet goes straight from identity to the route columns.
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'STT',
      'Số container',
      'Số tờ khai',
      'Nhà máy *',
      'Tuyến đường *',
      'Cảng nâng *',
      'Cảng hạ *',
      'Ngày giờ đóng trả *',
      // P2-19 (audit 27/11, commit 7a2e50e3): a single container row mounts
      // no actions cell, so no Thao tác header yet — the column appears with
      // the second row (asserted below).
    ]);
    expect(screen.getAllByLabelText('Số container')).toHaveLength(1);
    // One always-on per-cont declaration input per row — entered at create
    // time (the reversal of the SIL-521/530 "no tờ khai on the create form"
    // pin for the per-cont half; the lot-level half stays retired).
    expect(screen.getAllByLabelText('Số tờ khai')).toHaveLength(1);
    // SIL-643: no Phân loại radio group anywhere on the create form — the
    // classification edit surface is the dispatcher's "Chỉnh sửa điều phối".
    expect(within(table).queryByRole('radiogroup', { name: /Phân loại vận chuyển/ })).toBeNull();
    expect(within(table).queryAllByRole('radio')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Thêm container' }));
    expect(screen.getAllByLabelText('Số container')).toHaveLength(2);
    expect(screen.getAllByLabelText('Số tờ khai')).toHaveLength(2);
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    // P2-19 (audit 27/11, commit 7a2e50e3): with >1 container the delete
    // column mounts — its trailing header appears with it (SIL-1304: the
    // header is the VISIBLE word 'Xóa', no sr-only placeholder).
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toContain('Xóa');
  });

  it('confirms before deleting a populated container record', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });

    fillWeight(0, '12000');
    fireEvent.click(screen.getByRole('button', { name: 'Thêm container' }));

    fireEvent.click(screen.getByRole('button', { name: 'Xóa container 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Xóa container?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Hủy' }));
    expect(screen.getAllByLabelText('Số container')).toHaveLength(2);

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Xóa container?' })).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Xóa container 2' }));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Xóa container?' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Xóa container' }));
    expect(screen.getAllByLabelText('Số container')).toHaveLength(1);
  });

  it('refuses a partially typed appointment instead of submitting an undated or old value', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    fireEvent.change(screen.getByLabelText('Giờ — Ngày giờ đóng trả'), { target: { value: '13:3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo lô hàng' }));
    expect(mocks.quickCreate).not.toHaveBeenCalled();
    // The partial draft stays visible across the hour/minute segments.
    expect(screen.getByLabelText('Giờ — Ngày giờ đóng trả')).toHaveValue('13');
    expect(screen.getByLabelText('Phút — Ngày giờ đóng trả')).toHaveValue('3');
    expect(screen.getByLabelText('Giờ — Ngày giờ đóng trả')).toBeInvalid();
  });

  // Card 20260930_237: the FCL appointment persistence chain measured
  // 15.8s in a full run; explicit 60s contract per the file's heavy
  // interaction family (solo peak in that family: 25.0s).
  it('persists an FCL appointment as the shipment dispatch-date authority', { timeout: 60000 }, async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    await choose('Hình thức xuất nhập khẩu', 'IMPORT');
    await choose('Nhà máy', '41');
    fireEvent.change(screen.getByLabelText(/^Số Bill\/Booking/), { target: { value: 'BL-FCL' } });
    await choose('Loại container', '31');
    await choose('Cảng nâng', '21');
    await choose('Cảng hạ', '22');
    fireEvent.change(screen.getByLabelText('Giờ — Ngày giờ đóng trả'), { target: { value: '09:30' } });
    fireEvent.change(screen.getByLabelText('Ngày — Ngày giờ đóng trả'), { target: { value: '15/08/2026' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo lô hàng' }));
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(
      expect.objectContaining({ containers: [expect.objectContaining({
        containerNumber: null,
        customerAppointmentAt: '2026-08-15T09:30:00+07:00',
      })] }),
      expect.any(String),
    ));
    expect(mocks.quickCreate.mock.calls[0][0]).toMatchObject({ tradeDirection: 'IMPORT' });
    expect(mocks.quickCreate.mock.calls[0][0].expectedDeliveryDate).toBeUndefined();
    // Card 20260930_237: the post-create shipment-list render rides the 1s
    // default findBy budget and lost that race under parallel load; explicit
    // 15s polling budget, same element contract.
    expect(await screen.findByTestId('shipment-detail', {}, { timeout: 15000 })).toBeTruthy();
  });

  // Card 20260930_237: replace=true measures 21.0-25.0s SOLO and both
  // cases hit 15.4-18.2s in full runs — a 30s contract already missed once
  // under ambient box load. Explicit 60s contract (~2.4x the solo peak).
  it.each([false, true])('VID-CUS-SELECT-02 saves cleared or replacement IDs without stale selections (replace=%s)', { timeout: 60000 }, async (replace) => {
    mocks.bootstrap.mockResolvedValue({ ...bootstrap, routes: [...bootstrap.routes, { id: 12, name: 'Tuyến thay thế' }], ports: [...bootstrap.ports, { id: 23, name: 'Cảng nâng thay thế' }, { id: 24, name: 'Cảng hạ thay thế' }] });
    mocks.sites.mockResolvedValue([...sites, { ...sites[0], id: 43, name: 'Nhà máy thay thế', routeId: null }]);
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Khách hàng', '7');
    await choose('Hình thức xuất nhập khẩu', 'IMPORT');
    fireEvent.change(screen.getByLabelText(/^Số Bill\/Booking/), { target: { value: 'BL-REPLACE-CATALOG' } });
    await choose('Loại container', '31');
    await choose('Nhà máy', '41');
    expect(screen.getByRole('combobox', { name: 'Tuyến đường' })).toBeDisabled();
    await choose('Cảng nâng', '21');
    await choose('Cảng hạ', '22');
    for (const label of ['Nhà máy', 'Tuyến đường', 'Cảng nâng', 'Cảng hạ']) {
      const field = screen.getByRole('combobox', { name: label });
      fireEvent.change(field, { target: { value: '' } });
      fireEvent.blur(field);
      expect(field).toHaveValue('');
    }
    // SIL-1155 (HOT-01): with the factory cleared the route locks again —
    // the field only opens for a chosen factory without its own route.
    expect(screen.getByRole('combobox', { name: 'Tuyến đường' })).toBeDisabled();
    if (replace) {
      for (const [label, id] of [['Nhà máy', '43'], ['Tuyến đường', '12'], ['Cảng nâng', '23'], ['Cảng hạ', '24']]) {
        fireEvent.change(screen.getByRole('combobox', { name: label }), { target: { value: 'thay thế' } });
        await choose(label, id);
      }
    }
    fireEvent.click(screen.getByRole('button', { name: 'Lưu nháp' }));
    const expected = replace
      ? { operationalSiteId: 43, routeId: 12, pickupPortId: 23, dropoffPortId: 24 }
      : { operationalSiteId: null, routeId: null, pickupPortId: null, dropoffPortId: null };
    await waitFor(() => expect(mocks.quickCreate).toHaveBeenCalledWith(expect.objectContaining({ containers: [expect.objectContaining(expected)] }), expect.any(String)));
    expect(mocks.saveContainers).not.toHaveBeenCalled();
    // Card 20260930_237: the post-create shipment-list render rides the 1s
    // default findBy budget and lost that race under parallel load; explicit
    // 15s polling budget, same element contract.
    expect(await screen.findByTestId('shipment-detail', {}, { timeout: 15000 })).toBeTruthy();
  });

  it('opens a confirmation before discarding entered data and creates nothing', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Nhận diện lô' });
    await choose('Hình thức xuất nhập khẩu', 'IMPORT');
    fireEvent.change(screen.getByLabelText(/^Số Bill\/Booking/), { target: { value: 'BL-DIRTY' } });
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(await screen.findByRole('dialog', { name: 'Bỏ tạo lô hàng?' })).toBeTruthy();
    expect(mocks.quickCreate).not.toHaveBeenCalled();
  });

  it('SIL-626: no standalone factory add affordance before a customer is selected', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    // The header button is retired (SIL-626). The FCL factory picker needs a
    // customer's site catalog, so the combobox is disabled until one is
    // chosen — the "chọn khách hàng trước" gate stays as defense (the LCL
    // utility button still routes through it).
    expect(screen.queryByRole('button', { name: 'Thêm nhà máy' })).toBeNull();
    expect(screen.getByRole('combobox', { name: /^Nhà máy/ })).toBeDisabled();
  });

  it('SIL-626: opens the factory dialog from the "+ Thêm nhà máy..." dropdown item after a customer is selected', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    await choose('Khách hàng', '7');
    await waitFor(() => expect(mocks.sites).toHaveBeenCalledWith(7));
    // The quick-add entry lives INSIDE the factory picker now: open the
    // combobox and pick the footer option (the house createOption pattern).
    const input = screen.getByRole('combobox', { name: /^Nhà máy/ });
    input.focus();
    fireEvent.click(input);
    fireEvent.click(await screen.findByRole('option', { name: '+ Thêm nhà máy...' }));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm nhà máy' });
    // Card 20261009_10: the intake entry opens the ruled SIX-field quick-add
    // (code derived from the name) — 'Mã điểm vận hành' lives only on the
    // master-data ĐVVH form.
    expect(within(dialog).getByLabelText('Tên đầy đủ')).toBeTruthy();
    expect(within(dialog).queryByLabelText('Mã điểm vận hành')).toBeNull();
  });

  it.each([
    { mode: 'FCL', siteType: 'FACTORY', label: 'Nhà máy', action: 'Thêm nhà máy', entry: 'dropdown' as const },
    { mode: 'LCL', siteType: 'FACTORY', label: 'Nhà máy', action: 'Thêm nhà máy', entry: 'button' as const },
    { mode: 'LCL', siteType: 'WAREHOUSE', label: 'Kho lấy hàng', action: 'Thêm kho', entry: 'button' as const },
  ])('TC-CUS-FACTORY-SEARCH-09 immediately selects a created $mode $siteType before catalog reload', async ({ mode, siteType, label, action, entry }) => {
    const created = { ...sites[0], id: 43, code: 'NEW43', name: 'Điểm vận hành mới', shortName: 'Điểm mới', siteType, routeId: siteType === 'FACTORY' ? 11 : null };
    mocks.createSite.mockResolvedValue(created);
    mocks.sites.mockResolvedValueOnce(sites).mockImplementation(() => new Promise(() => {}));
    // Card 261022093245: the kho picker reads the SHARED catalog — its
    // post-create refetch must hang the same way so the assertion exercises
    // the optimistic merge (immediate selection BEFORE any reload lands).
    mocks.sharedWarehouseSites.mockResolvedValueOnce(sites.filter((site) => site.siteType === 'WAREHOUSE'))
      .mockImplementation(() => new Promise(() => {}));
    renderPage();
    await screen.findByRole('heading', { name: 'Thông tin hàng' });
    if (mode === 'LCL') fireEvent.click(screen.getByRole('radio', { name: 'Hàng lẻ' }));
    await choose('Khách hàng', '7');
    // SIL-626: the FCL factory entry rides the picker's dropdown footer
    // option; the LCL site pickers keep their utility buttons.
    if (entry === 'dropdown') {
      const input = screen.getByRole('combobox', { name: /^Nhà máy/ });
      input.focus();
      fireEvent.click(input);
      fireEvent.click(await screen.findByRole('option', { name: '+ Thêm nhà máy...' }));
    } else {
      // SIL-765: '+ Thêm kho lấy hàng' (the lot's own repeater button) exists
      // beside the catalog '+ Thêm kho' — exact name, never a prefix match.
      fireEvent.click(screen.getByRole('button', { name: action }));
    }
    const dialog = await screen.findByRole('dialog', { name: new RegExp(`^${action}`) });
    if (siteType === 'WAREHOUSE' || siteType === 'FACTORY') {
      // FB-077 quick-add contract (card 091026180600 round 1): the warehouse
      // intake quick-add derives its code from the name — no 'Mã điểm vận hành'
      // input exists here (it lives on the master-data ĐVVH form). Fix-forward
      // for a test break carried since round 1's dialog slimming.
      // Card 20261009_10 extends the SAME six-field contract to the intake
      // 'Thêm nhà máy' entry (owner-ruled: no mã / loại điểm in quick mode).
    } else {
      fireEvent.change(within(dialog).getByLabelText('Mã điểm vận hành'), { target: { value: created.code } });
    }
    fireEvent.change(within(dialog).getByLabelText('Tên đầy đủ'), { target: { value: created.name } });
    fireEvent.change(within(dialog).getByLabelText('Tên ngắn'), { target: { value: created.shortName } });
    fireEvent.change(within(dialog).getByLabelText('Địa chỉ'), { target: { value: created.address } });
    if (siteType === 'FACTORY') {
      fireEvent.click(within(dialog).getByRole('button', { name: /Tuyến đường/ }));
      fireEvent.click(await screen.findByRole('option', { name: 'Cát Lái — Sóng Thần' }));
    }
    fireEvent.click(within(dialog).getByRole('button', { name: action }));
    await waitFor(() => expect(mocks.createSite).toHaveBeenCalledWith(expect.objectContaining({ customerId: 7, siteType })));
    // SIL-552: the ghost lines keep two always-mounted editor cards
    // (role=dialog) — scope the wait to the quick-add dialog itself.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: new RegExp(`^${action}`) })).toBeNull());
    expect(screen.getByRole('combobox', { name: new RegExp(`^${label}`) })).toHaveValue(created.shortName);
    if (siteType === 'FACTORY') {
      expect(screen.getByRole('combobox', { name: /^Tuyến đường/ })).toHaveValue('Cát Lái — Sóng Thần');
    }
  });
});

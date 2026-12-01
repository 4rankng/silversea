import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { TripStatus } from '@tingting/shared';
import { DriverTaskInfoSections, DriverTripRouteSection } from './DriverTaskInfoSections';
import type { DriverTaskDetail } from '../../api/driverClient';

/** SIL-766: DriverInvoiceSection renders INSIDE DriverTaskInfoSections (right
 *  below the Gọi kho bar) — one render call now mounts both grids.
 *
 *  K10.19 (SIL-946, KB §10.4.2): Cảng nâng/hạ + the legs are the LỘ TRÌNH
 *  group, rendered by DriverTripRouteSection right after the Số cont & seal
 *  card. The page mounts both, so the test mounts both: the port facts stay
 *  assertable by label, and the label-order assertions now pin the KB group
 *  order (lịch & địa điểm → xuất hóa đơn → lộ trình). */
function DriverDetailSections({ trip }: { trip: DriverTaskDetail }) {
  return (
    <>
      <DriverTaskInfoSections trip={trip} />
      <DriverTripRouteSection trip={trip} />
    </>
  );
}

function renderSections(trip: DriverTaskDetail) {
  return render(<DriverDetailSections trip={trip} />);
}

/**
 * Component-level coverage for the THÔNG TIN LỆNH fact grid and the
 * THÔNG TIN XUẤT HÓA ĐƠN block: field order, factory block (abbrev with
 * fallback, canonical full name, site address), no duplicate route,
 * always-visible warehouse phone, and per-segment fee-invoice rows.
 * The page suite (DriverTripDetailPage.test.tsx) locks the same behavior
 * through the full page render — both must move in lockstep.
 */

function makeTrip(overrides: {
  fulfillment?: Partial<NonNullable<DriverTaskDetail['fulfillment']>>;
  invoiceMaster?: DriverTaskDetail['invoiceMaster'];
  invoiceFactory?: DriverTaskDetail['invoiceFactory'];
  routeName?: string | null;
  tradeDirection?: string | null;
  tripCode?: string | null;
} = {}): DriverTaskDetail {
  return {
    id: 55,
    version: 3,
    tripCode: overrides.tripCode !== undefined ? overrides.tripCode : 'TRIP-55',
    status: TripStatus.IN_TRANSIT,
    departureDate: '2026-08-01',
    tradeDirection: overrides.tradeDirection ?? null,
    routeName: overrides.routeName !== undefined ? overrides.routeName : 'Cảng Cát Lái → Nhà máy Bình Dương',
    truckPlate: '51C-12345',
    trailerPlate: '51R-55555',
    trailerType: '40FT',
    customerName: 'SilverSea',
    cargoTypeName: 'Hàng xuất',
    fuelLiters: null,
    fuelMode: null,
    fuelSupplierName: null,
    totalRoadAllowance: '450000',
    driverSalary: '1500000',
    hasReturnCargo: false,
    notes: null,
    costSubmissionNote: null,
    customerReference: 'CUS-REF',
    accountingLock: null,
    // SIL-636 — pair-tag wire fields; null by default (unpaired trip).
    pairKind: null,
    partnerTripId: null,
    containers: [{ id: 1, containerNumber: 'MSCU1234561', sealNumber: 'SEAL-9', containerTypeId: 1, containerTypeName: '40FT', containerTypeCode: '40G1', cargoWeightKg: null, updatedAt: '2026-08-01T01:00:00.000Z' }],
    legs: [],
    fulfillment: {
      id: 88,
      code: 'FUL-88',
      taskCode: 'FUL-88',
      documentNumber: overrides.fulfillment?.documentNumber ?? null,
      type: 'FCL_CONTAINER',
      modeLabel: 'FCL',
      factoryName: 'Nhà máy Askey Việt Nam',
      factoryShortName: 'ASKEY',
      factoryFullName: 'Công ty TNHH Askey Việt Nam',
      factoryAddress: 'KCN Việt Nam – Singapore, Thuận An, Bình Dương',
      khoPhone: '0901234567',
      pickupPortName: 'Cát Lái',
      dropPortName: 'Sóng Thần',
      pickupWarehouseName: null,
      dropWarehouseName: null,
      lclWarehouseName: null,
      plannedAt: '2026-08-01T09:00:00.000Z',
      contactName: 'Anh Minh',
      contactPhone: '0909000001',
      driverNotes: null,
      routeSummary: 'Cát Lái → Thuận An',
      siteRules: [],
      invoiceInfo: null,
      containerSealPhotos: [],
      ...overrides.fulfillment,
    },
    invoiceMaster: overrides.invoiceMaster,
    invoiceFactory: overrides.invoiceFactory ?? null,
  };
}

const labels = () => Array.from(document.querySelectorAll('.driver-task-fact__label')).map((el) => el.textContent);

const valueOf = (label: string) => Array.from(document.querySelectorAll('.driver-task-fact'))
  .find((el) => el.querySelector('.driver-task-fact__label')?.textContent === label)
  ?.querySelector('.driver-task-fact__value')?.textContent;

describe('DriverTaskInfoSections', () => {
  it('VID-DRV-05 does not invent an appointment time from a date-only departure day', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { plannedAt: null } })} />);
    expect(valueOf('Ngày giờ kế hoạch')).toBe('Chưa chốt lịch');
    expect(screen.queryByText(/07:00/)).toBeNull();
  });

  it('VID-DRV-01 renders schedule, factory names, phones, and ports without duplicate rows', () => {
    render(<DriverDetailSections trip={makeTrip()} />);

    expect(labels()).toEqual([
      'Ngày giờ kế hoạch',
      'Tên nhà máy',
      'Địa chỉ nhà máy',
      // DRI-04 (card 211026130843): the delivery row keeps its slot in every
      // direction — a null-direction trip still names the factory destination.
      'Địa chỉ giao hàng',
      'SĐT kho',
      // K10.19 (SIL-946, KB §10.4.2): the contact NAME owns its own row.
      'Người liên hệ',
      'Container / lô hàng',
      // K10.19: cảng nâng/hạ are the LỘ TRÌNH group — their own section,
      // after hàng hóa (KB §10.4.2), not nested in the lịch & địa điểm grid.
      'Cảng nâng',
      'Cảng hạ',
    ]);
  });

  it('never renders the trip code fact — raw or formatted (card 261022201006c)', () => {
    render(<DriverDetailSections trip={makeTrip({ tripCode: 'TRP-202610-0007' })} />);

    expect(labels()).not.toContain('Mã chuyến');
    expect(screen.queryByText(/TRP 2026-10/)).toBeNull();
    expect(screen.queryByText('TRP-202610-0007')).toBeNull();

    render(<DriverDetailSections trip={makeTrip({ tripCode: 'TRP-C12-53-1791212851260-gvr4vb' })} />);
    expect(screen.queryByText('Mã chuyến')).toBeNull();
    expect(screen.queryByText(/TRP-C12-53/)).toBeNull();
  });

  it('FB-082: IMPORT Địa chỉ giao hàng names the factory destination, not the discharge yard', () => {
    // Round-16 repro shape (trip EGLV260904500013/NEWEB-1): the dropoff port
    // (Bãi JJ LOGISTICS) is the Hạ point, and the delivery row must name the
    // factory the goods are delivered to — full name + street — never the
    // same yard twice.
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: {
        factoryFullName: 'CÔNG TY TNHH NEWEB VIỆT NAM',
        factoryAddress: 'Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình',
        dropPortName: 'Bãi JJ LOGISTICS',
        returnDepotName: null,
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Bãi JJ LOGISTICS');
    expect(valueOf('Địa chỉ giao hàng')).toBe('CÔNG TY TNHH NEWEB VIỆT NAM, Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình');
  });

  it('FB-082 + DRI-04: IMPORT with no factory destination data keeps the delivery row with the named Chưa có fallback', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: { factoryFullName: undefined, factoryName: null, factoryAddress: null, dropPortName: 'Bãi JJ LOGISTICS' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Bãi JJ LOGISTICS');
    // DRI-04 (card 211026130843): the row never silently disappears — a trip
    // with no destination data keeps the slot with the named fallback.
    expect(valueOf('Địa chỉ giao hàng')).toBe('Chưa có địa chỉ giao');
    expect(labels()).toContain('Địa chỉ giao hàng');
  });

  it('renders the factory block: canonical full name and site address (no abbrev row)', () => {
    render(<DriverDetailSections trip={makeTrip()} />);

    expect(screen.queryByText('ASKEY')).toBeNull();
    expect(valueOf('Tên nhà máy')).toBe('Công ty TNHH Askey Việt Nam');
    expect(valueOf('Địa chỉ nhà máy')).toBe('KCN Việt Nam – Singapore, Thuận An, Bình Dương');
  });

  it('falls back to the free-text factory name in the full-name row when the site has no canonical name', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { factoryFullName: undefined } })} />);

    expect(valueOf('Tên nhà máy')).toBe('Nhà máy Askey Việt Nam');
  });

  it('renders "—" for the full-name and address rows when the shipment carries neither name nor address', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: {
      factoryFullName: undefined,
      factoryName: null,
      factoryShortName: null,
      factoryAddress: null,
    } })} />);

    expect(valueOf('Tên nhà máy')).toBe('—');
    expect(valueOf('Địa chỉ nhà máy')).toBe('—');
  });

  it('renders the free-text factory name in the full-name row when the site join misses', () => {
    // Site-miss: the canonical full name is absent, so the free-text name
    // carries the row — no dash, no echo of a removed abbrev neighbor.
    render(<DriverDetailSections trip={makeTrip({ fulfillment: {
      factoryShortName: null,
      factoryName: 'Nhà máy Free Text',
      factoryFullName: 'Nhà máy Free Text',
    } })} />);

    expect(valueOf('Tên nhà máy')).toBe('Nhà máy Free Text');
  });

  it('renders the canonical full name even when it equals the factory name (no abbrev row to echo)', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: {
      factoryShortName: 'Nhà máy Đầy Đủ',
      factoryName: 'STALE TEXT',
      factoryFullName: 'Nhà máy Đầy Đủ',
    } })} />);

    expect(valueOf('Tên nhà máy')).toBe('Nhà máy Đầy Đủ');
  });

  it('QA-2026-09-26-25 renders ONE phone row (SĐT kho) with a round phone-icon call affordance', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: '0901234567', contactPhone: '0901234567' } })} />);

    // Card _27 item 7: IDENTICAL numbers never render twice — the contact row
    // carries the NAME only, the number stays on the SĐT kho row.
    expect(valueOf('Người liên hệ')).toBe('Anh Minh');
    expect(screen.queryByText('SĐT liên hệ')).toBeNull();
    const kho = screen.getByText('SĐT kho');
    expect(kho).not.toBeNull();
    // Card 20261005_364: the number itself is the tel: link (V2's pure-data
    // ruling is superseded for this row); the Gọi kho bar link still sits
    // BELOW the card. The legacy icon-affordance name stays retired.
    expect(screen.queryByRole('link', { name: /Gọi điện thoại kho/ })).toBeNull();
    expect(screen.getByText('0901234567')).toBeTruthy();
    const bar = screen.getByRole('link', { name: /Gọi kho/ });
    expect(bar.getAttribute('href')).toBe('tel:0901234567');
  });

  it('QA-2026-09-26-27 renders TWO phone rows when the kho and contact numbers differ', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: '0901234567', contactPhone: '0909000001' } })} />);

    // Card 20261005_364: the kho number is the tel: link; the contact row
    // stays plain data. The single Gọi kho bar still dials the kho number.
    expect(screen.getByText('0909000001')).toBeTruthy();
    const bar = screen.getByRole('link', { name: /Gọi kho/ });
    expect(bar.getAttribute('href')).toBe('tel:0901234567');
    expect(valueOf('SĐT kho')).toBe('0901234567');
    expect(valueOf('Người liên hệ')).toBe('Anh Minh · 0909000001');
    // Exactly one tel link per distinct number — no duplication.
    expect(screen.getAllByRole('link', { name: /Gọi kho/ })).toHaveLength(1);
    expect(screen.queryByText('Người liên hệ')).not.toBeNull();
  });

  it('QA-2026-09-26-27 renders the contact row when only contactPhone exists', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: null, contactPhone: '0909000001' } })} />);

    expect(valueOf('SĐT kho')).toBe('—');
    expect(valueOf('Người liên hệ')).toBe('Anh Minh · 0909000001');
    // Card 20261003_320: with khoPhone absent, Gọi kho is hidden and never dials contactPhone
    expect(screen.queryByRole('link', { name: /Gọi kho/ })).toBeNull();
  });

  it('card 20261003_320: does NOT dial contactPhone from Gọi kho button when khoPhone is empty', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: null, contactPhone: '0900000001' } })} />);

    expect(valueOf('SĐT kho')).toBe('—');
    expect(valueOf('Người liên hệ')).toBe('Anh Minh · 0900000001');
    // AC1: SĐT kho trống → không có nút 'Gọi kho' bấm được
    expect(screen.queryByRole('link', { name: /Gọi kho/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Gọi kho/ })).toBeNull();
    // AC3: the contact number still renders as a callable tel: link
    expect(screen.getByText('0900000001')).toBeTruthy();
  });

  it('card 20261003_320: dials the kho phone from Gọi kho button when khoPhone exists', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: '0901234567', contactPhone: '0900000001' } })} />);

    expect(valueOf('SĐT kho')).toBe('0901234567');
    expect(valueOf('Người liên hệ')).toBe('Anh Minh · 0900000001');
    // AC2: SĐT kho có dữ liệu → nút Gọi kho gọi đúng số kho
    const callBtn = screen.getByRole('link', { name: /Gọi kho/ });
    expect(callBtn.getAttribute('href')).toBe('tel:0901234567');
  });

  it('QA-2026-09-26-27 never duplicates when whitespace differs between the two fields', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: ' 0901234567 ', contactPhone: '0901234567' } })} />);

    // Trimmed comparison: the same number with surrounding whitespace is the
    // SAME number — it stays on the SĐT kho row only; the contact row names
    // the person without repeating the number.
    expect(valueOf('Người liên hệ')).toBe('Anh Minh');
    expect(valueOf('SĐT kho')).toBe('0901234567');
  });

  it('QA-2026-09-26-25 dashes SĐT kho when the site has no phone on file', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { contactName: null, contactPhone: null } })} />);

    expect(screen.queryByText('Số điện thoại liên hệ')).toBeNull();
    // No contact at all → no contact row (the house fallback name only rides
    // a row that has somebody to call).
    expect(screen.queryByText('Người liên hệ')).toBeNull();
    const labels = Array.from(document.querySelectorAll('.driver-task-fact__label')).map((el) => el.textContent);
    expect(labels).toContain('SĐT kho');
  });

  // K10.19 (SIL-946, KB §10.4.2): the contact row exists for EVERY lot with
  // somebody to call. A site whose phone has no named person keeps the house
  // fallback name (the same string operationalSiteContacts uses) — the row
  // must not vanish, because "no row" read as "the screen forgot it".
  it('names the contact row with the house fallback when the site has a phone but no name', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { contactName: null, contactPhone: '0909000001', khoPhone: null } })} />);

    expect(valueOf('Người liên hệ')).toBe('Liên hệ nhà máy · 0909000001');
  });

  // ---- Card 20261005_364 (REQ-05): the SĐT kho NUMBER is itself the
  // tap-to-call control — a tel: link around the number (supersedes card _41
  // V2 "pure data" for THIS row only; the Gọi kho bar stays as-is).
  const khoRowValue = () => Array.from(document.querySelectorAll('.driver-task-fact'))
    .find((el) => el.querySelector('.driver-task-fact__label')?.textContent === 'SĐT kho')
    ?.querySelector('.driver-task-fact__value');

  it('card 20261005_364 AC1: SĐT kho renders as a tel: link dialing the warehouse number', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: '0901234567', contactPhone: '0909000001' } })} />);

    const link = khoRowValue()?.querySelector('a');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toBe('tel:0901234567');
    expect(link!.textContent).toBe('0901234567');
  });

  it('card 20261005_364 AC2: no kho phone → "—" plain text, no tel link on the row', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: null, contactPhone: '0909000001' } })} />);

    expect(valueOf('SĐT kho')).toBe('—');
    expect(khoRowValue()?.querySelector('a')).toBeNull();
  });

  it('card 20261005_364 AC3: the href is the dialable URI — whitespace stripped, number never invented', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: ' 0989 130 345 ' } })} />);

    const link = khoRowValue()?.querySelector('a');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toBe('tel:0989130345');
    // The visible number keeps its digits (trimmed outer whitespace only).
    expect(link!.textContent).toBe('0989 130 345');
  });

  // ---- Card 081026230540: EVERY phone on the driver surface is tap-to-call
  // through the one shared TelLink pattern — the contact row (reported plain
  // text on trip 79) and the call bar share the #364 whitespace contract.
  const contactRowValue = () => Array.from(document.querySelectorAll('.driver-task-fact'))
    .find((el) => el.querySelector('.driver-task-fact__label')?.textContent === 'Người liên hệ')
    ?.querySelector('.driver-task-fact__value');

  it('card 081026230540 AC1: the contact number renders as a tel: link dialing the contact number', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: '0901234567', contactPhone: '0900000001' } })} />);

    const link = contactRowValue()?.querySelector('a');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toBe('tel:0900000001');
    expect(link!.textContent).toBe('0900000001');
  });

  it('card 081026230540 AC1: no contact phone → no dead link on the contact row', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: '0901234567', contactPhone: null } })} />);

    // The row still names the person, but a contact without a number never
    // renders a link that would dial nothing.
    expect(contactRowValue()?.querySelector('a')).toBeNull();
    expect(contactRowValue()?.textContent).toBe('Anh Minh');
  });

  it('card 081026230540 AC2: the contact href strips inner whitespace, visible number keeps it', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: '0901234567', contactPhone: ' 0989 130 345 ' } })} />);

    const link = contactRowValue()?.querySelector('a');
    expect(link).not.toBeNull();
    expect(link!.getAttribute('href')).toBe('tel:0989130345');
    expect(link!.textContent).toBe('0989 130 345');
  });

  it('card 081026230540 AC2: the Gọi kho bar href strips inner whitespace too', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { khoPhone: ' 0989 130 345 ' } })} />);

    const bar = screen.getByRole('link', { name: /Gọi kho/ });
    expect(bar.getAttribute('href')).toBe('tel:0989130345');
  });

  it('QA-2026-09-26-25 dashes SĐT kho when the site has no phone on file', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { contactName: null, contactPhone: null } })} />);

    expect(screen.queryByText('Số điện thoại liên hệ')).toBeNull();
    const labels = Array.from(document.querySelectorAll('.driver-task-fact__label')).map((el) => el.textContent);
    expect(labels).toContain('SĐT kho');
  });

  it('VID-DRV-01 renders the factory address in the info section, leaving route text to the task header', () => {
    render(<DriverDetailSections trip={makeTrip()} />);

    expect(valueOf('Địa chỉ nhà máy')).toBe('KCN Việt Nam – Singapore, Thuận An, Bình Dương');
    expect(valueOf('Tuyến')).toBeUndefined();
    expect(screen.queryByText('Cát Lái → Thuận An')).toBeNull();
  });

  it('VID-DRV-01 does not recreate a route row for missing summary or route values', () => {
    const { unmount } = render(<DriverDetailSections trip={makeTrip({ fulfillment: { routeSummary: null } })} />);
    expect(valueOf('Tuyến')).toBeUndefined();
    unmount();

    render(<DriverDetailSections trip={makeTrip({ fulfillment: { routeSummary: null }, routeName: null })} />);
    expect(valueOf('Tuyến')).toBeUndefined();
  });

  it('renders master rows and fee-invoice rows with name · address · MST segments in order', () => {
    renderSections(makeTrip({
      invoiceMaster: { taxCode: '3701234567', companyName: 'Công ty TNHH ABC', address: '45 Lê Lợi, Quận 1, Tp.HCM' },
      fulfillment: {
        invoiceInfo: {
          liftFeeInvoiceName: 'CTY TNHH Nâng Hàng',
          liftFeeInvoiceAddress: '12 Đường Số 5, KCN Sóng Thần',
          liftFeeTaxCode: '370111222',
          dropFeeInvoiceName: 'CTY TNHH Hạ Hàng',
          dropFeeInvoiceAddress: null,
          dropFeeTaxCode: '370333444',
          cleaningInvoiceName: 'CTY Vệ Sinh Container',
          cleaningInvoiceAddress: '9 Phạm Ngũ Lão',
          cleaningTaxCode: null,
        },
      },
    }));

    const grid = document.getElementById('driver-task-invoice-grid');
    expect(grid).toBeTruthy();
    const invoiceLabels = Array.from(grid!.querySelectorAll('.driver-task-fact__label')).map((el) => el.textContent);
    expect(invoiceLabels).toEqual(['Tên công ty', 'Địa chỉ', 'MST', 'Hóa đơn phí nâng', 'Hóa đơn phí hạ', 'Hóa đơn vệ sinh cont']);
    expect(screen.getByText('Công ty TNHH ABC')).toBeTruthy();
    expect(screen.getByText('45 Lê Lợi, Quận 1, Tp.HCM')).toBeTruthy();
    expect(screen.getByText('3701234567')).toBeTruthy();
    expect(screen.getByText('CTY TNHH Nâng Hàng · 12 Đường Số 5, KCN Sóng Thần · MST 370111222')).toBeTruthy();
    expect(screen.getByText('CTY TNHH Hạ Hàng · MST 370333444')).toBeTruthy();
    expect(screen.getByText('CTY Vệ Sinh Container · 9 Phạm Ngũ Lão')).toBeTruthy();
  });

  it('explains missing invoice configuration for the displayed factory instead of silently hiding it', () => {
    renderSections(makeTrip());

    expect(screen.getByText('Thông tin hóa đơn')).toBeTruthy();
    expect(screen.getByText('Nhà máy chưa cấu hình thông tin xuất hóa đơn.')).toBeTruthy();
  });

  it('identifies missing factory invoice fields without borrowing customer values', () => {
    renderSections(makeTrip({ invoiceFactory: { name: 'Factory Legal Name', address: null, taxCode: null }, invoiceMaster: { companyName: 'Customer', address: 'Customer billing address', taxCode: '123' } }));
    expect(screen.getByText('Nhà máy chưa cấu hình: địa chỉ xuất hóa đơn, mã số thuế.')).toBeTruthy();
    expect(screen.getByText('Customer billing address')).toBeTruthy();
  });

  it('DRV-R03 retains known invoice address and tax ID when the legal name is missing', () => {
    renderSections(makeTrip({
      invoiceFactory: { name: null, address: 'Địa chỉ pháp lý nhà máy', taxCode: '2301234567' },
      fulfillment: { invoiceInfo: {
        liftFeeInvoiceName: ' ', liftFeeInvoiceAddress: 'Địa chỉ pháp lý nhà máy', liftFeeTaxCode: '2301234567',
        dropFeeInvoiceName: null, dropFeeInvoiceAddress: null, dropFeeTaxCode: null,
        cleaningInvoiceName: null, cleaningInvoiceAddress: null, cleaningTaxCode: null,
      } },
    }));
    expect(screen.getByText('Nhà máy chưa cấu hình: tên pháp lý.')).toBeTruthy();
    expect(valueOf('Hóa đơn phí nâng')).toBe('Chưa có tên đơn vị · Địa chỉ pháp lý nhà máy · MST 2301234567');
  });

  it('DRV-R04 (card _25/_27) differing numbers render both rows, each with its own call affordance', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { contactName: '  Chị An  ', contactPhone: ' 0909000001  ', khoPhone: ' 0901234567 ' } })} />);
    expect(valueOf('SĐT kho')).toContain('0901234567');
    expect(valueOf('Người liên hệ')).toBe('Chị An · 0909000001');
    // One tel link per distinct number — the trim is comparison-only; the
    // rendered value stays the trimmed contact number.
    expect(screen.getAllByRole('link', { name: /Gọi kho/ })).toHaveLength(1);
    expect(screen.queryByText('Người liên hệ')).not.toBeNull();
  });

  it('labels the factory invoice profile under its own party heading — never the customer fallback', () => {
    renderSections(makeTrip({
      // SUNRISE-style positive fixture: factory profile rides the wire
      // (site fee-invoice fields), distinct from the customer master data.
      invoiceFactory: { name: 'CÔNG TY TNHH SUNRISE TECHNOLOGY (VIỆT NAM)', address: 'Một phần Lô CN-09, KCN Vân Trung, Bắc Ninh', taxCode: '2301123456' },
      invoiceMaster: { taxCode: '2300540419', companyName: 'Long Minh', address: null },
    }));

    const grid = document.getElementById('driver-task-invoice-grid');
    expect(grid).toBeTruthy();
    const partyLabels = Array.from(grid!.querySelectorAll('.driver-task-invoice-party')).map((el) => el.textContent);
    expect(partyLabels).toEqual(['Nhà máy', 'Khách hàng']);
    // Factory rows lead, with the factory's OWN tax code — not the customer's.
    expect(screen.getByText('CÔNG TY TNHH SUNRISE TECHNOLOGY (VIỆT NAM)')).toBeTruthy();
    expect(screen.getByText('2301123456')).toBeTruthy();
    // Customer rows stay correctly attributed with their own values.
    expect(screen.getByText('Long Minh')).toBeTruthy();
    expect(screen.getByText('2300540419')).toBeTruthy();
  });

  it('renders the honest empty note for an unconfigured factory — customer data never stands in', () => {
    renderSections(makeTrip({
      invoiceMaster: { taxCode: '2300540419', companyName: 'Long Minh', address: '12 Nguyễn Trãi' },
    }));

    expect(screen.getByText('Nhà máy chưa cấu hình thông tin xuất hóa đơn.')).toBeTruthy();
    // Exactly one MST row — the customer's. No factory-labeled stand-in.
    const mstValues = Array.from(document.querySelectorAll('.driver-task-fact'))
      .filter((el) => el.querySelector('.driver-task-fact__label')?.textContent === 'MST')
      .map((el) => el.querySelector('.driver-task-fact__value')?.textContent);
    expect(mstValues).toEqual(['2300540419']);
  });

  it('renders the empty-container return depot as Trả cont rỗng for EXPORT when distinct from Cảng hạ', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { returnDepotName: 'Bãi JJ LOGISTICS' } })} />);

    expect(labels()).toEqual([
      'Ngày giờ kế hoạch',
      'Tên nhà máy',
      'Địa chỉ nhà máy',
      'Địa chỉ giao hàng',
      'SĐT kho',
      'Người liên hệ',
      'Container / lô hàng',
      'Cảng nâng',
      'Cảng hạ',
      'Trả cont rỗng',
    ]);
    expect(valueOf('Cảng hạ')).toBe('Sóng Thần');
    expect(valueOf('Trả cont rỗng')).toBe('Bãi JJ LOGISTICS');
  });

  it('hides the return depot row when it equals the drop point (EXPORT)', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { returnDepotName: 'Sóng Thần' } })} />);

    expect(labels()).not.toContain('Trả cont rỗng');
  });

  it('gives Cảng nâng the named fallback like Cảng hạ when the pickup chain is empty (card 071026205810)', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: { pickupPortName: null, pickupWarehouseName: null, lclWarehouseName: null, dropPortName: null, dropWarehouseName: null },
    })} />);

    expect(valueOf('Cảng nâng')).toBe('Chưa có cảng nâng');
    expect(valueOf('Cảng hạ')).toBe('Chưa có cảng hạ');
    // K4.42 (SIL-1069): a DETERMINED direction keeps the port-missing labels
    // and no dispatch guidance — the trip 48 shape QA verified as ĐẠT.
    expect(screen.queryByText(/liên hệ điều phối viên/)).toBeNull();
  });

  it('K4.42 (SIL-1069): undetermined chiều with no ports and no factory reads "Chưa có thông tin" + dispatch guidance', () => {
    // Trip-364 shape: FCL cont SILU6880093, no cảng nâng/hạ, no nhà máy —
    // the direction nobody picked must not print "Chưa có cảng nâng/hạ".
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: null,
      fulfillment: {
        pickupPortName: null, pickupWarehouseName: null, lclWarehouseName: null,
        dropPortName: null, dropWarehouseName: null,
        factoryName: null, factoryFullName: null,
      },
    })} />);

    expect(valueOf('Cảng nâng')).toBe('Chưa có thông tin');
    expect(valueOf('Cảng hạ')).toBe('Chưa có thông tin');
    expect(screen.getByText('Chưa xác định chiều chuyến (nhập/xuất) — liên hệ điều phối viên để được cập nhật cảng nâng/hạ.')).toBeTruthy();
  });

  it('K4.42 (SIL-1069): resolved points still lead on an undetermined chiều — real data is never hidden', () => {
    // KP-063 shape with a drop port: the resolved name stays; only the
    // unresolved side reads "Chưa có thông tin".
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: null,
      fulfillment: { pickupPortName: null, pickupWarehouseName: null, lclWarehouseName: null, dropPortName: 'Nhà máy Samsung' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Nhà máy Samsung');
    expect(valueOf('Cảng nâng')).toBe('Chưa có thông tin');
  });

  it('hides the return depot row when returnDepotName is null', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: { returnDepotName: null } })} />);

    expect(labels()).not.toContain('Trả cont rỗng');
  });

  it('KP-063: without tradeDirection (EXPORT-like), Cảng hạ is the drop port and return depot renders separately', () => {
    render(<DriverDetailSections trip={makeTrip({
      fulfillment: { returnDepotName: 'Bãi JJ LOGISTICS', dropPortName: 'Nhà máy Samsung' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Nhà máy Samsung');
    expect(valueOf('Trả cont rỗng')).toBe('Bãi JJ LOGISTICS');
  });

  it('KP-063: IMPORT direction swaps Cảng hạ to return depot; the delivery row names the factory destination', () => {
    // Card 121026141020 (FB-082 retest): the delivery row no longer echoes
    // the drop chain ('Nhà máy Samsung' as a drop value was the pre-ruling
    // data shape) — it names the delivery DESTINATION from the factory
    // fields, distinct from the depot that leads Hạ.
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: { returnDepotName: 'Bãi JJ LOGISTICS', dropPortName: 'Nhà máy Samsung' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Bãi JJ LOGISTICS');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Công ty TNHH Askey Việt Nam, KCN Việt Nam – Singapore, Thuận An, Bình Dương');
    expect(labels()).not.toContain('Trả cont rỗng');
  });

  it('SIL-1399 (DRI-06): IMPORT không chọn cảng hạ — ô Cảng hạ hiện tên điểm trả + địa chỉ đầy đủ như Địa chỉ giao hàng', () => {
    // QA-R11-RETURN repro (NEWEB): no dropoff port chosen, the drop resolves
    // to the điểm trả/nhà máy — Folio Ch.4 §4.2.2 pairs that name with the
    // địa chỉ giao riêng ("tên điểm trả/nhà máy + địa chỉ").
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: {
        factoryFullName: 'CÔNG TY TNHH NEWEB VIỆT NAM',
        factoryName: 'NEWEB',
        factoryAddress: 'Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình',
        dropPortName: null,
        dropWarehouseName: 'NEWEB',
        returnDepotName: null,
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('NEWEB, Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình');
    expect(valueOf('Địa chỉ giao hàng')).toBe('CÔNG TY TNHH NEWEB VIỆT NAM, Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình');
    // Every cảng hạ/giao hàng cell carries the full address (verify clause).
    expect(valueOf('Cảng hạ')).toContain('Lô đất CN01');
    expect(valueOf('Địa chỉ giao hàng')).toContain('Lô đất CN01');
  });

  it('SIL-1399: depot dẫn đầu (legacy) giữ tên trần — không ghép địa chỉ của chỗ khác', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: { returnDepotName: 'Bãi JJ LOGISTICS', dropPortName: null, dropWarehouseName: null },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Bãi JJ LOGISTICS');
  });

  it('SIL-1516 (DRI-01): factory không địa chỉ — fallback IMPORT hiện tên điểm trả + địa chỉ đầy đủ trên CẢNG HẠ và ĐỊA CHỈ GIAO HÀNG', () => {
    // QA-1201-SS-RETEST repro (fixture 'QA DEC NO PHONE' / 'QA Address Only
    // Test Site'): the return factory carries NO address of its own — 'Địa
    // chỉ nhà máy' keeps its honest '—' — while the factory's configured
    // return site carries the full address on the wire (deliverySiteAddress).
    // Folio DRI-04: every portless-IMPORT fallback cell reads 'tên điểm trả/
    // nhà máy + địa chỉ đầy đủ', pre- AND post-accept (one read path feeds
    // both views of the driver order).
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: {
        modeLabel: 'LCL',
        type: 'LCL_SHIPMENT',
        factoryName: 'QA DEC NO PHONE',
        factoryFullName: 'QA DEC NO PHONE',
        factoryAddress: null,
        deliverySiteAddress: 'Khu 2, Phường Võ Cường, Tỉnh Bắc Ninh',
        pickupPortName: 'CFS Test',
        dropPortName: 'QA Address Only Test Site',
        dropWarehouseName: 'QA Address Only Test Site',
        returnDepotName: null,
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('QA DEC NO PHONE, Khu 2, Phường Võ Cường, Tỉnh Bắc Ninh');
    expect(valueOf('Địa chỉ giao hàng')).toBe('QA DEC NO PHONE, Khu 2, Phường Võ Cường, Tỉnh Bắc Ninh');
    // The factory address is genuinely absent — the row must NOT invent one.
    expect(valueOf('Địa chỉ nhà máy')).toBe('—');
  });

  it('SIL-1516: địa chỉ nhà máy thắng địa chỉ điểm trả — composite cũ (SIL-1399) không drift', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: {
        factoryFullName: 'CÔNG TY TNHH NEWEB VIỆT NAM',
        factoryName: 'NEWEB',
        factoryAddress: 'Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình',
        deliverySiteAddress: 'ĐỊA CHỈ ĐIỂM TRẢ KHÁC — KHÔNG ĐƯỢC GHÉP',
        dropPortName: null,
        dropWarehouseName: 'NEWEB',
        returnDepotName: null,
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('NEWEB, Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình');
    expect(valueOf('Địa chỉ giao hàng')).toBe('CÔNG TY TNHH NEWEB VIỆT NAM, Lô đất CN01, KCN Đồng Văn III, Phường Đồng Văn, Tỉnh Ninh Bình');
    expect(valueOf('Cảng hạ')).not.toContain('KHÔNG ĐƯỢC GHÉP');
    expect(valueOf('Địa chỉ giao hàng')).not.toContain('KHÔNG ĐƯỢC GHÉP');
  });

  it('SIL-1516: EXPORT giữ nguyên luật riêng — địa chỉ điểm trả không bao giờ ghép vào cột Hạ/Giao hàng', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'EXPORT',
      fulfillment: {
        dropPortName: 'Cảng ICD Sóng Thần',
        factoryAddress: null,
        deliverySiteAddress: 'Khu 2, Phường Võ Cường, Tỉnh Bắc Ninh',
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Cảng ICD Sóng Thần');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Cảng ICD Sóng Thần');
    expect(valueOf('Cảng hạ')).not.toContain('Khu 2');
    expect(valueOf('Địa chỉ giao hàng')).not.toContain('Khu 2');
  });

  it('card 091026190530 (FB-082): IMPORT with no distinct depot carries the drop point as Cảng hạ — DRV-R02 superseded by the 2026-09-18 ruling (return-depot stage dead BE-side, factory excluded from the drop chain there)', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: { returnDepotName: null, dropPortName: 'Bãi ICD Mỹ Đình' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Bãi ICD Mỹ Đình');
    // FB-082 retest: the delivery row is destination-owned — the factory
    // block, never the same yard the Hạ row just named.
    expect(valueOf('Địa chỉ giao hàng')).toBe('Công ty TNHH Askey Việt Nam, KCN Việt Nam – Singapore, Thuận An, Bình Dương');
    expect(labels()).not.toContain('Trả cont rỗng');
  });

  it('FB-020 (card 171026205400): a portless IMPORT wire names the delivery site as Cảng hạ — both rows carry their own value, never "Chưa có cảng hạ" beside the factory address', () => {
    // Trip-135 shape (E2EROLE001): no container port, no dispatcher
    // free-text override — the BE delivery-stage chain closes with the
    // fulfillment's delivery-site snapshot, so the wire's dropPortName
    // carries the discharge point. The driver reads the same place under
    // both labels (PRD ManHinhLaiXe §2.3: "khi hai điểm là cùng một nơi thì
    // hai hàng cùng tên") instead of an empty Hạ row that made the
    // delivery address read as the only stop.
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: {
        pickupPortName: 'Cát Lái',
        dropPortName: 'LM Võ Cường',
        factoryName: 'LM Võ Cường',
        factoryShortName: 'LM Võ Cường',
        factoryFullName: 'Nhà máy Long Minh - Võ Cường',
        factoryAddress: 'Khu 2, Phường Võ Cường, Tỉnh Bắc Ninh',
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('LM Võ Cường');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Nhà máy Long Minh - Võ Cường, Khu 2, Phường Võ Cường, Tỉnh Bắc Ninh');
    // No cross-fallback either way: the Hạ row never echoes the factory
    // ADDRESS, the delivery row never echoes the drop point.
    expect(valueOf('Cảng hạ')).not.toContain('Khu 2');
    expect(valueOf('Địa chỉ giao hàng')).not.toBe('LM Võ Cường');
  });

  it('P1_5: IMPORT with return depot equal to drop port still shows the delivery row — naming the destination', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: { returnDepotName: 'Sóng Thần', dropPortName: 'Sóng Thần' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Sóng Thần');
    // P1_5 stays true in spirit — the delivery row shows whenever IMPORT
    // destination data exists — but it names the FACTORY (FB-082 retest),
    // never the same drop point as Cảng hạ.
    expect(valueOf('Địa chỉ giao hàng')).toBe('Công ty TNHH Askey Việt Nam, KCN Việt Nam – Singapore, Thuận An, Bình Dương');
    expect(labels()).not.toContain('Trả cont rỗng');
  });

  it('card _27 + operator ruling 2026-09-27: the container row reads in the grid, the seal row stays in its card', () => {
    render(<DriverDetailSections trip={makeTrip()} />);

    // "we need to have container lô hàng like previous original design": the
    // driver reads the container they haul here (number · type code), while
    // the SEAL stays owned by the editable Số cont & seal card.
    expect(screen.getByText('Container / lô hàng')).toBeTruthy();
    expect(valueOf('Container / lô hàng')).toBe('MSCU1234561 · 40G1');
    expect(screen.queryByText(/^Seal/)).toBeNull();
  });

  it('falls back to dropWarehouseName when dropPortName is null', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: {
      dropPortName: null,
      dropWarehouseName: 'Legacy Kho',
      lclWarehouseName: 'Legacy LCL',
    } })} />);

    expect(valueOf('Cảng hạ')).toBe('Legacy Kho');
  });

  it('DRI-04: named fallbacks when the drop chain is empty — undetermined chiều reads K4.42 wording (SIL-1069)', () => {
    render(<DriverDetailSections trip={makeTrip({ fulfillment: {
      dropPortName: null,
      dropWarehouseName: null,
      lclWarehouseName: null,
    } })} />);

    // DRI-04 (card 211026130843): the row keeps its slot with a NAMED
    // fallback, never a bare dash. SIL-1069 (K4.42): with the chiều itself
    // undetermined that fallback is "Chưa có thông tin" — the factory is the
    // delivery destination below, never a stand-in Cảng hạ (không mượn điểm),
    // and the guidance line rides along.
    expect(valueOf('Cảng hạ')).toBe('Chưa có thông tin');
    expect(screen.getByText('Chưa xác định chiều chuyến (nhập/xuất) — liên hệ điều phối viên để được cập nhật cảng nâng/hạ.')).toBeTruthy();
    expect(valueOf('Địa chỉ giao hàng')).toBe('Công ty TNHH Askey Việt Nam, KCN Việt Nam – Singapore, Thuận An, Bình Dương');
  });

  // Card 191026100010 (C.1): the Hạ column resolves through the shared
  // lift/drop rule for LCL lots (FB-105 §3 direction swap), closing the
  // report "Cảng hạ không hiện bãi hạ trong khi địa chỉ giao hàng nhảy ra
  // bãi hạ" — the wire's deliveryLocation is empty for that lot while the
  // delivery destination the row below already names IS the drop point.
  it('card 191026100010 (C.1): an LCL Nhập lot puts the delivery destination into Cảng hạ even with no delivery free text', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: {
        modeLabel: 'LCL',
        type: 'LCL_SHIPMENT',
        pickupPortName: null,
        pickupWarehouseName: 'Kho CFS Đồng Nai',
        dropPortName: null,
        dropWarehouseName: null,
        lclWarehouseName: 'Kho CFS Đồng Nai',
        factoryName: 'Bãi JJ LOGISTICS',
        factoryShortName: 'JJ',
        factoryFullName: 'Bãi JJ LOGISTICS',
        factoryAddress: 'Khu 2, Thuận An, Bình Dương',
      },
    })} />);

    // FB-105 §3: Nhập khẩu reads Hạ = Nhà máy (điểm trả hàng). The yard the
    // delivery row names must no longer sit alone beside a dead Hạ row.
    // SIL-1399 (DRI-06, Folio Ch.4 §4.2.2): the same-place Hạ row now pairs
    // the tên điểm trả/nhà máy with the địa chỉ giao riêng — the old
    // "Hạ never leaks the address" clause is superseded; every cảng
    // hạ/giao hàng cell carries the full address.
    expect(valueOf('Cảng hạ')).toBe('Bãi JJ LOGISTICS, Khu 2, Thuận An, Bình Dương');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Bãi JJ LOGISTICS, Khu 2, Thuận An, Bình Dương');
    expect(valueOf('Cảng hạ')).toContain('Khu 2');
  });

  it('card 191026100010 (C.1): an LCL Xuất lot never borrows the factory for Cảng hạ — only a recorded kho/drop carries', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'EXPORT',
      fulfillment: {
        modeLabel: 'LCL',
        type: 'LCL_SHIPMENT',
        pickupPortName: null,
        pickupWarehouseName: 'Nhà máy Long Hậu',
        dropPortName: null,
        dropWarehouseName: null,
        factoryFullName: 'Nhà máy Long Hậu',
        factoryName: 'Nhà máy Long Hậu',
      },
    })} />);

    // Xuất khẩu drops at the kho; with no kho recorded the row stays honest
    // instead of naming the factory the truck lifts FROM — and DRI-04 keeps
    // BOTH rows visible with named fallbacks instead of a dash + a hole.
    expect(valueOf('Cảng hạ')).toBe('Chưa có cảng hạ');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Chưa có địa chỉ giao');
  });

  it('card 191026100010 (C.1): an LCL Nhập lot keeps a recorded drop when no delivery destination exists', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'IMPORT',
      fulfillment: {
        modeLabel: 'LCL',
        type: 'LCL_SHIPMENT',
        pickupPortName: null,
        dropPortName: 'Bãi Trả Hàng Q7',
        dropWarehouseName: null,
        factoryFullName: null,
        factoryName: null,
        factoryAddress: null,
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Bãi Trả Hàng Q7');
    // No destination data → named fallback, never a hidden row (DRI-04).
    expect(valueOf('Địa chỉ giao hàng')).toBe('Chưa có địa chỉ giao');
    expect(labels()).toContain('Địa chỉ giao hàng');
  });

  // ── DRI-04 (card 211026130843) — visible-by-default drop pair ────────────
  const factRow = (label: string) => Array.from(document.querySelectorAll('.driver-task-fact'))
    .find((el) => el.querySelector('.driver-task-fact__label')?.textContent === label);

  it('DRI-04: an EXPORT trip shows BOTH rows — Cảng hạ and the delivery row name the port, with the one-line law tooltip', () => {
    // The 2026-09-18 ruling: export discharges at the port, so the delivery
    // destination IS the discharge point. Hiding the row (FB-082 retest v1)
    // made QA read the screen as broken; the row now renders the port and
    // carries the tooltip that explains the duplication.
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'EXPORT',
      fulfillment: { dropPortName: 'Cảng ICD Sóng Thần' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Cảng ICD Sóng Thần');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Cảng ICD Sóng Thần');
    const title = factRow('Địa chỉ giao hàng')?.getAttribute('title');
    expect(title).toContain('xuất khẩu');
    expect(title).toContain('Cảng hạ');
    // The Hạ row carries no export tooltip — one explanatory line, on the
    // row whose duplication it explains.
    expect(factRow('Cảng hạ')?.getAttribute('title')).toBeNull();
  });

  it('DRI-04: an EXPORT trip missing every point still renders both rows with named fallbacks', () => {
    render(<DriverDetailSections trip={makeTrip({
      tradeDirection: 'EXPORT',
      fulfillment: {
        dropPortName: null,
        dropWarehouseName: null,
        lclWarehouseName: null,
        factoryFullName: undefined,
        factoryName: null,
        factoryAddress: null,
      },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Chưa có cảng hạ');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Chưa có địa chỉ giao');
    expect(labels()).toContain('Địa chỉ giao hàng');
  });

  it('DRI-04: a domestic (null-direction) trip names the factory destination in the delivery row', () => {
    render(<DriverDetailSections trip={makeTrip({
      fulfillment: { dropPortName: 'Kho Trả Hàng Thủ Đức' },
    })} />);

    expect(valueOf('Cảng hạ')).toBe('Kho Trả Hàng Thủ Đức');
    expect(valueOf('Địa chỉ giao hàng')).toBe('Công ty TNHH Askey Việt Nam, KCN Việt Nam – Singapore, Thuận An, Bình Dương');
    // No export law to explain — no tooltip on either row.
    expect(factRow('Địa chỉ giao hàng')?.getAttribute('title')).toBeNull();
  });
});


it('renders a legacy task without a container array without crashing', () => {
  const trip = makeTrip();
  trip.containers = null as unknown as DriverTaskDetail['containers'];
  render(<DriverDetailSections trip={trip} />);
  expect(screen.getByText('Tên nhà máy')).toBeTruthy();
  // The row keeps its slot and dashes — a legacy payload never hides it.
  expect(valueOf('Container / lô hàng')).toBe('—');
});

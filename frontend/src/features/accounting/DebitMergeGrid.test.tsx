/**
 * Task 2.3 (18/11) — DebitMergeGrid: the ONE 6-column-group reconciliation
 * grid shared by /accounting/ghep-bo-debit and /shipments-debit.
 *
 * Pinned contractually:
 *  - the 6 group headers EXACT ('Thông tin Lô hàng', 'Container',
 *    'Cước phải thu', 'PHÍ CHI HỘ (Có hóa đơn)', 'PHÍ KHÔNG HÓA ĐƠN',
 *    'KIỂM SOÁT') and the 4 chi-hộ sub-group headers EXACT;
 *  - fee rows land in the right sub-group cells (catalog mapping is the
 *    service's law — here the grid just renders the wire);
 *  - money law: null = EMPTY cell, known 0 = muted '0' (never fabricated);
 *  - the amber law: a known non-zero Tổng TC carries the warn class, a
 *    settled 0 does not (SIL-801);
 *  - the merge-tag law: a rev-group member's Cước cell shows
 *    «Ghép thu cước cùng Lô 1» with the F-2 reason as tooltip (SIL-546/F-2);
 *  - containers: SIL-912 — EVERY container renders as its OWN <tr> (never
 *    merged into one row, no stacked lines, no expansion step); lot-level
 *    money renders once on the lot's FIRST container row so the totals foot
 *    can never double, and the internal SHP-* code never reaches the screen;
 *  - pagination rides the shared Pagination with page sizes [20, 50];
 *  - the column picker (card 20260928_193 mechanism) hosts show/hide;
 *  - Khóa lô / Chọn Debit gating: canLock/canChooseDebit + the completeness
 *    signal (Chọn Debit needs every picked lot LOCKED).
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebitMergeGrid, MERGE_TAG_LABEL, PENDING_FEE_TIP, DEBIT_MERGE_PAGE_SIZES, debitMergeHeadLabelOccluded, debitMergeStickyBand, type DebitMergeGridProps } from './DebitMergeGrid';
import type { DebitMergeItem } from '@tingting/shared';

const mergeRow = (over: Partial<DebitMergeItem> = {}): DebitMergeItem => ({
  shipmentId: 101,
  code: 'SHP-26-0001',
  customerId: 1,
  customerName: 'KH A',
  factoryName: 'NM A',
  routeName: 'Hải Phòng → Bắc Ninh',
  deliveryDate: '2026-11-18',
  billOrBookNumber: 'BL-1',
  creatorName: null,
  creatorCode: null,
  containers: [{ id: 1, containerNumber: 'BSIU1234567', containerType: "20'DC" }],
  revenue: { cuoc: null, lachHuyen: null, phuPhi: null, phatSinh: null, tong: null },
  chiHo: { csht: [], lift: [], drop: [], other: [] },
  noInvoice: { gnFee: null, gnPaid: null, psFee: null, psPaid: null, fees: [] },
  control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null },
  ...over,
});

function renderGrid(props: Partial<DebitMergeGridProps> = {}, rows: DebitMergeItem[] = [mergeRow()]) {
  return render(
    <DebitMergeGrid
      rows={rows}
      storageKey="debit-merge-test-cols"
      selection={new Set<number>()}
      onSelectionChange={vi.fn()}
      canLock
      canChooseDebit
      onLockSelected={vi.fn()}
      onChooseDebit={vi.fn()}
      {...props}
    />,
  );
}

/** SIL-1413 D3 retest 29/11 (#12678) — "ẩn cột all-empty": a money/fee leaf
 *  whose every lot is empty is not a column any more, so the pins that read
 *  HEADERS or FACES of those leaves ride a board where each leaf CARRIES a
 *  value. The face/label laws themselves are unchanged. */
const FULL_BOARD_OVER: Partial<DebitMergeItem> = {
  revenue: { cuoc: '500000', lachHuyen: '1000', phuPhi: '2000', phatSinh: '3000', tong: '506000' },
  chiHo: {
    csht: [{ invoiceNumber: 'HD-CS1', amount: '50000' }],
    lift: [{ invoiceNumber: 'HD-L1', amount: '1200000', actualAmount: '1150000' }],
    drop: [{ invoiceNumber: 'HD-D1', amount: '980000', actualAmount: '980000' }],
    other: [{ invoiceNumber: 'HD-K1', amount: '300000', feeName: 'Phí vệ sinh' }],
  },
  noInvoice: {
    gnFee: '650000', gnPaid: '450000', psFee: '100000', psPaid: '50000',
    fees: [
      { name: 'Làm hàng luồng xanh', amount: '450000', side: 'gn' },
      { name: 'Đóng hàng', amount: '50000', side: 'ps' },
    ],
  },
};

beforeEach(() => {
  localStorage.clear();
});

describe('DebitMergeGrid — CR-011.2 Q6 pair chip', () => {
  it('renders the pairing chip on rows with a live pair and omits it otherwise', () => {
    renderGrid({}, [
      mergeRow({ shipmentId: 101, pairId: 42 }),
      mergeRow({ shipmentId: 102, code: 'SHP-26-0002', billOrBookNumber: 'BL-2', pairId: null }),
    ]);
    expect(screen.getByText('Ghép cước cùng Bill')).toBeTruthy();
    // Owner ruling: internal trip_pairs row ids never reach the screen —
    // the chip says the pairing fact, not 'Cặp #<row id>'.
    expect(screen.queryByText(/Cặp #\d/)).toBeNull();
    // The unpaired lot carries no chip of its own.
    const unpairedCell = screen.getByText('BL-2').closest('td');
    expect(unpairedCell?.querySelector('.debit-merge-pair-chip')).toBeNull();
  });

  it('the chip explains the Kẹp pairing in a tooltip without exposing the pair row id', () => {
    renderGrid({}, [mergeRow({ pairId: 7 })]);
    const chip = screen.getByTitle('Các lô của bill này ghép chung một lệnh xe (Kẹp)');
    expect(chip.textContent).toBe('Ghép cước cùng Bill');
    expect(chip.textContent).not.toMatch(/\d/);
  });
});

describe('DebitMergeGrid — 6 nhóm cột với tiêu đề CHÍNH XÁC', () => {
  // KB §10.8.4 (24/11): the house date law is DD/MM/YYYY — the shared grid
  // (Chi phí - Quyết toán AND Ghép bộ Debit) printed the raw ISO date.
  it('prints the Ngày column as DD/MM/YYYY', () => {
    renderGrid();
    const cell = document.querySelector<HTMLElement>('tbody td[data-col="ngay"]');
    expect(cell?.textContent).toBe('18/11/2026');
  });

  it('renders all six group headers verbatim', () => {
    renderGrid({}, [mergeRow(FULL_BOARD_OVER)]);
    for (const header of [
      'Thông tin Lô hàng', 'Container', 'Cước phải thu',
      'PHÍ CHI HỘ (Có hóa đơn)', 'PHÍ KHÔNG HÓA ĐƠN', 'KIỂM SOÁT',
    ]) {
      expect(screen.getByText(header)).toBeTruthy();
    }
  });

  it('renders the four chi-hộ fee qualifiers on the leaf headers + the group-5 FIVE leaf labels (SIL-876, AUI-04 retest)', () => {
    renderGrid({}, [mergeRow(FULL_BOARD_OVER)]);
    const table = document.querySelector('table.debit-merge__table') as HTMLElement;
    // AUI-04 retest (28/11): the chi-hộ fee families ride their LEAF headers
    // as stacked qualifiers — the middle subs row is gone (it read as an
    // empty header band across groups 1-3).
    expect(table.querySelector('.debit-merge__subs-row')).toBeNull();
    const quals = [...table.querySelectorAll('thead .debit-merge__head-qual')].map((el) => el.textContent);
    for (const qualifier of ['CSHT', 'Nâng/Lưu kho', 'Hạ/Bốc xếp', 'Khác']) {
      // ≥2: the Số HĐ/Tiền pair per fee family (some families carry an extra
      // leaf that shares the qualifier).
      expect(quals.filter((q) => q === qualifier).length).toBeGreaterThanOrEqual(2);
    }
    // The five group-5 leaves EXACT — mỗi họ Ops một cột Thực thu (AUI-04,
    // audit 2026-11-27: the twins name their Ops side so the picker list and
    // the header row carry no bare duplicate); Tên phí đóng cột.
    const leafHeaders = [...table.querySelectorAll('thead tr:last-child th')].map((th) => th.textContent);
    expect(leafHeaders).toContain('Phí GN OP TC');
    expect(leafHeaders).toContain('Thực thu (GN OP TC)');
    expect(leafHeaders).toContain('Phí PS OP TC');
    expect(leafHeaders).toContain('Thực thu (PS OP TC)');
    expect(leafHeaders).toContain('Tên phí');
    // Container example from the ticket: BSIU1234567 | 20'DC renders per line.
    expect(within(table).getAllByText('BSIU1234567').length).toBeGreaterThan(0);
    expect(within(table).getAllByText("20'DC").length).toBeGreaterThan(0);
  });

  it('stacks the chi-hộ fee rows in their OWN sub-group cells (wire-in, wire-out)', () => {
    renderGrid({}, [mergeRow({
      chiHo: {
        csht: [{ invoiceNumber: 'HD-CS1', amount: '50000' }],
        lift: [{ invoiceNumber: 'HD-L1', amount: '1200000', actualAmount: '1150000' }],
        drop: [{ invoiceNumber: 'HD-D1', amount: '980000', actualAmount: '980000' }],
        other: [{ invoiceNumber: 'HD-K1', amount: '300000', feeName: 'Phí vệ sinh' }],
      },
    })]);
    const table = document.querySelector('table.debit-merge__table') as HTMLElement;
    const hd = (label: string) => within(table).getAllByText(label);
    expect(hd('HD-CS1')).toHaveLength(1);
    expect(within(table).getAllByText('50.000 ₫').length).toBeGreaterThan(0);
    expect(hd('HD-L1')).toHaveLength(1);
    expect(within(table).getAllByText('1.150.000 ₫').length).toBeGreaterThan(0);
    expect(hd('HD-D1')).toHaveLength(1);
    expect(hd('HD-K1')).toHaveLength(1);
    expect(within(table).getAllByText('Phí vệ sinh').length).toBeGreaterThan(0);
  });
});

describe('DebitMergeGrid — money laws', () => {
  // SIL-1081 (K2.120, KB Ch.10 money law) — supersedes the old EMPTY face
  // this suite used to pin: a wire-null money cell ghosts the em-dash '—' on
  // EVERY leaf (never an empty face, never a fabricated 0); a REAL 0 keeps
  // the muted '0 ₫'.
  it('SIL-1081: mọi ô tiền null (thu/tổng/Tổng TC) ghost —, không ô rỗng, không 0 bịa', () => {
    // D3 (SIL-1413 retest 29/11): an all-empty money leaf is not a column any
    // more — the face law pins where every leaf CARRIES a value (lô 101) and
    // the null cells of a sibling lot ghost '—'.
    renderGrid({}, [
      mergeRow({ shipmentId: 101, revenue: { cuoc: '1000', lachHuyen: '1', phuPhi: '2', phatSinh: '3', tong: '1006' }, control: { tongTc: '9', lockStatus: 'OPEN', lockedAt: null } }),
      mergeRow({ shipmentId: 102, billOrBookNumber: 'BL-2' }),
    ]);
    for (const col of ['cuoc', 'lachHuyen', 'phuPhi', 'phatSinh', 'tong', 'tongTc']) {
      const cell = document.querySelector(`tr[data-shipment-id="102"] td[data-col="${col}"]`) as HTMLElement;
      expect(cell.textContent!.trim(), col).toBe('—');
      expect(cell.querySelector('.debit-merge-money__zero'), col).toBeNull();
    }
  });

  it('SIL-1081: cell map lô 1210 — CƯỚC 7.904.000 / LẠCH HUYỆN · PHỤ PHÍ · PHÁT SINH — / TỔNG 7.904.000', () => {
    renderGrid({}, [
      mergeRow({ revenue: { cuoc: '7904000', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '7904000' } }),
      // Carrier lot: one real value per money leaf so the leaf SHOWS and the
      // 1210 cells keep ghosting '—' (D3 — an all-empty leaf is not a column;
      // the '—' face is the missing-data face of a VISIBLE leaf).
      mergeRow({ shipmentId: 102, billOrBookNumber: 'BL-2', revenue: { cuoc: '1', lachHuyen: '1', phuPhi: '1', phatSinh: '1', tong: '4' } }),
    ]);
    const row = document.querySelector('tr[data-shipment-id="101"]')!;
    // SIL-1390 (id 1777, cùng loại SIL-1285): the money face is the house
    // money law — grouped digits + ' ₫' (formatCurrency, empty '—').
    expect(row.querySelector('td[data-col="cuoc"]')!.textContent).toBe('7.904.000 ₫');
    for (const col of ['lachHuyen', 'phuPhi', 'phatSinh']) {
      expect(row.querySelector(`td[data-col="${col}"]`)!.textContent!.trim(), col).toBe('—');
    }
    expect(row.querySelector('td[data-col="tong"]')!.textContent).toBe('7.904.000 ₫');
  });

  it('SIL-1081: 0 thật vẫn định dạng 0 muted (computed zero is a value, không nhầm —)', () => {
    renderGrid({}, [mergeRow({ revenue: { cuoc: '0', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '0' } })]);
    const cuocCell = document.querySelector('td[data-col="cuoc"]')!;
    expect(cuocCell.textContent).toBe('0 ₫');
    expect(cuocCell.querySelector('.debit-merge-money__zero')).toBeTruthy();
  });

  it('SIL-801: known non-zero Tổng TC carries the warn class; settled 0 stays muted; the warn rule sits AFTER the base rule', async () => {
    
    
    renderGrid({}, [
      mergeRow({ shipmentId: 101, billOrBookNumber: 'BL-A', control: { tongTc: '306619500', lockStatus: 'OPEN', lockedAt: null } }),
      mergeRow({ shipmentId: 102, billOrBookNumber: 'BL-B', control: { tongTc: '0', lockStatus: 'OPEN', lockedAt: null } }),
    ]);
    const warn = document.querySelector('td[data-col="tongTc"] .debit-merge-money__warn');
    expect(warn?.textContent).toContain('306.619.500');
    const zeroCell = document.querySelectorAll('td[data-col="tongTc"]')[1]!;
    expect(zeroCell.querySelector('.debit-merge-money__warn')).toBeNull();
    expect(zeroCell.querySelector('.debit-merge-money__zero')).toBeTruthy();

    // The cascade law (QA FAIL 1ae5afcb): the --warn rule must follow the
    // base __value rule in the stylesheet, or the tone silently dies.
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css.indexOf('.debit-merge-money__value {')).toBeGreaterThan(-1);
    expect(css.indexOf('.debit-merge-money__warn')).toBeGreaterThan(css.indexOf('.debit-merge-money__value {'));
    expect(css).toMatch(/\.debit-merge-money__warn\s*\{\s*color: var\(--warning-text\);/);
  });

  it('F-2/SIL-546: the rev-group member shows the merge tag with the full reason as tooltip; the principal shows none', () => {
    renderGrid({}, [
      mergeRow({
        shipmentId: 201, billOrBookNumber: 'BL-P', revGroupId: 'rev-1', revGroupOrder: 1, revGroupMemberCount: 2,
        revenue: { cuoc: '3150000', cuocReason: null, lachHuyen: null, phuPhi: null, phatSinh: null, tong: '3150000' },
      }),
      mergeRow({
        shipmentId: 202, billOrBookNumber: 'BL-M', revGroupId: 'rev-1', revGroupOrder: 2, revGroupMemberCount: 2,
        revenue: { cuoc: '0', cuocReason: 'Ghép cước cùng Bill BL-P', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '0' },
      }),
    ]);
    const memberCell = document.querySelectorAll('tr[data-shipment-id="202"] td[data-col="cuoc"]')[0]!;
    const tag = within(memberCell as HTMLElement).getByText(MERGE_TAG_LABEL);
    expect(tag.getAttribute('title')).toBe('Ghép cước cùng Bill BL-P');
    const principalRow = document.querySelector('tr[data-shipment-id="201"]')!;
    expect(principalRow.querySelector('.debit-merge-money__mergetag')).toBeNull();
  });
});

describe('DebitMergeGrid — containers (SIL-912: mỗi container một dòng riêng)', () => {
  const SIL912_CONTS = [
    { id: 1, containerNumber: 'RTAU4011047', containerType: "20'DC" },
    { id: 2, containerNumber: 'RTAU4011052', containerType: "20'DC" },
    { id: 3, containerNumber: 'MSMU7208543', containerType: "40'HC" },
  ];

  it('renders ONE <tr> per container — a multi-container lot is never merged into one row', () => {
    renderGrid({}, [mergeRow({ billOrBookNumber: 'BL-1', containers: SIL912_CONTS })]);
    // Three containers → three body rows; each cont/contType cell carries
    // exactly ONE value (the audit's R3P-677-R repro: 'RTAU4011047
    // RTAU4011052' merged in one row must never render again).
    const contCells = [...document.querySelectorAll('tbody td[data-col="cont"]')];
    expect(contCells.map((cell) => cell.textContent)).toEqual(['RTAU4011047', 'RTAU4011052', 'MSMU7208543']);
    const typeCells = [...document.querySelectorAll('tbody td[data-col="contType"]')];
    expect(typeCells.map((cell) => cell.textContent)).toEqual(["20'DC", "20'DC", "40'HC"]);
    expect(document.querySelectorAll('tbody tr.debit-merge__row')).toHaveLength(3);
    // The old compression affordances stay dead: no stacked cont lines, no
    // toggle, no child rows.
    expect(document.querySelector('td[data-col="cont"] .debit-merge-cell__line')).toBeNull();
    expect(document.querySelector('.debit-merge__cont-toggle')).toBeNull();
    expect(document.querySelector('tr.debit-merge__child-row')).toBeNull();
  });

  it('a container-less lot still renders exactly one row (cont reads —)', () => {
    renderGrid({}, [mergeRow({ containers: [] })]);
    expect(document.querySelectorAll('tbody tr.debit-merge__row')).toHaveLength(1);
    expect(document.querySelector('td[data-col="cont"]')!.textContent).toBe('—');
    expect(document.querySelector('td[data-col="contType"]')!.textContent).toBe('');
  });

  // SIL-944 (K9.19) — the dedicated 'Thông số' leaf: the LCL label + the
  // 'Ghép cước cùng Bill X' note (SIL-1094, KB §6.3 K6.32) render once per
  // LOT (first container row); FCL
  // rows keep the cell empty. The KB's verbatim face is the Thu/Trả class
  // pair the wire's lclParams carries.
  // SIL-1411 6a (design law 2026-09-29, card 20260928_193): the leaf is a
  // pure-value column — while EVERY loaded lot is FCL the column is a run of
  // empty faces and stays OUT of the board entirely; one lot carrying
  // `lclParams` brings it back by itself, and an explicit Cột-picker choice
  // always wins over the auto default.
  it('Thông số: an LCL lot renders its label + Ghép cước cùng Bill once, an FCL lot an empty cell', () => {
    const first = renderGrid({}, [mergeRow({
      cargoMode: 'LCL',
      lclParams: { label: 'Lẻ · Thu: 5T · Trả: 10T', ghepCungRef: 'BL-9' },
    })]);
    const paramsCell = first.container.querySelector('tbody td[data-col="thongSo"]')!;
    expect(paramsCell.textContent).toContain('Lẻ · Thu: 5T · Trả: 10T');
    expect(paramsCell.textContent).toContain('Ghép cước cùng Bill BL-9');
    first.unmount();

    // A 2-cont LCL lot: the note renders on the FIRST row only.
    const second = renderGrid({}, [mergeRow({
      containers: SIL912_CONTS.slice(0, 2),
      cargoMode: 'LCL',
      lclParams: { label: 'Lẻ · Thu: CONT20.LIGHT', ghepCungRef: null },
    })]);
    const paramsCells = [...second.container.querySelectorAll('tbody td[data-col="thongSo"]')];
    expect(paramsCells).toHaveLength(2);
    expect(paramsCells[0].textContent).toContain('Lẻ · Thu: CONT20.LIGHT');
    expect(paramsCells[0].textContent).not.toContain('Ghép cước cùng Bill');
    expect(paramsCells[1].textContent!.trim()).toBe('');
    second.unmount();

    // Mixed board — the column stands because ONE lot carries the field; the
    // FCL lot's cell stays EMPTY (absence is not data), never a fabricated
    // dash-row.
    const mixed = renderGrid({}, [
      mergeRow({ shipmentId: 101, cargoMode: 'FCL' }),
      mergeRow({ shipmentId: 102, code: 'SHP-26-0002', billOrBookNumber: 'BL-2', cargoMode: 'LCL', lclParams: { label: 'Lẻ · Thu: 5T', ghepCungRef: null } }),
    ]);
    const fclCell = mixed.container.querySelector('tr[data-shipment-id="101"] td[data-col="thongSo"]')!;
    expect(fclCell.textContent!.trim()).toBe('');
    mixed.unmount();

    // FCL-only board (no lclParams on the wire) → the column is not a column:
    // no header, no cells at all — never an empty track.
    const third = renderGrid({}, [mergeRow({ cargoMode: 'FCL' })]);
    expect(third.container.querySelector('thead th[data-col="thongSo"]')).toBeNull();
    expect(third.container.querySelector('tbody td[data-col="thongSo"]')).toBeNull();
  });

  it('Thông số returns by itself the moment one row carries lclParams (no picker action)', () => {
    function Harness() {
      const [rows, setRows] = useState<DebitMergeItem[]>([mergeRow({ cargoMode: 'FCL' })]);
      return (
        <>
          <button type="button" onClick={() => setRows((current) => [...current, mergeRow({ shipmentId: 102, code: 'SHP-26-0002', billOrBookNumber: 'BL-2', cargoMode: 'LCL', lclParams: { label: 'Lẻ · Thu: 5T', ghepCungRef: null } })])}>nạp lô lẻ</button>
          <DebitMergeGrid
            rows={rows}
            storageKey="debit-merge-test-cols"
            selection={new Set<number>()}
            onSelectionChange={vi.fn()}
            canLock
            canChooseDebit
            onLockSelected={vi.fn()}
            onChooseDebit={vi.fn()}
          />
        </>
      );
    }
    render(<Harness />);
    expect(document.querySelector('thead th[data-col="thongSo"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'nạp lô lẻ' }));
    expect(document.querySelector('thead th[data-col="thongSo"]')).toBeTruthy();
    expect(document.querySelector('tr[data-shipment-id="102"] td[data-col="thongSo"]')!.textContent).toContain('Lẻ · Thu: 5T');
  });

  it('Thông số: an all-empty column hides even against a stored SHOW choice (D3 — absence is not data)', () => {
    // Picking the column ON no longer resurrects an empty track: the SIL-1413
    // register law ("ẩn cột all-empty") governs emptiness DATA-first, and the
    // choice rules again the moment one lot carries the field.
    const view = renderGrid({}, [mergeRow({ cargoMode: 'FCL' })]);
    expect(document.querySelector('thead th[data-col="thongSo"]')).toBeNull();
    fireEvent.click(document.querySelector('button.column-picker__trigger')!);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Thông số' }));
    expect(document.querySelector('thead th[data-col="thongSo"]')).toBeNull();
    view.unmount();
    // …and a choice that HIDES it stays hidden even when a lot carries the
    // field (the stored hide outlives the mount and beats the data return).
    localStorage.setItem('debit-merge-test-cols', JSON.stringify(['thongSo']));
    renderGrid({}, [mergeRow({ cargoMode: 'LCL', lclParams: { label: 'Lẻ · Thu: 5T', ghepCungRef: null } })]);
    expect(document.querySelector('thead th[data-col="thongSo"]')).toBeNull();
  });

  it('money law: lot-level money renders ONCE per lot — continuation rows keep EMPTY cells, never a fabricated 0', () => {
    renderGrid({}, [mergeRow({
      containers: SIL912_CONTS.slice(0, 2),
      revenue: { cuoc: '1000', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '1000' },
      control: { tongTc: '5000', lockStatus: 'OPEN', lockedAt: null },
    })]);
    const cuocCells = document.querySelectorAll('tbody td[data-col="cuoc"]');
    expect(cuocCells).toHaveLength(2);
    expect(cuocCells[0].textContent).toContain('1.000');
    expect(cuocCells[1].textContent!.trim()).toBe('');
    expect(cuocCells[1].querySelector('.debit-merge-money__zero')).toBeNull();
    const tongTcCells = document.querySelectorAll('tbody td[data-col="tongTc"]');
    expect(tongTcCells[0].textContent).toContain('5.000');
    expect(tongTcCells[1].textContent!.trim()).toBe('');
  });

  it('totals foot stays LOT-level: a split lot is summed once, never doubled', () => {
    renderGrid({}, [
      mergeRow({
        shipmentId: 1, billOrBookNumber: 'BL-A', containers: SIL912_CONTS.slice(0, 2),
        revenue: { cuoc: '1000', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '1000' },
        control: { tongTc: '5000', lockStatus: 'OPEN', lockedAt: null },
      }),
      mergeRow({
        shipmentId: 2, billOrBookNumber: 'BL-B',
        containers: [SIL912_CONTS[2]!],
        revenue: { cuoc: '250000', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '250000' },
        control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null },
      }),
    ]);
    const foot = (key: string) => document.querySelector(`tfoot td[data-col="${key}"]`)!;
    // 1.000 (lot A, counted ONCE despite its two container rows) + 250.000.
    expect(foot('cuoc').textContent).toBe('251.000 ₫');
    expect(foot('tongTc').textContent).toBe('5.000 ₫');
    // The visible money column agrees with the foot: only ONE rendered cước
    // value per lot (lot A's continuation row is empty).
    expect([...document.querySelectorAll('tbody td[data-col="cuoc"]')]
      .filter((cell) => cell.textContent!.trim() !== '')).toHaveLength(2);
  });

  it('pick checkboxes stay lot-bound across a lot’s container rows — one tap flips them all', () => {
    function Harness() {
      const [selection, setSelection] = useState<ReadonlySet<number>>(new Set());
      return (
        <DebitMergeGrid
          rows={[mergeRow({ shipmentId: 101, billOrBookNumber: 'BL-1', containers: SIL912_CONTS.slice(0, 2) })]}
          storageKey="debit-merge-sil912-pick"
          selection={selection}
          onSelectionChange={(id, next) => setSelection((current) => {
            const set = new Set(current);
            if (next) set.add(id);
            else set.delete(id);
            return set;
          })}
          canLock
          canChooseDebit
          onLockSelected={vi.fn()}
          onChooseDebit={vi.fn()}
        />
      );
    }
    render(<Harness />);
    const boxes = screen.getAllByRole('checkbox', { name: 'Chọn lô BL-1' }) as HTMLInputElement[];
    expect(boxes).toHaveLength(2);
    fireEvent.click(boxes[1]!);
    for (const box of boxes) expect(box.checked).toBe(true);
    fireEvent.click(boxes[0]!);
    for (const box of boxes) expect(box.checked).toBe(false);
  });

  it('SHP-* never renders: the lot cell is the Bill/Booking, missing one falls back to #id', () => {
    renderGrid({}, [
      mergeRow({ shipmentId: 101, billOrBookNumber: 'BL-1', code: 'SHP-26-0001' }),
      mergeRow({ shipmentId: 102, billOrBookNumber: null, code: 'SHP-26-0002' }),
    ]);
    const firstLot = document.querySelector('tr[data-shipment-id="101"] td[data-col="lot"]')!;
    expect(firstLot.textContent).toBe('BL-1');
    const secondLot = document.querySelector('tr[data-shipment-id="102"] td[data-col="lot"]')!;
    expect(secondLot.textContent).toBe('#102');
    expect(document.body.textContent).not.toContain('SHP-26-0001');
    expect(document.body.textContent).not.toContain('SHP-26-0002');
  });

  it('group-5 money law: Phí GN/PS OP TC render ONE line per fee of the family (SIL-896 r11), Thực thu stays the summed cell', () => {
    // D3 (SIL-1413 retest 29/11): the PS family's faces pin on the lot that
    // carries NO ps fee while a sibling lot carries the family (an all-empty
    // leaf is not a column — the empty/ghost faces are the faces of a VISIBLE
    // leaf).
    renderGrid({}, [
      mergeRow({
        shipmentId: 101,
        noInvoice: {
          gnFee: '650000', gnPaid: '450000', psFee: null, psPaid: null,
          fees: [
            { name: 'Làm hàng luồng xanh', amount: '450000', side: 'gn' },
            { name: 'Chọn vỏ', amount: '200000', side: 'gn' },
          ],
        },
      }),
      mergeRow({
        shipmentId: 102, billOrBookNumber: 'BL-2',
        noInvoice: {
          gnFee: null, gnPaid: null, psFee: '100000', psPaid: '50000',
          fees: [{ name: 'Đóng hàng', amount: '50000', side: 'ps' }],
        },
      }),
    ]);
    const row = document.querySelector('tr[data-shipment-id="101"]')!;
    const gnCell = row.querySelector('td[data-col="gnFee"]')!;
    const gnLines = gnCell.querySelectorAll('.debit-merge-cell__line');
    expect(gnLines).toHaveLength(2);
    expect(gnLines[0]).toHaveTextContent('450.000');
    expect(gnLines[1]).toHaveTextContent('200.000');
    expect(row.querySelector('td[data-col="gnPaid"]')!.textContent).toContain('450.000');
    // SIL-1081 — wire-null Ps Thực-thu (MoneyCell) ghosts '—'; the Ps FEE
    // column is a fee stack (SIL-896 r11): no fees of the family on THIS lot
    // → the empty cell face stays (no line to name, not a money value).
    expect(row.querySelector('td[data-col="psFee"]')!.textContent!.trim()).toBe('');
    expect(row.querySelector('td[data-col="psPaid"]')!.textContent!.trim()).toBe('—');
    expect(row.querySelector('td[data-col="noInvTenPhi"]')!).toHaveTextContent('Làm hàng luồng xanh');
  });

  it('SIL-896 round 11: the two pending fees render as SEPARATE red money lines 450.000₫ / 50.000₫ — no 500.000₫ aggregate — with their catalog names', () => {
    // QA repro (lot MATS7539769000, build 2530c955): the aggregated
    // 500.000₫ cell + empty TÊN PHÍ failed round 10 — each fee must show
    // its own amount line, positionally paired with the named lines.
    renderGrid({}, [mergeRow({
      noInvoice: {
        gnFee: '500000', gnPaid: null, psFee: null, psPaid: null, gnFeePending: true,
        fees: [
          { name: 'Hải quan luồng xanh', amount: '450000', side: 'gn', pending: true },
          { name: 'Chọn vỏ', amount: '50000', side: 'gn', pending: true },
        ],
      },
    })]);
    const moneyCell = document.querySelector('td[data-col="gnFee"]')!;
    const moneyLines = moneyCell.querySelectorAll('.debit-merge-cell__line');
    expect(moneyLines).toHaveLength(2);
    expect(moneyLines[0]).toHaveTextContent('450.000');
    expect(moneyLines[1]).toHaveTextContent('50.000');
    expect(moneyCell.textContent).not.toContain('500.000');
    for (const line of moneyLines) {
      expect(line.className).toContain('debit-merge-cell__line--pending');
      expect(line.getAttribute('title')).toBe(PENDING_FEE_TIP);
    }
    const nameCell = document.querySelector('td[data-col="noInvTenPhi"]')!;
    const lines = nameCell.querySelectorAll('.debit-merge-cell__line');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveTextContent('Hải quan luồng xanh');
    expect(lines[1]).toHaveTextContent('Chọn vỏ');
    for (const line of lines) {
      expect(line.className).toContain('debit-merge-cell__line--pending');
      expect(line.getAttribute('title')).toBe(PENDING_FEE_TIP);
    }
  });
});

describe('DebitMergeGrid — toolbar: pagination, column picker, actions', () => {
  it('paginates client-side; page sizes are exactly [20, 50]', () => {
    const rows = Array.from({ length: 45 }, (_, index) => mergeRow({ shipmentId: index + 1, billOrBookNumber: `BL-${index + 1}` }));
    renderGrid({}, rows);
    const body = document.querySelectorAll('tbody tr.debit-merge__row');
    expect(body).toHaveLength(20);
    // The rows-per-page choices are exactly [20, 50] (the ticket's set).
    expect(DEBIT_MERGE_PAGE_SIZES).toEqual([20, 50]);
    // The shared Pagination controls render below the table.
    expect(document.querySelector('.ds-pagination')).toBeTruthy();
  });

  it('hosts the column picker and hides a chosen leaf column via the persisted choice', () => {
    const view = renderGrid();
    // The picker hosts the show/hide control (card 20260928_193 mechanism);
    // its exact chrome differs by filter-bar mode, the caption is constant.
    expect(screen.getByText('Cột hiển thị')).toBeTruthy();
    view.unmount();
    // Hide via the persisted-choice path the hook reads on MOUNT (storage,
    // not the URL — the hook's own law).
    localStorage.setItem('debit-merge-test-cols', JSON.stringify(['factory']));
    render(
      <DebitMergeGrid
        rows={[mergeRow()]}
        storageKey="debit-merge-test-cols"
        selection={new Set<number>()}
        onSelectionChange={vi.fn()}
        canLock
        canChooseDebit
        onLockSelected={vi.fn()}
        onChooseDebit={vi.fn()}
      />,
    );
    expect(document.querySelector('th[data-col="factory"]')).toBeNull();
    expect(document.querySelector('th[data-col="route"]')).not.toBeNull();
  });

  it('Khóa lô / Chọn Debit disable with reasons: no permission, no pick, incomplete costs', () => {
    const onLockSelected = vi.fn();
    const onChooseDebit = vi.fn();
    const openRow = mergeRow({ shipmentId: 101, control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null } });
    const lockedRow = mergeRow({ shipmentId: 101, control: { tongTc: '100', lockStatus: 'LOCKED', lockedAt: '2026-11-18T00:00:00.000Z' } });
    const props: Partial<DebitMergeGridProps> = {
      selection: new Set<number>([101]),
      onLockSelected,
      onChooseDebit,
      canLock: false,
      canChooseDebit: false,
    };
    const view = renderGrid(props, [openRow]);
    const rerenderGrid = (next: Partial<DebitMergeGridProps>, rows: DebitMergeItem[]) => view.rerender(
      <DebitMergeGrid
        rows={rows}
        storageKey="debit-merge-test-cols"
        selection={new Set<number>()}
        onSelectionChange={vi.fn()}
        canLock
        canChooseDebit
        onLockSelected={vi.fn()}
        onChooseDebit={vi.fn()}
        {...next}
      />,
    );
    const lock = document.querySelector('button.debit-merge__action:not(.debit-merge__action--primary)') as HTMLButtonElement;
    const choose = document.querySelector('button.debit-merge__action--primary') as HTMLButtonElement;
    // The DisabledActionTip law: aria-disabled + aria-describedby reason.
    expect(lock.getAttribute('aria-disabled')).toBe('true');
    expect(lock.getAttribute('aria-describedby')).toBe('debit-merge-lock-disabled-reason');
    expect(document.getElementById('debit-merge-lock-disabled-reason')?.textContent).toContain('Cần quyền khóa lô hàng.');
    expect(choose.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById('debit-merge-choose-disabled-reason')?.textContent).toContain('Tài khoản không có quyền chọn Debit.');

    // With permissions but an OPEN pick: Chọn Debit names the completeness law.
    rerenderGrid({ selection: new Set<number>([101]), onLockSelected, onChooseDebit, canLock: true, canChooseDebit: true }, [openRow]);
    expect(document.getElementById('debit-merge-choose-disabled-reason')?.textContent).toContain('đã khóa');
    expect(document.getElementById('debit-merge-lock-disabled-reason')).toBeNull();

    // A LOCKED pick arms Chọn Debit; Khóa lô is replaced by the read-only
    // Đã khóa face (24/11, mục 11 — the unwired slot has no lock reason tip).
    rerenderGrid({ selection: new Set<number>([101]), onLockSelected, onChooseDebit, canLock: true, canChooseDebit: true }, [lockedRow]);
    fireEvent.click(document.querySelector('button.debit-merge__action--primary')!);
    expect(onChooseDebit).toHaveBeenCalledTimes(1);
    expect(document.getElementById('debit-merge-lock-disabled-reason')).toBeNull();
    expect(document.querySelector<HTMLElement>('.debit-merge__action--locked-state')?.textContent).toBe('Đã khóa');
  });

  it('NV phụ trách column only renders when the page asks (team mode)', () => {
    const { rerender } = renderGrid({ showCreator: false }, [mergeRow({ creatorName: 'Lê Văn Tài', creatorCode: 'NV001' })]);
    expect(document.querySelector('th[data-col="creator"]')).toBeNull();
    rerender(
      <DebitMergeGrid
        rows={[mergeRow({ creatorName: 'Lê Văn Tài', creatorCode: 'NV001' })]}
        storageKey="debit-merge-test-cols"
        showCreator
        selection={new Set<number>()}
        onSelectionChange={vi.fn()}
        canLock
        canChooseDebit
        onLockSelected={vi.fn()}
        onChooseDebit={vi.fn()}
      />,
    );
    const table = document.querySelector('table.debit-merge__table') as HTMLElement;
    expect(within(table).getAllByText('NV phụ trách').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Lê Văn Tài').length).toBeGreaterThan(0);
  });

  it('the totals foot EQUALS the rendered page money cells; an empty page hides its leaves (redesign 23/10 + u14 AC-4)', () => {
    // D3 retest 30/11 (#13100): the empty-column law answers for the
    // RENDERED page (column-visibility doc: "every rendered cell is
    // empty"). The pin rides a 21-row board whose Lạch Huyện carrier sits
    // on page 2 — page 1 carries NO value, so the leaf hides there (the
    // old pin kept it VISIBLE off page-2 data — exactly the "all-empty
    // columns still shown" defect QA measured across pages 1–2).
    const carriers = Array.from({ length: 18 }, (_, index) => mergeRow({
      shipmentId: 10 + index,
      billOrBookNumber: `BL-P${index}`,
    }));
    const pageTwoCarrier = mergeRow({
      shipmentId: 99,
      billOrBookNumber: 'BL-P18',
      revenue: { cuoc: null, lachHuyen: '1', phuPhi: null, phatSinh: null, tong: null },
    });
    const first = renderGrid({}, [
      mergeRow({ shipmentId: 1, revenue: { cuoc: '1000', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '1000' }, control: { tongTc: '250000', lockStatus: 'OPEN', lockedAt: null } }),
      mergeRow({ shipmentId: 2, billOrBookNumber: 'BL-2', revenue: { cuoc: '250000', lachHuyen: null, phuPhi: null, phatSinh: null, tong: null }, control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null } }),
      ...carriers,
      pageTwoCarrier,
    ]);
    const foot = (key: string) => document.querySelector(`tfoot td[data-col="${key}"]`)!;
    expect(foot('cuoc').textContent).toBe('251.000 ₫');
    // No Lạch Huyện value on page 1 → the leaf is not a column here (D3),
    // and the foot never grows a '—' cell for a hidden leaf.
    expect(document.querySelector('th[data-col="lachHuyen"]'), 'lachHuyen hides on the empty rendered page').toBeNull();
    expect(document.querySelector('tfoot td[data-col="lachHuyen"]')).toBeNull();
    // Tổng ignores the null (knowns-sum) and still shows 1.000 from row 1.
    expect(foot('tong').textContent).toBe('1.000 ₫');
    expect(foot('tongTc').textContent).toBe('250.000 ₫');
    // Amber on the known non-zero Tổng TC sum only.
    expect(foot('tongTc').classList.contains('debit-merge__totals-cell--warn')).toBe(true);
    first.unmount();
    // The all-empty board: the participating money leaves are not columns any
    // more (D3 "ẩn cột all-empty") and the foot never grows '—' cells for
    // them; the exempt totals foots '—'.
    renderGrid({}, [mergeRow({ shipmentId: 3 })]);
    for (const key of ['tong', 'tongTc']) {
      expect(document.querySelector(`tfoot td[data-col="${key}"]`)!.textContent).toBe('—');
    }
    for (const key of ['cuoc', 'lachHuyen', 'phuPhi', 'phatSinh']) {
      expect(document.querySelector(`tfoot td[data-col="${key}"]`), key).toBeNull();
    }
  });
});

describe('SIL-883 — chi phí đỏ/đen tức thời + hard-block', () => {
  const pendingFee = { invoiceNumber: '360402', amount: '7603200', pending: true };
  const approvedFee = { invoiceNumber: '360403', amount: '1200000' };
  const PENDING_TIP = 'Chờ kế toán duyệt chi phí';

  const reasonFor = (tipId: string): string | null =>
    document.getElementById(`${tipId}-disabled-reason`)?.textContent ?? null;

  it('renders a saved-but-unapproved fee line red with the duyệt tooltip, approved lines black', () => {
    renderGrid({}, [mergeRow({ chiHo: { csht: [pendingFee, approvedFee], lift: [], drop: [], other: [] } })]);
    // the pending fee renders TWICE (Số HĐ + Tiền stack lines) — both red+tipped
    const pending = screen.getAllByTitle(PENDING_TIP);
    expect(pending).toHaveLength(2);
    for (const line of pending) expect(line.className).toContain('debit-merge-cell__line--pending');
    expect(pending.map((line) => line.textContent).join(' ')).toContain('7.603.200');
    // the approved sibling carries neither the class nor the tooltip
    const approved = screen.getByText('1.200.000 ₫');
    expect(approved.className).not.toContain('debit-merge-cell__line--pending');
    expect(approved.getAttribute('title')).toBeNull();
  });

  it('paints pending no-invoice fee lines red with the duyệt tooltip; a family with no fee lines renders the empty money cell', () => {
    // D3 (SIL-1413 retest 29/11): the empty-family face pins on a board where
    // the PS family SHOWS (a sibling lot carries a ps fee) — an all-empty
    // family leaf is not a column any more.
    renderGrid({}, [
      mergeRow({ shipmentId: 101, noInvoice: { gnFee: '200000', gnPaid: null, psFee: null, psPaid: null, gnFeePending: true, fees: [{ name: 'Cước bốc xe', amount: '200000', side: 'gn', pending: true }] } }),
      mergeRow({ shipmentId: 102, billOrBookNumber: 'BL-2', noInvoice: { gnFee: null, gnPaid: null, psFee: '50000', psPaid: null, fees: [{ name: 'Đóng hàng', amount: '50000', side: 'ps' }] } }),
    ]);
    const row = document.querySelector('tr[data-shipment-id="101"]')!;
    const line = row.querySelector('td[data-col="gnFee"] .debit-merge-cell__line');
    expect(line).toBeTruthy();
    expect(line!.className).toContain('debit-merge-cell__line--pending');
    expect(line!.getAttribute('title')).toBe(PENDING_TIP);
    expect(line!.textContent).toBe('200.000 ₫');
    const psCell = row.querySelector('td[data-col="psFee"]')!;
    expect(psCell.querySelector('.debit-merge-cell__line')).toBeNull();
    expect(psCell.querySelector('.debit-merge-money')).toBeTruthy();
  });

  it('hard-blocks Khóa lô / Chọn Debit / Xuất Debit Note while a selected lot carries pending fees', () => {
    const rows = [
      mergeRow({ shipmentId: 1 }),
      mergeRow({ shipmentId: 2, billOrBookNumber: 'BL-77', control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null, pendingFeeCount: 3 } }),
    ];
    renderGrid({ canExportDebitNote: true, onExportDebitNote: vi.fn(), selection: new Set([1, 2]) }, rows);
    expect(reasonFor('debit-merge-lock')).toBe('Không thể khóa lô: Lô BL-77 còn 3 khoản chi phí chưa được Kế toán duyệt.');
    expect(reasonFor('debit-merge-choose')).toBe('Không thể chọn Debit: Lô BL-77 còn 3 khoản chi phí chưa được Kế toán duyệt.');
    expect(reasonFor('debit-merge-export')).toBe('Không thể xuất Debit Note: Lô BL-77 còn 3 khoản chi phí chưa được Kế toán duyệt.');
  });

  it('unblocks the money chain the moment the pending count reaches 0 (duyệt/từ chối landed)', () => {
    const onLockSelected = vi.fn();
    const rows = [
      mergeRow({ shipmentId: 1, control: { tongTc: null, lockStatus: 'OPEN', lockedAt: null, pendingFeeCount: 0 } }),
    ];
    renderGrid({ canExportDebitNote: true, onExportDebitNote: vi.fn(), selection: new Set([1]), onLockSelected }, rows);
    // The bulk bar duplicates the action; the toolbar copy renders first.
    fireEvent.click(screen.getAllByRole('button', { name: 'Khóa lô' })[0]!);
    expect(onLockSelected).toHaveBeenCalledWith([1]);
    expect(reasonFor('debit-merge-lock')).toBeNull();
  });

  it('docks the sticky zone: group 1+2 cells carry data-sticky with measured offsets, the last one the separator', () => {
    // The fixture carries lclParams so 'Thông số' renders (SIL-1411 6a: the
    // column auto-hides on an FCL-only board) — the geometry pins are about
    // the dock, not the column's presence.
    renderGrid({}, [mergeRow({ cargoMode: 'LCL', lclParams: { label: 'Lẻ · Thu: 5T', ghepCungRef: null } })]);
    const first = document.querySelector<HTMLElement>('thead th[data-col="ngay"]');
    expect(first).toBeTruthy();
    expect(first!.hasAttribute('data-sticky')).toBe(true);
    expect(first!.style.left).toBe('0px');
    const contType = document.querySelector<HTMLElement>('thead th[data-col="contType"]');
    expect(contType!.hasAttribute('data-sticky')).toBe(true);
    const last = document.querySelector('thead th[data-sticky-last]');
    expect(last).toBeTruthy();
    // SIL-944 (K9.19): the 'Thông số' leaf joins group 2, so the zone edge
    // (the data-sticky-last separator) moved from contType to it.
    expect(last!.getAttribute('data-col')).toBe('thongSo');
    // body cells dock too
    const bodyCell = document.querySelector<HTMLElement>('tbody td[data-col="contType"][data-sticky]');
    expect(bodyCell).toBeTruthy();
  });
});

describe('CR-010.1 — SIL-897 sticky hardening + SIL-900 dropdown picker + SIL-901 pick column', () => {
  it('SIL-901: the pick checkbox is the FIRST leaf, sticky-docked; Trạng thái keeps the lock chip only', () => {
    const onSelectionChange = vi.fn();
    renderGrid({ selection: new Set<number>(), onSelectionChange }, [mergeRow({ shipmentId: 101, billOrBookNumber: 'BL-1' })]);
    const leafHeaders = [...document.querySelectorAll<HTMLElement>('thead tr:last-child th')].map((th) => th.getAttribute('data-col'));
    expect(leafHeaders[0]).toBe('pick');
    const pickTh = document.querySelector<HTMLElement>('thead th[data-col="pick"]');
    expect(pickTh!.hasAttribute('data-sticky')).toBe(true);
    expect(pickTh!.style.left).toBe('0px');
    // The checkbox rides the first BODY cell and keeps the lot-level aria label.
    const pickCell = document.querySelector<HTMLElement>('tbody td[data-col="pick"]');
    expect(pickCell!.hasAttribute('data-sticky')).toBe(true);
    const checkbox = pickCell!.querySelector('input[type="checkbox"]');
    expect(checkbox).toBeTruthy();
    expect(checkbox!.getAttribute('aria-label')).toBe('Chọn lô BL-1');
    // Trạng thái is chip-only: no checkbox left at the far right.
    const statusCell = document.querySelector<HTMLElement>('tbody td[data-col="trangThai"]');
    expect(statusCell!.querySelector('input[type="checkbox"]')).toBeNull();
    expect(statusCell!.textContent).toContain('Mở');
    // Selection still drives the money actions through the same callback.
    fireEvent.click(checkbox!);
    expect(onSelectionChange).toHaveBeenCalledWith(101, true);
  });

  it('SIL-901 QA round: the pick header carries the page select-all «Tất cả» — picks/clears the page and re-syncs from row picks', () => {
    // A stateful harness mirrors the pages' Set selection so the header's
    // checked/indeterminate sync is proven end-to-end, not via a spy.
    function Harness() {
      const [selection, setSelection] = useState<ReadonlySet<number>>(new Set());
      const rows = [
        mergeRow({ shipmentId: 1, billOrBookNumber: 'BL-1' }),
        mergeRow({ shipmentId: 2, billOrBookNumber: 'BL-2' }),
      ];
      return (
        <DebitMergeGrid
          rows={rows}
          storageKey="debit-merge-select-all"
          selection={selection}
          onSelectionChange={(id, next) => setSelection((current) => {
            const set = new Set(current);
            if (next) set.add(id);
            else set.delete(id);
            return set;
          })}
          canLock
          canChooseDebit
          onLockSelected={vi.fn()}
          onChooseDebit={vi.fn()}
        />
      );
    }
    render(<Harness />);
    const headerBox = screen.getByRole('checkbox', { name: 'Tất cả' }) as HTMLInputElement;
    expect(headerBox.checked).toBe(false);
    expect(headerBox.indeterminate).toBe(false);
    // ONE tap picks every row of the current page.
    fireEvent.click(headerBox);
    expect(headerBox.checked).toBe(true);
    for (const label of ['Chọn lô BL-1', 'Chọn lô BL-2']) {
      expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(true);
    }
    // Clearing ONE row re-syncs the header to the indeterminate dash…
    fireEvent.click(screen.getByLabelText('Chọn lô BL-1'));
    expect(headerBox.checked).toBe(false);
    expect(headerBox.indeterminate).toBe(true);
    // …and restoring it returns the header to fully checked.
    fireEvent.click(screen.getByLabelText('Chọn lô BL-1'));
    expect(headerBox.checked).toBe(true);
    expect(headerBox.indeterminate).toBe(false);
    // The second tap clears the whole page.
    fireEvent.click(headerBox);
    expect(headerBox.checked).toBe(false);
    for (const label of ['Chọn lô BL-1', 'Chọn lô BL-2']) {
      expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(false);
    }
  });

  it('SIL-901: select-all covers exactly the CURRENT page — page 2 rows stay untouched until their own tap', () => {
    const onSelectionChange = vi.fn();
    const rows = Array.from({ length: DEBIT_MERGE_PAGE_SIZES[0] + 1 }, (_, index) => mergeRow({ shipmentId: index + 1, billOrBookNumber: `BL-${index + 1}` }));
    renderGrid({ onSelectionChange }, rows);
    const headerBox = screen.getByRole('checkbox', { name: 'Tất cả' });
    fireEvent.click(headerBox);
    const picked = onSelectionChange.mock.calls.filter(([, next]) => next === true).map(([id]) => id);
    expect(picked).toEqual(Array.from({ length: DEBIT_MERGE_PAGE_SIZES[0] }, (_, index) => index + 1));
    expect(onSelectionChange).not.toHaveBeenCalledWith(DEBIT_MERGE_PAGE_SIZES[0] + 1, true);
  });

  it('SIL-900: the toolbar hosts ONE dropdown trigger, never the raw checkbox panel', () => {
    renderGrid();
    const trigger = document.querySelector('button.column-picker__trigger');
    expect(trigger).toBeTruthy();
    expect(trigger!.getAttribute('aria-haspopup')).toBe('dialog');
    expect(trigger!.textContent).toContain('Cột hiển thị');
    // The 26-checkbox block is closed until the trigger opens it.
    expect(document.querySelector('.column-picker__options')).toBeNull();
  });

  it('AUI-04 (audit 2026-11-27): picker labels disambiguate the repeated Số HĐ/Tiền leaves and the Thực thu twins', () => {
    renderGrid({}, [mergeRow(FULL_BOARD_OVER)]);
    fireEvent.click(document.querySelector('button.column-picker__trigger')!);
    // Group 4 leaves carry their fee-family qualifier; group 5's Thực thu
    // twins name their Ops side instead of two identical bare labels.
    expect(screen.getByText('CSHT · Số HĐ')).toBeTruthy();
    expect(screen.getByText('Nâng/Lưu kho · Tiền')).toBeTruthy();
    expect(screen.getByText('Hạ/Bốc xếp · Thực chi')).toBeTruthy();
    expect(screen.getByText('Phí khác · Số tiền')).toBeTruthy();
    // The renamed twins appear TWICE — picker option + grid leaf header.
    expect(screen.getAllByText('Thực thu (GN OP TC)')).toHaveLength(2);
    expect(screen.getAllByText('Thực thu (PS OP TC)')).toHaveLength(2);
    // AUI-04 retest (28/11): the middle subs row is GONE — the fee qualifier
    // rides each group-4 leaf header as a stacked line instead.
    expect(document.querySelector('.debit-merge__subs-row')).toBeNull();
    expect(document.querySelector('th[data-col="cshtHd"] .debit-merge__head-qual')!.textContent).toBe('CSHT');
    expect(document.querySelector('th[data-col="cshtTien"] .debit-merge__head-qual')!.textContent).toBe('CSHT');
    // The grid keeps the SHORT leaf header with its stacked qualifier; the
    // 'Thực thu' twins are the only grid-visible rename.
    expect(document.querySelector('th[data-col="cshtHd"]')!.textContent).toContain('Số HĐ');
    expect(document.querySelector('th[data-col="gnPaid"]')!.textContent).toContain('Thực thu (GN OP TC)');
  });

  it('SIL-1178: NO two picker options share a label — every repeated leaf is told apart by its fee group', () => {
    // The ticket's own reading of the panel: 'Số HĐ' appeared three times and
    // 'Tiền' three times, so the operator could not tell the leaves apart.
    // The list is now unique BY CONSTRUCTION (the group-4 leaves carry their
    // fee-family prefix, the group-5 twins name their Ops side), so the
    // uniqueness is pinned here instead of a list of expected strings.
    renderGrid();
    fireEvent.click(document.querySelector('button.column-picker__trigger')!);
    const labels = [...document.querySelectorAll('.column-picker__option-label')]
      .map((el) => el.textContent?.trim() ?? '');
    expect(labels.length).toBeGreaterThan(20);
    expect(new Set(labels).size).toBe(labels.length);
    // The three 'Số HĐ' leaves and the three 'Tiền' leaves each name their
    // fee family; a bare 'Số HĐ'/'Tiền' no longer exists in the list.
    expect(labels.filter((label) => label === 'Số HĐ')).toHaveLength(0);
    expect(labels.filter((label) => label === 'Tiền')).toHaveLength(0);
    expect(labels.filter((label) => label.endsWith('· Số HĐ'))).toHaveLength(4);
    expect(labels.filter((label) => label.endsWith('· Tiền'))).toHaveLength(3);
  });

  it('SIL-897: offsets are width sums re-measured on every commit, and every sticky cell carries an explicit opaque z', () => {
    // TSX law: the measure reads WIDTHS (scroll-invariant), not viewport
    // deltas; the effect is dep-free so no commit can render stale docks.
    const tsx = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.tsx'), 'utf8');
    expect(tsx).toMatch(/acc \+= cell\.getBoundingClientRect\(\)\.width;/);
    expect(tsx).not.toMatch(/getBoundingClientRect\(\)\.left - tableLeft/);
    expect(tsx).toMatch(/useLayoutEffect\(\(\) => \{[\s\S]*?observer\?\.observe\(table\);[\s\S]*?\n {2}\}\);/);
    // CSS law: explicit z per layer, left cluster above its row peers, all
    // docks opaque — a transparent or z-tied dock lets scrolled money and
    // group headers bleed through.
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const zOf = (selector: string): string | null => {
      const rule = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? null;
      return rule?.match(/z-index:\s*(\d+)/)?.[1] ?? null;
    };
    expect(zOf('.debit-merge__table [data-sticky]')).toBe('1');
    expect(zOf('.debit-merge__table thead tr:last-child th')).toBe('3');
    expect(zOf('.debit-merge__table thead tr:last-child th[data-sticky]')).toBe('4');
    expect(zOf('.debit-merge__groups-row th')).toBe('5');
    expect(zOf('.debit-merge__table thead .debit-merge__groups-row th[data-sticky]')).toBe('6');
    expect(zOf('.debit-merge__table tfoot td[data-sticky]')).toBe('2');
    // AUI-04 retest (28/11): no subs-band z rules remain in the sheet.
    expect(css).not.toMatch(/debit-merge__subs-row/);
    expect(css).not.toMatch(/debit-merge__sub--blank/);
    // Opaque docks.
    expect(css).toMatch(/\.debit-merge__table \[data-sticky\] \{[^}]*background: var\(--surface, #ffffff\)/);
  });

  it('SIL-897 r9: the vertical pins are measured row heights, never hardcoded px', () => {
    // QA round 8: the rows render 28/29/28px while the old CSS pinned the
    // sub band at 31px and the leaf band at 60px — every vertically-pinned
    // pane ran a 3px slit between the group band and the sub band with
    // scrolled body rows bleeding through, and sub labels read as sunk into
    // the column band ('PHÍ KHÁC đè lên vùng row column-header').
    // AUI-04 retest (28/11): the thead is TWO rows (groups → leaf) since the
    // subs row left — the leaf pins one measured groups-row height down.
    const tsx = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.tsx'), 'utf8');
    expect(tsx).toMatch(/--debit-merge-leaf-top/);
    expect(tsx).not.toMatch(/--debit-merge-subs-top/);
    expect(tsx).toMatch(/headRows\[0\]\?\.getBoundingClientRect\(\)\.height/);
    expect(tsx).not.toMatch(/headRows\[1\]/);
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    // SIL-1179 — the pins anchor to the .app-body scrollport: the shared
    // --sticky-thead-top token negates the scrollport's top padding and the
    // measured leaf chain rides above it (leaf = groups-row height; the
    // subs band is gone, so the thead stacks groups → leaf).
    expect(css).not.toMatch(/debit-merge__subs-row/);
    expect(css).toMatch(/\.debit-merge__table thead tr:last-child th \{[^}]*top: calc\(var\(--sticky-thead-top, -24px\) \+ var\(--debit-merge-leaf-top, 60px\)\)/);
  });

  it('SIL-1254 (supersedes SIL-1179 R5): the pane owns the horizontal rail — the page never scrolls wide', () => {
    // Ticket 1531 ("trang vừa màn hình 1440px, không cuộn ngang toàn trang")
    // supersedes SIL-1179's app-body merge: the rail lives in the board's own
    // box (the design book's explicit scroll box; the master-plan wrapper
    // law), the document is the single vertical scroller (the thead's top
    // pins hold only inside a vertically scrolling board box — master-plan
    // 10/11: ONE scrollbar, no floating header). Scroll state reads the pane
    // itself; the manual page-scroller listener is gone with the merge.
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const paneRule = css.match(/\.debit-merge__pane \{([^}]*)\}/)?.[1] ?? '';
    expect(paneRule, 'pane rule exists').toBeTruthy();
    expect(paneRule).toMatch(/overflow-x: auto/);
    expect(paneRule).not.toMatch(/max-height/);
    expect(css).not.toMatch(/\.app-body:has\(\.debit-merge__pane\)/);
    // The board chrome (seam + surface) spans the full table width still.
    const tableRule = css.match(/\.debit-merge__table \{([^}]*)\}/)?.[1] ?? '';
    expect(tableRule).toMatch(/border-block: 1px solid var\(--border-1\)/);
    expect(tableRule).toMatch(/background: var\(--surface\)/);
    expect(css).toMatch(/\.debit-merge__groups-row th \{[^}]*top: var\(--sticky-thead-top, -24px\)/);
    const tsx = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.tsx'), 'utf8');
    // Scroll state rides the pane's own scroll events (JSX onScroll) — no
    // .app-body resolution and no detached scroller ref survive the merge.
    expect(tsx).not.toMatch(/closest<HTMLElement>\('\.app-body'\)/);
    expect(tsx).not.toMatch(/scrollerRef/);
    // SIL-1379 (FIN-02) — no code path resets the pane's horizontal scroll
    // any more: a search/filter that replaces rows PRESERVES scrollLeft (the
    // pinned dock keeps the context columns usable mid-scroll), so the r10
    // `pane.scrollLeft = 0` reset is retired verbatim.
    expect(tsx).not.toMatch(/scrollLeft = 0/);
  });

  it('SIL-897 r9: header labels wrap in the no-truncate span and the sweep hides partial occlusion', () => {
    // QA round 8: 'PHÍ HẠ-CONT / PHÍ BỐC XẾP' reading 'XẾP' — a label half
    // under the dock. The law: wrap every thead label in the sweep span and
    // hide it whole while its cell straddles the dock edge (the label only —
    // the cell keeps its opaque background, so nothing bleeds through).
    const tsx = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.tsx'), 'utf8');
    const labelSpans = tsx.match(/className="debit-merge__head-label"/g) ?? [];
    expect(labelSpans.length).toBe(3); // groups row pinned band + unpinned band (the dock-prefix split), leaf row — the pick header carries a bare checkbox now
    expect(tsx).toMatch(/debitMergeHeadLabelOccluded\(labelRect\.left, labelRect\.right, zoneEdge\)/);
    expect(tsx).toMatch(/onScroll=\{onPaneScroll\}/);
    expect(tsx).toMatch(/requestAnimationFrame/);
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.debit-merge__head-label\[data-occluded\] \{[^}]*visibility: hidden/);
  });

  it('SIL-1180: the sweep also hides a label straddling the pane\'s RIGHT fold before any scroll', () => {
    // At scrollLeft=0 the CƯỚC PHẢI THU band straddled the pane's right fold
    // and its centered title read chopped mid-word ('CƯỚC PHẢI…'). The same
    // no-half-glyph predicate now guards the fold too, measured from
    // clientWidth so a classic vertical scrollbar narrows the fold.
    // SIL-1254: the fold rides the PANE scrollport's right edge (the board's
    // own rail) — the scroller box never drifts with its own scrolled
    // content, so the edge stays exact at every scrollLeft.
    const tsx = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.tsx'), 'utf8');
    expect(tsx).toMatch(/const foldEdge = pane\.getBoundingClientRect\(\)\.left \+ pane\.clientWidth;/);
    expect(tsx).toMatch(/debitMergeHeadLabelOccluded\(labelRect\.left, labelRect\.right, foldEdge\)/);
  });

  it('SIL-1180: group + sub header titles wrap at spaces, never anywhere, and every token column has a th+td floor', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    // Wrap-at-spaces law (§4): keep-all + normal overflow-wrap on the group
    // band, beating the base th/td nowrap later in the file. AUI-04 retest
    // (28/11): the subs band is gone; its fee qualifier is a nowrap line.
    expect(css).toMatch(/\.debit-merge__groups-row th \{[^}]*white-space: normal;[^}]*overflow-wrap: normal;[^}]*word-break: keep-all/s);
    expect(css).not.toMatch(/debit-merge__subs-row/);
    expect(css).toMatch(/\.debit-merge__head-qual \{[^}]*white-space: nowrap/s);
    // SIL-1180 R5 — titles read from the band's LEFT edge: a band straddling
    // the right fold shows its whole title inside the visible slice (a
    // centered title rode the band midpoint past the fold and read chopped
    // mid-word; the sweep could only blank it).
    expect(css).toMatch(/\.debit-merge__groups-row th \{[^}]*text-align: left;/s);
    // Per-group-column floors on BOTH th and td (§2).
    expect(css).toMatch(/\.debit-merge__table th\.debit-merge-col--ngay,\s*\.debit-merge__table td\[data-col='ngay'\] \{\s*min-width: 84px;/);
    expect(css).toMatch(/\.debit-merge__table th\.debit-merge-col--lot,\s*\.debit-merge__table td\[data-col='lot'\] \{\s*min-width: 140px;/);
    expect(css).toMatch(/\.debit-merge__table th\.debit-merge-col--cont,\s*\.debit-merge__table td\[data-col='cont'\] \{\s*min-width: 120px;/);
    expect(css).toMatch(/\.debit-merge__table th\.debit-merge-col--contType,\s*\.debit-merge__table td\[data-col='contType'\] \{\s*min-width: 96px;/);
    expect(css).toMatch(/\.debit-merge__table th\.debit-merge-col--trangThai,\s*\.debit-merge__table td\[data-col='trangThai'\] \{\s*min-width: 90px;/);
    // The money floors live on the td side as well as the th side —
    // compressed to 96px with the th side (SIL-1180 R5: 16 × 14px off the
    // board; a longer amount still grows the column, floors are minimums).
    expect(css).toMatch(/\.debit-merge__table td\[data-col='tongTc'\] \{\s*text-align: right;\s*font-variant-numeric: tabular-nums;\s*min-width: 96px;/);
    expect(css).toMatch(/\.debit-merge__table td\.debit-merge-cell--pick \{[^}]*min-width: 40px;/);
  });

  it('SIL-1180 R6: a band title whose band starts under the dock clamps to the dock edge instead of hiding', () => {
    // Owner re-dispatch 28/11 (build 7a02200e): the R5 compression pulled the
    // CƯỚC PHẢI THU band's left edge ~24px UNDER the CONTAINER dock, the
    // left-aligned title's glyphs landed in the covered slice, and the r9
    // sweep measured that straddle and hid the whole title — the empty-band
    // state QA bounced (pixel scan: 0 dark points where the DOM said the text
    // was). The law now: the title is a sticky inline-block that rides the
    // dock edge (+ gutter) whenever its natural position falls left of it,
    // staying inside its own band; the sweep still reads the LIVE post-clamp
    // rect, so a title with no room left in its band hides whole (never a
    // half-glyph) exactly as before. measure() feeds the clamp the dock's
    // PAINTED right edge (data-sticky-last minus the first dock's left — the
    // leaf-width chain paints ~24px narrower than the groups-row dock band).
    const tsx = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.tsx'), 'utf8');
    expect(tsx).toMatch(/const dockW = lastDock\.getBoundingClientRect\(\)\.right - firstDock\.getBoundingClientRect\(\)\.left;/);
    expect(tsx).toMatch(/table\.style\.setProperty\('--debit-merge-dock-w', `\$\{Math\.max\(0, dockW\)\}px`\)/);
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const clamp = css.match(/\.debit-merge__groups-row th:not\(\[data-sticky\]\) \.debit-merge__head-label \{([^}]*)\}/)?.[1] ?? '';
    expect(clamp, 'clamp rule exists').toBeTruthy();
    expect(clamp).toMatch(/position: sticky;/);
    expect(clamp).toMatch(/display: inline-block;/);
    expect(clamp).toMatch(/left: calc\(var\(--debit-merge-dock-w, 0px\) \+ 8px\)/);
  });

  it('SIL-1218: the phone toolbar shrinks to the viewport before its filter lines wrap', () => {
    // 390px audit (build 7a02200e): the filters container — a flex item with
    // an automatic minimum — kept the row at its content minimum, so the
    // Tìm kiếm field measured 1202px in a 390px viewport and the date pair /
    // Lọc tuyến sat entirely offscreen with no way to reach them. The
    // ≤768px band unlocks the chain at the GRID TRACK (round 2, deb08aa9:
    // the implicit column tracked the pane's content minimum so the toolbar
    // stayed ~3187px wide even with round 1's child min-width: 0 applied);
    // the children keep their flex floors + max-width from the same band.
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const band = css.match(/@media \(max-width: 768px\) \{[\s\S]*?\n\}/)?.[0] ?? '';
    expect(band, 'phone band exists').toBeTruthy();
    // SIL-1254 supersedes the band-only placement: the min-content chain cut
    // is base-scope now (the band kept only its toolbar/filters line rules).
    expect(band).not.toMatch(/\.debit-merge \{/);
    expect(band).toMatch(/\.debit-merge__toolbar > \* \{\s*min-width: 0;\s*\}/);
    expect(band).toMatch(/\.debit-merge__filters > \* \{\s*flex: 1 1 280px;\s*max-width: 100%;\s*\}/);
    // The desktop toolbar stays the one-row space-between law (SIL-987).
    expect(css.indexOf('grid-template-columns: minmax(0, 1fr)')).toBeLessThan(css.indexOf('@media (max-width: 768px)'));
  });

  it('SIL-1256: the phone filter control keeps its intrinsic height — no flex-basis on the column-stacked control', () => {
    // P2-02 stacks .debit-merge-filter label-over-control (flex-direction:
    // column) at every width, so a flex-basis on the input sizes its HEIGHT:
    // the band's `flex: 1 1 120px` measured the /shipments-debit Tìm kiếm /
    // Lọc tuyến boxes 120px tall at 390px (desktop 27px). The band's
    // width intent stays (width: 100% + min-width: 0); the height must come
    // from content, so no px flex-basis may ever return to this rule.
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const band = css.match(/@media \(max-width: 768px\) \{[\s\S]*?\n\}/)?.[0] ?? '';
    const control = band.match(/\.debit-merge-filter select,\s*\.debit-merge-filter input\[type='search'\] \{([^}]*)\}/)?.[1] ?? '';
    expect(control, 'phone filter control rule exists').toBeTruthy();
    expect(control).not.toMatch(/flex(?:-basis)?:\s*[^;]*\d+px/);
    expect(control).toMatch(/min-width:\s*0/);
    expect(control).toMatch(/width:\s*100%/);
  });

  it('SIL-897 r9: the occlusion predicate hides only a cell straddling the dock edge', () => {
    const zone = 460;
    // Fully right of the dock — visible.
    expect(debitMergeHeadLabelOccluded(520, 780, zone)).toBe(false);
    // Fully swallowed — the opaque dock covers it, label stays (no flicker).
    expect(debitMergeHeadLabelOccluded(120, 430, zone)).toBe(false);
    // Straddling the edge — the half-glyph case, hidden.
    expect(debitMergeHeadLabelOccluded(120, 540, zone)).toBe(true);
    // Touching the edge exactly (fractional-px guard) — visible.
    expect(debitMergeHeadLabelOccluded(120, 460.5, zone)).toBe(false);
    expect(debitMergeHeadLabelOccluded(459.5, 780, zone)).toBe(false);
    // One full px inside the zone — straddling, hidden.
    expect(debitMergeHeadLabelOccluded(459, 780, zone)).toBe(true);
  });

  it('SIL-1379 (FIN-02): a filter-driven rows change PRESERVES the horizontal scroll (the dock keeps the context columns usable)', () => {
    // QA 29/11 (SIL-1379): scrolling to scrollLeft=1000 then changing the
    // search keyword snapped BOTH debit views back to 0, losing the
    // operator's place among the right-side expense columns. The r10 reset
    // is retired: the dock-width policy pins the leading NGÀY · KHÁCH ·
    // NHÀ MÁY · TUYẾN · LOẠI CONT block at every pane width, so the board
    // re-enters wherever the operator left it.
    const baseProps = {
      storageKey: 'debit-merge-test-cols',
      selection: new Set<number>(),
      onSelectionChange: vi.fn(),
      canLock: true,
      canChooseDebit: true,
      onLockSelected: vi.fn(),
      onChooseDebit: vi.fn(),
    };
    const wide = [mergeRow({ shipmentId: 101 }), mergeRow({ shipmentId: 102, billOrBookNumber: 'BL-2' })];
    const narrowed = [mergeRow({ shipmentId: 201, billOrBookNumber: 'MATS7539769000' })];
    const { rerender } = render(<DebitMergeGrid {...baseProps} rows={wide} />);
    const pane = document.querySelector<HTMLElement>('.debit-merge__pane');
    expect(pane).toBeTruthy();
    pane!.scrollLeft = 1000;
    expect(pane!.scrollLeft).toBe(1000);
    // A NEW result set (search keystroke, facet, board refresh) keeps the
    // operator's horizontal place — never snaps back to the sticky zone.
    rerender(<DebitMergeGrid {...baseProps} rows={narrowed} />);
    expect(pane!.scrollLeft).toBe(1000);
    rerender(<DebitMergeGrid {...baseProps} rows={wide.map((row) => ({ ...row }))} />);
    expect(pane!.scrollLeft).toBe(1000);
    // The SAME rows array (pagination tap, toolbar re-render) never snaps —
    // the sil852 safePage law keeps a page-2 view in place.
    rerender(<DebitMergeGrid {...baseProps} rows={narrowed} />);
    expect(pane!.scrollLeft).toBe(1000);
  });
});

describe('SIL-923 — the post-lock toolbar slot (Khóa lô → Mở khóa lô / Đã khóa; 24/11: no đề nghị flow)', () => {
  const lockedRow = () => mergeRow({ control: { tongTc: '100', lockStatus: 'LOCKED', lockedAt: '2026-11-18T00:00:00.000Z' } });

  it('swaps the lock button for [Mở khóa lô] when every picked lot is LOCKED and the viewer clears the unlock trio', () => {
    const onUnlockSelected = vi.fn();
    renderGrid({ selection: new Set<number>([101]), canUnlock: true, onUnlockSelected }, [lockedRow()]);
    expect(screen.queryByRole('button', { name: 'Khóa lô' })).toBeNull();
    // The bulk bar duplicates the action; the toolbar copy renders first.
    const unlock = screen.getAllByRole('button', { name: 'Mở khóa lô' })[0]!;
    expect(unlock.getAttribute('aria-disabled')).toBeNull();
    fireEvent.click(unlock);
    expect(onUnlockSelected).toHaveBeenCalledWith([101]);
  });

  it('shows the read-only Đã khóa face (no ticketing) for a viewer without unlock clearance', () => {
    renderGrid({ selection: new Set<number>([101]), canUnlock: false }, [lockedRow()]);
    expect(screen.queryByRole('button', { name: 'Khóa lô' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mở khóa lô' })).toBeNull();
    // 24/11 (mục 11): static face + pointer to the unlock trio, never a button.
    // (The Trạng thái cell of a locked lot also reads 'Đã khóa' — query the
    // toolbar face by its class.)
    const locked = document.querySelector<HTMLElement>('.debit-merge__action--locked-state');
    expect(locked?.textContent).toBe('Đã khóa');
    expect(locked?.getAttribute('title')).toBe('Liên hệ Kế toán hoặc Quản trị viên để mở khóa nếu cần điều chỉnh');
    expect(screen.queryByRole('button', { name: 'Đề nghị điều chỉnh' })).toBeNull();
  });

  it('keeps [Khóa lô] while any picked lot is still OPEN even with the unlock props wired', () => {
    renderGrid({ selection: new Set<number>([101]), canUnlock: true, onUnlockSelected: vi.fn() }, [mergeRow()]);
    expect(screen.getAllByRole('button', { name: 'Khóa lô' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Mở khóa lô' })).toBeNull();
    expect(screen.queryByText('Đã khóa')).toBeNull();
  });

  it('shows the live selection count while picking (24/11, mục 13)', () => {
    renderGrid({ selection: new Set<number>([101, 102]) }, [mergeRow(), mergeRow({ shipmentId: 102 })]);
    expect(screen.getByRole('status').textContent).toBe('Đã chọn 2 lô');
  });

  it('unwired post-lock slot (no handlers) degrades to the read-only Đã khóa face', () => {
    renderGrid({ selection: new Set<number>([101]), canUnlock: false, onUnlockSelected: undefined }, [lockedRow()]);
    expect(screen.queryByRole('button', { name: 'Mở khóa lô' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Đề nghị điều chỉnh' })).toBeNull();
    expect(document.querySelector<HTMLElement>('.debit-merge__action--locked-state')?.getAttribute('title')).toBe('Liên hệ Kế toán hoặc Quản trị viên để mở khóa nếu cần điều chỉnh');
  });
});

describe('SIL-1024 — phí chờ duyệt kèm giờ lưu (HH:MM, giờ VN)', () => {
  const savedAt = '2026-11-25T08:30:00.000Z'; // 15:30 giờ Việt Nam

  it('dòng chi-hộ chờ duyệt hiện tên phí kèm giờ lưu; dòng đã duyệt không có', () => {
    renderGrid({}, [mergeRow({
      chiHo: {
        csht: [], lift: [], drop: [],
        other: [
          { invoiceNumber: null, amount: '100000', feeName: 'Đảo vỏ', pending: true, savedAt },
          { invoiceNumber: '999', amount: '200000', feeName: 'Vệ sinh cont', pending: false },
        ],
      },
    })]);
    expect(screen.getByText('Đảo vỏ · 15:30')).toBeTruthy();
    expect(screen.getByText('Vệ sinh cont').textContent).toBe('Vệ sinh cont');
  });

  it('dòng phí không hóa đơn chờ duyệt hiện giờ lưu trên cột Tên phí', () => {
    renderGrid({}, [mergeRow({
      noInvoice: {
        gnFee: '450000', gnPaid: null, psFee: '100000', psPaid: null,
        fees: [
          { name: 'Chọn vỏ', amount: '450000', side: 'gn', pending: true, savedAt },
          { name: 'Đóng hàng', amount: '50000', side: 'ps', pending: false },
        ],
      },
    })]);
    expect(screen.getByText('Chọn vỏ · 15:30')).toBeTruthy();
    expect(screen.getByText('Đóng hàng').textContent).toBe('Đóng hàng');
  });

  it('chờ duyệt mà thiếu stamp thì không bịa giờ', () => {
    renderGrid({}, [mergeRow({
      chiHo: {
        csht: [], lift: [], drop: [],
        other: [{ invoiceNumber: null, amount: '100000', feeName: 'Đảo vỏ', pending: true }],
      },
    })]);
    expect(screen.getByText('Đảo vỏ').textContent).toBe('Đảo vỏ');
  });
});

describe('DebitMergeGrid — dock-width policy: the sticky zone yields to a squeezed pane', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // `clientWidth` is patched with defineProperty (a getter shadow on the
    // prototype), so it needs its own restore.
    Reflect.deleteProperty(HTMLElement.prototype, 'clientWidth');
  });

  /** jsdom lays nothing out: give every element a fixed 200×28 box so the
   *  candidate zones measure 1800px (full 9 leaves) / 600px (identity trio)
   *  / 200px (pick rail), and patch the pane width separately. */
  function stubGeometry(paneWidth: number): void {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function stubRect(this: Element) {
      return { width: 200, height: 28, left: 0, top: 0, right: 200, bottom: 28, x: 0, y: 0, toJSON: () => ({}) };
    });
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => paneWidth,
    });
  }

  it('the band policy keeps the widest dock that still leaves a usable scroll window', () => {
    const zones = { full: 1800 };
    // Unreadable pane width (jsdom, collapsed pane) — the viewport media law
    // decides alone; the dock never narrows on a guess.
    expect(debitMergeStickyBand(0, zones)).toBe('full');
    expect(debitMergeStickyBand(-1, zones)).toBe('full');
    // Roomy pane (sidebar collapsed on a wide screen): the full zone fits
    // beside the reserve.
    expect(debitMergeStickyBand(2400, zones)).toBe('full');
    // Sidebar expanded on a laptop-width window: the full zone would leave
    // the fee columns no scroll window — the dock steps down to the REQUIRED
    // block (SIL-1379: NGÀY · KHÁCH · NHÀ MÁY · TUYẾN · LOẠI CONT stay pinned
    // at every pane width; the fee columns scroll in what remains).
    expect(debitMergeStickyBand(1000, zones)).toBe('required');
    expect(debitMergeStickyBand(300, zones)).toBe('required');
    expect(debitMergeStickyBand(100, zones)).toBe('required');
  });

  it('a pane too narrow for the full dock docks the REQUIRED block — contiguous through Loại cont', () => {
    stubGeometry(1000); // budget 680 cannot admit the 1800px full zone → required band
    // lclParams on the fixture so 'Thông số' renders (SIL-1411 6a auto-hide)
    // — the band policy pins below measure the dock, not the column set.
    renderGrid({}, [mergeRow({ cargoMode: 'LCL', lclParams: { label: 'Lẻ · Thu: 5T', ghepCungRef: null } })]);
    // Still docked (contiguous prefix through the last REQUIRED key):
    // pick → ngay → lot → customer → factory → route → cont → contType.
    for (const key of ['pick', 'ngay', 'lot', 'customer', 'factory', 'route', 'cont', 'contType']) {
      expect(document.querySelector<HTMLElement>(`thead th[data-col="${key}"]`)?.hasAttribute('data-sticky')).toBe(true);
    }
    // Scrolled off the dock: group-2 depth beyond Loại cont.
    expect(document.querySelector<HTMLElement>(`thead th[data-col="thongSo"]`)?.hasAttribute('data-sticky')).toBe(false);
    // Offsets chain from measured widths (every rect stubs 200px): pick 0 →
    // ngay 200 → lot 400 → customer 600 → factory 800 → route 1000 → cont 1200
    // → contType 1400, contType carrying the zone edge.
    expect(document.querySelector<HTMLElement>('thead th[data-col="pick"]')?.style.left).toBe('0px');
    expect(document.querySelector<HTMLElement>('thead th[data-col="contType"]')?.style.left).toBe('1400px');
    expect(document.querySelector('thead th[data-sticky-last]')?.getAttribute('data-col')).toBe('contType');
    // Body cells follow the same band; the zone edge lands on contType.
    expect(document.querySelector<HTMLElement>('tbody td[data-col="pick"][data-sticky]')).toBeTruthy();
    expect(document.querySelector<HTMLElement>('tbody td[data-col="contType"][data-sticky]')).toBeTruthy();
    expect(document.querySelector<HTMLElement>('tbody td[data-col="thongSo"][data-sticky]')).toBeNull();
    // Both identity group headers keep a dock — but the CONTAINER band pins
    // ONLY across its own docked leaves (Số cont · Loại cont). The old
    // full-colSpan pin painted past the dock's edge while scrolled and
    // covered the CƯỚC PHẢI THU headers beside it (QA 01/12): the band now
    // splits — a pinned prefix cell at Số cont's chained offset plus an
    // UNPINNED tail cell for the scrolling Thông số leaf.
    const groupHeaders = [...document.querySelectorAll<HTMLElement>('.debit-merge__groups-row th[data-sticky]')];
    expect(groupHeaders.length).toBeGreaterThanOrEqual(2);
    const containerBand = groupHeaders.find((th) => th.textContent === 'Container');
    expect(containerBand?.getAttribute('colspan')).toBe('2');
    // Số cont's chained offset (stub rects: pick 0 → … → route 1000 → cont 1200).
    expect(containerBand?.style.left).toBe('1200px');
    // The tail rides beside the band, never pinned over the money headers.
    const containerTail = [...document.querySelectorAll<HTMLElement>('.debit-merge__groups-row th:not([data-sticky])')]
      .find((th) => !th.textContent && th.getAttribute('colspan') === '1');
    expect(containerTail).toBeTruthy();
    // The identity band (group 1) is wholly docked — one pinned cell, no tail.
    const identityBand = groupHeaders.find((th) => th.textContent === 'Thông tin Lô hàng');
    expect(identityBand?.getAttribute('colspan')).toBe('6');
  });

  it('a roomy pane keeps the full dock — the policy never narrows on a guess', () => {
    stubGeometry(2400); // budget 2080 ≥ the 1800px full zone
    // lclParams on the fixture so 'Thông số' renders (SIL-1411 6a auto-hide)
    // — the full-dock pins below measure the dock, not the column set.
    renderGrid({}, [mergeRow({ cargoMode: 'LCL', lclParams: { label: 'Lẻ · Thu: 5T', ghepCungRef: null } })]);
    expect(document.querySelector<HTMLElement>('thead th[data-col="thongSo"]')?.hasAttribute('data-sticky')).toBe(true);
    expect(document.querySelector('thead th[data-sticky-last]')?.getAttribute('data-col')).toBe('thongSo');
  });

  it('SIL-1379: team mode ON keeps the REQUIRED dock through NV phụ trách — NGÀY · KHÁCH · NHÀ MÁY · TUYẾN · LOẠI CONT pinned', () => {
    stubGeometry(1000); // budget 680 cannot admit the 1800px full zone → required band
    // lclParams + creatorName on the fixture so 'Thông số' and NV phụ trách
    // render (SIL-1411 6a / SIL-1413 auto-hide) — the dock pins below measure
    // the dock, not the column set. D3 (retest 29/11): the Cước leaf needs a
    // value too (an all-empty money leaf is not a column any more).
    renderGrid({ showCreator: true }, [mergeRow({
      creatorName: 'Lê Văn Tài', cargoMode: 'LCL', lclParams: { label: 'Lẻ · Thu: 5T', ghepCungRef: null },
      revenue: { cuoc: '500000', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '500000' },
    })]);
    // Docked: the contiguous REQUIRED prefix through the last present key —
    // creator rides REQUIRED_STICKY_KEYS, and factory/route stay docked on
    // this band (they only drop out when HIDDEN, see the next test). The
    // scroll window starts at Thông số.
    for (const key of ['pick', 'ngay', 'lot', 'customer', 'creator', 'factory', 'route', 'cont', 'contType']) {
      expect(document.querySelector<HTMLElement>(`thead th[data-col="${key}"]`)?.hasAttribute('data-sticky')).toBe(true);
    }
    expect(document.querySelector<HTMLElement>(`thead th[data-col="thongSo"]`)?.hasAttribute('data-sticky')).toBe(false);
    expect(document.querySelector<HTMLElement>(`thead th[data-col="cuoc"]`)?.hasAttribute('data-sticky')).toBe(false);
    expect(document.querySelector('thead th[data-sticky-last]')?.getAttribute('data-col')).toBe('contType');
  });

  it('SIL-1379: hiding Nhà máy/Tuyến đường in the picker keeps the dock contiguous — no hole inside the pinned run', () => {
    // The AC toggles the two group-1 leaves off; the dock drops them and
    // stays a contiguous prefix of the VISIBLE order (offsets chain), so the
    // leading identity block never tears mid-scroll.
    localStorage.setItem('debit-merge-test-cols', JSON.stringify(['factory', 'route']));
    stubGeometry(1000);
    renderGrid();
    for (const key of ['pick', 'ngay', 'lot', 'customer', 'cont', 'contType']) {
      expect(document.querySelector<HTMLElement>(`thead th[data-col="${key}"]`)?.hasAttribute('data-sticky')).toBe(true);
    }
    expect(document.querySelector('thead th[data-col="factory"]')).toBeNull();
    expect(document.querySelector('thead th[data-col="route"]')).toBeNull();
    expect(document.querySelector('thead th[data-sticky-last]')?.getAttribute('data-col')).toBe('contType');
    // Offsets re-chain over the surviving leaves (200px stubs each):
    // customer sits at 600, cont at 800, contType at 1000.
    expect(document.querySelector<HTMLElement>('thead th[data-col="customer"]')?.style.left).toBe('600px');
    expect(document.querySelector<HTMLElement>('thead th[data-col="contType"]')?.style.left).toBe('1000px');
  });

  it('the pane rides the ResizeObserver beside the table — a sidebar toggle re-measures the dock', () => {
    // The table is content-sized, so expanding the sidebar resizes the pane
    // without moving the table; only an observed pane can re-run the band
    // policy on that resize.
    const tsx = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.tsx'), 'utf8');
    expect(tsx).toMatch(/observer\?\.observe\(table\);\s*\n\s*const pane = paneRef\.current;\s*\n\s*if \(pane != null\) observer\?\.observe\(pane\);/);
  });

  it('the dock wears the device-pixel plug — no scrolled glyph may show through a shared boundary', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    // Every dock paints a separator-colored 1px strip across its left
    // boundary from its own layer, plugging the slit device-pixel snapping
    // can open between two adjacent docked cells while the pane scrolls.
    expect(css).toMatch(/\.debit-merge__table \[data-sticky\] \{[^}]*box-shadow: -1px 0 0 0 var\(--border-1\);/);
    // The zone edge keeps the plug AND the separator inset + dock shadow.
    expect(css).toMatch(/\.debit-merge__table \[data-sticky-last\] \{[^}]*box-shadow: -1px 0 0 0 var\(--border-1\), inset -1px 0 0 var\(--border-2, #cbd5e1\), 6px 0 10px -6px/);
    // The docks stay opaque (the plug paints over the boundary pixel only).
    expect(css).toMatch(/\.debit-merge__table \[data-sticky\] \{[^}]*background: var\(--surface, #ffffff\);/);
  });
});

describe('DebitMergeGrid — saved column views (Slice C, AstraQA2 28/11)', () => {
  const css = readFileSync(resolve(__dirname, 'DebitMergeGrid.css'), 'utf8');

  it('renders the four preset options in a segmented row beside the picker', () => {
    renderGrid();
    const group = screen.getByRole('group', { name: 'Chế độ xem cột' });
    for (const label of ['Tất cả', 'Đối chiếu cước', 'Chứng từ', 'Quyết toán']) {
      expect(within(group).getByText(label)).toBeTruthy();
    }
  });

  it('Đối chiếu cước hides identity-extra and container columns, keeps group-3 leaves', () => {
    // D3 (retest 29/11): the kept leaves need data to be columns at all.
    renderGrid({}, [mergeRow({ revenue: { cuoc: '1', lachHuyen: null, phuPhi: null, phatSinh: null, tong: '1' } })]);
    const group = screen.getByRole('group', { name: 'Chế độ xem cột' });
    fireEvent.click(within(group).getByText('Đối chiếu cước'));
    const table = document.querySelector('table.debit-merge__table') as HTMLTableElement;
    expect(table.querySelector('thead th[data-col="factory"]')).toBeNull();
    expect(table.querySelector('thead th[data-col="cont"]')).toBeNull();
    expect(table.querySelector('thead th[data-col="cuoc"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="tong"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="lot"]')).not.toBeNull();
  });

  it('Chứng từ keeps the container leaves + group-4 Số HĐ contracts + status, hides fee money', () => {
    // D3 (retest 29/11): cshtHd needs one chi-hộ line to be a column at all;
    // cshtTien stays hidden by the CHOICE (the preset keeps only the Số HĐ
    // contracts) even though the family carries data.
    renderGrid({}, [mergeRow({ chiHo: { csht: [{ invoiceNumber: 'HD-CS1', amount: '50000' }], lift: [], drop: [], other: [] } })]);
    const group = screen.getByRole('group', { name: 'Chế độ xem cột' });
    fireEvent.click(within(group).getByText('Chứng từ'));
    const table = document.querySelector('table.debit-merge__table') as HTMLTableElement;
    expect(table.querySelector('thead th[data-col="contType"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="cshtHd"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="trangThai"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="cshtTien"]')).toBeNull();
    expect(table.querySelector('thead th[data-col="gnFee"]')).toBeNull();
  });

  it('Quyết toán keeps money totals + status, hides container leaves', () => {
    renderGrid();
    const group = screen.getByRole('group', { name: 'Chế độ xem cột' });
    fireEvent.click(within(group).getByText('Quyết toán'));
    const table = document.querySelector('table.debit-merge__table') as HTMLTableElement;
    expect(table.querySelector('thead th[data-col="tongTc"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="trangThai"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="cont"]')).toBeNull();
  });

  it("'Tất cả' restores the full column set after a preset", () => {
    // D3 (retest 29/11): "the full set" = every DATA-CARRYING column — an
    // all-empty leaf stays out whatever the preset says (absence is not
    // data).
    renderGrid({}, [mergeRow(FULL_BOARD_OVER)]);
    const group = screen.getByRole('group', { name: 'Chế độ xem cột' });
    fireEvent.click(within(group).getByText('Đối chiếu cước'));
    fireEvent.click(within(group).getByText('Tất cả'));
    const table = document.querySelector('table.debit-merge__table') as HTMLTableElement;
    expect(table.querySelector('thead th[data-col="factory"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="cont"]')).not.toBeNull();
    expect(table.querySelector('thead th[data-col="gnFee"]')).not.toBeNull();
  });

  it("'Tất cả' never resurrects an all-empty leaf (D3 — absence is not data)", () => {
    renderGrid({}, [mergeRow({ revenue: { cuoc: null, lachHuyen: null, phuPhi: null, phatSinh: null, tong: null } })]);
    const group = screen.getByRole('group', { name: 'Chế độ xem cột' });
    fireEvent.click(within(group).getByText('Đối chiếu cước'));
    fireEvent.click(within(group).getByText('Tất cả'));
    const table = document.querySelector('table.debit-merge__table') as HTMLTableElement;
    expect(table.querySelector('thead th[data-col="cuoc"]')).toBeNull();
    expect(table.querySelector('thead th[data-col="gnFee"]')).toBeNull();
  });

  it('the segmented preset row is tokened and same-height with the picker trigger (styles pin)', () => {
    expect(css).toMatch(/\.debit-merge__preset \{[^}]*padding: 6px 12px;/);
    expect(css).toMatch(/\.debit-merge__preset \{[^}]*font-size: var\(--text-data-size, 12px\);/);
    expect(css).toMatch(/\.debit-merge__preset--active \{[^}]*background: var\(--brand-soft, var\(--surface-2\)\);/);
  });
});

describe('SIL-1254 — the board owns its horizontal rail; the document stays viewport-width', () => {
  // Ticket 1531: "trang vừa màn hình 1440px, không cuộn ngang toàn trang" —
  // the ~3.2k money table must scroll inside its OWN box (the design book's
  // explicit scroll box, master-plan's "the wrapper is the HORIZONTAL rail
  // only"), never drag the whole page wide via .app-body (SIL-1179's merge,
  // superseded here for the two DebitMergeGrid surfaces).
  const css = readFileSync(resolve(process.cwd(), 'src/features/accounting/DebitMergeGrid.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  it('the pane is the horizontal scroll box — the app body never becomes the rail', () => {
    expect(css).toMatch(/\.debit-merge__pane \{[^}]*overflow-x: auto;/);
    expect(css).not.toMatch(/\.app-body:has\(\.debit-merge__pane\)/);
  });

  it('the rail is reachable on sight — always-visible scrollbar + fold cue (SIL-1211 path b)', () => {
    // SIL-1280 'cuộn ngang rõ ràng': with the macOS overlay scrollbar the
    // 2000px+ overflow carried no affordance at all (QA: right edge offscreen
    // with nothing pointing at it). The bundle is the SIL-1211 owner-chosen
    // path (b) from .shipment-container-ledger, adapted to this board's
    // SIL-1179 anatomy (the table's full-width fill covers pane backgrounds):
    // the standard pair + webkit rules for the classic bar, and the
    // .debit-merge__fold overlay above the table as the engine-proof cue —
    // hidden at the scroll end by the pane's data-flush (the ledger's
    // attachment: local semantics), never shown when the table fits.
    const paneBody = css.match(/\.debit-merge__pane \{([^}]*)\}/)?.[1] ?? '';
    expect(paneBody).toMatch(/overflow-x: auto;/);
    expect(paneBody).toMatch(/scrollbar-width: thin;/);
    expect(paneBody).toMatch(/scrollbar-color:/);
    expect(css).toMatch(/\.debit-merge__pane::-webkit-scrollbar \{[^}]*height: 10px;/);
    expect(css).toMatch(/\.debit-merge__pane::-webkit-scrollbar-thumb \{[^}]*background:/);
    const foldBody = css.match(/\.debit-merge__fold \{([^}]*)\}/)?.[1] ?? '';
    expect(foldBody).toMatch(/pointer-events: none;/);
    // Gradient in LONGHAND — the multi-layer shorthand with inline attachment
    // keywords one engine silently dropped (SIL-1211 lesson).
    expect(foldBody).toMatch(/background-image:\s*linear-gradient/);
    expect(css).toMatch(/\.debit-merge__pane\[data-flush='true'\] ~ \.debit-merge__fold\s*\{\s*display:\s*none;/);
  });

  it('the fold cue follows the scroll end — data-flush flips with the pane scroll position', () => {
    const baseProps = {
      storageKey: 'debit-merge-test-fold',
      selection: new Set<number>(),
      onSelectionChange: vi.fn(),
      canLock: true,
      canChooseDebit: true,
      onLockSelected: vi.fn(),
      onChooseDebit: vi.fn(),
    };
    const rows = [mergeRow({ shipmentId: 301 })];
    const { rerender } = render(<DebitMergeGrid {...baseProps} rows={rows} />);
    const pane = document.querySelector<HTMLElement>('.debit-merge__pane');
    expect(pane).toBeTruthy();
    expect(document.querySelector('.debit-merge__fold')).toBeTruthy();
    // jsdom has no layout — mock the QA geometry (3312px table in a 1192px
    // rail); every commit re-runs the measure that syncs the attribute.
    Object.defineProperty(pane!, 'scrollWidth', { value: 3312, configurable: true });
    Object.defineProperty(pane!, 'clientWidth', { value: 1192, configurable: true });
    pane!.scrollLeft = 0;
    rerender(<DebitMergeGrid {...baseProps} rows={rows.map((row) => ({ ...row }))} />);
    expect(pane!.getAttribute('data-flush')).toBe('false');
    pane!.scrollLeft = 2120; // scrollLeft + clientWidth === scrollWidth — flush
    rerender(<DebitMergeGrid {...baseProps} rows={rows.map((row) => ({ ...row }))} />);
    expect(pane!.getAttribute('data-flush')).toBe('true');
  });

  it('the min-content chain is cut at the grid track at EVERY width, not only the phone band', () => {
    expect(css).toMatch(/\.debit-merge \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\);\s*gap: 10px;\s*\}/);
    expect(css.indexOf('grid-template-columns: minmax(0, 1fr)')).toBeLessThan(css.indexOf('@media (max-width: 768px)'));
  });
});

/* SIL-1413 (id 1813) supersession 2026-11-29 — the register's hide rule ("tự
   ẩn cột nào toàn —") joins the name leaves, and the four genuine free-text
   name cells cut on one baseline with the full value in their title tooltip
   (the SIL-467 factories pattern; the debit-case supersession lives in
   styles/table-no-truncation.styles.test.ts). Money/fee/status/lot/cont/date
   faces keep every 18/11 / u14 AC-4 pin untouched. */
describe('DebitMergeGrid — SIL-1413 (id 1813) all-empty name leaves + free-text cut', () => {
  it('Nhà máy / Tuyến đường auto-hide while every lot leaves them blank, and return with data', () => {
    const first = renderGrid({}, [mergeRow({ factoryName: null, routeName: null })]);
    expect(document.querySelector('th[data-col="factory"]')).toBeNull();
    expect(document.querySelector('th[data-col="route"]')).toBeNull();
    // A name carrier stays; the all-empty money leaf is not a column either
    // (D3 retest 29/11 — its '—' face law pins in the money-laws suite above).
    expect(document.querySelector('th[data-col="customer"]')).not.toBeNull();
    expect(document.querySelector('th[data-col="cuoc"]')).toBeNull();
    first.unmount();

    renderGrid({}, [mergeRow({ factoryName: 'NM A', routeName: 'Hải Phòng → Bắc Ninh' })]);
    expect(document.querySelector('thead th[data-col="factory"]')).not.toBeNull();
    expect(document.querySelector('thead th[data-col="route"]')).not.toBeNull();
  });

  it('an all-empty leaf hides even against a stored SHOW choice (D3 — absence is not data)', () => {
    localStorage.setItem('debit-merge-test-cols', JSON.stringify([]));
    renderGrid({}, [mergeRow({ factoryName: null, routeName: null })]);
    expect(document.querySelector('th[data-col="factory"]')).toBeNull();
    expect(document.querySelector('th[data-col="route"]')).toBeNull();
  });

  it('the free-text name cells carry the FULL value in their title tooltip', () => {
    renderGrid({ showCreator: true }, [mergeRow({ creatorName: 'Lê Văn Tài' })]);
    for (const [col, value] of [
      ['customer', 'KH A'],
      ['factory', 'NM A'],
      ['route', 'Hải Phòng → Bắc Ninh'],
      ['creator', 'Lê Văn Tài'],
    ] as const) {
      expect(document.querySelector(`tbody td[data-col="${col}"]`)?.getAttribute('title'), col).toBe(value);
    }
  });

  it('the money/fee leaves join the hide rule — an all-empty leaf is not a column (D3 retest 29/11, QA 12 empty leaves)', () => {
    renderGrid({}, [mergeRow({ factoryName: null, routeName: null })]);
    for (const col of ['lachHuyen', 'phatSinh', 'cshtHd', 'cshtTien', 'liftHd', 'psFee', 'psPaid']) {
      expect(document.querySelector(`th[data-col="${col}"]`), col).toBeNull();
    }
    // Totals and identity leaves never take part (the designed faces).
    expect(document.querySelector('th[data-col="tong"]')).not.toBeNull();
    expect(document.querySelector('th[data-col="tongTc"]')).not.toBeNull();
    expect(document.querySelector('th[data-col="cont"]')).not.toBeNull();
  });

  it('cells run px-3 (12px horizontal) — the register density floor (D3 retest 29/11)', () => {
    const css = readFileSync(resolve(__dirname, 'DebitMergeGrid.css'), 'utf8');
    expect(css).toMatch(/\.debit-merge__table th,\s*\n\s*\.debit-merge__table td \{[^}]*padding: 5px 12px/);
  });
});

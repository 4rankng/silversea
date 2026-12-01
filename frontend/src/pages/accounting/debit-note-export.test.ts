// SIL-1510 — the TRA (phải trả nhà xe) workbook header must name the
// STATEMENT'S RECIPIENT: 'nhà xe: <tên>' with the label, mirroring the preview
// dialog's phrasing. The customer is a per-row fact (KHÁCH HÀNG column) and
// NEVER the header identity on a TRA sheet; the THU GIẤY BÁO NỢ keeps the
// customer as its header identity, byte-identical to before. All verified
// numbers stay as-is (0₫ / 120.000₫, VAT 0%, BKS THỰC 15C-991.49, 'Xe 2.5 tấn').
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { downloadCSVMock } = vi.hoisted(() => ({ downloadCSVMock: vi.fn() }));
vi.mock('../../lib/csv', () => ({ downloadCSV: downloadCSVMock }));
vi.mock('../../api/shipmentDebit', () => ({ createDebitNoteBatch: vi.fn() }));

import { downloadRoundPreviewXlsx } from './debit-note-export';
import type { DebitNoteRoundPreview } from '../../api/accountingDebitClient';

// The QA-DEC-LCL-GRP2-C/D verified close.
const TRA_PREVIEW: DebitNoteRoundPreview = {
  round: {
    id: 5,
    roundNo: 1,
    periodKey: '2026-12',
    direction: 'TRA',
    vatRate: 0,
    customerName: 'Long Minh',
    carrierLabel: 'QA UI Carrier 1128',
  },
  items: [
    { shipmentId: 1, billOrBooking: 'QA-DEC-LCL-GRP2-C', customerName: 'Long Minh', billingTruckNo: null, actualTruckNo: '15C-991.49', vehicleType: 'Xe 2.5 tấn', mergeNote: null, net: 0, costLockedAt: '2026-11-30T00:00:00.000Z' },
    { shipmentId: 2, billOrBooking: 'QA-DEC-LCL-GRP2-D', customerName: 'Long Minh', billingTruckNo: null, actualTruckNo: '15C-991.49', vehicleType: 'Xe 2.5 tấn', mergeNote: null, net: 120_000, costLockedAt: '2026-11-30T00:00:00.000Z' },
  ],
  totals: { net: 120_000, tax: 0, gross: 120_000 },
};

const THU_PREVIEW: DebitNoteRoundPreview = {
  round: {
    id: 6,
    roundNo: 1,
    periodKey: '2026-12',
    direction: 'THU',
    vatRate: 0,
    customerName: 'Long Minh',
    carrierLabel: 'QA UI Carrier 1128',
  },
  items: [
    { shipmentId: 3, billOrBooking: 'QA-DEC-LCL-GRP2-C', customerName: 'Long Minh', billingTruckNo: '15C-991.49', actualTruckNo: '15C-991.49', vehicleType: 'Xe 2.5 tấn', mergeNote: null, net: 120_000, costLockedAt: null },
  ],
  totals: { net: 120_000, tax: 0, gross: 120_000 },
};

describe('downloadRoundPreviewXlsx — header names the recipient (SIL-1510)', () => {
  beforeEach(() => {
    downloadCSVMock.mockReset().mockResolvedValue(undefined);
  });

  it('TRA: header subtitle names the nhà xe with its label; customer is per-row only, numbers unchanged', async () => {
    await downloadRoundPreviewXlsx(TRA_PREVIEW, 'QA-DEC-LCL-GRP2-C');
    expect(downloadCSVMock).toHaveBeenCalledTimes(1);
    const [filename, headers, rows, options] = downloadCSVMock.mock.calls[0];
    expect(filename).toBe('ban-ke-cong-no-nha-xe-phai-tra-QA-DEC-LCL-GRP2-C.xlsx');
    expect(options.title).toBe('BẢN KÊ CÔNG NỢ NHÀ XE PHẢI TRẢ');
    // The recipient = the nhà xe, labeled — the preview dialog's phrasing.
    expect(options.subtitle).toBe('Đợt Lần 1 · 2026-12 · Phải trả · nhà xe: QA UI Carrier 1128 · VAT 0%');
    // The customer is NOT the header identity anymore (it stays per row).
    expect(options.subtitle).not.toContain('Long Minh');
    // Rows keep the customer + the verified facts exactly.
    expect(headers).toEqual(['Lô', 'Khách hàng', 'BKS thực', 'Loại xe tính cước trả', 'Tiền trước thuế']);
    expect(rows).toEqual([
      ['QA-DEC-LCL-GRP2-C', 'Long Minh', '15C-991.49', 'Xe 2.5 tấn', 0],
      ['QA-DEC-LCL-GRP2-D', 'Long Minh', '15C-991.49', 'Xe 2.5 tấn', 120_000],
      ['Tổng tiền trước thuế', '', '', '', 120_000],
      ['Giảm giá', '', '', '', 0],
      ['VAT', '', '', '', 0],
      ['Tổng tiền sau thuế', '', '', '', 120_000],
    ]);
  });

  it('TRA with no resolvable carrier names the gap (nhà xe: —) instead of borrowing the customer name', async () => {
    await downloadRoundPreviewXlsx({ ...TRA_PREVIEW, round: { ...TRA_PREVIEW.round, carrierLabel: null } }, 'x');
    const [, , , options] = downloadCSVMock.mock.calls[0];
    expect(options.subtitle).toContain('nhà xe: —');
    expect(options.subtitle).not.toContain('Long Minh');
  });

  it('THU GIẤY BÁO NỢ unchanged: the customer stays the header identity', async () => {
    await downloadRoundPreviewXlsx(THU_PREVIEW, 'QA-DEC-LCL-GRP2-C');
    const [filename, headers, rows, options] = downloadCSVMock.mock.calls[0];
    expect(filename).toBe('giay-bao-no-QA-DEC-LCL-GRP2-C.xlsx');
    expect(options.title).toBe('GIẤY BÁO NỢ');
    expect(options.subtitle).toBe('Đợt Lần 1 · 2026-12 · Phải thu · Long Minh · VAT 0%');
    expect(options.subtitle).not.toContain('nhà xe:');
    expect(headers).toEqual(['Lô', 'Khách hàng', 'BKS báo khách', 'GHI CHÚ', 'Tiền trước thuế']);
    expect(rows[0]).toEqual(['QA-DEC-LCL-GRP2-C', 'Long Minh', '15C-991.49', '', 120_000]);
  });
});

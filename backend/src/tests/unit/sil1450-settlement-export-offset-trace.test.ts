/**
 * SIL-1450 (id 1923) — phiếu hoàn ứng PT-2611-0034 (QA UI qaops 1128):
 * bản in/XLSX của phiếu phải (1) nói rõ cấn trừ — không phát sinh tiền quỹ,
 * (2) diễn giải nghĩa số dư đúng hướng (shape QA = phiếu cân đối số dư refund
 * âm: CÔNG TY CÒN NỢ NHÂN VIÊN 43.648 ₫, tiền thật qua Phiếu chi — build
 * 7f3c8512 hiển thị đảo chiều 'Còn dư (phải hoàn)'/'Công ty yêu cầu hoàn trả
 * tạm ứng'), (3) lộ lịch sử quyết toán/đảo phiếu kèm bút toán đối ứng net 0.
 *
 * Pure unit pins (no DB — drizzle seam trả app_settings rỗng theo mẫu
 * sil1444): renderSettlementHtml / renderSettlementXlsx nhận data thuần.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import ExcelJS from 'exceljs';
import { renderSettlementHtml, renderSettlementXlsx, type SettlementExportData } from '../../services/settlement-export.service';
import { db } from '../../db';

function fakeCompanySelect() {
  return { from: () => ({ where: () => Promise.resolve([]) }) };
}
// drizzle seam stub — structurally satisfies only the `select().from().where()`
// chain getCompanyInfo runs; assigned to a named const so the need for the cast
// is visible at one line (mẫu sil1444).
const companySelectStub = fakeCompanySelect as unknown as typeof db.select;

function collectWritable(): { writable: Writable; done: Promise<Buffer> } {
  const chunks: Buffer[] = [];
  const writable = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    },
  });
  const done = new Promise<Buffer>((resolve, reject) => {
    writable.on('finish', () => resolve(Buffer.concat(chunks)));
    writable.on('error', reject);
  });
  return { writable, done };
}

async function xlsxStrings(data: SettlementExportData): Promise<{ strings: string[]; numbers: number[] }> {
  const { writable, done } = collectWritable();
  await renderSettlementXlsx(data, writable);
  writable.end();
  const buffer = await done;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Uint8Array.from(buffer).buffer);
  const strings: string[] = [];
  const numbers: number[] = [];
  workbook.worksheets[0].eachRow((row) => {
    row.eachCell((cell) => {
      const value = cell.value;
      if (value == null) return;
      if (typeof value === 'number') {
        numbers.push(value);
      } else if (typeof value === 'object' && 'text' in value) {
        // ExcelJS rich-text / hyperlink cells expose their display text at `.text`.
        strings.push(String(value.text ?? ''));
      } else {
        strings.push(String(value));
      }
    });
  });
  return { strings, numbers };
}

// Hình QA 1128: phiếu cân đối số dư, refund âm −43.648 ₫ (chi bù — công ty
// trả nhân viên), ĐÃ HOÀN TÁC: sự kiện hoàn tác + cặp bút toán ghi/đảo trên
// sổ tạm ứng (ghi credit 43.648 · đảo credit −43.648 — đúng shape postEntry
// của applyNewSettlementEffects + applyApprovedSettlementReversal).
function qaShape(): SettlementExportData {
  return {
    id: 43,
    code: 'PT-2611-0034',
    createdAt: '2026-11-29T14:45:00.000Z',
    forwarderName: 'QA UI qaops 1128',
    refundAmount: '-43648',
    note: null,
    linkedRequests: [],
    linkedExpenses: [],
    trace: {
      events: [
        {
          actionKind: 'ADVANCE_SETTLEMENT_REVERSAL',
          actorName: 'Phạm Thị Hòa',
          actorId: 7,
          reason: 'Sai chiều tiền',
          at: '2026-11-29T14:55:00.000Z',
          ledgerEntryId: 77,
          reversalAmount: '-43648',
        },
      ],
      ledgerEntries: [
        { id: 70, txnType: 'OPS_SETTLEMENT', debit: '0', credit: '43648', note: 'Thanh toán và quyết toán tạm ứng', timestamp: '2026-11-29T14:45:00.000Z' },
        { id: 77, txnType: 'ADJUSTMENT', debit: '0', credit: '-43648', note: 'Hoàn tác phiếu hoàn ứng PT-2611-0034: Sai chiều tiền', timestamp: '2026-11-29T14:55:00.000Z' },
      ],
    },
  };
}

describe('SIL-1450 — bản in HTML phiếu hoàn ứng: cấn trừ + diễn giải + dấu vết', () => {
  it('QA-shape: tuyên bố không phát sinh tiền quỹ (đúng nghĩa cấn trừ, assert MEANING)', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const html = await renderSettlementHtml(qaShape());
    assert.ok(html.includes('Không phát sinh tiền quỹ'), 'phiếu phải nêu không phát sinh tiền quỹ');
    assert.ok(html.includes('cấn trừ'), 'phải gọi đúng tên nghiệp vụ: cấn trừ');
  });

  it('QA-shape: diễn giải nghĩa số dư — công ty còn nợ nhân viên 43.648 ₫, tiền thật qua Phiếu chi, không phải mất tiền', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const html = await renderSettlementHtml(qaShape());
    assert.ok(html.includes('công ty còn nợ nhân viên'), 'phải nói rõ ai nợ ai: công ty còn nợ nhân viên');
    assert.ok(html.includes('43.648 ₫'), 'diễn giải mang đúng số tiền QA truy vết');
    assert.ok(html.includes('Phiếu chi'), 'tiền thật đi qua Phiếu chi — Sổ quỹ ghi tại ngày chi');
    assert.ok(html.includes('không phải là mất tiền'), 'thiếu dòng quỹ không bao giờ được đọc thành mất tiền');
  });

  it('QA-shape: lịch sử quyết toán/đảo phiếu (ngày, người, lý do) + bút toán đối ứng net 0, có link trail', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const html = await renderSettlementHtml(qaShape());
    assert.ok(html.includes('Lịch sử quyết toán / đảo phiếu'), 'mục lịch sử phải có trên bản in');
    assert.ok(html.includes('Hoàn tác phiếu'), 'sự kiện hoàn tác phải được liệt kê');
    assert.ok(html.includes('Sai chiều tiền'), 'lý do hoàn tác giữ nguyên');
    assert.ok(html.includes('Phạm Thị Hòa'), 'người thực hiện giữ nguyên');
    assert.ok(html.includes('Bút toán đảo / điều chỉnh'), 'dòng bút toán đảo phải được nêu');
    assert.ok(html.includes('Hoàn tác phiếu hoàn ứng PT-2611-0034'), 'ghi chú bút toán đảo giữ nguyên');
    // Quan hệ đối ứng: cặp ghi/đảo triệt tiêu, net 0 — đánh dấu rõ.
    assert.ok(html.includes('Bút toán đối ứng trên sổ tạm ứng'), 'tổng đối ứng phải được đánh dấu');
    assert.ok(html.includes('Nợ 43.648 ₫'), 'dòng đảo credit âm hiển thị hướng Nợ (đối ứng)');
    assert.ok(html.includes('Có 43.648 ₫'), 'dòng ghi hiển thị hướng Có');
    assert.ok(html.includes('0 ₫'), 'hiệu ứng ròng phải về 0 ₫');
  });

  it('QA-shape: nguồn cấu thành số tiền (Công ty chi bù (cấn trừ)) + notice ai nợ ai đúng hướng', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const html = await renderSettlementHtml(qaShape());
    assert.ok(html.includes('Công ty chi bù (cấn trừ)'), 'refund âm là thẻ thành phần riêng — mirror Hoàn lại (cấn trừ)');
    assert.ok(html.includes('Công ty thanh toán hoàn ứng'), 'notice phải cùng hướng với báo cáo (chống đảo chiều)');
    assert.ok(html.includes('Công ty trả — Nhân viên nhận'), 'dòng chiều tiền nêu rõ ai trả ai nhận');
  });

  it('QA-shape: KHÔNG còn copy đảo chiều thời build 7f3c8512, không claim đã ghi quỹ', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const html = await renderSettlementHtml(qaShape());
    assert.ok(!html.includes('Còn dư (phải hoàn'), "nhãn 'phải hoàn' đảo chiều cho shape chi bù phải biến mất");
    assert.ok(!html.includes('Công ty yêu cầu hoàn trả tạm ứng'), 'shape chi bù không được buộc nhân viên hoàn trả');
    assert.ok(!html.includes('đã ghi quỹ'), 'không claim phiếu đã ghi quỹ');
  });

  it('shape có số dư (advanced > spent): nhãn Còn dư chưa hoàn được diễn giải đúng hướng — nhân viên hoàn trả qua Phiếu thu', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const html = await renderSettlementHtml({
      id: 44,
      code: 'PT-2611-0035',
      createdAt: '2026-11-29T10:00:00.000Z',
      forwarderName: 'QA UI qaops 1128',
      refundAmount: '0',
      note: null,
      linkedRequests: [{ amount: '700000', reason: 'Tạm ứng chuyến QA', createdAt: '2026-11-01T00:00:00.000Z' }],
      linkedExpenses: [{
        id: 5, tripId: 10, expenseType: 'OTHER', amount: '630000', containerNumber: 'CSQU3054383',
        invoiceNumber: 'INV-1', note: null, createdAt: '2026-11-20T00:00:00.000Z',
        departureDate: '2026-11-20', customerName: 'Khách QA',
      }],
    });
    assert.ok(html.includes('Còn dư chưa hoàn'), 'nhãn tồn đúng luật giữ nguyên');
    assert.ok(html.includes('tiền tạm ứng nhân viên đang giữ'), 'diễn giải nghĩa Còn dư chưa hoàn: nhân viên đang giữ');
    assert.ok(html.includes('Phiếu thu'), 'hoàn trả tiền thật qua Phiếu thu');
    assert.ok(html.includes('Công ty yêu cầu hoàn trả tạm ứng'), 'notice đúng hướng cho shape này');
    assert.ok(html.includes('Lịch sử quyết toán / đảo phiếu') === false, 'không có lịch sử thì không dựng mục rỗng');
  });
});

describe('SIL-1450 — XLSX phiếu hoàn ứng: cấn trừ + diễn giải + dấu vết', () => {
  it('QA-shape: các ô tuyên bố, diễn giải, nguồn tiền, notice, lịch sử và tổng đối ứng net 0', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const { strings, numbers } = await xlsxStrings(qaShape());
    const text = strings.join('\n');
    assert.ok(text.includes('Không phát sinh tiền quỹ'), 'tuyên bố cấn trừ trên XLSX');
    assert.ok(text.includes('công ty còn nợ nhân viên'), 'diễn giải hướng tiền trên XLSX');
    assert.ok(text.includes('43.648 ₫'), 'số tiền 43.648 ₫ truy được trên XLSX');
    assert.ok(text.includes('Phiếu chi'), 'kênh tiền thật nêu trên XLSX');
    assert.ok(text.includes('Công ty chi bù (cấn trừ)'), 'nguồn cấu thành số tiền trên XLSX');
    assert.ok(text.includes('Công ty thanh toán hoàn ứng'), 'notice đúng hướng trên XLSX');
    assert.ok(text.includes('Lịch sử quyết toán / đảo phiếu'), 'mục lịch sử trên XLSX');
    assert.ok(text.includes('Hoàn tác phiếu') && text.includes('Sai chiều tiền') && text.includes('Phạm Thị Hòa'),
      'sự kiện hoàn tác (ai / lý do) trên XLSX');
    assert.ok(text.includes('Bút toán đảo / điều chỉnh'), 'bút toán đảo trên XLSX');
    assert.ok(text.includes('Bút toán đối ứng trên sổ tạm ứng'), 'tổng đối ứng đánh dấu trên XLSX');
    assert.ok(text.includes('Nợ 43.648 ₫') && text.includes('Có 43.648 ₫'), 'hướng Nợ/Có của cặp ghi-đảo');
    assert.ok(text.includes('0 ₫'), 'net 0 trên XLSX');
    assert.ok(!text.includes('Còn dư (phải hoàn'), "nhãn đảo chiều biến mất trên XLSX");
    assert.ok(!text.includes('Công ty yêu cầu hoàn trả tạm ứng'), 'không buộc nhân viên hoàn trả trên XLSX');
    assert.ok(!text.includes('đã ghi quỹ'), 'không claim đã ghi quỹ trên XLSX');
    assert.ok(numbers.includes(43648), 'số 43.648 truy được ở ô số liệu (Công ty chi bù (cấn trừ))');
    assert.ok(numbers.includes(0), 'ô net 0 tồn tại');
  });
});

// SIL-1484 — cột "Nội dung" của bản in/XLSX: FEE_CLEANING / FEE_EXTENSION phải
// ra 'Phí vệ sinh' / 'Phí gia hạn', feeName Ops tự đặt phải thắng; không bao giờ
// lọt mã phí nội bộ. Pure (không DB) — renderSettlementHtml/renderSettlementXlsx
// tự phân giải từ catalog OPS_EXPENSE_TYPE_DEFAULTS khi dòng chưa mang tên localize.
function feeLabelShape(): SettlementExportData {
  return {
    id: 50,
    code: 'PT-2612-0050',
    createdAt: '2026-12-01T10:00:00.000Z',
    forwarderName: 'QA SIL-1484',
    refundAmount: '0',
    note: null,
    linkedRequests: [],
    linkedExpenses: [
      { id: 1, tripId: 10, expenseType: 'FEE_CLEANING', amount: '100000', containerNumber: 'CSQU1', invoiceNumber: null, note: null, createdAt: '2026-12-01T00:00:00.000Z', departureDate: '2026-12-01', customerName: 'Khách A' },
      { id: 2, tripId: 10, expenseType: 'FEE_EXTENSION', amount: '200000', containerNumber: 'CSQU2', invoiceNumber: null, note: null, createdAt: '2026-12-01T00:00:00.000Z', departureDate: '2026-12-01', customerName: 'Khách A' },
      { id: 3, tripId: 10, expenseType: 'FEE_CLEANING', feeName: 'Phí lau chùi container', amount: '300000', containerNumber: 'CSQU3', invoiceNumber: null, note: null, createdAt: '2026-12-01T00:00:00.000Z', departureDate: '2026-12-01', customerName: 'Khách A' },
    ],
  };
}

describe('SIL-1484 — cột "Nội dung" chỉ hiện tên phí Việt (FEE_CLEANING/FEE_EXTENSION)', () => {
  it('HTML: FEE_CLEANING/FEE_EXTENSION ra tên Việt, feeName tự đặt thắng, không lọt mã', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const html = await renderSettlementHtml(feeLabelShape());
    assert.ok(html.includes('Phí vệ sinh'), "FEE_CLEANING phải ra 'Phí vệ sinh'");
    assert.ok(html.includes('Phí gia hạn'), "FEE_EXTENSION phải ra 'Phí gia hạn'");
    assert.ok(html.includes('Phí lau chùi container'), 'feeName Ops tự đặt hiển đúng lúc nhập');
    assert.ok(!html.includes('FEE_CLEANING') && !html.includes('FEE_EXTENSION'), 'không bao giờ lọt mã phí nội bộ');
  });

  it('XLSX: ô "Nội dung chi phí" ra tên Việt, feeName tự đặt thắng, không lọt mã', async (t) => {
    t.mock.method(db, 'select', companySelectStub);
    const { strings } = await xlsxStrings(feeLabelShape());
    const text = strings.join('\n');
    assert.ok(text.includes('Phí vệ sinh'), "ô FEE_CLEANING phải ra 'Phí vệ sinh'");
    assert.ok(text.includes('Phí gia hạn'), "ô FEE_EXTENSION phải ra 'Phí gia hạn'");
    assert.ok(text.includes('Phí lau chùi container'), 'feeName Ops tự đặt trên XLSX');
    assert.ok(!text.includes('FEE_CLEANING') && !text.includes('FEE_EXTENSION'), 'không lọt mã phí trên XLSX');
  });
});

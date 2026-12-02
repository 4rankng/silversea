/**
 * Phiếu hoàn ứng — ngữ nghĩa số dư và diễn giải hướng tiền dùng chung cho
 * slip FE (SettlementPrintPage) và bản in/XLSX (settlement-export.service):
 * một luật, một nơi triển khai để phiếu trên màn hình và phiếu xuất ra không
 * bao giờ nói hai hướng tiền khác nhau (SIL-1420 / SIL-1450).
 */
import type { SettlementTraceLedgerRow } from '../types';

/** Kết luận số dư của phiếu: còn lại bao nhiêu và AI NỢ AI. */
export interface SettlementBalanceSummary {
  balance: number;
  label: 'Chênh lệch sau quyết toán' | 'Còn dư chưa hoàn' | 'Thiếu phải bổ sung';
  /** Lệnh quyết toán bằng lời (spec 5.10): null khi hai bên đã cân đối. */
  notice: string | null;
}

export function settlementBalanceSummary(
  totalAdvance: number,
  totalExpense: number,
  refund: number,
): SettlementBalanceSummary {
  // SIL-1420 — a balance-only phiếu (no linked tạm ứng/khoản chi) settles the
  // report's position through the refund ALONE: nothing is left either way
  // after settlement and who pays whom is the SIGN of the refund (Ch.2 §2.4.6:
  // số dư âm → công ty trả thêm; dương → cá nhân hoàn trả). Running
  // 'advanced − spent − refunded' on this shape inverted the direction (QA
  // 12638: a 'Tiền công ty chi bù' voucher read 'Công ty yêu cầu hoàn trả
  // tạm ứng' while the report said company-pays).
  if (totalAdvance === 0 && totalExpense === 0 && refund !== 0) {
    return {
      balance: 0,
      label: 'Chênh lệch sau quyết toán',
      notice: refund < 0 ? 'Công ty thanh toán hoàn ứng' : 'Công ty yêu cầu hoàn trả tạm ứng',
    };
  }
  const balance = totalAdvance - totalExpense - refund;
  // Card 2026-10-05_1544 (spec 5.10): the spec asks for a plain notice —
  // "số tiền còn lại = ĐNTT − đã ứng; dương thì Cty thanh toán hoàn ứng, âm thì
  // Cty yêu cầu hoàn trả tạm ứng". Its formula leaves `refund` out because the
  // spec is a high-level document; the persisted refund is deliberately part of
  // this balance, so the notice is derived from the SAME balance instead of a
  // second, divergent one.
  //
  // Sign note: this module's `balance` is advanced − spent − refunded, so it runs
  // OPPOSITE to the spec's "còn lại". Mapped back: money left with the driver
  // (balance > 0) means the company asks them to return it.
  const notice = balance === 0
    ? null
    : balance > 0
      ? 'Công ty yêu cầu hoàn trả tạm ứng'
      : 'Công ty thanh toán hoàn ứng';
  return {
    balance,
    label: balance === 0
      ? 'Chênh lệch sau quyết toán'
      : balance > 0
        ? 'Còn dư chưa hoàn'
        : 'Thiếu phải bổ sung',
    notice,
  };
}

const VND = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 0 });
export function settlementVnd(amount: number): string {
  return `${VND.format(Math.round(amount))} ₫`;
}

/**
 * SIL-1450 — diễn giải nghĩa số tiền còn lại bằng lời: AI NỢ AI, tiền thật đi
 * qua kênh nào (Phiếu thu / Phiếu chi — dòng Sổ quỹ / Ngân hàng tại ngày thu/
 * chi), và rõ đây KHÔNG phải là mất tiền. Dòng thiếu quỹ của phiếu hoàn ứng là
 * đúng nghiệp vụ (cấn trừ), không bao giờ được đọc thành tiền thất lạc.
 *
 * Ưu tiên dòng tiền thật (refund): nó nói hướng tiền; không có refund thì
 * giải thích số dư trên thẻ ('Còn dư chưa hoàn' = nhân viên đang giữ tiền
 * ứng; 'Thiếu phải bổ sung' = công ty còn nợ nhân viên).
 */
export function settlementResidualExplanation(
  totalAdvance: number,
  totalExpense: number,
  refund: number,
): string {
  const { balance } = settlementBalanceSummary(totalAdvance, totalExpense, refund);
  if (refund < 0) {
    return `Tiền công ty chi bù ${settlementVnd(-refund)} = số công ty còn nợ nhân viên (số dư chưa hoàn ứng của phiếu) — không phải là mất tiền; phiếu hoàn ứng này chỉ cấn trừ, không phát sinh tiền quỹ. Khi chi tiền thật, công ty lập Phiếu chi; Sổ quỹ / Ngân hàng ghi dòng chi tại ngày chi.`;
  }
  if (refund > 0) {
    return `Số tiền hoàn lại (cấn trừ) ${settlementVnd(refund)} = số nhân viên hoàn trả công ty — không phải là mất tiền; phiếu hoàn ứng này chỉ cấn trừ, không phát sinh tiền quỹ. Khi nộp tiền thật, công ty lập Phiếu thu; Sổ quỹ / Ngân hàng ghi dòng thu tại ngày thu.`;
  }
  if (balance > 0) {
    return `Còn dư chưa hoàn ${settlementVnd(balance)} là số tiền tạm ứng nhân viên đang giữ và chưa hoàn lại công ty — không phải là mất tiền. Khi hoàn trả, công ty lập Phiếu thu; Sổ quỹ / Ngân hàng ghi dòng thu tại ngày thu.`;
  }
  if (balance < 0) {
    return `Thiếu phải bổ sung ${settlementVnd(-balance)} là số công ty còn nợ nhân viên (sẽ chi bù) — không phải là mất tiền. Khi chi tiền thật, công ty lập Phiếu chi; Sổ quỹ / Ngân hàng ghi dòng chi tại ngày chi.`;
  }
  return 'Sổ tạm ứng của phiếu đã cân đối — không còn số dư hai phía, không phát sinh tiền quỹ.';
}

/** Hướng hiển thị một dòng bút toán theo TÁC ĐỘNG THỰC (nợ − có), để dòng
 *  đảo ghi credit âm vẫn đọc ra 'Nợ X ₫' đúng hướng đối ứng thay vì
 *  'Có −X ₫'. */
export function settlementLedgerRowDisplay(
  row: Pick<SettlementTraceLedgerRow, 'debit' | 'credit'>,
): { label: 'Nợ' | 'Có'; amount: number } {
  const net = Number(row.debit ?? 0) - Number(row.credit ?? 0);
  return { label: net >= 0 ? 'Nợ' : 'Có', amount: Math.abs(net) };
}

/** Tổng nợ / có / ròng của các bút toán phiếu đã ghi trên sổ tạm ứng — cặp
 *  ghi + đảo triệt tiêu nhau (net 0) là dấu vết ĐỐI ỨNG của phiếu offset-only. */
export function settlementTraceCounterTotals(
  rows: ReadonlyArray<Pick<SettlementTraceLedgerRow, 'debit' | 'credit'>>,
): { totalDebit: number; totalCredit: number; net: number } {
  let totalDebit = 0;
  let totalCredit = 0;
  for (const row of rows) {
    const net = Number(row.debit ?? 0) - Number(row.credit ?? 0);
    if (net >= 0) totalDebit += net;
    else totalCredit += -net;
  }
  return {
    totalDebit: Math.round(totalDebit * 100) / 100,
    totalCredit: Math.round(totalCredit * 100) / 100,
    net: Math.round((totalDebit - totalCredit) * 100) / 100,
  };
}

/** Từ vựng sự kiện dấu vết — một nơi cho FE slip và bản in/XLSX. */
export const SETTLEMENT_TRACE_ACTION_LABELS: Record<string, string> = {
  ADVANCE_SETTLEMENT_REVERSAL: 'Hoàn tác phiếu',
  ADVANCE_SETTLEMENT_CORRECTION: 'Điều chỉnh chi phí trên phiếu',
};

export const SETTLEMENT_TRACE_LEDGER_LABELS: Record<string, string> = {
  OPS_SETTLEMENT: 'Ghi quyết toán tạm ứng',
  ADJUSTMENT: 'Bút toán đảo / điều chỉnh',
};

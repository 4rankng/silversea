/**
 * SIL-1512 (LCL-04) — cước trả defer trên bảng Kiểm soát lô hàng (Kế hoạch
 * điều động tổng hợp) + popup Chọn Debit (fixture QA-DEC01-15T-GROUP-A/B):
 * khi việc xác định cước bị hoãn, ô tiền PHẢI nói khi nào giá xuất hiện —
 * "giá trả tự xác định từ bảng giá nhà xe sau khi hoàn thành chuyến (phân bổ
 * lead/follower theo cấu hình)". Trước phát lệnh, 0₫ trần của lô theo và
 * dash của lô dẫn không bao giờ đứng trần không giải thích; sau khi hoàn
 * thành, split quan sát được (174.263 ₫ lead / 0 ₫ follower) giữ nguyên mặt
 * số và KHÔNG mang ghi chú defer.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  BOARD_COLUMNS,
  CARRIER_PAYABLE_DEFERRAL_NOTE,
  type CellContext,
} from './AccountingDebitClosePage.columns';
import { DebitSettlementRoundDialog } from './DebitSettlementRoundDialog';
import type { AccountingDebitBoardRow } from '../../api/accountingDebitClient';

const row = (over: Partial<AccountingDebitBoardRow> = {}): AccountingDebitBoardRow => ({
  shipmentId: 901,
  code: 'SHP-26-15T-A',
  customerName: 'QA-DEC01 khách',
  customerId: 7,
  carrierKeys: ['QA UI Carrier 1128'],
  ngay: '2026-12-01',
  billOrBooking: 'QA-DEC01-15T-A',
  containers: [],
  phanXe: ['QA UI Carrier 1128'],
  thu: { cuocThu: null, lachHuyen: null, phuPs: null, phatSinhCus: null, tongThu: null },
  tra: { cuocTraDv: null, lachHuyenDv: null, phatSinhDv: null, tong1: null, phiRu: null },
  chiPhiNgoai: null,
  loiNhuan: null,
  ghiChu: null,
  adjustment: { status: 'NONE', requestId: null, requestedAt: null, confirmedAt: null },
  debitHiddenAt: null,
  costLockedAt: null,
  ...over,
});

/** Lô theo A — split: 0 ₫ của thành viên, trước phát lệnh là giá trị CHƯA
 *  xác định (tổng nhóm còn defer) nên không được đứng trần. */
const followerDeferred = (): AccountingDebitBoardRow => row({
  carrierPayableDeferred: true,
  tra: { cuocTraDv: '0', lachHuyenDv: null, phatSinhDv: null, tong1: '0', phiRu: null },
});

/** Lô dẫn B — ô trả về dash (không kênh nào trả lời) + note hẹn giá. */
const leadDeferred = (): AccountingDebitBoardRow => row({
  code: 'SHP-26-15T-B',
  billOrBooking: 'QA-DEC01-15T-B',
  carrierPayableDeferred: true,
});

const context: CellContext = {
  confirm: () => {},
  withdraw: () => {},
  isBusy: false,
  onRevGroupUnmerged: () => {},
  editBillingPlate: () => {},
  editingBillingShipmentId: null,
};

function cellFor(key: string, target: AccountingDebitBoardRow): React.ReactNode {
  const column = BOARD_COLUMNS.find((candidate) => candidate.key === key);
  if (column == null) throw new Error(`column ${key} present`);
  return column.cell(target, context);
}

function renderCell(key: string, target: AccountingDebitBoardRow) {
  return render(<table><tbody><tr>{cellFor(key, target)}</tr></tbody></table>);
}

describe('SIL-1512 — ô deferred nói khi nào giá xuất hiện (trước phát lệnh)', () => {
  it('ô Cước trả ĐV 0₫ của lô theo đứng CÙNG ghi chú defer — không còn 0₫ trần', () => {
    const { container } = renderCell('cucPhaiTra', followerDeferred());
    expect(container.textContent ?? '').toContain('0 ₫');
    expect(container.textContent ?? '').toContain(CARRIER_PAYABLE_DEFERRAL_NOTE);
  });

  it('ô Tổng trả 0₫ của lô theo cũng mang ghi chú defer', () => {
    const { container } = renderCell('tongTraChiPhiNgoai', followerDeferred());
    expect(container.textContent ?? '').toContain('0 ₫');
    expect(container.textContent ?? '').toContain(CARRIER_PAYABLE_DEFERRAL_NOTE);
  });

  it('lô dẫn giữ mặt ghost — nhưng hai ô tiền vẫn nói khi nào giá xuất hiện', () => {
    const pay = renderCell('cucPhaiTra', leadDeferred());
    expect(pay.container.textContent ?? '').toContain(CARRIER_PAYABLE_DEFERRAL_NOTE);
    pay.unmount();
    const total = renderCell('tongTraChiPhiNgoai', leadDeferred());
    expect(total.container.textContent ?? '').toContain(CARRIER_PAYABLE_DEFERRAL_NOTE);
  });
});

describe('SIL-1512 — sau khi hoàn thành: split quan sát được giữ nguyên, không ghi chú defer', () => {
  it('lô dẫn 174.263 ₫ — mặt số cũ, không ghi chú', () => {
    const lead = row({
      carrierPayableDeferred: false,
      tra: { cuocTraDv: '174263', lachHuyenDv: null, phatSinhDv: null, tong1: '174263', phiRu: null },
    });
    const { container } = renderCell('cucPhaiTra', lead);
    expect(container.textContent ?? '').toContain('174.263 ₫');
    expect(container.textContent ?? '').not.toContain(CARRIER_PAYABLE_DEFERRAL_NOTE);
  });

  it('lô theo 0 ₫ — mặt số cũ (0 ₫ là giá trị thật của split), không ghi chú', () => {
    const follower = row({
      carrierPayableDeferred: false,
      tra: { cuocTraDv: '0', lachHuyenDv: null, phatSinhDv: null, tong1: '0', phiRu: null },
    });
    const { container } = renderCell('tongTraChiPhiNgoai', follower);
    expect(container.textContent ?? '').toContain('0 ₫');
    expect(container.textContent ?? '').not.toContain(CARRIER_PAYABLE_DEFERRAL_NOTE);
  });
});

describe('SIL-1512 — Chọn Debit: chân Phải trả deferred hẹn giá', () => {
  function mountDialog(rows: AccountingDebitBoardRow[]) {
    const onSubmit = vi.fn();
    render(
      <DebitSettlementRoundDialog
        isOpen
        rows={rows}
        defaultDateFrom=""
        defaultDateTo=""
        serverError={null}
        isPending={false}
        usedRounds={[]}
        onSubmit={onSubmit}
        onClose={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('radio', { name: 'Phải trả (cho nhà xe)' }));
  }

  it('chiều Phải trả + lô deferred → ghi chú defer hiện cạnh dòng Số tiền', () => {
    mountDialog([followerDeferred()]);
    expect(screen.getByText(CARRIER_PAYABLE_DEFERRAL_NOTE)).toBeTruthy();
  });

  it('lô đã định giá (split 0₫/174.263₫) → không ghi chú defer', () => {
    mountDialog([
      row({ carrierPayableDeferred: false, tra: { cuocTraDv: '0', lachHuyenDv: null, phatSinhDv: null, tong1: '0', phiRu: null } }),
      row({ shipmentId: 902, carrierPayableDeferred: false, tra: { cuocTraDv: '174263', lachHuyenDv: null, phatSinhDv: null, tong1: '174263', phiRu: null } }),
    ]);
    expect(screen.queryByText(CARRIER_PAYABLE_DEFERRAL_NOTE)).toBeNull();
  });
});

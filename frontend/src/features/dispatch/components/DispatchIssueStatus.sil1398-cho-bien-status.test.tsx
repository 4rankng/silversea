// SIL-1398 (SS29-004 DSP-07) — xe ngoài gán nhà xe với BIỂN SỐ TRỐNG đọc
// trạng thái RIÊNG 'Chờ bổ sung biển' (Folio Ch.4 §4.1.3/§4.1.6 VERBATIM:
// "nhà xe ngoài chưa biển hiện gọn một nhãn `Chờ bổ sung biển`" — nhãn KB
// KHÔNG có 'số'; paraphrase 'Chờ bổ sung biển số' trong desc ticket bị loại
// để khớp spec gốc + QA acceptance #12149). Nhập biển xong → trạng thái hết
// chờ ('Đã điều xe'; biển là câu trả lời). Copy THỐNG NHẤT 'Chờ bổ sung
// biển' trên mọi bề mặt (status, chip K7.20, bộ lọc/counters, khe biển CUS) —
// đúng MỘT nhãn chờ cho trạng thái này.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DISPATCH_ISSUE_STATUS_LABELS,
  DispatchIssueStatusChip,
  deriveDispatchIssueStatus,
} from './DispatchIssueStatus';

describe('SIL-1398 — trạng thái riêng khi thiếu biển số', () => {
  it('biển trống (carrierAssigned, chưa vehicleAssigned) → AWAITING_PLATE đọc "Chờ bổ sung biển"', () => {
    expect(deriveDispatchIssueStatus({ vehicleAssigned: false, carrierAssigned: true, issued: false })).toBe('AWAITING_PLATE');
    expect(DISPATCH_ISSUE_STATUS_LABELS.AWAITING_PLATE).toBe('Chờ bổ sung biển');
    render(<DispatchIssueStatusChip status="AWAITING_PLATE" />);
    expect(screen.getByText('Chờ bổ sung biển')).toBeTruthy();
  });

  it('chip AWAITING_PLATE không còn đọc "Đã gán nhà xe · Chờ biển" (nhãn gộp cũ)', () => {
    const { container } = render(<DispatchIssueStatusChip status="AWAITING_PLATE" />);
    expect(container.textContent).not.toContain('Đã gán nhà xe · Chờ biển');
    // The OLD label string must never come back — 'Chờ bổ sung biển' is the
    // only waiting name (and it never contains the old 'Chờ biển').
    expect(container.textContent).not.toContain('Chờ biển');
    expect(container.textContent).toBe('Chờ bổ sung biển');
  });

  it('nhập biển xong → PLATED_NOT_ISSUED "Đã điều xe", hết nhãn chờ (biển là câu trả lời)', () => {
    expect(deriveDispatchIssueStatus({ vehicleAssigned: true, carrierAssigned: true, issued: false })).toBe('PLATED_NOT_ISSUED');
    const { container, rerender } = render(<DispatchIssueStatusChip status="PLATED_NOT_ISSUED" />);
    expect(container.textContent).toBe('Đã điều xe');
    rerender(<DispatchIssueStatusChip status="ISSUED" />);
    expect(container.textContent).toBe('Đã phát lệnh');
    expect(container.textContent).not.toContain('Chờ biển');
    expect(container.textContent).not.toContain('Chờ bổ sung');
  });

  it('lệnh xe ngoài đã phát khi còn thiếu biển giữ nhãn chờ cho tới khi có biển', () => {
    // The 'Vẫn phát lệnh?' confirm let the order out without a plate — the
    // row keeps reading 'Chờ bổ sung biển' (issued or not) until the plate
    // lands; an OWN order (always plated) keeps reading 'Đã phát lệnh'.
    expect(deriveDispatchIssueStatus({ vehicleAssigned: false, carrierAssigned: true, issued: true })).toBe('AWAITING_PLATE');
    // Acceptance did happen: driver accepted the plate-less order stays in
    // the waiting state too (external drivers don't use the app, so this is
    // the defensive arm).
    expect(deriveDispatchIssueStatus({ vehicleAssigned: false, carrierAssigned: true, issued: true, driverAccepted: true })).toBe('AWAITING_PLATE');
    // A plate-less order with NO bound carrier (degenerate legacy shape)
    // keeps the issued reading — the waiting chip needs the carrier fact.
    expect(deriveDispatchIssueStatus({ vehicleAssigned: false, carrierAssigned: false, issued: true })).toBe('ISSUED');
    // The summary chip ({vehicleAssigned, issued} only) is unchanged.
    expect(deriveDispatchIssueStatus({ vehicleAssigned: true, issued: true })).toBe('ISSUED');
  });
});

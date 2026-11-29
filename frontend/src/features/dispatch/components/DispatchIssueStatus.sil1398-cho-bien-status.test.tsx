// SIL-1398 (SS29-004 DSP-07) — xe ngoài gán nhà xe với BIỂN SỐ TRỐNG đọc
// trạng thái RIÊNG 'Chờ bổ sung biển số' (Folio), không còn 'Đã gán nhà xe ·
// Chờ biển'. Nhập biển xong → trạng thái hết chờ ('Đã điều xe'; biển là câu
// trả lời). Chip 'Chờ biển' K7.20 (chuyến đã phát lệnh) và bộ lọc/counters
// ('Đã gán nhà xe · Chờ biển') giữ nguyên hành vi — verify ticket:
// "gán nhà xe ngoài thiếu biển → 'Chờ bổ sung biển số', nhập biển xong →
// 'Chờ biển' đúng".
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DISPATCH_ISSUE_STATUS_LABELS,
  DispatchIssueStatusChip,
  deriveDispatchIssueStatus,
} from './DispatchIssueStatus';

describe('SIL-1398 — trạng thái riêng khi thiếu biển số', () => {
  it('biển trống (carrierAssigned, chưa vehicleAssigned) → AWAITING_PLATE đọc "Chờ bổ sung biển số"', () => {
    expect(deriveDispatchIssueStatus({ vehicleAssigned: false, carrierAssigned: true, issued: false })).toBe('AWAITING_PLATE');
    expect(DISPATCH_ISSUE_STATUS_LABELS.AWAITING_PLATE).toBe('Chờ bổ sung biển số');
    render(<DispatchIssueStatusChip status="AWAITING_PLATE" />);
    expect(screen.getByText('Chờ bổ sung biển số')).toBeTruthy();
  });

  it('chip AWAITING_PLATE không còn đọc "Đã gán nhà xe · Chờ biển"', () => {
    const { container } = render(<DispatchIssueStatusChip status="AWAITING_PLATE" />);
    expect(container.textContent).not.toContain('Đã gán nhà xe · Chờ biển');
    expect(container.textContent).not.toContain('Chờ biển');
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
});

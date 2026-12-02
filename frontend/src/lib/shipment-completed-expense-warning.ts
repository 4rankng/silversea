/**
 * SIL-1246 (KB §1.1.4) — khai chi phí trên lô đã hoàn thành: lưu KHÔNG bị
 * chặn nhưng mở form là phải có cảnh báo đối soát. Một chuỗi duy nhất cho
 * CẢ hai form khai chi phí — drawer 'Thêm khoản chi' của kế toán
 * (ExpenseCreateDrawer) và popup 'Khai báo chi phí' của Ops
 * (OpsExpenseFormModal) — để hai vai không bao giờ thấy hai lời cảnh báo
 * khác nhau trên cùng một tình huống lô COMPLETED.
 */
export const SHIPMENT_COST_LOCKED_MESSAGE = 'Lô hàng đã khóa chi phí. Cần Quản trị, Giám đốc hoặc Kế toán mở khóa (kèm lý do) để chỉnh sửa chi phí.';
export const SHIPMENT_COMPLETED_EXPENSE_WARNING =
  'Lô hàng đã hoàn thành — khoản chi vẫn được ghi nhận nhưng cần đối soát với kế toán. Số liệu đã quyết toán giữ nguyên; phần điều chỉnh được ghi nhận có kiểm soát.';

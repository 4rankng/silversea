/**
 * SIL-1448 round 3 (QA #13141) — định danh lái xe trùng tên.
 *
 * Round 2 thêm mã nhân viên nhưng QA chỉ ra hai người KHÁC NHAU có thể mang
 * CÙNG một mã (QAPAY1128 trên cả driver 42 lẫn 43) — mã đơn lẻ không phân
 * biệt được. Luật hiển thị hiện tại:
 * - Tên DUY NHẤT trong roster: dòng gọn "Mã NV: …" (giữ contract round 2).
 * - Trùng tên VÀ mã không phân biệt hết nhóm: mọi dòng trong nhóm mang đủ bộ
 *   nhận diện nghiệp vụ — Mã NV · SĐT · GPLX · Xe (biển số xe được phân
 *   công). Hai người khác nhau lệch nhau ở thuộc tính nghiệp vụ đầu tiên;
 *   CÙNG một người bị liệt kê hai lần thì hai dòng giống hệt nhau — đúng
 *   hai ca nghiệm thu, không bịa định danh.
 * - KHÔNG BAO GIỜ hiển thị khóa dòng kỹ thuật (id dòng, userId, truckId).
 *
 * Bộ nhận diện dùng chung cho 3 bề mặt: dòng danh sách (meta + aria-label),
 * option/field "Lái xe *" của hộp Ghi thanh toán lương, và dòng nhận diện
 * panel chi tiết — một luật, một định dạng.
 */

export interface SalaryDriverIdentity {
  id: number;
  name: string;
  code?: string | null;
  phone?: string | null;
  licenseNumber?: string | null;
  assignedTruckPlate?: string | null;
}

export interface IdentityPart {
  /** Label dòng ngắn (danh sách / panel): "Mã NV", "SĐT", "GPLX", "Xe". */
  label: string;
  /** Cách đọc cho aria-label: "mã nhân viên", "số điện thoại", … */
  spoken: string;
  value: string;
}

/** Bộ phận định danh của một lái xe trong roster đang xem (xem luật ở header). */
export function driverIdentityParts(
  entry: SalaryDriverIdentity,
  roster: SalaryDriverIdentity[],
): IdentityPart[] {
  const sameName = roster.filter((other) => other.name === entry.name);
  const codesDistinct = sameName.every(
    (other) => sameName.filter((candidate) => (candidate.code ?? '—') === (other.code ?? '—')).length === 1,
  );
  const parts: IdentityPart[] = [{ label: 'Mã NV', spoken: 'mã nhân viên', value: entry.code ?? '—' }];
  if (sameName.length > 1 && !codesDistinct) {
    parts.push(
      { label: 'SĐT', spoken: 'số điện thoại', value: entry.phone ?? '—' },
      { label: 'GPLX', spoken: 'giấy phép lái xe', value: entry.licenseNumber ?? '—' },
      { label: 'Xe', spoken: 'xe phụ trách', value: entry.assignedTruckPlate ?? '—' },
    );
  }
  return parts;
}

/** "Xem bảng công của {tên}, mã nhân viên {mã}, …" — aria nút dòng danh sách. */
export function driverListAriaLabel(
  entry: SalaryDriverIdentity,
  roster: SalaryDriverIdentity[],
): string {
  const spoken = driverIdentityParts(entry, roster)
    .map((part) => `${part.spoken} ${part.value}`)
    .join(', ');
  return `Xem bảng công của ${entry.name}, ${spoken}`;
}

/** "Tên · Mã · …" — option VÀ field đã chọn của hộp Ghi thanh toán lương. */
export function driverOptionLabel(
  entry: SalaryDriverIdentity,
  roster: SalaryDriverIdentity[],
): string {
  const values = driverIdentityParts(entry, roster).map((part) => part.value).join(' · ');
  return `${entry.name} · ${values}`;
}

/** "Mã NV: … · SĐT: …" — dòng nhận diện panel chi tiết (cùng luật với dòng). */
export function driverIdentityLine(
  entry: SalaryDriverIdentity,
  roster: SalaryDriverIdentity[],
): string {
  return driverIdentityParts(entry, roster)
    .map((part) => `${part.label}: ${part.value}`)
    .join(' · ');
}

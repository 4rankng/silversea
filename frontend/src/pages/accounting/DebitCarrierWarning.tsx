import type { ReactNode } from 'react';

/**
 * K2.45 — the carrier payment-term warning (hạn thanh toán chưa xác định).
 *
 * ONE shared face for both surfaces that quote the server's named reason:
 * the desktop board's Phương tiện cell and the phone lot card's face fact.
 * The reason string is quoted verbatim (SIL-1424: it never carries row ids);
 * the recovery guidance rides a disclosure so the warning itself stays one
 * readable line. null/absent keeps the surface silent — callers guard.
 */
export function DebitCarrierWarning({ warning }: { warning: string }): ReactNode {
  return (
    <span className="debit-carrier-warning">
      <span role="status">{warning}</span>
      <details className="debit-carrier-warning__recovery">
        <summary>Hướng dẫn khôi phục</summary>
        <p>
          Để khôi phục: tạo lại hoặc khôi phục nhà cung cấp liên kết tại danh mục Nhà cung cấp,
          rồi gắn lại liên kết NCC cho nhà xe — hạn thanh toán sẽ tự xác định lại.
        </p>
      </details>
    </span>
  );
}

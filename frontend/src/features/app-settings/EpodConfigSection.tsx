import { useEffect, useState } from 'react';
import { Loader2, Save, Truck } from 'lucide-react';
import { Panel } from '../../components/UI';
import { Alert } from '../../components/shared/Alert';
import { useAdminEpodConfig, useSaveEpodConfig } from '../../hooks/useEpodConfig';

/**
 * CR12-05 (SIL-1466) — the runtime e-POD completion switch
 * (`require_epod_on_complete`, app_settings `epod.require_on_complete`).
 * Toggling here needs no code change or deploy: OFF (UAT default) lets a
 * driver complete a trip with 0 e-POD photos; ON (Go-live) re-arms the
 * two-group evidence gate on the driver screens AND the server completion
 * endpoint. The three driver fee receipt-photo laws (Phí nâng / hạ / lưu
 * cont) are a separate mechanism and are NOT affected by this switch.
 */
export function EpodConfigSection() {
  const epodConfig = useAdminEpodConfig();
  const saveEpodConfig = useSaveEpodConfig();
  const [required, setRequired] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (epodConfig.data) setRequired(epodConfig.data.requireEpodOnComplete);
  }, [epodConfig.data]);

  const dirty = epodConfig.data != null && required !== epodConfig.data.requireEpodOnComplete;

  const save = async () => {
    setMessage(null);
    try {
      await saveEpodConfig.mutateAsync({ requireEpodOnComplete: required });
      setMessage('Đã lưu cấu hình e-POD — có hiệu lực ngay.');
    } catch {
      setMessage(null);
    }
  };

  return (
    <Panel
      title="Chứng từ e-POD khi hoàn tất chuyến"
      subtitle="Cờ runtime require_epod_on_complete — bật/tắt không cần sửa code hay deploy lại"
      action={<Truck size={18} className="cfg-panel-action-icon" />}
    >
      <div className="cfg-section" style={{ display: 'grid', gap: 14 }}>
        {epodConfig.isError && (
          <Alert
            variant="error"
            style="soft"
            action={
              <button type="button" className="btn btn--sm" onClick={() => void epodConfig.refetch()}>
                Thử lại
              </button>
            }
          >
            Chưa đọc được cấu hình e-POD hiện tại.
          </Alert>
        )}
        <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <input
            type="checkbox"
            checked={required}
            onChange={(event) => setRequired(event.target.checked)}
            aria-label="Bắt buộc ảnh e-POD khi hoàn tất chuyến (require_epod_on_complete)"
          />
          <span>
            <strong>Bắt buộc ảnh e-POD khi hoàn tất chuyến</strong>
            <br />
            <span style={{ color: 'var(--text-muted)' }}>
              TẮT (mặc định, giai đoạn UAT): Lái xe bấm được Hoàn tất với 0 ảnh e-POD, phần chứng từ
              hiển thị “Tùy chọn / Chưa có”. BẬT (Go-live): thiếu ảnh Phiếu bãi/phiếu hạ hoặc Biên bản
              giao nhận sẽ chặn nút Hoàn tất trên app Lái xe VÀ chặn cứng ở server — có hiệu lực ngay
              khi lưu. Phí nâng / Phí hạ / Phí lưu cont vẫn bắt buộc ảnh biên lai riêng, không bị ảnh hưởng.
            </span>
          </span>
        </label>
        {message && (
          <Alert variant="success" style="soft">{message}</Alert>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            disabled={!dirty || saveEpodConfig.isPending}
            onClick={() => void save()}
          >
            {saveEpodConfig.isPending ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
            Lưu cấu hình e-POD
          </button>
        </div>
      </div>
    </Panel>
  );
}

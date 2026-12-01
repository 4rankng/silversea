// Chấm công lái xe — the Điều vận grid. One cell per calendar day, one
// character per cell (K/Q/Đ/L/N/P), running totals under the board. Sundays
// are marked and never count as an attended day; the trips still record.
//
// Design: the shared record-table base + ops-table typography (no page-local
// table skin) and the shared SummaryRail — see docs/design-system/03.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Role, TIMESHEET_SYMBOL_RULES, computeTimesheetSalary, countDayTrips, countDayWorkday, type TimesheetSymbol, type TimesheetSalaryMode } from '@tingting/shared';
import { ChevronLeft, ChevronRight, Save } from 'lucide-react';

import { Btn, Modal, PageHeader } from '../components/UI';
import { EmptyState, NumberField, SummaryRail } from '../design-system';
import { formatMoney } from '../lib/format';
import { UuiSelectField } from '../design-system/forms/UuiSelectField';
import { useMonthRoute } from '../design-system/hooks/useMonthRoute';
import { useAuth } from '../hooks/useAuth';
import { getModernRole } from '../lib/role-helpers';
import { TimesheetGridCell, type TimesheetMove } from '../features/timesheet/TimesheetGrid';
import { SALARY_MODE_LABELS, SALARY_MODE_OPTIONS } from '../features/timesheet/salary-modes';
import { qk } from '../api/keys';
import {
  createTimesheetMonth,
  listTimesheetDrivers,
  listTimesheetMonths,
  saveTimesheetDays,
  updateTimesheetMode,
  type TimesheetDayCell,
  type TimesheetMonth,
} from '../api/timesheetClient';
import { toastActionError } from '../lib/api/action-error';
import { useToast } from '../components/shared';
import '../styles/record-table.css';
import '../styles/operational-table-typography.css';
import './TimesheetGridPage.css';

const COLUMN_COUNT = 7;
// SIL-968 — cột Chủ nhật ('CN', cột cuối theo WEEKDAY_LABELS) tô nền vàng dọc
// toàn cột: td của cột này mang data-sunday-col để TimesheetGridPage.css tô cả
// ô đệm đầu/cuối tháng, không chỉ ô có ngày. (P2-08, audit 2026-11-27: nhãn
// cột đổi 'T1' → 'CN' — máy móc Chủ nhật still keys on the column INDEX.)
const SUNDAY_COLUMN_INDEX = COLUMN_COUNT - 1;

export default function TimesheetGridPage() {
  const { month, year, goPrev, goNext } = useMonthRoute();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // FB-101 — kế toán xem được lưới (mục không còn bị ẩn) nhưng KHÔNG ghi ký
  // hiệu: backend chặn ghi lưới ngoài nhóm ghi lưới (gridEditors). Ô để
  // read-only, nút "Lưu lưới" chỉ hiện cho vai trò ghi được.
  const { user } = useAuth();
  // SIL-862 — ghế thao tác lưới gồm cả Vận hành (OPS, tài khoản repro hoangnh
  // NV003); getModernRole để seat legacy FORWARDER cũng đúng ghế OPS.
  const seat = getModernRole(user?.role ?? '');
  const canEditGrid = seat === Role.ADMIN || seat === Role.MANAGER || seat === Role.DISPATCHER || seat === Role.OPS;
  // SIL-842 (CR-008 Task 2.2) — mở bảng chấm công KHÔNG còn là việc riêng của
  // kế toán (FB-102 superseded): mọi vai trò thao tác lưới mở được, người
  // thao tác mở trang là lưới tháng tự khởi tạo (POST /months boardOpeners).
  // Dialog vẫn cho phép chủ động chọn hình thức lương khi mở bằng tay.
  const canOpenBoard = seat === Role.ADMIN || seat === Role.MANAGER || seat === Role.ACCOUNTANT || seat === Role.DISPATCHER || seat === Role.OPS;
  // SIL-1433 — sửa hình thức lương của tháng ĐÃ MỞ là việc kế toán: gate chủ
  // ý hẹp hơn canOpenBoard — Điều vận/OPS thao tác lưới được nhưng không đụng
  // tiền của tháng có sẵn (PATCH /timesheet/months/:id/mode).
  const canEditMode = seat === Role.ADMIN || seat === Role.MANAGER || seat === Role.ACCOUNTANT;
  const cellRefs = useRef<Array<HTMLInputElement | null>>([]);

  const [driverId, setDriverId] = useState<number | null>(null);
  // SIL-1479 (ATT-01, Folio ch.6) — MỖI lần chọn lái xe (kể cả chọn lại chính
  // lái xe đó) là một lần thử mở lưới mới: React bỏ qua setState cùng giá trị,
  // nonce đi kèm để effect tự khởi tạo chạy lại khi người dùng chọn lại.
  const [selectNonce, setSelectNonce] = useState(0);
  const selectDriver = (id: number) => {
    setSelectNonce(n => n + 1);
    setDriverId(id);
  };
  // Keyed by period+driver: a month switch must not carry October's edits into
  // November's grid (the service rejects the cross-month batch as 400).
  const [pending, setPending] = useState<Record<string, TimesheetSymbol | null>>({});
  // SIL-1433 — editTarget ≠ null: dialog FB-103 đang sửa hình thức lương của
  // tháng CÓ SẴN (PATCH /months/:id/mode) thay vì mở bảng mới (POST /months).
  const [editTarget, setEditTarget] = useState<number | null>(null);
  const driversQuery = useQuery({
    queryKey: qk.timesheet.drivers(year, month),
    queryFn: () => listTimesheetDrivers(year, month),
  });

  const activeDriverId = driverId ?? driversQuery.data?.[0]?.id ?? null;
  const activeDriver = driversQuery.data?.find(row => row.id === activeDriverId) ?? null;
  // Month navigation keeps the component mounted, so unsaved edits are
  // dropped explicitly when the period changes rather than leaking into the
  // next month (the service would reject the cross-month batch as 400).
  const periodKey = `${year}-${month}:${activeDriverId ?? 'none'}`;
  // SIL-1433 — tháng/lái xe đổi: phiên sửa hình thức lương (nếu đang mở)
  // hủy cùng pending, không kéo chế độ sửa sang tháng khác.
  useEffect(() => { setPending({}); setEditTarget(null); }, [periodKey]);


  const monthQuery = useQuery({
    queryKey: qk.timesheet.month(activeDriverId, year, month),
    queryFn: () => listTimesheetMonths(year, month).then(rows =>
      rows.find(row => row.id === activeDriver?.monthId) ?? null),
    enabled: activeDriverId !== null,
  });

  // SIL-842 (CR-008 Task 2.2) — tự khởi tạo lưới chấm công của tháng đang xem
  // khi mở trang: Điều vận không phải đợi kế toán mở bảng nữa. Không gửi
  // salaryMode — service chốt theo chế độ mặc định của chính lái xe (FB-103).
  // Dialog "Mở bảng chấm công" vẫn là đường mở bằng tay (kế toán chủ động chọn
  // hình thức lương, hoặc tự khởi tạo lỗi thì vai trò thao tác tự mở lại).
  //
  // SIL-1479 (ATT-01, Folio ch.6) — hai sửa:
  // 1. Mọi ghế mở được bảng (canOpenBoard, gồm cả Kế toán) đều tự mở lưới khi
  //    chọn lái xe — trước đây Kế toán (ngoài canEditGrid) luôn thấy "thiếu
  //    lưới" + nút mở thủ công, lưới chỉ mở sau xác nhận dialog.
  // 2. Khóa chống bắn kép chỉ sống khi ĐANG POST hoặc lần thử trước THÀNH CÔNG
  //    (thành công thì monthId khác null nên effect tự dừng); lỗi thì gỡ khóa
  //    để CHỌN LẠI xe là tự thử mở lại, không kẹt ở dialog khởi tạo thủ công.
  const autoInitInFlight = useRef(new Set<string>());
  const autoInitMutation = useMutation({
    mutationFn: (input: { driverId: number; year: number; month: number }) => createTimesheetMonth(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.timesheet.all });
    },
    onError: (error, variables) => {
      autoInitInFlight.current.delete(`${variables.year}-${variables.month}:${variables.driverId}`);
      toastActionError(toast, 'Khởi tạo bảng chấm công', error, 'Không khởi tạo được bảng chấm công.');
    },
  });
  useEffect(() => {
    if (!canOpenBoard) return;
    if (activeDriverId === null || !driversQuery.isSuccess || !monthQuery.isSuccess) return;
    if (activeDriver?.monthId != null) return;
    const key = `${year}-${month}:${activeDriverId}`;
    if (autoInitInFlight.current.has(key)) return;
    autoInitInFlight.current.add(key);
    autoInitMutation.mutate({ driverId: activeDriverId, year, month });
  }, [canOpenBoard, selectNonce, activeDriverId, activeDriver?.monthId, driversQuery.isSuccess, monthQuery.isSuccess, year, month, autoInitMutation.mutate]);

  // Local edits layer over the saved month so typing never waits on the network.
  const timesheet: TimesheetMonth | null = monthQuery.data ?? null;
  // SIL-1500 (ATT-04) — a reconciled month is read-only for EVERY role: the
  // cells close, the Lưu button disappears, and the banner names the unlock
  // path (Accounting mở lại kỳ) instead of a silent 409 after save.
  const reconciled = timesheet?.status === 'RECONCILED';
  const days: TimesheetDayCell[] = useMemo(() => (timesheet?.days ?? []).map(day => (
    // Trips are recomputed from the LOCAL symbol, so the running totals follow
    // the keystroke instead of waiting for the save round-trip.
    day.workDate in pending
      // A cell the dispatcher just typed is THEIRS: the backend records it as
      // MANUAL on save, so the marker must not still say "auto" meanwhile.
      ? { ...day, symbol: pending[day.workDate], source: 'MANUAL' as const, trips: countDayTrips({ symbol: pending[day.workDate], workDate: day.workDate, tripAdjustment: day.tripAdjustment }) }
      : day
  )), [timesheet, pending]);

  const saveMutation = useMutation({
    mutationFn: (changes: Array<{ workDate: string; symbol: TimesheetSymbol | null }>) => {
      if (!timesheet) throw new Error('Chưa có bảng chấm công cho lái xe này.');
      // SIL-1500 (ATT-04) — belt behind the hidden button: a page left open
      // across a reconcile still refuses loudly instead of silently no-oping.
      if (timesheet.status === 'RECONCILED') throw new Error('Tháng đã đối chiếu — mở lại trước khi sửa lưới.');
      return saveTimesheetDays(timesheet.id, changes);
    },
    onSuccess: (saved, sentChanges) => {
      // Drop only what was SENT — a symbol typed while the request was in
      // flight must survive, or the operator's keystroke silently reverts.
      setPending(current => {
        const rest = { ...current };
        for (const change of sentChanges) delete rest[change.workDate];
        return rest;
      });
      queryClient.setQueryData(qk.timesheet.month(saved.driverId, saved.year, saved.month), saved);
      void queryClient.invalidateQueries({ queryKey: qk.timesheet.all });
    },
    onError: (error) => toastActionError(toast, 'Lưu lưới chấm công', error, 'Không lưu được lưới chấm công.'),
  });

  const dirty = Object.keys(pending).length > 0;

  // SIL-842 — tháng chưa có bảng thì vai trò thao tác mở bảng ngay tại đây
  // (POST /months boardOpeners; auto-init ở trên đã mở sẵn cho đa số trường
  // hợp — đây là đường mở bằng tay khi tự khởi tạo lỗi hoặc kế toán chủ động).
  // FB-103 (card 141026230800) — mở bảng = chọn hình thức lương của lái xe.
  const [boardFormOpen, setBoardFormOpen] = useState(false);
  const [boardMode, setBoardMode] = useState<TimesheetSalaryMode>('PER_TRIP');
  const [boardDailyBase, setBoardDailyBase] = useState<number | ''>('');
  const [boardFlatAmount, setBoardFlatAmount] = useState<number | ''>('');
  const openBoardMutation = useMutation({
    mutationFn: () => {
      if (activeDriverId === null) throw new Error('Chọn lái xe trước khi mở bảng chấm công.');
      return createTimesheetMonth({
        driverId: activeDriverId,
        year,
        month,
        salaryMode: boardMode,
        ...(boardMode === 'PER_TRIP'
          ? { dailyBase: boardDailyBase === '' ? null : boardDailyBase }
          : { flatAmount: boardFlatAmount === '' ? null : boardFlatAmount }),
      });
    },
    onSuccess: () => {
      setBoardFormOpen(false);
      void queryClient.invalidateQueries({ queryKey: qk.timesheet.all });
    },
    onError: (error) => toastActionError(toast, 'Mở bảng chấm công', error, 'Không mở được bảng chấm công.'),
  });

  // SIL-1433 — lưu sửa hình thức lương của tháng đã mở: cùng form FB-103,
  // PATCH thay POST. RECONCILED bị server từ chối → toast lỗi là hành vi
  // chấp nhận của wave này (không có flow mở lại).
  const updateModeMutation = useMutation({
    mutationFn: () => {
      if (editTarget === null) throw new Error('Chưa chọn bảng chấm công để sửa.');
      return updateTimesheetMode(editTarget, {
        salaryMode: boardMode,
        ...(boardMode === 'PER_TRIP'
          ? { dailyBase: boardDailyBase === '' ? null : boardDailyBase }
          : { flatAmount: boardFlatAmount === '' ? null : boardFlatAmount }),
      });
    },
    onSuccess: (saved) => {
      setBoardFormOpen(false);
      setEditTarget(null);
      queryClient.setQueryData(qk.timesheet.month(saved.driverId, saved.year, saved.month), saved);
      void queryClient.invalidateQueries({ queryKey: qk.timesheet.all });
    },
    onError: (error) => toastActionError(toast, 'Sửa hình thức lương', error, 'Không sửa được hình thức lương.'),
  });

  function moveFocus(fromIndex: number, move: TimesheetMove) {
    const target = Math.min(Math.max(fromIndex + move, 0), days.length - 1);
    cellRefs.current[target]?.focus();
  }

  function enterSymbol(workDate: string, symbol: TimesheetSymbol | null) {
    setPending(current => ({ ...current, [workDate]: symbol }));
  }

  // SIL-1429 — stepper ‹ › duyệt driversQuery.data theo thứ tự trả về, vòng
  // đầu↔cuối (modulo hai chiều); selectDriver là đường đổi lái xe duy nhất,
  // pending tự reset theo periodKey. SIL-1479 — chọn lại xe (kể cùng xe) vẫn
  // kích hoạt thử mở lưới.
  function stepDriver(delta: 1 | -1) {
    const drivers = driversQuery.data ?? [];
    if (drivers.length === 0) return;
    const index = drivers.findIndex(row => row.id === activeDriverId);
    const next = drivers[(((index === -1 ? 0 : index) + delta) % drivers.length + drivers.length) % drivers.length];
    selectDriver(next.id);
  }

  const weeks = useMemo(() => (days.length > 0 ? chunkDays(days) : []), [days]);

  // SIL-1428 — dải tóm tắt tính LIVE từ lưới merged saved+pending: mỗi con
  // số (KPI lẫn rail ký hiệu) theo ngay keystroke, hết lệch saved/unsaved
  // trên cùng một dải. `days` là cả tháng nên standardDays tự suy đúng bên
  // trong máy tính (ngày chuẩn T2–T7).
  const salary = useMemo(
    () => computeTimesheetSalary({ days, mode: timesheet?.salaryMode ?? 'PER_TRIP' }),
    [days, timesheet?.salaryMode],
  );

  return (
    <div className="ts-page">
      <PageHeader
        title="Chấm công lái xe"
        action={
          // SIL-1299 — icon nằm ở slot iconLeading (sibling của label span),
          // không truyền trong children: preflight để svg display:block
          // trong label span sẽ tách icon xuống dòng trên chữ.
          canEditGrid && !reconciled ? (
            <Btn icon={<Save size={16} aria-hidden="true" />} onClick={() => saveMutation.mutate(Object.entries(pending).map(([workDate, symbol]) => ({ workDate, symbol })))} disabled={!dirty || saveMutation.isPending}>
              Lưu lưới
            </Btn>
          ) : undefined
        }
      />

      {/* SIL-1500 (ATT-04) — reconciled month: the state is visible BEFORE
          anyone types; the grid is read-only and the unlock path is named. */}
      {reconciled && (
        <p className="ts-page__reconciled-banner" role="status">
          Tháng đã đối chiếu — lưới chỉ xem. Kế toán chọn “Mở lại kỳ” để cho phép sửa.
        </p>
      )}

      {/* SIL-1429 — cụm 'lưới của ai, tháng nào' một hàng: month picker ·
          stepper ‹ › · select lái xe · pill biển số. Modifier class — base
          .ts-toolbar (space-between) giữ nguyên cho đối chiếu/báo cáo tháng
          dùng chung sheet này. */}
      <div className="ts-toolbar ts-toolbar--cluster">
        <div className="ts-month-picker">
          <button className="btn btn--ghost btn--icon btn--sm" onClick={goPrev} aria-label="Tháng trước">
            <ChevronLeft size={16} />
          </button>
          <span className="ts-period">{`Tháng ${String(month).padStart(2, '0')}/${year}`}</span>
          <button className="btn btn--ghost btn--icon btn--sm" onClick={goNext} aria-label="Tháng sau">
            <ChevronRight size={16} />
          </button>
        </div>
        {(driversQuery.data ?? []).length > 0 && (
          <>
            <div className="ts-driver-step">
              <button type="button" className="btn btn--ghost btn--icon btn--sm" onClick={() => stepDriver(-1)} aria-label="Tài xế trước">
                <ChevronLeft size={16} />
              </button>
              <button type="button" className="btn btn--ghost btn--icon btn--sm" onClick={() => stepDriver(1)} aria-label="Tài xế sau">
                <ChevronRight size={16} />
              </button>
            </div>
            <div className="ts-driver-select">
              <UuiSelectField
                label="Chọn lái xe"
                hideLabel
                ariaLabel="Chọn lái xe"
                value={activeDriverId === null ? '' : String(activeDriverId)}
                onChange={event => selectDriver(Number(event.target.value))}
                options={(driversQuery.data ?? []).map(driver => ({ value: String(driver.id), label: driver.name }))}
              />
            </div>
            {/* FB-104 — plateNumber có sẵn trên TimesheetDriverRow; null → pill ẩn.
                KHÔNG completion badge 'Đã chấm x/y' — cần BE mới (ngoài wave này). */}
            {activeDriver?.plateNumber && (
              <span className="ts-driver-plate">{activeDriver.plateNumber}</span>
            )}
          </>
        )}
      </div>

      {!timesheet && (
        <div className="ts-empty-card">
          <EmptyState
            context="salary"
            title={`Chưa có bảng chấm công tháng ${String(month).padStart(2, '0')}/${year}`}
            // SIL-842 — bỏ luật "Kế toán mở bảng trước" (FB-102 superseded): Điều
            // vận tự khởi tạo khi mở trang, nút mở bằng tay sẵn cho mọi vai trò
            // thao tác lưới. Đang tự khởi tạo thì không mời bấm nữa.
            description={autoInitMutation.isPending
              ? 'Đang khởi tạo bảng chấm công…'
              : 'Mở bảng chấm công để khởi tạo lưới cho lái xe trong tháng này.'}
            action={
              canOpenBoard && activeDriverId !== null && !autoInitMutation.isPending ? (
                <Btn
                  onClick={() => {
                    // FB-103 (ticket 171026215600) — mở dialog với chế độ mặc định
                    // của lái xe (đặt ở dialog "Sửa lương cứng" / sửa lái xe), kế
                    // toán vẫn đổi được từng tháng ngay trong dialog này.
                    setBoardMode(activeDriver?.defaultSalaryMode ?? 'PER_TRIP');
                    // SIL-1433 — chế độ TẠO bảng luôn khởi mức trống và chế
                    // độ tạo: không kéo mức/chế độ sửa của một phiên trước
                    // vào POST /months.
                    setBoardDailyBase('');
                    setBoardFlatAmount('');
                    setEditTarget(null);
                    setBoardFormOpen(true);
                  }}
                >
                  Mở bảng chấm công
                </Btn>
              ) : undefined
            }
          />
        </div>
      )}

      {timesheet && (
        <>
          <p className="ts-legend">
            {(['K', 'Q', 'Đ', 'L', 'N', 'P'] as TimesheetSymbol[]).map(symbol => (
              // SIL-802 — chữ Q của legend mặc màu xanh dương như ô Q trên
              // lưới (trước giờ span legend không có rule ký hiệu nào nên Q
              // rơi vào mực mặc định — QA đo rgb(96,103,105)).
              // SIL-841 (QA fd0f7f14) — legend mang chú thích ngày công:
              // L/P '+ngày công', N '−1 ngày phép (sau ngày đầu)'.
              <span key={symbol}><b className={symbol === 'Q' ? 'ts-legend-sym--q' : undefined}>{symbol}</b> {TIMESHEET_SYMBOL_RULES[symbol].label} ({TIMESHEET_SYMBOL_RULES[symbol].summaryTrips} chuyến{TIMESHEET_SYMBOL_RULES[symbol].workdayNote ? ` · ${TIMESHEET_SYMBOL_RULES[symbol].workdayNote}` : ''})</span>
            ))}
            {/* SIL-841 round (QA 16/11 23:12, build dd198999) — the Chủ nhật
                rule lived only in the cell tooltip; QA expects it as a legend
                line like the monthly report's. */}
            <span>Chủ nhật — nền vàng, ghi chuyến, không tính ngày công</span>
            {/* SIL-1430 — quy ước bàn phím thành một mục legend cuối; nowrap
                ≥769px một mảnh theo luật SIL-1299 của cùng sheet. */}
            <span>Gõ phím K Q Đ L N P · Enter ô kế tiếp · Backspace về ô trước · Esc xóa</span>
          </p>

          <p className="ts-hint">
            {`Hình thức lương: ${SALARY_MODE_LABELS[timesheet.salaryMode]}`}
            {/* Card 191026160000 (§1): money always prints grouped —
                "18.500.000 ₫", never the raw integer. */}
            {timesheet.salaryMode === 'PER_TRIP' && timesheet.dailyBase !== null ? ` · Lương ngày ${formatMoney(timesheet.dailyBase)} ₫` : ''}
            {timesheet.salaryMode === 'FLAT_MONTHLY' && timesheet.flatAmount !== null ? ` · Lương tháng ${formatMoney(timesheet.flatAmount)} ₫` : ''}
            {/* SIL-1433 — Sửa hình thức lương của tháng ĐÃ MỞ ngay tại hint:
                seed TỪ tháng đang mở (không phải chế độ mặc định của lái xe),
                kế toán thấy đúng mức hiện tại trước khi đổi. */}
            {canEditMode && (
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setBoardMode(timesheet.salaryMode);
                  setBoardDailyBase(timesheet.dailyBase ?? '');
                  setBoardFlatAmount(timesheet.flatAmount ?? '');
                  setEditTarget(timesheet.id);
                  setBoardFormOpen(true);
                }}
              >
                Sửa
              </button>
            )}
          </p>

          <div className="record-table-wrap">
              <table className="record-table ops-table ts-grid">
                <caption className="sr-only">Lưới chấm công tháng {month}/{year}</caption>
                <thead>
                  <tr>
                    <th scope="col">Ngày</th>
                    {WEEKDAY_LABELS.map(label => (
                      <th key={label} scope="col">{label}</th>
                    ))}
                    <th scope="col">Chuyến</th>
                    {/* SIL-1432 — cột Công theo tuần cạnh Chuyến: đối chiếu
                        nhanh với KPI Ngày công không cần đếm ô. countDayWorkday
                        tự loại Chủ nhật và ký hiệu N; ô đệm null cộng 0. */}
                    <th scope="col">Công</th>
                  </tr>
                </thead>
                <tbody>
                  {weeks.map((week, weekIndex) => (
                    <tr key={weekIndex}>
                      <th scope="row">{`Tuần ${weekIndex + 1}`}</th>
                      {week.map((day, columnIndex) => (
                        <td
                          key={day?.workDate ?? `blank-${weekIndex}-${columnIndex}`}
                          data-label={day?.workDate}
                          /* SIL-1259 — nhãn HIỂN THỊ ngày (dd/mm, gọn vừa ô);
                             data-label giữ ISO cho hợp đồng máy (test
                             data-sunday-col). */
                          data-day-label={day ? `${day.workDate.slice(8, 10)}/${day.workDate.slice(5, 7)}` : undefined}
                          data-sunday-col={columnIndex === SUNDAY_COLUMN_INDEX ? 'true' : undefined}
                        >
                          {day && (
                            <TimesheetGridCell
                              day={day}
                              readOnly={!canEditGrid || reconciled}
                              registerRef={element => {
                                cellRefs.current[days.findIndex(row => row.workDate === day.workDate)] = element;
                              }}
                              onEnter={enterSymbol}
                              onMove={move => moveFocus(days.findIndex(row => row.workDate === day.workDate), move)}
                            />
                          )}
                        </td>
                      ))}
                      <td className="num">{week.reduce((sum, day) => sum + (day?.trips ?? 0), 0)}</td>
                      <td className="num">{week.reduce((sum, day) => sum + (day ? countDayWorkday(day) : 0), 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

          {/* SIL-1428 — hai dải tách rõ nguồn, cùng tính LIVE: KPI 3 ô
              (variant="kpi" SIL-1412) và rail 6 ký hiệu. Cả hai vẫn giữ
              class/DOM .summary-rail — hợp đồng CSS SIL-1299 (3 cột ≥641px,
              border-top hàng) và TimesheetGridPage.styles.test.ts pass
              KHÔNG sửa. */}
          <SummaryRail
            variant="kpi"
            ariaLabel="Tổng chấm công tháng"
            items={[
              { label: 'Tổng chuyến', value: salary.trips, note: `K ${salary.symbolDays.K} · Q ${salary.symbolDays.Q} · Đ ${salary.symbolDays['Đ']}` },
              { label: 'Ngày công', value: salary.workdays, note: `${salary.workdays}/${salary.standardDays} ngày chuẩn T2–T7 · Chủ nhật không tính` },
              { label: 'Ngày công lương', value: salary.paidSalaryDays, note: '= ngày chuẩn − ngày nghỉ N vượt miễn trừ' },
            ]}
          />
          <SummaryRail
            ariaLabel="Số ngày theo ký hiệu"
            items={(['K', 'Q', 'Đ', 'L', 'N', 'P'] as TimesheetSymbol[])
              .map(symbol => ({ label: TIMESHEET_SYMBOL_RULES[symbol].label, value: salary.symbolDays[symbol] }))}
          />
        </>
      )}

      {/* FB-103 — mở bảng = chọn hình thức lương của lái xe (POST /months);
          SIL-1433 — editTarget ≠ null thì cùng dialog ở chế độ SỬA tháng đã
          mở: title 'Sửa hình thức lương', nút Lưu gọi PATCH /mode. */}
      <Modal
        isOpen={boardFormOpen}
        title={editTarget === null ? 'Mở bảng chấm công' : 'Sửa hình thức lương'}
        onClose={() => {
          setBoardFormOpen(false);
          if (editTarget !== null) setEditTarget(null);
        }}
        footer={(
          <>
            <button
              type="button"
              className="btn btn--secondary"
              disabled={openBoardMutation.isPending || updateModeMutation.isPending}
              onClick={() => {
                setBoardFormOpen(false);
                if (editTarget !== null) setEditTarget(null);
              }}
            >Hủy</button>
            <button
              type="button"
              className="btn btn--primary"
              disabled={openBoardMutation.isPending || updateModeMutation.isPending}
              onClick={() => (editTarget === null ? openBoardMutation.mutate() : updateModeMutation.mutate())}
            >
              {editTarget === null
                ? (openBoardMutation.isPending ? 'Đang mở bảng…' : 'Mở bảng')
                : (updateModeMutation.isPending ? 'Đang lưu…' : 'Lưu')}
            </button>
          </>
        )}
      >
        <div className="ts-mode-form">
          <UuiSelectField
            label="Hình thức lương"
            value={boardMode}
            onChange={event => setBoardMode(event.target.value as TimesheetSalaryMode)}
            options={SALARY_MODE_OPTIONS}
          />
          {boardMode === 'PER_TRIP' ? (
            <NumberField controlSize="sm" label="Lương ngày (₫)" value={boardDailyBase} min={0} step={1} grouped onChange={setBoardDailyBase} />
          ) : (
            <NumberField controlSize="sm" label="Lương tháng cố định (₫)" value={boardFlatAmount} min={0} step={1} grouped onChange={setBoardFlatAmount} />
          )}
          <p className="ts-hint">Để trống nếu chưa có mức — hệ thống cảnh báo tới khi kế toán nhập.</p>
        </div>
      </Modal>
    </div>
  );
}

/** Vietnamese weekday headers, Monday (T2) first — the grid's column order.
 *  P2-08 (audit 2026-11-27): the Sunday header reads 'CN' (Chủ nhật) instead
 *  of the cryptic 'T1'; the sunday machinery keys on the column INDEX, so
 *  this is a label-only change. */
const WEEKDAY_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

/**
 * The month laid out as weeks of 7, Monday first. The first week is padded so
 * day 1 sits under its own weekday column; `null` marks a pad cell.
 */
function chunkDays<T extends { workDate: string }>(days: T[]): Array<Array<T | null>> {
  const leading = (new Date(`${days[0].workDate}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weeks: Array<Array<T | null>> = [];
  let current: Array<T | null> = Array.from({ length: leading }, () => null);
  for (const day of days) {
    current.push(day);
    if (current.length === COLUMN_COUNT) {
      weeks.push(current);
      current = [];
    }
  }
  if (current.length > 0) weeks.push([...current, ...Array.from({ length: COLUMN_COUNT - current.length }, () => null)]);
  return weeks;
}
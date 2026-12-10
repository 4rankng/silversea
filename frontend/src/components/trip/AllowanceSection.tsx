import React from "react";
import { computeRoadAllowance, computeTripDriverSalary } from "@tingting/shared";
import { useTripFormContext } from "../../hooks/useTripFormContext";
import { CheckboxCard } from "./CheckboxCard";
import { InputWithPrefix } from "./InputWithPrefix";
import { REASON_MAX_LENGTH } from "../reason-prompt";
import "./AllowanceSection.css";
import { formatMoney } from '../../lib/format';

export function AllowanceSection() {
  const form = useTripFormContext();
  const {
    tollsDiscount, setTollsDiscount,
    tollsAddition, setTollsAddition,
    tollsStations, setTollsStations,
    hasReturnCargo, setHasReturnCargo,
    driverSalary, setDriverSalary,
    twoPointDeliveryBonus, setTwoPointDeliveryBonus,
    vehicleShiftAllowance, setVehicleShiftAllowance,
    twoPointDeliveryDefault, vehicleShiftDefault,
    revenueEmptyReturn, setRevenueEmptyReturn,
    revenueCombine, setRevenueCombine,
    revenueOverrideReason, setRevenueOverrideReason,
    revenueOverrideRequired,
    customerCommission, setCustomerCommission,
    tripWageDays, setTripWageDays,
    driverBaseSalary,
    suggestedPrice,
    containerCount,
    roadAllowanceOverride, setRoadAllowanceOverride,
    roadAllowanceBaseApplied,
    tollPerStationApplied,
    returnCargoBonusApplied,
  } = form;

  const computedRoadAllowanceHint = React.useMemo(() => {
    if (!roadAllowanceBaseApplied) return null;
    return computeRoadAllowance({
      base: Number(roadAllowanceBaseApplied) || 0,
      tollsDiscount: Number(tollsDiscount) || 0,
      tollsAddition: Number(tollsAddition) || 0,
      tollsStations: Number(tollsStations) || 0,
      tollPerStation: tollPerStationApplied ?? 0,
      returnCargoBonus: returnCargoBonusApplied ?? 0,
      hasReturnCargo,
    });
  }, [roadAllowanceBaseApplied, tollsDiscount, tollsAddition, tollsStations, hasReturnCargo, tollPerStationApplied, returnCargoBonusApplied]);

  return (
    <div style={{ marginBottom: 0 }}>
      <div style={{ marginBottom: 14 }}>
        <span className="typo-eyebrow">Chi phí đường bộ & Doanh thu</span>
      </div>

      <div className="as-row">
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Tổng tiền đi đường (₫)</label>
          <InputWithPrefix
            value={tollsAddition}
            onChange={setTollsAddition}
            placeholder="Ví dụ: 2.700.000"
            prefix="₫"
            mono
            type="money"
            style={{ width: "100%" }}
          />
        </div>
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Tiền vé (công ty) đã thanh toán (₫)</label>
          <InputWithPrefix
            value={tollsDiscount}
            onChange={setTollsDiscount}
            placeholder="Ví dụ: 400.000"
            prefix="₫"
            mono
            type="money"
            style={{ width: "100%" }}
          />
        </div>
      </div>

      <div style={{ fontSize: 'var(--text-body-size)', color: "var(--fg-2)", marginTop: -6, marginBottom: 14, fontWeight: 600, display: "flex", gap: 6 }}>
        <span>Lái xe thực lĩnh:</span>
        <span style={{ color: "var(--brand, #10B981)", fontFamily: "var(--font-data)" }}>
          {(() => {
            const base = Number(roadAllowanceBaseApplied) || 0;
            const discount = Number(tollsDiscount) || 0;
            const addition = Number(tollsAddition) || 0;
            const stations = Number(tollsStations) || 0;
            const perStation = tollPerStationApplied ?? 55000;
            const returnBonus = hasReturnCargo ? (returnCargoBonusApplied ?? 300000) : 0;
            const tongTien = addition > 0 ? (addition + returnBonus) : (base - (stations * perStation) + returnBonus);
            const salary = Number(driverSalary) || 0;
            const twoPoint = Number(twoPointDeliveryBonus) || 0;
            const shift = Number(vehicleShiftAllowance) || 0;
            return Math.max(0, tongTien + salary + twoPoint + shift - discount).toLocaleString("vi-VN");
          })()} ₫
        </span>
      </div>

      <div className="as-row">
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Số trạm thu phí (Trạm)</label>
          <input
            className="input"
            type="number"
            placeholder="Ví dụ: 4"
            value={tollsStations}
            onChange={(e) => setTollsStations(e.target.value)}
            style={{ width: "100%" }}
          />
        </div>
        <div className="field as-return-cargo-field">
          <CheckboxCard
            id="cb-return"
            checked={hasReturnCargo}
            onChange={setHasReturnCargo}
            label="Chuyến về có hàng"
            description={returnCargoBonusApplied != null
              ? `Cộng ${returnCargoBonusApplied.toLocaleString("vi-VN")} ₫ vào tiền đi đường`
              : undefined}
          />
        </div>
      </div>

      <div className="as-row">
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Điều chỉnh tiền đi đường (₫)</label>
          <div className="as-input-wrapper">
            <InputWithPrefix
              value={roadAllowanceOverride}
              onChange={setRoadAllowanceOverride}
              placeholder="Để trống = tự tính"
              prefix="₫"
              mono
              type="money"
              style={{ width: "100%" }}
            />
            {computedRoadAllowanceHint !== null && (
              <div style={{ fontSize: 'var(--text-caption-size)', lineHeight: 1.35, color: "var(--fg-3)", marginTop: 4 }}>
                Tự tính: {computedRoadAllowanceHint.toLocaleString("vi-VN")} ₫
                {roadAllowanceOverride && Number(roadAllowanceOverride) !== computedRoadAllowanceHint && (
                  <span style={{ color: "var(--warning-text)", marginLeft: 8 }}>
                    Đã điều chỉnh
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Tiền lương lái xe (₫)</label>
          <InputWithPrefix
            value={driverSalary}
            onChange={setDriverSalary}
            placeholder="Ví dụ: 850.000"
            prefix="₫"
            mono
            type="money"
            style={{ width: "100%" }}
          />
        </div>
      </div>

      <div className="as-row">
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Trả hàng 2 điểm (₫)</label>
          <div className="as-input-wrapper">
            <InputWithPrefix
              value={twoPointDeliveryBonus}
              onChange={setTwoPointDeliveryBonus}
              placeholder={twoPointDeliveryDefault ? twoPointDeliveryDefault.toLocaleString("vi-VN") : "Ví dụ: 200.000"}
              prefix="₫"
              mono
              type="money"
              style={{ width: "100%" }}
            />
            <div className="as-helper">Để trống = không có</div>
          </div>
        </div>
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Lưu ca xe (₫)</label>
          <div className="as-input-wrapper">
            <InputWithPrefix
              value={vehicleShiftAllowance}
              onChange={setVehicleShiftAllowance}
              placeholder={vehicleShiftDefault ? vehicleShiftDefault.toLocaleString("vi-VN") : "Ví dụ: 200.000"}
              prefix="₫"
              mono
              type="money"
              style={{ width: "100%" }}
            />
            <div className="as-helper">Chi phí lưu xe qua đêm (200k-400k/ngày)</div>
          </div>
        </div>
      </div>

      <div className="as-row">
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Doanh thu đóng/ trả hàng (₫)</label>
          <div className="as-input-wrapper">
            <InputWithPrefix
              value={revenueEmptyReturn}
              onChange={setRevenueEmptyReturn}
              placeholder="Ví dụ: 4.200.000"
              prefix="₫"
              mono
              type="money"
              style={{ width: "100%" }}
            />
            {suggestedPrice !== null && (
              <div className="as-helper">
                Giá gợi ý từ bảng giá: {Number(suggestedPrice).toLocaleString("vi-VN")} ₫{Number(containerCount) > 1 ? ` × ${containerCount} cont = ${(suggestedPrice * Number(containerCount)).toLocaleString("vi-VN")} ₫` : ''}
                {revenueEmptyReturn && Number(revenueEmptyReturn) !== suggestedPrice * Number(containerCount) && (
                  <span style={{ color: "var(--warning-text)", marginLeft: 8 }}>
                    Giá đã điều chỉnh
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Doanh thu kết hợp (₫)</label>
          <InputWithPrefix
            value={revenueCombine}
            onChange={setRevenueCombine}
            placeholder="Ví dụ: 2.000.000"
            prefix="₫"
            mono
            type="money"
            style={{ width: "100%" }}
          />
        </div>
      </div>

      {/* SIL-2142 (Đường 2): editing revenue on a completed, auto-priced trip
          requires a typed price-override reason — the save refuses without one. */}
      {revenueOverrideRequired && (
        <div className="as-row">
          <div className="field">
            <label htmlFor="revenueOverrideReason" style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>
              Lý do ghi đè giá <span style={{ color: "var(--danger)" }}>*</span>
            </label>
            <textarea
              id="revenueOverrideReason"
              aria-label="Lý do ghi đè giá"
              className="input"
              rows={2}
              maxLength={REASON_MAX_LENGTH}
              value={revenueOverrideReason}
              onChange={(event) => setRevenueOverrideReason(event.target.value)}
              placeholder="Nêu căn cứ điều chỉnh doanh thu (đối soát, quyết toán…)"
              style={{ width: "100%", boxSizing: "border-box" }}
            />
            <div className="as-helper">Bắt buộc khi sửa doanh thu trên chuyến đã hoàn thành.</div>
          </div>
        </div>
      )}

      <div className="as-row">
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Hoa hồng chi KH (₫)</label>
          <InputWithPrefix
            value={customerCommission}
            onChange={setCustomerCommission}
            placeholder="0"
            prefix="₫"
            mono
            type="money"
            style={{ width: "100%" }}
          />
        </div>
        <div className="field">
          <label style={{ display: "block", fontSize: 'var(--text-label-size)', fontWeight: 600, color: "var(--fg-2)", marginBottom: 6 }}>Số ngày tính lương</label>
          <div className="as-input-wrapper">
            <div style={{ display: "flex", gap: 6 }}>
              <input
                type="number"
                min="1"
                max="31"
                className="input"
                value={tripWageDays}
                placeholder="Ví dụ: 2"
                onChange={(e) => {
                  const days = e.target.value;
                  setTripWageDays(days);
                  if (days && driverBaseSalary > 0) {
                    setDriverSalary(String(computeTripDriverSalary(driverBaseSalary, Number(days))));
                  }
                }}
                style={{ width: "100%" }}
              />
              {[1, 2, 3].map((d) => (
                <button
                  key={d}
                  type="button"
                  className="btn"
                  style={{
                    padding: 0,
                    width: 'var(--control-touch-h)',
                    height: 'var(--control-touch-h)',
                    minWidth: 'var(--control-touch-h)',
                    minHeight: 'var(--control-touch-h)',
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    background: tripWageDays === String(d) ? "var(--brand)" : "var(--bg-3)",
                    color: tripWageDays === String(d) ? "#fff" : "var(--fg-2)",
                    border: "none",
                    fontWeight: 600
                  }}
                  onClick={() => {
                    setTripWageDays(String(d));
                    if (driverBaseSalary > 0) {
                      setDriverSalary(String(computeTripDriverSalary(driverBaseSalary, d)));
                    }
                  }}
                >
                  {d}
                </button>
              ))}
            </div>
            <div className="as-helper">
              {driverBaseSalary > 0
                ? tripWageDays && Number(tripWageDays) > 0
                  ? `${tripWageDays} ngày = ${formatMoney(computeTripDriverSalary(driverBaseSalary, Number(tripWageDays)))} ₫`
                  : `1 ngày = ${formatMoney(computeTripDriverSalary(driverBaseSalary, 1))} ₫`
                : 'Chưa cấu hình lương cơ bản cho lái xe'}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

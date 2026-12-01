import { useState } from 'react';
import { operationalSiteContacts } from '@tingting/shared';
import { Modal, Btn } from '../../components/UI';
import { OperationalSiteContactsList } from '../../components/shipment/OperationalSiteContactsList';
import TripLegsPanel from '../../components/trip/TripLegsPanel';
import { Building2, CalendarClock, ChevronDown, FileCheck2, FileText, MapPinned, Package, Phone, PhoneCall, Banknote, HandCoins, ReceiptText, Fuel, Milestone, Wallet } from 'lucide-react';
import { ArrowDownRight, ArrowUpRight, Building02, Pin02, RefreshCcw02 } from '@untitledui/icons';
import { valueOrDash, formatDateTime } from '../../features/driver/driver-trip-model';
import { formatCurrency } from '../../lib/format';
import type { DriverTaskDetail } from '../../api/driverClient';
import { VETC_ROUTE_UNCONFIGURED_WARNING } from '../../api/driverClient';
import { CopyCodeButton } from '../../components/trip/CopyCodeButton';
import { TelLink, telHref } from '../../components/TelLink';
import { driverDeliveryDestination, driverLocationLabels } from '../../features/driver/driver-display';
import { resolveLiftDropPoints } from '../../features/shipments/liftDropPoints';

/**
 * 2a618442 (structure-guard split): the THÔNG TIN LỆNH fact grid + the
 * THÔNG TIN XUẤT HÓA ĐƠN block, extracted from DriverTripDetailPage.
 *
 * Field order (card 20260926_26/_27): NGÀY GIỜ KẾ HOẠCH → TÊN NHÀ MÁY →
 * ĐỊA CHỈ NHÀ MÁY → SĐT kho → (SĐT liên hệ — only when it carries a number
 * DIFFERENT from the kho row; identical numbers never render twice)
 * → CẢNG NÂNG → CẢNG HẠ
 * (direction-aware: IMPORT swaps Cảng hạ to the empty-container return depot)
 * → Địa chỉ giao hàng (always present — DRI-04 card 211026130843; named
 * "Chưa có" fallback, and for EXPORT the port itself with a one-line law
 * tooltip) → Trả cont rỗng (when applicable).
 *
 * Card 20260926_27 dedup decisions (documented on the card):
 * - ITEM 5: the "Nhà máy" abbrev row is gone — the factory name renders in
 *   the header (line-2 location); Tên nhà máy + Địa chỉ nhà máy stay. The
 *   full-name row falls back to factoryName, so the old dash-dedup against
 *   the removed abbrev neighbor is retired with it.
 * - ITEM 6 (SUPERSEDED 2026-09-27, operator screenshot: "we need to have
 *   container lô hàng like previous original design"): the read-only
 *   "Container / lô hàng" row is BACK in the grid — the driver reads the
 *   container they are hauling without opening the Số cont & seal card. The
 *   SEAL row stays out (the seal card is the single home for seal data, which
 *   is editable there), and the FCL/LCL mode label stays off this screen.
 * - ITEM 7: khoPhone and contactPhone are independent fields, so they CAN
 *   differ: identical numbers render ONE row; differing numbers render both
 *   rows with their own labels so the driver can call the right one.
 */
function TaskFact({ icon, label, value, fullWidth, action, title }: { icon: React.ReactNode; label: string; value: React.ReactNode; fullWidth?: boolean; action?: React.ReactNode; title?: string }) {
  return (
    <div className={`driver-task-fact${fullWidth ? ' driver-task-fact--full' : ''}`} title={title}>
      <span className="driver-task-fact__icon">{icon}</span>
      <span className="driver-task-fact__label">{label}</span>
      <div className="driver-task-fact__value">{value}</div>
      {action ? <div className="driver-task-fact__action">{action}</div> : null}
    </div>
  );
}

/** "MSCU7654329 · 20DC" per container; several containers comma-join. The type
 *  code falls back to the type name, and a container with neither renders its
 *  number alone — never a dangling separator. Shows "—" when no containers exist. */
function containerLedgerValue(containers: DriverTaskDetail['containers']): string {
  if (!containers || containers.length === 0) return '—';
  const parts = containers
    .map((container) => {
      const num = container.containerNumber?.trim() || '';
      const type = container.containerTypeCode?.trim() || container.containerTypeName?.trim() || '';
      if (num && type) return `${num} · ${type}`;
      return num || type || '';
    })
    .filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : '—';
}

/** One fee-invoice row reads "name · address · MST x" — each segment hides
 *  itself when its field is missing. */
function feeInvoiceValue(name: string | null | undefined, address: string | null | undefined, taxCode: string | null | undefined): string {
  return `${name?.trim() || 'Chưa có tên đơn vị'}${address?.trim() ? ` · ${address.trim()}` : ''}${taxCode?.trim() ? ` · MST ${taxCode.trim()}` : ''}`;
}

/**
 * Collapsible section head (20260911_2 BUG 1 — "có thể thu nhỏ vào đỡ chiếm
 * diện tích"): the whole head row is the toggle. While collapsed, `summary`
 * carries the one fact the driver still needs to recognize the trip (the
 * factory short name, per the mockup "TÊN NHÀ MÁY (ASKEY)").
 */
function CollapsibleSectionHead({ id, label, summary, open, onToggle }: {
  id: string;
  label: string;
  summary?: string | null;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="driver-task-section__head">
      <button
        type="button"
        className="driver-task-section__toggle"
        aria-expanded={open}
        aria-controls={id}
        data-testid={`task-section-toggle-${id}`}
        onClick={onToggle}
      >
        <span>{label}</span>
        {!open && summary ? (
          <span className="driver-task-section__summary" data-testid={`task-section-summary-${id}`}>{summary}</span>
        ) : null}
        <ChevronDown size={14} className="driver-task-section__chev" aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * K10.19 (SIL-946): the shared location-fact resolution for the detail
 * screen — Thông tin lệnh (lịch & địa điểm) and the new LỘ TRÌNH section
 * both read from this one helper so the two can never diverge.
 *
 * Card 091026190530 (FB-082): since the 2026-09-18 delivery-stage ruling
 * the drop chain (the container's dropoff port, else the dispatcher's
 * free-text override) IS the Hạ point in every direction — the
 * return-depot stage is dead BE-side. Legacy data with a distinct depot
 * still leads for IMPORT (driverLocationLabels), but a depot-less IMPORT
 * trip shows its real drop point here, never a dead "Chưa có nơi trả
 * rỗng" row beside "Địa chỉ giao hàng" naming the same yard.
 *
 * Card 191026100010 (C.1): the drop resolves through the ONE shared
 * lift/drop rule (features/shipments/liftDropPoints.ts, FB-105 §3) rather
 * than the raw delivery free text alone. An LCL lot owns no container, so
 * its Hạ point is DIRECTION-OWNED — Nhập = Nhà máy (điểm trả), Xuất = kho
 * trả hàng (CFS/Cảng) — and the wire's deliveryLocation is often empty for
 * exactly that lot. FCL is unchanged by construction: the helper's
 * FCL branch returns the container/free-text chain (dropPortName →
 * dropWarehouseName, already resolved BE-side by resolveDeliveryStage) and
 * never takes the factory — the 2026-09-18 "factory never wears the Hạ
 * label" ruling stands for container jobs.
 */
function tripRouteFacts(trip: DriverTaskDetail) {
  const fulfillment = trip.fulfillment ?? null;
  const cargoMode = fulfillment?.modeLabel === 'LCL' || fulfillment?.modeLabel === 'FCL' ? fulfillment.modeLabel : null;
  // The helper's direction contract is the two-value union; any other wire
  // value (legacy/unknown) reads like the port-first default — null.
  const liftDropDirection = trip.tradeDirection === 'IMPORT' || trip.tradeDirection === 'EXPORT'
    ? trip.tradeDirection
    : null;
  const directionUndetermined = liftDropDirection === null;
  // K4.42 (SIL-1069): when the trip's chiều is undetermined, an unresolvable
  // point reads "Chưa có thông tin" — "Chưa có cảng nâng/hạ" would claim the
  // direction IS known and only the port is missing. A resolved point still
  // leads (never hide real data, never borrow another job's point, never
  // invent one — KP-063 keeps its drop port).
  const pickupResolved = fulfillment?.pickupPortName ?? fulfillment?.pickupWarehouseName ?? fulfillment?.lclWarehouseName ?? null;
  const pickupPoint = pickupResolved ?? (directionUndetermined ? 'Chưa có thông tin' : 'Chưa có cảng nâng');
  const rawDropPoint = fulfillment?.dropPortName ?? fulfillment?.dropWarehouseName ?? null;
  const dropPoint = resolveLiftDropPoints({
    cargoMode,
    tradeDirection: liftDropDirection,
    // The lot's single "Kho (CFS/Cảng)" point rides the LIFT half on Nhập
    // and the DROP half on Xuất — the field changes meaning with the
    // direction (liftDropPoints.ts header), so it is fed by whichever half
    // the wire wrote for this direction.
    warehouseName: cargoMode === 'LCL'
      ? (liftDropDirection === 'EXPORT' ? fulfillment?.dropWarehouseName : fulfillment?.pickupWarehouseName)
      : null,
    factoryName: fulfillment?.factoryFullName ?? fulfillment?.factoryName ?? null,
    dropFallback: rawDropPoint,
  }).drop;
  const locations = driverLocationLabels(trip.tradeDirection, dropPoint, fulfillment?.returnDepotName);
  // DRI-04 (card 211026130843): the named "Chưa có cảng hạ" fallback applies
  // in EVERY determined direction (the bare "—" the EXPORT branch used to
  // print read as a missing implementation). An undetermined chiều reads
  // "Chưa có thông tin" instead (K4.42, SIL-1069) — a missing port is not
  // the same fact as a direction nobody picked.
  // SIL-1399 (DRI-06): an IMPORT trip with NO dropoff port chosen names the
  // điểm trả/nhà máy in this row — Folio Ch.4 §4.2.2 pairs that name with
  // the địa chỉ giao riêng ("tên điểm trả/nhà máy + địa chỉ"), so the cell
  // reads the same name + address composite as 'Địa chỉ giao hàng'. A
  // chosen dropoff port or the legacy return depot keeps its bare name: its
  // address is not the delivery address (FB-082 — never pair a stage with
  // another stage's address).
  const dropPortChosen = Boolean(fulfillment?.dropPortName?.trim());
  const depotLeadsImport = trip.tradeDirection === 'IMPORT' && Boolean(fulfillment?.returnDepotName?.trim());
  // SIL-1516 (DRI-01) — Folio DRI-04: the fallback name carries the FULL
  // address. The factory's own address is the "địa chỉ giao riêng" (SIL-1399);
  // when the factory carries none, the resolved drop point's own site address
  // completes the composite ('tên điểm trả/nhà máy + địa chỉ đầy đủ') —
  // configured data on the wire, never invented, while 'Địa chỉ nhà máy' keeps
  // its honest "—" for the genuinely missing factory address.
  const factoryAddress = fulfillment?.factoryAddress?.trim() || null;
  const dropSiteAddress = fulfillment?.deliverySiteAddress?.trim() || null;
  const fullAddress = factoryAddress ?? dropSiteAddress;
  // The drop name is delivery-backed (the tên điểm trả/nhà máy of Folio Ch.4
  // §4.2.2 — never a chosen port) when no dropoff port is recorded, and ALWAYS
  // for an LCL lot: its Hạ point is direction-owned (FB-105 §3) and cannot be
  // a chosen port even though the wire's resolved label is non-empty.
  const lclDropBacked = trip.tradeDirection === 'IMPORT' && !depotLeadsImport && cargoMode === 'LCL' && locations.drop != null;
  const deliveryBackedDrop = (trip.tradeDirection === 'IMPORT' && !dropPortChosen && !depotLeadsImport && locations.drop != null) || lclDropBacked;
  const cangHa = locations.drop == null
    ? (directionUndetermined ? 'Chưa có thông tin' : 'Chưa có cảng hạ')
    : deliveryBackedDrop
      ? driverDeliveryDestination({ fullName: locations.drop, address: fullAddress })
      : locations.drop;
  // K4.42 — the supplementary guidance follows the viewer's rights: the
  // driver app has no lot-edit permission, so the line points at dispatch.
  const routeGuidance = directionUndetermined && (pickupResolved == null || locations.drop == null)
    ? 'Chưa xác định chiều chuyến (nhập/xuất) — liên hệ điều phối viên để được cập nhật cảng nâng/hạ.'
    : null;

  // Card 121026141020 (FB-082 retest): the delivery row names the DESTINATION
  // — the factory the goods are handed over to — never the discharge yard
  // echoing "Cảng hạ". IMPORT delivers to the factory; EXPORT's destination
  // is the port itself (the 2026-09-18 "hạ tại cảng cho XK" ruling), so the
  // row names the same drop point — DRI-04 keeps the row VISIBLE with a
  // one-line law tooltip instead of hiding it. A trip with no destination
  // data keeps its slot with the named "Chưa có" fallback.
  const isExportTrip = trip.tradeDirection === 'EXPORT';
  const deliveryAddress = isExportTrip
    ? dropPoint
    : driverDeliveryDestination({
      fullName: fulfillment?.factoryFullName,
      name: fulfillment?.factoryName,
      // SIL-1516 (DRI-01): the factory's own address leads; when it is absent
      // the drop point's site address completes the composite so the row reads
      // 'name + địa chỉ đầy đủ' instead of a bare name (Folio DRI-04).
      address: fullAddress,
    });
  const deliveryRowTitle = isExportTrip
    ? 'Lô xuất khẩu: hạ và giao hàng tại cảng — địa chỉ giao chính là điểm Cảng hạ.'
    : undefined;
  return {
    pickupPoint,
    cangHa,
    /** Legacy distinct empty-container return stage; null on modern data. */
    returnDepot: locations.returnDepot ?? null,
    deliveryAddress,
    deliveryRowTitle,
    routeGuidance,
  };
}

/**
 * K10.19 (SIL-946, KB §10.4.2): Cảng nâng/hạ + the trip legs are the LỘ
 * TRÌNH group — "nhóm riêng sau hàng hóa". They used to nest inside the
 * Thông tin lệnh grid before Thông tin hóa đơn, which QA flagged as the
 * KB order violation. Renders right after the Số cont & seal card.
 */
export function DriverTripRouteSection({ trip }: { trip: DriverTaskDetail }) {
  const { pickupPoint, cangHa, returnDepot, routeGuidance } = tripRouteFacts(trip);
  return (
    <section className="driver-task-section driver-task-section--legs" data-testid="driver-route-section">
      <div className="driver-task-section__head">
        <span>Lộ trình</span>
      </div>
      <div className="driver-task-grid">
        <TaskFact icon={<ArrowUpRight size={16} />} label="Cảng nâng" value={pickupPoint} />
        {/* KP-063: direction-aware Cảng hạ. For IMPORT this is the
            empty-container return depot; for EXPORT the drop port. DRI-04:
            the row keeps its slot in every direction — named "Chưa có"
            fallback, never a bare dash. */}
        <TaskFact icon={<ArrowDownRight size={16} />} label="Cảng hạ" value={cangHa} />
        {returnDepot ? (
          <TaskFact icon={<RefreshCcw02 size={16} />} label="Trả cont rỗng" value={returnDepot} />
        ) : null}
      </div>
      {/* K4.42 (SIL-1069): the undetermined-direction trip gets the
          supplementary guidance line beside its "Chưa có thông tin" rows. */}
      {routeGuidance ? <p className="driver-task-route__guidance">{routeGuidance}</p> : null}
      {trip.legs.length > 0 && <TripLegsPanel legs={trip.legs} />}
    </section>
  );
}

export function DriverTaskInfoSections({ trip }: { trip: DriverTaskDetail }) {
  // Both sections start expanded (the driver should see everything on
  // arrival); collapsing is an explicit per-visit space-saving choice.
  const [infoOpen, setInfoOpen] = useState(true);
  const fulfillment = trip.fulfillment ?? null;
  const plannedAt = fulfillment?.plannedAt ?? trip.plannedStartAt;
  const { deliveryAddress, deliveryRowTitle } = tripRouteFacts(trip);

  // Card 20260926_27 item 7: khoPhone and contactPhone are independent
  // fields and CAN differ. Identical numbers never render twice — the
  // contact row appears only when it carries a DIFFERENT trimmed number.
  const [callOpen, setCallOpen] = useState(false);
  const khoPhone = fulfillment?.khoPhone?.trim() || null;
  const contactPhone = fulfillment?.contactPhone?.trim() || null;
  const contactName = fulfillment?.contactName?.trim() || null;
  // Card 20261003_320: do NOT fall back to contactPhone — when khoPhone is
  // empty, the Gọi kho button must NOT dial the general order contact.
  const callContacts = operationalSiteContacts({ contacts: fulfillment?.factoryContacts, contactName: fulfillment?.contactName, contactPhone: khoPhone });

  // Card 20260926_27 item 5: the abbrev "Nhà máy" row is gone (the factory
  // name renders in the header), so the full-name row falls back to the
  // free-text factory name instead of dashing against the removed neighbor.
  const fullFactoryName = valueOrDash(fulfillment?.factoryFullName || fulfillment?.factoryName);

  return (
    <>
      <section className={`driver-task-section${infoOpen ? '' : ' driver-task-section--collapsed'}`}>
        <CollapsibleSectionHead
          id="driver-task-info-grid"
          label="Thông tin lệnh"
          summary={fulfillment?.factoryShortName ?? null}
          open={infoOpen}
          onToggle={() => setInfoOpen((v) => !v)}
        />
        <div className="driver-task-grid" id="driver-task-info-grid" hidden={!infoOpen}>
          {/* Card 261022201006c: the app lái xe BỎ hiển thị mã chuyến (REQ-07
              cũ) — the fact grid starts at "Ngày giờ kế hoạch"; bill/booking
              stays the header identity (internal-ids law, card 20260927_1).
              trip.tripCode stays on the wire for board matching only. */}
          {/* Card 20260926_26 item 4: the bill/booking code (internal-ids law:
              the driver's display key) moved into the header title — one
              place, not two. */}
          <TaskFact icon={<CalendarClock size={16} />} label="Ngày giờ kế hoạch" value={plannedAt ? formatDateTime(plannedAt) : 'Chưa chốt lịch'} />
          {/* Card 20260926_27 item 5: no abbrev "Nhà máy" row — the factory
              name renders in the header; Tên nhà máy + Địa chỉ stay. */}
          <TaskFact icon={<Building2 size={16} />} label="Tên nhà máy" value={fullFactoryName} />
          {/* The customer's order-info row is the factory street address. */}
          <TaskFact icon={<Building02 size={16} />} label="Địa chỉ nhà máy" value={valueOrDash(fulfillment?.factoryAddress)} />
          {/* K10.19 (SIL-946, KB §10.4.2 lịch & địa điểm): địa chỉ giao hàng
              follows the factory block, before the contact cluster. DRI-04:
              the row is visible in EVERY direction — IMPORT names the factory
              destination (FB-082 law), EXPORT names the discharge port the
              goods are handed over at (tooltip explains the duplication with
              Cảng hạ), and missing data keeps the slot with the named
              fallback instead of a silent hole. */}
          <TaskFact
            icon={<Pin02 size={16} aria-hidden="true" />}
            label="Địa chỉ giao hàng"
            value={deliveryAddress ?? 'Chưa có địa chỉ giao'}
            title={deliveryRowTitle}
          />
          {/* Card 20260926_25/_27: the kho phone always renders (KP-010);
              the call affordance is the row's leading phone icon. */}
          {/* Card 20260926_41 V2 (CHIEF): the info card is pure data — the
              call affordance lives in the action bar beneath the card. */}
          {/* Card 20261005_364 (REQ-05, SUPERSEDES V2's pure-data ruling FOR
              THIS ROW): the number itself is the tap-to-call control — the
              shared house tel: pattern (components/TelLink). Plain "—" when
              the site has no phone. */}
          <TaskFact
            icon={<Phone size={16} aria-hidden="true" />}
            label="SĐT kho"
            value={khoPhone ? <TelLink phone={khoPhone} className="driver-task-fact__tel" /> : '—'}
          />
          {/* K10.19 (SIL-946, KB §10.4.2): "người liên hệ + số điện thoại,
              bấm gọi được" — the contact NAME owns the row (the old screen
              had only "SĐT kho" + the Gọi kho bar, no name). The row
              renders for EVERY lot that has a contact to call: a site with a
              phone but no named person keeps the house fallback name
              ("Liên hệ nhà máy" — the same string operationalSiteContacts
              uses), because a nameless row reads as "the screen forgot it"
              (QA 24/11: trip 322 had no contact line at all). The named
              number rides the same line as tap-to-call when it DIFFERS from
              the kho number (card 20261003_320: identical numbers never
              render twice); when the numbers match, the name alone renders
              and the callable number is the SĐT kho row above. */}
          {contactName || contactPhone ? (
            <TaskFact
              icon={<Phone size={16} aria-hidden="true" />}
              label="Người liên hệ"
              value={<>
                <span>{contactName ?? 'Liên hệ nhà máy'}</span>
                {contactPhone && contactPhone !== khoPhone
                  ? (<> · <TelLink phone={contactPhone} className="driver-task-fact__tel" /></>)
                  : null}
              </>}
            />
          ) : null}
          {/* Operator ruling 2026-09-27: the container the driver is hauling
              reads here, in the original design's position (after the kho
              phone, before the ports). Read-only — editing stays in the
              Số cont & seal card. */}
          <TaskFact icon={<Package size={16} />} label="Container / lô hàng" value={containerLedgerValue(trip.containers)} />
        </div>
      </section>

      {/* Card 20260926_41 V2 (CHIEF): the call affordance lives OUTSIDE the
          info card — one green Gọi kho button, tel: the site phone (shared
          telHref whitespace contract, card 081026230540). */}
      {callContacts.length ? (
        <div className="driver-task-call-bar">
          {callContacts.length === 1 ? <a href={telHref(callContacts[0].phone)} className="driver-task-call-bar__btn"><PhoneCall size={16} aria-hidden="true" /> Gọi kho</a> : <Btn onClick={() => setCallOpen(true)} icon={<PhoneCall size={16} />}>Gọi kho</Btn>}
        </div>
      ) : null}
      <Modal isOpen={callOpen} onClose={() => setCallOpen(false)} title="Chọn liên hệ để gọi" maxWidth={480}>
        <OperationalSiteContactsList contacts={callContacts} callable />
      </Modal>

      {/* SIL-766 (09/11, Frank relay of customer CR-006 — "khách hàng bảo thế
          nào thì làm thế"): the invoice block moves UP from the page foot to
          sit right below the Địa chỉ giao hàng row and the Gọi kho button, so
          the driver reads the billing party to the yard/port the moment the
          order opens. Display-only — no confirm/send affordance is added
          here; the MST copy buttons stay the only affordances. */}
      <DriverInvoiceSection trip={trip} />
    </>
  );
}

/**
 * Wave 7 (SIL-638 TC3-T3) — "Chi phí chuyến": the backend-composed per-leg
 * economics on a COMPLETED trip (cước / VETC / lương / phụ phí / dầu / tiền
 * đường / tổng). The QA driver-detail complaint ("Chi phí 0") was the missing
 * cost surface; this section renders the explicit numbers, where a route
 * without toll stations shows "VETC — 0 ₫" as an honest computed value, and
 * an unconfigured phụ phí shows its 0 ₫ line instead of hiding the row.
 * r4 (QA pair 30, staging e9afda3f): a route WITHOUT toll stations shows the
 * owner warning verbatim next to the 0 ₫ — the gap is named, never silent.
 * Text-only values (house law): no status pills, no decorative icons — the
 * one icon per fact row is this grid's established marker convention.
 */
export function DriverCostBreakdownSection({ trip }: { trip: DriverTaskDetail }) {
  const [open, setOpen] = useState(true);
  const breakdown = trip.costBreakdown ?? null;
  if (trip.status !== 'COMPLETED' || !breakdown) return null;
  const vetcValue = breakdown.tollZeroReason === 'route_chua_cau_hinh_tram'
    ? `${formatCurrency(breakdown.tolls)} · ${VETC_ROUTE_UNCONFIGURED_WARNING}`
    : formatCurrency(breakdown.tolls);
  return (
    <section className={`driver-task-section${open ? '' : ' driver-task-section--collapsed'}`}>
      <CollapsibleSectionHead
        id="driver-task-cost-grid"
        label="Chi phí chuyến"
        summary={formatCurrency(breakdown.totalCost)}
        open={open}
        onToggle={() => setOpen((v) => !v)}
      />
      <div className="driver-task-grid" id="driver-task-cost-grid" hidden={!open}>
        <TaskFact icon={<Banknote size={16} aria-hidden="true" />} label="Cước chuyến" value={formatCurrency(breakdown.freight)} />
        <TaskFact icon={<ReceiptText size={16} aria-hidden="true" />} label="Phí cầu đường VETC" value={vetcValue} />
        <TaskFact icon={<Wallet size={16} aria-hidden="true" />} label="Lương chuyến" value={formatCurrency(breakdown.salary)} />
        <TaskFact icon={<HandCoins size={16} aria-hidden="true" />} label="Phụ phí Kẹp" value={formatCurrency(breakdown.surcharge)} />
        <TaskFact icon={<Fuel size={16} aria-hidden="true" />} label="Chi phí dầu" value={formatCurrency(breakdown.fuel)} />
        <TaskFact icon={<Milestone size={16} aria-hidden="true" />} label="Tiền đường" value={formatCurrency(breakdown.allowance)} />
        <TaskFact icon={<Banknote size={16} aria-hidden="true" />} label="Tổng chi phí" value={formatCurrency(breakdown.totalCost)} fullWidth />
      </div>
    </section>
  );
}

/**
 * SIL-766 (09/11, customer CR-006): the invoice block sits right below the
 * Địa chỉ giao hàng row and the Gọi kho button and starts EXPANDED — the
 * driver reads the billing party the moment the order opens (the whole point
 * of the relocation). Supersedes card 20260926_30 items 15+17 (foot-of-page,
 * default-collapsed back-office placement). Display-only: rows and the MST
 * copy buttons, never a confirm/send affordance.
 */
export function DriverInvoiceSection({ trip }: { trip: DriverTaskDetail }) {
  const [invoiceOpen, setInvoiceOpen] = useState(true);
  const fulfillment = trip.fulfillment ?? null;
  const invoiceInfo = fulfillment?.invoiceInfo ?? null;
  const missingFactoryInvoiceFields = trip.invoiceFactory ? [
    !trip.invoiceFactory.name && 'tên pháp lý',
    !trip.invoiceFactory.address && 'địa chỉ xuất hóa đơn',
    !trip.invoiceFactory.taxCode && 'mã số thuế',
  ].filter(Boolean) : [];

  return (
    <>
      {/* 2a618442 / paper-form spec: "THÔNG TIN XUẤT HÓA ĐƠN" is a STRUCTURAL
          section — it always renders (collapsed by default); rows show their
          values or the unconfigured empty states below. */}
      <section className={`driver-task-section${invoiceOpen ? '' : ' driver-task-section--collapsed'}`}>
        <CollapsibleSectionHead
          id="driver-task-invoice-grid"
          label="Thông tin hóa đơn"
          open={invoiceOpen}
          onToggle={() => setInvoiceOpen((v) => !v)}
        />
        <div className="driver-task-grid" id="driver-task-invoice-grid" hidden={!invoiceOpen}>
          {/* KP-191: each party heading precedes that party's data. */}
          {/* Factory invoice profile — the site billing the
              lift/drop/cleaning fees. */}
          <p className="driver-task-invoice-party">Nhà máy</p>
          {trip.invoiceFactory?.name ? (
            <TaskFact icon={<Building2 size={16} />} label="Tên công ty" value={trip.invoiceFactory.name} fullWidth />
          ) : !trip.invoiceFactory ? (
            <p className="driver-task-invoice-empty">Nhà máy chưa cấu hình thông tin xuất hóa đơn.</p>
          ) : null}
          {trip.invoiceFactory?.address ? (
            <TaskFact icon={<MapPinned size={16} />} label="Địa chỉ" value={trip.invoiceFactory.address} fullWidth />
          ) : null}
          {/* Card _28 item 9: MST values are copyable (factory + customer). */}
          {trip.invoiceFactory?.taxCode ? (
            <TaskFact icon={<FileText size={16} />} label="MST" value={trip.invoiceFactory.taxCode} fullWidth action={<CopyCodeButton value={trip.invoiceFactory.taxCode} label="MST nhà máy" />} />
          ) : null}
          {missingFactoryInvoiceFields.length > 0 ? <p className="driver-task-invoice-empty">Nhà máy chưa cấu hình: {missingFactoryInvoiceFields.join(', ')}.</p> : null}
          {/* Customer master-data invoice block — heading precedes data. */}
          {trip.invoiceMaster && (trip.invoiceMaster.companyName || trip.invoiceMaster.address || trip.invoiceMaster.taxCode) ? (
            <>
              <p className="driver-task-invoice-party">Khách hàng</p>
              {trip.invoiceMaster.companyName ? (
                <TaskFact icon={<Building2 size={16} />} label="Tên công ty" value={trip.invoiceMaster.companyName} fullWidth />
              ) : null}
              {trip.invoiceMaster.address ? (
                <TaskFact icon={<MapPinned size={16} />} label="Địa chỉ" value={trip.invoiceMaster.address} fullWidth />
              ) : null}
              {trip.invoiceMaster.taxCode ? (
                <TaskFact icon={<FileText size={16} />} label="MST" value={trip.invoiceMaster.taxCode} fullWidth action={<CopyCodeButton value={trip.invoiceMaster.taxCode} label="MST khách hàng" />} />
              ) : null}
            </>
          ) : null}
          {/* Fee-invoice rows carry their own explicit per-fee labels. */}
          {(invoiceInfo?.liftFeeInvoiceName?.trim() || invoiceInfo?.liftFeeInvoiceAddress?.trim() || invoiceInfo?.liftFeeTaxCode?.trim()) && (
            <TaskFact icon={<FileCheck2 size={16} />} label="Hóa đơn phí nâng" value={feeInvoiceValue(invoiceInfo.liftFeeInvoiceName, invoiceInfo.liftFeeInvoiceAddress, invoiceInfo.liftFeeTaxCode)} fullWidth />
          )}
          {(invoiceInfo?.dropFeeInvoiceName?.trim() || invoiceInfo?.dropFeeInvoiceAddress?.trim() || invoiceInfo?.dropFeeTaxCode?.trim()) && (
            <TaskFact icon={<FileCheck2 size={16} />} label="Hóa đơn phí hạ" value={feeInvoiceValue(invoiceInfo.dropFeeInvoiceName, invoiceInfo.dropFeeInvoiceAddress, invoiceInfo.dropFeeTaxCode)} fullWidth />
          )}
          {(invoiceInfo?.cleaningInvoiceName?.trim() || invoiceInfo?.cleaningInvoiceAddress?.trim() || invoiceInfo?.cleaningTaxCode?.trim()) && (
            <TaskFact icon={<FileCheck2 size={16} />} label="Hóa đơn vệ sinh cont" value={feeInvoiceValue(invoiceInfo.cleaningInvoiceName, invoiceInfo.cleaningInvoiceAddress, invoiceInfo.cleaningTaxCode)} fullWidth />
          )}
        </div>
      </section>
    </>
  );
}
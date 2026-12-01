// Card 20260924_3 — the L2 "chuyến chưa gán fulfillment" section. Display
// only by Director ruling: the trips' fees are visible but never chốt-able
// (L1 excludes their money since 855aef81; chotIncluded is false by
// construction). Renders nothing when the lot has no unattached trips.
import type { ReactNode } from 'react';
import { LedgerMatrix } from '../../../components/shared/LedgerMatrix';
import { formatDate, formatMoney } from '../../../lib/format';
import type { ShipmentDebitDetail } from '../../../api/shipmentDebit';

type UnattachedTrip = ShipmentDebitDetail['unattachedTrips'][number];

const money = (value: number | null | undefined) =>
  value == null || Number.isNaN(value) ? 'Chưa xác định' : formatMoney(value);

const UNATTACHED_STATUS_LABELS: Record<string, string> = {
  CREATED: 'Mới tạo',
  ASSIGNED: 'Đã điều xe',
  DISPATCHED: 'Đã phát lệnh',
  IN_TRANSIT: 'Đang chạy',
  IN_PROGRESS: 'Đang chạy',
  COMPLETED: 'Hoàn thành',
  CANCELLED: 'Đã hủy',
  CANCELED: 'Đã hủy',
};

function isInternalCode(value: string | null | undefined): boolean {
  if (!value) return false;
  return /^(TRP|SHP)-/i.test(value.trim());
}

function unattachedDisplayKey(trip: UnattachedTrip): string {
  const bill = trip.billOrBooking?.trim();
  if (bill && !isInternalCode(bill)) return bill;
  const customer = trip.customerName?.trim();
  const dateStr = trip.departureDate ? formatDate(trip.departureDate, { empty: '' }) : '';
  if (customer) return dateStr ? `${customer} · ${dateStr}` : customer;
  return '—';
}

/** One track of the table: its label, its cell face, and whether the RENDERED
 *  trips carry any data for it (the SIL-1413 all-empty-column law below). */
interface UnattachedColumn {
  key: string;
  label: string;
  primary?: boolean;
  layout?: 'full-width';
  hasData?: (trips: UnattachedTrip[]) => boolean;
  cell: (trip: UnattachedTrip) => ReactNode;
}

const UNATTACHED_COLUMNS: UnattachedColumn[] = [
  // The identity column always renders: it is the row's business key (the
  // fallback face '—' is identity state, never column emptiness).
  { key: 'trip', label: 'Số Bill / Booking', cell: (trip) => unattachedDisplayKey(trip) },
  {
    key: 'date', label: 'Ngày chạy', primary: true,
    hasData: (trips) => trips.some((trip) => Boolean(trip.departureDate)),
    cell: (trip) => (trip.departureDate ? formatDate(trip.departureDate, { empty: '—' }) : '—'),
  },
  {
    key: 'status', label: 'Trạng thái', primary: true,
    hasData: (trips) => trips.some((trip) => Boolean(trip.status)),
    cell: (trip) => (trip.status ? UNATTACHED_STATUS_LABELS[trip.status] ?? trip.status : '—'),
  },
  {
    key: 'fees', label: 'Phí phát sinh', layout: 'full-width',
    hasData: (trips) => trips.some((trip) => trip.items.length > 0),
    cell: (trip) => (trip.items.length === 0 ? <span>—</span> : trip.items.map((item) => (
      <div className="csc-debit-item csc-debit-item--ro" key={item.id}>
        <span className="csc-debit-item__name">{item.feeName ?? item.expenseType}</span>
        <span className="csc-debit-item__amount">{money(item.amount)}</span>
        {item.thuKhach != null && <span className="csc-debit-otherfee__sell">Thu khách: {formatMoney(item.thuKhach)}</span>}
        {item.invoiceNumber && <small className="csc-debit-item__hd">HD: {item.invoiceNumber}</small>}
      </div>
    ))),
  },
  {
    key: 'total', label: 'Tổng phí chuyến', primary: true,
    hasData: (trips) => trips.some((trip) => trip.feeTotal != null),
    cell: (trip) => money(trip.feeTotal),
  },
  { key: 'close', label: 'Chốt', primary: true, cell: () => 'Ngoài chốt' },
];

export function UnattachedTripsTable({ trips }: { trips: ShipmentDebitDetail['unattachedTrips'] }) {
  if (trips.length === 0) return null;
  // SIL-1413 (id 1813) register law — "tự ẩn cột nào toàn —" (D3: absence is
  // not data): a value column whose every rendered cell is the ghost face is
  // not a column any more — the same fix the main debit grid runs on this
  // route's sibling table. The column comes back the moment ONE trip carries
  // its value; the identity column and the Chốt label always render.
  const visible = UNATTACHED_COLUMNS.filter((column) => column.hasData?.(trips) !== false);
  return (
    <div className="table-scroll">
      <LedgerMatrix className="csc-debit-table csc-debit-table--unattached"
    caption="Chuyến chưa gán đầu việc vận chuyển — chỉ hiển thị, không vào tổng chốt"
    columns={visible.map((column) => ({
      key: column.key, label: column.label, primary: column.primary, layout: column.layout,
    }))}
    rows={trips.map((trip) => {
      const displayKey = unattachedDisplayKey(trip);
      return {
        key: trip.tripId,
        title: displayKey,
        cells: visible.map((column) => column.cell(trip)),
      };
    })}
      />
    </div>
  );
}

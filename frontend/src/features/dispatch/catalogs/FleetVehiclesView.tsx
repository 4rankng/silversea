/**
 * Danh mục Xe nội bộ — dispatcher CRUD for internal tractors. Dispatchers
 * may add, edit, and retire tractors from this view.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus } from '@untitledui/icons';
import { Breadcrumbs } from '../../../components/shared/Breadcrumbs';
import { SortHeader } from '../../../components/shared/SortHeader';
import { BadgeWithDot } from '../../../components/untitled-ui/base/badges/badges';
import { Button } from '../../../components/untitled-ui/base/buttons/button';
import { useTrucksAndDrivers, useTrailers } from '../../../hooks/useCatalogQueries';
import { useQueryClient } from '@tanstack/react-query';
import { usePageAnimations } from '../../../hooks/animations';
import { invalidateAllCatalogs, qk } from '../../../api/keys';
import { listDispatchFleetResources, reassignTruckDriver, type DispatchDriver } from '../../../api/dispatchPlanningClient';
import { Tabs, type TabItem } from '../../../design-system';
import { UuiSelectField } from '../../../design-system/forms/UuiSelectField';
import { FilterDropdown } from '../../../components/FilterDropdown';
import { AssignDriverDialog } from './AssignDriverDialog';
import { AssignOpsDialog } from '../../ops/AssignOpsDialog';
import { opsClient } from '../../../api/opsClient';
import { useAuth } from '../../../hooks/useAuth';
import { useQuery } from '@tanstack/react-query';
import { nextTableSort, sortClientSide, type TableSortState } from '../../../lib/table-sort';
import { TRUCK_STATUS } from '../../fleet';
import { TruckFormModal } from '../../fleet/TruckFormModal';
import { CatalogTableShell } from './CatalogTableShell';
import { matchesCatalogSearch } from './catalog-search';
import { useCatalogCreate } from './useCatalogCreate';
import { useConfirm } from '../../../components/UI';
import './catalogs.css';

import type { Truck as TruckType } from '@tingting/shared';

export function FleetVehiclesView() {
  const { rootRef } = usePageAnimations({ ready: true });
  const auth = useAuth();
  const isAdmin = auth?.user?.role === 'ADMIN';
  // OpsVanHanh §2: only ADMIN configures "Ops phụ trách".
  const { data: opsAssignments } = useQuery({
    queryKey: qk.ops.truckOpsAssignments,
    queryFn: () => opsClient.getTruckOpsAssignments(),
    enabled: isAdmin,
    staleTime: 30_000,
  });
  const opsByTruck = new Map(
    (opsAssignments?.items ?? []).map((item) => [item.truckId, item.opsUserName]),
  );
  const [assignOpsTruck, setAssignOpsTruck] = useState<TruckType | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'down'>('all');
  const [sort, setSort] = useState<TableSortState | null>(null);
  const { data: fleetData, isLoading: loading, error } = useTrucksAndDrivers();
  // Trailer plate/type shown alongside each tractor (same source as FleetPage).
  const { data: trailers = [] } = useTrailers();
  const crud = useCatalogCreate('/trucks');
  const { confirm, dialog } = useConfirm();

  const queryClient = useQueryClient();
  const trucks = useMemo(() => fleetData?.trucks ?? [], [fleetData?.trucks]);
  const drivers = useMemo(() => fleetData?.drivers ?? [], [fleetData?.drivers]);

  const [assignOpen, setAssignOpen] = useState(false);
  const [assignTruck, setAssignTruck] = useState<TruckType | null>(null);
  const [assignSaving, setAssignSaving] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);

  const openAssign = useCallback((truck: TruckType) => {
    setAssignTruck(truck);
    setAssignError(null);
    setAssignOpen(true);
  }, []);

  const saveAssign = useCallback(async (driverId: number | null) => {
    if (assignTruck == null) return;
    setAssignSaving(true);
    setAssignError(null);
    try {
      await reassignTruckDriver(assignTruck.id, driverId);
      setAssignOpen(false);
      await invalidateAllCatalogs(queryClient);
    } catch (e: unknown) {
      setAssignError(e instanceof Error && e.message ? e.message : 'Không thể lưu phân công.');
    } finally {
      setAssignSaving(false);
    }
  }, [assignTruck, queryClient]);

  // SIL-1403 — the Phân công picker must reveal WHICH same-name profile
  // holds the login link (the truck can sit on the unlinked twin while
  // /users links the other): the dispatch-fleet DRIVER wire computes the
  // DSP-01 tuple server-side and the options below label `linked: false`
  // drivers. The wire is a cursor page, so read it to exhaustion — a single
  // first page silently starved options that sort past the cap (QA 30/11:
  // the unlinked QA profile rendered bare) — and a failed page labels
  // nothing rather than inventing a link.
  const [driverLinkedById, setDriverLinkedById] = useState<Map<number, boolean>>(new Map());
  useEffect(() => {
    let cancelled = false;
    // Explicit page type — the loop's cursor/response pair otherwise trips
    // TS7022 (each side of the assignment narrows the other). Same shape the
    // wire declares for the DRIVER resource.
    type DriverLinkedPage = { items: DispatchDriver[]; nextCursor: string | null };
    (async () => {
      const linked = new Map<number, boolean>();
      let cursor: string | null = null;
      try {
        for (let page = 0; page < 20 && (page === 0 || cursor != null); page += 1) {
          // 100 is the wire's hard page cap — the server rejects a bigger
          // limit with 400 and the catch below would drop the whole link map
          // (QA 30/11: labels never rendered). Exhaustion comes from the
          // cursor, never from a bigger page.
          const response: DriverLinkedPage = await listDispatchFleetResources('DRIVER', { limit: 100, cursor });
          response.items.forEach((d) => linked.set(d.id, d.linked));
          cursor = response.nextCursor;
        }
      } catch {
        // keep whatever pages landed; a missing signal never invents one
      }
      if (!cancelled) setDriverLinkedById(linked);
    })();
    return () => { cancelled = true; };
  }, []);

  // Driver picker options — show each driver's current pairing so picking a
  // driver already on another truck is an informed choice (the backend moves
  // them: one active assignment per driver, one per truck).
  const driverOptions = useMemo(() => {
    const plateByTruckId = new Map(trucks.map((t) => [t.id, t.licensePlate]));
    return drivers
      .filter((d) => d.status === 'ACTIVE')
      .map((d) => {
        const running = d.assignedTruckId && plateByTruckId.get(d.assignedTruckId)
          ? ` — đang chạy ${plateByTruckId.get(d.assignedTruckId)}`
          : '';
        const unlinked = driverLinkedById.get(d.id) === false ? ' — chưa liên kết tài khoản' : '';
        return { value: String(d.id), label: `${d.name}${running}${unlinked}` };
      });
  }, [drivers, trucks, driverLinkedById]);

  const { driverByTruck, trailerById, active, down } = useMemo(() => {
    const driverByTruck = new Map<number, string>();
    drivers.forEach((d) => {
      if (d.assignedTruckId) driverByTruck.set(d.assignedTruckId, d.name);
    });
    const trailerById = new Map(trailers.map((t) => [t.id, t]));
    const active = trucks.filter((t) => t.status === 'ACTIVE').length;
    // The "Bảo trì / Ngưng" tab selects every non-ACTIVE status (see the
    // statusFilter branch below), so its count must be the same predicate.
    // Counting MAINTENANCE alone made the badge disagree with the rows the tab
    // opens whenever a truck carried another retirement status.
    const down = trucks.filter((t) => t.status !== 'ACTIVE').length;
    return { driverByTruck, trailerById, active, down };
  }, [trucks, drivers, trailers]);

  const needle = search.trim().toLowerCase();
  // Carrier-link (docx4 BUG 3): owning carrier per tractor. Options come from
  // the same EXTERNAL_CARRIER fleet list every carrier dropdown uses; the
  // filter is client-side until GET /trucks grows the generic carrierId param.
  const [carriers, setCarriers] = useState<Array<{ id: number; name: string }>>([]);
  const [carrierFilter, setCarrierFilter] = useState('');
  useEffect(() => {
    let cancelled = false;
    listDispatchFleetResources('EXTERNAL_CARRIER', { limit: 100 }).then((response) => {
      if (cancelled) return;
      setCarriers(response.items.map((c) => ({ id: c.id, name: c.name })));
    }).catch(() => { if (!cancelled) setCarriers([]); });
    return () => { cancelled = true; };
  }, []);
  const carrierNameById = useMemo(() => new Map(carriers.map((c) => [c.id, c.name])), [carriers]);
  const filtered = useMemo(() => {
    const byStatus = statusFilter === 'all'
      ? trucks
      : trucks.filter((t) => (statusFilter === 'active' ? t.status === 'ACTIVE' : t.status !== 'ACTIVE'));
    const byCarrier = carrierFilter === ''
      ? byStatus
      : byStatus.filter((t) => (carrierFilter === 'UNASSIGNED' ? t.carrierId == null : t.carrierId === Number(carrierFilter)));
    if (!needle) return byCarrier;
    return byCarrier.filter((t) => {
      const trailer = t.currentTrailerId ? trailerById.get(t.currentTrailerId) : undefined;
      return matchesCatalogSearch(
        needle,
        [t.licensePlate, trailer?.licensePlate, driverByTruck.get(t.id)],
        [t.licensePlate, trailer?.licensePlate],
      );
    });
  }, [trucks, needle, carrierFilter, statusFilter, driverByTruck, trailerById]);

  // Full catalog is already client-side (unpaginated lookup table), so sorting
  // happens locally with the shared contract: empty cells last, id tiebreaker.
  const rows = useMemo(
    () => sortClientSide(filtered, sort, {
      licensePlate: (t) => t.licensePlate,
      trailerPlate: (t) => (t.currentTrailerId ? trailerById.get(t.currentTrailerId)?.licensePlate ?? null : null),
      driverName: (t) => driverByTruck.get(t.id) ?? null,
      status: (t) => t.status,
    }, (a, b) => a.id - b.id),
    [filtered, sort, driverByTruck, trailerById],
  );
  const applySort = (key: string) => setSort((current) => nextTableSort(current, key));

  // Card 20260922_22 — a column no row in the current result fills hides
  // itself; plate, driver, status and the action rail stay mandatory.
  const colPresence = useMemo(() => {
    const present: Record<string, boolean> = {};
    for (const t of rows) {
      if (t.carrierId != null) present.carrier = true;
      if (t.currentTrailerId && trailerById.get(t.currentTrailerId)) present.trailer = true;
    }
    return present;
  }, [rows, trailerById]);

  // Status group — the reference segmented control (operator ruling
  // 2026-09-27): shared Tabs primitive, tone rides the bucket's meaning
  // (accent = healthy, warning = downtime), the selection rides the cell.
  const statusTabs = useMemo<TabItem[]>(() => [
    { id: 'all', label: 'Tất cả', count: trucks.length },
    { id: 'active', label: 'Hoạt động', count: active, countTone: 'accent' },
    { id: 'down', label: 'Bảo trì / Ngưng', count: down, countTone: 'warning' },
  ], [trucks.length, active, down]);

  return (
    <div ref={rootRef}>
      <Breadcrumbs items={[{ label: 'Điều độ' }, { label: 'Danh mục Xe nội bộ' }]} />
      {crud.error && <div className="dispatch-catalogs__error">{crud.error}</div>}
      {error && <div className="dispatch-catalogs__error">Không thể tải dữ liệu</div>}
      <CatalogTableShell
        title="Danh mục Xe nội bộ"
        tabs={(
          <Tabs
            tabs={statusTabs}
            value={statusFilter}
            onChange={(id) => setStatusFilter(id as 'all' | 'active' | 'down')}
            variant="boxed"
            ariaLabel="Lọc theo trạng thái xe"
          />
        )}
        actions={(
          <Button size="sm" color="primary" iconLeading={Plus} onPress={crud.showForm}>
            Thêm xe đầu kéo
          </Button>
        )}
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm biển số hoặc tài xế…"
        totalLabel={`${filtered.length}/${trucks.length} xe`}
        hasActiveFilters={statusFilter !== 'all' || carrierFilter !== '' || search.trim() !== ''}
        onReset={() => { setStatusFilter('all'); setCarrierFilter(''); setSearch(''); }}
        filters={(
          // ONE criterion beyond the status group: the owning carrier rides the
          // bar inline while the strip fits two rows and folds into `Bộ lọc`
          // when the width leaves no other choice (card 20260927_152) — the
          // measured fold, not a breakpoint. Its width belongs to
          // FilterBar.css/ListFilterBar.css (`width:auto`, 180px floor).
          <FilterDropdown
            count={carrierFilter === '' ? 0 : 1}
            ariaLabel="Bộ lọc"
            dialogLabel="Bộ lọc xe đầu kéo"
            onReset={() => setCarrierFilter('')}
          >
            <UuiSelectField
              label="Lọc theo nhà xe"
              hideLabel
              ariaLabel="Lọc theo nhà xe"
              value={carrierFilter}
              onChange={(e) => setCarrierFilter(e.target.value)}
              options={[
                { value: '', label: 'Nhà xe: Tất cả' },
                { value: 'UNASSIGNED', label: 'Nhà xe: Chưa phân' },
                ...carriers.map((c) => ({ value: String(c.id), label: c.name })),
              ]}
            />
          </FilterDropdown>
        )}
      >
        {loading ? (
          <div className="dispatch-catalogs__empty">Đang tải…</div>
        ) : !error && filtered.length === 0 ? (
          <div className="dispatch-catalogs__empty">
            {needle ? 'Không có xe khớp tìm kiếm' : 'Chưa có xe đầu kéo nào'}
          </div>
        ) : (
          <table className="dispatch-catalogs__table">
            <thead>
              <tr>
                <SortHeader label="Biển số" sortKey="licensePlate" sort={sort} onSortChange={applySort} />
                {colPresence.carrier && <SortHeader label="Nhà xe" sortKey="carrierName" sort={sort} onSortChange={applySort} />}
                {colPresence.trailer && <SortHeader label="Rơ-moóc đang nối" sortKey="trailerPlate" sort={sort} onSortChange={applySort} />}
                <SortHeader label="Tài xế được gán" sortKey="driverName" sort={sort} onSortChange={applySort} />
                <SortHeader label="Trạng thái" sortKey="status" sort={sort} onSortChange={applySort} />
                <th aria-label="Thao tác" />
              </tr>
            </thead>
            <tbody>
              {rows.map((t: TruckType) => {
                const trailer = t.currentTrailerId ? trailerById.get(t.currentTrailerId) : undefined;
                return (
                  <tr
                    key={t.id}
                    style={{ cursor: 'pointer' }}
                    onClick={() => crud.showEdit(t.id)}
                  >
                    <td data-label="Biển số" className="dispatch-catalogs__plate">
                      <button type="button" className="dispatch-catalogs__edit" aria-label={`Chỉnh sửa xe ${t.licensePlate}`} onClick={(event) => { event.stopPropagation(); crud.showEdit(t.id); }}>{t.licensePlate}</button>
                    </td>
                    {colPresence.carrier && <td data-label="Nhà xe" data-empty={t.carrierId == null || undefined}>{t.carrierId != null ? carrierNameById.get(t.carrierId) ?? 'Nhà xe chưa xác định' : '—'}</td>}
                    {colPresence.trailer && <td data-label="Rơ-moóc đang nối" data-empty={!trailer || undefined}>{trailer ? trailer.licensePlate : '—'}</td>}
                    <td data-label="Tài xế được gán">{driverByTruck.get(t.id) ?? 'Chưa phân công'}</td>
                    <td data-label="Trạng thái">
                      <BadgeWithDot
                        size="sm"
                        color={t.status === 'ACTIVE' ? 'success' : t.status === 'MAINTENANCE' ? 'warning' : 'gray'}
                      >
                        {TRUCK_STATUS[t.status] || t.status}
                      </BadgeWithDot>
                    </td>
                    <td data-label="Thao tác" onClick={(e) => e.stopPropagation()}>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          onClick={() => openAssign(t)}
                        >
                          Phân công lái xe
                        </button>
                        {isAdmin && (
                          <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            onClick={() => setAssignOpsTruck(t)}
                            title={opsByTruck.get(t.id) ? `Ops: ${opsByTruck.get(t.id)}` : 'Chưa gán Ops'}
                          >
                            Ops phụ trách{opsByTruck.get(t.id) ? ' •' : ''}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn--danger-outline btn--sm"
                          onClick={async () => {
                            const ok = await confirm(`Xóa xe đầu kéo ${t.licensePlate}?`, { variant: 'danger', confirmLabel: 'Xóa' });
                            if (ok) await crud.remove(t.id);
                          }}
                        >
                          Xóa
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </CatalogTableShell>
      <TruckFormModal
        isOpen={crud.open}
        saving={crud.saving}
        item={crud.editingId != null ? trucks.find((t) => t.id === crud.editingId) : undefined}
        carrierOptions={carriers}
        trailerOptions={trailers
          .filter((t) => (t as { status?: string }).status === 'ACTIVE')
          .map((t) => ({
            id: t.id,
            licensePlate: t.licensePlate,
            type: (t as { type?: string | null }).type ?? null,
            coupledToPlate: trucks.find((truck) => truck.currentTrailerId === t.id)?.licensePlate ?? null,
          }))}
        onsave={(d) => crud.editingId != null ? crud.update(crud.editingId, d) : crud.create(d)}
        oncancel={crud.closeForm}
      />
      {dialog}
      <AssignDriverDialog
        isOpen={assignOpen}
        saving={assignSaving}
        error={assignError}
        truck={assignTruck}
        currentDriverName={assignTruck ? driverByTruck.get(assignTruck.id) ?? null : null}
        currentDriverId={assignTruck ? drivers.find((d) => d.assignedTruckId === assignTruck.id)?.id ?? null : null}
        driverOptions={driverOptions}
        onsave={saveAssign}
        oncancel={() => setAssignOpen(false)}
      />
      {assignOpsTruck && (
        <AssignOpsDialog
          truck={assignOpsTruck}
          currentOpsName={opsByTruck.get(assignOpsTruck.id) ?? null}
          onClose={() => setAssignOpsTruck(null)}
        />
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Phone, Plus, Trash2 } from 'lucide-react';

import { PageHeader, Modal } from '../../components/UI';
import { Alert } from '../../components/shared/Alert';
import { useToast } from '../../components/shared/Toast';
import { Field } from '../../components/config/Field';
import { FormActions } from '../../components/config/FormActions';
import { FilterBar } from '../../design-system';
import { FilterDropdown } from '../../components/FilterDropdown';
import { UuiSelectField } from '../../design-system/forms/UuiSelectField';
import { configClient } from '../../api/configClient';
import { qk } from '../../api/keys';
import { SortHeader } from '../../components/shared/SortHeader';
import { nextTableSort, sortClientSide, type TableSortState } from '../../lib/table-sort';
import { OperationalSiteCreateDialog } from '../../components/shipment/OperationalSiteCreateDialog';
import '../../styles/record-table.css';
import '../../styles/operational-table-typography.css';
import {
  deleteAdminOperationalSite,
  listAdminOperationalSites,
  updateAdminOperationalSite,
  type AdminOperationalSite,
} from '../../api/shipmentClient';
import { identityLabels, operationalSiteContacts, type OperationalSiteContact, type Route } from '@tingting/shared';
import { OperationalSiteContactsEditor } from '../../components/shipment/OperationalSiteContactsEditor';
import { telHref } from '../../components/TelLink';
import { removeDiacritics } from '../../lib/format';
import './config-page.css';

type SiteDraft = {
  name: string;
  shortName: string;
  routeId: number | null;
  address: string;
  googleMapsUrl: string;
  contactName: string;
  contactPhone: string;
  contacts: OperationalSiteContact[];
  warehouseContactInfo: string;
  liftInfo: string;
  dropInfo: string;
  cleaningInfo: string;
  invoiceName: string;
  invoiceAddress: string;
  invoiceTaxCode: string;
  strictRules: string;
  isActive: boolean;
};

function draftFrom(site: AdminOperationalSite): SiteDraft {
  return {
    name: site.name,
    shortName: site.shortName || '',
    routeId: site.routeId,
    address: site.address,
    googleMapsUrl: site.googleMapsUrl || '',
    contactName: site.contactName || '',
    contactPhone: site.contactPhone || '',
    contacts: operationalSiteContacts(site),
    warehouseContactInfo: site.warehouseContactInfo || '',
    liftInfo: site.liftInfo || '',
    dropInfo: site.dropInfo || '',
    cleaningInfo: site.cleaningInfo || '',
    invoiceName: site.invoiceName || '',
    invoiceAddress: site.invoiceAddress || '',
    invoiceTaxCode: site.invoiceTaxCode || '',
    strictRules: site.strictRules || '',
    isActive: site.isActive,
  };
}

export default function FactoriesConfigPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState('');
  const [customerFilter, setCustomerFilter] = useState('');
  const [sort, setSort] = useState<TableSortState | null>(null);
  const handleSort = (key: string) => setSort(current => nextTableSort(current, key));
  const [editing, setEditing] = useState<AdminOperationalSite | null>(null);
  const [draft, setDraft] = useState<SiteDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  // R29 (card 20261002_263): the row's Xóa action parks the site here until
  // the confirm modal answers — the tap itself never deletes.
  const [deleting, setDeleting] = useState<AdminOperationalSite | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const sitesQuery = useQuery({
    queryKey: qk.catalogs.adminOperationalSites,
    queryFn: listAdminOperationalSites,
  });
  const routesQuery = useQuery({
    queryKey: qk.catalogs.adminSiteRoutes,
    queryFn: () => configClient.getRoutesList(),
  });
  // Full customer catalog for the create dialog's customer picker (the site
  // list itself only exposes customers that already have a site).
  const customersQuery = useQuery({
    queryKey: qk.catalogs.allCustomers,
    queryFn: () => configClient.getAllCustomers(),
  });
  const routes: Route[] = routesQuery.data ?? [];
  // SIL-1511 — factory→route binding reads the SAME identity labels as the
  // tariff surfaces (+ same-name disambiguation); the row tooltip keeps the
  // full catalog name.
  const routeLabels = useMemo(() => identityLabels(routes), [routes]);

  const sites = useMemo(() => sitesQuery.data ?? [], [sitesQuery.data]);
  const customers = useMemo(() => {
    const seen = new Map<string, string>();
    for (const site of sites) seen.set(String(site.customerId), site.customerName);
    return [...seen.entries()].map(([id, name]) => ({ id, name }));
  }, [sites]);

  const filtered = useMemo(() => {
    const terms = removeDiacritics(search).toLocaleLowerCase('vi').trim().split(/\s+/).filter(Boolean);
    const matched = sites.filter((site) => {
      if (customerFilter && String(site.customerId) !== customerFilter) return false;
      const text = removeDiacritics([site.code, site.name, site.shortName, site.address, site.customerName].filter(Boolean).join(' ')).toLocaleLowerCase('vi');
      return terms.every(term => text.includes(term));
    });
    return sortClientSide(matched, sort, {
      customerName: s => s.customerName,
      code: s => s.code,
      name: s => s.name,
      address: s => s.address,
    }, (a, b) => a.id - b.id);
  }, [sites, search, customerFilter, sort]);

  function openEdit(site: AdminOperationalSite) {
    setEditing(site);
    setDraft(draftFrom(site));
    setError(null);
  }

  async function save() {
    if (!editing || !draft) return;
    setSaving(true);
    setError(null);
    try {
      await updateAdminOperationalSite(editing.id, {
        expectedVersion: editing.version,
        name: draft.name,
        shortName: draft.shortName || undefined,
        ...(draft.routeId !== editing.routeId ? { routeId: draft.routeId ?? null } : {}),
        address: draft.address,
        googleMapsUrl: draft.googleMapsUrl || null,
        contactName: draft.contactName || null,
        contactPhone: draft.contactPhone || null,
        ...(draft.contacts.length || operationalSiteContacts(editing).length ? { contacts: draft.contacts } : {}),
        warehouseContactInfo: draft.warehouseContactInfo || null,
        liftInfo: draft.liftInfo || null,
        dropInfo: draft.dropInfo || null,
        cleaningInfo: draft.cleaningInfo || null,
        invoiceName: draft.invoiceName || null,
        invoiceAddress: draft.invoiceAddress || null,
        invoiceTaxCode: draft.invoiceTaxCode || null,
        strictRules: draft.strictRules || null,
        isActive: draft.isActive,
      });
      toast({ kind: 'success', message: 'Đã lưu nhà máy / kho.' });
      setEditing(null);
      setDraft(null);
      await queryClient.invalidateQueries({ queryKey: qk.catalogs.adminOperationalSites });
    } catch (err) {
      setError((err as Error)?.message || 'Không thể lưu nhà máy / kho.');
    } finally {
      setSaving(false);
    }
  }

  const isFactory = editing?.siteType === 'FACTORY';

  /** SIL-467 one-baseline details + K4.54 (SIL-1225): the first contact's
   * name rides BESIDE the address with the first dialable number (the same
   * group, one line), and the full address + every contact stay reachable
   * through the title tooltip. */
  const detailsOf = (site: AdminOperationalSite) => {
    const contacts = operationalSiteContacts(site);
    const phone = contacts[0]?.phone ?? site.contactPhone ?? null;
    const contactName = contacts[0]?.name ?? site.contactName ?? null;
    const title = [
      site.address || 'Chưa có địa chỉ',
      ...contacts.map((contact) => `Liên hệ ${contact.name}: ${contact.phone}`),
      !contacts.length && site.contactName ? `${site.contactName} · Chưa có số điện thoại` : null,
    ].filter(Boolean).join('\n');
    return { contacts, phone, contactName, title };
  };

  async function confirmDelete() {
    if (!deleting || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await deleteAdminOperationalSite(deleting.id);
      toast({ kind: 'success', message: `Đã xóa ${deleting.name}.` });
      setDeleting(null);
      await queryClient.invalidateQueries({ queryKey: qk.catalogs.adminOperationalSites });
    } catch (err) {
      // 409 keeps the dialog open: the site is still referenced by a live
      // shipment, so the operator reads the business message in place.
      setDeleteError((err as Error)?.message || 'Không thể xóa nhà máy / kho.');
    } finally {
      setDeleteBusy(false);
    }
  }

  return (
    <div className="cfg-page cfg-page--factories fade-up">
      <PageHeader
        title="Nhà máy / Kho"
        description="Danh mục nhà máy và kho lấy hàng của từng khách hàng. Tạo mới tại đây hoặc từ form nhận lô của CUS."
        onBack={() => navigate('/config')}
        iconName="company-profile"
      />
      <div className="table-wrap">
        <FilterBar
          search={{
            value: search,
            onChange: setSearch,
            placeholder: 'Tìm theo mã, tên, địa chỉ…',
            ariaLabel: 'Tìm nhà máy / kho',
          }}
          actions={(
            <>
              <button className="btn btn--primary" onClick={() => setCreateOpen(true)} disabled={customersQuery.isLoading}>
                <Plus size={14} /> Tạo mới
              </button>
              {/* A failed list fetch is not an empty catalog (card 20261004_333):
                  the "0 mục" counter and the empty-state copy must never claim
                  data absence while the query is in error — the Alert below
                  carries the state instead. */}
              {!sitesQuery.isError && (
                <span className="cfg-page__summary">
                  <strong>{`${filtered.length} mục${sites.length !== filtered.length ? ` / ${sites.length}` : ''}`}</strong>
                </span>
              )}
            </>
          )}
        >
          {/* Khách hàng is the search's only blind spot, so it is this surface's
              one secondary criterion: `Bộ lọc` owns it and reports it. */}
          <FilterDropdown
            count={customerFilter ? 1 : 0}
            ariaLabel="Bộ lọc"
            dialogLabel="Bộ lọc nhà máy / kho"
            onReset={() => setCustomerFilter('')}
          >
            <UuiSelectField
              label="Khách hàng"
              value={customerFilter}
              onChange={(e) => setCustomerFilter(e.target.value)}
              options={[{ value: '', label: 'Tất cả khách hàng' }, ...customers.map((customer) => ({ value: customer.id, label: customer.name }))]}
            />
          </FilterDropdown>
        </FilterBar>
        <div className="table-scroll">
          {/* SIL-1412 (id 1812): dense one-line desktop — the table-mode opt-in
              returns real table geometry from 768px up and the dense recipe
              (record-table.css) owns the ≥768px face (13px body, 6px 10px,
              36px floor). The phone keeps the labelled card face (<768px). */}
          <div className="record-table-wrap record-table-wrap--table">
          <table className="record-table ops-table record-table--dense factories-table">
            <caption className="sr-only">Danh mục nhà máy / kho theo khách hàng</caption>
            {/* SIL-650: ONE width source per column. The Thao tác col used to
                race its own th/td `width: 120px` hint with a 12% share — fixed
                layout engines disagree on which wins, so the whole board's
                shares drifted per browser (the owner screenshot's overflowing
                geometry). Percentages own the four data columns; the action
                column is a fixed 120px everywhere, matching the CSS hint. */}
            <colgroup>
              {[15, 33, 16, 24].map((width, index) => <col key={index} style={{ width: `${width}%` }} />)}
              <col style={{ width: 120 }} />
            </colgroup>
            <thead>
              <tr>
                <SortHeader label="Khách hàng" sortKey="customerName" sort={sort} onSortChange={handleSort} />
                <SortHeader label="Mã · Tên" sortKey="code" sort={sort} onSortChange={handleSort} />
                <th>Tuyến</th>
                <SortHeader label="Địa chỉ · Liên hệ" sortKey="address" sort={sort} onSortChange={handleSort} />
                <th style={{ width: 120 }}><span className="sr-only">Thao tác</span></th>
              </tr>
            </thead>
            <tbody>
              {/* Card 20261004_333 — query state maps to render explicitly:
                  error renders the Alert + retry (never "0 mục"/empty-state),
                  loading renders "Đang tải…", and only a SUCCESSFUL empty
                  result may claim the catalog is empty. */}
              {sitesQuery.isError && (
                <tr className="cfg-empty-row">
                  <td colSpan={5} data-label="" style={{ textAlign: 'center', padding: '28px 12px' }}>
                    <Alert
                      variant="error"
                      style="soft"
                      action={(
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          disabled={sitesQuery.isFetching}
                          onClick={() => { void sitesQuery.refetch(); }}
                        >
                          {sitesQuery.isFetching ? 'Đang thử lại…' : 'Thử lại'}
                        </button>
                      )}
                    >
                      Không thể tải danh sách nhà máy / kho
                    </Alert>
                  </td>
                </tr>
              )}
              {!sitesQuery.isError && filtered.length === 0 && (
                <tr className="cfg-empty-row">
                  <td colSpan={5} data-label="" style={{ textAlign: 'center', padding: '28px 12px', color: 'var(--fg-3)' }}>
                    {sitesQuery.isLoading
                      ? 'Đang tải…'
                      : sites.length ? 'Không tìm thấy nhà máy / kho phù hợp. Thử từ khóa khác hoặc xóa bộ lọc.'
                      : 'Chưa có nhà máy / kho nào. Dùng nút "Tạo mới" hoặc form nhận lô của CUS.'}
                  </td>
                </tr>
              )}
              {filtered.map((site) => {
                // SIL-467: TRẠNG THÁI column removed by owner directive — an
                // inactive site keeps its information as the row's dimming
                // plus a "Đã ngưng" tooltip (no pill, no extra column).
                const details = detailsOf(site);
                return (
                  <tr
                    key={site.id}
                    style={site.isActive ? undefined : { opacity: 0.62 }}
                    title={site.isActive ? undefined : 'Đã ngưng'}
                  >
                    {/* K4.54 (SIL-1225): Khách hàng/Tuyến are the row's only
                        wrap-capable cells — a 2-line wrap pushed the row to
                        55px, ngoài luật 48–52px. The board's own SIL-467 law:
                        one line, ellipsis, the whole value in the title. */}
                    <td data-label="Khách hàng" className="factory-cell-cut" title={site.customerName}>{site.customerName}</td>
                    <td data-label="Mã · Tên">
                      <div className="factory-identity">
                        <span className="factory-type-chip">{site.siteType === 'FACTORY' ? 'Nhà máy' : 'Kho'}</span>
                        <span className="factory-code">{site.code}</span>
                        <span className="factory-identity-sep" aria-hidden="true">·</span>
                        {/* K4.53 (SIL-1036): the short name IS the row's
                            reading name (ASKEY-XƯỞNG 1, not the full legal
                            name); a site without a short name falls back to
                            its full name, and the tooltip always carries the
                            full legal text (SIL-467 no-cut law — the cut is
                            an ellipsis with the whole value in title). */}
                        <span className="factory-name" title={site.name}>{site.shortName?.trim() || site.name}</span>
                        {/* SIL-467 companion: the dimmed row now names its own
                            state — a muted chip instead of a tooltip-only cue. */}
                        {!site.isActive && <span className="factory-inactive-chip">Ngừng hoạt động</span>}
                      </div>
                    </td>
                    <td data-label="Tuyến" className="factory-cell-cut" style={{ color: 'var(--fg-2)' }} title={site.siteType === 'FACTORY' ? (site.routeName ?? undefined) : undefined}>{site.siteType === 'FACTORY' ? ((site.routeId != null ? routeLabels.get(site.routeId) : undefined) ?? site.routeName ?? '—') : '—'}</td>
                    <td data-label="Địa chỉ · Liên hệ">
                      {/* K4.54 (SIL-1225): the group is ONE baseline — address,
                          contact person, SĐT và call affordance. The stacked
                          block of K4.53 pushed the row to 63px, ngoài luật
                          48–52px; one line keeps it inside. The number still
                          dials itself (DRI-01) with the explicit call
                          affordance beside. */}
                      <div className="factory-details">
                        <span className="factory-addr" title={details.title}>{site.address || 'Chưa có địa chỉ'}</span>
                        {(details.contactName || details.phone) && (
                          <div className="factory-contact">
                            {details.contactName && <span className="factory-contact-name">{details.contactName}</span>}
                            {details.phone && (
                              <>
                                {details.contactName && <span className="factory-oneline-sep" aria-hidden="true">·</span>}
                                <span className="data-token">{details.phone}</span>
                                <a
                                  className="row-action factory-call"
                                  href={telHref(details.phone)}
                                  aria-label={`Gọi ${details.phone}`}
                                  title={`Gọi ${details.phone}`}
                                >
                                  <Phone size={14} />
                                </a>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    </td>
                    <td data-label="" className="record-table__action">
                      <div className="row-actions">
                        <button
                          className="row-action"
                          title="Sửa điểm vận hành"
                          aria-label={`Sửa ${site.shortName || site.name}`}
                          onClick={() => openEdit(site)}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          className="row-action"
                          title="Xóa nhà máy / kho"
                          aria-label={`Xóa ${site.shortName || site.name}`}
                          onClick={() => setDeleting(site)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        </div>
      </div>

      <Modal
        isOpen={!!editing}
        title={editing ? `Chỉnh sửa ${editing.name}` : ''}
        subtitle="Điểm vận hành"
        polished
        onClose={() => { setEditing(null); setDraft(null); }}
        maxWidth={640}
      >
        {editing && draft && (
          <form onSubmit={(e) => e.preventDefault()}>
            {error && <Alert variant="error" style="soft">{error}</Alert>}
            <div className="cfg-form-columns">
              <div className="cfg-form-columns__full">
                <Field label="Tên điểm vận hành">
                  <input className="input" value={draft.name} required maxLength={255}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                </Field>
              </div>
              <Field label="Tên ngắn">
                <input className="input" value={draft.shortName} maxLength={255}
                  onChange={(e) => setDraft({ ...draft, shortName: e.target.value })} />
              </Field>
              {isFactory ? (
                <>
                  {/* Card 20261004_333: a failed routes feed must not look like
                      "no routes configured" — same class as the list bug. */}
                  {routesQuery.isError && (
                    <Alert
                      variant="error"
                      style="soft"
                      wrapperStyle={{ gridColumn: '1 / -1' }}
                      action={(
                        <button
                          type="button"
                          className="btn btn--secondary btn--sm"
                          disabled={routesQuery.isFetching}
                          onClick={() => { void routesQuery.refetch(); }}
                        >
                          {routesQuery.isFetching ? 'Đang thử lại…' : 'Thử lại'}
                        </button>
                      )}
                    >
                      Không thể tải danh sách tuyến đường
                    </Alert>
                  )}
                  <UuiSelectField
                    label="Tuyến đường chuẩn"
                    value={draft.routeId == null ? '' : String(draft.routeId)}
                    onChange={(e) => setDraft({ ...draft, routeId: e.target.value ? Number(e.target.value) : null })}
                    options={[
                      { value: '', label: '— Chọn tuyến —' },
                      ...routes.map((route) => ({ value: String(route.id), label: routeLabels.get(route.id) ?? route.name })),
                    ]}
                  />
                </>
              ) : (
                <Field label="Loại">
                  <input className="input" value="Kho lấy hàng (không dùng tuyến)" disabled />
                </Field>
              )}
              <div className="cfg-form-columns__full">
                <Field label="Địa chỉ">
                  <input className="input" value={draft.address} required maxLength={2000}
                    onChange={(e) => setDraft({ ...draft, address: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <OperationalSiteContactsEditor value={draft.contacts} disabled={saving} onChange={contacts => setDraft({ ...draft, contacts })} />
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Liên kết Google Maps">
                  <input className="input" value={draft.googleMapsUrl} maxLength={2000}
                    placeholder="https://maps.google.com/…"
                    onChange={(e) => setDraft({ ...draft, googleMapsUrl: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Thông tin liên hệ kho">
                  <textarea className="input" rows={2} value={draft.warehouseContactInfo} maxLength={2000}
                    placeholder="Nhiều liên hệ, SĐT trong một ô..."
                    onChange={(e) => setDraft({ ...draft, warehouseContactInfo: e.target.value })} />
                </Field>
              </div>
              {/* SIL-941 (CUS-07, §7.2.1 K7.7) — thông tin xuất hóa đơn cấp
                  nhà máy: MST, tên xuất hóa đơn, địa chỉ xuất hóa đơn (khác
                  bộ hóa đơn phí nâng/hạ). Nguồn dữ liệu gốc mà hộp 'Xem chi
                  tiết' nhà máy và trang chi tiết chuyến lái xe hiển thị. */}
              <div className="cfg-form-columns__full">
                <Field label="MST">
                  <input className="input" value={draft.invoiceTaxCode} maxLength={40}
                    onChange={(e) => setDraft({ ...draft, invoiceTaxCode: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Tên xuất hóa đơn">
                  <input className="input" value={draft.invoiceName} maxLength={255}
                    onChange={(e) => setDraft({ ...draft, invoiceName: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Địa chỉ xuất hóa đơn">
                  <input className="input" value={draft.invoiceAddress} maxLength={2000}
                    onChange={(e) => setDraft({ ...draft, invoiceAddress: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Thông tin nâng/hạ">
                  <textarea className="input" rows={2} value={draft.liftInfo} maxLength={2000}
                    onChange={(e) => setDraft({ ...draft, liftInfo: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Thông tin hạ">
                  <textarea className="input" rows={2} value={draft.dropInfo} maxLength={2000}
                    onChange={(e) => setDraft({ ...draft, dropInfo: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Thông tin vệ sinh">
                  <textarea className="input" rows={2} value={draft.cleaningInfo} maxLength={2000}
                    onChange={(e) => setDraft({ ...draft, cleaningInfo: e.target.value })} />
                </Field>
              </div>
              <div className="cfg-form-columns__full">
                <Field label="Quy định tại điểm làm hàng">
                  <textarea className="input" rows={3} value={draft.strictRules} maxLength={8000}
                    onChange={(e) => setDraft({ ...draft, strictRules: e.target.value })} />
                </Field>
              </div>
              <UuiSelectField
                label="Trạng thái"
                value={draft.isActive ? 'ACTIVE' : 'INACTIVE'}
                onChange={(e) => setDraft({ ...draft, isActive: e.target.value === 'ACTIVE' })}
                options={[
                  { value: 'ACTIVE', label: 'Đang dùng' },
                  { value: 'INACTIVE', label: 'Đã ngưng (ẩn khỏi form tạo lô)' },
                ]}
              />
            </div>
            <FormActions
              saving={saving}
              isedit
              oncancel={() => { setEditing(null); setDraft(null); }}
              onsave={() => { void save(); }}
            />
          </form>
        )}
      </Modal>

      {/* R29 destructive confirm (untitledui destructive-modal family, rebuilt
          in house tokens): names the row, states the consequence, and keeps
          the backend's 409 business message visible in place. */}
      <Modal
        isOpen={!!deleting}
        title={deleting ? `Xóa ${deleting.name}?` : ''}
        subtitle="Nhà máy / kho"
        polished
        onClose={() => { setDeleting(null); setDeleteError(null); }}
        maxWidth={440}
      >
        {deleting && (
          <div>
            {deleteError && <Alert variant="error" style="soft">{deleteError}</Alert>}
            <p style={{ margin: '0 0 12px', color: 'var(--fg-2)' }}>
              Danh mục sẽ bị xóa khỏi bảng và các form nhận lô. Lô hàng lịch sử
              vẫn giữ nguyên thông tin nhà máy này. Không thể xóa khi còn lô
              hàng đang chạy tham chiếu.
            </p>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button className="btn btn--ghost" onClick={() => { setDeleting(null); setDeleteError(null); }}>
                Hủy
              </button>
              <button className="btn btn--danger" disabled={deleteBusy} onClick={() => { void confirmDelete(); }}>
                {deleteBusy ? 'Đang xóa…' : 'Xóa'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      <OperationalSiteCreateDialog
        isOpen={createOpen}
        customers={(customersQuery.data ?? []).map((customer) => ({ id: customer.id, name: customer.name }))}
        customersError={customersQuery.isError}
        onRetryCustomers={() => void customersQuery.refetch()}
        isCustomersLoading={customersQuery.isLoading}
        defaultSiteType="FACTORY"
        routes={routes}
        routesError={routesQuery.isError}
        onRetryRoutes={() => void routesQuery.refetch()}
        isRoutesLoading={routesQuery.isLoading}
        onClose={() => setCreateOpen(false)}
        onCreated={async () => {
          setCreateOpen(false);
          toast({ kind: 'success', message: 'Đã tạo nhà máy / kho.' });
          await queryClient.invalidateQueries({ queryKey: qk.catalogs.adminOperationalSites });
        }}
        // Inline route creation must refresh the page's route catalog too — the
        // dialog's internal createdRoutes list is wiped on reopen, so without
        // this the next create session would not see the new route.
        onRouteCreated={() => {
          void queryClient.invalidateQueries({ queryKey: qk.catalogs.adminSiteRoutes });
        }}
      />
    </div>
  );
}

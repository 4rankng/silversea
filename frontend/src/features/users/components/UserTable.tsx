import {
  Plus, Pencil, Trash2,
  Loader2, KeyRound, Mail, UserX, MoreVertical,
  ArrowUpDown, ArrowUp, ArrowDown, Building2,
  Users, ShieldCheck, UserCog,
} from 'lucide-react';
import { useState } from 'react';
import { useDropdownDismiss } from '../../../hooks/useDropdownDismiss';
import { Role, ROLE_LABELS, ROLE_PILL, FilterKey } from '../utils';
import type { UserRow } from '../utils';
import { StatusStrip, StatusSwatch } from '../../../components/shared/StatusStrip';
import { PageHeader } from '../../../components/UI';
import { EmptyState, FilterBar, Pagination, SummaryRail, Tabs } from '../../../design-system';
import '../../../styles/record-table.css';
import '../../../styles/operational-table-typography.css';

interface UserTableProps {
  paginated: UserRow[];
  /** Filtered count from the server — drives the footer range + pagination. */
  filteredTotal: number;
  /** Per-role counts over the full visible set, for the active filter pill's badge. */
  roleCounts?: Record<string, number>;
  total: number;
  staffCount: number;
  driverCount: number;
  customerCount: number;
  inactiveCount: number;
  filter: FilterKey;
  search: string;
  canManage: boolean;
  canDelete?: boolean;
  /** Accountant scope: may open the edit Drawer for DRIVER rows only. */
  businessUnitMap?: Map<number, string>;
  deleting: number | null;
  currentUserId?: number;
  onFilterChange: (f: FilterKey) => void;
  onSearchChange: (s: string) => void;
  onEdit: (u: UserRow) => void;
  onDelete: (id: number) => void;
  onAdd: () => void;
  // Sort props
  sortBy: 'name' | 'role' | 'status' | 'date' | null;
  sortOrder: 'asc' | 'desc';
  onSort: (field: 'name' | 'role' | 'status' | 'date') => void;
  // Pagination props
  currentPage: number;
  pageSize: number;
  onPageChange: (page: number) => void;
}

const AVATAR_CLS: Record<Role, string> = {
  [Role.ADMIN]: 'user-avatar--admin',
  [Role.MANAGER]: 'user-avatar--manager',
  [Role.ACCOUNTANT]: 'user-avatar--accountant',
  [Role.DRIVER]: 'user-avatar--driver',
  [Role.OPS]: 'user-avatar--forwarder',
  [Role.CUSTOMER]: 'user-avatar--forwarder',
  [Role.CUS]: 'user-avatar--accountant',
  [Role.DISPATCHER]: 'user-avatar--manager',
};

const AVATAR_ICON: Record<Role, typeof Users> = {
  [Role.ADMIN]: ShieldCheck,
  [Role.MANAGER]: UserCog,
  [Role.ACCOUNTANT]: KeyRound,
  [Role.DRIVER]: Users,
  [Role.OPS]: UserCog,
  [Role.CUSTOMER]: Users,
  [Role.CUS]: UserCog,
  [Role.DISPATCHER]: UserCog,
};

function RoleAvatar({ role }: { role: Role }) {
  const Icon = AVATAR_ICON[role] || Users;
  return (
    <div className={`user-avatar ${AVATAR_CLS[role]}`}>
      <Icon size={18} aria-hidden="true" />
    </div>
  );
}

/** Can the current user edit this row? Only full managers can — the accountant
 *  driver-only edit mode could never run (casbin never granted accountants the
 *  users resource; the route guard blocks them entirely). */
function canEditRow(u: UserRow, canManage: boolean) {
  return canManage;
}

export function UserTable({
  paginated, filteredTotal, roleCounts, total, staffCount, driverCount, customerCount, inactiveCount,
  filter, search, canManage, canDelete = canManage,
  deleting, currentUserId,
  businessUnitMap,
  onFilterChange, onSearchChange, onEdit, onDelete, onAdd,
  sortBy, sortOrder, onSort,
  currentPage, pageSize, onPageChange,
}: UserTableProps) {
  return (
    <>
      {/* ── Page header ─────────────────────────────────────────────────── */}
      <PageHeader
        title={<>Quản lý <em>người dùng</em></>}
        iconName="users-hr"
        description={`${total} tài khoản · ${staffCount} nhân sự · ${driverCount} lái xe`}
        action={
          canManage ? (
            <button
              className="btn btn--primary"
              onClick={onAdd}
              style={{ display: 'flex', alignItems: 'center', gap: 8 }}
            >
              <Plus size={14} /> Thêm tài khoản
            </button>
          ) : null
        }
      />

      {/* ── Summary rail ─────────────────────────────────────────────────── */}
      <SummaryRail
        ariaLabel="Tóm tắt tài khoản"
        items={[
          { label: 'Tổng tài khoản', value: total },
          { label: 'Nhân sự văn phòng', value: staffCount },
          { label: 'Lái xe', value: driverCount },
          { label: 'Khách hàng', value: customerCount },
          { label: 'Bị khoá / Ngưng', value: inactiveCount, tone: inactiveCount > 0 ? 'warning' : undefined },
        ]}
      />

      {/* ── Filters: the ONE shared strip (card 20260927_152) ────────────── */}
      {/* One shared category picker keeps every role/count reachable without
          a multi-row role strip. The bar owns the search and control layout. */}
      <div data-tour-id="users-role-filters">
        <FilterBar
          search={{
            value: search,
            onChange: onSearchChange,
            placeholder: 'Tìm theo username, email, SĐT...',
            ariaLabel: 'Tìm tài khoản',
          }}
        >
          <Tabs
            variant="boxed"
            presentation="select"
            ariaLabel="Lọc tài khoản theo vai trò"
            value={filter}
            onChange={(id) => onFilterChange(id as FilterKey)}
            tabs={(['all', ...Object.values(Role)] as FilterKey[]).map(f => ({
              id: f,
              label: f === 'all' ? 'Tất cả' : ROLE_LABELS[f as Role],
              count: f === 'all' ? total : roleCounts?.[f] ?? 0,
            }))}
          />
        </FilterBar>
      </div>

      {/* ── Unified panel: table + footer ───────────────────────────────── */}
      <div className="users-table-panel" data-tour-id="users-table">
        {/* Legend */}
        {canManage && (
          <div className="users-list-legend">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Pencil size={12} style={{ opacity: 0.5 }} />
              Nhấp vào hàng để chỉnh sửa
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <StatusSwatch status="ACTIVE" />
              Hoạt động
            </span>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <StatusSwatch status="LOCKED" />
              Bị khoá
            </span>
          </div>
        )}

        {/* Desktop table */}
        <DesktopTable
          filtered={paginated}
          canManage={canManage}
          canDelete={canDelete}
          businessUnitMap={businessUnitMap}
          deleting={deleting}
          currentUserId={currentUserId}
          onEdit={onEdit}
          onDelete={onDelete}
          sortBy={sortBy}
          sortOrder={sortOrder}
          onSort={onSort}
        />

        {/* Mobile cards */}
        <MobileCardList
          filtered={paginated}
          canManage={canManage}
          canDelete={canDelete}
          businessUnitMap={businessUnitMap}
          deleting={deleting}
          currentUserId={currentUserId}
          onEdit={onEdit}
          onDelete={onDelete}
        />

        {/* Footer */}
        {(() => {
          const totalPages = Math.ceil(filteredTotal / pageSize);
          const startIdx = filteredTotal === 0 ? 0 : (currentPage - 1) * pageSize + 1;
          const endIdx = Math.min(filteredTotal, currentPage * pageSize);
          const summary = (
            <span className="users-table-foot__summary">
              Hiển thị <strong style={{ fontFamily: 'var(--font-data)' }}>{startIdx}-{endIdx}</strong> trong số <strong style={{ fontFamily: 'var(--font-data)' }}>{filteredTotal}</strong> tài khoản
            </span>
          );
          return (
            <div className="table-foot users-table-foot">
              {totalPages > 1 ? <Pagination page={currentPage} totalPages={totalPages} summary={summary} onChange={onPageChange} /> : summary}
            </div>
          );
        })()}
      </div>

      {/* Permission notice */}
      {!canManage && (
        <div style={{
          marginTop: 20, padding: '12px 16px',
          background: 'var(--surface-2)', borderRadius: 8,
          display: 'flex', alignItems: 'center', gap: 10,
          color: 'var(--ink-3)', fontSize: 'var(--text-data-size)',
        }}>
          <KeyRound size={14} />
          {'Chỉ quản trị viên hoặc giám đốc mới có thể tạo, sửa hoặc xóa tài khoản.'}
        </div>
      )}
    </>
  );
}

/* ── Desktop table (inside panel) ─────────────────────────────────────────── */

function DesktopTable({
  filtered, canManage, canDelete: _canDelete, deleting: _deleting, currentUserId,
  businessUnitMap,
  onEdit, onDelete: _onDelete,
  sortBy, sortOrder, onSort,
}: {
  filtered: UserRow[];
  canManage: boolean;
  canDelete: boolean;
  businessUnitMap?: Map<number, string>;
  deleting: number | null;
  currentUserId?: number;
  onEdit: (u: UserRow) => void;
  onDelete: (id: number) => void;
  sortBy: 'name' | 'role' | 'status' | 'date' | null;
  sortOrder: 'asc' | 'desc';
  onSort: (field: 'name' | 'role' | 'status' | 'date') => void;
}) {
  // SIL-1413 (id 1813) — 'an cot all-empty' (the register's hide rule "tự ẩn
  // cột nào toàn —"): a value column whose data is missing for EVERY rendered
  // row hides — display only, data-dependent, reversible when data appears.
  // Phân quyền / Trạng thái always carry their chip so they never take part;
  // the desktop table is the only surface (the mobile card list is its own
  // render and keeps every field).
  const hasCode = filtered.some((u) => (u.employeeCode ?? '').trim() !== '');
  const hasName = filtered.some((u) => (u.fullName ?? '').trim() !== '');
  const hasUsername = filtered.some((u) => (u.username ?? '').trim() !== '');
  const hasEmail = filtered.some((u) => (u.email ?? '').trim() !== '');
  const hasUnits = filtered.some((u) => (u.businessUnitIds ?? []).some((id) => (businessUnitMap?.get(id) ?? '').trim() !== ''));
  const codeCls = hasCode ? '' : ' user-col--all-empty';
  const nameCls = hasName ? '' : ' user-col--all-empty';
  const usernameCls = hasUsername ? '' : ' user-col--all-empty';
  const emailCls = hasEmail ? '' : ' user-col--all-empty';
  const unitsCls = hasUnits ? '' : ' user-col--all-empty';
  const visibleCols = 7 - [hasCode, hasName, hasUsername, hasEmail, hasUnits].filter((has) => !has).length;
  return (
    <div className="desktop-only">
      <div className="record-table-wrap record-table-wrap--table">
        <table className="record-table ops-table" style={{ tableLayout: 'fixed' }}>
          <thead>
            <tr>
              <th className={`user-col--code${codeCls}`}>Mã NV</th>
              <th className={`user-col--name${nameCls}`} aria-sort={sortBy === 'name' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="table-sort-button" onClick={() => onSort('name')}>
                  Họ tên
                  {sortBy === 'name' ? (sortOrder === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />) : <ArrowUpDown size={13} aria-hidden="true" className="table-sort-button__icon--idle" />}
                </button>
              </th>
              <th className={`user-col--username${usernameCls}`}>Tên đăng nhập</th>
              <th aria-sort={sortBy === 'role' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="table-sort-button" onClick={() => onSort('role')}>
                  Phân quyền
                  {sortBy === 'role' ? (sortOrder === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />) : <ArrowUpDown size={13} aria-hidden="true" className="table-sort-button__icon--idle" />}
                </button>
              </th>
              <th className={`user-col--email${emailCls}`}>Email</th>
              <th className={`user-col--units${unitsCls}`}>Bộ phận</th>
              <th aria-sort={sortBy === 'status' ? (sortOrder === 'asc' ? 'ascending' : 'descending') : 'none'}>
                <button type="button" className="table-sort-button" onClick={() => onSort('status')}>
                  Trạng thái
                  {sortBy === 'status' ? (sortOrder === 'asc' ? <ArrowUp size={13} aria-hidden="true" /> : <ArrowDown size={13} aria-hidden="true" />) : <ArrowUpDown size={13} aria-hidden="true" className="table-sort-button__icon--idle" />}
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr>
                <td colSpan={visibleCols} data-label="">
                  <div className="users-empty">
                    <EmptyState variant="compact" context="users" title="Không tìm thấy tài khoản" description="Thử thay đổi bộ lọc hoặc từ khóa tìm kiếm" />
                  </div>
                </td>
              </tr>
            )}
            {filtered.map(u => {
              const pill = ROLE_PILL[u.role] || { cls: 'pill pill--neutral', label: u.role };
              const isMe = u.id === currentUserId;
              const editable = canEditRow(u, canManage);
              const unitIds = u.businessUnitIds ?? [];
              const unitNames = unitIds.length > 0
                ? unitIds.map(id => businessUnitMap?.get(id) ?? '').filter(Boolean).join(', ')
                : null;
              return (
                <tr
                  key={u.id}
                  className={editable ? 'is-clickable' : undefined}
                  onClick={editable ? () => onEdit(u) : undefined}
                  onKeyDown={editable ? (event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onEdit(u);
                    }
                  } : undefined}
                  tabIndex={editable ? 0 : undefined}
                  style={{ cursor: editable ? 'pointer' : 'default' }}
                >
                  <td data-label="Mã NV" className={`user-col--code${codeCls}`} style={{ position: 'relative' }}>
                    <StatusStrip status={u.status} />
                    <span className="user-atom" style={{ fontFamily: 'var(--font-data)', fontSize: 'var(--text-data-size)' }}>{u.employeeCode ?? '—'}</span>
                  </td>
                  <td data-label="Họ tên" className={`user-col--name${nameCls}`}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <RoleAvatar role={u.role} />
                      <div>
                        <div className="user-name">
                          {u.fullName
                            // SIL-1413 (id 1813) supersession 2026-11-29 — free-text
                            // name: one baseline, cut at 200px, the full name in the
                            // title tooltip (pattern SIL-467 .factory-name).
                            ? <span className="user-cell-cut" title={u.fullName}>{u.fullName}</span>
                            : <span style={{ color: 'var(--ink-3)', fontStyle: 'italic' }}>—</span>}
                          {isMe && <span className="user-name__you">(bạn)</span>}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td data-label="Tên đăng nhập" className={`user-col--username${usernameCls}`}>
                    <span className="user-handle user-atom">{u.username || '—'}</span>
                  </td>
                  <td data-label="Phân quyền">
                    <span className={pill.cls}><span className="dot" />{pill.label}</span>
                  </td>
                  <td data-label="Email" className={`user-col--email${emailCls}`}>
                    {u.email
                      ? <span className="user-cell-cut" style={{ fontSize: 'var(--text-data-size)' }} title={u.email}>{u.email}</span>
                      : <span style={{ color: 'var(--ink-4)' }}>—</span>}
                  </td>
                  <td data-label="Bộ phận" className={`user-col--units${unitsCls}`}>
                    {unitNames
                      ? <span className="user-cell-cut" style={{ fontSize: 'var(--text-data-size)' }} title={unitNames}>{unitNames}</span>
                      : <span style={{ color: 'var(--ink-4)' }}>—</span>}
                  </td>
                  <td data-label="Trạng thái" style={{ whiteSpace: 'nowrap' }}>
                    <span className={u.status === 'ACTIVE' ? 'pill pill--success' : 'pill pill--danger'}>
                      <span className="dot" />{u.status === 'ACTIVE' ? 'Hoạt động' : 'Bị khoá'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ── Mobile card list (inside panel) ──────────────────────────────────────── */

function MobileCardList({ filtered, canManage, canDelete, businessUnitMap, deleting, currentUserId, onEdit, onDelete }: {
  filtered: UserRow[];
  canManage: boolean;
  canDelete: boolean;
  businessUnitMap?: Map<number, string>;
  deleting: number | null;
  currentUserId?: number;
  onEdit: (u: UserRow) => void;
  onDelete: (id: number) => void;
}) {
  const [activeMenuId, setActiveMenuId] = useState<number | null>(null);
  // The kebab menu joins the global click-away / Escape dismissal layer.
  useDropdownDismiss(activeMenuId !== null, () => setActiveMenuId(null));

  return (
    <div className="mobile-only">
      {filtered.length === 0 ? (
        <div className="users-empty">
          <div className="users-empty__icon"><UserX size={24} /></div>
          <p className="users-empty__title">Không tìm thấy tài khoản</p>
          <p className="users-empty__desc">Thử thay đổi bộ lọc hoặc từ khóa tìm kiếm</p>
        </div>
      ) : (
        filtered.map(u => {
          const pill = ROLE_PILL[u.role] || { cls: 'pill pill--neutral', label: u.role };
          const isMe = u.id === currentUserId;
          const editable = canEditRow(u, canManage);
          const unitIds = u.businessUnitIds ?? [];
          const unitNames = unitIds.length > 0
            ? unitIds.map(id => businessUnitMap?.get(id) ?? '').filter(Boolean).join(', ')
            : null;
          return (
            <div
                  key={u.id}
                  className={`m-card users-mobile-card${editable ? ' is-clickable' : ''}`}
                  style={{ cursor: editable ? 'pointer' : 'default', position: 'relative' }}
                  onClick={editable ? () => onEdit(u) : undefined}
                  onKeyDown={editable ? (event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      onEdit(u);
                    }
                  } : undefined}
                  role={editable ? 'button' : undefined}
                  tabIndex={editable ? 0 : undefined}
                >
              <StatusStrip status={u.status} />
              <div className="users-mobile-card__header">
                <RoleAvatar role={u.role} />
                <div className="users-mobile-card__info">
                  <div className="users-mobile-card__name">
                    {u.fullName || <span style={{ color: 'var(--ink-3)', fontStyle: 'italic' }}>—</span>}
                    {isMe && <span className="user-name__you">(bạn)</span>}
                  </div>
                  <div className="users-mobile-card__identity-meta">
                    {u.employeeCode && <span className="users-mobile-card__handle">{u.employeeCode}</span>}
                    {u.username && <span className="users-mobile-card__handle">{u.username}</span>}
                    <span className={`users-mobile-card__role ${pill.cls}`}><span className="dot" />{pill.label}</span>
                  </div>
                </div>

                {editable && canManage && canDelete && (
                  <div className="users-mobile-card__menu" data-dropdown-root={activeMenuId === u.id ? '' : undefined}>
                    <button
                      className="kebab-btn"
                      aria-label={`Mở thao tác cho ${u.fullName || u.username || 'tài khoản'}`}
                      aria-haspopup="menu"
                      aria-expanded={activeMenuId === u.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveMenuId(activeMenuId === u.id ? null : u.id);
                      }}
                      style={{ padding: 0 }}
                    >
                      <MoreVertical size={16} />
                    </button>
                    {activeMenuId === u.id && (
                      <div className="users-mobile-card__dropdown" role="menu" style={{
                        position: 'absolute', right: 0, top: '100%', zIndex: 'var(--z-popover, 400)',
                        background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 8,
                        overflow: 'hidden', minWidth: 120,
                      }} onClick={(e) => e.stopPropagation()}>
                        {canManage && canDelete && (
                          <button role="menuitem" style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '8px 12px',  border: 'none', background: 'none', cursor: 'pointer', textAlign: 'left', color: 'var(--danger)', opacity: isMe ? 0.4 : 1 }}
                            disabled={!!deleting || isMe}
                            onClick={() => { setActiveMenuId(null); if (!isMe) onDelete(u.id); }}>
                            {deleting === u.id ? <Loader2 size={13} className="spin" /> : <Trash2 size={13} />} Xoá
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="users-mobile-card__details">
                <div className="users-mobile-card__detail-list">
                  {u.email && (
                    <span className="users-mobile-card__detail">
                      <Mail size={12} /> {u.email}
                    </span>
                  )}
                  {unitNames && (
                    <span className="users-mobile-card__detail">
                      <Building2 size={12} /> {unitNames}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        })
      )}
    </div>
  );
}

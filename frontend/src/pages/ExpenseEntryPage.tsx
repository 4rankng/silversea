import { useState, useEffect, useMemo } from 'react';
import { randomId } from "../lib/random-id";
import { useNavigate, useParams } from 'react-router-dom';
import { Loader2, X, Plus, Check } from 'lucide-react';
import { api } from '../lib/api';
import { useReasonPrompt } from '../components/reason-prompt';
import { configClient } from '../api/configClient';
import { Btn, PageHeader, useConfirm } from '../components/UI';
import { useCatalogs } from '../hooks/useCatalogs';
import { useBackShortcut } from '../hooks/useBackShortcut';
import { useDirtyGuard } from '../hooks/useDirtyGuard';
import { useToast } from '../components/shared/Toast';
import { toastActionError } from '../lib/api/action-error';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePageAnimations } from '../hooks/animations';
import { FINANCIAL, CONFIG, expenseSchema } from '@tingting/shared';
import type { ExpenseWithRefs, Supplier, ExpenseCategory } from '@tingting/shared';
import { qk } from '../api/keys';
import { resolveExpenseCatalogs } from '../features/expenses/expenseCatalogs';
import type { ExpenseCatalogs } from '../features/expenses/expenseCatalogs';
import {
  expenseSubmissionMessage,
  initialForm,
  type FormState,
} from './expense-entry-utils';
import { ExpenseBasicFields, ExpenseLoading, ExpensePhotoAside } from './expense-entry-sections';
import { useExpenseReceiptPhotos } from '../features/expenses/useExpenseReceiptPhotos';
import { DateInput } from '../design-system/forms/DateInput';
import { UuiSelectField, NumberField } from '../design-system';
// The shared rose required marker (`.ds-field__required`) lives in the ds form
// stylesheet; it is not part of the global bundle (see SalaryAttendancePage).
import '../design-system/forms/TextField.css';
import './ExpenseEntryPage.css';

export default function ExpenseEntryPage() {
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const isEdit = !!id;
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const [form, setForm] = useState<FormState>(initialForm);
  const [expenseType, setExpenseType] = useState<'COMPANY' | 'TRUCK' | 'TRAILER'>('COMPANY');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [pageError, setPageError] = useState('');
  const [governanceReason, setGovernanceReason] = useState('');
  const [savedExpenseId, setSavedExpenseId] = useState<number | null>(null);
  const [deletingVoucher, setDeletingVoucher] = useState(false);
  const { prompt, dialog: reasonDialog } = useReasonPrompt();
  const { photos, uploading, photoError, handlePhotoUpload, removePhoto, savePendingPhotos } = useExpenseReceiptPhotos(id, savedExpenseId);
  // True once an edit-mode expense has been hydrated into the form (see effect
  // below) — the "ready" baseline for the discard-dirty guard so the
  // server-populate pass isn't mistaken for a user edit.
  const [hydrated, setHydrated] = useState(!isEdit);

  const { data: catalogData } = useCatalogs();
  const trucks = catalogData?.trucks ?? [];
  const trailers = catalogData?.trailers ?? [];

  // Quick-create supplier
  const [showNewSupplier, setShowNewSupplier] = useState(false);
  const [newSupplierName, setNewSupplierName] = useState('');
  const [creatingSupplier, setCreatingSupplier] = useState(false);

  // Quick-create category
  const [showNewCategory, setShowNewCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [creatingCategory, setCreatingCategory] = useState(false);

  const expenseCatalogsQuery = useQuery({
    queryKey: qk.tripForm.expenseFormCatalogs,
    queryFn: async (): Promise<ExpenseCatalogs> => {
      const [suppliers, categories] = await Promise.all([
        configClient.getAllSuppliers(),
        configClient.getAllExpenseCategories(),
      ]);
      return { suppliers, categories };
    },
    staleTime: 60 * 1000,
  });
  const { data: expenseCatalogs, isLoading: loadingExpenseCatalogs } = expenseCatalogsQuery;
  const catalogsUnavailable = !expenseCatalogs;
  const { suppliers, categories } = resolveExpenseCatalogs(expenseCatalogs);

  const existingExpenseQuery = useQuery<ExpenseWithRefs>({
    queryKey: qk.tripForm.expense(id!),
    queryFn: () => api.get(`${FINANCIAL.EXPENSE(Number(id))}`),
    enabled: isEdit,
  });

  const { data: existingExpense, isLoading: loadingExpense } = existingExpenseQuery;

  const { rootRef } = usePageAnimations({ ready: !loadingExpense });

  const { confirm, dialog } = useConfirm();
  const guard = useDirtyGuard([form, governanceReason, photos.filter(photo => photo.file).map(photo => photo.id)], hydrated);
  const handleBack = () => navigate('/expenses');

  // Q10 (card 20260922_78): the voucher delete rides the governed endpoint
  // (reason + Idempotency-Key + optimistic version) — the row is soft-voided
  // server-side, never removed.
  const handleDeleteVoucher = async () => {
    if (!isEdit || !existingExpense) return;
    const reason = await prompt('Xóa phiếu chi này? Phiếu được giữ lại ở trạng thái đã hủy kèm lý do để đối chiếu.', { confirmLabel: 'Xóa phiếu' });
    if (reason == null) return;
    setDeletingVoucher(true);
    try {
      await api.delete(`${FINANCIAL.EXPENSE(Number(id))}`, {
        headers: {
          'Idempotency-Key': randomId(),
          'If-Unmodified-Since': new Date(existingExpense.updatedAt).toUTCString(),
        },
        body: JSON.stringify({ reason }),
      });
      toast({ kind: 'success', message: 'Đã xóa phiếu chi (lưu lý do).' });
      navigate('/expenses');
    } catch (e) {
      toastActionError(toast, 'xóa phiếu chi', e, 'Không xóa được phiếu chi. Vui lòng thử lại.');
    } finally {
      setDeletingVoucher(false);
    }
  };
  useBackShortcut(handleBack, {
    isDirty: guard.isDirty,
    confirmDiscard: () => confirm('Thoát mà không lưu? Các thay đổi chưa lưu sẽ bị mất.', { variant: 'warning', confirmLabel: 'Thoát' }),
  });

  useEffect(() => {
    if (existingExpense) {
      setForm({
        expenseDate: existingExpense.expenseDate?.slice(0, 10) || '',
        supplierId: existingExpense.supplierId || '',
        categoryId: existingExpense.categoryId || '',
        truckId: existingExpense.truckId || '',
        vehicleComponent: existingExpense.vehicleComponent || 'TRUCK',
        amount: Number(existingExpense.amount) || '',
        paymentStatus: (existingExpense.paymentStatus as 'PAID' | 'UNPAID') || 'UNPAID',
        validFrom: existingExpense.validFrom?.slice(0, 10) || '',
        validTo: existingExpense.validTo?.slice(0, 10) || '',
        receiptId: existingExpense.receiptId || '',
        note: existingExpense.note || '',
      });
      setExpenseType(existingExpense.truckId ? (existingExpense.vehicleComponent as 'TRUCK' | 'TRAILER') : 'COMPANY');
      setHydrated(true);
    }
  }, [existingExpense]);

  const selectedCategory = useMemo(
    () => categories.find(c => c.id === form.categoryId),
    [categories, form.categoryId],
  );

  const showValidityFields = selectedCategory?.isRenewable === true;

  const set = (field: keyof FormState, value: FormState[keyof FormState]) => {
    setForm(prev => ({ ...prev, [field]: value }));
    if (errors[field]) {
      setErrors(prev => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  const handleCreateSupplier = async () => {
    if (!newSupplierName.trim()) return;
    setCreatingSupplier(true);
    try {
      const created = await api.post<Supplier>(CONFIG.SUPPLIERS, { name: newSupplierName.trim(), status: 'ACTIVE' });
      queryClient.setQueryData<ExpenseCatalogs>(
        qk.tripForm.expenseFormCatalogs,
        old => ({
          suppliers: old?.suppliers.some(s => s.id === created.id)
            ? old.suppliers
            : [...(old?.suppliers ?? []), created],
          categories: old?.categories ?? categories,
        }),
      );
      set('supplierId', created.id);
      await queryClient.invalidateQueries({ queryKey: qk.tripForm.expenseFormCatalogs });
      await queryClient.invalidateQueries({ queryKey: qk.catalogs.allSuppliers });
      await queryClient.invalidateQueries({ queryKey: qk.catalogs.all });
      setShowNewSupplier(false);
      setNewSupplierName('');
      toast({ kind: 'success', message: `Đã tạo nhà cung cấp "${created.name}".` });
    } catch (e: unknown) {
      toastActionError(toast, 'tạo nhà cung cấp', e, 'Lỗi tạo nhà cung cấp');
    } finally {
      setCreatingSupplier(false);
    }
  };

  const handleCreateCategory = async () => {
    if (!newCategoryName.trim()) return;
    setCreatingCategory(true);
    try {
      const created = await api.post<ExpenseCategory>(CONFIG.EXPENSE_CATEGORIES, { name: newCategoryName.trim(), isRenewable: false, reminderLeadDays: 30 });
      queryClient.setQueryData<ExpenseCatalogs>(
        qk.tripForm.expenseFormCatalogs,
        old => ({
          suppliers: old?.suppliers ?? suppliers,
          categories: old?.categories.some(c => c.id === created.id)
            ? old.categories
            : [...(old?.categories ?? []), created],
        }),
      );
      set('categoryId', created.id);
      await queryClient.invalidateQueries({ queryKey: qk.tripForm.expenseFormCatalogs });
      await queryClient.invalidateQueries({ queryKey: qk.catalogs.allExpenseCategories });
      await queryClient.invalidateQueries({ queryKey: qk.catalogs.all });
      setShowNewCategory(false);
      setNewCategoryName('');
      toast({ kind: 'success', message: `Đã tạo hạng mục "${created.name}".` });
    } catch (e: unknown) {
      toastActionError(toast, 'tạo hạng mục', e, 'Lỗi tạo hạng mục');
    } finally {
      setCreatingCategory(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || uploading || catalogsUnavailable || (isEdit && !existingExpense)) return;
    setErrors({});
    setPageError('');

    const payload: Record<string, unknown> = {
      expenseDate: form.expenseDate,
      supplierId: Number(form.supplierId),
      categoryId: Number(form.categoryId),
      truckId: form.truckId ? Number(form.truckId) : null,
      // Schema rejects explicit `null` for vehicleComponent (enum + default).
      // For company-wide expenses (no truck), omit the field entirely so the
      // default kicks in. Was previously sending null and the page silently
      // failed validation without surfacing an error to the user.
      ...(form.truckId ? { vehicleComponent: form.vehicleComponent } : {}),
      amount: form.amount,
      paymentStatus: form.paymentStatus,
      validFrom: showValidityFields && form.validFrom ? form.validFrom : null,
      validTo: showValidityFields && form.validTo ? form.validTo : null,
      receiptId: form.receiptId || undefined,
      note: form.note || undefined,
    };

    const result = expenseSchema.safeParse(payload);

    if (expenseType !== 'COMPANY' && !form.truckId) {
      setErrors(prev => ({ ...prev, truckId: 'Vui lòng chọn biển số' }));
      setTimeout(() => document.getElementById('truckId')?.focus(), 0);
      return;
    }

    if (!result.success) {
      // Zod's default messages are in English ("Number must be greater than 0"),
      // which looked broken next to the Vietnamese form labels. Translate the
      // common ones and fall back to the field-specific friendly message.
      const FRIENDLY: Record<string, string> = {
        supplierId: 'Vui lòng chọn nhà cung cấp',
        categoryId: 'Vui lòng chọn hạng mục chi phí',
        amount: 'Số tiền phải là số nguyên lớn hơn 0, tối đa 999.999.999.999.999 ₫',
        expenseDate: 'Vui lòng chọn ngày phát sinh chi phí',
        paymentStatus: 'Vui lòng chọn trạng thái thanh toán',
      };
      // Some validation errors don't map to a visible field (e.g.
      // vehicleComponent when no truck is selected). Track which fields
      // are visible on screen so we can promote orphan errors to a page
      // banner instead of silently swallowing them.
      const VISIBLE_FIELDS = new Set([
        'expenseDate', 'supplierId', 'categoryId', 'amount',
        'paymentStatus', 'truckId', 'validFrom', 'validTo',
        'receiptId', 'note',
      ]);
      const fieldErrors: Record<string, string> = {};
      const orphanIssues: string[] = [];
      for (const issue of result.error.issues) {
        const field = issue.path[0]?.toString();
        if (!field) { orphanIssues.push(issue.message); continue; }
        if (!VISIBLE_FIELDS.has(field)) {
          orphanIssues.push(`${field}: ${issue.message}`);
          continue;
        }
        if (!fieldErrors[field]) {
          fieldErrors[field] = FRIENDLY[field] ?? issue.message;
        }
      }
      setErrors(fieldErrors);
      if (orphanIssues.length > 0) {
        setPageError(orphanIssues.join(' · '));
      }
      const firstErrorField = result.error.issues[0]?.path[0]?.toString();
      if (firstErrorField) {
        setTimeout(() => document.getElementById(firstErrorField)?.focus(), 0);
      } else {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
      return;
    }

    if (showValidityFields && !form.validFrom) {
      setErrors(prev => ({ ...prev, validFrom: 'Trường bắt buộc khi hạng mục có tính gia hạn' }));
      setTimeout(() => document.getElementById('validFrom')?.focus(), 0);
      return;
    }
    if (showValidityFields && !form.validTo) {
      setErrors(prev => ({ ...prev, validTo: 'Trường bắt buộc khi hạng mục có tính gia hạn' }));
      setTimeout(() => document.getElementById('validTo')?.focus(), 0);
      return;
    }
    if (isEdit && !governanceReason.trim()) {
      setErrors(prev => ({ ...prev, governanceReason: 'Vui lòng nhập lý do chi phí' }));
      setTimeout(() => document.getElementById('governanceReason')?.focus(), 0);
      return;
    }

    setSubmitting(true);
    try {
      if (isEdit) {
        const response = await api.put<Record<string, unknown>>(
          `${FINANCIAL.EXPENSE(Number(id))}`,
          { ...result.data, reason: governanceReason.trim() },
        );
        toast({
          kind: 'success',
          message: expenseSubmissionMessage(true, response),
        });
      } else {
        const response = savedExpenseId ? { id: savedExpenseId } : await api.post<Record<string, unknown>>(FINANCIAL.EXPENSES, {
          ...result.data,
          reason: governanceReason.trim(),
        });
        const expenseId = Number(response.id);
        if (!Number.isInteger(expenseId) || expenseId <= 0) throw new Error('Không xác định được phiếu đã lưu. Kiểm tra danh sách trước khi tạo lại.');
        setSavedExpenseId(expenseId);
        await savePendingPhotos(expenseId);
        toast({ kind: 'success', message: expenseSubmissionMessage(false, response) });
      }
      // Invalidate every cached expenses page so the list refetches with the new row.
      // Broad registered prefix — matches every ['expenses', params] query.
      await queryClient.invalidateQueries({ queryKey: qk.financial.expensesAll });
      navigate('/expenses');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Lỗi lưu chi phí';
      setPageError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  if (isEdit && loadingExpense) {
    return <ExpenseLoading />;
  }

  if (isEdit && existingExpenseQuery.isError && !existingExpense) {
    return <div className="expense-page-wrap">
      <PageHeader title="Không tải được chi phí" onBack={handleBack} />
      <div className="expense-page-error" role="alert">
        <p>{existingExpenseQuery.error instanceof Error ? existingExpenseQuery.error.message : 'Không thể tải phiếu chi. Vui lòng thử lại.'}</p>
        <div className="expense-error-actions">
          <Btn onClick={() => void existingExpenseQuery.refetch()} disabled={existingExpenseQuery.isFetching}>Thử lại</Btn>
          <Btn variant="ghost" onClick={handleBack}>Về danh sách chi phí</Btn>
        </div>
      </div>
    </div>;
  }

  return (
    <div ref={rootRef} className="expense-page-wrap">
      {dialog}

      <div className="expense-page-container">
        <PageHeader
          title={isEdit ? 'Sửa chi phí' : 'Ghi nhận chi phí'}
          iconName="expense"
          description={isEdit ? 'Cập nhật thông tin chi phí phát sinh' : 'Nhập thông tin chi phí phát sinh'}
          onBack={handleBack}
        />

        <form onSubmit={handleSubmit} className="expense-page-form">
          {expenseCatalogsQuery.isError && <div className="expense-page-error" role="alert">
            <p>Không tải được danh mục nhà cung cấp và hạng mục. Nội dung đang nhập được giữ nguyên.</p>
            <Btn onClick={() => void expenseCatalogsQuery.refetch()} disabled={expenseCatalogsQuery.isFetching}>Tải lại danh mục</Btn>
          </div>}
          {(isEdit && existingExpense) && (
            <div className="expense-page-danger-row">
              <button type="button" className="btn btn--danger btn--sm" disabled={deletingVoucher} onClick={() => void handleDeleteVoucher()}>
                {deletingVoucher ? 'Đang xóa…' : 'Xóa phiếu chi'}
              </button>
            </div>
          )}
          {reasonDialog}
          {(pageError || photoError) && (
            <div className="animate-shake expense-page-error">
              <strong>Lỗi:</strong> {pageError || photoError}
            </div>
          )}

          <div className="expense-page-layout">
            <fieldset disabled={savedExpenseId != null} className="expense-layout__main" style={{ minWidth: 0, border: 0, padding: 0, margin: 0 }}>
              <div className="panel expense-panel">
                {/* Wave 1 (audit 2026-10-16, pattern A): the flat one-h2 form is
                    grouped into uppercase-divider sub-sections. */}
                <div className="panel__body expense-sections">

                  <section className="expense-section">
                    <div className="expense-section__head">
                      <h3 className="expense-section__label">Thông tin chung</h3>
                      <span className="expense-section__rule" aria-hidden="true" />
                    </div>
                    <div className="expense-grid">
                      <ExpenseBasicFields form={form} errors={errors} isEdit={isEdit} existingExpense={existingExpense} set={set} />

                      <div className="expense-group expense-group--full">
                        <label htmlFor="note" className="expense-label">Ghi chú</label>
                        <input
                          type="text"
                          name="note"
                          id="note"
                          className="input"
                          value={form.note}
                          onChange={e => set('note', e.target.value)}
                          placeholder="Ghi chú thêm…"
                        />
                      </div>
                    </div>
                  </section>

                  <section className="expense-section">
                    <div className="expense-section__head">
                      <h3 className="expense-section__label">Danh mục</h3>
                      <span className="expense-section__rule" aria-hidden="true" />
                    </div>
                    <div className="expense-grid">
                      <div className="expense-group expense-group--catalog">
                        <div className="expense-label-row">
                          <label htmlFor={showNewSupplier ? 'newSupplierName' : 'supplierId'} className="expense-label">Nhà cung cấp <span className="ds-field__required" aria-hidden="true">*</span></label>
                          {!showNewSupplier && (
                            <button type="button" onClick={() => setShowNewSupplier(true)} className="btn btn--ghost btn--sm">
                              <Plus size={14} /> Thêm mới
                            </button>
                          )}
                        </div>
                        {showNewSupplier ? (
                          <div className="expense-quick-create-row">
                            <input
                              type="text"
                              name="newSupplierName"
                              id="newSupplierName"
                              className="input"
                              placeholder="Tên nhà cung cấp…"
                              value={newSupplierName}
                              onChange={e => setNewSupplierName(e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCreateSupplier(); } if (e.key === 'Escape') { setShowNewSupplier(false); setNewSupplierName(''); } }}
                              autoFocus
                            />
                            <button type="button" aria-label="Lưu nhà cung cấp mới" className="btn btn--primary btn--icon btn--sm" disabled={creatingSupplier || !newSupplierName.trim()} onClick={handleCreateSupplier}>
                              {creatingSupplier ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
                            </button>
                            <button type="button" aria-label="Hủy thêm nhà cung cấp" className="btn btn--ghost btn--icon btn--sm" onClick={() => { setShowNewSupplier(false); setNewSupplierName(''); }}>
                              <X size={16} />
                            </button>
                          </div>
                        ) : (
                          <UuiSelectField
                            size="md"
                            id="supplierId"
                            label="Nhà cung cấp"
                            hideLabel
                            value={form.supplierId === null || form.supplierId === undefined ? '' : String(form.supplierId)}
                            disabled={catalogsUnavailable}
                            onChange={e => set('supplierId', e.target.value ? Number(e.target.value) : '')}
                            controlClassName="expense-select"
                            error={errors.supplierId}
                            options={[
                              { value: '', label: loadingExpenseCatalogs ? 'Đang tải nhà cung cấp…' : 'Chọn nhà cung cấp…' },
                              ...suppliers.map(s => ({ value: String(s.id), label: s.name })),
                            ]}
                          />
                        )}
                      </div>

                      <div className="expense-group expense-group--catalog">
                        <div className="expense-label-row">
                          <label htmlFor={showNewCategory ? 'newCategoryName' : 'categoryId'} className="expense-label">Hạng mục <span className="ds-field__required" aria-hidden="true">*</span></label>
                          {!showNewCategory && (
                            <button type="button" onClick={() => setShowNewCategory(true)} className="btn btn--ghost btn--sm">
                              <Plus size={14} /> Thêm mới
                            </button>
                          )}
                        </div>
                        {showNewCategory ? (
                          <div className="expense-quick-create-row">
                            <input
                              type="text"
                              name="newCategoryName"
                              id="newCategoryName"
                              className="input"
                              placeholder="Tên hạng mục…"
                              value={newCategoryName}
                              onChange={e => setNewCategoryName(e.target.value)}
                              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleCreateCategory(); } if (e.key === 'Escape') { setShowNewCategory(false); setNewCategoryName(''); } }}
                              autoFocus
                            />
                            <button type="button" aria-label="Lưu hạng mục mới" className="btn btn--primary btn--icon btn--sm" disabled={creatingCategory || !newCategoryName.trim()} onClick={handleCreateCategory}>
                              {creatingCategory ? <Loader2 size={16} className="spin" /> : <Check size={16} />}
                            </button>
                            <button type="button" aria-label="Hủy thêm hạng mục" className="btn btn--ghost btn--icon btn--sm" onClick={() => { setShowNewCategory(false); setNewCategoryName(''); }}>
                              <X size={16} />
                            </button>
                          </div>
                        ) : (
                          <UuiSelectField
                            size="md"
                            id="categoryId"
                            label="Hạng mục"
                            hideLabel
                            value={form.categoryId === null || form.categoryId === undefined ? '' : String(form.categoryId)}
                            disabled={catalogsUnavailable}
                            onChange={e => set('categoryId', e.target.value ? Number(e.target.value) : '')}
                            controlClassName="expense-select"
                            error={errors.categoryId}
                            options={[
                              { value: '', label: loadingExpenseCatalogs ? 'Đang tải hạng mục…' : 'Chọn hạng mục…' },
                              ...categories.map(c => ({ value: String(c.id), label: c.name })),
                            ]}
                          />
                        )}
                      </div>

                      <div className={`expense-group${expenseType === 'COMPANY' ? ' expense-group--full' : ''}`}>
                        <label htmlFor="expenseType" className="expense-label">Loại chi phí</label>
                        <UuiSelectField
                            size="md"
                          id="expenseType"
                          label="Loại chi phí"
                          hideLabel
                          value={expenseType}
                          onChange={e => {
                            const val = e.target.value as 'COMPANY' | 'TRUCK' | 'TRAILER';
                            setExpenseType(val);
                            if (val === 'COMPANY') {
                              set('truckId', '');
                            } else {
                              set('vehicleComponent', val);
                              set('truckId', '');
                            }
                          }}
                          controlClassName="expense-select"
                          options={[
                            { value: 'COMPANY', label: 'Chi phí công ty' },
                            { value: 'TRUCK', label: 'Xe (Đầu kéo)' },
                            { value: 'TRAILER', label: 'Rơ-moóc' },
                          ]}
                        />
                      </div>

                      {expenseType === 'TRUCK' && (
                        <div className="expense-group">
                          <label htmlFor="truckId" className="expense-label">Biển số xe <span className="ds-field__required" aria-hidden="true">*</span></label>
                          <UuiSelectField
                            size="md"
                            id="truckId"
                            label="Biển số xe"
                            hideLabel
                            value={form.truckId === null || form.truckId === undefined ? '' : String(form.truckId)}
                            onChange={e => set('truckId', e.target.value ? Number(e.target.value) : '')}
                            controlClassName="expense-select"
                            options={[
                              { value: '', label: 'Chọn xe…' },
                              ...trucks.map(t => ({ value: String(t.id), label: t.licensePlate })),
                            ]}
                          />
                          {errors.truckId && <p className="expense-field-error">{errors.truckId}</p>}
                        </div>
                      )}

                      {expenseType === 'TRAILER' && (
                        <div className="expense-group">
                          <label htmlFor="truckId" className="expense-label">Biển số rơ-moóc <span className="ds-field__required" aria-hidden="true">*</span></label>
                          <UuiSelectField
                            size="md"
                            id="truckId"
                            label="Biển số rơ-moóc"
                            hideLabel
                            value={form.truckId === null || form.truckId === undefined ? '' : String(form.truckId)}
                            onChange={e => set('truckId', e.target.value ? Number(e.target.value) : '')}
                            controlClassName="expense-select"
                            options={[
                              { value: '', label: 'Chọn rơ-moóc…' },
                              ...trailers.map(t => ({ value: String(t.id), label: t.licensePlate })),
                            ]}
                          />
                          {errors.truckId && <p className="expense-field-error">{errors.truckId}</p>}
                        </div>
                      )}
                    </div>
                  </section>

                  <section className="expense-section">
                    <div className="expense-section__head">
                      <h3 className="expense-section__label">Số tiền</h3>
                      <span className="expense-section__rule" aria-hidden="true" />
                    </div>
                    <div className="expense-grid">
                      <div className="expense-group">
                        <label htmlFor="amount" className="expense-label">Số tiền (₫) <span className="ds-field__required" aria-hidden="true">*</span></label>
                        <NumberField
                          id="amount"
                          grouped
                          signed
                          suffix="₫"
                          className="expense-amount"
                          aria-invalid={Boolean(errors.amount) || undefined}
                          value={form.amount}
                          onChange={n => set('amount', n)}
                          placeholder="0"
                        />
                        {errors.amount && <p className="expense-field-error">{errors.amount}</p>}
                      </div>

                      <div className="expense-group">
                        <label htmlFor="receiptId" className="expense-label">Mã biên lai</label>
                        <input
                          type="text"
                          name="receiptId"
                          id="receiptId"
                          className="input"
                          value={form.receiptId}
                          onChange={e => set('receiptId', e.target.value)}
                          placeholder="Nhập mã biên lai…"
                        />
                      </div>
                    </div>
                  </section>

                  {showValidityFields && (
                    <section className="expense-section">
                      <div className="expense-section__head">
                        <h3 className="expense-section__label">Hiệu lực</h3>
                        <span className="expense-section__rule" aria-hidden="true" />
                      </div>
                      <div className="expense-grid">
                        {/* QA-088: the two validity dates always share one grid row
                            (full-width wrapper with an internal 2-col grid), and the
                            receipt/action aside follows the viewport so the long form
                            does not outgrow it. */}
                        <div className="expense-validity-pair">
                          <div className="expense-group">
                            <label htmlFor="validFrom" className="expense-label">Hiệu lực từ <span className="ds-field__required" aria-hidden="true">*</span></label>
                            <DateInput
                              name="validFrom"
                              id="validFrom"
                              className="input"
                              value={form.validFrom}
                              onChange={(value) => set('validFrom', value)}
                            />
                            {errors.validFrom && <p className="expense-field-error">{errors.validFrom}</p>}
                          </div>
                          <div className="expense-group">
                            <label htmlFor="validTo" className="expense-label">Hiệu lực đến <span className="ds-field__required" aria-hidden="true">*</span></label>
                            <DateInput
                              name="validTo"
                              id="validTo"
                              className="input"
                              value={form.validTo}
                              onChange={(value) => set('validTo', value)}
                            />
                            {errors.validTo && <p className="expense-field-error">{errors.validTo}</p>}
                          </div>
                        </div>
                      </div>
                    </section>
                  )}

                  {isEdit && (
                    <section className="expense-section">
                      <div className="expense-section__head">
                        <h3 className="expense-section__label">Lý do</h3>
                        <span className="expense-section__rule" aria-hidden="true" />
                      </div>
                      <div className="expense-grid">
                        <div className="expense-group expense-group--full">
                          <label htmlFor="governanceReason" className="expense-label">
                            Lý do điều chỉnh <span className="ds-field__required" aria-hidden="true">*</span>
                          </label>
                          <textarea
                            name="governanceReason"
                            id="governanceReason"
                            className="input"
                            value={governanceReason}
                            onChange={event => {
                              setGovernanceReason(event.target.value);
                              if (errors.governanceReason) {
                                setErrors(previous => {
                                  const next = { ...previous };
                                  delete next.governanceReason;
                                  return next;
                                });
                              }
                            }}
                            placeholder="Nêu mục đích và căn cứ của khoản chi…"
                            rows={3}
                          />
                          {errors.governanceReason && (
                            <p className="expense-field-error">
                              {errors.governanceReason}
                            </p>
                          )}
                          <p className="expense-hint">
                            {existingExpense?.paymentStatus === 'PAID'
                              ? 'Phiếu đã quyết toán — thay đổi cập nhật trực tiếp, chứng từ gốc được giữ.'
                              : 'Khoản chi và công nợ được ghi nhận trực tiếp vào sổ kế toán.'}
                          </p>
                        </div>
                      </div>
                    </section>
                  )}

                </div>
              </div>
            </fieldset>

            <ExpensePhotoAside photos={photos} uploading={uploading} isEdit={isEdit} submitting={submitting}
                saveDisabled={catalogsUnavailable} handleBack={handleBack} removePhoto={removePhoto} handlePhotoUpload={handlePhotoUpload} />
          </div>
        </form>
      </div>
    </div>
  );
}

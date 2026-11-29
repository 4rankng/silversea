// SIL-1415 (id 1856) — CUS-04 pins on the drawer "Thêm container" form.
//
// Case: testplan/cases/case-SIL-1415-cus04-goai-y-loai-cont.md
// QA-R13-FIVE (29/11): focus ô Số cont → Tab → gõ '20' — 0 gợi ý hiện ra,
// phải thoát keyboard để chọn loại. Root cause: the SIL-717 refactor swapped
// the SIL-68 type-to-open combobox back to a click-only `UuiSelectField`
// (searchable={false}) — typing could never surface suggestions. These pins
// hold the restored contract at the layer the operator touches:
//   1. typing opens the suggestion menu and FILTERS it (openOnType 20260921_1);
//   2. bare focus never opens (20260921_1 law);
//   3. Tab leaving Số container opens the Loại menu (paired-field hand-off,
//      card 20261002_272);
//   4. Arrow Down + Enter commits the pick WITHOUT tripping the
//      "Thêm container" submit (SIL-68 "không nhầm nút Thêm" law).
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ContainerAddForm, type ContainerAddFormProps } from './ContainerAddForm';
import type { ContainerAddCopy } from './containerCopyLaw';

const copiedRow: ContainerAddCopy = {
  cargoWeightKg: '12000.00',
  cargoVolumeCbm: null,
  routeId: 9,
  operationalSiteId: 7,
  liftSiteId: 3,
  dropoffSiteId: 4,
  customerAppointmentAt: '2026-11-20T03:00:00.000Z',
};

function renderForm(overrides: Partial<ContainerAddFormProps> = {}) {
  const onSubmit = vi.fn();
  const view = render(
    <ContainerAddForm
      copy={copiedRow}
      containerTypes={[{ id: 1, code: '20DC' }, { id: 2, code: '20HC' }, { id: 3, code: '40HC' }]}
      copySummary="Copy từ container 4 · ASKEY-XƯỞNG 1 · KCN QUẾ VÕ, BẮC NINH"
      saving={false}
      error={null}
      onSubmit={onSubmit}
      onCancel={vi.fn()}
      {...overrides}
    />,
  );
  const number = view.container.querySelector('input[id$="-container-number"]') as HTMLInputElement;
  const combo = view.container.querySelector('[role="combobox"]') as HTMLInputElement;
  const submit = [...view.container.querySelectorAll('button')]
    .find((button) => button.textContent?.trim() === 'Thêm container') as HTMLButtonElement;
  return { onSubmit, view, number, combo, submit };
}

describe('ContainerAddForm — SIL-1415 (CUS-04) type-to-open suggestions', () => {
  it('typing after Tab surfaces the matching types and filters the menu (QA-R13-FIVE AC)', async () => {
    const { combo } = renderForm();
    // Real .focus() so RAC's menu-trigger machinery sees the focus move.
    combo.focus();
    fireEvent.change(combo, { target: { value: '20' } });

    expect(await screen.findByRole('option', { name: '20DC' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '20HC' })).toBeTruthy();
    expect(screen.queryByRole('option', { name: '40HC' })).toBeNull();
  });

  it('bare focus never opens the menu (20260921_1)', async () => {
    const { combo } = renderForm();
    combo.focus();
    await waitFor(() => expect(document.activeElement).toBe(combo));
    // No typing, no click — the menu must stay shut.
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 20);
    await promise;
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('Tab leaving Số container opens the Loại menu (paired-field hand-off, card 20261002_272)', async () => {
    const { number } = renderForm();
    fireEvent.keyDown(number, { key: 'Tab' });
    expect(await screen.findByRole('option', { name: '20DC' })).toBeTruthy();
    expect(screen.getByRole('option', { name: '40HC' })).toBeTruthy();
  });

  it('Arrow Down + Enter commits the typed pick and never trips the Thêm submit', async () => {
    const { number, combo, submit, onSubmit } = renderForm();
    combo.focus();
    fireEvent.change(combo, { target: { value: '20' } });
    await screen.findByRole('option', { name: '20DC' });
    fireEvent.keyDown(combo, { key: 'ArrowDown' });
    fireEvent.keyDown(combo, { key: 'Enter' });

    await waitFor(() => expect(onSubmit).not.toHaveBeenCalled());
    // The committed pick rides the entry when the operator adds the row.
    fireEvent.change(number, { target: { value: 'TSTU1712100' } });
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ containerTypeId: '1' }));
  });
});

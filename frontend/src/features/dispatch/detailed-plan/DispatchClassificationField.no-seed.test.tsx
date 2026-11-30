import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DispatchDetailPlanRow } from '../../../api/dispatchPlanningClient';
import { DISPATCH_CLASSIFICATION_LABELS } from '@tingting/shared';
import { DispatchClassificationField } from './DispatchClassificationField';

const row = (cargoMode: 'FCL' | 'LCL' = 'FCL'): DispatchDetailPlanRow =>
  ({
    fulfillmentId: 101,
    cargoMode,
    classification: 'SINGLE',
  }) as DispatchDetailPlanRow;

/**
 * Card B 18/10 (B.3) — the customer re-reported "chọn Lấy Lẻ tự nhảy sang
 * tác vụ ĐẢO VỎ". The auto-seed was removed by the owner-acked card
 * 20261005_362 (commit 390dc945); this pin keeps the contract at the field
 * level so the flip can never quietly return: choosing Lấy Lẻ must hand the
 * note back BYTE-IDENTICAL (no ĐẢO VỎ segment composed), and the
 * classification's own label stays "Lấy Lẻ" — the run keeps its own task
 * label instead of borrowing the shell tag.
 */
describe('DispatchClassificationField — Lấy Lẻ never seeds ĐẢO VỎ (card 20261005_362, B.3)', () => {
  it('choosing Lấy Lẻ passes the note through untouched', () => {
    const onChange = vi.fn();
    render(
      <DispatchClassificationField
        row={row()}
        classification="SINGLE"
        operationalNotes="họp chị An 8h"
        onChange={onChange}
        disabled={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Lấy Lẻ' }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('LCL_PICKUP', 'họp chị An 8h');
    const [, note] = onChange.mock.calls[0]! as [string, string | null];
    expect(note ?? '').not.toContain('ĐẢO VỎ');
  });

  it('a note-less row stays note-less — no shell tag appears', () => {
    const onChange = vi.fn();
    render(
      <DispatchClassificationField
        row={row()}
        classification="SINGLE"
        operationalNotes={null}
        onChange={onChange}
        disabled={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    fireEvent.click(screen.getByRole('option', { name: 'Lấy Lẻ' }));
    expect(onChange).toHaveBeenCalledWith('LCL_PICKUP', null);
  });

  it('Lấy Lẻ keeps its own classification label — never rendered as ĐẢO VỎ', () => {
    expect(DISPATCH_CLASSIFICATION_LABELS.LCL_PICKUP).toBe('Lấy Lẻ');
    expect(Object.values(DISPATCH_CLASSIFICATION_LABELS)).not.toContain('ĐẢO VỎ');
  });
});

/**
 * Rule V09/§4.3.5 — a proven 40ft shell (40DC/40HC/40OT/40RF) can never be a
 * Kẹp leg: the option renders disabled (with its reason) so the pick dies in
 * the list instead of on the server's 400. An unprovable code keeps Kẹp
 * selectable — the server stays the backstop for "bổ sung sau" shells.
 */
describe('DispatchClassificationField — 40ft rows can never pick Kẹp', () => {
  const rowWithCode = (code: string | null): DispatchDetailPlanRow =>
    ({
      fulfillmentId: 102,
      cargoMode: 'FCL',
      classification: 'SINGLE',
      pricing: { customerId: null, routeId: null, containerTypeCode: code },
    }) as DispatchDetailPlanRow;

  it('a proven 40HC row renders Kẹp disabled with its reason', () => {
    render(
      <DispatchClassificationField
        row={rowWithCode('40HC')}
        classification="SINGLE"
        operationalNotes={null}
        onChange={vi.fn()}
        disabled={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    const kepOption = screen.getByRole('option', { name: 'Kẹp' });
    expect(kepOption).toHaveAttribute('aria-disabled', 'true');
    expect(kepOption.textContent).toContain('Không thể ghép Kẹp cho container 40 feet');
  });

  it('a 20DC row keeps Kẹp selectable', () => {
    render(
      <DispatchClassificationField
        row={rowWithCode('20DC')}
        classification="SINGLE"
        operationalNotes={null}
        onChange={vi.fn()}
        disabled={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    expect(screen.getByRole('option', { name: 'Kẹp' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('an undeclared shell keeps the bổ-sung-sau convention — Kẹp stays selectable', () => {
    render(
      <DispatchClassificationField
        row={rowWithCode(null)}
        classification="SINGLE"
        operationalNotes={null}
        onChange={vi.fn()}
        disabled={false}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Phân loại/ }));
    expect(screen.getByRole('option', { name: 'Kẹp' })).not.toHaveAttribute('aria-disabled', 'true');
  });
});

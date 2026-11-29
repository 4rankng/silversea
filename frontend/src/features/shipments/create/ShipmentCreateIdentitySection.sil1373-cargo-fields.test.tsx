/**
 * SIL-1373 (CUS-12, SS29) — 'Hãng tàu' is an FCL-only field (Folio ch.3/10):
 * the Hàng-lẻ surfaces show Số tờ khai instead and never the carrier picker,
 * and an LCL save sends NO shippingLineName key at all — the stored LCL
 * carrier can neither be edited nor dropped (SIL-681's data law, preserved
 * by the omit-key idiom).
 */
import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ShipmentCreateIdentitySection } from './ShipmentCreateIdentitySection';
import {
  EMPTY_SHIPMENT_CREATE_FORM,
  buildShipmentRootPayload,
  type ShipmentCreateFormState,
} from './shipment-create-model';

function renderSection(form: Partial<ShipmentCreateFormState> = {}) {
  const merged = { ...EMPTY_SHIPMENT_CREATE_FORM, ...form } as ShipmentCreateFormState;
  return render(
    <ShipmentCreateIdentitySection
      form={merged}
      update={vi.fn()}
      selectCustomer={vi.fn()}
      customerOptions={[]}
      shippingLineOptions={[]}
      saving={false}
      issueByField={new Map()}
      customerAddButtonRef={createRef<HTMLButtonElement>()}
      shippingLineAddButtonRef={createRef<HTMLButtonElement>()}
      onOpenCustomerDialog={vi.fn()}
      onOpenShippingLineDialog={vi.fn()}
    />,
  );
}

describe('SIL-1373 CUS-12 — Hãng tàu renders on FCL only', () => {
  it('FCL: the carrier picker renders and no LCL declaration field', () => {
    renderSection({ cargoMode: 'FCL' });
    expect(screen.getByLabelText('Hãng tàu')).toBeTruthy();
    expect(screen.queryByLabelText('Số tờ khai')).toBeNull();
  });

  it('LCL: the declaration field renders beside the bill and the carrier picker is gone', () => {
    renderSection({ cargoMode: 'LCL', declarationNumber: '112900001679' });
    expect(screen.getByLabelText('Số tờ khai')).toBeTruthy();
    expect(screen.getByLabelText(/Số Bill\/Booking/)).toBeTruthy();
    expect(screen.queryByLabelText('Hãng tàu')).toBeNull();
    expect(screen.queryByLabelText('Đặt tên hãng tàu cho lô này')).toBeNull();
  });
});

describe('SIL-1373 CUS-12 — the save path preserves stored carriers', () => {
  it('an LCL root payload omits shippingLineName entirely — never touched, never dropped', () => {
    const form = {
      ...EMPTY_SHIPMENT_CREATE_FORM,
      cargoMode: 'LCL',
      tradeDirection: 'IMPORT',
      blNumber: 'BL-1',
      shippingLineName: 'Evergreen',
    } as ShipmentCreateFormState;
    const payload = buildShipmentRootPayload(form, [], []);
    // The key rides `undefined` (the SIL-765 idiom) — what matters is the
    // wire: JSON.stringify drops it, so the save can never touch the column.
    expect(payload.shippingLineName).toBeUndefined();
    expect(JSON.stringify(payload)).not.toContain('shippingLineName');
  });

  it('an FCL root payload still carries the carrier', () => {
    const form = {
      ...EMPTY_SHIPMENT_CREATE_FORM,
      cargoMode: 'FCL',
      tradeDirection: 'IMPORT',
      blNumber: 'BL-1',
      shippingLineName: 'Evergreen',
    } as ShipmentCreateFormState;
    const payload = buildShipmentRootPayload(form, [], []);
    expect(payload.shippingLineName).toBe('Evergreen');
  });
});

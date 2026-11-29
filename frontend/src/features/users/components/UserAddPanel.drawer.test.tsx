// SIL-1407 (B3) — the /users 'Thêm tài khoản' slide-over rides the REAL shared
// Drawer (UserForm.test.tsx mocks components/UI with a section stand-in, so
// the dismissal contract is pinned here): Escape closes it, the backdrop click
// closes it, and neither path is swallowed by the form inside.
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AddPanel } from './UserAddPanel';

const props = (onClose: () => void) => ({
  isOpen: true,
  saving: false,
  error: null as string | null,
  customerList: [],
  businessUnits: [],
  shipmentOptions: [],
  onClose,
  onSave: vi.fn().mockResolvedValue(true),
});

describe('add-account drawer dismissal (SIL-1407 B3)', () => {
  it('closes on Escape', async () => {
    const onClose = vi.fn();
    render(<AddPanel {...props(onClose)} />);
    await screen.findByRole('dialog');

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it('closes on a backdrop click', async () => {
    const onClose = vi.fn();
    render(<AddPanel {...props(onClose)} />);
    await screen.findByRole('dialog');

    fireEvent.click(document.querySelector('.drawer-overlay')!);
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });
});

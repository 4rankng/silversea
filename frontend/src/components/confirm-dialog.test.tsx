import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog, useConfirm } from './confirm-dialog';

function ConfirmHarness({ onResult }: { onResult: (value: boolean) => void }) {
  const { confirm, dialog } = useConfirm();
  return <><button onClick={async () => onResult(await confirm('Lưu chính sách?', { confirmLabel: 'Lưu' }))}>Mở xác nhận</button>{dialog}</>;
}

describe('confirmation keyboard actions', () => {
  it('restores focus after Escape, Cancel and Confirm and resolves each reopened prompt once', async () => {
    const onResult = vi.fn();
    render(<ConfirmHarness onResult={onResult} />);
    const trigger = screen.getByRole('button', { name: 'Mở xác nhận' });
    for (const [index, action] of ['Escape', 'Hủy', 'Lưu'].entries()) {
      trigger.focus();
      fireEvent.click(trigger);
      await screen.findByRole('dialog');
      if (action === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
      else fireEvent.click(screen.getByRole('button', { name: action }));
      await waitFor(() => expect(trigger).toHaveFocus());
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(onResult).toHaveBeenCalledTimes(index + 1);
      expect(onResult).toHaveBeenLastCalledWith(action === 'Lưu');
    }
  });

  it('mounts on document.body through createPortal — never inside a host subtree (SIL-1405)', async () => {
    // Dialog surfaces mount via ReactDOM.createPortal(document.body): a host
    // subtree (drawer footer, table cell, transformed pane) must never clip
    // the dialog or stack it behind its own layers.
    render(<div className="host"><ConfirmDialog isOpen message="Lưu chính sách?" onConfirm={vi.fn()} onCancel={vi.fn()} /></div>);
    const dialog = await screen.findByRole('dialog');
    expect(document.body.contains(dialog)).toBe(true);
    expect(dialog.closest('.host')).toBeNull();
  });

  it('activates Cancel with Enter without also confirming the destructive action', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDialog isOpen message="Bỏ thay đổi chưa lưu?" onConfirm={onConfirm} onCancel={onCancel} />);
    const cancel = await screen.findByRole('button', { name: 'Hủy' });
    expect(screen.getByRole('dialog', { name: 'Xác nhận thao tác' })).toHaveAccessibleDescription('Bỏ thay đổi chưa lưu?');
    cancel.focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(document.activeElement!);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('confirms once from the focused action and contains Tab within the prompt', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<><button>Background</button><ConfirmDialog isOpen message="Rời trang?" onConfirm={onConfirm} onCancel={onCancel} /></>);
    const confirm = await screen.findByRole('button', { name: 'Xác nhận' });
    const cancel = screen.getByRole('button', { name: 'Hủy' });
    confirm.focus();
    fireEvent.keyDown(confirm, { key: 'Tab' });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(confirm).toHaveFocus();
    fireEvent.keyDown(confirm, { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(confirm, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('exposes the dialog probe contract: role=dialog, aria-modal set, named, described', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ConfirmDialog isOpen message="Xóa cấu hình này?" onConfirm={onConfirm} onCancel={onCancel} />);
    const dialog = screen.getByRole('dialog', { name: 'Xác nhận thao tác' });
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('renders one conflict per line in the message face (DSP-03 pre-line pin)', () => {
    // The rig-conflict warn lists each conflicting lot on its own '\n' line
    // (số Bill/Booking · khách · ngày-giờ) — the message face must keep those
    // lines instead of collapsing them into one paragraph.
    const css = readFileSync(resolve(__dirname, './ConfirmDialog.css'), 'utf8');
    expect(css).toMatch(/\.confirm-message\s*\{[^}]*white-space:\s*pre-line;/);
  });
});

// SIL-2142 (Đường 2): the completed-trip confirm collects a REQUIRED
// price-override reason — an empty reason can never confirm.
describe('SIL-2142: required reason textarea in the confirm flow', () => {
  function ReasonHarness({ onResult, onReason, value }: { onResult: (value: boolean) => void; onReason: (value: string) => void; value: string }) {
    const { confirm, dialog } = useConfirm();
    return (
      <>
        <button onClick={async () => onResult(await confirm(
          'Chuyến đã hoàn thành — cập nhật sẽ được áp dụng ngay. Lưu?',
          {
            confirmLabel: 'Áp dụng',
            variant: 'warning',
            textarea: { label: 'Lý do ghi đè giá', value, onValueChange: onReason, placeholder: 'Nêu căn cứ điều chỉnh doanh thu' },
          },
        ))}>Mở xác nhận</button>
        {dialog}
      </>
    );
  }

  it('keeps Áp dụng disabled until a reason is typed and mirrors each keystroke back', async () => {
    const onResult = vi.fn();
    const onReason = vi.fn();
    render(<ReasonHarness onResult={onResult} onReason={onReason} value="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở xác nhận' }));
    const dialog = await screen.findByRole('dialog');
    const apply = screen.getByRole('button', { name: 'Áp dụng' });
    expect(apply).toBeDisabled();

    const field = screen.getByLabelText('Lý do ghi đè giá');
    fireEvent.change(field, { target: { value: 'QA đối soát' } });
    expect(onReason).toHaveBeenCalledWith('QA đối soát');
    expect(screen.getByRole('button', { name: 'Áp dụng' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng' }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
    expect(dialog).toBeTruthy();
  });

  it('seeds the field from the reason already typed in the form', async () => {
    const onResult = vi.fn();
    const onReason = vi.fn();
    render(<ReasonHarness onResult={onResult} onReason={onReason} value="Đã nhập sẵn trên form" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở xác nhận' }));
    await screen.findByRole('dialog');
    expect(screen.getByLabelText('Lý do ghi đè giá')).toHaveValue('Đã nhập sẵn trên form');
    expect(screen.getByRole('button', { name: 'Áp dụng' })).toBeEnabled();
  });

  it('cancels cleanly with the textarea present — never resolves true', async () => {
    const onResult = vi.fn();
    const onReason = vi.fn();
    render(<ReasonHarness onResult={onResult} onReason={onReason} value="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở xác nhận' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
  });
});

// SIL-2146: the dialog's reason draft mirrors into useConfirm's shared ref
// (textareaDraftRef) on every keystroke, and each confirm() re-seeds it —
// so the submit path reads the modal-typed reason as ONE source with the
// dialog, with no stale draft leaking between sessions.
describe('SIL-2146: confirm-dialog draft mirrors into the shared ref', () => {
  let sharedRef: { current: string | null } | undefined;

  function RefHarness({ onResult, value }: { onResult: (value: boolean) => void; value: string }) {
    const { confirm, dialog, textareaDraftRef } = useConfirm();
    sharedRef = textareaDraftRef;
    return (
      <>
        <button onClick={async () => onResult(await confirm(
          'Chuyến đã hoàn thành — cập nhật sẽ được áp dụng ngay. Lưu?',
          {
            confirmLabel: 'Áp dụng',
            variant: 'warning',
            textarea: { label: 'Lý do ghi đè giá', value, onValueChange: vi.fn(), placeholder: 'Nêu căn cứ điều chỉnh doanh thu' },
          },
        ))}>Mở xác nhận</button>
        {dialog}
      </>
    );
  }

  function PlainHarness({ onResult }: { onResult: (value: boolean) => void }) {
    const { confirm, dialog, textareaDraftRef } = useConfirm();
    sharedRef = textareaDraftRef;
    return (
      <>
        <button onClick={async () => onResult(await confirm('Lưu chính sách?', { confirmLabel: 'Lưu' }))}>Mở xác nhận</button>
        {dialog}
      </>
    );
  }

  it('mirrors every keystroke into the shared ref synchronously', async () => {
    const onResult = vi.fn();
    render(<RefHarness onResult={onResult} value="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở xác nhận' }));
    await screen.findByRole('dialog');
    expect(sharedRef?.current).toBe('');

    fireEvent.change(screen.getByLabelText('Lý do ghi đè giá'), { target: { value: 'QA đối soát' } });
    expect(sharedRef?.current).toBe('QA đối soát');
  });

  it('re-seeds the ref on every confirm — a cancelled session never leaks', async () => {
    const onResult = vi.fn();
    const { rerender } = render(<RefHarness onResult={onResult} value="" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở xác nhận' }));
    await screen.findByRole('dialog');
    fireEvent.change(screen.getByLabelText('Lý do ghi đè giá'), { target: { value: 'Bản nháp cũ' } });
    expect(sharedRef?.current).toBe('Bản nháp cũ');
    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));

    rerender(<RefHarness onResult={onResult} value="Đã nhập sẵn trên form" />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở xác nhận' }));
    await screen.findByRole('dialog');
    expect(screen.getByLabelText('Lý do ghi đè giá')).toHaveValue('Đã nhập sẵn trên form');
    expect(sharedRef?.current).toBe('Đã nhập sẵn trên form');
  });

  it('resets the ref to null when the confirm carries no textarea', async () => {
    const onResult = vi.fn();
    render(<PlainHarness onResult={onResult} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mở xác nhận' }));
    await screen.findByRole('dialog');
    expect(sharedRef?.current).toBeNull();
  });
});

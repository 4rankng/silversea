import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { describe, expect, it } from 'vitest';
import { Drawer, Modal } from './UI';

/** A child that renders its button through a body-level portal — the same
 *  DOM shape as SearchableSelect's selector overlay and react-aria popovers. */
function PortaledPing({ onPing }: { onPing: () => void }) {
  return createPortal(
    <button type="button" onClick={onPing}>ping-portaled</button>,
    document.body,
  );
}

const animatedOverlaySource = readFileSync(
  resolve(process.cwd(), 'src/hooks/useAnimatedOverlay.ts'),
  'utf8',
);
const responsiveStyles = readFileSync(resolve(process.cwd(), 'src/styles/responsive.css'), 'utf8');
const modalStyles = readFileSync(resolve(process.cwd(), 'src/design-system/Modal.css'), 'utf8');
const drawerStyles = readFileSync(resolve(process.cwd(), 'src/components/Drawer.css'), 'utf8');
const shipmentStyles = readFileSync(resolve(process.cwd(), 'src/pages/ShipmentsPage.css'), 'utf8');
const userStyles = readFileSync(resolve(process.cwd(), 'src/features/users/users.css'), 'utf8');
const operationalStyles = readFileSync(resolve(process.cwd(), 'src/styles/operational-density.css'), 'utf8');

function DrawerHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Mở chi tiết</button>
      <Drawer isOpen={open} onClose={() => setOpen(false)} title="Chi tiết lô hàng">
        <button type="button">Lưu thay đổi</button>
      </Drawer>
    </>
  );
}

function StackedOverlayHarness() {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setDrawerOpen(true)}>Mở drawer</button>
      <Drawer isOpen={drawerOpen} onClose={() => setDrawerOpen(false)} title="Drawer cha">
        <button type="button" onClick={() => setModalOpen(true)}>Mở modal</button>
        <Modal isOpen={modalOpen} onClose={() => setModalOpen(false)} title="Modal con">
          <button type="button">Hành động</button>
        </Modal>
      </Drawer>
    </>
  );
}

describe('Drawer keyboard focus', () => {
  it('initializes shared overlay entrance state in the layout phase', () => {
    expect(animatedOverlaySource).toMatch(
      /useLayoutEffect\(\(\) => \{\s*if \(!visible \|\| !wasOpen\) return;[\s\S]*?entranceRef\.current\(overlay, content, prefersReduced\);/,
    );
  });

  it('preserves safe-area clearance when compact drawer styles override shared padding', () => {
    expect(drawerStyles).toMatch(/\.drawer__head\s*\{[^}]*padding:\s*calc\(12px \+ env\(safe-area-inset-top, 0px\)\) 16px 12px;/);
    expect(drawerStyles).toMatch(/\.drawer__foot\s*\{[^}]*padding:\s*8px 16px calc\(8px \+ env\(safe-area-inset-bottom, 0px\)\);/);
    expect(drawerStyles).toContain('padding: calc(10px + env(safe-area-inset-top, 0px)) 12px 10px;');
    expect(drawerStyles).toContain('padding: 8px 12px calc(8px + env(safe-area-inset-bottom, 0px));');
    // SIL-480 + SIL-479 merged: the 56px band carries the safe-area ABOVE it
    // (min-height passes the inset through as padding-top, the notch never
    // eats the bar on phones); the ≤560 band keeps its own tighter gutters
    // and the body keeps 16/18/20 on phones.
    expect(shipmentStyles).toContain('min-height: calc(56px + env(safe-area-inset-top, 0px));');
    expect(shipmentStyles).toContain('padding: env(safe-area-inset-top, 0px) 12px 0 20px;');
    expect(shipmentStyles).toMatch(/@media \(max-width: 560px\)[\s\S]*?\.cus-shipment-drawer \.drawer__head\s*\{[^}]*padding:\s*env\(safe-area-inset-top, 0px\) 12px 0 16px;/);
    expect(shipmentStyles).toContain('padding: 16px 18px 20px;');
    expect(userStyles).toContain('padding: 10px max(12px, env(safe-area-inset-right, 0px)) max(10px, env(safe-area-inset-bottom, 0px)) max(12px, env(safe-area-inset-left, 0px));');
  });

  it('replaces the desktop operational modal cap with safe-area-aware phone gutters', () => {
    expect(operationalStyles).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.modal\.modal--operational-density\s*\{[^}]*padding:\s*max\(8px, env\(safe-area-inset-top, 0px\)\)/);
    expect(operationalStyles).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.modal--operational-density \.modal__content\s*\{[^}]*max-width:\s*calc\(100vw - 16px\);[^}]*max-height:\s*calc\(100dvh - max\(8px, env\(safe-area-inset-top, 0px\)\) - max\(8px, env\(safe-area-inset-bottom, 0px\)\)\);/);
    expect(operationalStyles).toContain('.modal--operational-density .modal__body { padding: 12px; }');
    expect(operationalStyles).toContain('.modal--operational-density.modal--polished .modal__head { padding-right: 64px; }');
  });

  it('keeps dialog actions reachable with long content and respects reduced motion', () => {
    // SIL-1409 wrapped the height in a --modal-max-h var; the dvh fallback
    // (bare or var-wrapped) is the contract.
    expect(modalStyles).toMatch(/\.modal__content\s*\{[^}]*max-height:\s*(?:var\(--modal-max-h,\s*)?calc\(100dvh - 48px\)\)?;/);
    expect(modalStyles).toMatch(/\.modal__foot\s*\{[^}]*flex-wrap:\s*wrap;/);
    expect(modalStyles).toMatch(/\.modal__head > div:first-child\s*\{[^}]*min-width:\s*0;/);
    expect(modalStyles).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation:\s*none;/);
    expect(drawerStyles).toMatch(/\.drawer__body\s*\{[^}]*min-height:\s*0;/);
    expect(drawerStyles).not.toMatch(/padding:\s*20px 28px 100px;/);
    expect(drawerStyles).toContain('.drawer__close:focus-visible');
  });

  it('QA-AUDIT-UI-51 keeps one shared rounded clipping boundary for dialog chrome', () => {
    const rules = modalStyles.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rules).toMatch(/\.modal__content\s*\{[^}]*border-radius:\s*var\(--r\);[^}]*overflow:\s*hidden;/);
    expect(rules).not.toMatch(/\.modal--polished \.modal__content\s*\{[^}]*overflow:\s*visible/);
    expect(rules).toMatch(/\.modal__head\s*\{[^}]*border-top-left-radius:\s*inherit;[^}]*border-top-right-radius:\s*inherit;/);
    expect(rules).toMatch(/\.modal__foot\s*\{[^}]*border-bottom-left-radius:\s*inherit;[^}]*border-bottom-right-radius:\s*inherit;/);
  });

  it('QA-AUDIT-UI-06 keeps authored close and save hints free of shortcut suffixes', () => {
    for (const file of ['src/design-system/Modal.tsx', 'src/components/UI.tsx', 'src/components/PhotoViewer.tsx']) {
      expect(readFileSync(resolve(process.cwd(), file), 'utf8')).not.toMatch(/(?:label|title)="[^"]*\((?:Esc|Enter)\)/);
    }
  });

  it('keeps shared dialog chrome compact without sacrificing mobile touch targets', () => {
    expect(modalStyles).toMatch(/\.modal__head\s*\{[^}]*padding:\s*8px 16px;/);
    expect(modalStyles).toMatch(/\.modal__foot\s*\{[^}]*padding:\s*8px 16px;/);
    expect(modalStyles).toMatch(/\.modal__close\.btn\s*\{[^}]*height:\s*36px;/);
    expect(modalStyles).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.modal__head\s*\{[^}]*padding:\s*12px 16px 8px;/);
    expect(modalStyles).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.modal__foot\s*\{[^}]*padding:\s*8px 16px max\(8px, env\(safe-area-inset-bottom\)\);/);
    expect(modalStyles).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.modal__close\.btn\s*\{[^}]*min-height:\s*var\(--control-touch-h\);/);
    expect(responsiveStyles).not.toContain('.modal__head');
    const tabletBand = responsiveStyles.slice(responsiveStyles.indexOf('/* Tablet controls retain'));
    expect(tabletBand.split('/* ============================================================================')[0]).not.toContain('44px');
  });

  it('moves focus into the drawer, traps it, and restores the opener after Escape', async () => {
    render(<DrawerHarness />);
    const opener = screen.getByRole('button', { name: 'Mở chi tiết' });
    opener.focus();
    fireEvent.click(opener);

    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết lô hàng' });
    const closeButton = screen.getByRole('button', { name: 'Đóng' });
    await waitFor(() => expect(document.activeElement).toBe(closeButton));

    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Lưu thay đổi' }));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('lets the topmost overlay own Escape while restoring focus to the nested trigger', async () => {
    render(<StackedOverlayHarness />);

    const opener = screen.getByRole('button', { name: 'Mở drawer' });
    opener.focus();
    fireEvent.click(opener);

    const drawer = await screen.findByRole('dialog', { name: 'Drawer cha' });
    const openModal = screen.getByRole('button', { name: 'Mở modal' });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Đóng' })));

    // fireEvent.click does not apply the browser's native button-focus step,
    // so model the actual pointer/keyboard trigger before opening the modal.
    openModal.focus();
    fireEvent.click(openModal);
    const modal = await screen.findByRole('dialog', { name: 'Modal con' });
    expect(drawer).toBeTruthy();
    expect(modal).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Modal con' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Drawer cha' })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(openModal));

    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
describe('Overlay vs portaled children (card _19 regression lock)', () => {
  // The Modal portaled-child case moved to the one overlay suite
  // (src/design-system/Modal.test.tsx, card 20260930_227); Drawer keeps its
  // case here.
  it('keeps the Drawer open when a click bubbles from a portaled child', async () => {
    const pings: string[] = [];
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <Drawer isOpen={open} onClose={() => setOpen(false)} title="Drawer portal">
          <PortaledPing onPing={() => pings.push('drawer')} />
        </Drawer>
      );
    }
    render(<Harness />);
    expect(await screen.findByRole('dialog', { name: 'Drawer portal' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'ping-portaled' }));
    expect(pings).toEqual(['drawer']);
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Drawer portal' })).toBeTruthy());
  });

  it('still dismisses on a direct overlay click (no over-fix)', async () => {
    function Harness() {
      const [open, setOpen] = useState(true);
      return (
        <Drawer isOpen={open} onClose={() => setOpen(false)} title="Drawer overlay-close">
          <PortaledPing onPing={() => {}} />
        </Drawer>
      );
    }
    render(<Harness />);
    const drawer = await screen.findByRole('dialog', { name: 'Drawer overlay-close' });
    const overlay = document.querySelector('.drawer-overlay');
    expect(overlay).toBeTruthy();
    fireEvent.click(overlay!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Drawer overlay-close' })).toBeNull());
    void drawer;
  });
});

describe('dialog a11y probe contract (role + aria-modal + accessible name)', () => {
  // The Modal a11y probes moved to the one overlay suite
  // (src/design-system/Modal.test.tsx, card 20260930_227); Drawer keeps its
  // probe here.
  it('Drawer carries role=dialog, aria-modal and the title as its accessible name', async () => {
    function Harness() {
      const [open] = useState(true);
      return (
        <Drawer isOpen={open} onClose={() => {}} title="Chi tiết chuyến">
          <button type="button">Lưu</button>
        </Drawer>
      );
    }
    render(<Harness />);
    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết chuyến' });
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
  });
});

import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, HelpCircle } from 'lucide-react';
import { animate, spring, utils } from 'animejs';
import { useAnimatedOverlay, type EntranceFn, type ExitFn } from '../hooks/useAnimatedOverlay';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { REASON_MAX_LENGTH } from './reason-prompt';

const entrance: EntranceFn = (overlay, content, prefersReduced) => {
  if (prefersReduced) {
    utils.set(overlay, { opacity: 1 });
    utils.set(content, { opacity: 1, scale: 1 });
    return;
  }
  utils.set(overlay, { opacity: 0 });
  animate(overlay, { opacity: [0, 1], duration: 180, ease: 'out(2)' });
  utils.set(content, { opacity: 0, scale: 0.92, willChange: 'opacity, transform' });
  animate(content, { opacity: [0, 1], scale: [0.92, 1], duration: 350, ease: spring({ stiffness: 320, damping: 22 }) });
};

const exit: ExitFn = (overlay, content, onDone) => {
  animate(overlay, { opacity: [1, 0], duration: 160, ease: 'in(2)' });
  animate(content, { opacity: [1, 0], scale: [1, 0.92], duration: 200, ease: 'in(3)', onComplete: onDone });
};

/** SIL-2142 (Đường 2): an optional required-reason field inside the confirm
 *  flow (completed-trip price override). The dialog owns the draft — it seeds
 *  from `value` on open and mirrors every keystroke back through
 *  `onValueChange` — because the confirm options are a snapshot taken at
 *  open time and would otherwise freeze a controlled input. The confirm
 *  button stays disabled while the trimmed draft is empty.
 *  SIL-2146: when `draftRef` is present the dialog ALSO mirrors the live
 *  draft into it, so the submit path reads the reason typed inside the
 *  modal directly instead of depending on the parent-state round trip. */
export interface ConfirmTextarea {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  placeholder?: string;
  draftRef?: RefObject<string | null>;
}

interface ConfirmDialogProps {
  isOpen: boolean;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary' | 'warning';
  textarea?: ConfirmTextarea;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ isOpen, message, confirmLabel = 'Xác nhận', cancelLabel = 'Hủy', variant = 'primary', textarea, onConfirm, onCancel }: ConfirmDialogProps) {
  const portalTarget = typeof document === 'undefined' ? null : document.body;
  const messageId = useId();
  const textareaId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [reasonDraft, setReasonDraft] = useState('');
  // Seed from the parent's live value each open; while open the draft and the
  // parent state mirror each other (onValueChange), so a later re-seed is a
  // no-op on the same text.
  useEffect(() => {
    if (isOpen) setReasonDraft(textarea?.value ?? '');
  }, [isOpen, textarea?.value]);
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onCancel]);
  const { visible, handleClose } = useAnimatedOverlay({ overlayRef, contentRef: boxRef, isOpen, onClose: onCancel, entrance, exit });
  // Enter activates the focused native button. A window-level shortcut would
  // also confirm when the user explicitly activates Cancel with the keyboard.
  useFocusTrap(boxRef, visible && isOpen);
  if (!portalTarget) return null;
  const Icon = variant === 'danger' || variant === 'warning' ? AlertTriangle : HelpCircle;
  const iconColor = variant === 'danger' ? 'var(--danger)' : variant === 'warning' ? 'var(--warning)' : 'var(--accent)';
  const iconBg = variant === 'danger' ? 'confirm-icon--danger' : variant === 'warning' ? 'confirm-icon--warning' : 'confirm-icon--primary';
  return createPortal(visible ? (
    <div ref={overlayRef} className="confirm-overlay" onClick={handleClose}>
      <div ref={boxRef} role="dialog" aria-modal="true" aria-label="Xác nhận thao tác" aria-describedby={messageId} className="confirm-box" onClick={(event) => event.stopPropagation()}>
        <div className="confirm-body">
          <div className={`confirm-icon ${iconBg}`}><Icon size={22} color={iconColor} /></div>
          <p id={messageId} className="confirm-message">{message}</p>
        </div>
        {textarea && (
          <div className="confirm-textarea">
            <label className="confirm-textarea__label" htmlFor={textareaId}>
              {textarea.label} <span aria-hidden="true" style={{ color: 'var(--danger)' }}>*</span>
            </label>
            <textarea
              id={textareaId}
              className="confirm-textarea__input"
              aria-label={textarea.label}
              rows={3}
              maxLength={REASON_MAX_LENGTH}
              placeholder={textarea.placeholder}
              value={reasonDraft}
              onChange={(event) => {
                setReasonDraft(event.target.value);
                if (textarea.draftRef) textarea.draftRef.current = event.target.value;
                textarea.onValueChange(event.target.value);
              }}
            />
          </div>
        )}
        <div className="confirm-actions">
          <button className="btn btn--secondary btn--sm" onClick={onCancel}>{cancelLabel}</button>
          <button
            className={`btn btn--${variant === 'danger' ? 'danger' : 'primary'} btn--sm`}
            onClick={onConfirm}
            autoFocus
            disabled={textarea != null && !reasonDraft.trim()}
          >{confirmLabel}</button>
        </div>
      </div>
    </div>
  ) : null, portalTarget);
}

interface ConfirmOptions {
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: 'danger' | 'primary' | 'warning';
  /** SIL-2142 (Đường 2): when present, the dialog additionally collects a
   *  required typed reason and the confirm button is disabled until one is
   *  entered — an empty reason can never confirm. */
  textarea?: ConfirmTextarea;
}

interface ConfirmState extends ConfirmOptions {
  isOpen: boolean;
  message: string;
  resolve: (value: boolean) => void;
}

export function useConfirm() {
  const [state, setState] = useState<ConfirmState | null>(null);
  // SIL-2146: the live reason draft of the ACTIVE textarea confirm. Seeded at
  // confirm() time (null when the prompt carries no textarea) and mirrored by
  // the dialog on every keystroke, so callers can read what the user typed in
  // the modal straight from this ref — one source with the dialog's own draft,
  // independent of the parent-state mirror round trip.
  const textareaDraftRef = useRef<string | null>(null);
  const confirm = (message: string, options?: ConfirmOptions): Promise<boolean> => {
    textareaDraftRef.current = options?.textarea ? (options.textarea.value ?? '') : null;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setState({ message, resolve, ...options, isOpen: true });
    return promise;
  };
  const settle = (value: boolean) => {
    if (!state?.isOpen) return;
    state.resolve(value);
    setState({ ...state, isOpen: false });
  };
  // Let the shared overlay finish closing and restore its trigger's focus.
  // Retain the message/options so they do not disappear during the exit.
  const dialog = state ? <ConfirmDialog isOpen={state.isOpen} message={state.message} confirmLabel={state.confirmLabel} cancelLabel={state.cancelLabel} variant={state.variant} textarea={state.textarea ? { ...state.textarea, draftRef: textareaDraftRef } : undefined} onConfirm={() => settle(true)} onCancel={() => settle(false)} /> : null;
  return { confirm, dialog, textareaDraftRef };
}

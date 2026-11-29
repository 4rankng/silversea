import { type ComponentProps, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import { type InputBaseProps } from '@/components/untitled-ui/base/input/input';
import { Label } from '@/components/untitled-ui/base/input/label';
import { formatDateInput as formatDate, useBufferedDateTextValue } from '../hooks/useBufferedDateTextValue';
import { DatePickerSurface } from './DatePickerSurface';
import { DateTimeSegments } from './DateTimeSegments';
// The requiredMark span reuses the shared ds marker; guarantee the rule is
// loaded wherever the buffered date input renders.
import './TextField.css';
import './BufferedUuiDateInput.css';

export interface BufferedUuiDateInputProps
  extends Omit<InputBaseProps, 'value' | 'onChange' | 'type' | 'onBlur' | 'defaultValue' | 'ref' | 'isRequired' | 'isInvalid' | 'placeholder' | 'inputClassName' | 'wrapperClassName' | 'hint'> {
  /** Field label, rendered above the input (matches the shared UUI Input API). */
  label?: string;
  /** Controlled value: '' (empty) or a complete 'YYYY-MM-DD' date string. */
  value: string;
  /** Called when the user enters a complete date or clears the field. */
  onChange: (value: string) => void;
  /** Mark the field as required. */
  isRequired?: boolean;
  /** QA1-007: visual-only required mark on the label. Deliberately separate
   *  from `isRequired`, which sets a native constraint on the date segments —
   *  surfaces that route submits through a data-date-input :invalid gate must
   *  keep the constraint off and mark the label instead. */
  requiredMark?: boolean;
  /** Mark the field as invalid. */
  isInvalid?: boolean;
  /** Disable the input. */
  isDisabled?: boolean;
  /** Helper text rendered below the input (used for error/hint messages). */
  hint?: ReactNode;
  /** Optional wrapper class (the label/input column). */
  className?: string;
  /**
   * Inline cue rendered INSIDE the field, ahead of the segments — the from/to
   * marker of the shared range filter ("Từ 01/09/2026 → Đến 30/09/2026"). When
   * set, the label is kept for the accessibility name only (`sr-only`) and the
   * field's border belongs to its inner boundary, so the cue reads as part of the control
   * instead of floating above it. (Not `prefix`: `InputBaseProps` already uses
   * that name for the UUI input's own currency prefix.)
   */
  fieldPrefix?: ReactNode;
  /** Optional class on the input group. */
  wrapperClassName?: string;
  /** Optional class on the input element. */
  inputClassName?: string;
  /** Extra attributes forwarded to the underlying <input> element. */
  inputProps?: Record<string, unknown>;
  /** SIL-608: fires when the last (năm) segment completes in range — the
   *  date-first hosts (drawer schedule editor, CUS quick edit) hand focus to
   *  their giờ box the same way SplitDateTimeField hands năm → giờ. */
  onComplete?: () => void;
  /** SIL-1446 — reports draft validity (false while the visible draft is
   *  invalid/out-of-range, e.g. an inverted from/to pair) so hosts can gate
   *  actions that would silently run on a different period. Optional: hosts
   *  without gating needs pass nothing. */
  onValidityChange?: (valid: boolean) => void;
}

/** Shared DD/MM/YYYY field with a local draft and the existing calendar.
 * Complete dates emit ISO values; partial text stays visible and invalid. */
export function BufferedUuiDateInput({
  label,
  value,
  onChange,
  isRequired,
  requiredMark,
  isInvalid,
  isDisabled,
  size = 'md',
  className,
  wrapperClassName,
  inputClassName,
  groupRef,
  hint,
  fieldPrefix,
  inputProps,
  onComplete,
  onValidityChange,
  ...rest
}: BufferedUuiDateInputProps) {
  const generatedId = useId();
  const id = rest.id ?? generatedId;
  const nativeProps = inputProps as Partial<InputBaseProps> | undefined;
  const [open, setOpen] = useState(false);
  const [keyboardPicker, setKeyboardPicker] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const blurFrame = useRef<number | null>(null);
  const disabled = Boolean(isDisabled || nativeProps?.disabled || rest.disabled);
  const readOnly = Boolean(nativeProps?.readOnly || rest.readOnly);
  const required = Boolean(isRequired || nativeProps?.isRequired || nativeProps?.required || rest.required);
  const active = open && !disabled && !readOnly;
  const min = String(nativeProps?.min ?? rest.min ?? '');
  const max = String(nativeProps?.max ?? rest.max ?? '');
  const name = nativeProps?.name ?? rest.name;
  const { draft, setDraft, setTouched, parsed, validation, message, emit, update } = useBufferedDateTextValue({ value, onChange, min, max, inputRef });
  const describedBy = [nativeProps?.['aria-describedby'] ?? rest['aria-describedby'], (message || hint) ? `${id}-hint` : undefined].filter(Boolean).join(' ') || undefined;
  const dismiss = () => { setOpen(false); inputRef.current?.focus(); };

  // SIL-1446 — report draft validity flips to the host (live, not just after
  // touch): an invalid visible draft must gate period-scoped actions before
  // the user blurs the field.
  const invalidDraft = Boolean(validation);
  const validityCallbackRef = useRef(onValidityChange);
  validityCallbackRef.current = onValidityChange;
  useEffect(() => { validityCallbackRef.current?.(!invalidDraft); }, [invalidDraft]);

  useEffect(() => { if (disabled || readOnly) setOpen(false); }, [disabled, readOnly]);
  useEffect(() => () => { if (blurFrame.current != null) cancelAnimationFrame(blurFrame.current); }, []);

  const closeWhenFocusLeaves = (next: Node | null) => {
    if (!fieldRef.current?.contains(next) && !panelRef.current?.contains(next)) {
      setOpen(false);
      setTouched(true);
      // Normalize a complete draft the moment focus leaves the whole field
      // (segment-to-segment hops stay untouched drafts).
      if (!validation && parsed) {
        if (parsed !== value) emit(parsed);
        setDraft(formatDate(parsed));
      }
    }
  };

  const showCalendar = (keyboard = false) => {
    if (!disabled && !readOnly) { setKeyboardPicker(keyboard); setOpen(true); }
  };

  const segments = (
    <DateTimeSegments
        id={`${id}-segments`}
        part="date"
        groupAriaLabel={label ?? 'Ngày'}
        value={draft}
        onValueChange={update}
        disabled={disabled}
        readOnly={readOnly}
        size={size}
        error={isInvalid || Boolean(message)}
        anchorRef={inputRef}
        onOpenPicker={() => showCalendar()}
        onComplete={onComplete}
        popupExpanded={active}
        popupControls={active ? `${id}-calendar` : undefined}
        firstSegmentId={id}
        firstSegmentAriaLabel={label ? '' : undefined}
        firstSegmentProps={{ 'data-date-input': true }}
        className={wrapperClassName} required={required}
        inputProps={{
          ...rest,
          ...nativeProps,
          name: undefined,
          className: inputClassName,
          'aria-invalid': isInvalid || Boolean(message) || nativeProps?.['aria-invalid'] || rest['aria-invalid'],
          'aria-describedby': describedBy,
          onInvalid: (event: React.FormEvent<HTMLInputElement>) => { setTouched(true); (nativeProps?.onInvalid ?? rest.onInvalid)?.(event); },
          onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
            (nativeProps?.onKeyDown ?? rest.onKeyDown)?.(event);
            if (event.defaultPrevented || event.nativeEvent.isComposing) return;
            if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); event.stopPropagation(); showCalendar(true); }
            else if (event.key === 'Escape' && active) { event.preventDefault(); event.stopPropagation(); dismiss(); }
            else if (event.key === 'Enter') {
              setTouched(true);
              if (!validation && parsed && parsed !== value) emit(parsed);
              if (active || validation) { event.preventDefault(); event.stopPropagation(); setOpen(false); }
            }
          },
        } as ComponentProps<typeof DateTimeSegments>['inputProps']}
      />
  );

  return (
    <div
      ref={(node) => { fieldRef.current = node; if (typeof groupRef === 'function') groupRef(node); else if (groupRef) groupRef.current = node; }}
      onFocusCapture={() => {
        if (blurFrame.current != null) cancelAnimationFrame(blurFrame.current);
        blurFrame.current = null;
      }}
      onBlurCapture={(event) => {
        // React portal blur also bubbles through this field. The calendar
        // surface owns its focus exit; handling it here would commit twice.
        if (panelRef.current?.contains(event.target as Node)) return;
        if (blurFrame.current != null) cancelAnimationFrame(blurFrame.current);
        const next = event.relatedTarget as Node | null;
        if (next) {
          blurFrame.current = null;
          closeWhenFocusLeaves(next);
        } else {
          // Some pointer focus transfers have no relatedTarget. Let the new
          // calendar button receive focus before deciding it left the field.
          blurFrame.current = requestAnimationFrame(() => {
            blurFrame.current = null;
            closeWhenFocusLeaves(document.activeElement);
          });
        }
      }}
      data-input-wrapper
      data-input-size={size}
      data-has-prefix={fieldPrefix != null ? '' : undefined}
      className={['group flex h-max w-full flex-col items-start justify-start gap-1.5', className].filter(Boolean).join(' ')}
    >
      {/* A prefix field keeps the label for its accessibility name only: the
          visible cue is the prefix, so rendering both would say "Từ ngày Từ". */}
      {label && <Label className={fieldPrefix != null ? 'sr-only' : undefined} isRequired={requiredMark ? false : required} isInvalid={isInvalid || Boolean(message)} htmlFor={id}>{label}{requiredMark && <span className="ds-field__required" aria-hidden="true">{'\u00A0*'}</span>}</Label>}
      <div data-date-boundary data-uui-control="date" data-control-size={size}>
        {fieldPrefix != null && <span className="uui-date-prefix" aria-hidden="true">{fieldPrefix}</span>}
        {segments}
        <button
          type="button"
          className="uui-date-icon-btn"
          tabIndex={-1}
          aria-label={`Mở lịch${label ? ` — ${label}` : ''}`}
          disabled={disabled || readOnly}
          onClick={(e) => {
            e.stopPropagation();
            showCalendar();
          }}
        >
          <Calendar size={14} aria-hidden="true" />
        </button>
      </div>
      {name && <input type="hidden" name={name} value={value} disabled={disabled} form={nativeProps?.form ?? rest.form} />}
      {(message || hint) && <p id={`${id}-hint`} role={message ? 'alert' : undefined} className={message ? 'uui-date-hint uui-date-hint--error' : 'uui-date-hint'}>{message || hint}</p>}
      {active && <DatePickerSurface id={`${id}-calendar`} label={`Chọn ngày${label ? ` — ${label}` : ''}`}
        value={parsed ?? ''} min={min} max={max} panelRef={panelRef} anchorRef={inputRef} additionalRefs={[fieldRef]} keyboard={keyboardPicker}
        onExit={() => closeWhenFocusLeaves(null)} onDismiss={dismiss}
        onPick={(next) => { setDraft(formatDate(next)); setTouched(false); emit(next); dismiss(); }} />}
    </div>
  );
}

BufferedUuiDateInput.displayName = 'BufferedUuiDateInput';

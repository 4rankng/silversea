
import type { FC, FocusEventHandler, MouseEventHandler, PointerEventHandler, ReactNode, Ref, RefAttributes, RefObject } from "react";
import { isValidElement, useCallback, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, SearchLg, XClose } from "@untitledui/icons";
import type { ComboBoxProps as AriaComboBoxProps, GroupProps as AriaGroupProps, ListBoxProps as AriaListBoxProps, PopoverProps } from "react-aria-components";
import { ComboBox as AriaComboBox, Group as AriaGroup, Input as AriaInput, ListBox as AriaListBox, ComboBoxStateContext } from "react-aria-components";
import { HintText } from "@/components/untitled-ui/base/input/hint-text";
import { Label } from "@/components/untitled-ui/base/input/label";
import { Popover } from "@/components/untitled-ui/base/select/popover";
import { type CommonProps, SelectContext, type SelectItemType, sizes } from "@/components/untitled-ui/base/select/select-shared";
import { useResizeObserver } from "@/hooks/use-resize-observer";
import { cx } from "@/utils/cx";
import { isReactComponent } from "@/utils/is-react-component";
import "./combobox.css";

interface ComboBoxProps extends Omit<AriaComboBoxProps<SelectItemType>, "children" | "items">, RefAttributes<HTMLDivElement>, CommonProps {
    shortcut?: boolean;
    items?: SelectItemType[];
    popoverClassName?: string;
    /** SIL-707 r2 — pin the options overlay ABOVE the trigger. react-aria still
     *  flips when the chosen side cannot fit; the UUI Popover measures the same
     *  side for its fit cap. */
    popoverPlacement?: PopoverProps["placement"];
    shortcutClassName?: string;
    /** Leading icon component displayed before the input. */
    icon?: FC | ReactNode;
    /** Open the options when the input group is clicked or touched. */
    openOnPress?: boolean;
    /** Extra classes for the trigger group — the element that actually renders the visible boundary. */
    triggerClassName?: string;
    /** Called when the user clicks the clear (X) button. */
    onClear?: () => void;
    /**
     * Bare-Enter commit for type-to-search fields (20260922_4). When the menu
     * is open, the input is focused and NO option is highlighted (no
     * aria-activedescendant), the owner may commit the unique filtered match:
     * return the {id, label} to commit, or null when the text matches nothing
     * or matches ambiguously — the event is then swallowed so react-aria's
     * Enter settle (which re-fires the old selection and wipes the typed
     * text) never runs. An option highlighted via ArrowDown is unaffected.
     */
    onEnterCommit?: (typedText: string) => { id: string; label: string } | null;
    /**
     * Hands the caller a programmatic open handle once the combobox state
     * exists (card 20261002_272). For a PAIRED-FIELD Tab hand-off: the
     * sibling field's Tab keydown focuses this input and calls `open()` —
     * a deliberate navigation act opens the menu exactly once, while bare
     * focus and pass-through stay closed (the 2026-09-21 focus-trigger
     * rejection still holds).
     */
    onReady?: (api: { open: () => void }) => void;
    children: AriaListBoxProps<SelectItemType>["children"];
}

interface ComboBoxValueProps extends AriaGroupProps {
    size: "sm" | "md" | "lg";
    shortcut: boolean;
    placeholder?: string;
    shortcutClassName?: string;
    icon?: FC | ReactNode;
    openOnPress?: boolean;
    allowsCustomValue?: boolean;
    triggerClassName?: string;
    isInvalid?: boolean;
    onClear?: () => void;
    onFocus?: FocusEventHandler;
    onPointerEnter?: PointerEventHandler;
    ref?: Ref<HTMLDivElement>;
}

const ComboBoxValue = ({ size, shortcut: _shortcut, placeholder, shortcutClassName: _shortcutClassName, icon: IconProp, openOnPress, allowsCustomValue, triggerClassName, isInvalid, isDisabled = false, onClear, onEnterCommit, onReady, ref, onEscapeClose, containerRef, ...otherProps }: ComboBoxValueProps & { onEscapeClose?: () => void; containerRef?: RefObject<HTMLDivElement | null>; onEnterCommit?: (typedText: string) => { id: string; label: string } | null; onReady?: (api: { open: () => void }) => void; isDisabled?: boolean }) => {
    const state = useContext(ComboBoxStateContext);
    // True from the last explicit option-navigation key until the next typing
    // key or a consumed Enter — see the keydown-capture handler below.
    const navigatedHighlightedRef = useRef(false);

    const value = state?.selectedItem?.value || (state?.selectedKey != null ? { id: state.selectedKey } : null);
    const inputValue = state?.inputValue || null;
    const selectedLabel = state?.selectedItem?.value?.label ?? state?.selectedItem?.textValue ?? "";
    const hasClearableValue = Boolean(value || (state?.selectedKey != null && state.selectedKey !== '') || (inputValue && inputValue.trim().length > 0));
    // The trigger's right end carries ONE affordance: the clear × when the
    // field holds a clearable value, otherwise the expandable chevron. Two
    // affordances in one slot would overlap — the × is absolutely placed at
    // right:8 (SIL-482) and the chevron owns the same end of the row.
    const showClear = Boolean(onClear && hasClearableValue && !isDisabled);

    const first = inputValue?.split(value?.supportingText)?.[0] || "";
    const last = inputValue?.split(first)[1];

    const handleClick: MouseEventHandler<HTMLDivElement> = (event) => {
        otherProps.onClick?.(event);
        if (openOnPress && !event.defaultPrevented && !state?.isOpen) state?.open(null, "manual");
    };

    // Card 20261002_272: hand the caller a programmatic open handle bound to
    // the live state. The caller re-stores the latest closure on every state
    // identity change — the assignment is idempotent.
    useEffect(() => {
        if (!state) return;
        onReady?.({ open: () => state.open(null, "manual") });
    }, [state, onReady]);

    return (
        <AriaGroup
            ref={ref}
            {...otherProps}
            onClick={handleClick}
            data-size={size}
            data-uui-control="combobox"
            data-control-size={size}
            aria-invalid={isInvalid || undefined}
            data-default-search-icon={IconProp == null || (!isReactComponent(IconProp) && !isValidElement(IconProp)) ? true : undefined}
            className={({ isFocusWithin, isDisabled }) =>
                cx(
                    "uui-combobox relative flex w-full items-center rounded-lg border border-primary bg-primary transition duration-100 ease-linear",
                    isDisabled && "cursor-not-allowed opacity-50",
                    // FB-048 (2026-10-14): same law as the select trigger —
                    // an invalid combobox paints its danger border at rest
                    // (aria-invalid above feeds the QA-AUDIT-UI57 house
                    // paint); the brand-green ring never co-renders with
                    // the error state.
                    isInvalid
                        ? cx(
                              "border-error",
                              isFocusWithin && "outline-2 outline-offset-1 outline-error",
                          )
                        : cx(
                              "outline-focus-ring",
                              isFocusWithin && "border-brand outline-2 outline-offset-1",
                          ),
                    triggerClassName,
                )
            }
        >
            {/*
             * `sizes[size].root` (padding + min-height) lives on this inner wrapper,
             * not on the AriaGroup above — mirroring Select, where the trigger
             * <button> carries no sizing of its own and simply grows to fit its
             * inner value span. That keeps a combobox and a plain select the same
             * rendered height for a given `size`: both are sized by one inner
             * flex element, with the outer boundary just auto-fitting around it.
             * (Putting `sizes[size].root`'s min-height directly on the group, as
             * before, stacked its own floor on top of the input's, rendering
             * ~18px taller than the equivalent select trigger.)
             */}
            <div
                ref={containerRef}
                data-combobox-value
                onKeyDownCapture={(event) => {
                    // Track explicit option navigation. react-aria AUTO-focuses
                    // the first filtered option when a type-to-search menu
                    // reopens (via KeepSuggestionsOpen), so a present
                    // aria-activedescendant alone does not mean the user chose
                    // to highlight — only explicit navigation makes Enter's
                    // highlighted-commit the user's own pick (20260922_4).
                    if (["ArrowDown", "ArrowUp", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
                        navigatedHighlightedRef.current = true;
                    } else if (event.key !== "Enter") {
                        navigatedHighlightedRef.current = false;
                    }
                    // Bare-Enter commit for type-to-search fields. Capture phase
                    // runs before the input's react-aria Enter shortcut, so a
                    // decision here preempts its settle (re-fire old selection +
                    // wipe typed text). A user-navigated highlight (ArrowDown…)
                    // is left to react-aria's own commit.
                    if (event.key === "Enter" && state?.isOpen && onEnterCommit) {
                        const input = containerRef?.current?.querySelector<HTMLInputElement>("input");
                        if (
                            input
                            && document.activeElement === input
                            && state.inputValue.trim() !== ""
                            && !(input.getAttribute("aria-activedescendant") && navigatedHighlightedRef.current)
                        ) {
                            const match = onEnterCommit(state.inputValue);
                            event.preventDefault();
                            event.stopPropagation();
                            if (match) {
                                // Same dance as Escape: flush the new text while
                                // the menu is still open so react-aria's render
                                // effect syncs `lastValue` — closing afterwards
                                // then cannot trip its input-change reopen.
                                flushSync(() => state.setInputValue(match.label));
                                state.setOpen(false);
                            } else if (input.getAttribute("aria-activedescendant")) {
                                // Ambiguous text with react-aria's auto-focused
                                // first match: drop the auto-highlight so a
                                // repeated Enter cannot commit the guess.
                                state.selectionManager?.setFocusedKey(null);
                            }
                        }
                        navigatedHighlightedRef.current = false;
                        return;
                    }
                    // Dismiss this list, not an enclosing editor. Synchronize
                    // controlled text before closing: an ignored null selection
                    // otherwise reopens a focus-triggered list with the old query.
                    if (event.key === "Escape" && state?.isOpen) {
                        event.preventDefault();
                        event.stopPropagation();
                        // Free text is already committed by custom-value callers.
                        // Catalog metadata is searchable, not its display label.
                        if (!allowsCustomValue && state.inputValue !== selectedLabel) {
                            // Let React Aria observe the restored text while open,
                            // before its input-change effect can reopen a closed list.
                            flushSync(() => state.setInputValue(selectedLabel));
                        }
                        // close() commits textValue (including search metadata).
                        // Escape only dismisses; it must not select or save again.
                        state.setOpen(false);
                        onEscapeClose?.();
                    }
                }}
                className={cx(
                    "flex w-full items-center gap-2",
                    // Icon styles
                    "*:data-icon:shrink-0 *:data-icon:text-fg-quaternary",
                    sizes[size].root,
                )}
            >
                {isReactComponent(IconProp) ? (
                    <IconProp data-icon className="pointer-events-none" aria-hidden="true" />
                ) : isValidElement(IconProp) ? (
                    IconProp
                ) : (
                    <SearchLg data-icon data-combobox-search className="pointer-events-none" aria-hidden="true" />
                )}

                <div className="uui-combobox__input relative flex min-w-0 w-full items-center">
                    {inputValue && (
                        <span className={cx("absolute top-1/2 z-0 inline-flex w-full -translate-y-1/2 truncate", sizes[size].textContainer, onClear && hasClearableValue && !isDisabled && "pr-8")} aria-hidden="true">
                            {/* SIL-541 review: `text-overflow` is inert on the
                                flex container itself — the ellipsis must live
                                on the block `<p>` children (same structure as
                                Select's trigger), else an overflowing
                                committed value is hard-clipped mid-word with
                                no glyph. */}
                            <p className={cx("min-w-0 truncate font-medium text-primary", sizes[size].text)}>{first}</p>
                            {last && <p className={cx("-ml-0.75 min-w-0 truncate text-tertiary", sizes[size].text)}>{last}</p>}
                        </span>
                    )}

                    <AriaInput
                        placeholder={placeholder}
                        onFocus={(event) => {
                            // Clicking a committed value starts a replacement
                            // search; do not append the query to its old label.
                            if (state?.selectedKey != null && event.currentTarget.value === selectedLabel) {
                                event.currentTarget.select();
                            }
                        }}
                        className={cx(
                            // SIL-541: same no-mid-word-cut law as the Input
                            // base — the placeholder renders from this native
                            // input (the value rides the transparent text and
                            // the ghost span's `truncate`), so a placeholder
                            // longer than the field must end in a clean
                            // ellipsis, never clip mid-word.
                            "z-10 w-full text-ellipsis appearance-none bg-transparent text-transparent caret-alpha-black/90 placeholder:text-placeholder focus:outline-hidden disabled:cursor-not-allowed",
                            sizes[size].text,
                            onClear && hasClearableValue && !isDisabled && "pr-8",
                        )}
                        // The app's global `:focus-visible` rule (base.css) is unlayered, so it
                        // always beats the layered `focus:outline-hidden` utility above and draws
                        // its own outline directly on this input — nested inside the parent
                        // group's own focus ring (the one that actually communicates "focused"
                        // here). An inline style outranks any stylesheet rule, layered or not.
                        style={{ outline: 'none' }}
                    />
                </div>

                {showClear && (
                    <button
                        type="button"
                        tabIndex={-1}
                        aria-label="Xoá"
                        // SIL-481: a disabled combobox never renders its clear
                        // affordance — the × ignored isDisabled and stayed
                        // clickable over read-only values.
                        // SIL-482 geometry (consult spec 24/10): 24×24 hit area
                        // at right:8 with a 16px icon; the input AND the ghost
                        // value span above carry pr-8 (32px) so a committed
                        // value can never run under the × (the old 18px button
                        // at right:4 with a pr-5-only input measured a real
                        // 14×16px text/× overlap on the debit PHÂN XE strip).
                        className="absolute right-2 z-20 flex h-6 w-6 shrink-0 items-center justify-center rounded p-0.5 text-secondary transition-colors hover:text-primary cursor-pointer"
                        onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                        }}
                        onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            onClear?.();
                            state?.setSelectedKey(null);
                            state?.setInputValue('');
                        }}
                    >
                        <XClose className="size-4" />
                    </button>
                )}

                {/* SIL-1207: a searchable select must read as a dropdown — the
                    same ChevronDown the plain Select trigger renders, at the
                    trigger's right end. The value text keeps its own box (the
                    input wrapper shrinks instead), so the glyph never sits on
                    top of the committed label, and the icon is inert so the
                    press still reaches the trigger that opens the list. */}
                {!showClear && (
                    <ChevronDown
                        aria-hidden="true"
                        data-combobox-chevron
                        className={cx(
                            "pointer-events-none shrink-0 text-fg-quaternary",
                            size === "sm" ? "size-4" : "size-5",
                        )}
                    />
                )}
            </div>
        </AriaGroup>
    );
};

/** Diacritic-insensitive text normalization so typing "que vo" matches
 *  "Quế Võ" in the option list. Zero-width/format characters (ZWSP, ZWNJ,
 *  ZWJ, bidi marks, word joiner, BOM) fold out too: names pasted from chat
 *  or documents carry them between letters, invisible on screen, and they
 *  broke every substring query against the visibly identical label. */
export function normalizeSearchText(value: string): string {
    return value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g, "")
        .replace(/đ/g, "d")
        .replace(/Đ/g, "D")
        .toLocaleLowerCase("vi")
        .replace(/\s+/g, " ")
        .trim();
}

/** One filter for React Aria's results, keyboard navigation and open state.
 * Keep the complete collection mounted so filtering cannot remove a selected
 * item or make a second, unnormalized filter close otherwise valid results. */
export const matchesComboboxSearch = (text: string, inputValue: string): boolean => {
    const query = normalizeSearchText(inputValue);
    const searchableText = normalizeSearchText(text);
    return !query || query.split(" ").every((term) => searchableText.includes(term));
};

/**
 * 20260917_14: with allowsCustomValue, react-aria auto-selects an option whose
 * textValue exactly equals the typed input and closes the menu — killing the
 * suggestion list mid-word for free-text-plus-catalog fields. The controlled
 * selectedKey (still null while the user types) disagrees with that internal
 * auto-selection, which is how this watch tells them apart: it reopens the
 * menu once per changed input while focus and text remain. Escape and
 * click-away closes stay closed (flag + focus check).
 */
function KeepSuggestionsOpen({ enabled, controlledSelectedKey, containerRef, escapeClosedAtRef, selectionCommittedRef }: {
  enabled: boolean;
  controlledSelectedKey: string | number | null | undefined;
  containerRef: RefObject<HTMLDivElement | null>;
  escapeClosedAtRef: RefObject<number>;
  selectionCommittedRef: RefObject<boolean>;
}) {
  const state = useContext(ComboBoxStateContext);
  const wasOpen = useRef(false);
  const reopenedForInput = useRef<string | null>(null);
  useEffect(() => {
    if (!state) return;
    const committed = selectionCommittedRef.current;
    selectionCommittedRef.current = false;
    if (!enabled) {
      // React Aria closes changed non-null keys; actual empty commits close here.
      // Query/internal nulls are not commits and keep suggestions open.
      if (committed && controlledSelectedKey === null && state.selectedKey === null && state.isOpen) {
        state.setOpen(false);
      }
      return;
    }
    if (state.isOpen) {
      wasOpen.current = true;
      return;
    }
    if (!wasOpen.current) return;
    wasOpen.current = false;
    const input = containerRef.current?.querySelector("input");
    const text = input?.value.trim() ?? "";
    const inputFocused = document.activeElement != null
      && (document.activeElement as HTMLElement).tagName === "INPUT";
    if (!inputFocused || !text) {
        // Clearing the field invalidates the per-text loop guard: a retype of
        // the same text must reopen suggestions again (FE review line).
        reopenedForInput.current = null;
        return;
    }
    // Escape can fire more than one close render; suppress reopens briefly
    // after any Escape so a dismissed menu stays dismissed.
    if (Date.now() - escapeClosedAtRef.current < 250) return;
    // A real user pick sets BOTH the internal key and the controlled prop.
    if (state.selectedKey != null && String(state.selectedKey) === String(controlledSelectedKey ?? "")) return;
    if (reopenedForInput.current === text) return;
    reopenedForInput.current = text;
    state.setOpen(true);
  });
  return null;
}

/**
 * SIL-1127 (QA 27/11) — close the suggestion panel on a press OUTSIDE the
 * field, before the click lands (the house dropdown law:
 * useDropdownDismiss). The panel is click-transparent (combobox.css) so a
 * press aimed at a control beneath it — a dialog's [Lưu] button under the
 * "Không tìm thấy kết quả" panel — arrives with that control as the target
 * and closes the menu here while the click still completes on it. Option
 * presses are picks, not dismissals. The close stamps `escapeClosedAtRef`
 * so KeepSuggestionsOpen cannot reopen the menu mid-gesture (its 250ms
 * suppression guard — click-away closes must stay closed).
 */
function DismissSuggestionsOnOutsidePress({ containerRef, escapeClosedAtRef }: {
  containerRef: RefObject<HTMLDivElement | null>;
  escapeClosedAtRef: RefObject<number>;
}) {
  const state = useContext(ComboBoxStateContext);
  const stateRef = useRef(state);
  stateRef.current = state;
  const open = Boolean(state?.isOpen);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const { target } = event;
      const current = stateRef.current;
      if (!current || !(target instanceof Element)) return;
      if (target.closest('[role="option"]')) return;
      if (target.closest('.uui-select-popover')) return;
      if (containerRef.current?.contains(target)) return;
      escapeClosedAtRef.current = Date.now();
      current.setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [open, containerRef, escapeClosedAtRef]);
  return null;
}

export const ComboBox = ({
    placeholder = "Search",
    shortcut = false,
    size = "md",
    children,
    items,
    shortcutClassName,
    icon,
    openOnPress = false,
    hideRequiredIndicator,
    isInvalid,
    triggerClassName,
    onClear,
    onEnterCommit,
    className,
    onReady,
    ...otherProps
}: ComboBoxProps) => {
    const placeholderRef = useRef<HTMLDivElement>(null);
    const containerRef = useRef<HTMLDivElement>(null);
    const [popoverWidth, setPopoverWidth] = useState("");
    const escapeClosedAtRef = useRef(0);
    const selectionCommittedRef = useRef(false);

    // Resize observer for popover width
    const onResize = useCallback(() => {
        if (!placeholderRef.current) return;

        const divRect = placeholderRef.current?.getBoundingClientRect();

        setPopoverWidth(divRect.width + "px");
    }, [placeholderRef, setPopoverWidth]);

    useResizeObserver({
        ref: placeholderRef,
        box: "border-box",
        onResize,
    });

    return (
        <SelectContext.Provider value={{ size }}>
            <AriaComboBox
                menuTrigger="focus"
                defaultFilter={matchesComboboxSearch}
                allowsEmptyCollection
                {...otherProps}
                isInvalid={isInvalid}
                selectedKey={otherProps.selectedKey}
                onSelectionChange={(key) => {
                    selectionCommittedRef.current = key != null;
                    otherProps.onSelectionChange?.(key);
                }}
            >
                {(state) => (
                    <div
                        data-input-size={size}
                        className={cx(
                            "flex flex-col gap-1.5",
                            // `state` here is the children render-prop's shape (adds `defaultChildren`);
                            // `className` expects the sibling className render-prop's shape (adds
                            // `defaultClassName`). Both extend the same `ComboBoxRenderProps` and neither
                            // extra field is read by any caller, so the cast is safe.
                            typeof className === "function" ? className(state as unknown as Parameters<typeof className>[0]) : className,
                        )}
                    >
                        {otherProps.label && (
                            <Label isRequired={hideRequiredIndicator ? false : state.isRequired} tooltip={otherProps.tooltip}>
                                {otherProps.label}
                            </Label>
                        )}

                        <KeepSuggestionsOpen
                            enabled={Boolean(otherProps.allowsCustomValue)}
                            controlledSelectedKey={otherProps.selectedKey}
                            containerRef={containerRef}
                            escapeClosedAtRef={escapeClosedAtRef}
                            selectionCommittedRef={selectionCommittedRef}
                        />
                        <DismissSuggestionsOnOutsidePress containerRef={containerRef} escapeClosedAtRef={escapeClosedAtRef} />
                        <ComboBoxValue
                            containerRef={containerRef}
                            onEscapeClose={() => { escapeClosedAtRef.current = Date.now(); }}
                            ref={placeholderRef}
                            placeholder={placeholder}
                            shortcut={shortcut}
                            onReady={onReady}
                            shortcutClassName={shortcutClassName}
                            icon={icon}
                            openOnPress={openOnPress}
                            allowsCustomValue={otherProps.allowsCustomValue}
                            triggerClassName={triggerClassName}
                            isInvalid={isInvalid}
                            // RAC render props carry the live disabled state.
                            isDisabled={state.isDisabled}
                            onClear={onClear}
                            onEnterCommit={onEnterCommit}
                            size={size}
                            // This is a workaround to correctly calculating the trigger width
                            // while using ResizeObserver wasn't 100% reliable.
                            onFocus={onResize}
                            onPointerEnter={onResize}
                        />

                        <Popover size={size} triggerRef={placeholderRef} style={{ width: popoverWidth }} className={otherProps.popoverClassName} placement={otherProps.popoverPlacement}>
                            <AriaListBox
                                items={items}
                                className="size-full outline-hidden"
                                renderEmptyState={() => (
                                    <div role="status" className="px-3 py-2 text-xs text-tertiary">
                                        Không tìm thấy kết quả
                                    </div>
                                )}
                            >
                                {children}
                            </AriaListBox>
                        </Popover>

                        {otherProps.hint && (
                            <HintText isInvalid={state.isInvalid} className={cx(size === "sm" && "text-xs")}>
                                {otherProps.hint}
                            </HintText>
                        )}
                    </div>
                )}
            </AriaComboBox>
        </SelectContext.Provider>
    );
};

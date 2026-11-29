# Design Guidelines — Silversea house design law book

> **Audience:** every lane building or reviewing Silversea UI (frontend, fullstack, QA).
> Model: nepocorp's `docs/design-guidelines.md` (299 lines). Sources consolidated:
> operator rulings (2026-09-16 → 2026-09-22), the 2026-09-22 four-role QA sweep
> (`testplan/cycles/2026-09/2026-09-22-ui-ux-sweep-4-roles.md`, cards 20260922_24–28), and the
> operator-approved nepocorp study
> (`plans/reports/nepocorp-design-lessons-260922.md`, order: study → tickets → implement only after).
>
> **How a law enters this book:** an operator ruling or a lead-filed, operator-approved card.
> Every law carries its ruling date and originating card (session rulings cite the ruling date;
> sweep cards cite the sweep). A later law supersedes an earlier one and says so in its source line.
> Unwritten does not mean unruled — when a design call is uncertain, see *Design process* below.

## 0. Read order

This file is the **history of rulings** (why). The **system** — what exists, which one to use for a job,
what is banned, and which check holds it — is `docs/design-system/README.md` (tokens, controls and forms,
data display and feedback, layout/navigation/overlays). Read the map first; come here for the reason and
the date. A ruling row should name the test or `design-lock` entry that now enforces it.

## 1. Status and data cells

- **No pill-shaped buttons.** Buttons are rectangles with a small radius (~8px); never `border-radius: 999px`.
  *Source:* 2026-09-17 operator ruling; sweep card 20260917_16 (pill-button sweep), re-sweep card 20260922_27.
- **Data cells are text-only.** Status/state values render as plain text in the house compact style (optionally the house
  color-dot) — no pill bubbles, no rounded background fills, no decorative icons beside the value.
  *Source:* 2026-09-22 operator ruling ("dont display this blob, text only… dont fucking spam icon everywhere");
  sweep cards 20260922_21, 20260922_24, 20260922_27 (fix landed c22e7bd6).
- **Icons are for actions, never decoration.** Icons appear only on functional action buttons (trash/edit/chevron row
  actions). No icons decorating labels or statuses; no icon repeated in the same cell; a meaningful icon without a
  visible text label is removed or gets one. When a surface is tight on space the answer is text + whitespace, never
  iconography.
  *Source:* 2026-09-22 operator ruling; sweep cards 20260922_21, 20260922_24.
- **One concept, one place per row.** A concept (e.g. dispatch status) displays once per row — never in two columns at
  once; two signals that contradict each other on one surface are a defect, not a nuance.
  *Source:* sweep card 20260922_24 (2026-09-22).
- **Empty values name the missing field.** Missing-data warnings say exactly which field is missing ("Thiếu ngày vận
  chuyển", "Thiếu biển số"), never a generic "Thiếu dữ liệu"; they never appear on rows that have complete data.
  *Source:* sweep card 20260922_24 (2026-09-22); supersedes the 09-16 fixed-label "Thiếu dữ liệu" compact-badge ruling.

## 2. Color and contrast

- **Color encodes meaning only.** Success/green = completion or money actually received; warning/amber = needs
  attention; danger/red = error or blocked; info = informational. Costs, payables, and owed/pending amounts never use
  success tokens — "Chưa giao tiền" (not yet paid in) is amber, not green.
  *Source:* 2026-09-22 operator ruling + card 20260922_27 (fix landed c22e7bd6).
- **4.5:1 text contrast is the floor.** Every rendered text (including empty-value and status labels at 11–12px) clears
  4.5:1 against its actual background (3:1 for text ≥24px or ≥18.66px bold). Fixed at the token layer, not per site.
  *Source:* sweep card 20260922_25 (2026-09-22; landed via the `--ok` token alias at 7.0:1).
- **Status colors are triads with a dual-role contract.** Each status carries fill / soft / text as separately tuned
  tokens; `--success` must clear 4.5:1 both as text on white and as a fill under white text; the accent green
  (`--accent`) is graphic-only (dots, bars, rings) — never a text color (use `--success-text` / `--accent-ink`).
  *Source:* nepocorp report F3 (2026-09-22); enforcement test = card 20260922_35.
- **Placeholder/empty-value text stays readable.** It must read at ≥4.5:1, distinguishable from real data but never
  near-invisible grey.
  *Source:* sweep card 20260922_25 (2026-09-22).

## 3. Surfaces and overlays

- **One visible control recipe across the app.** Enabled native and house/UUI
  controls use the solid white surface, field radius and control border tokens;
  readonly and disabled surfaces keep their distinct neutral states. Primary
  actions use `--brand`; disabled actions are neutral and readable at full
  opacity. Form sections use the shared Panel; ordinary and polished dialogs
  share white chrome and quiet dividers without decorative corner accents.
  *Source:* 2026-10-01 operator rejection of the expense form/dialog screenshots,
  QA-AUDIT-UI-14/15; browser paint/state assertions and control-surface regression.
- **Editable phone records expose their full context.** Fee/person/invoice/amount
  and action fields reflow through the shared labelled record band. Horizontal
  panning that hides editable context does not qualify as a visual pass. Record
  labels and values wrap inside their cell; a desktop token nowrap must not make
  a phone label overlap the next fact. Every phone destination keeps its real
  screen name in the topbar when the body title is hidden.
  *Source:* 2026-10-01 operator rejection; QA-AUDIT-UI-12 reopened, UI-16/17.

- **Flat by contract.** Elevation never comes from shadows (`--sh-*: none` in the shell); hierarchy comes from the
  surface ladder and borders. A "looks unused" shadow token is intentional, not dead code.
  *Source:* nepocorp report (parity verified 2026-09-22).
- **Surface ladder placeholder — lands with card 20260922_33.** The calibrated minimum-contrast ladder for `--bg`,
  `--surface-2/3`, `--line*`, `--control-border`, `--ink-4` (the nepocorp F1 measured-ratio table) is ADOPTED as target
  law but NOT yet landed: card 20260922_33 (FullStack) re-calibrates `frontend/src/styles/tokens.css` and this section
  then carries the measured ratio table in its place. Until it lands: do not lighten any rung of the ramp without
  re-measuring; the ramp stays monotonic
  (`--surface < --surface-2 < --surface-3 < --border-1 < --line < --line-2 < --line-3`).
  *Source:* nepocorp report F1 (2026-09-22); implementation card 20260922_33.
- **Floating overlays are always `--surface` (white).** Dropdowns, popovers, and modals are never a canvas alias or
  inset tone — in a flat UI the white fill is their only elevation cue.
  *Source:* nepocorp report F4 (2026-09-22); audit/implementation card 20260922_36.
- **Editing affordances appear only where editing happens.** Hover affordances for EDITING (e.g. the copy affordance in
  the STT cell) exist on schedule-editing surfaces only; read-only views never grow them.
  *Source:* 2026-09-18 operator ruling (staging); card 20260918_3.
- **Search shells follow the control-surface law** — opaque surface token, no tint/canvas transparency; same
  control-height and focus rules as any control.
  *Source:* Director ruling 2026-09-26; QA cut #10 canvas-tint evidence; card 20260926_7.

## 4. Tables and data display

- **No-truncation doctrine.** Never clip a column value (`overflow: hidden` clipping is banned). Long text wraps by
  default (`overflow-wrap`); single-token values (codes, plates, tax codes, phones) instead EXPAND — `white-space:
  nowrap` with no clip, so the column sizes to content (composes with card 20260922_22's auto layout). A hover tooltip
  with the full text or a card layout is the fallback for values that cannot wrap without wrecking density — e.g. the
  2-line note preview (card 20260915_35 user ruling; full note in `title` + drawer). Horizontal scroll is reserved for
  token tables (card 20260922_23 pattern). `text-overflow: ellipsis` on data cells is banned outright; the only
  exception is an intentional short badge adjacent to `sr-only` text (card 20260922_37).
  *Source:* nepocorp report F5 (2026-09-22); default rule per data table + short-badge exception = card 20260922_37
  (swept 2026-09-22); fallback-clause reconciliation 2026-09-22 (same-day — the first wording contradicted the
  fallback sentence it lived next to).
- **Status/action columns keep a fixed width at every viewport.** ~150–170px at ALL widths, desktop included; one
  full-text action max per row; destructive actions are icon-only with `aria-label`.
  *Source:* 2026-09-18 operator ruling (CusShipmentRow rework); sweep card 20260922_21.
- **Sortable headers are legible and honest.** Sort hit area ≥24px (house target 32px), indicator icon ≥12px inline
  with the label (never dropped to a second line), explicit unsorted/asc/desc states; non-sortable columns show no
  indicator.
  *Source:* sweep card 20260922_26 (2026-09-22).
- **Numbers and units never join into one word.** Every number/unit pair keeps a visible gap ("71 người", not
  "71người"); fix belongs in the shared KPI primitive, not per page.
  *Source:* sweep card 20260922_28 (2026-09-22).

## 5. Density and layout

- **Compact density is the house standard.** 12px data density; 11px labels/supporting text; tight rows — a dense data
  workspace, not a marketing site. Desktop hit areas ≥24px (WCAG floor), house target 32px; mobile touch targets
  follow the same dense sizing — no 44px floor (owner ruling 29/11, Folio 10.209).
  *Source:* nepocorp report (parity verified 2026-09-22); hit-area numbers from card 20260922_26; 44px mobile floor
  abolished by the 2026-11-29 ruling below.
- **Mobile typography is the SAME data-dense scale — zoom-avoidance is not a design constraint (owner ruling
  2026-11-29, verbatim: "I don't fucking care about zoom, mobile design must be data dense 11px 12px").** Mobile
  labels/supporting text 11px, operational values and table actions 12px — identical to the desktop compact scale.
  The "editable mobile fields at 16px to avoid zoom" guidance is REJECTED: input/field text sizes follow the
  data-dense scale, never a zoom-avoidance floor. (Same-day later ruling, Folio 10.209: the 44×44 touch-HIT-AREA
  floor is abolished as well — no input-16px and no target-44px requirements remain anywhere; touch targets follow
  the dense sizing. KPI 16px desktop value fonts stay.)
  *Source:* owner interjection during the SS29 wave, 2026-11-29; 44×44 abolition = owner ruling 29/11 (Folio 10.209).
- **Entity-management pages follow the /suppliers table design.** Dense table as the list; forms lay out horizontally
  using available width — a form must never force vertical scrolling on a wide screen.
  *Source:* 2026-09-21 operator ruling.
- **Data-dense rows.** Prefer data-dense rows over spacious cards for list surfaces; the QA sweep confirms space-waste
  reads as unfinished to the operator.
  *Source:* operator review (intake "The UI waste lots of space — data-intensive design"); sweep set 20260922_20–23 (2026-09-22).
- **Filter bar: desktop = row-packing, dropdown tối đa ~320px, full-width chỉ dành cho search chính; mobile = stack 1 cột.**
  *Source:* 2026-09-24 Director systemic filter order (LAW).
- **No orphan grid cell — hide a column/row only while it is empty.** When the element that gave a grid column/row its purpose is retired, its placement (template + placement pins) retires with it; siblings in a row either collapse to content or match heights via stretch — a stretched card must gain real content (move a related control in, e.g. SIL-587/598 bulk-datetime-into-mode-band) or center it, never ship an empty frame or a white row. *Source:* orchestrator doctrine §10.8.2 (30/10) applied by tickets SIL-596/SIL-598 (id 696/698); enforcement pins in `ShipmentCreateWorkspace.onescreen.styles.test.ts` (dead-column pins asserted absent, mode stretch+center, bulk-in-mode-band slice).

## 6. Empty states

- **Empty states are informational, never tutorials.** No help/onboarding UI anywhere in the app — no tours, coach
  marks, or liveness-style gating surfaces. Product is for trained operators; empty states explain, they don't teach.
  *Source:* 2026-09-20 operator ruling; card 20260919_14 (help/onboarding removal).
- **Empty-state art routes through a resolver.** All empty-state illustrations come from one shared resolver with a
  small shared image set; no ad-hoc `empty-*.svg` art per page.
  *Source:* nepocorp report F8 (2026-09-22); implementation card 20260922_40 (resolver + image set pending).
- **Empty variants stay consistent.** The three empty variants (no-data / no-selection / no-results) render the same
  way everywhere.
  *Source:* card 20260920_41 (empty-state variants, 2026-09-20 intake).

## 7. Interaction

- **Pickers never auto-close.** Selecting an hour/minute/date applies the value and keeps the panel open; only the
  explicit Xong button (or Enter in exact entry / X / Escape) closes. New picker components wire the apply-to-close
  path.
  *Source:* 2026-09-16 operator ruling; card 20260916_1 (picker select no-auto-close).
- **One input per datum.** A stored-values dropdown + free-text box for the same datum merge into ONE searchable
  combobox that also accepts free-typed values.
  *Source:* 2026-09-16 operator ruling.
- **Enter commits the typed value.** In free-text-capable comboboxes, typed values commit on Enter (not silently lost
  to suggestion mismatch).
  *Source:* card 20260922_4 (2026-09-22, RAC combobox Enter-commit mechanics).
- **No front-end liveness gates.** The app never blocks the UI behind connection/session-check retry curtains;
  individual API calls fail on their own. ConnectionGate/AuthRecoveryGate were removed for this.
  *Source:* 2026-09-16 operator ruling (ConnectionGate/AuthRecoveryGate removed).

## 8. Copy and identifiers

- **No lecturing copy.** Long instructional helper text is removed on sight; users are trained operators.
  *Source:* 2026-09-16 operator ruling.
- **One term per concept, app-wide.** Status/verb families stay unified ("điều xe" family everywhere — "Chưa điều xe"
  is the UNASSIGNED label; do not re-split the verb family). New labels join the family.
  *Source:* 2026-09-18 operator ruling (landed 66869ce4).
- **Dropdown options show the short name only.** Long descriptions never render inside option rows (move to
  tooltips/secondary text).
  *Source:* 2026-09-17 operator ruling (customer complaint, ticketed).
- **Internal IDs never render in user-facing UI.** Database ids and id-derived codes ("#162", "SHP-2609-00182 = id
  182") never appear as visible text; display keys are the business identifiers — Số Bill/Booking first, then số tờ
  khai. Internal ids live only in URLs, DOM attributes, and API payloads.
  *Source:* 2026-09-19 operator ruling; cards 20260919_38, 20260919_39.
- **Port and place names are data, not code.** Port/place names live in CRUD data, never hard-coded in identifiers or
  UI logic; no backcompat shims — direct migration.
  *Source:* 2026-09-19 operator ruling, card 20260919_6.
- **Composed status/live-region copy renders as ONE text node.** An announcement built from a prefix plus a dynamic
  label ("Đang tải <label>…") must render the whole phrase as a single template-literal text node (or one child
  `<span>`), never adjacent JSX text children — node-boundary extraction (accessibility snapshots, live-region
  announcements, QA probes) trims each node and joins with no separator, gluing "Đang tải" and the label into
  "Đang tảikế hoạch…". *Source:* cards 051026230609 (/ops), 061026043646 (/accounting lanes + forwarder settlement);
  pin pattern: `extractedText` helper in `OpsQueryFeedback.test.tsx`.

## 9. Design process

- **The goal is elegant UI/UX.** Judge results as a designer (alignment, rhythm, hierarchy, density), propose and apply
  design changes without asking when they serve elegance, within the house language and these laws.
  *Source:* 2026-09-20 operator directive.
- **Reference before invention.** Search the tailkit + untitledui MCP catalogs and the internet (React Aria, NN/g,
  design systems) when a design call is uncertain; in-repo rulings and this book win over external references; the
  internet fills gaps, it does not override house rules. Primitive-looking dropdown styling = take from untitledui
  dropdown components.
  *Reference rule:* 2026-09-20 operator directive; untitledui-dropdown rule 2026-09-18.
- **d-* primitives are sanctioned house primitives.** daisyUI 5 is installed, wired via `tokens.css`
  (`@plugin "daisyui" prefix "d-"` + nepo theme), and adopted (19 files / 170 usages) — it stays. tailkit +
  untitledui catalogs remain the design REFERENCE and the source for new primitive patterns; a d-* → other-library
  rewrite is churn without user-visible value and is not wanted without a fresh operator directive. New primitive
  additions still follow reference-before-invention.
  *Source:* operator delegation 2026-09-23 ("if you think replace daisyUI … no need to ask me anymore" — lead
  ruling: sanction, documented here per card 20260922_39's resolution).
- **QA enforces the book.** No DEV_COMPLETED without embedded per-criterion screenshots; full-page state-matrix at
  1280/1440/1920/2560 per reachable state class; a screenshot contradicting the claim auto-fails the card; shared
  components re-sweep every hosting screen.
  *Source:* operator hard gate 2026-09-19/2026-09-20 (kanban-work skill, QA evidence section).
- **Driver-role surfaces verify mobile-first.** Driver-facing surfaces (my-trips and future driver flows) verify at
  mobile viewports first; desktop evidence is secondary for driver-facing roles.
  *Source:* 2026-09-24 Director ruling (LAW).

## 10. Parity conventions (shared with the sibling TransTing codebases)

Not laws — standing conventions already at parity, verified by the 2026-09-22 study
(`plans/reports/nepocorp-design-lessons-260922.md`):

| Convention | Note |
|---|---|
| `<Money>` component | All currency values; đồng unit rendered subtitle-sized |
| StatusStrip 3×20 | Every status display uses the 3×20px strip component, never full-height color fills |
| Flat shadows | `--sh-*: none` in the app shell — see §3 |
| Fonts | Be Vietnam Pro (UI text) + JetBrains Mono (numeric data, codes) self-hosted; mono is for data only, never Vietnamese prose |
| 12px data density | See §5 |

## 11. Anti-patterns (all banned, with the law that bans each)

| Don't | Do instead | Law |
|---|---|---|
| Pill buttons (`border-radius: 999px`) | Rectangle ~8px | §1 |
| Status/value rendered as pill bubble or rounded fill | Plain text (+ house color-dot) | §1 |
| Decorative icons in data cells | Icons on functional actions only | §1 |
| Same concept twice in one row; contradictory signals | One concept, one place | §1 |
| Generic "Thiếu dữ liệu" | Name the missing field | §1 |
| Success green on costs/payables/pending amounts | Green = completion/money received only | §2 |
| Near-invisible placeholder text (<4.5:1) | ≥4.5:1 readable muted ink | §2 |
| `--accent` as text color | `--success-text` / `--accent-ink` | §2 |
| `overflow: hidden` clipping column values | Wrap / tooltip / card layout | §4 |
| Truncation comment left in code | Wrap it, then delete the comment | §4 |
| Icon-only columns without labels/aria-label | One full-text action max; icon-only destructive with aria-label | §4 |
| Sort hit area <24px or dropped-to-second-line indicator | ≥24px (target 32px), icon inline, explicit states | §4 |
| "71người" | "71 người" | §4 |
| Vertical-scrolling forms on wide screens | Horizontal forms on the /suppliers pattern | §5 |
| Help/onboarding/tour surfaces | Informational empty states | §6 |
| Ad-hoc `empty-*.svg` per page | Shared resolver + shared image set | §6 |
| Auto-closing pickers | Apply stays open; Xong/Enter/Escape closes | §7 |
| Dropdown+free-text duplicates of one datum | One free-text-capable combobox | §7 |
| Connection/session liveness curtains | API calls fail individually | §7 |
| Lecturing helper text | None — trained operators | §8 |
| Raw DB ids as visible text | Business identifiers (Số Bill/Booking, số tờ khai) | §8 |
| Port names in code identifiers | Ports are CRUD data | §8 |
| Inventing UI patterns when unsure | tailkit/untitledui MCP + internet reference first | §9 |

## 12. Change log

| Date | Change |
|---|---|
| 2026-09-22 | Law book created (card 20260922_34, nepocorp F2). Seeded with every standing ruling 09-16 → 09-22. |
| 2026-09-22 | No-truncation sweep (card 20260922_37): table data cells wrap or expand, never clip; §4 short-badge exception clause made explicit; regression pin `table-no-truncation.styles.test.ts`. |
| 2026-09-22 | §4 reconciliation (same-day): the short-badge exception governs `text-overflow: ellipsis` specifically; the tooltip/card fallback (note preview, card 20260915_35) stands as written. |
| 2026-09-23 | §9: d-* (daisyUI 5) primitives sanctioned as house primitives — installed, themed, adopted; tailkit/untitledui remain design references. Card 20260922_39 resolution. |
| 2026-10-30 | §5: "No orphan grid cell" law (SIL-596/SIL-598 id 696/698, orchestrator doctrine §10.8.2) — placement retires with its tenant; no empty frames/white rows; enforcement pins in the shipment-create onescreen styles test. |
| 2026-10-30 | §1 + layout: two same-day rulings from the SIL-708 lane (owner messages 30/10). (1) **Data tables render EDGE-TO-EDGE** — the data-table rail runs full width to both screen edges, not squeezed into the shell gutter; implemented for the /dispatch master-plan rail (`master-plan-grid__wrapper` bleeds `var(--app-body-pad-x)` per side and caps the board at 1920px centered on ultra-wide, deepseek consult 30/10: bleed the rail only — controls keep the reading spine; sticky thead stays pinned inside the bounded pane, MP-RD-03 intact; drive-verified at 1440). The sibling /dispatch-detail board is explicitly NOT yet converted — needs its own lane. (2) **The /dispatch cargo-cell LCL flag is a chip** (QA ticket id 708): supersedes SIL-589's text-only voice for THIS flag — it now rides the sanctioned `--chip-*` recipe (open tone), shared by the phone card's Loại token; the §1 data-cells text law stands everywhere else. Pins: `MasterPlanGrid.lcl-display.test.tsx` (chip element + CSS recipe), driver `qa/scripts/ui-sil708-le-chip-verify-20261030.mjs`. |
| 2026-09-24 | §1 shared text+dot contract (card 20260924_21, BATCH A pill-badge purge): the shared `Badge` in `frontend/src/components/shared/` now renders plain text + a single house color-dot via the new `StatusText` component and the `--status-text-*` token triad. NO pill bubble, NO rounded background fill, NO border. The legacy `<Badge variant="…">` API is preserved (delegates) so all three existing callers pick up the new treatment without per-page edits — the purge happens at the SHARED layer. Per-page pill code is not modified in this batch. Pin: `frontend/src/components/shared/StatusText.test.tsx`. |
| 2026-09-24 | §3 flat-surface chief ruling (card 20260924_6): "Bề mặt phẳng: KHÔNG 3D, KHÔNG box-shadow (Chief 24/09)" — visual confirmation on mobile ShipmentsPage (~390px) where toolbar / summary had shadows/3D that obscured the 1-column stack. Mobile filter surfaces now collapse to a one-column stack at ≤480px (label above control, full-width controls, 44px touch floor) via `frontend/src/components/ListFilterBar.css`; the summary rail at ≤480px drops to a 2×2 grid with the XLSX button on its own full-width row (`frontend/src/pages/ShipmentsPage.css`). `frontend/src/styles/utilities.css` adds a global `.sr-only` utility so the PageHeader H1 stops colliding with the breadcrumb title. Focus-visible outlines remain the only sanctioned elevation cue on form fields. Authority: card 20260924_6 (agy), report `plans/reports/c12-agy-card6-mobile-ui.md`. |
| 2026-09-26 | §5 enforcement sweep (case QA-2026-09-26-03, user order "polish UI UX for all mobile device sizes"): all-route × all-width browser sweep (`frontend/mobile-ux-sweep.mjs`) fixed — hamburger 32→44×44 (52 routes); page-CSS button floors 30/40px → shared `#root .btn` ID-scoped guard in phone/`pointer:coarse`/tablet bands (contract: height belongs to the shared primitive); `/profit` `.workflow-profitability__controls .btn` 30px dead rule removed; UUI combobox input 16px strip → full-field tap surface (root `padding-block:0` + input `height:100%` on touch — tapping anywhere now focuses and types; previously opened the list without focus); `.expense-add-btn` 32→44 on phone; unstyled `<small>` 9.6/8.8px → 11px caption token (`/recoverable-costs`); finance chart `tr₫` unit 9→11px; collapsed sidebar rail items 39→47px on coarse pointers only (1024 iPad landscape). Later-law note: 09-22 §5 (44px) supersedes ticket 6770b9cb (09-10, 30/32px phone scale). Pins: `frontend/src/styles/mobile-touch-floor.styles.test.ts` (8 cases). |
| 2026-09-27 | §8 business-identifier rule enforced on the driver task screen (case QA-2026-09-27-01, card `20260927_1`): the `/my-trips/:id` header titled the trip with the internal shipment code (`SHP-YYMM-NNNNN`) — it now titles with the carrier document number (Số Bill on IMPORT / Số Booking on EXPORT), direction-first, falling back to factory → route → "Lệnh vận chuyển"; the internal code is never a fallback. §8 density: the `Chứng từ giao hàng` completion card dropped its 2-line instruction + 2-row bullet list for a section-scale title and one `·`-separated missing-documents line (`role="list"`), 128px → 56px at 390px; the instruction paragraph survives only in the closed state. §5 bottom-fill ruling (new): a fixed tab bar pinned to a shorter layout viewport than the visible one (mobile browser / in-app WebView retaining a bottom toolbar strip) MUST paint its own `--surface` band past the layout-viewport bottom edge (`.bottom-nav::after`, plus the root canvas via `html:has(body .app.is-driver)`), and sticky bars stacked ABOVE the tab bar MUST NOT re-add `env(safe-area-inset-bottom)` — the tab bar already reserves it. |
| 2026-09-27 | §Controls: KHÔNG hiển thị text phím tắt (⌘K, Cmd+K...) trong bất kỳ control nào (CHIEF 27/09). Phím tắt vẫn hoạt động nhưng là vô hình — badge/kbd trong input, select, combobox, search shell bị loại bỏ ở tầng render (input.tsx, combobox.tsx, tag-select.tsx, ListFilterBar). Pin: các suite base-component không khẳng định bất kỳ nút phím tắt nào được hiển thị. |

| 2026-09-27 | **All-device-size continuation** (operator principle: "elegant visual UI in all device sizes" resolves conflicts): the record card was extended to the TABLET band — labels ride the value line with the SHORT sentence-case name range-wide (tablet previously kept the uppercase long-form label while the phone had the short one: two label voices on one product), the schedule block and the direction chip inline, and the dispatch-decision + notes cells PAIR in the two columns instead of each owning a full-width row whose content filled ~30% (a 742px row with 30% content reads as a hole). Measured at 768px: container card 357px → 226px, master-plan lô card 430px → 286px. Verified at 390/768/1024/1440 that thead/table mode is untouched above the record breakpoint (evidence `qa/matrix/`, `qa/matrix-sweep/`). Also: master-plan placeholders now name their field (`Chưa có cont` for an empty port group or cargo summary, was a bare `—`); `/config/fuel-price-periods` gates the accountant quotation-approval inbox by role so CUS no longer fires a request Casbin refuses (403 gone, pinned by test); `/accounting/invoice-tracking` gained the house phone record-card mode (13 columns → labelled cards with `data-label`, token rail kept above the breakpoint). |
| 2026-09-27 | §1/§4/§5/§6/§8 four-role sweep (user order "go through all pages of these roles (chungtu, dieuvan, laixe, ops) and visually check and fix"; instrument `frontend/role-ui-sweep.mjs` + `role-ui-sweep-report.mjs`, evidence `qa/role-sweep*/`, `qa/final-sweep/`, 48 captures at 390 + 1440). **Dispatch phone records rebuilt**: the phone card printed up to nine uppercase label rows of its own (one card = 469px at 390px); the label now rides the record line it names via a new `data-label-short` attribute (sentence case, 11px, `·`-separated values) and empty placeholder lines collapse (`data-empty`), so a container card is 371px and a master-plan lô card 242px (was 370). The dispatch-detail phone header became two deterministic cells ([title \| presets] / [range \| + Gán xe]) plus a 2-track facet grid whose last row holds Bộ lọc/Xóa lọc, replacing four stacked bands with two controls alone on near-empty rows (296px → 96px header). **Shared fixes**: `DateRangePopover` trigger is content-sized (`max-content`, floor 220) — a fixed 220px ellipsized the trigger's OWN `DD/MM/YYYY - DD/MM/YYYY` value on /shipments, /shipments-debit and /accounting/invoice-tracking at both widths; `ListFilterBar` phone band stacks a pair that holds a date RANGE; `.btn--danger-outline` (referenced by the dispatch catalogs but never defined) is now defined; every rendered ⌘K/kbd badge deleted (ShipmentsPage, CustomersPage, RoutesConfigPage, CatalogTableShell + the dead `shortcut` prop/CSS) per the 27/09 no-shortcut-text ruling; catalog search wrapper stretches full width on phones; `.ops-wallet__empty` stays a real table cell (its `display:block` confined the desktop empty message to column 1). **Copy/data**: missing values name their field on the OPS pages and fuel-price register; CUS direction badge no longer renders an empty pill; forwarder empty states stopped instructing; driver phone topbar keeps the notification bell (`.topbar__actions` could shrink to 0 width) and driver screens show a title again; notification messages strip the internal `TRP-…` code via the shared `lib/notificationText` helper. Residual findings reported, not fixed: `/config/fuel-price-periods` calls `/api/quotations/fuel-approvals` which 403s for CUS (role/casbin mismatch); `/accounting/invoice-tracking` keeps the 13-column token table with its horizontal rail (permitted by §4). |
| 2026-09-27 | **Global button group** (operator ruling: "this is our existing working button group and I like it, please use this consistently globally"). The fleet-vehicle status group (`Tất cả 45` · `Hoạt động 44` · `Bảo trì / Ngưng 1`) is THE segmented-control look, and `design-system/Tabs variant="boxed"` is its single implementation: hairline container on `--surface-2`, 2px inset, flat white active pill (1px `--line-2` outline, **no shadow** — flat-surface law), **plain tone-coloured count numerals** (`countTone: 'accent' | 'warning' | 'info'`, no count pills, tabular numerals), 12px/600 labels, 6px cell radius, 2px gap, 44px floor under `(pointer: coarse), (max-width: 767px)`. Converted in this ruling: the dispatch date scope (`Hôm nay/Hôm sau/Tất cả`, was a bespoke UUI-button grid) and every hand-rolled `role="tab"` group in `FleetVehiclesView`, `FleetDriversView`, `CustomersPage`, `PayableListPage`, `DebtDetailPage`, `PeriodFilter`, `RoleWorkInbox`. One-off group CSS is deleted, not aliased; a page may size the group (phone type scale) but never restyle its shape. Locked by `frontend/design-lock/expectations/dispatch.mjs` (`date-scope-is-the-shared-group`, `no-bespoke-segment`) and the CSS pins in `DetailedPlanGrid.date-pair.verify.styles.test.ts` / `Tabs.styles.test.ts`. |
| 2026-09-27 | **Driver phone chrome is compact** (operator report with two screenshots: the topbar stacked identity / plate / month navigator on three rows — "move the date to compact size and to header, why two rows here"; the trip-detail completion bar read as an oversized slab — "too big … make it subtle"). (1) `frontend/src/components/layout/topbar.css` ≤640 driver band: the month navigator no longer takes a full-width row under the greeting — identity · date chip · bell share ONE row (wrap kept only as the ≤340px fallback) and the chip drops its period range in that band, staying in the trigger's `aria-label` and returning at ≥641px. Measured 390px: header 110px → 57px, driver name not ellipsised. (2) `frontend/src/pages/DriverTripDetailPage.css`: `.driver-task-complete-sticky__btn` returns to the shared control geometry (`--control-h` 44px, `--radius-field` 8px, weight 600, gap 6 — no raised 48px cabin size on a navigation affordance) and its disabled face is a quiet `--surface-3` / `--ink-2` placeholder at full opacity instead of the ink fill at 55% opacity (the grey slab); the live count renders at the 11px caption token. Holding instrument: `testplan/qa/scripts/ui-driver-chrome-20260927.mjs` (TC-DRIVER-CHROME-01..03, 390 + 768, evidence `testplan/qa/evidence/*_driver-chrome/`); spec `testplan/cycles/2026-09/2026-09-27_driver-chrome-compact.md`. |
| 2026-09-27 | **From/to dates are two independent fields — no date-range picker** (CHIEF ruling, two screenshots at ~1187px: "choose from and to separately instead of one long control", then "I dont want daterangepicker" + "I want seprate control for from date and to date, I dont want to merge"). The shared `DateRangePopover` (one dual-calendar trigger, later split into two halves sharing one popover) is DELETED; `design-system/forms/DateRangeFields.tsx` is the one implementation: two `BufferedUuiDateInput` single-date fields in a transparent 2-track grid, each with its own one-month calendar, order enforced by `min`/`max` between the two (a typed or picked out-of-order date is refused — no clamp code needed). Quick ranges are no longer hidden in a popover: `DateRangePresets` renders them as the shared boxed segmented group beside the fields. Migrated: /shipments, /shipments-detail, /shipments-debit, /accounting/invoice-tracking, /dispatch (master-plan toolbar + drawer), /dispatch-detail. Pins: `components/filter-grid-rebuild.styles.test.ts`, `features/dispatch/*/…date-pair.verify.styles.test.ts`, page suites. |
| 2026-09-27 | **One filter-bar layout at every width — the declared tablet band is retired** (CHIEF, two screenshots at ~1187px: "this page and many other page having similar problem where the controls are layout poorly … if layout efficiently I just need 2 rows instead currently 4 rows" + "check all filers control section of all pages to ensure proper visual display and layout" + "need to ensure look properly layout in all device size"). `.filter-bar` (`components/FilterBar.css`) is now THE bar layout: `display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr))` — the column count is MEASURED from the bar's own width, never declared per breakpoint; equal tracks are what make a wrapped row line up (content-sized tracks gave one row a 198px and a 253px select). The `768-1279px ⇒ exactly 2 columns` band that forced the 8-control Chi tiết lô hàng bar into FOUR rows is deleted; only the phone stack (`<768px`, one column) remains a band. Two structurally wide families own two tracks: the from/to date group and the shared segmented group (`.ds-tabs`). The flex spacer is retired (`display: none`; the item after it pins to the row end via `grid-column: auto / -1`). Every filter surface in the app carries `.filter-bar` and keeps only its own sizes: /shipments Row 2 now rides the shared `ListFilterBar` (its bespoke toolbar + search shell CSS deleted), plus /shipments-detail, /shipments-debit, /accounting/invoice-tracking, /expense-list, /debt-list, /penalty log, /phoi-phieu-control, /deposit-refund-tracker, expense accounting + reconciliation history, shipment-finance panel, /portal statement. Measured at 390/768/1024/1187/1440 (instrument `testplan/qa/scripts/ui-filter-layout-sweep-20260927.mjs`): the detail bar 4 rows → 2 rows at ≥1024, 3 at 768; 0 clipped controls, 0 overflow. Pins: `components/filter-grid-rebuild.styles.test.ts`. |
| 2026-09-27 | **The filter strip is ONE wrapping flex line in one card — the grid above is retired** (CHIEF, four reports the same day on /shipments: "too many fucking rows", "some control the value very short but why the fuck it does take full row? the width of control should relative to value it holds", "why the dropdown jump around not right below where I clicked", "our goal is trying to keep this 2 rows max"). `.filter-bar` (`components/FilterBar.css`) is `display:flex; flex-wrap:wrap; gap:12px 16px` inside ONE `--surface` card: the criteria every list shares stay INLINE (search · Từ/Đến · quick-range chips · `Bộ lọc` · reset) and every other criterion lives in the ONE `components/FilterDropdown` dialog, which renders its children inline whenever the bar holds 2 rows — the fold is MEASURED from the rendered lines, never declared at a breakpoint (`components/filter-bar-mode.ts`, `RETRY_SLACK` hysteresis so it cannot flap). Controls are as wide as the value they hold via a descendant `width:auto` reset no page wrapper can out-specify; the ≤767 card-strip and width re-assertions are deleted. Locks: `design-lock/expectations/filters.mjs` (`rows` ≤2 at 594/768/1024/1187/1440, `maxWidth` pair 348 / trigger 180 / plan 320 / presets 340). Measured at 594-1440: 2 rows, 0 clipped controls, 0 overflow. |
| 2026-09-27 | **The filter card spans the same width as the tab row above it** (CHIEF screenshot, 4 words: "misalinment where tab row longer than row below"). The ≤767 band stripped the bar of its card and inset it 12px (`margin: 0 12px 12px`, `border: 0`, `background: transparent`), so a 704px /shipments drew a 681px tab row over a 657px bar. Those five declarations are DELETED — the card is the bar's chrome at every width, so its outer box always matches the tab group. Same ruling: the `Từ`/`Đến` cue becomes `sr-only` below 768px (accessible name kept), which drops the pair from 2×149px to 2×125px and is what lets `search + date pair + Bộ lọc` share ONE line at a 704px bar — 3 rows → 2. |
| 2026-09-27 | **One control ceiling app-wide: text 11-12px, component ≤40px** (CHIEF, /shipments screenshot: "componentsize too oversize comparet to text, we should keep this global rule, text 11px 12px component size max 40px"). `styles/tokens.css` gains `--control-max-h: 40px` and the touch floor IS that ceiling (`--control-touch-h: var(--control-max-h)` — a coarse pointer inflated the 30px filter fields to 44px around 12px text; measured before: search, both date fields, the `Bộ lọc` trigger and the quick-range chips all 44px, after: all 40px). `[data-control-size='xl']` and `--control-h` resolve through the token, so every `var(--control-touch-h)` consumer inherits the cap without an edit. The `tapFloor` design-lock default follows the ruling (40px, was 44 — pass `min: 44` where a surface genuinely needs the old floor). Locks: `design-lock/expectations/filters.mjs` (`tapFloor min 40` at 390 + 594, `minFont` 11). |
| 2026-09-27 | **The `Bộ lọc` dialog holds two rows and the ranges fold in as a dropdown** (CHIEF, dialog screenshot + the wrapped chips group: "please use dropdown here instead of [the wrapped chips]", "we can increse width of dialog so that all filters and buttons fit 2 rows, instead of 3", "the height of component ke hoach dropdown too high, please reduce to be same as other dropdown"). (1) `design-system/forms/DateRangeFields.tsx` gains `DateRangePresetSelect` — the SAME `presets` array as `DateRangePresets`, rendered as one content-sized dropdown (`Ngày: Hôm nay` … `Tất cả`) for the dialog; the chips stay in the bar, so there is exactly one implementation of the ranges per container and no second preset list. (2) `components/FilterDropdown.css` panel is `min(520px, calc(100vw - 24px))` (was a flat 320px) and the folded ranges are a `flex: 0 0 auto` item on the same line as the criteria, not a `flex: 1 1 100%` block — measured 500px viewport: row 1 `[Ngày][Xuất/Nhập][Loại]`, row 2 `[Kế hoạch][Đặt lại][Áp dụng]`; 594px: the ranges stay in the bar and the dialog is still two rows. (3) The dialog's footer/hint row is deleted — `Đặt lại`/`Áp dụng` are `.filter-dropdown__actions` inside the body (`margin-left:auto`), and every criterion in a filter context is forced to ONE height (`:is(.filter-bar, .filter-dropdown__body) .searchable-select__trigger`, `--filter-control-h`) so `SearchableSelect`'s phone band can no longer out-height its siblings. Held by `components/FilterDropdown.test.tsx` and `design-lock/expectations/filters.mjs` (`rows ≤2`, `matchHeight`, `maxWidth .filter-dropdown__trigger ≤180`). |
| 2026-09-27 | **Every filter control plane in the app is the ONE strip** (operator: "apply the philosphy implement UI change to all pages filters control plane" + "also redesign this to make it data dense card"). The 46 renderers of `ListFilterBar` now include every surface that still hand-rolled a toolbar: the dispatch catalogs (via `CatalogTableShell`), the detailed-plan header + Drawer, the trips filter card, users/audit/ops-orders/salary, the payables family, the config catalogue shell (`CrudTable` — 17 pages in one edit), `/config`, `/customers`, the transport register, fuel-evidence, recoverable costs, the profitability panel, `/config/routes`, the shipment-finance panel and the shared `PeriodFilter`. A page may only size a control inside the family caps; secondary criteria live in the `Bộ lọc` dialog; a status/scope/role segment is `Tabs variant="boxed"` and — new — a boxed group placed in a bar takes the strip's own control height (`.filter-bar .ds-tabs__btn`), since a bar child otherwise stood 36px beside 30px siblings. Dead with it: `.fwd-filter-chip*`, the `Toolbar` pill row, `WorkboardFilters` + `.list-filter-bar__pair`, the `.filter-tabs`/`.pill-row` band, and the duplicated desktop/phone selects on the admin + forwarder pages. Same ruling, the **record card**: at ≤999px the CUS shipment card is a two-column FACT grid — only the identity cell spans both columns, the section label rides the first value's line (`data-cell-short` prints the short form), a cell whose facts are all placeholders collapses them onto one line (`data-facts="inline"`, ` · `-separated) and cargo nothing is known about is named once ("Chưa có hàng hóa") instead of "— · — kg". Measured: 500px card 375 → 203px, 768px 379 → 263px for the same information (locks `shipments/{phone,tablet}/record-card-density`). |
| 2026-09-27 | **The shared record-table card is data dense too** (operator, screenshot of `/config/fuel-price-periods`: "redesign this to fit data dense UI philosophy"). `styles/record-table.css`'s container-≤1100px band printed every fact as a label line ABOVE its value, so a four-fact catalogue card was 230px tall for four short facts and half of each card was dead space. The label is an inline caption now (`td::before { display: inline }`, 11px uppercase muted) and the cell rhythm is `5px 12px`, so a fact costs one line instead of two — measured `/config/fuel-price-periods` 230 → **117px** at 1147 and 768, 138 → 118px at 390, `/config/ports` 125px, with the role sweep clean at every route × 390/1440 (0 overflow, 0 clipped, 0 sub-11px, 0 console errors). Locks `config/fuel-price-periods/{w1147,w768}/card-density` + `no-clipped-text` and `config/ports/w1147/card-density`. |
| 2026-10-03 | **The structure ratchet runs as `frontend/scripts/check-structure.mjs`** (card 20261003_308): the pre-commit guard pass executes the plain-node script instead of booting a vitest suite (the suite boot held the git index lock ~11s per commit on this volume — the source of both 03-10 stale-lock incidents). The four checks are unchanged (LOC ratchet, dead baselines, untitled-ui manifest parity, local date-formatter law); `src/tests/structure.guard.test.ts` is retired and every doc reference now names the script. |
| 2026-09-28 | **Both paid UI catalogs are mandatory for a UI/UX problem, and their roles are pinned.** The "reference before invention" rule of §9 now has a named discovery step: the **Untitled UI PRO** MCP (`search_components` → `get_component`/`get_component_bundle` → the returned `pnpm uui:add:*`) is the component **source** — its returned command is the pinned install path, and `frontend/src/components/untitled-ui/installed.json` (enforced by `structure.guard.test.ts`) is the do-not-overwrite record. The **Tailkit** MCP is a **pattern reference only**: its app components are built on a `secondary-{50..900}` ramp plus `@headlessui/react` and Heroicons `hi-*` classes that this project does not have, so it is retokenized, never pasted — checklist in `frontend/docs/tailkit-ui.md`. Routing is enforced in `AGENTS.md` (mandatory tool routing + a design-provenance rule on the UI verification contract): a UI decision names the catalog and component id it consulted, or states why a house primitive was the right answer. The Untitled theme re-colouring and the `components.json` v8 pin are now `pnpm check:brand` failures, so an upstream theme re-fetch cannot silently revert the brand. |
| 2026-09-29 | **One page heading, sentence case — and never a second name welded onto it** (CHIEF report with two screenshots of the Kế toán section; `/accounting/chot-debit` titled itself *"Kế toán chốt debit — KẾ HOẠCH ĐIỀU ĐỘNG TỔNG HỢP"*, its board caption repeated *"KẾ HOẠCH ĐIỀU ĐỘNG TỔNG HỢP — thu/trả theo lô (cước vận chuyển)"*, and a second heading shouted *"TỔNG HỢP CÔNG NỢ KHÁCH HÀNG"*): the H1 is the SCREEN's name — the thing the sidebar already calls it — so it is ONE name, sentence case, with no separator joining a second one and no ALL-CAPS run. The document a board renders is the BOARD's identity: it belongs in the board's own `<h2>`/`<caption>`, where the period and the row count can sit beside it. A detail page composing `<record> — <value>` at runtime is a different thing (its suffix is a business identifier), which is why the guard reads literal `title=` values only. The same case rule governs every literal `<h1|h2|h3>` and every VISIBLE `<caption>`: a caption is `sr-only` when it only restates the page name; otherwise it carries what the table ADDS. Pin: `frontend/src/components/page-heading-law.test.ts` (app-wide source scan; measured before landing — 2 offending titles and 3 offending headings app-wide, all in this section). |
| 2026-09-29 | **A board too wide for the canvas scrolls ON PURPOSE** (same report: the /accounting/chot-debit board was a 2640px `table-layout: fixed` wall whose explicit colgroup shares were the only thing holding it together, and half of it lived off screen; /accounting/phoi-phieu squeezed 11 columns into ~57px needles instead): a money matrix wider than the ~1150px operational canvas gets (1) an explicit scroll box with a `--border-1` hairline, (2) a per-column `min-width` so the header wraps inside its own cell and the TABLE grows instead of the columns collapsing, (3) a STICKY identity pair (the board's axis + the row's identity) at `z-index: var(--z-base)` so it stays under the sticky header band while painting above the columns that scroll under it, and (4) a touch-only scroll cue (the card 20260924_9 `/shipments-debit` pattern). A `nowrap` HEADER is the defect that starves the data columns — the amount never wraps, its header always does. Pin: `frontend/src/pages/accounting/AccountingDebitClosePage.css`. |
| 2026-09-29 | **A column with no value is not a column — and absence is not data** (same report; the board opened with four money columns whose every cell read "Thiếu cước thu"): card `20260928_193`'s `autoHideWhenEmpty` default is applied to the value behind the cell, not to the cell's text. A breakdown column hidden while every rendered row is *missing* that field returns by itself the moment one row carries a number, and an explicit choice in the column picker always wins. The board's totals, identity and action columns never take part — they are the board's decision surface. Pin: `frontend/src/pages/accounting/AccountingDebitClosePage.test.tsx` ("a breakdown column with no value anywhere stays out of the board, and returns with data"). |
| 2026-09-29 | **Bulk actions belong to the selection** (same report; the board carried two always-visible buttons reading "(0 dòng)" and "(0)" — dead controls that taught the operator nothing): an action that needs a selection appears WITH the selection, and the strip that appears states how many rows it covers. The bar keeps exactly one primary action plus the batch actions that act on the FILTER (e.g. "Xác nhận đối soát (N)"), the selection-scoped actions ride a strip under the bar, and "select all" states its scope in its own label ("Chọn tất cả N lô đủ điều kiện" — the rows the filter is showing, never the whole result set). Pin: `frontend/src/pages/accounting/AccountingDebitClosePage.tsx`. |
| 2026-09-29 | **Filter plane and primitives: the Kế toán section converges** (same report; the section was named the worst offender in `docs/design-system/03-data-display-and-feedback.md`): `/accounting/chot-debit` moved its hand-rolled filter flex row and `<details>` checkbox dropdown onto the ONE `ListFilterBar` (dates = the shared `DateRangeFields`, facets = shared `SearchableMultiSelect` inside the one `Bộ lọc` dialog, columns = the shared `ColumnPicker`); its `tt-table` 2640px board became a page-scoped scroll box over the shared table typography; `/accounting/expenses` stopped printing its own `<h1>` + back link for the `PageHeader` primitive and the app-wide term (`Chi phí phát sinh`); the dead `DebitFilterDropdown` was deleted once its only consumer went. Nothing here is a new primitive — every substitution is an existing one. |
| 2026-09-29 | **Two shared table defects the Kế toán sweep surfaced, fixed at the primitive** (the sweep's own evidence, not a new operator ruling — recorded here because each one had already been patched page-locally three times, which is the divergence §"rule of one answer" exists to stop): (1) **a header label is never chopped mid-word.** `record-table thead th` declared `overflow-wrap: anywhere`, so a narrow column's min-content was one CHARACTER and shredded its label ("CONTAINER" → CONTAINE + R, the defect QA filed as card 20260922_54; `/accounting/deposit-tracker`'s `STT` rendered over two lines). `.ppc-board`, `.shipment-debit-table` and `.invoice-tracking-table` each carried their own copy of the fix. Both the shared base and the global `:where(table thead th)` now declare `overflow-wrap: normal; word-break: keep-all` — law §4's "single-token values EXPAND" applied to the head, so the COLUMN sizes to the label. (2) **supporting text inside a data cell floors at 11px.** A `<small>` beside 12px data renders at the browser's 0.8em default (9.6px, §5 wants 11px for supporting text, and `role-ui-sweep.mjs` counts sub-11px as a defect); the global table base now floors it at `--ops-table-meta-size`. Pins: `src/styles/table-no-truncation.styles.test.ts` (the header rule), `src/styles/operational-table-typography.test.ts` (the `<small>` floor). Measured after: 0 chopped headers and 0 sub-11px text across the 18 routes swept at 1440, and `pnpm design:drift` FELL (rawShadow 61→59, rawZIndex 81→80, untokenizedTransition 133→132). |
| 2026-09-30 | **The phone's screen name lives in the topbar — one title, and the page keeps the accessible one** (operator, two phone screenshots side by side: `/shipments` printed "Tổng quan lô hàng" in its own header row while `/shipments-detail` printed the same words in the topbar; the request was to make them match). `/shipments` is the only page that had inverted the split: it owned a *visible* `<h1>` AND suppressed the topbar's fallback via `lib/page-heading-policy.ts` + `.app--page-own-heading`, so the phone showed a bespoke header row where every other route shows the shell title. That page now takes the same treatment `PageHeader` gives every other screen — at ≤640px `.shipments-control__title` is sr-only (in the a11y tree, out of the visual flow) and the topbar's "Đang xem" block is the visible title at EVERY width. The policy module, its test, the `Layout.tsx` class and the responsive rule are DELETED: with no page owning a visible phone heading there is nothing left to suppress, and the exact-match path list was the mechanism's whole risk (a prefix would have stripped the title off `/shipments/new`, `-detail`, `-debit`, `/:id`). The `<h1>` is not deleted above 640px — desktop keeps the page's own title beside the tabs, as before. Pin: `src/pages/ShipmentsPage.test.tsx` (the ≤640px sr-only rule + no `app--page-own-heading` in `responsive.css`). Measured: 390px title height 1px (sr-only) with the topbar title visible; 768/1440px unchanged; 0 horizontal overflow at all three. |
| 2026-09-30 | **A selected row wears the shared neutral-ink edge — the four sheets that still drew an accent rail are conformed** (surfaced by `pnpm check:ui` refusing the build on `border-left: 3px solid var(--accent)`; the same violation also hid in `border-inline-start`, which the checker cannot see). §"Row selection — a row is the control" (card `20260929_207`) already settled this: the edge is `box-shadow: inset 3px 0 0 var(--ink)` over `var(--surface)`, NEVER a brand tint and never an accent-filled row — the exact recipe `styles/record-table.css:118-122` ships. `AccountingWorkspacePage.css`, `CustomersPage.css`, `PhoiPhieuControlPage.css` and `ExpenseAccounting.css` now carry that recipe rather than a fourth variant. Two shapes, not one: three sheets take the base form verbatim on the `<tr>`, while the customers grid paints its zebra on the CELLS, so a row-level background would be hidden under them — its surface therefore rides the cells too (specificity 0,4,3 against the 0,3,3 zebra, later in the sheet, no `!important`). The two tests that pinned the superseded accent recipe — and one that forbade any shadow on the phôi phiếu file — were re-pinned to the contract, and that file's flat-sheet ratchet was narrowed to what it means: comments are stripped, the sanctioned ink edge is subtracted, gradients/3D/drop shadows still fail, and a SECOND assertion pins that every remaining `box-shadow` in the declared sheet IS that edge. The callout rail on `.expense-accounting-notice` is a notice, not a selection state, and is left alone. Pin: `src/styles/selection-state-contract.styles.test.ts` (the four rules + no `border-left: <2-6>px solid` per sheet). |
| 2026-10-03 | **§5 mechanism revision — the phone tab bar returns to the fixed layer, the proven sibling pattern** (card `20260927_149`, user evidence: payroll and nepocorp render band-free on the owner's real iPhone; both pin the bar `position: fixed; bottom: 0` with the home-indicator strip painted INSIDE the bar's own opaque box). The interim in-flow bar (f902c3e0 driver, e4d9a6c portal) depended on iOS dvh reflow — the one half a desktop CDP can never verify (visual viewport ≠ layout viewport), which is why the card sat blocked on a device re-test. A fixed bar cannot leave uncovered space below itself at any viewport state: its bottom edge is the viewport bottom and its `env(safe-area-inset-bottom)` padding paints the strip. The law's obligations are unchanged, only the mechanism: (1) the bar's own opaque `--surface` box covers through the physical bottom (the `::after` band and the in-flow column are both retired; the root-canvas paints `html:has(body .app.is-driver)` stay as over-scroll defense in depth); (2) the scrolling content pays the bar's height ONCE as bottom clearance derived from the shared `--bottom-nav-h` token (`calc(var(--bottom-nav-h) + 16px)` driver `.app-body`, `calc(77px + env(...))` portal `.customer-shell__content`) — the old blanket 92px main-column reserve stays dead; (3) sticky bars stacked ABOVE the tab bar still MUST NOT re-add `env(safe-area-inset-bottom)` at ≤1023px. Pin: `src/components/layout/bottom-nav.styles.test.ts` (fixed + bottom 0 + inset padding + clearance token + portal conformance). Measured at 390×844 CDP: gap below nav 0 on `/my-trips`, `/my-earnings`, `/portal/shipments`; forced 2000px overflow parks last content above the bar on both shells; 768 identical; 1440 untouched (bar hidden, clearance 0). |


| 2026-10-08 | **Số và đơn vị không bao giờ dính nhau — kể cả trong accessible name** (lớp lỗi lặp 3 lần: badge e-POD '1tệp' card 071026212510, tab đếm 'Tất cả6' card 20261008_5, 19 nhãn đếm JSX-split quét trong card 071026212510): (1) nhãn đếm render MỘT text node `${n} ${đơn vị}` với khoảng trắng U+0020 — không ghép JSX `{expr} unit` trong flex container (space bị anonymous flex item nuốt); (2) accessible name của control mang count đọc '<nhãn> <số>' có khoảng trắng trong khi hiển thị thị giác giữ nguyên quy ước (Tabs dùng aria-label); (3) số và ký hiệu % là MỘT khối nowrap không tách dòng giữa chữ số và dấu % (NumericUnit, card 071026141600). Component mới có nhãn đếm BẮT BUỘC kèm pin test cho 3 hành vi trên. |

### 2026-10-01 — Phone accounting records remain inside the screen

The owner rejects accounting values that sit off-screen on a phone. At <=640px, wide debit and phôi ledgers use the shared `LedgerRecordList` over house `Panel`: Bill/Booking and customer, primary totals and status stay visible; remaining source facts expand under Chi tiết without horizontal scrolling. An explicit checkbox owns selection, while disclosure and nested actions preserve it. Twenty-record pagination reaches every record and filtering resets the page. Tablet/desktop keep the existing matrix and keyboard selection. Reuse the existing column renderers; do not create another amount calculation or hide facts to fit. This current ruling overrides earlier phone money-matrix scroll allowances for these boards.

The shared topbar keeps current-page context on every non-driver route. The obsolete dispatch-detail suppression is removed because phone page headings are accessible but visually hidden.

### 2026-10-01 — Compact labelled records and short numeric editors

The owner rejected five-fact phone quotation records whose labels occupied five extra lines, and coefficient fields spanning the full data track. `LedgerRecordList` now uses one shared label/value row grid with compact house spacing, retaining every fact, selection, disclosure, action and page boundary. The first `TextField` short-number prototype was96px with40px control height (superseded below by the current72×30owner decision); this geometry never constrains valid decimals or changes zero policy. The target for ordinary five-fact quotation records at390px is≤210px, with original-pixel approval required in addition to dimensions. Tablet and desktop metrics use an opt-in shared `table-matrix` row axis: opaque metric labels remain visible while intrinsic money/class tracks pan. Generic rowspan tables do not inherit that pin. Current owner rejection withdraws the earlier oversized phone visual acceptance; final actual screenshots must establish the replacement.

UI35 desktop continuation: the owner also rejected the ten-class-column matrix. The approved replacement transposes to ten vehicle rows with five metric columns through shared LedgerMatrix, preserving source ordering, group subtitle, amount/render/edit handlers and phone facts. Numeric alignment is explicit shared metadata; long text refs keep their existing start alignment. The earlier sticky ten-column prototype was never accepted.

Latest owner sizing decision (2026-10-01):40px is the mobile component ceiling, not a mandatory minimum for every short numeric editor. The shared TextField short-number geometry deliberately uses72px width and canonical30px compact height on all pointers; its field/group/affix/focus follow the same border-box size. Ordinary controls retain their existing40px ceiling/floor. The prior96×40quotation prototype is superseded; valid decimals and explicit0are not restricted.

Owner clarification 2026-10-01: the40px component ceiling applies to phone, tablet and desktop. It is a ceiling at every width, not an obligatory40px height; compact30px short numeric controls are deliberately allowed. Default touch-floor terminology above describes ordinary controls and does not override this current explicitly scoped numeric exception.

QA-AUDIT-UI-45 (2026-10-01): the single-line option target includes its wrapper
padding. The old44px installed SelectItem body plus2px outer padding measured46px
on a stationary390px phone picker. Installed/custom option owners use the current
40px token rather than obsolete42/44px floors. Genuinely multiline option labels
retain complete normal wrapping and their intrinsic content height; a fixed
height that clips those labels is not a valid ceiling repair. This concerns
menu content and does not relax the ordinary form-control ceiling.

Selected multi-facets use the existing compact count-summary and checked list,
with full selected names available in the trigger title. Nesting removable
native buttons inside a native trigger is invalid; individual deselection and
clear-all remain actual list actions. Supported avatar options budget their
vertical padding within the same shared ceiling. Native large controls whose
complete border-box budget already fits retain their existing geometry.

QA-AUDIT-UI-49 (2026-10-01): Escape belongs to the topmost open layer even
when a disabled clear action leaves focus at BODY. The shared click-outside
owner uses the existing overlay token stack; opening/closing owns token order,
not callback/ref rebinding after a parent rerender. First Escape closes the
picker and restores its trigger in the retained parent; the next closes the
parent. The topmost owner consumes the native event before dismissal; later
same-document listeners respect defaultPrevented even if child cleanup has
already changed the stack. Pointer paths and existing portalled-region guards
remain unchanged.

QA-AUDIT-UI-53 (2026-10-01): a prefixed from/to date has one opaque border
owner, the inner prefix/segment boundary of BufferedUuiDateInput. The outer
label/helper column stays transparent and the error sits below the control. Nested segment groups stay transparent and occupy
the height minus the two outer border pixels. Shared enabled/read-only/disabled
paint follows that actual boundary, while the existing outer focus/error ring
remains visible. Standalone dates keep their own chrome. This corrects the
shared native fill/filter floor conflict; clipping the field or adding a page
override is not a repair.

QA-AUDIT-UI-54 (2026-10-01): legacy native small fields take their30px
modifier from shared Input.css, with ordinary touch fields inheriting the
existing40px band. Journey/container editors and trip save actions must not
raise that geometry to45px. Existing single-line reminder/route, photo icon/
capture, POD/download and scanner-sheet actions use the house control token;
photo thumbnails, multiline descriptions/notes and disclosure/read rows
retain their content anatomy. A supported unmounted branch has source
evidence only, never inferred actual coverage.

UI54 camera continuation: scanner close/flash/gallery/shutter and native
“Thêm ảnh” buttons are real controls, not media exceptions. All use the
shared40px token; a compact horizontal label/icon replaces the old72px
capture action tile. The camera video and photo thumbnails keep their
existing dimensions. No clipping cap hides the ring, icon or label.


UI56 shared filter feedback continuation (2026-10-01): below-field errors may increase the
field column, but must not lower neighboring controls to the helper baseline.
The shared FilterBar owns the direct prefix-date/search feedback top-alignment
exception; hosted Select adapters reuse their existing inner inline label/control
row, with optional feedback below it. Normal filter rows keep bottom alignment;
direct standalone dates likewise keep their visible label/intrinsic segmented
control on one row, with their helper on a separate normal-flow line;
ordinary forms and folded portalled filters keep their stacked label anatomy. Keep
helpers in normal flow, readable and below the control, with no absolute
positioning, clipping, new column count or page-local variant. Current pixels
and actual sibling geometry remain required for acceptance.

UI54 tablet continuation: complementary edit action bands must leave exactly
one Save/Cancel owner visible at every width. The existing narrow footer ends
at the same820px cutoff that hides the shared desktop-only rail; do not leave
a641–820px action gap or alter handlers/ordinary40px Button geometry.

UI54 driver continuation: the current40px all-screen ceiling also owns Driver
Back, journey category/day-view/card actions, accept/completion/fuel actions,
single-line disclosure headers and POD conflict reload. Older AC-NFR48/52px
opt-ups are superseded and their redundant phone overrides are removed.
Use the existing house control tokens; do not shrink expanded disclosure
bodies, static fact rows or decorative/media content. Unavailable material
branches remain source-only until driven through legitimate owned work.

### 2026-10-02 — UI63 complete inline label/control width budget

A labelled bar field must reserve its label, seam and actual trigger together before sibling packing. A280px whole-field cap cannot hold the measured98.25px label +8px gap +existing200px searchable minimum. The shared UuiSelectField owner gives visible labelled bar fields bounded intrinsic width and applies280px to their trigger; long labels and the inner row wrap normally when necessary. Preserve control height/minimum and complete label text; no clipping, page offsets or page-local geometry. Hidden-label filters, ordinary stacked forms and folded portalled fields retain their existing width/value owners. Paid reference: pinned Untitled UIv8 Select/select-shared; keep the installed house adapter mechanics.

### 2026-10-02 — Stable filter validation (QA-SESSION-FILTER-01)

Owner explicit session ruling: date/search error feedback uses a surface-backed
anchored popover outside the shared toolbar flow; validation never increases
toolbar height or moves sibling filters. Ordinary form helper layout remains
unchanged. Error stays accessible through aria-describedby and role=alert, and
disappears on a valid correction. Browser regression records exact toolbar
bounds before/after native invalid date entry.

### 2026-10-02 — Static classifications (QA-SESSION-STATIC-01)

Owner Nhập/Xuất screenshot: informational shipment direction and combined-cargo
labels render plain text with no border, fill, radius or button semantics. Real
edit/filter actions keep control chrome. This supersedes the earlier
outlined-classification treatment.

### 2026-10-03 — Grid cell actions sit bottom-right, outside the text flow (card 20261002_302)

PM (screenshot 03/10): a cell's "Chi tiết" action must not share its row with
the values it opens — "chi tiet shoult be at bottom right of cell, not there,
dont occupy text space". In the master-plan grid the cargo block is a column
(summary full-width; the action drops to its own right-aligned row) and a note
line holding a detail trigger stacks the note above the right-aligned action
(`align-self: flex-end`). The <768 phone band keeps its §8 inline record shape
(budget-pinned); a cell action never takes value width on ≥768. Class sweep:
the pattern exists only in the master-plan grid (cargo + operational/factory
note cells) — the detailed-plan grid carries no inline cell "Chi tiết"
triggers. Pins: `MasterPlanGrid.cellactions.styles.test.ts`.

### 2026-10-03 — Paired numeric→picker fields: Tab hand-off opens the picker exactly once (card 20261002_272)

Customer (TingTing 03/10) + PM directive. For a PAIRED field set — a numeric
entry field followed by its picker — Tab LEAVING the numeric field opens the
picker's suggestion menu exactly once (focus lands, then a programmatic
open through the combobox's `onReady` handle). Bare focus and pass-through
tabbing stay CLOSED: this scopes, not reverses, the 2026-09-21 ruling that
rejected a focus trigger for the Loại container cell ("menu bật cả khi chỉ
Tab ngang qua, che các ô khác") — the flash-over-other-cells problem cannot
occur because the open fires only on the paired field's own Tab keydown.
Shift+Tab back is untouched. Implementation: UUI `ComboBox onReady` handle
→ `USearchableField openApiRef` → the paired field's `onKeyDown`. Pins:
`ContainerTypeCellPicker.test.tsx` (bare-focus-closed preservation +
hand-off-opens-once).

### 2026-10-03 — Filters stay visible when width permits (owner decision 2026-10-02, card 20261002_282)

Owner decision recorded in the contract's design block (AGENTS.md §3,
02-10 wave): filters are visible when width permits. This governs the
DEFAULT at wide widths — where the criteria fit the inline budget they stay
in the bar rather than folding into `Bộ lọc`. It does not rewrite the fold
MECHANISM: the 2026-09-27 two-row `Bộ lọc` ruling and the row-budget law
(`docs/design-system/03-data-display-and-feedback.md`) remain how the band
counts rows and picks `inline → dialog`. The measured reconciliation between
the ≥1280 inline expectation (R17) and the two-row cap is card
20261002_282's open scope; the owning lane brings measured options before
the shared band moves. No implementation pins yet — they land with 282.

### 2026-10-04 — Popover footers hug their content (cards 20261004_322, 20261004_330)

The gap between a popover/dialog's last content block and its footer/action
row is a seam, not whitespace: `margin-top ≤ 4px` + `padding-top ≤ 8px`
(~13px visual), with a hairline `border-top` when the footer needs a
separator. No filling spacer, no auto-margin stretch above the actions — a
detached popover's footer always hugs its content (allocation dialog fixed
33px → 13px, card 20261004_322). Class sweep 04/10 (card 20261004_330's
scope): `.month-picker__footer` (topbar), `.users-mobile-card__actions`,
`.trip-hero__actions`. Pins: each surface's styles-contract test.

### 2026-10-04 — Fixed-column icon runs never bleed onto neighbours (cards 20261004_324, 20261004_331)

In a `table-layout: fixed` table a row-action icon run stays inside its
frozen column: the column budget must admit the full run at the coarse-pointer
40px button floor, and the run uses `justify-content: safe flex-end` so a run
that cannot fit keeps its start edge inside its own cell instead of painting
leftward over the previous cell (the pencil-glued-to-the-pill defect, card
20261004_324). A status pill and an action run never share one frozen cell.
Class sweep 04/10 (card 20261004_331's scope): shared root cause
`components/Table.css .row-actions` and `.ancillary-fees__table`.

### 2026-10-04 — Suggestion popovers open below their trigger (card 20261004_344)

A combobox/suggestion menu renders directly BELOW its input
(`data-placement="bottom"`, trigger-anchored). Never flip a menu upward by
default to keep a sibling action visible — an upward menu covers the row
above and lands out of the user's sightline ("gõ không gợi ý" reports twice,
04/10). The `+ Thêm` sibling being overlaid while the menu is open is
standard dropdown behavior; `shouldFlip` still lifts the menu only when the
trigger is jammed against the viewport bottom. Class sweep 04/10 (card
344's scope): the `popoverPlacement="top"` override removed from all 9
create-form pickers and the dead prop API removed from shared ComboBox —
TypeScript now rejects re-introduction. Pins: combobox house-default test +
ContainerTypeCellPicker placement test.

### 2026-10-04 — Segmented date/time inputs restart on type-over (card 20261004_326)

Typing a digit into a FULL segment with a collapsed caret restarts the
segment (the typed digit replaces the content) — the standard segmented-input
contract. Without it the input's `maxLength` silently swallows every
keystroke: the value can never change, so the segment never completes and
auto-advance dies for every path that loses the select-on-focus selection
(second click on a just-advanced segment, render timing after the focus
hand-off, IME/autofill/mobile-keyboard landings — user retest 04/10 revoked
the first QA verdict). A click on a segment re-selects its digits even when
focus does not change. Class = the shared `DateTimeSegments` engine, so every
host (dispatch editor, appointment popover, schedule editor, buffered
inputs) inherits the contract. Pins: type-over restart tests in
DateTimeSegments.test.tsx (red-first, observed failing).

### 2026-10-05 — Save errors show the backend's precise reason (card 20261005_354)

A save failure surfaces the API's `error` message verbatim for 4xx business
refusals — e.g. the per-container allocation freeze 'Không thể đổi nhà xe
sau khi đã phát hành lệnh điều xe.' Generic fallback copy is only for
refusals with no business reason. Generic text over a precise refusal hides
the real cause: 354's rung caught the mismatch live (the wire carried the
freeze reason while the dialog said 'Lô hàng đã thay đổi — mở lại'), the
exact complaint class behind the old whole-row allocation lock. Class =
every catch that maps API failures to UI copy (sweep card 20261005_367
covers CusAppointmentPopover, InvoiceTrackingFormModal,
MonthlyProductivityView, base-salary-edit-modal, DispatchContainerDetailDrawer,
BusinessUnitsManager, ShipmentCreateWorkspace, RoleWorkInbox). Pin:
DispatchAllocationPopover 409-surfaces-verbatim test (red-first, observed
failing before the catch fix).

### 2026-10-06 — Composed live-region copy renders as ONE text node (cards 051026230609, 061026043646)

An announcement assembled from a prefix plus a dynamic label ("Đang tải
<label>…") must render the whole phrase as one template-literal text node
(or one child `<span>`), never adjacent JSX text children — node-boundary
extraction (accessibility snapshots, live-region announcements, QA probes)
trims each node and joins with no separator, gluing "Đang tải" + "đang bị
chặn" into "Đang tảiđang bị chặn…" on /accounting, the same mechanism card
051026230609 fixed on /ops. Class sweep found exactly one further site
(forwarder settlement step panels); both render single nodes now. Pins:
`AccountingWorkInbox.test.tsx` + `ForwarderSettlementSection.test.tsx`
`extractedText` assertions (red-first, observed failing with the reporter's
verbatim glued string before the fix).

### 2026-10-06 — Every file export/download action reports busy, success, and failure (card 20261006_391)

A control that produces a file (CSV/xlsx download, voucher fetch, print
window) shows a busy label on itself while the file builds, announces success
when the file is ready, and announces failure when the download dies — a
silent download hides real breakage, and on /customers a swallowed download
error died as an unhandled rejection with zero user feedback. Reference
shape: the FinancePage export handler (card 061026174602). Pins:
`FuelCard.test.tsx`, `CustomersPage.test.tsx`,
`MonthlyProductivityView.test.tsx` export-feedback assertions (red-first,
observed failing at HEAD before the fix).

### 2026-10-07 — Config catalogue tables keep the tabular frame at every width (card 061026221226)

A config catalogue table (the shared `CrudTable` scaffold) never switches to
the generic ≤1100px label-per-cell card handoff: column labels live only in
the header row — gluing each cell's label ("KHÁCH HÀNG —", "% CHIA SẺ 2%")
into the row destroys the catalogue reading pattern and was rejected by the
owner. Text wraps, never clips; genuine width excess rides the shared
`.record-table-wrap--scroll` boundary. Reference pattern: Untitled UI PRO v8
`application/table` (consulted 07/10). Pins:
`CrudTable.discovery.test.tsx` presentation contract (red-first, observed
failing at HEAD), rung captures `qa/2026-10-07_card061026221226_ui-*`.

### 2026-10-09 — Phone-band trailing clearance is counted once (card 20261009_3 rework)

The ≤640px shell (`responsive.css` `.app-body, .content`) owns the phone
trailing band: exactly `max(16px, env(safe-area-inset-bottom, 0px))` — one
flat floor plus ONE `env()` count per scroll. Page roots carry NO trailing
padding in that band (their ≤640 tier is `padding-bottom: 0`) and never
re-add `env(safe-area-inset-bottom)` to their own padding: the old pattern
(`calc(24–40px + env(...))` on the page stacked with `calc(28px + env(...))`
on the shell) double-counted the safe area into a ~120px dead band on
home-indicator iPhones. A page that must own its clearance (the `.csc-page`
pattern) neutralizes the shell with
`.app-main:has(<page>) .app-body { padding-bottom: 0 }` so the total is still
counted once. Overlays and fixed bars (modal bodies, sticky action bars,
portaled sheets, driver task bars, the customer portal tab bar, the login
page) count `env(safe-area-inset-bottom)` for their OWN surface only — they
sit outside the shell scrollband's trailing contract. Enforcement: the
class-law pin in
`frontend/src/styles/mobile-viewport-fill-contract.styles.test.ts` walks
`src/pages/**/*.css` and fails any non-allowlisted
`env(safe-area-inset-bottom)` in a padding declaration (allowlist = exactly
those own-surface files, with the sheet rule scoped inside
`ShipmentContainersPage.css`).
*Source:* card 20261009_3 rework, owner ruling 2026-10-09.

**Amendment 2026-10-16 (owner phone report, issue #8 / MOBFOOT-1016).** The
counted-once law gains a second sanctioned own-surface shape for pages whose
terminal block is a real surface: `/shipments` neutralized the shell band
while its worksheet pagination is mounted
(`.app-main:not(.driver-mode) .app-body:has(> .shipments-page
.cus-dashboard-viewport > .ds-pagination) { padding-bottom: 0 }`, the
`.csc-page` pattern; empty/loading states keep the standard shell band) and
moved the clearance into the terminal pagination
(`.cus-dashboard-viewport > .ds-pagination { padding-bottom: calc(12px +
max(0px, env(safe-area-inset-bottom, 0px))) }` — declared AFTER the base
`padding: 12px` rule: same selector and specificity, media queries add none,
so source order is load-bearing and pinned). Reason: painted in page tone
under the white pagination, the shell band read as a solid empty grey stray
footer below the last lot card on the owner's phone (34px on-device, ~59px
with iOS dynamic-viewport growth the inner `.app-body` scroller does not
re-absorb — shell-wide residual, not page-specific). The total stays counted
once; the last painted pixel is the terminal surface. Enforcement:
`ShipmentsPage.mobile-footer.styles.test.ts` pins the pair AND the cascade
order; `mobile-viewport-fill-contract.styles.test.ts` accepts the env() term
ONLY inside the ≤640 pagination rule AND only while the neutralizer exists.
Residuals: the grey trailing band persists at 641–1023px (tablet band,
includes phones in landscape); the iOS dynamic-viewport growth slack is
shell-wide and transient.
*Source:* owner phone report 2026-10-16 21:07 SGT, screenshot
`img_4391901f3bfc.jpg`.

**Amendment 2026-10-26 (SIL-510 gate fallout).** The clerk create-page fixed
footer action bar (`.csc-form-actions`, `position: fixed; bottom: 0`) joins
the own-surface class: its ≤640 box counts `env(safe-area-inset-bottom)`
inside itself — the same law as the TripEditPage fixed edit bar — while the
page content clears the bar through the MEASURED `--csc-action-bar-height`
token (`useFixedActionClearance`), never a raw env() re-count in the scroll
flow. Enforcement: the class-law pin accepts the env() term in
`ClerkShipmentCreatePage.css` ONLY inside a `.csc-form-actions` rule (scoped
entry, `ShipmentContainersPage.css` precedent); any other env() padding in
that file fails.
*Source:* SIL-510 landed `46b5ecfd` (scoped vitest run missed
`src/styles/`); contract test caught the stray count at trunk.

**Ruling 2026-10-23 (owner redesign messages 23/10 — "UI UX layout shitty" +
spec v2 1819).** The `/shipments-debit` settlement board is redesigned under
an owner-approved spec that supersedes three earlier laws ON THAT SURFACE
ONLY (authority order: explicit current user decision over dated rulings):
1. *One unified date range picker.* The 2026-09-27 "two separate from/to
   fields, no daterangepicker" ruling is superseded on this surface by the
   Unified Date Range Picker (280×36 trigger, popover = preset rail + dual-
   month calendar, auto-apply) — `design-system/forms/UnifiedDateRangePicker`.
   `DateRangeFields` remains the primitive everywhere else. The topbar month
   chip is hidden on the route (Topbar.tsx `isPeriodIndependentView`) so no
   fourth date mechanism exists.
2. *Single-line truncate + tooltip replaces the wrap doctrine on this board*
   (law §4's no-truncation doctrine): every L1 cell keeps one baseline
   (52px rows), ellipsis + `title` tooltip; the old identity cell (customer
   ALL-CAPS per row) is gone — customers group under one Title-Case sticky
   header. Enforcement: `table-no-truncation.styles.test.ts` debit case
   rewritten to pin the truncate law instead of the wrap law.
3. *Uppercase 12px tracking-.02em one-line headers* on the board's thead
   (money headers right-aligned to match data, currency ₫ fixed in the
   header, data renders bare #,##0) — allowlisted in
   `workboard-standard.styles.test.ts`.
Also landed with the spec: three-state money cells (number | '0' |
'Chờ số liệu' pill — 'Chưa xác định' banned from money cells), group headers
sticky under the thead inside a bounded scroll pane with a sticky totals
foot (the pane law the dispatch grids landed the same day), permanent
Checkbox column + action-bar [Gộp hàng] (layers icon, no emoji) replacing
the on-demand merge mode, and the ⋯ kebab as the row's ONE action affordance
(no standalone KHÓA LÔ HÀNG button mid-layout).
*Source:* owner screenshots + audit 23/10, spec final v2 message 1819 SGT.

**Ruling 2026-10-25 (owner ticket SIL-478 — "/shipments-debit mobile: rows
TRỐNG"; owner-approved consult verdict).** The phone grouped rows land a NEW
pattern that supersedes two earlier laws FOR THIS PATTERN (grouped ledger
rows at ≤640px), while everything else stands:

1. *Filled 24px status chip replaces text+dot on grouped rows* (§1's
   2026-09-24 text+dot contract, card 20260924_21): the row-status chip is a
   24px pill (padding 0 8px, radius 999, font 12/16/500, letter-spacing
   .01em) in the verdict's Untitled-UI tints — Đang mở #EFF8FF/#B2DDFF/
   #175CD3, Đã thu #ECFDF3/#ABEFC6/#027A48, Quá hạn #FEF3F2/#FECDCA/#B42318,
   khác #F2F4F7/#EAECF0/#344054 — tokenized as `--chip-{tone}-{bg|border|
   text}` (styles/tokens.css); component CSS references var() only (drift
   ratchet). `StatusText` remains the treatment for INLINE cell statuses.
   Shared implementation: `components/shared/LedgerGroupedList.tsx`.
   Enforcement: `LedgerGroupedList.test.tsx` CSS pins (24px/999/token colors,
   no raw hex) + the tokens pin.
2. *The row is the expand control* (the 23/10 ⋯-kebab law was a desktop
   ruling): on grouped rows there is no per-row action button — the row tap
   (and Enter/Space) opens the detail; the selection checkbox is the only
   nested interactive and never propagates. Row geometry: 2-column grid
   (`minmax(0,1fr)` + auto), padding 12px, min-height 64px; line 1 identity
   14px/600 truncate, line 2 meta 12px truncate ("Số Bill · ngày · n cont");
   right side money 16px/600 tabular + chip on ONE baseline. Grouped
   container: 1px hairline, 12px radius, white surface, no per-row
   gaps/shadows; `:active`/selected read through `--surface-2` — no
   decorative row highlight (the audit's sage band). First consumers:
   /shipments-debit phone rows.
*Source:* plan.tingting.vip SIL-478 (vision audit + deepseek consult verdict,
owner "IMPLEMENT THEO VERDICT"), landed 2026-10-25.

**Ruling 2026-10-30 (QA ticket id 708 — SIL-605, "tag 'Lẻ' phải hiển thị dạng chip" + owner
doctrine "bảng dữ liệu render EDGE-TO-EDGE"; deepseek second opinion 30/10).** Two scoped
supersessions from the /dispatch master-plan lane:

1. *The cargo-cell LCL flag is a chip (supersedes SIL-589's text-only voice for THIS flag
   only).* QA 30/10: the plain-text "Lẻ" read like every other meta line ("chỉ là chữ trơn,
   khó nhận biết nhanh"). The flag is now a chip riding the sanctioned `--chip-*` recipe
   (SIL-478 verdict 2026-10-25, Untitled UI v8 `base/badges` anatomy — `rounded-full` +
   1px tinted ring + nowrap + font-medium): 24px pill, padding 0 8px, open (info) tone
   (#EFF8FF/#B2DDFF/#175CD3, 5.57:1), shared class `master-plan-grid__lcl-chip` by the grid
   cell AND the phone card's Loại token; label/title from one helper (`lclLotFlag`) so the
   surfaces cannot disagree. Still a static fact, not a control (span, no role/tabindex,
   no hover/focus; title keeps the group detail). FCL rows carry no flag (SIL-589 stands).
   K10.38 (SIL-972, KB §10.6.10): a merged lot's chip carries `· Ghép (k/N)` — k/N read from
   the lot's merged dimension (cost `costGroupOrder`/`costGroupMemberCount` first, rev
   `revGroupOrder`/`revGroupMemberCount` when the lot is only rev-merged), degrading to bare
   `· Ghép` on older payloads; the counted pill's cell reserves its footprint on the bottom
   measures line (`:has(.master-plan-grid__lcl-chip--counted)` clearance) so the wider label
   cannot paint over the data line in the dense [Gộp hàng] table (owner 10/11 zero-layout
   placement unchanged). The §1 data-cells text law stays in force everywhere else.
2. *The data-table rail renders edge-to-edge (owner doctrine 30/10).* The master-plan
   wrapper bleeds the shell gutter token (`margin-inline: calc(-1 * var(--app-body-pad-x))`
   + `width: calc(100% + 2 * …)` — a percentage width alone pins the box so the right edge
   stops short), following the shell's own `--app-body-pad-x` token value at every
   breakpoint, and safe-area-aware (the shell
   pads with `max(token, env(safe-area-inset-*))`; only the token part collapses). Controls
   (filter card, Sản lượng strip) keep the inset reading spine (deepseek consult A); the
   board caps at 1920px centered inside the full-bleed rail on ultra-wide canvases
   (consult B — "bleed to the canvas edge, not to infinity"); the wrapper remains the
   bounded scroll pane, sticky thead pinned inside (consult C's invariant = the existing
   MP-RD-03 law; verified scroll-60px stickDelta=0 in the drive). Deepseek responses
   captured 30/10; verdict cited on ticket id 708.
*Source:* plan.tingting.vip id 708 (SIL-605) + owner messages 30/10; drive
`qa/scripts/ui-sil708-le-chip-verify-20261030.mjs` (12/12 PASS), pins in
`MasterPlanGrid.lcl-display.test.tsx` + `MasterPlanCardList.test.tsx`.

**Ruling 2026-11-04 (owner ticket SIL-681 — "Tab Hàng lẻ — Nhận diện lô: gộp icon action vào
trong input (trailing action, cùng chiều cao input), bỏ nút rời oversize"; owner kèm ảnh).**
The two quick-create actions of section Nhận diện lô (Khách hàng `+`, Hãng tàu `✎`) move
INSIDE their inputs as trailing actions, superseding FB-114's flex-sibling chip (and 11/10's
"plus at the end of the search bar" beside-the-field reading) FOR THESE TWO CONTROLS:

1. *In-input trailing action is the pattern* (`csc-field-with-trailing` +
   `csc-trailing-action`, ClerkShipmentCreatePage.css): absolute at the input's right end,
   `top: 24px` (label 18px + the UUI field's real 6px gap, SIL-678 measurement), 40px-wide
   hit box, height = the input's OWN geometry token (`--control-compact-h` desktop,
   `--control-touch-h` at ≤768px/coarse — control-geometry.css's sm band; never a hardcoded
   px). House precedent: the UUI kit's own in-input trailing buttons (InputBase password
   eye, combobox clear ×). Provenance: house primitive, not a catalog import.
2. *The FB-114 click race stays dead by construction*: the button rides
   `z-index: var(--z-dropdown)` (above the kit's in-control input z-10 / clear × z-20;
   raw z-index integers stay drift-banned in page CSS), and the input + its ghost value
   span reserve the zone (`padding-right: 44px`; 72px when the combobox clear × shows,
   which shifts LEFT of the action at `right: 44px` — SIL-482's × contract unchanged).
   Focus ring keeps the section's house ring (`outline: 2px solid var(--accent)`).
3. *The SIL-641 shared-right-edge law changes mechanism, not outcome*: the external
   "control + gap 8 + action slot 36" pattern and its hidden placeholders are retired
   everywhere — every identity cell renders its control at FULL cell width, so same-column
   cells stay equal and the section keeps one consistent edge per column with no reserved
   44px. Aria-labels/titles, dialog behaviors, refs (dialog-return focus) and the
   searchable/Enter contracts are untouched — layout only.
*Source:* plan.tingting.vip SIL-681 (owner 04/11, kèm ảnh); drive
`qa/scripts/2026-11-04-sil681-trailing-ui-drive.mjs` (PHASE=before/after, after 84 PASS,
DB read-only bookend 858/80/1 unchanged), pins in `ShipmentCreateAppendAction.test.tsx` +
`ShipmentCreateIdentitySection.sil681-trailing.test.tsx` + styles tests.

**Ruling 2026-11-25 (owner mobile redesign — /dispatch MasterPlanCardList @390px; owner
kèm ảnh + phân tích Gemini; "thay thế các chỉ dẫn trước đó nếu khác").** The phone card
reads THREE clean rows — five elements never share one row — and the identity values
truncate, superseding SIL-515's wrap-all doctrine FOR THE CARD'S IDENTITY LINES ONLY
(the body's route/facts/status lines keep wrapping full):

1. *Dòng 1 = badge + mã + ⋯*: the unified type badge leads (shape = the sanctioned chip
   recipe, 24px pill; hue = direction — Nhập `--chip-open-*` blue, Xuất `--chip-done-`
   green; weight = kind — Cont outline, Lẻ filled; `Xuất Lẻ` re-hues the shared chip by
   remapping its `--chip-open-*` custom properties, var() only), then the Bill/Booking
   code — `white-space: nowrap` + ellipsis, never broken mid-token ('W3A-LCL-03' cannot
   shatter) — then the ⋯ trigger at the right edge: a quiet 30px kebab glyph
   (`#root .mpcard .dispatch-row-menu__trigger`, transparent at rest, chrome on hover;
   the global coarse-pointer 44px band cannot re-inflate it).
2. *Dòng 2 = KH + giờ*: the customer name holds ONE line (nowrap + ellipsis, title
   carries the full value) beside a muted `·` dot and the compact clock — a repeated
   date never prints twice (the instant suppresses the fallback date when its own date
   prefix matches).
3. *Thân = route + facts*: the Nâng → Trả route run wraps full (SIL-515 stands there);
   facts keep cargo · measures · Xe with the 32px allocate button at the right; the
   note preview clamps to TWO lines with a visible 'Xem thêm' cue into the shared modal
   (the cue renders only when the box truly overflows — measured with the clamp lifted,
   since a line-clamp box reports its clipped scrollHeight).
4. *LCL unit*: a bare count names its unit on the card ('5' → '5 kiện'); the shared
   composer stays bare (its contract pins do) and the card appends the unit at render.
5. *Rhythm*: 8px list top clearance, 10px card blocks, 6px row gaps, the pinned hairline
   divider between cards; typography stays on the ops-table tokens.
*Source:* owner messages 25/11 (kèm ảnh, phân tích Gemini); drive
`qa/scripts/2026-11-25-mpcard-mobile-redesign.mjs` (13/13 PASS @390px, artifacts
`qa/2026-11-25-mpcard-mobile-redesign/`), pins UNCHANGED in `MasterPlanCardList.test.tsx`
+ `MasterPlanGrid.test.tsx` + `table-no-truncation.styles.test.ts` (the base rules stay
in `MasterPlanGrid.css`; the truncation/badge/spacing overrides live in the new
`MasterPlanCardList.css`, deliberately the only sheet where the card truncates).

### 2026-11-25 — Tablet 768px: the drawer is transient, the pinned band keeps the scroll area, the KPI strip fills its row (SIL-990)

Three tablet-audit findings (25/11, `/tmp/kb-tablet-768-sil.md` §3 Mục 0.1 /
7.2 / 8.1) fixed at their primitive:

1. *The drawer band (<1024px) never opens on its own.* The stored open choice
   (`localStorage['app-sidebar-open']`) is a DESKTOP preference — the Pin on the
   collapsed rail — so below 1024px the panel is TRANSIENT: the mount resolver
   (`resolveSidebarOpenAtMount`) ignores the stored choice, the `≡` button does
   not write one, and crossing the 1024→1023 boundary closes the panel. Before,
   a stored '1' parked a 248px pane + the dark overlay over the page on EVERY
   load at 768px and at 390px. The Pin control is a desktop-rail affordance: it
   is not rendered in the drawer band and draws ONE glyph (Pin / PinOff)
   instead of both — the audit measured two stacked icons in a 16×32px box
   because `.sidebar-pin` carried no style outside `@media (min-width: 1024px)`.
2. *A KPI strip fills its row.* A grid with a fixed column count leaves the
   unused cell empty (a ~370×80px grey hole under the third card of the
   'Yêu cầu tạm ứng' strip at 768px). `repeat(auto-fit, minmax(180px, 1fr))`
   collapses the unused tracks, so the cards fill the row at every width. In the
   record-table CARD BAND a fact is ONE line (LABEL rides the value), so the
   `.num` right-alignment — a desktop table law — is dropped there: every fact
   starts at its cell's left edge, on the same edge as the identity line.
3. *A pinned column band keeps the scrollable area the majority.* The monthly
   dispatch report pinned five lead columns = 506px of the 744px scroll
   viewport (68%), leaving a 238px hole (8 day columns, 3 of the 10 summary
   columns). Below 1024px the band pins the ROW IDENTITY only — STT · Biển kiểm
   soát · Lái xe = 320px (43%); the phone band (<768px) drops 'Lái xe' too
   (160px of 374px). Measured on the same build: the scroll area grows
   238px → 424px and the readable day columns 7 → 12 at 768px, 0 → 6 at 390px
   (the ten summary columns keep their own 160px track — SIL-989 — and are
   reached by scrolling; this band rule is about the DAY grid's window). The
   desktop chain (0/44/120/236/346) is untouched above 1024px.
4. *No card inside a card.* A scroll wrapper that IS the query container cannot
   drop its own frame when its rows collapse into cards, so the frame rode the
   TABLE (a descendant the container query can restyle) and the card band
   strips it — the row cards stand on the page background alone. A frame is a
   BORDER, never a shadow (the house flat-surface contract nulls every
   box-shadow inside the app).
*Source:* owner ruling 25/11 on the tablet audit (SIL-990); local drive (Chrome
+ CDP `Emulation.setDeviceMetricsOverride`) at 768×1024 and 390×844.

- **2026-11-25 — Long free-form notes in dispatch tables clamp to 2 lines with a `Chi tiết` modal trigger (supersedes SIL-877 & SIL-515 note-wall clauses).** Multi-paragraph prose notes (`NM:`, `OPS:`, `operationalNotes`, `vehicleNote`, `customerNote`) in `/dispatch` (`MasterPlanGrid`) and `/dispatch-detail` (`DetailedPlanGrid`) clamp to 2 lines (`-webkit-line-clamp: 2`) and expose a compact `Chi tiết` button whenever `isNoteLong(...)` is true, opening the full note modal (copy/edit/read). Structured data cells (ports, routes, container counts, BL/Booking) keep the §4 no-truncation wrap rule. On `/dispatch`: `Thêm ghi chú` renders as a distinct action link below existing notes; FCL container detail reads `Chi tiết cont` left-aligned under cargo summary; desktop `≥1360px` keeps sticky `thead th` under `--topbar-h` with `overflow-x: clip` (single document scrollbar); LCL rows with `packageCount` and empty `packageType` display `<count> kiện` instead of a bare number. *Source:* owner ruling 2026-11-25; regression spec `testplan/2026-11-25-dispatch-notes-clamp-ui-fixes.md`.

- **2026-11-29 — 16px input / 44px touch target bị bãi bỏ tuyệt đối (supersedes every 16px-input and 44px-target clause above; Folio 10.209).** Owner ruling 29/11, verbatim scope: no input-16px zoom-avoidance floor and no 44px touch-target floor survive anywhere in specs or UI work — mobile interaction follows the same 11px/12px data-dense scale as desktop (touch HIT AREA is not a text-size or a target-floor licence). Other value fonts (e.g. KPI 16px desktop values) are unaffected. Applied from SIL-1410/SIL-1411 specs on; the same ruling marks report items 124 (giám đốc thêm user — đúng KB), 127 (Eye toggle — trùng 110) and 128 (chuông — xóa by design) as non-actions. *Source:* owner ruling 29/11 (Folio 10.209).

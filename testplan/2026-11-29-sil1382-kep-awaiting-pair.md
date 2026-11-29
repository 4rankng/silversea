# SIL-1382 (DRI-03) — KẸP shown without an effective pair relation + driver pair cards

- **Case ID:** REG-SIL-1382 (QA wave SS QA 29 Nov 005)
- **Symptom:** two fresh 20ft 5t containers (QATU1721417, QATU1721422) for one bill, same driver + tractor 15C-99124 + trailer 15R-991.24, each row saved 'Kẹp' and issued; driver accepted both (trips 812/813). Driver board showed badge KẸP with `pairId=null`/`activeTripPairId=null` on both; CUS showed no 'Cặp' badge; retry with separate bills (LINK-A/B) also produced no pair. Positive control: R3P-677-P1/P2 → 'Cặp #28', `pairId=28`. Also: on a confirmed pair each leg's edit button had accessible name 'Sửa số cont' — indistinguishable member 1/2.

## Landed on main before this lane (base daf8010d)

- Issue gate: `assertKepPairLinkForIssue` refuses a Kẹp (DOUBLE) leg reaching the issue command without its ACTIVE KEP pair row (409, message names the missing link + escape: create the pair or drop the classification) — commit `389ef164`.
- Driver detail renders BOTH pair legs' container cards on one screen, each editing its own leg — commits `b3c0c00d` + `eb286a2c`.
- Auto-pair at issue stays REMOVED per owner ruling SIL-668 (03/11, verbatim "bỏ auto pair"; pin `sil668-manual-pair-only.test.ts` forbids re-entry). The ticket's "creates ONE shared pair record" branch is therefore NOT implementable; the sanctioned alternative ("explicit awaiting pairing state") is this lane's path.

## This lane's fix

1. **Awaiting badge law** — `frontend/src/features/driver/driver-trip-model.ts` `tagLabelFor`: a DOUBLE-classified card with no ACTIVE pair row reads **'KẸP chờ ghép'** instead of a bare KẸP, on both the journey list and the trip detail header (shared resolution, SIL-815 100%-match law). The awaiting label never equals the exact 'KẸP'/'KẾT HỢP' the partner-action/clamp laws key on, so an unlinked half renders no pair affordances. Effective-relation sources (ACTIVE pair `pairKind`, the SIL-847 2-cont clamp) keep their KẸP; COMBINED keeps the classification-label contract (KET_HOP pairing is not issue-gated).
2. **Numbered pair controls** — `DriverContainerCard` gains `containerOrdinalStart`; the detail screen passes 1..n for the own card and n+1.. for the partner card, so pair members show 'Số cont 1'/'Seal 1'/'Sửa số cont 1' vs '… 2' (visible eyebrow + accessible names), and editing still hits only the selected leg (per-leg PATCH + per-card refresh — unchanged, persistence pins stay green).

## Expected behavior

- Unlinked Kẹp leg (legacy rows like 812/813): driver card + detail header read 'KẸP chờ ghép', no [KẸP] hero tag, no Cặp i/n badge, no partner card.
- Confirmed pair (#28): both legs read KẸP with Cặp 1/2, partner card beside own card, per-card seal, numbered edit controls; after reload each card still shows its own persisted container.
- New issue flow: unlinked DOUBLE rows refuse to issue with the 409 gate message; the awaiting display covers legacy/already-issued halves.

## Regression pins

- `frontend/src/features/driver/driver-trip-model.test.ts` (awaiting + clamp-over-awaiting)
- `frontend/src/pages/DriverTripDetailPage.test.tsx` (awaiting header/no hero tag; numbered dual-card controls; unpaired keeps classic unnumbered labels)

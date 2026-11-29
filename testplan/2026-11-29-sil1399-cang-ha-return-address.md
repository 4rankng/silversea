# SIL-1399 (DRI-06) — Import return address incomplete on the driver's Cảng hạ

- **Case ID:** REG-SIL-1399 (QA wave SS QA 29 Nov 005)
- **Symptom:** an IMPORT order with return point NEWEB + stored address 'KCN ĐỒNG VĂN, HÀ NAM' and NO discharge port shows the driver's 'Cảng hạ' as bare 'NEWEB' — omitting the stored address that the 'Địa chỉ giao hàng' row renders in full. The gap persists across reloads because it is server-derived: the drop chain's stage 3 (delivery-stage.ts FB-020 branch) rendered only the snapshot site NAME.

## Fix

`backend/src/services/delivery-stage.ts`:

- New `readSnapshotDeliverySiteAddress` (object-shape rule identical to the name reader) reads the stored return-point street address frozen at decompose.
- `resolveDeliveryStage` takes the address as an optional 5th argument. When the SNAPSHOT alone closes the chain (no port, no dispatcher free-text override — stage 3), the label becomes `name, address` ('NEWEB, KCN ĐỒNG VĂN, HÀ NAM'). A blank/missing address degrades to the bare name — never a dangling comma.

Callers — `driver.service.ts` (trip detail wire) and `driver-journey-board.service.ts` (journey card, same shared chain per the SIL-1319 wire-parity law) — pass their snapshot's address. The FE renders the composed value verbatim on 'Cảng hạ' (detail) and 'Hạ' (card); reload persists because the value is derived from the stored snapshot on every fetch.

## Unchanged (owner laws intact)

- A recorded port or dispatcher override still wins with its EXACT value — the snapshot address never leaks onto them.
- The EXPORT branch stays port-only and never borrows the snapshot or its address (documented export rule, 2026-09-18 ruling).
- FB-020's stage-3 close ("khi hai điểm là cùng một nơi thì hai hàng cùng tên") is preserved — the address rides only the same snapshot link.

## Expected behavior

- QA repro shape (IMPORT, no port, no override, snapshot NEWEB + address): driver detail 'Cảng hạ' = 'NEWEB, KCN ĐỒNG VĂN, HÀ NAM'; journey card 'Hạ' chip shows the same composed value; both persist after reload.
- Port recorded: 'Cảng hạ' = the port exactly as before.
- Override recorded: 'Cảng hạ' = the free text exactly as before.
- EXPORT with no port: unchanged (missing-drop named state, never the snapshot).

## Regression pins

- `backend/src/tests/unit/delivery-stage.test.ts` (composition + reader shape + port/override immunity + export rule)

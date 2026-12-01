-- SIL-1474 (board 1956) — heavy band label: '> 20 tấn' → '>= 20 tấn'.
-- Folio 9.2/9.3 defines the heavy splits as "từ 20 tấn trở lên" (>= 20 tấn);
-- the card58 INSERT copied the customer-sheet '> 20 tấn' spelling, whose
-- boundary contradicts the pricing law (exactly 20.0t is HEAVY — card _58
-- ruling 4a, unchanged here: this is a LABEL rename only).
-- Guarded by the OLD name: operator-renamed rows are never touched, re-runs
-- are a no-op. Canonical twins live in shared CONTAINER_PRICE_CLASS_LABELS,
-- seed-demo-freight-pricing.ts and quotation-export classLabel.
UPDATE vehicle_size_classes
SET name = 'Cont 20 - Trọng tải >= 20 tấn'
WHERE code = 'CONT20.HEAVY' AND name = 'Cont 20 - Trọng tải > 20 tấn';
--> statement-breakpoint
UPDATE vehicle_size_classes
SET name = 'Cont 40 nặng - Trọng tải >= 20 tấn'
WHERE code = 'CONT40.HEAVY' AND name = 'Cont 40 nặng - Trọng tải > 20 tấn';

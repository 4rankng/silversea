// SIL-1445 (id 1918) — resubmitting the receipt just recorded must be
// recognised as the same receipt ("trả kết quả đã ghi nhận và chỉ rõ phiếu
// cũ"), a different content under the same code must explain the conflict and
// reconcile (đối chiếu), and NO message may ever instruct minting a new code
// for the same payment (owner AC).
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
// Data access is exercised through a mock executor (owner ruling allows this
// in unit tests); the treasury-account and payment-receipt rows are scripted.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  isIdenticalPaymentReceipt,
  paymentReceiptConflictMessage,
  paymentReceiptLegacyMessage,
  normalizePaymentReceiptInput,
  recordPaymentReceiptTx,
} from '../../services/payment-allocation.service';
import { ApiError } from '../../errors';
import * as s from '../../db/schema';

const here = dirname(fileURLToPath(import.meta.url));

describe('SIL-1445 payment receipt resubmission', () => {
  it('identical content (customer + requestHash) is a replay, not a conflict', () => {
    const existing = { customerId: 7, requestHash: 'abc' };
    assert.equal(isIdenticalPaymentReceipt(existing, { customerId: 7, requestHash: 'abc' }), true);
    assert.equal(isIdenticalPaymentReceipt(existing, { customerId: 8, requestHash: 'abc' }), false);
    assert.equal(isIdenticalPaymentReceipt(existing, { customerId: 7, requestHash: 'def' }), false);
  });

  it('conflict message names the old receipt and reconciles — never asks for a new code', () => {
    const message = paymentReceiptConflictMessage('QA-AUD/00862', {
      customerId: 7,
      receivedAmount: 17863,
      createdAt: new Date('2026-11-29T09:00:00.000Z'),
    });
    assert.ok(message.includes('QA-AUD/00862'));
    assert.ok(message.includes('17.863'));
    assert.ok(message.includes('Đối chiếu'));
    assert.ok(!/mã (biên lai )?mới/i.test(message), message);
    assert.ok(!message.includes('dùng mã'), message);
  });

  it('legacy message points at the old ledger record and keeps the code', () => {
    const message = paymentReceiptLegacyMessage('QA-PORTAL/000753', {
      entityId: 7,
      total: 17453,
      timestamp: new Date('2026-11-29T09:00:00.000Z'),
    });
    assert.ok(message.includes('QA-PORTAL/000753'));
    assert.ok(message.includes('17.453'));
    assert.ok(message.includes('giữ nguyên mã'));
    assert.ok(!/mã (biên lai )?mới/i.test(message), message);

    const bare = paymentReceiptLegacyMessage('QA-PORTAL/000753', null);
    assert.ok(bare.includes('giữ nguyên mã'));
    assert.ok(!/mã (biên lai )?mới/i.test(bare), bare);
  });
});

// ─── Round 2 — QA fail #12878 repro (staging build 7f3c8512 predates the fix
// 003c85df; these pins hold HEAD to the QA-tested paths). Fixture mirrors the
// QA session exactly: mã QA-AUD/00863, khách #7, 17.863 ₫ rồi 20.000 ₫. ────

type FakeRun = Parameters<typeof recordPaymentReceiptTx>;
type FakeInput = FakeRun[1];

interface ScriptedSelect {
  table: unknown;
  rows: Array<Record<string, unknown>>;
}

/** Mock executor: scripted select results per table (FIFO), recorded inserts. */
function fakeExecutor(script: ScriptedSelect[]) {
  const pending = [...script];
  const inserts: Array<{ table: unknown; values: unknown }> = [];
  const builderFor = () => {
    let table: unknown = null;
    const builder: {
      from(t: unknown): unknown;
      where(): unknown;
      limit(): unknown;
      orderBy(): unknown;
      for(): unknown;
      then(onFulfilled: (rows: unknown) => unknown, onRejected?: (err: unknown) => unknown): unknown;
    } = {
      from(t: unknown) { table = t; return builder; },
      where() { return builder; },
      limit() { return builder; },
      orderBy() { return builder; },
      for() { return builder; },
      then(onFulfilled, onRejected) {
        const index = pending.findIndex((step) => step.table === table);
        const rows = index === -1 ? [] : pending.splice(index, 1)[0].rows;
        return Promise.resolve(rows).then(onFulfilled, onRejected);
      },
    };
    return builder;
  };
  const executor: FakeRun[0] = {
    select: () => builderFor(),
    execute: async () => undefined,
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        inserts.push({ table, values });
        return { returning: async () => [{ id: 42 }] };
      },
    }),
  } as unknown as FakeRun[0];
  return { executor, inserts };
}

const RECEIPT = 'QA-AUD/00863';
const CUSTOMER = 7;
const OLD_DATE = new Date('2026-11-29T09:00:00.000Z');
const treasuryFields = { treasuryAccountId: 1, valueDate: '2026-11-29', physicalReference: 'CK-00863' } as const;
const resolvedTreasury = { ...treasuryFields, paymentContractVersion: 2 } as const;
const oldReceiptRow = {
  id: 91,
  receiptId: RECEIPT,
  customerId: CUSTOMER,
  receivedAmount: '17863',
  allocatedTotal: '17863',
  unappliedAmount: '0',
  refundedAmount: '0',
  version: 1,
  allocationMethod: 'OLDEST_DUE',
  createdAt: OLD_DATE,
};
const oldAllocationRow = {
  tripId: 11,
  targetId: 11,
  targetType: 'TRIP',
  amount: '17863',
  processingDueDate: '2026-07-25',
  issueTimestamp: new Date('2026-07-20T08:00:00.000Z'),
};
const treasuryAccountRow = { id: 1, status: 'ACTIVE', cutoverAt: null };
// What the FIRST (successful) submission stored — the identity the re-typed
// resubmit must reproduce to be recognised as a replay.
const storedHash = normalizePaymentReceiptInput(
  { customerId: CUSTOMER, receiptId: RECEIPT, amount: 17863, allocatedBy: 5, ...treasuryFields },
  resolvedTreasury,
).requestHash;
const storedRow = { id: 91, customerId: CUSTOMER, requestHash: storedHash, receivedAmount: '17863', createdAt: OLD_DATE };

describe('SIL-1445 round-2 — QA #12878 repro (QA-AUD/00863, 17.863 ₫ / 20.000 ₫)', () => {
  it('R2-a — gửi lại y hệt: REPLAY trả phiếu cũ (mã + ngày), không đường insert nào chạy', async () => {
    const { executor, inserts } = fakeExecutor([
      { table: s.treasuryAccounts, rows: [treasuryAccountRow] },
      { table: s.paymentReceipts, rows: [storedRow] },
      { table: s.paymentReceipts, rows: [oldReceiptRow] },
      { table: s.paymentAllocations, rows: [oldAllocationRow] },
    ]);
    // Re-typed identical submission: field order differs, amount arrives as a
    // decimal string, allocatedBy differs — business content unchanged.
    const resubmit = {
      receiptId: RECEIPT,
      allocatedBy: 9,
      amount: '17863',
      customerId: CUSTOMER,
      ...treasuryFields,
    } as unknown as FakeInput;
    const result = await recordPaymentReceiptTx(executor, resubmit);
    assert.equal(result.created, false, 'identical resubmit must replay, not create');
    assert.equal(result.receiptId, RECEIPT, 'result names the receipt already on file');
    assert.equal(result.createdAt, OLD_DATE.toISOString(), 'result names the old record date');
    assert.deepEqual(result.allocations, [{
      tripId: 11,
      amount: 17863,
      processingDueDate: '2026-07-25',
      issueTimestamp: '2026-07-20T08:00:00.000Z',
      targetType: 'TRIP',
    }]);
    assert.equal(inserts.length, 0,
      'the create/insert path must not run: no 2nd receipt record, no 2nd Sổ quỹ movement, no 2nd ledger row');
  });

  it('R2-a — Sổ quỹ movement chỉ ghi khi tạo mới: cả 2 call site đều gate theo created', () => {
    const source = readFileSync(join(here, '..', '..', 'services', 'payment-allocation.service.ts'), 'utf8');
    assert.ok(/result\.created && treasury\.treasuryAccountId/.test(source),
      'recordPaymentReceiptTx: insertTreasuryMovement must be gated by result.created');
    assert.ok(/persisted\.created\s*&&\s*treasury\.paymentContractVersion/.test(source),
      'applyPaymentReceiptGovernanceAction: treasury insert must be gated by persisted.created');
  });

  it('R2-b — cùng mã khác số tiền (20.000 ₫ vs 17.863 ₫): 409 nêu phiếu cũ (mã, khách, số tiền, ngày) + Đối chiếu + giữ nguyên mã', async () => {
    const { executor, inserts } = fakeExecutor([
      { table: s.treasuryAccounts, rows: [treasuryAccountRow] },
      { table: s.paymentReceipts, rows: [storedRow] },
    ]);
    await assert.rejects(
      () => recordPaymentReceiptTx(executor, {
        customerId: CUSTOMER,
        receiptId: RECEIPT,
        amount: 20000,
        allocatedBy: 5,
        ...treasuryFields,
      } as FakeInput),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 409);
        assert.match(err.message, new RegExp(RECEIPT.replace('/', '\\/')), 'mã phiếu cũ');
        assert.match(err.message, /khách hàng #7/, 'khách của phiếu cũ');
        assert.match(err.message, /17\.863/, 'số tiền của phiếu cũ');
        assert.match(err.message, /29\/11\/2026/, 'ngày của phiếu cũ');
        assert.match(err.message, /Đối chiếu với phiếu cũ/);
        assert.match(err.message, /giữ nguyên mã đang có/);
        assert.doesNotMatch(err.message, /dùng mã (biên lai )?mới/i, err.message);
        assert.doesNotMatch(err.message, /mã (biên lai )?mới/i, err.message);
        assert.equal(err.details, `receipt_id=${RECEIPT}`);
        return true;
      },
    );
    assert.equal(inserts.length, 0, 'conflict must not re-record anything');
  });

  it('R2-c — mã trên sổ quỹ dữ liệu cũ (không paymentReceipts): 409 nêu bản ghi Sổ quỹ cũ + đối chiếu, không ghi nhận lại', async () => {
    const { executor, inserts } = fakeExecutor([
      { table: s.treasuryAccounts, rows: [treasuryAccountRow] },
      { table: s.paymentReceipts, rows: [] },
      { table: s.ledger, rows: [{ id: 12 }] },
      { table: s.ledger, rows: [{ entityId: CUSTOMER, credit: '17863', timestamp: OLD_DATE }] },
    ]);
    await assert.rejects(
      () => recordPaymentReceiptTx(executor, {
        customerId: CUSTOMER,
        receiptId: RECEIPT,
        amount: 17863,
        allocatedBy: 5,
        ...treasuryFields,
      } as FakeInput),
      (err: unknown) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.statusCode, 409);
        assert.match(err.message, /đã có trên sổ quỹ từ dữ liệu trước/, 'names the old Sổ quỹ record');
        assert.match(err.message, new RegExp(RECEIPT.replace('/', '\\/')));
        assert.match(err.message, /khách hàng #7/);
        assert.match(err.message, /17\.863/);
        assert.match(err.message, /29\/11\/2026/);
        assert.match(err.message, /đối chiếu/i);
        assert.match(err.message, /giữ nguyên mã đang có/);
        assert.doesNotMatch(err.message, /dùng mã (biên lai )?mới/i, err.message);
        assert.doesNotMatch(err.message, /mã (biên lai )?mới/i, err.message);
        return true;
      },
    );
    assert.equal(inserts.length, 0, 'legacy path must not re-record (no duplicate thu)');
  });

  it('R2-b — quét phủ định mọi message string BE + FE: không nơi nào dạy "dùng mã biên lai mới"', () => {
    const repoRoot = join(here, '..', '..', '..', '..');
    const bannedEverywhere = /dùng\s+mã\s+(biên\s+lài\s+)?mới|vui lòng dùng mã biên lai/i;
    const bannedReceiptGuidance = /mã\s+(biên\s+lài\s+)?mới/i;
    const stringLiterals = (source: string): string[] => {
      const withoutComments = source
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/\/\/.*$/gm, ' ');
      return [...withoutComments.matchAll(/(['"`])(?:\\.|(?!\1)[^\\])*\1/g)].map((m) => m[0]);
    };
    const collectSources = (dir: string, into: string[]): string[] => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (entry === 'node_modules' || entry === 'dist') continue;
          collectSources(full, into);
        } else if (['.ts', '.tsx'].includes(extname(entry)) && !entry.includes('.test.')) {
          into.push(full);
        }
      }
      return into;
    };
    const allSources = [
      ...collectSources(join(repoRoot, 'backend', 'src'), []),
      ...collectSources(join(repoRoot, 'frontend', 'src'), []),
      ...collectSources(join(repoRoot, 'shared', 'src'), []),
    ];
    for (const file of allSources) {
      for (const literal of stringLiterals(readFileSync(file, 'utf8'))) {
        assert.doesNotMatch(literal, bannedEverywhere,
          `banned new-code guidance reintroduced in ${file}: ${literal}`);
      }
    }
    // Payment-receipt messaging surfaces keep the stricter law: no 'mã mới'
    // guidance of any phrasing (owner AC: "Không hướng dẫn tạo mã mới cho
    // cùng khoản thu").
    const receiptSurfaces = [
      join(repoRoot, 'backend', 'src', 'services', 'payment-allocation.service.ts'),
      join(repoRoot, 'backend', 'src', 'routes', 'financial', 'payments.routes.ts'),
      join(repoRoot, 'frontend', 'src', 'features', 'accounting', 'debt-payment-model.ts'),
      join(repoRoot, 'frontend', 'src', 'pages', 'DebtDetailPage.tsx'),
    ];
    for (const file of receiptSurfaces) {
      for (const literal of stringLiterals(readFileSync(file, 'utf8'))) {
        assert.doesNotMatch(literal, bannedReceiptGuidance,
          `new-code guidance in payment-receipt messaging ${file}: ${literal}`);
      }
    }
  });

  it('R2-e — identity determinism: 2 lần nhập lại cùng business fields → CÙNG requestHash (replay khớp)', () => {
    const first = normalizePaymentReceiptInput(
      { customerId: CUSTOMER, receiptId: RECEIPT, amount: 17863, allocatedBy: 5, ...treasuryFields },
      resolvedTreasury,
    );
    const retyped = normalizePaymentReceiptInput(
      {
        receiptId: RECEIPT,
        allocatedBy: 9,
        amount: '17863',
        unappliedOnly: false,
        customerId: CUSTOMER,
        physicalReference: 'CK-00863',
        treasuryAccountId: 1,
        valueDate: '2026-11-29',
      } as unknown as Parameters<typeof normalizePaymentReceiptInput>[0],
      { ...resolvedTreasury },
    );
    assert.equal(first.requestHash, retyped.requestHash,
      'identity must be business fields only — no key-order/timestamp/float entropy');
    assert.equal(
      isIdenticalPaymentReceipt(
        { customerId: CUSTOMER, requestHash: first.requestHash },
        { customerId: CUSTOMER, requestHash: retyped.requestHash },
      ),
      true,
      'the re-typed submission must match the identity already on file',
    );
  });

  it('R2-e — hash phủ business fields: amount/allocations/treasury đổi thì identity đổi (20.000 ₫ không replay 17.863 ₫)', () => {
    const base = normalizePaymentReceiptInput(
      { customerId: CUSTOMER, receiptId: RECEIPT, amount: 17863, ...treasuryFields },
      resolvedTreasury,
    );
    const amount20k = normalizePaymentReceiptInput(
      { customerId: CUSTOMER, receiptId: RECEIPT, amount: 20000, ...treasuryFields },
      resolvedTreasury,
    );
    assert.notEqual(base.requestHash, amount20k.requestHash);
    const withAllocations = normalizePaymentReceiptInput(
      {
        customerId: CUSTOMER,
        receiptId: RECEIPT,
        amount: 17863,
        payments: [{ tripId: 11, amount: '17863' }],
        ...treasuryFields,
      } as unknown as Parameters<typeof normalizePaymentReceiptInput>[0],
      resolvedTreasury,
    );
    assert.notEqual(base.requestHash, withAllocations.requestHash);
    // The treasury triple enters identity through the RESOLVED contract
    // (input fields → resolveTreasuryPaymentContract → hash; that coupling is
    // pinned end-to-end by R2-a, whose resubmit hash went through resolve).
    const otherReference = normalizePaymentReceiptInput(
      { customerId: CUSTOMER, receiptId: RECEIPT, amount: 17863, ...treasuryFields, physicalReference: 'CK-OTHER' },
      { ...resolvedTreasury, physicalReference: 'CK-OTHER' },
    );
    assert.notEqual(base.requestHash, otherReference.requestHash);
  });
});

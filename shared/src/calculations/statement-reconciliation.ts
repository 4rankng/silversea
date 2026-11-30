/**
 * SIL-1444 round 3 — the customer statement's reconciliation (phép đối
 * chiếu) is a bridge, not an identity claim.
 *
 * "Dư nợ phải thu" (the receivable snapshot) and "Tiền thu chưa phân bổ"
 * (receipt money not yet applied to any obligation) are two distinct metrics
 * on a different basis than "Số dư cuối kỳ" — the statement ledger's own
 * closing (computePeriodSummary's closingBalance, or the table's final
 * running balance when no period summary is present). The snapshot basis and
 * the ledger basis can disagree: receipts anchored on a bill with allocation
 * remainder, obligations clamped at zero, postings outside the receivable
 * authority. QA #13177 caught the round-2 band asserting
 * "debt − unapplied = closing" as an identity — arithmetically false by
 * 12.775.000 ₫ for Long Minh.
 *
 * The reconciliation therefore carries its own labelled reconciling item
 * ("Chênh lệch đối chiếu") and the printed equation is true by construction
 * on every dataset:
 *
 *   Dư nợ phải thu − Tiền thu chưa phân bổ − Chênh lệch đối chiếu = Số dư cuối kỳ
 *
 * The difference is DERIVED (debt − unapplied − closing), never refitted into
 * either metric: snapshot drift stays visible as its own number instead of
 * hiding inside a false equation.
 */
import { statementClosingBalance } from './statement-closing-balance';

export interface StatementReconciliation {
  totalOutstanding: number;
  unappliedCash: number;
  /** Reconciling item between the receivable snapshot basis and the ledger
   *  closing basis. Signed: negative when the snapshot sits BELOW the ledger. */
  difference: number;
  closingBalance: number;
}

export function statementReconciliation(params: {
  totalOutstanding?: number | null;
  unappliedCash?: number | null;
  closingBalance?: number | null;
  ledgerRows?: Array<{ balance: string | number }>;
}): StatementReconciliation {
  const closingBalance = statementClosingBalance({
    closingBalance: params.closingBalance,
    ledgerRows: params.ledgerRows,
  });
  const totalOutstanding = Number(params.totalOutstanding ?? 0);
  const unappliedCash = Number(params.unappliedCash ?? 0);
  return {
    totalOutstanding,
    unappliedCash,
    difference: totalOutstanding - unappliedCash - closingBalance,
    closingBalance,
  };
}

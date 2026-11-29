/**
 * SIL-1444 — single derivation for "Số dư cuối kỳ" across every customer
 * statement surface (web band, PDF, XLSX, HTML letter).
 *
 * The live source is `computePeriodSummary(...).closingBalance` — it closes
 * over the same rows the statement table shows, so the ending total IS the
 * table's final running balance. When a payload carries no period summary the
 * fallback is that same row metric — the first statement row's own balance
 * (rows arrive newest-first, so it carries the run's final balance), 0 when
 * there are no rows. The fallback never derives from the receivable snapshot:
 * the debt figure lives only on its labelled metrics ("Dư nợ phải thu" /
 * "Tiền thu chưa phân bổ"), so no surface can parade it as the ending total.
 */
export function statementClosingBalance(params: {
  closingBalance?: number | null;
  ledgerRows?: Array<{ balance: string | number }>;
}): number {
  if (params.closingBalance !== undefined && params.closingBalance !== null) {
    return params.closingBalance;
  }
  return Number(params.ledgerRows?.[0]?.balance ?? 0);
}

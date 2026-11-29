// SIL-1446 (id 1919) — every exported statement file states the period it
// covers ("ghi rõ khoảng ngày trong file"): a PDF/XLSX downloaded while the
// date inputs hold another range must never masquerade as that range.
// Pure unit tests only (no app boot, no DB — the 2026-10-19 owner ruling).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { statementPeriodLabel } from '../../services/statement-export-render.service';

describe('SIL-1446 statement period label', () => {
  it('bounded period: Từ/đến with DD/MM/YYYY, no timezone-dependent parsing', () => {
    assert.equal(
      statementPeriodLabel({ dateFrom: '2026-11-29', dateTo: '2026-11-29' }),
      'Kỳ sao kê: Từ 29/11/2026 đến 29/11/2026',
    );
  });

  it('open-ended bounds name the side they cover', () => {
    assert.equal(statementPeriodLabel({ dateFrom: '2026-11-30', dateTo: null }), 'Kỳ sao kê: Từ 30/11/2026');
    assert.equal(statementPeriodLabel({ dateFrom: null, dateTo: '2026-11-01' }), 'Kỳ sao kê: Đến 01/11/2026');
  });

  it('unbounded request and absent period stay honest', () => {
    assert.equal(statementPeriodLabel({ dateFrom: null, dateTo: null }), 'Kỳ sao kê: Toàn bộ lịch sử');
    assert.equal(statementPeriodLabel(null), 'Kỳ sao kê: Toàn bộ lịch sử');
    assert.equal(statementPeriodLabel(undefined), 'Kỳ sao kê: Toàn bộ lịch sử');
  });
});

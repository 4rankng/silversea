/**
 * PM 30/11 v2 Câu 2 — ô tiền màn Kiểm soát lô hàng (/accounting/chot-debit):
 * Ưu tiên HIỆN ĐỦ các dòng con có nhãn (Cước thu, Lạch Huyện, Phụ phí, Phát
 * sinh bên thu; Cước trả ĐV, Lạch Huyện ĐV, Phát sinh ĐV, Chi phí ngoài /
 * Phí RU bên trả) — KHÔNG nén dòng về chuẩn hiển thị dày 40–52px làm mất
 * thành phần tiền (KB §4.4.3 'Không mất thông tin để dày thêm' — chuẩn dày
 * chỉ cho bảng danh mục, không ép lên bảng đối soát tài chính nhiều thành
 * phần). Pins the REAL column cells + the stylesheet's auto-height law.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';

import { BOARD_COLUMNS, type CellContext } from './AccountingDebitClosePage.columns';
import type { AccountingDebitBoardRow } from '../../api/accountingDebitClient';

const row = {
  shipmentId: 1,
  costLockedAt: null,
  cuocThuAuto: null,
  thu: { cuocThu: '1000000', lachHuyen: '200000', phuPs: '300000', phatSinhCus: '400000', tongThu: '1900000' },
  tra: { cuocTraDv: '900000', lachHuyenDv: '150000', phatSinhDv: '250000', phiRu: '50000', tong1: '1350000' },
} as unknown as AccountingDebitBoardRow;

const context = { confirm: () => {}, withdraw: () => {}, isBusy: false } as unknown as CellContext;

const cellFor = (key: string): React.ReactNode => {
  const column = BOARD_COLUMNS.find((candidate) => candidate.key === key);
  expect(column, `column ${key} present`).toBeTruthy();
  return column!.cell(row, context);
};

describe('PM 30/11 v2 Câu 2 — ô tiền chốt debit hiện đủ dòng con có nhãn', () => {
  it('Cước phải thu stacks Cước thu · Lạch Huyện · Phụ PS · Phát sinh (CUS)', () => {
    render(<table><tbody><tr>{cellFor('cucPhaiThu')}</tr></tbody></table>);
    for (const label of ['Cước thu', 'Lạch Huyện', 'Phụ PS', 'Phát sinh (CUS)']) {
      expect(screen.getByText(label), `dòng con ${label} hiện đủ`).toBeTruthy();
    }
  });

  it('Cước phải trả stacks Cước trả ĐV · Lạch Huyện ĐV · Phát sinh ĐV · Phí RU', () => {
    render(<table><tbody><tr>{cellFor('cucPhaiTra')}</tr></tbody></table>);
    for (const label of ['Cước trả ĐV', 'Lạch Huyện ĐV', 'Phát sinh ĐV', 'Phí RU']) {
      expect(screen.getByText(label), `dòng con ${label} hiện đủ`).toBeTruthy();
    }
  });

  it('Tổng trả & Chi phí ngoài stacks both labeled lines', () => {
    render(<table><tbody><tr>{cellFor('tongTraChiPhiNgoai')}</tr></tbody></table>);
    expect(screen.getByText('Tổng trả')).toBeTruthy();
    expect(screen.getByText('Chi phí ngoài')).toBeTruthy();
  });
});

describe('PM 30/11 v2 Câu 2 — không nén dòng 40–52px làm mất thành phần tiền', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/pages/accounting/AccountingDebitClosePage.css'), 'utf8');
  /** Declarations only — comments document deleted rules and must never
   *  satisfy (or trip) a pin about declarations. */
  const decls = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleBody = (selector: string): string => {
    const match = css.match(new RegExp(String.raw`${selector}\s*\{([^}]*)\}`));
    expect(match, `rule ${selector} present`).toBeTruthy();
    return match![1];
  };

  it('.debit-money-group is auto-height — no height clamp, no clip', () => {
    const body = ruleBody(String.raw`\.debit-money-group`);
    expect(body).toMatch(/display:\s*grid/);
    expect(body).not.toMatch(/height|max-height|overflow/);
  });

  it('no board rule carries a 40–52px height floor on rows or cells', () => {
    expect(decls).not.toMatch(/\.debit-board[^{}]*\{[^}]*(?:min-height|height|max-height):\s*(?:4[0-9]|5[0-2])px/);
  });

  it('the stacked money lines stay grid rows, never clipped', () => {
    const body = ruleBody(String.raw`\.debit-line\b`);
    expect(body).not.toMatch(/overflow:\s*hidden/);
  });
});

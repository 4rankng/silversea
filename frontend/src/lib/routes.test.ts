import { describe, it, expect } from 'vitest';
import { CONFIG_ITEMS } from '../data/searchRegistry';
import { homeForRole, routes, titleForPath } from './routes';

describe('titleForPath destination labels and route precedence', () => {
  const cases: Record<string, string> = {
    '/dashboard': 'Tổng quan',
    '/dispatch': 'Kế hoạch tổng quát',
    '/dispatch-detail': 'Kế hoạch Chi tiết Xe', // exact-match rule must beat the /dispatch startsWith rule
    '/fleet': 'Đội xe',
    '/fleet/5/tires': 'Lốp xe đầu kéo',
    '/fleet/trailers/7/tires': 'Lốp rơ-moóc',
    '/trips': 'Sổ chuyến đi',
    '/trips/new': 'Tạo chuyến đi',
    '/trips/123': 'Chi tiết chuyến đi',
    '/trips/123/edit': 'Sửa chuyến đi',
    '/finance': 'Báo cáo lãi lỗ',
    '/accounting': 'Tổng quan',
    '/accounting/chot-debit': 'Kiểm soát lô hàng',
    '/accounting/ghep-bo-debit': 'Ghép bộ Debit',
    '/accounting/deposit-tracker': 'Theo dõi hoàn cược',
    '/accounting/receipt-tracking': 'Theo dõi phiếu thu',
    '/accounting/hoan-ung': 'Đối soát chi phí',
    '/accounting/invoice-tracking': 'Theo dõi hóa đơn',
    '/accounting/phoi-phieu': 'Kiểm soát phơi phiếu',
    '/accounting/expenses': 'Chi phí phát sinh',
    '/profit': 'Phân chia lợi nhuận',
    '/debt': 'Công nợ phải thu',
    '/debt/5': 'Công nợ phải thu',
    '/payables': 'Công nợ phải trả',
    '/payables/9': 'Công nợ phải trả',
    '/expenses/new': 'Ghi nhận chi phí',
    '/expenses/7/edit': 'Sửa chi phí',
    '/expenses': 'Chi phí phát sinh',
    '/suppliers': 'Nhà cung cấp',
    '/penalties': 'Kỷ luật',
    '/my-penalties': 'Kỷ luật',
    '/customers': 'Khách hàng',
    '/config/routes': 'Tuyến đường',
    '/routes': 'Tuyến đường', // legacy redirect path → still resolves via legacy alias rule
    '/config/debit-note-templates': 'Mẫu giấy báo nợ',
    '/config/debit-note-templates/new': 'Mẫu giấy báo nợ',
    '/config/debit-note-templates/7': 'Mẫu giấy báo nợ',
    '/config': 'Cấu hình hệ thống',
    '/config/quotations': 'Báo giá',
    '/config/trucks': 'Xe đầu kéo',
    '/config/fuel': 'Định mức nhiên liệu',
    '/config/salary-periods': 'Kỳ lương',
    '/users': 'Người dùng',
    '/audit-logs': 'Nhật ký người dùng',
    '/portal/shipments': 'Lô hàng của tôi',
    '/portal/shipments/9': 'Chi tiết lô hàng',
    '/portal/debit-notes': 'Giấy báo nợ',
    '/portal/statement': 'Sao kê công nợ',
    '/shipments/new': 'Tạo lô hàng',
    '/shipments/1578/edit': 'Sửa lô hàng',
    '/shipments/1578': 'Chi tiết lô hàng',
    '/my-trips': 'Hành trình',
    '/my-trips/3': 'Hành trình',
    '/my-earnings': 'Thu nhập',
    '/ops': 'Tổng quan Ops', // exact-match rule — must not inherit any /ops/* title
    '/my-forwarder-trips': 'Chuyến đi',
    '/my-advances': 'Tạm ứng',
    '/my-settlements': 'Phiếu thanh toán',
    '/my-settlements/new': 'Phiếu thanh toán',
    '/my-settlements/9': 'Chi tiết phiếu thanh toán',
    '/settlements/25': 'Chi tiết phiếu thanh toán',
    '/advances': 'Tạm ứng & hoàn ứng',
    '/admin/advance-settlements': 'Tạm ứng & hoàn ứng',
    '/salary': 'Lương & Chấm công',
    '/': 'TransTing', // no match → app default
    '/totally-unknown': 'TransTing',
  };

  it.each(Object.entries(cases))('%s → %s', (path, expected) => {
    expect(titleForPath(path)).toBe(expected);
  });
});

describe('homeForRole', () => {
  it('routes CUSTOMER users to the customer portal home', () => {
    expect(homeForRole('CUSTOMER')).toBe('/portal/shipments');
  });

  it('routes CUS users to their assigned shipment queue', () => {
    expect(homeForRole('CUS')).toBe('/shipments');
  });

  it('routes ACCOUNTANT users to the dedicated accounting workspace', () => {
    expect(homeForRole('ACCOUNTANT')).toBe('/accounting');
  });

  it('routes ADMIN users to the system configuration workspace', () => {
    expect(homeForRole('ADMIN')).toBe('/config');
  });

  it('keeps MANAGER users on the management dashboard', () => {
    expect(homeForRole('MANAGER')).toBe('/dashboard');
  });

  it('routes DISPATCHER users to the dispatch workspace', () => {
    expect(homeForRole('DISPATCHER')).toBe('/dispatch');
  });

  it('routes OPS and legacy FORWARDER users to Kế hoạch làm hàng (SIL-730 — /my-orders retired)', () => {
    expect(homeForRole('OPS')).toBe('/ops/orders');
    expect(homeForRole('FORWARDER')).toBe('/ops/orders');
  });
});

/**
 * Live tracking was removed from the product. Keep the dead route constant
 * from coming back: no ROUTES value may reference /dispatch/live-tracking.
 */
describe('removed live-tracking route stays removed', () => {
  const flatten = (value: unknown, prefix = ''): string[] => {
    if (typeof value === 'string') return [prefix ? `${prefix}.${value}` : value];
    if (typeof value === 'function') return [];
    if (value && typeof value === 'object') {
      return Object.entries(value).flatMap(([k, v]) => flatten(v, prefix ? `${prefix}.${k}` : k));
    }
    return [];
  };

  it('no route value references /dispatch/live-tracking', () => {
    const offenders = flatten(routes).filter((v) => v.endsWith('/dispatch/live-tracking'));
    expect(offenders, `stale live-tracking route constants: ${offenders.join(', ')}`).toEqual([]);
  });
});

describe('specific navigation context', () => {
  it.each(CONFIG_ITEMS.filter(item => item.path.startsWith('/config/') && !['/config/routes','/config/debit-note-templates'].includes(item.path)))('names $path from the registered configuration destination', item => { expect(titleForPath(item.path)).toBe(item.label); });
  it('names OPS destinations rather than the brand fallback', () => { expect(titleForPath('/ops/wallet')).toBe('Quỹ tạm ứng'); expect(titleForPath('/ops/orders')).not.toBe('TransTing'); expect(titleForPath('/ops/fleet-tracking')).not.toBe('TransTing'); });
});

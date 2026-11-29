// THROWAWAY — SIL-1280 (id 1576) real getDebitMergeBoard smoke against the
// dev DB via the EDITED source (fresh tsx compile). Deleted after use.
import { getDebitMergeBoard } from './src/services/debit-merge.service';

const board = await getDebitMergeBoard({});
const items = board.items as Array<Record<string, unknown>>;
const withFactory = items.filter((x) => String(x.factoryName ?? '').trim() !== '');
const withRoute = items.filter((x) => String(x.routeName ?? '').trim() !== '');
const filled = items.filter((x) => String(x.factoryName ?? '').trim() !== '' || String(x.routeName ?? '').trim() !== '');
console.log(JSON.stringify({
  total: items.length,
  withFactory: withFactory.length,
  withRoute: withRoute.length,
  samples: filled.slice(0, 6).map((x) => ({ code: x.code, factoryName: x.factoryName, routeName: x.routeName })),
}, null, 2));

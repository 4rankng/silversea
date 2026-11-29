import { ApiError } from './errors';
import { raceWithTimeout, TimeoutError } from './withTimeout';

/** ENV-02 — one staging login answered 504 Gateway Time-out (nginx read
 *  window 60s / connect 10s) and succeeded on manual retry. The login call
 *  gets the resilience the ticket asks for: ONE automatic retry on the
 *  failure classes where a retry is safe (gateway errors 502/503/504, a
 *  stalled response, a dropped connection), a bounded wait that fails
 *  BEFORE the proxy's 60s window, and a clear Vietnamese failure instead
 *  of a silent hang. Business rejections (4xx) are never retried. */
export const LOGIN_TIMEOUT_MS = 20_000;
const LOGIN_RETRY_DELAY_MS = 600;

/** Static lookup (Record per the lookup-table rule): the gateway-family
 *  statuses nginx emits when the upstream is cold, restarting or slow. */
const GATEWAY_STATUS: Record<number, true> = { 502: true, 503: true, 504: true };

const SLOW_LOGIN_MESSAGE = 'Máy chủ phản hồi quá chậm khi đăng nhập (hết thời gian chờ). Vui lòng thử lại.';
const GATEWAY_LOGIN_MESSAGE = 'Không kết nối được máy chủ đăng nhập (lỗi cổng hoặc mạng). Vui lòng thử lại.';

function isRetryableLoginFailure(error: unknown): boolean {
  if (error instanceof TimeoutError) return true;
  if (error instanceof TypeError) return true; // fetch network failure
  return error instanceof ApiError && GATEWAY_STATUS[error.status] === true;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

/** Run the login POST with one retry + timeout. The losing timed-out
 *  request is not aborted (the transport stays write-untouched, see
 *  withTimeout.ts) — a login is safe to repeat. */
export async function loginWithResilience<T>(
  post: () => Promise<T>,
  options: { timeoutMs?: number; retryDelayMs?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? LOGIN_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? LOGIN_RETRY_DELAY_MS;
  for (let attempt = 0; ; attempt++) {
    try {
      return await raceWithTimeout(post(), timeoutMs);
    } catch (error) {
      if (attempt >= 1 || !isRetryableLoginFailure(error)) {
        // "nếu backend chậm thì fail rõ ràng" — every failure names what
        // happened and that retrying is the recovery.
        if (error instanceof TimeoutError) throw new ApiError(504, { code: 'LOGIN_TIMEOUT' }, SLOW_LOGIN_MESSAGE);
        if (error instanceof TypeError) throw new ApiError(502, { code: 'LOGIN_GATEWAY' }, GATEWAY_LOGIN_MESSAGE);
        if (error instanceof ApiError && GATEWAY_STATUS[error.status] === true) {
          throw new ApiError(error.status, { code: 'LOGIN_GATEWAY' }, GATEWAY_LOGIN_MESSAGE);
        }
        throw error;
      }
      await delay(retryDelayMs);
    }
  }
}

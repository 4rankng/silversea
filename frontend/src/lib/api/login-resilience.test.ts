import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './errors';
import { loginWithResilience } from './login-resilience';

// ENV-02 — one staging login answered 504 Gateway Time-out and succeeded on
// manual retry. The login POST carries its own policy: ONE automatic retry
// where retry is safe (gateway 502/503/504, dropped connection, stalled
// response), a bounded wait that fails before nginx's 60s read window, and a
// clear Vietnamese failure ("fail rõ ràng") either way. Business rejections
// are never retried.
const opts = { timeoutMs: 60, retryDelayMs: 1 };

describe('ENV-02 — login resilience (one retry on gateway/dropped/slow)', () => {
  it('a clean login passes through untouched', async () => {
    const post = vi.fn().mockResolvedValue({ token: 't' });
    await expect(loginWithResilience(post, opts)).resolves.toEqual({ token: 't' });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a 504 is retried once and the retry result wins (the QA repro)', async () => {
    const post = vi.fn()
      .mockRejectedValueOnce(new ApiError(504, {}, '504 Gateway Time-out'))
      .mockResolvedValueOnce({ token: 't' });
    await expect(loginWithResilience(post, opts)).resolves.toEqual({ token: 't' });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a dropped connection (TypeError) is retried once', async () => {
    const post = vi.fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce({ token: 't' });
    await expect(loginWithResilience(post, opts)).resolves.toEqual({ token: 't' });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('two gateway failures surface ONE clear message and never loop', async () => {
    const post = vi.fn().mockRejectedValue(new ApiError(504, {}, '504 Gateway Time-out'));
    const failure = await loginWithResilience(post, opts).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 504, message: expect.stringContaining('Vui lòng thử lại') });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('a business rejection (401) is never retried — wrong credentials stay instant', async () => {
    const post = vi.fn().mockRejectedValue(new ApiError(401, {}, 'Thông tin đăng nhập không hợp lệ'));
    const failure = await loginWithResilience(post, opts).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    expect(failure).toMatchObject({ status: 401 });
    expect(post).toHaveBeenCalledTimes(1);
  });

  it('a stalled response fails clearly as SLOW, after exactly one retry', async () => {
    const never = vi.fn().mockImplementation(() => Promise.withResolvers<unknown>().promise);
    const failure = await loginWithResilience(never, opts).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiError);
    // "nếu backend chậm thì fail rõ ràng" — the message names the slow server.
    expect(failure).toMatchObject({ status: 504, message: expect.stringContaining('quá chậm') });
    expect(never).toHaveBeenCalledTimes(2);
  });
});

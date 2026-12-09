import { afterEach, describe, expect, it } from 'vitest';
import { randomId } from './random-id';

// SIL-1535 — the generator must survive engines without crypto.randomUUID
// (older driver-phone WebViews) and without any crypto at all (plain-HTTP
// secure-context absence), because the driver expense save used to throw on
// key generation before the request fired.
const originalCrypto = globalThis.crypto;

afterEach(() => {
  Object.defineProperty(globalThis, 'crypto', {
    value: originalCrypto,
    configurable: true,
    writable: true,
  });
});

describe('randomId', () => {
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it('returns a v4-shaped uuid on the modern path', () => {
    expect(randomId()).toMatch(UUID_V4);
    expect(randomId()).not.toBe(randomId());
  });

  it('falls back to getRandomValues when randomUUID is missing', () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: (bytes: Uint8Array) => bytes.fill(7) },
      configurable: true,
      writable: true,
    });
    expect(randomId()).toMatch(UUID_V4);
  });

  it('still returns a v4-shaped key without any crypto object', () => {
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(randomId()).toMatch(UUID_V4);
  });
});

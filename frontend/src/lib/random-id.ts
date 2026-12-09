/**
 * SIL-1535 — the app-wide UUID generator.
 *
 * `crypto.randomUUID()` exists only in secure contexts (HTTPS / localhost)
 * AND only on newer engines (Chrome 92+ / Safari 15.4+). A driver phone on an
 * older WebView, or any plain-HTTP origin, gets `undefined` here. Call sites
 * that generated their Idempotency-Key outside a try/catch then threw before
 * the request fired and the `void save(...)` submit handler swallowed the
 * rejection — "thêm chi phí mới không lưu được" with no error, no busy state.
 *
 * Every transaction/row key goes through this one generator: same v4 wire
 * shape the backend idempotency contract already stores, so existing rows and
 * keys stay compatible.
 */
export function randomId(): string {
  const cryptoObj = globalThis.crypto;
  if (typeof cryptoObj?.randomUUID === 'function') return cryptoObj.randomUUID();
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const bytes = cryptoObj.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 0x0f) | 0x40;
    bytes[8] = (bytes[8]! & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
    return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
  }
  // Math.random last resort — same v4 shape; keys are one-off per action, so
  // the weaker entropy never becomes an idempotency collision in practice.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

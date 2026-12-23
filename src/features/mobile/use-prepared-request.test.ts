import { describe, expect, it } from 'vitest';

import { visibleLinkError } from './use-prepared-request';

describe('visibleLinkError', () => {
  const missing = { ok: false as const, error: 'Connect first', missingSession: true };

  it('hides the missing session only while the relay can send', () => {
    expect(visibleLinkError(missing, false)).toBe('Connect first');
    expect(visibleLinkError(missing, true)).toBeNull();
  });

  it('keeps every other error', () => {
    expect(visibleLinkError({ ok: false, error: 'Payload is too large', missingSession: false }, true)).toBe('Payload is too large');
    expect(visibleLinkError(null, false)).toBeNull();
  });
});

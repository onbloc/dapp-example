import { describe, expect, it } from 'vitest';

import { LaunchSlot, maxLinkAge, MAX_LINK_AGE_MS } from './launch-slot';

const link = (id: string, expiresAt?: number) => ({ url: id, payload: { expiresAt } });

describe('LaunchSlot', () => {
  const token = {};

  it('hands a link out once', () => {
    const slot = new LaunchSlot<ReturnType<typeof link>>();
    slot.put(link('a', 600_000), token, 0);

    expect(slot.take(token, 1)?.url).toBe('a');
    expect(slot.take(token, 1)).toBeNull();
  });

  it('never hands out a link built from other inputs', () => {
    const slot = new LaunchSlot<ReturnType<typeof link>>();
    slot.put(link('a', 600_000), token, 0);

    expect(slot.take({}, 1)).toBeNull();
  });

  it('refuses a link that has sat for too long', () => {
    const slot = new LaunchSlot<ReturnType<typeof link>>();
    slot.put(link('a', 600_000), token, 0);
    expect(slot.take(token, MAX_LINK_AGE_MS + 1)).toBeNull();

    // A short expiry leaves half of it for the wallet.
    slot.put(link('b', 60_000), token, 0);
    expect(slot.take(token, 30_001)).toBeNull();
    slot.put(link('c', 60_000), token, 0);
    expect(slot.take(token, 30_000)?.url).toBe('c');
  });

  it('keeps a link without expiry for the maximum age', () => {
    expect(maxLinkAge(undefined, 0)).toBe(MAX_LINK_AGE_MS);
  });
});

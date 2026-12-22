import { describe, expect, it } from 'vitest';

import { DEFAULT_QUICK_CHAIN, isGnoAddress, QUICK_CHAINS, resolveLinkBase, resolveQuickChain, resolveQuickMode } from './quick-links';

describe('quick links', () => {
  it('defaults to dev.gnoswap and accepts only the listed chains', () => {
    expect(DEFAULT_QUICK_CHAIN).toBe('dev.gnoswap');
    expect(QUICK_CHAINS.map(network => network.chainId)).toEqual(['dev.gnoswap', 'gnoland-1', 'onyx-1']);
    expect(QUICK_CHAINS.every(network => network.rpc)).toBe(true);
    expect(resolveQuickChain('onyx-1')).toBe('onyx-1');
    expect(resolveQuickChain('gnoland-1')).toBe('gnoland-1');
    expect(resolveQuickChain('atomone-1')).toBe('dev.gnoswap');
    expect(resolveQuickChain(null)).toBe('dev.gnoswap');
  });

  it('defaults to the QR mode and accepts only relay as the other mode', () => {
    expect(resolveQuickMode(null)).toBe('qr');
    expect(resolveQuickMode('qr')).toBe('qr');
    expect(resolveQuickMode('relay')).toBe('relay');
    expect(resolveQuickMode('other')).toBe('qr');
  });

  it('defaults to adena://request and accepts only https as the other link base', () => {
    expect(resolveLinkBase(null)).toBe('app');
    expect(resolveLinkBase('https')).toBe('https');
    expect(resolveLinkBase('other')).toBe('app');
  });

  it('checks the shape of a gno address', () => {
    expect(isGnoAddress('g1ffzxha57dh0qgv9ma5v393ur0zexfvp6lsjpae')).toBe(true);
    expect(isGnoAddress('g1abc')).toBe(false);
    expect(isGnoAddress('cosmos1ffzxha57dh0qgv9ma5v393ur0zexfvp6lsjp')).toBe(false);
  });
});

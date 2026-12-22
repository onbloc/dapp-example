import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { decodeBase64Url, encodeBase64Url } from '@/lib/base64url';

import {
  assertMessages,
  buildRequestUrl,
  parseDappSession,
  parseResponseParam,
  readResponseFragment,
  validateCallback,
  validatePayload,
  validateSignArbitrary,
  type DappRequestPayload,
} from './protocol';

const KEY_BYTES = Buffer.from(Array.from({ length: 32 }, (_, index) => 255 - index));
const session = { id: 'sess_-1', key: KEY_BYTES.toString('base64url') };
const macOf = (value: string) => createHmac('sha256', KEY_BYTES).update(value, 'utf8').digest('base64url');

const signed: DappRequestPayload = {
  version: 2,
  id: 'req-9',
  method: 'sign-and-broadcast',
  dapp: { name: 'Example 테스트' },
  chainId: 'gnoland-1',
  expiresAt: 1_000,
  params: { messages: [{ type: '/bank.MsgSend', value: {} }] },
};

const payload: DappRequestPayload = {
  version: 2,
  id: 'req-1',
  method: 'connect',
  callback: 'https://onbloc.github.io/dapp-example/mobile',
  dapp: { name: 'Example 테스트' },
  chainId: 'gnoland-1',
};

describe('base64url', () => {
  it('round-trips UTF-8 without padding or URL-unsafe characters', () => {
    const encoded = encodeBase64Url('{"memo":"한글 ✓ ??>>"}');
    expect(encoded).not.toMatch(/[+/=]/);
    expect(decodeBase64Url(encoded)).toBe('{"memo":"한글 ✓ ??>>"}');
  });
});

describe('buildRequestUrl', () => {
  const payloadParam = (url: string) => url.split('payload=')[1].split('&')[0];

  it('encodes the payload into an adena://request link without a session for connect', async () => {
    const url = await buildRequestUrl(payload, { session });
    expect(url.startsWith('adena://request?payload=')).toBe(true);
    expect(url).not.toMatch(/&session=|&mac=/);
    expect(JSON.parse(decodeBase64Url(payloadParam(url)))).toEqual(payload);
  });

  it.each([
    ['app', 'adena://request?payload='],
    ['https', 'https://adena.app/request?payload='],
  ] as const)('signs a request on the %s base', async (base, prefix) => {
    const url = await buildRequestUrl(signed, { base, session });
    expect(url.startsWith(prefix)).toBe(true);
    const value = new URL(url).searchParams.get('payload')!;
    expect(url).toBe(`${prefix}${value}&session=sess_-1&mac=${macOf(value)}`);
  });

  it.each(['sign-and-broadcast', 'sign-transaction', 'sign-arbitrary'] as const)('refuses %s without a session', async method => {
    await expect(buildRequestUrl({ ...signed, method } as DappRequestPayload)).rejects.toThrow(/Connect first/);
  });

  it('rejects payloads above the wallet limit', async () => {
    await expect(buildRequestUrl({ ...payload, dapp: { name: 'x'.repeat(70_000) } })).rejects.toThrow(/accepts up to/);
  });
});

describe('validateCallback', () => {
  it.each(['https://example.com/cb', 'https://localhost:5173/mobile', 'https://a.b.c/x?y=1'])('accepts %s', url => {
    expect(validateCallback(url)).toBeNull();
  });

  it.each(['http://example.com', 'javascript:alert(1)', 'https://exa\\mple.com', 'https://例え.jp', 'adena://request'])('rejects %s', url => {
    expect(validateCallback(url)).not.toBeNull();
  });

  it.each(['https://a.b.c/x?y=1#z', 'https://a.b.c/x#', 'https://a.b.c#response=x'])('rejects the fragment in %s', url => {
    expect(validateCallback(url)).toMatch(/#/);
  });
});

describe('readResponseFragment', () => {
  it('reads the response from the fragment only', () => {
    expect(readResponseFragment('#response=abc_-1')).toBe('abc_-1');
    expect(readResponseFragment('')).toBeNull();
    expect(readResponseFragment('#group-account')).toBeNull();
  });
});

describe('parseDappSession', () => {
  it('accepts base64url id and key', () => {
    expect(parseDappSession({ ...session, extra: 1 })).toEqual(session);
  });

  it.each([undefined, null, 'x', {}, { id: 'a' }, { id: 'a&b', key: session.key }, { id: 'a', key: 'a+b/' }, { id: 'a', key: 'abcde' }, { id: '', key: '' }])(
    'rejects %j',
    value => {
      expect(parseDappSession(value)).toBeNull();
    },
  );
});

describe('parseResponseParam', () => {
  it('decodes a wallet response', () => {
    const response = { requestId: 'req-1', status: 'success', data: { address: 'g1abc' } };
    expect(parseResponseParam(encodeBase64Url(JSON.stringify(response)))).toEqual(response);
  });

  it('rejects malformed responses', () => {
    expect(() => parseResponseParam(encodeBase64Url('{"status":"ok"}'))).toThrow(/Malformed/);
  });

  it('does not quote the answer in the error', () => {
    expect(() => parseResponseParam(encodeBase64Url('{"key":"SECRET" oops'))).toThrow(/^Malformed wallet response$/);
  });
});

describe('assertMessages', () => {
  it('enforces 1..16 messages', () => {
    expect(() => assertMessages([])).toThrow();
    expect(() => assertMessages(Array.from({ length: 17 }, () => ({ type: '/bank.MsgSend', value: {} })))).toThrow(/16/);
    expect(assertMessages([{ type: '/bank.MsgSend', value: {} }])).toHaveLength(1);
  });
});

describe('validatePayload', () => {
  const now = 1_000_000;
  const tx: DappRequestPayload = {
    version: 2,
    id: 'req-2',
    method: 'sign-and-broadcast',
    callback: 'https://onbloc.github.io/dapp-example/mobile',
    dapp: { name: 'Example', url: 'https://onbloc.github.io/dapp-example/' },
    chainId: 'gnoland-1',
    expiresAt: now + 60_000,
    params: { messages: [{ type: '/bank.MsgSend', value: {} }] },
  };

  it('lets connect skip the expiry', () => {
    expect(validatePayload(payload, now)).toBeNull();
  });

  it('requires an expiry within 24 h on every other method', () => {
    expect(validatePayload({ ...tx, expiresAt: undefined }, now)).toMatch(/expiresAt is required/);
    expect(validatePayload({ ...tx, expiresAt: now + 24 * 3600_000 + 1 }, now)).toMatch(/24 hours/);
    expect(validatePayload({ ...tx, expiresAt: now + 24 * 3600_000 }, now)).toBeNull();
  });

  it('leaves the callback out of sign-and-broadcast only', () => {
    expect(validatePayload({ ...tx, callback: undefined }, now)).toBeNull();
    expect(validatePayload({ ...tx, callback: undefined, dapp: { name: 'Example', url: 'http://localhost:5173/' } }, now)).toBeNull();
    expect(validatePayload({ ...tx, method: 'sign-transaction', callback: undefined }, now)).toMatch(/callback is required/);
  });

  it('bounds the request id and the dApp name', () => {
    expect(validatePayload({ ...payload, id: 'x'.repeat(129) }, now)).toMatch(/id/);
    expect(validatePayload({ ...payload, dapp: { name: 'x'.repeat(65) } }, now)).toMatch(/dApp name/);
  });
});

describe('validateSignArbitrary', () => {
  const params = { signer: 'g1abc', data: 'Sign in\nNonce: 1', purpose: 'auth/SignIn' };

  it('accepts a message with line feeds', () => {
    expect(validateSignArbitrary(params)).toBeNull();
  });

  it.each([
    ['an empty message', { data: '' }, /required/],
    ['a tab', { data: 'a\tb' }, /control character/],
    ['U+2028', { data: 'a\u2028b' }, /control character/],
    ['an unpaired surrogate', { data: 'a\uD800b' }, /surrogate/],
    ['more than 4096 bytes', { data: '가'.repeat(1366) }, /4096/],
    ['an empty purpose', { purpose: '' }, /purpose/],
    ['a purpose with a space', { purpose: 'auth SignIn' }, /purpose/],
    ['a purpose over 64 characters', { purpose: 'a'.repeat(65) }, /purpose/],
  ])('rejects %s', (_name, patch, error) => {
    expect(validateSignArbitrary({ ...params, ...patch })).toMatch(error);
  });
});

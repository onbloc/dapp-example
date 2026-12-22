import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { historyStore } from '@/features/history/history.store';
import { encodeBase64Url } from '@/lib/base64url';

import { MOBILE_ACTION_GROUPS } from './actions';
import { draftRequest, forgetAccount, handleCallback, prepareRequest, recordRequest } from './mobile.service';
import { dappSessionsStore, deleteDappSession, mobileSessionStore, mobileSettingsStore, saveDappSession } from './mobile.store';
import type { DeepLinkAction } from '@/core/action';

import type { DappRequestPayload, TransactionParams } from './protocol';

const paramsOf = (payload: DappRequestPayload) => ('params' in payload ? (payload.params as TransactionParams) : undefined);
const action = (id: string) => MOBILE_ACTION_GROUPS.flatMap(group => group.actions).find(item => item.id === id) as DeepLinkAction;
const encode = (value: unknown) => encodeBase64Url(JSON.stringify(value));

const SESSION = { id: 'sess-1', key: encodeBase64Url('k'.repeat(32)) };
const SECRET = encodeBase64Url('s'.repeat(32));

// Sends a Connect and answers it, as the wallet would.
const connectAs = async (address: string, session: unknown) => {
  const connect = action('mobile-connect');
  const prepared = await prepareRequest(connect, connect.defaults);
  recordRequest(connect, connect.defaults, prepared);
  const answer = encode({ requestId: prepared.payload.id, status: 'success', data: { address, session } });
  return { answer, result: handleCallback(answer) };
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

beforeEach(() => {
  // The deployed base path; vitest serves from / otherwise.
  vi.stubEnv('BASE_URL', '/dapp-example/');
  historyStore.set([]);
  mobileSessionStore.set(null);
  dappSessionsStore.set({ g1from: SESSION, g1abc: SESSION, g1new: SESSION });
  mobileSettingsStore.set({ callback: 'https://onbloc.github.io/dapp-example/mobile', dappName: 'Test', expiresInMinutes: '10' });
});

describe('mobile deep link flow', () => {
  it('records a pending connect and completes it from the callback, saving the session', async () => {
    const connect = action('mobile-connect');
    const prepared = await prepareRequest(connect, connect.defaults);
    recordRequest(connect, connect.defaults, prepared);

    expect(historyStore.get()[0]).toMatchObject({ status: 'pending', requestId: prepared.payload.id });

    const result = handleCallback(encode({ requestId: prepared.payload.id, status: 'success', data: { address: 'g1abc', chainId: 'gnoland-1' } }));

    expect(result.entry?.status).toBe('success');
    expect(historyStore.get()).toHaveLength(1);
    expect(mobileSessionStore.get()).toMatchObject({ address: 'g1abc', chainId: 'gnoland-1' });
  });

  it('keeps an unknown response as an unmatched entry without touching the session', async () => {
    const result = handleCallback(encode({ requestId: 'req-other', status: 'success', data: { address: 'g1evil' } }));

    expect(result.entry).toBeUndefined();
    expect(historyStore.get()[0]).toMatchObject({ actionId: 'unmatched-callback', requestId: 'req-other' });
    expect(mobileSessionStore.get()).toBeNull();
  });

  it('marks a rejected request as failure', async () => {
    const send = action('mobile-send');
    const values = { ...send.defaults, from: 'g1from', to: 'g1to', amount: '1' };
    const prepared = await prepareRequest(send, values);
    recordRequest(send, values, prepared);

    handleCallback(encode({ requestId: prepared.payload.id, status: 'failure', error: { code: 'USER_REJECTED', message: 'User rejected the request' } }));

    expect(historyStore.get()[0].status).toBe('failure');
  });

  it('refuses to build a request with a non-https callback', async () => {
    mobileSettingsStore.set(prev => ({ ...prev, callback: 'http://localhost:5173/mobile' }));
    const connect = action('mobile-connect');
    await expect(prepareRequest(connect, connect.defaults)).rejects.toThrow(/https/);
  });

  it('omits an empty callback only for sign-and-broadcast', async () => {
    const send = action('mobile-send');
    const values = { ...send.defaults, from: 'g1from', to: 'g1to', amount: '1' };

    expect((await prepareRequest(send, values, { callback: '' })).payload).not.toHaveProperty('callback');
    expect(() => draftRequest(send, { ...values, mode: 'sign-transaction' }, { callback: '' })).toThrow(/https/);
    const connect = action('mobile-connect');
    expect(() => draftRequest(connect, connect.defaults, { callback: '' })).toThrow(/https/);
  });

  it('builds a send transaction with the fee only when both values are set', async () => {
    const send = action('mobile-send');
    const base = { ...send.defaults, from: 'g1from', to: 'g1to', amount: '5', denom: 'ugnot' };

    expect(paramsOf(draftRequest(send, base))).toEqual({
      messages: [{ type: '/bank.MsgSend', value: { from_address: 'g1from', to_address: 'g1to', amount: '5ugnot' } }],
      memo: '',
    });
    expect(paramsOf(draftRequest(send, { ...base, gasWanted: '100000', gasFee: '1000ugnot' }))).toMatchObject({ gasWanted: '100000', gasFee: '1000ugnot' });
  });

  it('converts a Document and overrides every signer', async () => {
    const doc = action('mobile-document');
    const document = JSON.stringify({
      msgs: [{ type: '/vm.m_call', value: { caller: 'g1old', pkg_path: 'gno.land/r/demo/counter', func: 'Increment', args: [], send: '' } }],
      fee: { gas: '200000', amount: [{ amount: '2000', denom: 'ugnot' }] },
      chain_id: 'onyx-1',
      memo: 'hi',
    });
    const { payload } = await prepareRequest(doc, { ...doc.defaults, signer: 'g1new', document });

    expect(payload).toMatchObject({ method: 'sign-and-broadcast', chainId: 'onyx-1', params: { memo: 'hi', gasWanted: '200000', gasFee: '2000ugnot' } });
    expect(paramsOf(payload)?.messages[0].value.caller).toBe('g1new');
  });

  it('leaves the expiry out of a connect only when it is 0', async () => {
    const connect = action('mobile-connect');
    const send = action('mobile-send');
    const values = { ...send.defaults, from: 'g1from', to: 'g1to', amount: '1' };

    expect(draftRequest(connect, connect.defaults, { expiresInMinutes: '0' })).not.toHaveProperty('expiresAt');
    expect(() => draftRequest(send, values, { expiresInMinutes: '0' })).toThrow(/1 to 1440/);
    expect(() => draftRequest(send, values, { expiresInMinutes: '1441' })).toThrow(/1 to 1440/);
    expect(draftRequest(send, values, { expiresInMinutes: '1440' }).expiresAt).toBeLessThanOrEqual(Date.now() + 24 * 3600_000);
  });

  it('builds a sign-arbitrary request with an expiry and the https callback', async () => {
    const sign = action('mobile-sign-arbitrary');
    const { payload } = await prepareRequest(sign, { ...sign.defaults, signer: 'g1abc' });

    expect(payload).toMatchObject({
      method: 'sign-arbitrary',
      callback: 'https://onbloc.github.io/dapp-example/mobile',
      params: { signer: 'g1abc', data: 'Sign in to Adena dApp Example', purpose: 'auth/SignIn' },
    });
    expect(payload.expiresAt).toBeGreaterThan(Date.now());
    expect(() => draftRequest(sign, { ...sign.defaults, signer: 'g1abc', purpose: 'sign in' })).toThrow(/purpose/);
    expect(() => draftRequest(sign, { ...sign.defaults, signer: 'g1abc' }, { callback: '' })).toThrow(/https/);
  });

  it('sends a callback-less broadcast from a page without https, signed with the session', async () => {
    const send = action('mobile-send');
    const values = { ...send.defaults, from: 'g1from', to: 'g1to', amount: '1' };
    const location = window.location;

    Object.defineProperty(window, 'location', { value: new URL('http://localhost:5173/mobile'), configurable: true });
    try {
      const { url } = await prepareRequest(send, values, { callback: '' });
      expect(url).toMatch(/&session=sess-1&mac=[A-Za-z0-9_-]{43}$/);
    } finally {
      Object.defineProperty(window, 'location', { value: location, configurable: true });
    }
  });
});

describe('dApp session', () => {
  const send = () => action('mobile-send');
  const sendValues = (from: string) => ({ ...send().defaults, from, to: 'g1to', amount: '1' });

  beforeEach(() => dappSessionsStore.set({}));

  it('is stored per account on a connect answer and signs later requests', async () => {
    await connectAs('g1from', { id: 'first', key: SECRET });
    await connectAs('g1other', { id: 'other', key: SECRET });
    expect((await prepareRequest(send(), sendValues('g1from'))).url).toContain('&session=first&mac=');

    await connectAs('g1from', { id: 'second', key: SECRET });
    expect((await prepareRequest(send(), sendValues('g1from'))).url).toContain('&session=second&mac=');
    expect((await prepareRequest(send(), sendValues('g1other'))).url).toContain('&session=other&mac=');
  });

  it('blocks sending for an account without one', async () => {
    await connectAs('g1from', { id: 'first', key: SECRET });

    await expect(prepareRequest(send(), sendValues('g1stranger'))).rejects.toThrow(/Connect first/);
    await expect(prepareRequest(send(), sendValues('constructor'))).rejects.toThrow(/Connect first/);
    const sign = action('mobile-sign-arbitrary');
    await expect(prepareRequest(sign, { ...sign.defaults, signer: 'g1stranger' })).rejects.toThrow(/Connect first/);
  });

  it('keeps the key out of the history and the returned answer', async () => {
    const { result } = await connectAs('g1from', { id: 'first', key: SECRET });

    expect(JSON.stringify(historyStore.get())).not.toContain(SECRET);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('is not taken from an unmatched answer, whose key is hidden as well', () => {
    const result = handleCallback(encode({ requestId: 'req-other', status: 'success', data: { address: 'g1from', session: { id: 'x', key: SECRET } } }));

    expect(dappSessionsStore.get()).toEqual({});
    expect(JSON.stringify([result, historyStore.get()])).not.toContain(SECRET);
  });

  it('is not restored by replaying an older connect answer', async () => {
    const old = await connectAs('g1from', { id: 'first', key: SECRET });
    await connectAs('g1from', { id: 'second', key: SECRET });
    handleCallback(old.answer);

    expect(dappSessionsStore.get().g1from.id).toBe('second');
  });

  it('is not stored from a malformed value', async () => {
    await connectAs('g1from', { id: 'a&mac=1', key: SECRET });
    expect(dappSessionsStore.get()).toEqual({});
  });

  it('is deleted when the account is forgotten', async () => {
    await connectAs('g1other', { id: 'other', key: SECRET });
    await connectAs('g1from', { id: 'first', key: SECRET });
    forgetAccount('g1from');

    expect(mobileSessionStore.get()).toBeNull();
    expect(Object.keys(dappSessionsStore.get())).toEqual(['g1other']);
  });
});

const STORAGE_KEY = 'adena-dapp-example:mobile:dapp-sessions:v2';
const stored = () => JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, { id: string }>;

describe('connect callback', () => {
  const connect = () => action('mobile-connect');
  const draft = (callback: string) => () => draftRequest(connect(), connect().defaults, { callback });

  it.each(['https://onbloc.github.io/dapp-example/mobile', 'https://onbloc.github.io/dapp-example/mobile/example?chain=onyx-1'])('accepts %s', callback => {
    expect(draft(callback)).not.toThrow();
  });

  it.each([
    'https://evil.example/dapp-example/mobile',
    'https://onbloc.github.io/other/mobile',
    'https://onbloc.github.io/mobile',
    'https://onbloc.github.io/dapp-example/',
    'https://onbloc.github.io/dapp-example/mobile-x',
    'https://onbloc.github.io/dapp-example/mobile/../../other',
    'https://onbloc.github.io.evil.example/dapp-example/mobile',
  ])('rejects %s', callback => {
    expect(draft(callback)).toThrow(/Connect answer holds a session key/);
  });

  it('follows the base path', () => {
    vi.stubEnv('BASE_URL', '/');
    expect(draft('https://onbloc.github.io/mobile')).not.toThrow();
    expect(draft('https://onbloc.github.io/dapp-example/mobile')).toThrow(/Connect answer/);
  });

  it('leaves the other methods their callbacks', () => {
    const send = action('mobile-send');
    const values = { ...send.defaults, from: 'g1from', to: 'g1to', amount: '1' };
    expect(() => draftRequest(send, values, { callback: 'https://elsewhere.example/cb' })).not.toThrow();
  });
});

describe('connect answers out of order', () => {
  it('keeps the session of the newer request', async () => {
    const connect = action('mobile-connect');
    const launch = async (at: number) => {
      vi.spyOn(Date, 'now').mockReturnValue(at);
      const prepared = await prepareRequest(connect, connect.defaults);
      recordRequest(connect, connect.defaults, prepared);
      return (id: string) => handleCallback(encode({ requestId: prepared.payload.id, status: 'success', data: { address: 'g1from', session: { id, key: SECRET } } }));
    };
    dappSessionsStore.set({});
    const older = await launch(1_000);
    const newer = await launch(2_000);

    newer('newer');
    older('older');

    expect(dappSessionsStore.get().g1from.id).toBe('newer');
  });
});

describe('unmatched connect answer', () => {
  const answer = (data: unknown, status = 'success') => handleCallback(encode({ requestId: 'req-phone', status, data })) as { unmatchedConnect?: boolean };
  const connectData = (id: string) => ({ address: 'g1from', session: { id, key: SECRET } });

  it('drops the session the wallet has replaced, and stores none', () => {
    expect(answer(connectData('phone')).unmatchedConnect).toBe(true);

    expect(Object.keys(dappSessionsStore.get()).sort()).toEqual(['g1abc', 'g1new']);
    expect(stored()).not.toHaveProperty('g1from');
  });

  it('keeps the session when the answer names the stored one', () => {
    answer(connectData(SESSION.id));
    expect(dappSessionsStore.get()).toHaveProperty('g1from');
  });

  it.each([
    ['another method', { address: 'g1from' }, 'success'],
    ['a failure', connectData('phone'), 'failure'],
    ['a malformed session', { address: 'g1from', session: 'x' }, 'success'],
  ])('keeps the session on %s', (_name, data, status) => {
    expect(answer(data, status).unmatchedConnect).toBeFalsy();
    expect(dappSessionsStore.get()).toHaveProperty('g1from');
  });
});

describe('a response with odd data', () => {
  it.each(['text', 7, ['session'], null])('completes without it: %j', data => {
    const result = handleCallback(encode({ requestId: 'req-odd', status: 'success', data }));
    expect(result.response).toEqual({ requestId: 'req-odd', status: 'success' });
  });
});

describe('session writes from a stale tab', () => {
  // Another tab wrote, and this one has not seen the storage event.
  const otherTabWrites = (value: unknown) => localStorage.setItem(STORAGE_KEY, JSON.stringify(value));

  it('keeps the sessions of the other tab', () => {
    dappSessionsStore.set({});
    otherTabWrites({ g1other: SESSION });
    saveDappSession('g1from', SESSION);
    expect(Object.keys(stored()).sort()).toEqual(['g1from', 'g1other']);

    otherTabWrites({ ...stored(), g1third: SESSION });
    deleteDappSession('g1from');
    expect(Object.keys(stored()).sort()).toEqual(['g1other', 'g1third']);
  });
});

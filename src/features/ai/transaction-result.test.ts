import { afterEach, expect, it, vi } from 'vitest';

import { describeOutcome, followResult, hexHash, lookupOn, lookupTransaction, settle } from './transaction-result';

const base64 = 'l39ALTl6RaGk56jZR+QY9JsvSGBpsc22urxOTBJxjD0=';
const hex = '977f402d397a45a1a4e7a8d947e418f49b2f486069b1cdb6babc4e4c12718c3d';
const { signal } = new AbortController();
const wait = async () => {};
const response = (type: string, data: unknown = null): AdenaResponse =>
  ({ code: 0, status: type === 'TRANSACTION_SUCCESS' ? 'success' : 'failure', type, message: '', data });
const txResult = (Error: unknown, hash = base64) =>
  Response.json({ result: { hash, tx_result: { ResponseBase: { Error } } } });

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('reads both hash formats of the wallet as 64 hex characters', () => {
  expect(hexHash(base64)).toBe(hex);
  expect(hexHash(hex.toUpperCase())).toBe(hex);
  for (const value of [undefined, '', 'abc', hex.slice(2), btoa('short')]) expect(hexHash(value)).toBeUndefined();
});

it('looks the transaction up by its base64 hash', async () => {
  const request = vi.fn(async (_url: string, init: RequestInit) => {
    expect(JSON.parse(String(init.body))).toMatchObject({ method: 'tx', params: { hash: base64 } });
    return txResult(null);
  });
  vi.stubGlobal('fetch', request);
  await expect(lookupTransaction('https://rpc.example', hex, signal)).resolves.toBe('confirmed');
  request.mockResolvedValueOnce(txResult({ '@type': '/std.InsufficientCoinsError' }));
  await expect(lookupTransaction('https://rpc.example', hex, signal)).resolves.toBe('failed');
  for (const other of [Response.json({ error: { message: 'Could not find tx result' } }), txResult(null, btoa('x'.repeat(32))), txResult(undefined)]) {
    request.mockResolvedValueOnce(other);
    await expect(lookupTransaction('https://rpc.example', hex, signal)).resolves.toBeUndefined();
  }
});

it('only looks on a network with a known RPC', () => {
  expect(lookupOn('onyx-1', signal)).toBeTypeOf('function');
  expect(lookupOn('dev', signal)).toBeUndefined();
});

it('does not report a refusal, which Adena cannot tell from a window closed during the broadcast', async () => {
  const lookup = vi.fn().mockResolvedValue('confirmed');
  await expect(settle(response('TRANSACTION_REJECTED', {}), lookup, signal, wait)).resolves.toBeUndefined();
  expect(lookup).not.toHaveBeenCalled();
  await expect(settle(response('TRANSACTION_REJECTED', { hash: hex }), lookup, signal, wait)).resolves.toEqual({ status: 'confirmed', tx_hash: hex });
});

it('says that the outcome is unknown whenever the transaction may have been sent', () => {
  for (const type of ['TRANSACTION_REJECTED', 'TRANSACTION_FAILED', 'UNEXPECTED_ERROR', 'NETWORK_TIMEOUT', 'ADDED_LATER']) {
    expect(describeOutcome(response(type))).toEqual({ text: expect.stringMatching(/outcome is unknown.*Check your wallet/), unresolved: true });
  }
  expect(describeOutcome({ ...response('WALLET_LOCKED'), message: 'Adena is Locked.' })).toEqual({ text: 'Adena is Locked.', unresolved: false });
  expect(describeOutcome(response('TRANSACTION_SUCCESS'))).toEqual({ text: expect.stringContaining('not confirmed yet'), unresolved: true });
  expect(describeOutcome(response('TRANSACTION_REJECTED'), { status: 'confirmed', tx_hash: hex })).toEqual({ text: 'Confirmed on chain.', unresolved: false });
  expect(describeOutcome(response('TRANSACTION_SUCCESS'), { status: 'failed', tx_hash: hex })).toEqual({ text: 'Failed on chain.', unresolved: false });
});

it.each(['confirmed', 'failed'] as const)('takes %s from the chain, whatever the wallet answered', async status => {
  for (const answer of [response('TRANSACTION_SUCCESS', { hash: base64 }), response('TRANSACTION_FAILED', { hash: hex })]) {
    const lookup = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(status);
    await expect(settle(answer, lookup, signal, wait)).resolves.toEqual({ status, tx_hash: hex });
    expect(lookup).toHaveBeenCalledTimes(3);
  }
});

it('leaves an outcome it cannot prove unreported', async () => {
  const missing = vi.fn().mockResolvedValue(undefined);
  await expect(settle(response('TRANSACTION_SUCCESS', { hash: base64 }), missing, signal, wait)).resolves.toBeUndefined();
  expect(missing).toHaveBeenCalledTimes(10);
  await expect(settle(response('TRANSACTION_SUCCESS', { hash: base64 }), undefined, signal, wait)).resolves.toBeUndefined();
  await expect(settle(response('TRANSACTION_FAILED', {}), missing, signal, wait)).resolves.toBeUndefined();
  await expect(settle(response('UNEXPECTED_ERROR'), missing, signal, wait)).resolves.toBeUndefined();
});

it('shows and reports the chain result, and keeps showing it when the report fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const show = vi.fn();
  const report = vi.fn().mockRejectedValue(new Error('(404)'));
  const lookup = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue('confirmed');
  await followResult(response('TRANSACTION_SUCCESS', { hash: base64 }), { show, report, lookup, signal }, wait);
  expect(show.mock.calls).toEqual([
    [{ text: 'Submitted. Checking the chain…', unresolved: true }],
    [{ text: 'Confirmed on chain.', unresolved: false }],
  ]);
  expect(report).toHaveBeenCalledExactlyOnceWith({ status: 'confirmed', tx_hash: hex });
});

it('warns about a timeout during the broadcast at once and reports nothing', async () => {
  const show = vi.fn();
  const report = vi.fn();
  await followResult(response('NETWORK_TIMEOUT', {}), { show, report, lookup: vi.fn(), signal }, wait);
  for (const [outcome] of show.mock.calls) expect(outcome).toEqual({ text: expect.stringMatching(/outcome is unknown/), unresolved: true });
  expect(report).not.toHaveBeenCalled();
});

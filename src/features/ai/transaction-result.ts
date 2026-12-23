import { GNO_MOBILE_NETWORKS } from '@/config/networks';

import { record } from './artifact';

/**
 * Body of `PUT /session-reviews/{thread_id}/{proposal_id}`. The service also takes `rejected`, but this page
 * cannot prove one: Adena gives the same answer to a refusal and to a window closed during the broadcast.
 */
export type TransactionResult = { status: 'confirmed' | 'failed'; tx_hash: string };

type Lookup = (hash: string) => Promise<'confirmed' | 'failed' | undefined>;

const LOOKUPS = 10;
const INTERVAL_MS = 2_000;

/** The wallet returns the hash as base64 after a broadcast and as hex after a failure. */
export function hexHash(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) return;
  return Array.from(atob(value), char => char.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

/** Looks a transaction up by hash. Undefined while the chain does not have it. */
export async function lookupTransaction(rpc: string, hash: string, signal: AbortSignal): ReturnType<Lookup> {
  const bytes = hash.match(/../g)!.map(byte => parseInt(byte, 16));
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tx', params: { hash: btoa(String.fromCharCode(...bytes)) } }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    credentials: 'omit',
  });
  const result = record(record(await response.json())?.result);
  const base = record(record(result?.tx_result)?.ResponseBase);
  if (hexHash(result?.hash) !== hash || !base || !('Error' in base)) return;
  return base.Error === null ? 'confirmed' : 'failed';
}

export const lookupOn = (chainId: string, signal: AbortSignal): Lookup | undefined => {
  const rpc = GNO_MOBILE_NETWORKS.find(network => network.chainId === chainId)?.rpc;
  return rpc ? hash => lookupTransaction(rpc, hash, signal) : undefined;
};

// Adena can give these answers after the transaction was sent.
const MAY_HAVE_BEEN_SENT = ['TRANSACTION_REJECTED', 'TRANSACTION_FAILED', 'UNEXPECTED_ERROR'];

/** Status text for a wallet answer, without a result while the chain has not decided it. */
export function describeOutcome(response: AdenaResponse, result?: TransactionResult): string {
  if (result) return result.status === 'confirmed' ? 'Confirmed on chain.' : 'Failed on chain.';
  if (response.status === 'success') return 'Submitted, not confirmed yet. Check your wallet before trying again.';
  const answer = response.type === 'TRANSACTION_REJECTED'
    ? 'The request was refused or closed in Adena.'
    : response.message || 'The wallet could not complete the request.';
  return MAY_HAVE_BEEN_SENT.includes(response.type)
    ? `${answer} The outcome is unknown: the transaction may still have been sent. Check your wallet before trying again.`
    : answer;
}

/**
 * What a `DoContract` response means for the proposal. The wallet answers once a node accepted the
 * transaction, before a block runs it, and a failure can follow a broadcast that did go through.
 * `confirmed` and `failed` are final for the service, so only the chain decides them.
 * Undefined means the outcome is unknown and must not be reported.
 */
export async function settle(
  response: AdenaResponse,
  lookup: Lookup | undefined,
  signal: AbortSignal,
  wait = () => new Promise<void>(resolve => { setTimeout(resolve, INTERVAL_MS); }),
): Promise<TransactionResult | undefined> {
  const hash = hexHash(record(response.data)?.hash);
  if (!hash || !lookup) return;
  for (let attempt = 0; attempt < LOOKUPS && !signal.aborted; attempt++) {
    if (attempt) await wait();
    const status = await lookup(hash).catch(() => undefined);
    if (status) return { status, tx_hash: hash };
  }
}

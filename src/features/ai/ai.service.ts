import { Client, type Message } from '@langchain/langgraph-sdk';

import { unwrap } from '@/features/web/adena';

import { record } from './artifact';
import { CARD_KINDS } from './cards';
import { type Proposal, readRenewal, type Renewal } from './proposal';
import type { TransactionResult } from './transaction-result';

export const serviceUrl = (import.meta.env.VITE_AI_SERVICE_URL || (import.meta.env.DEV ? 'http://127.0.0.1:2026' : '')).replace(/\/+$/, '');

interface PromptCard {
  title: string;
  prompt: string;
}

export interface PromptSuggestions {
  items: (PromptCard & { reason: string })[];
  ad: { title: string; prompt: string | null } | null;
}

export interface ChatSession {
  client: Client;
  address: string;
  chainId: string;
  checkWallet(): Promise<void>;
  getPromptSuggestions(locale: string): Promise<PromptSuggestions>;
  /**
   * Tells the service how a proposal ended. Repeating the same result is safe. Resolves to whether a run may go on
   * from it: a service that does not say so would start the old request again.
   */
  reportResult(threadId: string, proposalId: string, result: TransactionResult): Promise<boolean>;
  /** Checks the same transaction of an expired proposal again, without a run. */
  renewProposal(threadId: string, expired: Proposal): Promise<Renewal>;
  /** Aborted on sign-out. */
  signal: AbortSignal;
}

/**
 * Run context. `cards` opts in to structured cards; a service that does not know it ignores it.
 * `finished_proposal` has the AI reply to the recorded result of that proposal, without a new message.
 */
export const runContext = (session: Pick<ChatSession, 'address' | 'chainId'>, locale: string, finishedProposal?: string) =>
  ({ account: session.address, chain_id: session.chainId, locale, cards: CARD_KINDS, ...(finishedProposal ? { finished_proposal: finishedProposal } : {}) });

export class SessionEnded extends Error {}

export function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'status' in error) {
    if (error.status === 429) return 'Request limit reached. Try again later.';
    if (error.status === 401) return 'Sign-in expired or rejected. Connect again.';
    return `AI service request failed (${error.status}).`;
  }
  return error instanceof Error ? error.message : 'Request failed. Try again.';
}

// Only render public conversation text, never tool results or reasoning blocks.
export function conversationText(message: Message): string {
  if (message.type !== 'human' && message.type !== 'ai') return '';
  if (typeof message.content === 'string') return message.content;
  return message.content.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n');
}

async function auth(path: string, body: unknown, signal: AbortSignal) {
  const response = await fetch(`${serviceUrl}/auth/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    redirect: 'error',
    credentials: 'omit',
  });
  if (response.status === 403) throw new Error(`The AI service does not allow sign-in from ${window.location.origin}.`);
  if (!response.ok) throw new Error(errorMessage(response));
  const result: unknown = await response.json();
  if (!result || typeof result !== 'object') throw new Error('Invalid sign-in response.');
  return result as Record<string, unknown>;
}

export async function connect(wallet: AdenaProvider, signal: AbortSignal): Promise<ChatSession> {
  const origin = window.location.origin;
  if (!origin.startsWith('https://')) throw new Error('Open this page over HTTPS to sign in.');
  if (!serviceUrl) throw new Error('Set VITE_AI_SERVICE_URL before building the example.');
  const url = new URL(serviceUrl);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('Use HTTPS for the AI service outside localhost.');
  }
  if (!wallet.SignArbitrary) throw new Error('Update Adena to a version with SignArbitrary support.');
  const established = await wallet.AddEstablish('Adena dApp Example');
  if (established.status !== 'success' && established.type !== 'ALREADY_CONNECTED') {
    throw new Error(established.message || 'Connection rejected.');
  }
  const { address, chainId } = unwrap(await wallet.GetAccount(), 'GetAccount');
  const challenge = await auth('challenge', { signer: address, chain_id: chainId }, signal);
  if (challenge.origin !== origin) throw new Error(`The sign-in challenge does not match ${origin}. No signature was requested.`);
  if (challenge.purpose !== 'auth/SignIn' || challenge.signer !== address || challenge.chain_id !== chainId ||
      typeof challenge.data !== 'string' || !challenge.data || typeof challenge.challenge_id !== 'string' || !challenge.challenge_id) {
    throw new Error('Invalid sign-in challenge for this wallet.');
  }
  signal.throwIfAborted();
  const proof = unwrap(await wallet.SignArbitrary({ signer: address, data: challenge.data, purpose: challenge.purpose }), 'SignArbitrary');
  const verified = await auth('verify', { challenge_id: challenge.challenge_id, proof }, signal);
  const token = verified.access_token;
  if (typeof token !== 'string' || !token || verified.token_type !== 'Bearer') throw new Error('Invalid sign-in response.');

  async function checkWallet() {
    const current = await wallet.GetAccount();
    if (current.status !== 'success' || current.data.address !== address || current.data.chainId !== chainId) {
      throw new SessionEnded('Wallet or network changed. Connect again to start a new chat.');
    }
  }

  async function getPromptSuggestions(locale: string): Promise<PromptSuggestions> {
    const query = new URLSearchParams({ locale: locale.split('-')[0] });
    const response = await fetch(`${serviceUrl}/me/prompt-suggestions?${query}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'error',
      credentials: 'omit',
    });
    if (!response.ok) throw new Error(errorMessage(response));
    const data: unknown = await response.json();
    if (!data || typeof data !== 'object' || !('items' in data) || !Array.isArray(data.items) || !('ad' in data)) {
      throw new Error('Invalid prompt suggestions response.');
    }
    const items = data.items.filter((item: unknown): item is PromptSuggestions['items'][number] =>
      !!item && typeof item === 'object' && 'title' in item && typeof item.title === 'string' &&
      'reason' in item && typeof item.reason === 'string' && 'prompt' in item && typeof item.prompt === 'string');
    const ad = data.ad;
    return {
      items,
      ad: ad && typeof ad === 'object' && 'title' in ad && typeof ad.title === 'string'
        ? { title: ad.title, prompt: 'prompt' in ad && typeof ad.prompt === 'string' ? ad.prompt : null }
        : null,
    };
  }

  const review = (threadId: string, proposalId: string, path: string, init: RequestInit) =>
    fetch(`${serviceUrl}/session-reviews/${encodeURIComponent(threadId)}/${encodeURIComponent(proposalId)}${path}`, {
      ...init,
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      redirect: 'error',
      credentials: 'omit',
    });

  async function renewProposal(threadId: string, expired: Proposal): Promise<Renewal> {
    const response = await review(threadId, expired.id, '/renewal', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
    // Forgotten by the service, or made by one that cannot renew.
    if (response.status === 404) return { status: 'new_proposal_required' };
    if (response.status === 401) throw new SessionEnded(errorMessage(response));
    // Only a pause between two checks, not the run limit.
    if (response.status === 429) throw new Error('It was checked a moment ago. Try again in a few seconds.');
    if (!response.ok) throw new Error(errorMessage(response));
    return readRenewal(await response.json(), expired);
  }

  async function reportResult(threadId: string, proposalId: string, result: TransactionResult) {
    for (let attempt = 1; ; attempt++) {
      const response = await review(threadId, proposalId, '', {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(result),
      });
      if (response.ok) return record(await response.json())?.can_continue === true;
      // Only 503 may mean that the result was not stored.
      if (response.status !== 503 || attempt === 3) throw new Error(errorMessage(response));
      await new Promise(resolve => { setTimeout(resolve, 1_000 * attempt); });
    }
  }

  await checkWallet();
  const client = new Client({
    apiUrl: serviceUrl,
    apiKey: null,
    defaultHeaders: { Authorization: `Bearer ${token}` },
    callerOptions: {
      maxRetries: 0,
      fetch: (input: RequestInfo | URL, init?: RequestInit) => fetch(input, {
        ...init,
        redirect: 'error',
        credentials: 'omit',
        // Only reads: a run may take long. The chat waits for the read after a stop.
        signal: AbortSignal.any([signal, ...(init?.signal ? [init.signal] : []), ...((init?.method ?? 'GET') === 'GET' ? [AbortSignal.timeout(10_000)] : [])]),
      }),
    },
  });
  return { client, address, chainId, checkWallet, getPromptSuggestions, reportResult, renewProposal, signal };
}

import type { DeepLinkAction, FormValues } from '@/core/action';
import { addHistory, findHistoryByRequestId, updateHistory, type HistoryEntry } from '@/features/history/history.store';
import { createId } from '@/lib/id';
import { readStorage, writeStorage } from '@/lib/storage';

import { completeResponse, dappMetadata, requestExpiry } from '../mobile.service';
import { mobileSettingsStore, type MobileSettings } from '../mobile.store';
import { isHttpsUrl, MAX_PAYLOAD_BYTES, parseResponse, type DappResponse } from '../protocol';
import { RelayClient, type RelayInboundMessage } from './relay-client';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToHex,
  createRelayKeyPair,
  deriveSessionKey,
  hexToBytes,
  openRelayMessage,
  randomKey,
  RELAY_MAX_MESSAGE_CHARS,
  relayTopicOf,
  sealRelayMessage,
} from './relay-crypto';
import { relaySettingsStore, relayStore, type RelayPairing, type RelaySession } from './relay.store';

// Relay protocol v1 (adena-push-service docs/relay.md, packages/adena-mobile/src/relay/relay-protocol.ts).
export const RELAY_PROTOCOL_VERSION = 1;
// The wallet caps a pairing QR at 5 minutes and refuses one more than 10 minutes out, which includes 5 minutes of clock skew.
export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MIN_TTL_S = 10;
// How far apart the clocks of this page and the wallet may be.
const CLOCK_SKEW_MS = 5 * 60 * 1000;
// Messages handled in this tab; the relay resends unacked ones on every subscribe.
const MAX_SEEN = 200;

export const RelayMessageType = {
  PAIR_PROPOSAL: 'pair_proposal',
  PAIR_RESPONSE: 'pair_response',
  REQUEST: 'request',
  RESPONSE: 'response',
  SESSION_DELETE: 'session_delete',
} as const;

const ttlUntil = (expiresAt: number, now = Date.now()): number => Math.max(MIN_TTL_S, Math.ceil((expiresAt - now) / 1000));

export const buildPairingUri = (pairingKey: Uint8Array, publicKey: Uint8Array, expiresAt: number): string =>
  `adena://pair?v=${RELAY_PROTOCOL_VERSION}&key=${bytesToBase64Url(pairingKey)}&pub=${bytesToBase64Url(publicKey)}&expiresAt=${expiresAt}`;

const clientId = (): string => {
  const saved = readStorage<string | null>('mobile:relay:client:v1', null);

  if (saved && /^[0-9a-f]{64}$/.test(saved)) {
    return saved;
  }

  const created = bytesToHex(randomKey());
  writeStorage('mobile:relay:client:v1', created);
  return created;
};

const fail = (requestId: string, message: string): DappResponse => ({ requestId, status: 'failure', error: { code: 'RELAY_ERROR', message } });

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

// The dApp side of a relay session: pairs by QR, sends transaction requests and receives answers.
export class DappRelay {
  private client: RelayClient | null = null;
  private clientUrl = '';
  private unlisten: (() => void) | null = null;
  private readonly seen: string[] = [];
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private stopStores: (() => void)[] = [];

  start(): void {
    if (this.stopStores.length > 0) {
      return;
    }
    this.stopStores = [relayStore.subscribe(() => this.sync()), relaySettingsStore.subscribe(() => this.sync())];
    this.sync();
  }

  // Leaves the stored pairing and session as they are, like closing the page.
  stop(): void {
    this.stopStores.splice(0).forEach(unsubscribe => unsubscribe());
    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    this.unlisten?.();
    this.unlisten = null;
    this.client?.close();
    this.client = null;
    this.clientUrl = '';
  }

  async pair(chainId?: string): Promise<RelayPairing> {
    const dapp = dappMetadata();

    if (!isHttpsUrl(dapp.url)) {
      throw new Error('The wallet pairs only with an https page. Run "npm run dev:https" or use the deployed page.');
    }

    const client = this.requireClient();
    const pairingKey = randomKey();
    const { privateKey, publicKey } = createRelayKeyPair();
    const expiresAt = Date.now() + PAIRING_TTL_MS;
    const pairing: RelayPairing = {
      id: createId('pair'),
      topic: relayTopicOf(pairingKey),
      pairingKey: bytesToHex(pairingKey),
      privateKey: bytesToHex(privateKey),
      uri: buildPairingUri(pairingKey, publicKey, expiresAt),
      ...(chainId ? { chainId } : {}),
      expiresAt,
      ready: false,
    };
    const proposal = {
      type: RelayMessageType.PAIR_PROPOSAL,
      id: pairing.id,
      publicKey: bytesToBase64Url(publicKey),
      dapp,
      ...(chainId ? { chainId } : {}),
      expiresAt,
    };

    this.abandonPairing('Replaced by a new QR code');
    // Subscribed before the proposal goes out, so the wallet's answer cannot be missed.
    relayStore.set(state => ({ ...state, pairing, error: undefined }));
    const entry = addHistory({
      platform: 'mobile',
      actionId: 'relay-connect',
      title: 'Connect (relay QR)',
      values: chainId ? { chainId } : {},
      status: 'pending',
      requestId: pairing.id,
      request: { transport: 'relay', method: 'connect', ...proposal },
    });

    try {
      await client.publish(pairing.topic, sealRelayMessage(pairingKey, proposal), ttlUntil(expiresAt));
    } catch (error) {
      updateHistory(entry.id, { status: 'failure', result: fail(pairing.id, errorMessage(error)), completedAt: Date.now() });
      relayStore.set(state => (state.pairing?.id === pairing.id ? { ...state, pairing: null, error: errorMessage(error) } : state));
      throw error;
    }

    const ready = { ...pairing, ready: true };
    relayStore.set(state => (state.pairing?.id === pairing.id ? { ...state, pairing: ready } : state));
    return ready;
  }

  cancelPairing(): void {
    this.abandonPairing('Cancelled on this page');
  }

  // Sends a transaction request over the session; the answer completes the returned history entry.
  async send(action: DeepLinkAction, values: FormValues, overrides: Partial<MobileSettings> = {}): Promise<HistoryEntry> {
    const session = this.activeSession();

    if (!session?.address) {
      throw new Error('Connect with the relay QR first');
    }

    const body = action.build(values);

    if (body.method !== 'sign-transaction' && body.method !== 'sign-and-broadcast') {
      throw new Error('Only sign-transaction and sign-and-broadcast requests go over the relay');
    }

    const expiresAt = requestExpiry(body.method, { ...mobileSettingsStore.get(), ...overrides }) as number;
    const message = { type: RelayMessageType.REQUEST, id: createId('req'), method: body.method, chainId: body.chainId, expiresAt, params: body.params };
    const key = hexToBytes(session.key);
    const sealed = sealRelayMessage(key, message);

    if (JSON.stringify(message).length > MAX_PAYLOAD_BYTES || sealed.length > RELAY_MAX_MESSAGE_CHARS) {
      throw new Error('The request is too large for the relay');
    }

    const client = this.requireClient();
    const entry = addHistory({
      platform: 'mobile',
      actionId: action.id,
      title: action.title,
      values,
      status: 'pending',
      requestId: message.id,
      request: { transport: 'relay', ...message },
    });

    try {
      // prompt: the relay pushes a notification to the phone that holds the session.
      await client.publish(session.topic, sealed, ttlUntil(expiresAt), true);
    } catch (error) {
      updateHistory(entry.id, { status: 'failure', result: fail(message.id, errorMessage(error)), completedAt: Date.now() });
      throw error;
    }

    return entry;
  }

  // Ends the session on both sides; the wallet removes it when it reads the delete.
  async disconnect(): Promise<void> {
    const session = relayStore.get().session;

    relayStore.set(state => ({ ...state, session: null, error: undefined }));

    if (session) {
      await this.sendSessionDelete(session);
    }
  }

  private activeSession(): RelaySession | null {
    const session = relayStore.get().session;
    return session && session.expiresAt > Date.now() ? session : null;
  }

  private requireClient(): RelayClient {
    this.start();
    const client = this.ensureClient();

    if (!client) {
      throw new Error('Set the relay URL in Settings');
    }
    return client;
  }

  private ensureClient(): RelayClient | null {
    const url = relaySettingsStore.get().url.trim();

    if (this.client && this.clientUrl === url) {
      return this.client;
    }

    this.unlisten?.();
    this.client?.close();
    this.client = url ? new RelayClient(url, clientId()) : null;
    this.clientUrl = url;
    this.unlisten = this.client?.onMessage(message => this.receive(message)) ?? null;
    return this.client;
  }

  // Subscribes to the live pairing and session topics, and drops expired ones.
  private sync(): void {
    const now = Date.now();
    const { pairing, session } = relayStore.get();

    if (pairing && pairing.expiresAt <= now) {
      this.abandonPairing('The QR code expired before the wallet answered');
      return;
    }
    if (session && session.expiresAt <= now) {
      relayStore.set(state => ({ ...state, session: null }));
      return;
    }

    const topics = [pairing?.topic, session?.topic].filter((topic): topic is string => Boolean(topic));
    const client = topics.length > 0 ? this.ensureClient() : this.client;

    client?.setTopics(topics);

    if (this.expiryTimer) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (pairing) {
      this.expiryTimer = setTimeout(() => this.sync(), pairing.expiresAt - now + 50);
    }
  }

  private abandonPairing(reason: string): void {
    const pairing = relayStore.get().pairing;

    if (!pairing) {
      return;
    }

    relayStore.set(state => (state.pairing?.id === pairing.id ? { ...state, pairing: null } : state));

    if (findHistoryByRequestId(pairing.id)?.status === 'pending') {
      completeResponse(fail(pairing.id, reason));
    }
  }

  private receive({ topic, messageId, message }: RelayInboundMessage): void {
    const client = this.client;

    if (!client) {
      return;
    }

    // Handled before but the ack may have been lost: ack again.
    if (this.seen.includes(messageId)) {
      client.ack(topic, messageId);
      return;
    }

    const { pairing, session } = relayStore.get();

    if (pairing?.topic === topic) {
      this.receivePairing(pairing, message);
    } else if (session?.topic === topic) {
      this.receiveSession(session, message);
    } else {
      return;
    }

    // Acked only after the message changed the stored state, so a reload in between gets it again.
    this.seen.push(messageId);
    if (this.seen.length > MAX_SEEN) {
      this.seen.shift();
    }
    client.ack(topic, messageId);
  }

  private receivePairing(pairing: RelayPairing, message: string): void {
    const pairingKey = hexToBytes(pairing.pairingKey);
    let body: Record<string, unknown>;

    try {
      body = openRelayMessage(pairingKey, message) as Record<string, unknown>;
    } catch {
      return;
    }

    if (body?.type !== RelayMessageType.PAIR_RESPONSE || body.id !== pairing.id) {
      return;
    }

    let response: DappResponse;

    try {
      response = parseResponse(body.response);
    } catch {
      return;
    }

    if (response.status === 'failure') {
      relayStore.set(state => ({ ...state, pairing: null, error: response.error?.message ?? 'The wallet declined the connection' }));
      completeResponse({ ...response, requestId: pairing.id });
      return;
    }

    let key: Uint8Array;

    try {
      key = deriveSessionKey(hexToBytes(pairing.privateKey), base64UrlToBytes(String(body.publicKey)), pairingKey);
    } catch {
      relayStore.set(state => ({ ...state, pairing: null, error: 'The wallet sent an unusable key' }));
      completeResponse(fail(pairing.id, 'The wallet sent an unusable key'));
      return;
    }

    const now = Date.now();
    const previous = relayStore.get().session;
    const session: RelaySession = {
      topic: relayTopicOf(key),
      key: bytesToHex(key),
      proposalId: pairing.id,
      ...(pairing.chainId ? { chainId: pairing.chainId } : {}),
      createdAt: now,
      expiresAt: typeof body.expiresAt === 'number' ? Math.min(body.expiresAt, now + SESSION_TTL_MS) : now + SESSION_TTL_MS,
    };

    // The account arrives next as a `response` on the new session topic.
    relayStore.set(state => ({ ...state, pairing: null, session, error: undefined }));

    if (previous && previous.topic !== session.topic) {
      this.sendSessionDelete(previous).catch(() => undefined);
    }
  }

  private receiveSession(session: RelaySession, message: string): void {
    let body: Record<string, unknown>;

    try {
      body = openRelayMessage(hexToBytes(session.key), message) as Record<string, unknown>;
    } catch {
      return;
    }

    if (body?.type === RelayMessageType.SESSION_DELETE) {
      relayStore.set(state => (state.session?.topic === session.topic ? { ...state, session: null, error: 'The wallet ended the session' } : state));
      return;
    }

    if (body?.type !== RelayMessageType.RESPONSE) {
      return;
    }

    let response: DappResponse;

    try {
      response = parseResponse(body.response);
    } catch {
      return;
    }

    const isConnect = body.id === session.proposalId && response.requestId === session.proposalId;
    const address = response.data?.address;

    if (isConnect && response.status === 'success' && typeof address === 'string') {
      relayStore.set(state =>
        state.session?.topic === session.topic
          ? {
              ...state,
              session: {
                ...state.session,
                address,
                publicKey: response.data?.publicKey,
                chainId: typeof response.data?.chainId === 'string' ? response.data.chainId : state.session.chainId,
              },
            }
          : state,
      );
    }

    completeResponse(response);
  }

  // Kept on the relay for the rest of the session plus the clock skew, as the wallet may end the session that much later.
  private async sendSessionDelete(session: RelaySession): Promise<void> {
    if (session.expiresAt <= Date.now()) {
      return;
    }

    const body = { type: RelayMessageType.SESSION_DELETE, id: bytesToHex(randomKey()).slice(0, 32) };
    const ttl = Math.min(ttlUntil(session.expiresAt + CLOCK_SKEW_MS), SESSION_TTL_MS / 1000);
    await this.requireClient().publish(session.topic, sealRelayMessage(hexToBytes(session.key), body), ttl);
  }
}

export const dappRelay = new DappRelay();

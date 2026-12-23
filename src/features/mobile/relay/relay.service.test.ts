import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeepLinkAction } from '@/core/action';
import { historyStore } from '@/features/history/history.store';

import { MOBILE_ACTION_GROUPS } from '../actions';
import { mobileSessionStore, mobileSettingsStore } from '../mobile.store';
import type { RelaySocket } from './relay-client';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  createRelayKeyPair,
  deriveSessionKey,
  hexToBytes,
  openRelayMessage,
  relayTopicOf,
  sealRelayMessage,
} from './relay-crypto';
import { DappRelay, SESSION_TTL_MS } from './relay.service';
import { relaySettingsStore, relayStore } from './relay.store';

interface Stored {
  topic: string;
  messageId: string;
  message: string;
  sender: string;
  ttl?: number;
}

// In-memory relay: keeps each message until a client other than its sender acks it, and resends unacked ones on subscribe.
class FakeRelay {
  messages: Stored[] = [];
  sockets = new Set<FakeSocket>();
  private nextId = 0;

  publish(sender: string, topic: string, message: string, ttl?: number): string {
    const stored = { topic, messageId: `m${this.nextId++}`, message, sender, ttl };
    this.messages.push(stored);
    this.sockets.forEach(socket => socket.deliver(stored));
    return stored.messageId;
  }

  ack(clientId: string, topic: string, messageId: string): void {
    this.messages = this.messages.filter(item => !(item.topic === topic && item.messageId === messageId && item.sender !== clientId));
  }

  unacked(topic: string): Stored[] {
    return this.messages.filter(item => item.topic === topic);
  }
}

const relay = new FakeRelay();

class FakeSocket implements RelaySocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  readonly clientId: string;
  readonly topics = new Set<string>();

  constructor(url: string) {
    this.clientId = new URL(url.replace(/^wss:/, 'https:')).searchParams.get('clientId') ?? '';
    relay.sockets.add(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }

  send(data: string): void {
    const { id, method, params } = JSON.parse(data);
    const reply = (result: Record<string, unknown>) => queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ id, result }) }));

    if (method === 'subscribe') {
      this.topics.add(params.topic);
      reply({});
      queueMicrotask(() => relay.unacked(params.topic).forEach(item => this.deliver(item)));
    } else if (method === 'unsubscribe') {
      this.topics.delete(params.topic);
      reply({});
    } else if (method === 'publish') {
      reply({ messageId: relay.publish(this.clientId, params.topic, params.message, params.ttl) });
    } else if (method === 'ack') {
      relay.ack(this.clientId, params.topic, params.messageId);
      reply({});
    }
  }

  deliver(item: Stored): void {
    if (this.readyState === 1 && this.topics.has(item.topic) && item.sender !== this.clientId) {
      queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ method: 'message', params: item }) }));
    }
  }

  close(): void {
    this.readyState = 3;
    relay.sockets.delete(this);
    queueMicrotask(() => this.onclose?.());
  }
}

// The wallet side of the protocol, talking to the fake relay directly.
class FakeWallet {
  readonly clientId = 'f'.repeat(64);

  publish(topic: string, key: Uint8Array, body: unknown): string {
    return relay.publish(this.clientId, topic, sealRelayMessage(key, body));
  }

  // Reads the proposal behind a pairing URI and answers it; returns the session key.
  approve(uri: string, account = 'g1wallet'): { key: Uint8Array; topic: string } {
    const params = new URLSearchParams(uri.split('?')[1]);
    const pairingKey = base64UrlToBytes(params.get('key')!);
    const pairingTopic = relayTopicOf(pairingKey);
    const proposal = openRelayMessage(pairingKey, relay.unacked(pairingTopic)[0].message) as { id: string; publicKey: string };
    const wallet = createRelayKeyPair();
    const key = deriveSessionKey(wallet.privateKey, base64UrlToBytes(proposal.publicKey), pairingKey);
    const topic = relayTopicOf(key);

    this.publish(pairingTopic, pairingKey, {
      type: 'pair_response',
      id: proposal.id,
      response: { requestId: proposal.id, status: 'success' },
      publicKey: bytesToBase64Url(wallet.publicKey),
      expiresAt: Date.now() + SESSION_TTL_MS,
    });
    this.publish(topic, key, { type: 'response', id: proposal.id, response: { requestId: proposal.id, status: 'success', data: { address: account, chainId: 'dev.gnoswap' } } });
    return { key, topic };
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
};

const send = MOBILE_ACTION_GROUPS.flatMap(group => group.actions).find(item => item.id === 'mobile-send') as DeepLinkAction;
const sendValues = { ...send.defaults, chainId: 'dev.gnoswap', from: 'g1wallet', to: 'g1to', amount: '1' };

let service: DappRelay;
const wallet = new FakeWallet();

beforeEach(() => {
  Object.defineProperty(globalThis, 'WebSocket', { value: FakeSocket, configurable: true });
  relay.messages = [];
  historyStore.set([]);
  mobileSessionStore.set(null);
  relayStore.set({ pairing: null, session: null });
  relaySettingsStore.set({ url: 'wss://relay.test' });
  mobileSettingsStore.set({ callback: 'https://onbloc.github.io/dapp-example/mobile', dappName: 'Test', expiresInMinutes: '10' });
  service = new DappRelay();
  service.start();
});

afterEach(() => {
  service.stop();
  vi.useRealTimers();
});

describe('relay pairing', () => {
  it('stores the session and the account after the wallet approves', async () => {
    const pairing = await service.pair('dev.gnoswap');
    const { topic } = wallet.approve(pairing.uri);
    await settle();

    expect(relayStore.get()).toMatchObject({ pairing: null, session: { topic, address: 'g1wallet', chainId: 'dev.gnoswap' } });
    expect(mobileSessionStore.get()?.address).toBe('g1wallet');
    expect(historyStore.get().find(entry => entry.requestId === pairing.id)?.status).toBe('success');
    // Everything the wallet sent was acked once handled.
    expect(relay.unacked(pairing.topic).filter(item => item.sender === wallet.clientId)).toHaveLength(0);
    expect(relay.unacked(topic)).toHaveLength(0);
  });

  it('completes and acks a response whose data is not an object', async () => {
    const pairing = await service.pair();
    const { key, topic } = wallet.approve(pairing.uri);
    await settle();
    const entry = await service.send(send, sendValues);

    wallet.publish(topic, key, { type: 'response', id: entry.requestId, response: { requestId: entry.requestId, status: 'success', data: 'signed' } });
    await settle();

    expect(historyStore.get().find(item => item.id === entry.id)?.status).toBe('success');
    expect(relay.unacked(topic).filter(item => item.sender === wallet.clientId)).toHaveLength(0);
  });

  it('records a declined pairing without a session', async () => {
    const pairing = await service.pair();
    const pairingKey = hexToBytes(pairing.pairingKey);
    wallet.publish(pairing.topic, pairingKey, {
      type: 'pair_response',
      id: pairing.id,
      response: { requestId: pairing.id, status: 'failure', error: { code: 'USER_REJECTED', message: 'User rejected the request' } },
    });
    await settle();

    expect(relayStore.get()).toMatchObject({ pairing: null, session: null, error: 'User rejected the request' });
    expect(historyStore.get().find(entry => entry.requestId === pairing.id)?.status).toBe('failure');
  });

  it('ignores a pairing answer for another proposal', async () => {
    const pairing = await service.pair();
    wallet.publish(pairing.topic, hexToBytes(pairing.pairingKey), { type: 'pair_response', id: 'pair-other', response: { requestId: 'pair-other', status: 'success' } });
    await settle();

    expect(relayStore.get().pairing?.id).toBe(pairing.id);
    expect(relayStore.get().session).toBeNull();
  });

  it('receives the answer that arrived while the page was closed', async () => {
    const pairing = await service.pair();
    service.stop();
    const { topic } = wallet.approve(pairing.uri);

    service = new DappRelay();
    service.start();
    await settle();

    expect(relayStore.get().session).toMatchObject({ topic, address: 'g1wallet' });
  });

  it('fails the pending connect when the QR expires', async () => {
    const pairing = await service.pair();
    relayStore.set(state => ({ ...state, pairing: { ...state.pairing!, expiresAt: Date.now() - 1 } }));
    await settle();

    expect(relayStore.get().pairing).toBeNull();
    expect(historyStore.get().find(entry => entry.requestId === pairing.id)?.status).toBe('failure');
  });
});

describe('relay session', () => {
  const connect = async () => {
    const pairing = await service.pair();
    const session = wallet.approve(pairing.uri);
    await settle();
    return session;
  };

  it('sends a transaction request and completes it from the answer', async () => {
    const { key, topic } = await connect();
    const entry = await service.send(send, sendValues);
    const [stored] = relay.unacked(topic);
    const request = openRelayMessage(key, stored.message) as { type: string; id: string; method: string; expiresAt: number; params: { messages: unknown[] } };

    expect(request).toMatchObject({ type: 'request', id: entry.requestId, method: 'sign-and-broadcast', chainId: 'dev.gnoswap' });
    expect(request.expiresAt).toBeGreaterThan(Date.now());
    expect(request.params.messages).toHaveLength(1);
    expect(historyStore.get().find(item => item.id === entry.id)?.status).toBe('pending');

    wallet.publish(topic, key, { type: 'response', id: request.id, response: { requestId: request.id, status: 'success', data: { hash: 'HASH' } } });
    await settle();

    expect(historyStore.get().find(item => item.id === entry.id)).toMatchObject({ status: 'success', result: { data: { hash: 'HASH' } } });
  });

  it('takes the request expiry from the overrides when given', async () => {
    const { key, topic } = await connect();
    const before = Date.now();
    await service.send(send, sendValues, { expiresInMinutes: '60' });
    const request = openRelayMessage(key, relay.unacked(topic)[0].message) as { expiresAt: number };

    expect(request.expiresAt).toBeGreaterThanOrEqual(before + 60 * 60_000);
    expect(request.expiresAt).toBeLessThan(Date.now() + 61 * 60_000);
  });

  it('refuses methods the wallet does not take over the relay', async () => {
    await connect();
    const connectAction = MOBILE_ACTION_GROUPS.flatMap(group => group.actions).find(item => item.id === 'mobile-connect') as DeepLinkAction;

    await expect(service.send(connectAction, connectAction.defaults)).rejects.toThrow(/sign-transaction and sign-and-broadcast/);
  });

  it('refuses to send before a session exists', async () => {
    await expect(service.send(send, sendValues)).rejects.toThrow(/Connect with the relay QR first/);
  });

  it('drops the session when the wallet ends it', async () => {
    const { key, topic } = await connect();
    wallet.publish(topic, key, { type: 'session_delete', id: 'd1' });
    await settle();

    expect(relayStore.get().session).toBeNull();
    expect(relay.unacked(topic)).toHaveLength(0);
  });

  it('tells the wallet when this page disconnects', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { key, topic } = await connect();
    await service.disconnect();

    expect(relayStore.get().session).toBeNull();
    expect(relay.unacked(topic).map(item => (openRelayMessage(key, item.message) as { type: string }).type)).toEqual(['session_delete']);
    expect(relay.unacked(topic)[0].ttl).toBe(7 * 24 * 60 * 60);
  });

  it('keeps the session_delete for what is left of the session plus the clock skew', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { topic } = await connect();
    vi.setSystemTime(relayStore.get().session!.expiresAt - 5_000);
    await service.disconnect();

    expect(relay.unacked(topic).map(item => item.ttl)).toEqual([305]);
  });

  it('never keeps the session_delete longer than a session lasts', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { topic } = await connect();
    vi.setSystemTime(Date.now() - 5_000);
    await service.disconnect();

    expect(relay.unacked(topic).map(item => item.ttl)).toEqual([7 * 24 * 60 * 60]);
  });

  it('does not tell the wallet about a session that already expired', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { topic } = await connect();
    vi.setSystemTime(relayStore.get().session!.expiresAt);
    await service.disconnect();

    expect(relayStore.get().session).toBeNull();
    expect(relay.unacked(topic)).toHaveLength(0);
  });

  it('ends the earlier session when a new pairing replaces it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const first = await connect();
    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    const second = await connect();

    expect(relayStore.get().session?.topic).toBe(second.topic);
    expect(relay.unacked(first.topic).map(item => (openRelayMessage(first.key, item.message) as { type: string }).type)).toEqual(['session_delete']);
    expect(relay.unacked(first.topic)[0].ttl).toBe(6 * 24 * 60 * 60 + 300);
  });
});

import { AdenaMobileError, type AdenaMobile, type AdenaMobileOptions, type MobileState, type ResumedAnswerListener } from '@adena-wallet/sdk/mobile';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeepLinkAction } from '@/core/action';
import { historyStore } from '@/features/history/history.store';

import { MOBILE_ACTION_GROUPS } from '../actions';
import { prepareRequest } from '../mobile.service';
import { mobileSessionStore, mobileSettingsStore } from '../mobile.store';
import { DappRelay, prepareRelayRequest } from './relay.service';
import { relaySettingsStore } from './relay.store';

const ACCOUNT = { address: 'g1wallet', publicKey: 'cHVi', chainId: 'dev.gnoswap', expiresAt: 1 };
const IDLE: MobileState = { status: 'disconnected', account: null, pairing: null, requests: [], walletLink: null };
const CONNECTED: MobileState = { ...IDLE, status: 'connected', account: ACCOUNT };

// What the client finds stored when it starts.
let initial: MobileState = IDLE;

interface Answer {
  resolve: (value: object) => void;
  reject: (error: Error) => void;
}

// Stands in for the SDK client: requests are listed as soon as they are asked for, like the real one does.
class FakeMobile {
  state: MobileState = initial;
  resumed: ResumedAnswerListener = () => undefined;
  readonly answers: Answer[] = [];
  readonly calls: unknown[][] = [];
  readonly stop = vi.fn();
  readonly start = vi.fn();
  readonly disconnect = vi.fn(async () => undefined);
  private listener: () => void = () => undefined;

  constructor(readonly options: AdenaMobileOptions) {}

  getState = () => this.state;
  subscribe = (listener: () => void) => {
    this.listener = listener;
    return () => undefined;
  };
  onResumedAnswer = (listener: ResumedAnswerListener) => {
    this.resumed = listener;
    return () => undefined;
  };
  set = (state: MobileState) => {
    this.state = state;
    this.listener();
  };
  connect = (options: unknown) => this.ask('connect', undefined, options);
  signTransaction = (params: unknown, options: unknown) => this.request('sign-transaction', params, options);
  signAndBroadcast = (params: unknown, options: unknown) => this.request('sign-and-broadcast', params, options);
  signArbitrary = (params: unknown, options: unknown) => this.request('sign-arbitrary', params, options);

  private request(method: 'sign-transaction' | 'sign-and-broadcast' | 'sign-arbitrary', params: unknown, options: unknown) {
    this.set({ ...this.state, requests: [...this.state.requests, { id: `sdk-${this.calls.length}`, method, expiresAt: 1, sent: false }] });
    return this.ask(method, params, options);
  }

  private ask(...call: unknown[]): Promise<never> {
    this.calls.push(call);
    return new Promise((resolve, reject) => this.answers.push({ resolve: resolve as Answer['resolve'], reject }));
  }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));
const action = (id: string) => MOBILE_ACTION_GROUPS.flatMap(group => group.actions).find(item => item.id === id) as DeepLinkAction;
const send = action('mobile-send');
const sendValues = { ...send.defaults, chainId: 'dev.gnoswap', from: 'g1wallet', to: 'g1to', amount: '1' };

let mobiles: FakeMobile[];
let service: DappRelay;

const create = () =>
  new DappRelay(options => {
    const mobile = new FakeMobile(options);
    mobiles.push(mobile);
    return mobile as unknown as AdenaMobile;
  });

beforeEach(() => {
  const items = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
  historyStore.set([]);
  mobileSessionStore.set(null);
  relaySettingsStore.set({ url: 'wss://relay.test' });
  mobileSettingsStore.set({ callback: 'https://onbloc.github.io/dapp-example/mobile', dappName: 'Test', expiresInMinutes: '10' });
  initial = IDLE;
  mobiles = [];
  service = create();
  service.start();
});

afterEach(() => {
  service.stop();
  vi.unstubAllGlobals();
});

describe('relay connection', () => {
  it('saves the account and completes the history entry', async () => {
    const done = service.connect('dev.gnoswap');
    expect(historyStore.get()).toMatchObject([{ actionId: 'relay-connect', status: 'pending' }]);
    expect(mobiles[0].options).toMatchObject({ relayUrl: 'wss://relay.test', dapp: { name: 'Test' } });
    expect(mobiles[0].calls).toEqual([['connect', undefined, { chainId: 'dev.gnoswap' }]]);

    mobiles[0].set(CONNECTED);
    mobiles[0].answers[0].resolve(ACCOUNT);
    await done;

    expect(service.getState()).toMatchObject({ status: 'connected', account: { address: 'g1wallet' } });
    expect(mobileSessionStore.get()).toMatchObject({ address: 'g1wallet', chainId: 'dev.gnoswap' });
    expect(historyStore.get()).toMatchObject([{ status: 'success' }]);
  });

  it('shows why it failed, but not a cancel', async () => {
    const declined = service.connect();
    mobiles[0].answers[0].reject(new AdenaMobileError('USER_REJECTED', 'User rejected the request'));
    await declined;
    expect(service.getState().error).toBe('User rejected the request');

    const canceled = service.connect();
    mobiles[0].answers[1].reject(new AdenaMobileError('CANCELED', 'The connection was canceled'));
    await canceled;
    expect(service.getState().error).toBeUndefined();
    expect(historyStore.get().map(({ status }) => status)).toEqual(['failure', 'failure']);
  });

  it('completes a connection the page was reloaded during', () => {
    void service.connect();
    service.stop();
    initial = { ...IDLE, status: 'connecting' };
    service = create();
    service.start();
    expect(historyStore.get()).toMatchObject([{ status: 'pending' }]);

    mobiles[1].set(CONNECTED);
    expect(historyStore.get()).toMatchObject([{ status: 'success' }]);
    expect(mobileSessionStore.get()?.address).toBe('g1wallet');
  });

  it('says so when the wallet could not be told about a disconnect', async () => {
    mobiles[0].set(CONNECTED);
    mobiles[0].disconnect.mockImplementationOnce(async () => {
      mobiles[0].set(IDLE);
      throw new Error('Adena could not be told yet');
    });
    await service.disconnect();
    expect(service.getState()).toMatchObject({ status: 'disconnected', error: 'Adena could not be told yet' });

    await service.disconnect();
    expect(service.getState().error).toBeUndefined();
  });

  it('makes a new client for another relay or dApp name', () => {
    relaySettingsStore.set({ url: 'wss://other.test' });
    expect(mobiles[0].stop).toHaveBeenCalled();
    expect(mobiles[1].options.relayUrl).toBe('wss://other.test');

    mobileSettingsStore.set(settings => ({ ...settings, dappName: 'Renamed' }));
    void service.connect();
    expect(mobiles[2].options.dapp.name).toBe('Renamed');
  });
});

describe('relay requests', () => {
  beforeEach(() => mobiles[0].set(CONNECTED));

  it('sends a transaction and completes it from the answer', async () => {
    const entry = service.send(send, sendValues, { expiresInMinutes: '60' });
    expect(entry).toMatchObject({ status: 'pending', requestId: 'sdk-0' });
    expect(mobiles[0].calls[0]).toMatchObject(['sign-and-broadcast', { messages: [{ type: '/bank.MsgSend' }] }, { chainId: 'dev.gnoswap', expiresInMs: 3_600_000 }]);

    mobiles[0].answers[0].resolve({ hash: 'HASH' });
    await settle();
    expect(historyStore.get()).toMatchObject([{ status: 'success', result: { data: { hash: 'HASH' } } }]);
  });

  it('refuses another request until the relay holds the first, also without its history entry', () => {
    service.send(send, sendValues);
    historyStore.set([]);
    expect(() => service.send(send, sendValues)).toThrow(/still being sent/);
    expect(mobiles[0].calls).toHaveLength(1);
    expect(historyStore.get()).toEqual([]);

    mobiles[0].set({ ...mobiles[0].state, requests: mobiles[0].state.requests.map(request => ({ ...request, sent: true })) });
    service.send(send, sendValues);
    expect(mobiles[0].calls).toHaveLength(2);
  });

  it('sends a message to sign', async () => {
    const sign = action('mobile-sign-arbitrary');
    service.send(sign, { ...sign.defaults, signer: 'g1wallet' });
    expect(mobiles[0].calls[0]).toMatchObject(['sign-arbitrary', { signer: 'g1wallet', purpose: 'auth/SignIn' }, { expiresInMs: 600_000 }]);
  });

  it('needs no deep-link callback or session', async () => {
    mobileSettingsStore.set(settings => ({ ...settings, callback: '' }));
    const sign = action('mobile-sign-arbitrary');
    const values = { ...sign.defaults, signer: 'g1wallet' };
    await expect(prepareRequest(sign, values)).rejects.toThrow(/callback/i);
    expect(prepareRelayRequest(sign, values)).toMatchObject({ body: { method: 'sign-arbitrary' }, expiresInMs: 600_000 });
    expect(service.send(sign, values)).toMatchObject({ status: 'pending' });
  });

  it('still checks the inputs and the expiry', () => {
    const sign = action('mobile-sign-arbitrary');
    expect(() => prepareRelayRequest(sign, { ...sign.defaults, signer: 'g1wallet', purpose: 'not valid' })).toThrow(/purpose/);
    expect(() => prepareRelayRequest(send, sendValues, { expiresInMinutes: '0' })).toThrow(/expiry/);
  });

  it('keeps the hash of a transaction whose outcome is unknown', async () => {
    service.send(send, sendValues);
    mobiles[0].answers[0].reject(new AdenaMobileError('TRANSACTION_PENDING', 'sent', { hash: 'HASH' }));
    await settle();
    expect(historyStore.get()).toMatchObject([{ status: 'failure', result: { error: { code: 'TRANSACTION_PENDING' }, data: { hash: 'HASH' } } }]);
  });

  it('completes a request made before a reload', () => {
    service.send(send, sendValues);
    mobiles[0].resumed({
      request: { id: 'sdk-0', method: 'sign-and-broadcast', expiresAt: 1, sent: true },
      response: { requestId: 'sdk-0', status: 'success', data: { hash: 'HASH' } },
    });
    expect(historyStore.get()).toMatchObject([{ status: 'success' }]);
  });

  it('refuses a connect request, and any request without a connection', () => {
    const connect = action('mobile-connect');
    expect(() => service.send(connect, connect.defaults)).toThrow(/relay card/);
    mobiles[0].set(IDLE);
    expect(() => service.send(send, sendValues)).toThrow(/over the relay first/);
    expect(historyStore.get()).toEqual([]);
  });
});

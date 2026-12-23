import { AdenaMobile, AdenaMobileError, type AdenaMobileOptions, type MobileAccount, type MobileState, type SignArbitraryParams, type TransactionParams } from '@adena-wallet/sdk/mobile';

import type { DeepLinkAction, FormValues } from '@/core/action';
import { addHistory, type HistoryEntry } from '@/features/history/history.store';
import { createId } from '@/lib/id';

import { completeResponse, dappMetadata, requestExpiry } from '../mobile.service';
import { mobileSettingsStore, type MobileSettings } from '../mobile.store';
import { validateSignArbitrary, type DappResponse } from '../protocol';
import { relaySettingsStore } from './relay.store';

export type RelayState = MobileState & { error?: string };

type MobileFactory = (options: AdenaMobileOptions) => AdenaMobile;

const IDLE: RelayState = { status: 'disconnected', account: null, pairing: null, requests: [], walletLink: null };

// Names the connect this tab waits for, across a reload.
const CONNECT_KEY = 'adena-dapp-example:mobile:relay:connect:v1';

const connected = (requestId: string, { address, publicKey, chainId }: MobileAccount): DappResponse => ({
  requestId,
  status: 'success',
  data: { address, publicKey, chainId },
});

const failure = (requestId: string, error: unknown): DappResponse => {
  const { code, message, data } =
    error instanceof AdenaMobileError ? error : { code: 'RELAY_ERROR', message: error instanceof Error ? error.message : String(error), data: undefined };

  return { requestId, status: 'failure', error: { code, message }, ...(data ? { data } : {}) };
};

// Checks what a relay request needs. The callback is only for deep links: the answer comes back over the relay.
export const prepareRelayRequest = (action: DeepLinkAction, values: FormValues, overrides: Partial<MobileSettings> = {}) => {
  const body = action.build(values);

  if (body.method === 'connect') {
    throw new Error('Connect with the relay card instead');
  }

  const inputError = body.method === 'sign-arbitrary' ? validateSignArbitrary(body.params) : null;

  if (inputError) {
    throw new Error(inputError);
  }

  const now = Date.now();
  const expiresAt = requestExpiry(body.method, { ...mobileSettingsStore.get(), ...overrides }, now) as number;

  return { body, expiresAt, expiresInMs: expiresAt - now };
};

// Whether a request of this action has not reached the relay yet. Another one would get its own id, so the wallet could run both.
export const isSubmitting = ({ requests }: RelayState, history: HistoryEntry[], actionId: string): boolean =>
  requests.some(({ id, sent }) => !sent && history.some(entry => entry.requestId === id && entry.actionId === actionId));

// Adena Mobile through @adena-wallet/sdk/mobile, with every connection and request kept in the history.
export class DappRelay {
  private mobile: AdenaMobile | null = null;
  private url = '';
  private dappName = '';
  private connecting: string | null = null;
  private error: string | undefined;
  private state = IDLE;
  private readonly listeners = new Set<() => void>();
  private stopSettings: (() => void) | null = null;

  constructor(private readonly createMobile: MobileFactory = options => new AdenaMobile(options)) {}

  // Picks up the session and the answers of an earlier visit.
  readonly start = (): void => {
    this.stopSettings ??= relaySettingsStore.subscribe(() => this.open());
    this.open();
  };

  readonly stop = (): void => {
    this.stopSettings?.();
    this.stopSettings = null;
    this.close();
  };

  readonly getState = (): RelayState => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  // Resolves once the user approved. On a phone the SDK opens Adena; elsewhere state.pairing holds the QR code.
  async connect(chainId?: string): Promise<void> {
    // The wallet shows the name the client was made with.
    if (this.dappName !== dappMetadata().name) {
      this.close();
    }

    const mobile = this.open();
    const requestId = createId('pair');

    // An earlier connect this one replaces is still waiting for its own answer.
    this.connecting = requestId;
    sessionStorage.setItem(CONNECT_KEY, requestId);

    this.publish(undefined);
    addHistory({
      platform: 'mobile',
      actionId: 'relay-connect',
      title: 'Connect (relay)',
      values: chainId ? { chainId } : {},
      status: 'pending',
      requestId,
      request: { transport: 'relay', method: 'connect', ...(chainId ? { chainId } : {}) },
    });

    try {
      completeResponse(connected(requestId, await mobile.connect(chainId ? { chainId } : {})));
    } catch (error) {
      const response = failure(requestId, error);
      completeResponse(response);
      if (response.error?.code !== 'CANCELED') {
        this.publish(response.error?.message);
      }
    } finally {
      if (this.connecting === requestId) {
        this.connecting = null;
        sessionStorage.removeItem(CONNECT_KEY);
      }
    }
  }

  cancelConnect(): void {
    this.mobile?.cancelConnect();
  }

  openWallet(): void {
    this.mobile?.openWallet();
  }

  async disconnect(): Promise<void> {
    this.publish(undefined);

    try {
      await this.mobile?.disconnect();
    } catch (error) {
      // Disconnected here, but the wallet may not know yet. A connection started meanwhile keeps its own message.
      if (this.mobile?.getState().status === 'disconnected') {
        this.publish(error instanceof Error ? error.message : String(error));
      }
    }
  }

  // Sends a request over the session; the answer completes the returned history entry.
  send(action: DeepLinkAction, values: FormValues, overrides: Partial<MobileSettings> = {}): HistoryEntry {
    const mobile = this.open();

    if (!mobile.getState().account) {
      throw new Error('Connect Adena Mobile over the relay first');
    }

    const { body, expiresAt, expiresInMs } = prepareRelayRequest(action, values, overrides);
    const { method, params } = body;
    const chainId = 'chainId' in body ? body.chainId : undefined;
    const options = { expiresInMs, ...(chainId ? { chainId } : {}) };
    const known = new Set(mobile.getState().requests.map(({ id }) => id));
    const answer: Promise<object> =
      method === 'sign-arbitrary'
        ? mobile.signArbitrary(params as SignArbitraryParams, options)
        : method === 'sign-transaction'
          ? mobile.signTransaction(params as TransactionParams, options)
          : mobile.signAndBroadcast(params as TransactionParams, options);
    // The SDK's own id, which names the request again if the page is reloaded before the answer. None when nothing was sent.
    const requestId = mobile.getState().requests.find(({ id }) => !known.has(id))?.id ?? createId('req');
    const entry = addHistory({
      platform: 'mobile',
      actionId: action.id,
      title: action.title,
      values,
      status: 'pending',
      requestId,
      request: { transport: 'relay', id: requestId, method, ...(chainId ? { chainId } : {}), expiresAt, params },
    });

    answer.then(
      data => completeResponse({ requestId, status: 'success', data: { ...data } }),
      (error: unknown) => completeResponse(failure(requestId, error)),
    );
    return entry;
  }

  private close(): void {
    this.mobile?.stop();
    this.mobile = null;
  }

  // One client per relay URL: a session belongs to the relay it was made on.
  private open(): AdenaMobile {
    const url = relaySettingsStore.get().url.trim();

    if (this.mobile && this.url === url) {
      return this.mobile;
    }

    this.close();

    const dapp = dappMetadata();
    const mobile = this.createMobile({ dapp, relayUrl: url });

    this.mobile = mobile;
    this.url = url;
    this.dappName = dapp.name;
    mobile.subscribe(() => this.mobile === mobile && this.publish(this.error));
    mobile.onResumedAnswer(({ response }) => completeResponse(response));
    mobile.start();
    this.publish(undefined);
    return mobile;
  }

  // A connection the page was reloaded during has no promise left; the SDK's state tells how it ended.
  private finishResumedConnect(): void {
    const requestId = this.connecting ? null : sessionStorage.getItem(CONNECT_KEY);
    const { status, account } = this.state;

    if (!requestId || status === 'connecting') {
      return;
    }

    sessionStorage.removeItem(CONNECT_KEY);
    completeResponse(account ? connected(requestId, account) : failure(requestId, new Error('The connection was not completed')));
  }

  private publish(error: string | undefined): void {
    this.error = error;
    this.state = { ...(this.mobile?.getState() ?? IDLE), ...(error ? { error } : {}) };
    this.listeners.forEach(listener => listener());
    this.finishResumedConnect();
  }
}

export const dappRelay = new DappRelay();

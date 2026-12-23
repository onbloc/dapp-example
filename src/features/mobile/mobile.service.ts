import type { DeepLinkAction, FormValues } from '@/core/action';
import { addHistory, findHistoryByRequestId, updateHistory, type HistoryEntry } from '@/features/history/history.store';
import { createId } from '@/lib/id';

import {
  deleteDappSession,
  dropReplacedSession,
  findDappSession,
  mobileSessionStore,
  mobileSettingsStore,
  saveDappSession,
  type MobileSettings,
} from './mobile.store';
import {
  buildRequestUrl,
  MAX_REQUEST_TTL_MS,
  parseDappSession,
  parseResponseParam,
  payloadSigner,
  PROTOCOL_VERSION,
  validateCallback,
  validatePayload,
  type DappMethod,
  type DappRequestPayload,
  type DappResponse,
} from './protocol';
import { QUICK_PATH } from './quick-links';

export interface PreparedRequest {
  payload: DappRequestPayload;
  url: string;
}

export const appUrl = (): string => `${window.location.origin}${import.meta.env.BASE_URL}`;

export const dappMetadata = (settings: MobileSettings = mobileSettingsStore.get()) => {
  const url = appUrl();
  return { name: settings.dappName.trim() || 'Adena dApp Example', url, icon: `${url}favicon.svg` };
};

// Connect may skip the expiry; every other method needs one within 24 h.
export const requestExpiry = (method: DappMethod, settings: MobileSettings, now = Date.now()): number | undefined => {
  const minutes = Number(settings.expiresInMinutes);

  if (method === 'connect') {
    return minutes > 0 ? now + minutes * 60_000 : undefined;
  }
  if (!(minutes > 0) || minutes * 60_000 > MAX_REQUEST_TTL_MS) {
    throw new Error('Transaction and sign requests need an expiry of 1 to 1440 minutes. Update "Expires in" in Settings.');
  }
  return now + minutes * 60_000;
};

// The pages that read a wallet answer (useWalletCallback), relative to the base path.
const CALLBACK_PATHS = ['mobile', QUICK_PATH];

// A connect answer carries the session key, so it may only come back to one of those pages.
const validateConnectCallback = (callback: string): string | null => {
  const { origin, pathname } = new URL(callback);
  const paths = CALLBACK_PATHS.map(path => `${import.meta.env.BASE_URL}${path}`);

  return origin === window.location.origin && paths.includes(pathname)
    ? null
    : `The Connect answer holds a session key, so its callback must be ${paths.join(' or ')} on ${window.location.origin}`;
};

// The payload with every check that needs no session.
export const draftRequest = (action: DeepLinkAction, values: FormValues, overrides: Partial<MobileSettings> = {}): DappRequestPayload => {
  const settings = { ...mobileSettingsStore.get(), ...overrides };
  const body = action.build(values);
  const callback = settings.callback.trim();
  const callbackError =
    (callback || body.method !== 'sign-and-broadcast' ? validateCallback(callback) : null) ??
    (body.method === 'connect' ? validateConnectCallback(callback) : null);

  if (callbackError) {
    throw new Error(`${callbackError}. Update the callback URL in Settings.`);
  }

  const now = Date.now();
  const expiresAt = requestExpiry(body.method, settings, now);
  const payload: DappRequestPayload = {
    version: PROTOCOL_VERSION,
    id: createId('req'),
    ...(callback ? { callback } : {}),
    dapp: dappMetadata(settings),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...body,
  };
  const payloadError = validatePayload(payload, now);

  if (payloadError) {
    throw new Error(payloadError);
  }

  return payload;
};

export const prepareRequest = async (action: DeepLinkAction, values: FormValues, overrides: Partial<MobileSettings> = {}): Promise<PreparedRequest> => {
  const payload = draftRequest(action, values, overrides);
  const base = overrides.linkBase ?? mobileSettingsStore.get().linkBase;
  const session = findDappSession(payloadSigner(payload) ?? mobileSessionStore.get()?.address);

  return { payload, url: await buildRequestUrl(payload, { base, session }) };
};

// Drops the saved account and its deep link session.
export const forgetAccount = (...addresses: (string | undefined)[]): void => {
  const connected = mobileSessionStore.get()?.address;

  [...addresses, connected].forEach(address => address && deleteDappSession(address));
  mobileSessionStore.set(null);
};

// The session key never reaches the history or the page.
const withoutSessionKey = (response: DappResponse): DappResponse => {
  if (!response.data || !('session' in response.data)) {
    return response;
  }
  const { session: _secret, ...data } = response.data;
  return { ...response, data };
};

// Records the request before leaving the page so the callback can be matched when the wallet returns.
export const recordRequest = (action: DeepLinkAction, values: FormValues, prepared: PreparedRequest): HistoryEntry =>
  addHistory({
    platform: 'mobile',
    actionId: action.id,
    title: action.title,
    values,
    status: 'pending',
    requestId: prepared.payload.id,
    request: prepared.payload,
  });

export interface CallbackResult {
  response: DappResponse;
  entry?: HistoryEntry;
  // A successful Connect this browser did not send: it can only be completed where it was answered.
  unmatchedConnect?: boolean;
}

// Completes the matching history entry; a successful Connect also saves the account and its session.
export const completeResponse = (answer: DappResponse): CallbackResult => {
  const response = withoutSessionKey(answer);
  const pending = findHistoryByRequestId(response.requestId);
  const status = response.status;

  if (pending) {
    updateHistory(pending.id, { status, result: response, completedAt: Date.now() });
  } else {
    // Not sent from this browser (e.g. the link was opened on another device): keep it, flagged as unmatched.
    addHistory({
      platform: 'mobile',
      actionId: 'unmatched-callback',
      title: 'Unmatched wallet response',
      values: {},
      status,
      requestId: response.requestId,
      result: response,
      completedAt: Date.now(),
    });
  }

  const request = pending?.request as { method?: DappMethod; chainId?: string } | undefined;
  const address = response.data?.address;

  if (status === 'success' && request?.method === 'connect' && typeof address === 'string') {
    mobileSessionStore.set({
      address,
      publicKey: response.data?.publicKey,
      chainId: typeof response.data?.chainId === 'string' ? response.data.chainId : request.chainId,
      connectedAt: Date.now(),
    });

    // Only the first answer to a request: a replayed link must not bring back a replaced session.
    const session = pending?.status === 'pending' ? parseDappSession(answer.data?.session) : null;
    if (session) {
      saveDappSession(address, session, pending?.createdAt);
    }
  }

  // Only a Connect answers with a session. This one is not stored, but the wallet has replaced any
  // earlier session of the account with it. A forged link can do no more than ask for a new Connect.
  const replacement = !pending && status === 'success' ? parseDappSession(answer.data?.session) : null;
  const unmatchedConnect = replacement !== null && typeof address === 'string';

  if (replacement && typeof address === 'string') {
    dropReplacedSession(address, replacement);
  }

  return { response, entry: pending ? findHistoryByRequestId(response.requestId) : undefined, ...(unmatchedConnect ? { unmatchedConnect } : {}) };
};

export const handleCallback = (encoded: string): CallbackResult => completeResponse(parseResponseParam(encoded));

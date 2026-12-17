import type { DeepLinkAction, FormValues } from '@/core/action';
import { addHistory, findHistoryByRequestId, updateHistory, type HistoryEntry } from '@/features/history/history.store';
import { createId } from '@/lib/id';

import { mobileSessionStore, mobileSettingsStore, type MobileSettings } from './mobile.store';
import {
  buildRequestUrl,
  MAX_REQUEST_TTL_MS,
  parseResponseParam,
  validateCallback,
  validatePayload,
  type DappMethod,
  type DappRequestPayload,
  type DappResponse,
} from './protocol';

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

export const prepareRequest = (action: DeepLinkAction, values: FormValues, overrides: Partial<MobileSettings> = {}): PreparedRequest => {
  const settings = { ...mobileSettingsStore.get(), ...overrides };
  const body = action.build(values);
  const callback = settings.callback.trim();
  const callbackError = callback || body.method !== 'sign-and-broadcast' ? validateCallback(callback) : null;

  if (callbackError) {
    throw new Error(`${callbackError}. Update the callback URL in Settings.`);
  }

  const now = Date.now();
  const expiresAt = requestExpiry(body.method, settings, now);
  const payload: DappRequestPayload = {
    version: 1,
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

  return { payload, url: buildRequestUrl(payload) };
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
}

// Completes the matching history entry; a successful Connect also saves the account.
export const completeResponse = (response: DappResponse): CallbackResult => {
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
  }

  return { response, entry: pending ? findHistoryByRequestId(response.requestId) : undefined };
};

export const handleCallback = (encoded: string): CallbackResult => completeResponse(parseResponseParam(encoded));

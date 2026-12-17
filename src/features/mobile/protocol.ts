import { decodeBase64Url, encodeBase64Url } from '@/lib/base64url';

// Adena Mobile deep link protocol v1 (packages/adena-mobile/src/deeplink/dapp-protocol.ts).
//   Request:  adena://request?payload=<base64url(JSON RequestPayload)>
//   Response: <callback>?response=<base64url(JSON DappResponse)>
export const PROTOCOL_VERSION = 1;
export const DEEP_LINK_PREFIX = 'adena://request';
export const RESPONSE_PARAM = 'response';
export const MAX_PAYLOAD_BYTES = 64 * 1024;
export const MAX_MESSAGES = 16;
// Transaction and sign requests must expire within this long after the wallet receives them.
export const MAX_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_REQUEST_ID_LENGTH = 128;
export const MAX_DAPP_NAME_LENGTH = 64;

export type TransactionMethod = 'sign-transaction' | 'sign-and-broadcast';
export type DappMethod = 'connect' | TransactionMethod | 'sign-arbitrary';

export interface GnoMessage {
  type: string;
  value: Record<string, unknown>;
}

export interface TransactionParams {
  messages: GnoMessage[];
  memo?: string;
  gasWanted?: string;
  gasFee?: string;
}

// gno sign-data: the wallet signs { signer, data, origin, purpose } with the callback's origin bound in.
export interface SignArbitraryParams {
  signer: string;
  data: string;
  purpose: string;
}

// The part each action decides; id, callback, expiry and dApp metadata are added by `prepareRequest`.
export type DappRequestBody =
  | { method: 'connect'; chainId?: string }
  | { method: TransactionMethod; chainId: string; params: TransactionParams }
  | { method: 'sign-arbitrary'; chainId?: string; params: SignArbitraryParams };

export type DappRequestPayload = DappRequestBody & {
  version: number;
  id: string;
  // Optional for sign-and-broadcast only: the wallet then opens the transaction in the app.
  callback?: string;
  // Without a callback, dapp.url (https) is the origin the wallet checks the connection against.
  dapp: { name: string; url?: string; icon?: string };
  // Required for every method but connect, at most 24 h ahead.
  expiresAt?: number;
};

export interface DappResponse {
  requestId: string;
  status: 'success' | 'failure';
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
}

export const isTransactionMethod = (method: DappMethod): method is TransactionMethod => method === 'sign-transaction' || method === 'sign-and-broadcast';

export const buildRequestUrl = (payload: DappRequestPayload): string => {
  const encoded = encodeBase64Url(JSON.stringify(payload));

  if (encoded.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Payload is ${encoded.length} bytes; the wallet accepts up to ${MAX_PAYLOAD_BYTES}`);
  }

  return `${DEEP_LINK_PREFIX}?payload=${encodeURIComponent(encoded)}`;
};

const HTTPS_URL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?(?:[/?#]|$)/i;

// Mirrors the wallet's https check so a rejected callback is reported before leaving the page.
// The wallet also accepts app schemes, which only native apps can receive.
export const validateCallback = (callback: string): string | null =>
  HTTPS_URL.test(callback) ? null : 'The wallet only calls back to https URLs with a plain ASCII host';

export const isHttpsUrl = (url: string): boolean => HTTPS_URL.test(url);

// Mirrors the wallet's request checks that depend on the payload alone.
export const validatePayload = (payload: DappRequestPayload, now = Date.now()): string | null => {
  if (payload.id.length > MAX_REQUEST_ID_LENGTH) {
    return `id must be up to ${MAX_REQUEST_ID_LENGTH} characters`;
  }
  if (!payload.dapp.name || payload.dapp.name.length > MAX_DAPP_NAME_LENGTH) {
    return `dApp name must be 1 to ${MAX_DAPP_NAME_LENGTH} characters`;
  }
  if (payload.callback === undefined && payload.method !== 'sign-and-broadcast') {
    return 'callback is required';
  }
  if (payload.callback === undefined && !isHttpsUrl(payload.dapp.url ?? '')) {
    return 'Without a callback the wallet needs an https dapp.url (serve this page over https)';
  }
  if (payload.method !== 'connect') {
    if (payload.expiresAt === undefined) {
      return 'expiresAt is required for transaction and sign requests';
    }
    if (payload.expiresAt > now + MAX_REQUEST_TTL_MS) {
      return 'expiresAt must be within 24 hours';
    }
  }
  if (payload.method === 'sign-arbitrary') {
    return validateSignArbitrary(payload.params);
  }
  return null;
};

// Same limits as the wallet (packages/adena-mobile/src/crypto/sign-arbitrary.ts).
export const MAX_ARBITRARY_DATA_BYTES = 4096;
const PURPOSE_PATTERN = /^[A-Za-z0-9._/-]{1,64}$/;
// Control characters but the line feed, U+2028/U+2029 and unpaired surrogates.
const INVALID_DATA_CHARACTER = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u2028\u2029]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export const validateSignArbitrary = ({ data, purpose }: SignArbitraryParams): string | null => {
  if (data.length === 0) {
    return 'data is required';
  }
  if (INVALID_DATA_CHARACTER.test(data)) {
    return 'data may hold no control character but the line feed, no U+2028/U+2029 and no unpaired surrogate';
  }
  if (new TextEncoder().encode(data).length > MAX_ARBITRARY_DATA_BYTES) {
    return `data is over ${MAX_ARBITRARY_DATA_BYTES} UTF-8 bytes`;
  }
  if (!PURPOSE_PATTERN.test(purpose)) {
    return 'purpose must be 1-64 ASCII letters, digits or . _ / - (e.g. "auth/SignIn")';
  }
  return null;
};

export const parseResponseParam = (encoded: string): DappResponse => parseResponse(JSON.parse(decodeBase64Url(encoded)));

export const parseResponse = (value: unknown): DappResponse => {
  const response = value as DappResponse;

  if (!response || typeof response.requestId !== 'string' || (response.status !== 'success' && response.status !== 'failure')) {
    throw new Error('Malformed wallet response');
  }

  return response;
};

export const assertMessages = (messages: unknown): GnoMessage[] => {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('messages must be a non-empty array');
  }
  if (messages.length > MAX_MESSAGES) {
    throw new Error(`The wallet accepts up to ${MAX_MESSAGES} messages`);
  }
  return messages as GnoMessage[];
};

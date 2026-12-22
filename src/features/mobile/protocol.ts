import { decodeBase64Url, decodeBase64UrlBytes, encodeBase64Url, encodeBase64UrlBytes } from '@/lib/base64url';

// Adena Mobile deep link protocol v2 (packages/adena-mobile/src/deeplink/dapp-protocol.ts).
//   Request:  <base>?payload=<base64url(JSON RequestPayload)>[&session=<id>&mac=<tag>]
//             base = adena://request or https://adena.app/request
//             tag  = base64url(HMAC-SHA256(session key, payload query value)), on every method but connect
//   Response: <callback>#response=<base64url(JSON DappResponse)>
// A successful connect answers data.session = { id, key }. The key is a secret: never log or show it.
export const PROTOCOL_VERSION = 2;
export const LINK_BASES = { app: 'adena://request', https: 'https://adena.app/request' } as const;
export type LinkBase = keyof typeof LINK_BASES;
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
  // Optional for sign-and-broadcast only: the wallet then opens the transaction in the app and uses the session's origin.
  callback?: string;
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

export interface DappSession {
  id: string;
  key: string;
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
const isBase64Url = (value: unknown): value is string => typeof value === 'string' && BASE64URL.test(value);

export const parseDappSession = (value: unknown): DappSession | null => {
  const { id, key } = (value ?? {}) as Partial<DappSession>;
  // The key is decoded, and no base64 string is one character longer than a multiple of four.
  return isBase64Url(id) && isBase64Url(key) && key.length % 4 !== 1 ? { id, key } : null;
};

export const computeMac = async (key: string, payload: string): Promise<string> => {
  const hmacKey = await crypto.subtle.importKey('raw', decodeBase64UrlBytes(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const tag = await crypto.subtle.sign('HMAC', hmacKey, new TextEncoder().encode(payload));
  return encodeBase64UrlBytes(new Uint8Array(tag));
};

const SIGNER_FIELDS = ['caller', 'from_address', 'creator'];

export const isSignerField = (name: string): boolean => SIGNER_FIELDS.includes(name);

// The account a request is signed by; its connect session authenticates the link.
export const payloadSigner = (payload: DappRequestPayload): string | undefined => {
  if (payload.method === 'connect') {
    return undefined;
  }
  if (payload.method === 'sign-arbitrary') {
    return payload.params.signer;
  }
  return payload.params.messages
    .flatMap(message => Object.entries(message.value ?? {}))
    .find((entry): entry is [string, string] => isSignerField(entry[0]) && typeof entry[1] === 'string')?.[1];
};

export class MissingSessionError extends Error {}

export const buildRequestUrl = async (
  payload: DappRequestPayload,
  { base = 'app', session }: { base?: LinkBase; session?: DappSession | null } = {},
): Promise<string> => {
  const encoded = encodeBase64Url(JSON.stringify(payload));

  if (encoded.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Payload is ${encoded.length} bytes; the wallet accepts up to ${MAX_PAYLOAD_BYTES}`);
  }

  const url = `${LINK_BASES[base]}?payload=${encoded}`;

  if (payload.method === 'connect') {
    return url;
  }
  if (!session) {
    throw new MissingSessionError('Connect first: this browser has no wallet session for the signing account');
  }
  return `${url}&session=${session.id}&mac=${await computeMac(session.key, encoded)}`;
};

const HTTPS_URL = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?(?:[/?#]|$)/i;

// Mirrors the wallet's https check so a rejected callback is reported before leaving the page.
// The wallet also accepts app schemes, which only native apps can receive.
export const validateCallback = (callback: string): string | null => {
  if (!HTTPS_URL.test(callback)) {
    return 'The wallet only calls back to https URLs with a plain ASCII host';
  }
  // The wallet answers in the fragment.
  return callback.includes('#') ? 'The callback URL must not contain #' : null;
};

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

export const readResponseFragment = (hash: string): string | null => new URLSearchParams(hash.replace(/^#/, '')).get(RESPONSE_PARAM);

export const parseResponseParam = (encoded: string): DappResponse => {
  let value: unknown;

  try {
    value = JSON.parse(decodeBase64Url(encoded));
  } catch {
    // A parser error quotes the input, which may hold the session key.
    throw new Error('Malformed wallet response');
  }

  return parseResponse(value);
};

export const parseResponse = (value: unknown): DappResponse => {
  const response = value as DappResponse;

  if (!response || typeof response.requestId !== 'string' || (response.status !== 'success' && response.status !== 'failure')) {
    throw new Error('Malformed wallet response');
  }

  // `data` is read by key, so anything but an object is left out.
  const { data, ...rest } = response;
  return data !== null && typeof data === 'object' && !Array.isArray(data) ? response : rest;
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

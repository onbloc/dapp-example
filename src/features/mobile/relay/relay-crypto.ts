import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { x25519 } from '@noble/curves/ed25519.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import { bytesToBase64 } from '@/lib/json';

// Relay crypto (adena-push-service docs/relay.md, packages/adena-mobile/src/relay/relay-crypto.ts).
// Envelope = base64(0x00 || nonce(12) || ChaCha20-Poly1305(key, nonce, UTF-8 JSON)).
export const RELAY_KEY_BYTES = 32;
// The relay's default cap on one message, counted in base64 characters.
export const RELAY_MAX_MESSAGE_CHARS = 96 * 1024;

const ENVELOPE_TYPE = 0;
const NONCE_BYTES = 12;
const SESSION_INFO = utf8ToBytes('adena-relay-session-v1');

export interface RelayKeyPair {
  privateKey: Uint8Array;
  publicKey: Uint8Array;
}

export const randomKey = (): Uint8Array => randomBytes(RELAY_KEY_BYTES);

export const relayTopicOf = (key: Uint8Array): string => bytesToHex(sha256(key));

export const createRelayKeyPair = (): RelayKeyPair => {
  const privateKey = x25519.utils.randomSecretKey();
  return { privateKey, publicKey: x25519.getPublicKey(privateKey) };
};

// shared = X25519(own, peer); sessionKey = HKDF-SHA256(shared, salt = pairingKey, info, 32). Throws on a low-order key.
export const deriveSessionKey = (privateKey: Uint8Array, peerPublicKey: Uint8Array, pairingKey: Uint8Array): Uint8Array =>
  hkdf(sha256, x25519.getSharedSecret(privateKey, peerPublicKey), pairingKey, SESSION_INFO, RELAY_KEY_BYTES);

export const sealRelayMessage = (key: Uint8Array, body: unknown): string => {
  const nonce = randomBytes(NONCE_BYTES);
  const sealed = chacha20poly1305(key, nonce).encrypt(utf8ToBytes(JSON.stringify(body)));
  const envelope = new Uint8Array(1 + NONCE_BYTES + sealed.length);

  envelope[0] = ENVELOPE_TYPE;
  envelope.set(nonce, 1);
  envelope.set(sealed, 1 + NONCE_BYTES);
  return bytesToBase64(envelope);
};

// Throws when the message is not ours to read (wrong key, tampered or malformed).
export const openRelayMessage = (key: Uint8Array, message: string): unknown => {
  const envelope = Uint8Array.from(atob(message), char => char.charCodeAt(0));

  if (envelope.length <= 1 + NONCE_BYTES || envelope[0] !== ENVELOPE_TYPE) {
    throw new Error('Unsupported relay envelope');
  }

  const opened = chacha20poly1305(key, envelope.subarray(1, 1 + NONCE_BYTES)).decrypt(envelope.subarray(1 + NONCE_BYTES));
  return JSON.parse(new TextDecoder().decode(opened));
};

export const bytesToBase64Url = (bytes: Uint8Array): string => bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const base64UrlToBytes = (value: string): Uint8Array => {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4)), char => char.charCodeAt(0));
};

export { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

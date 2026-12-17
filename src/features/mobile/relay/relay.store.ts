import { createPersistedStore } from '@/lib/storage';

// Dev relay used by Adena Mobile debug and QA builds (packages/adena-mobile/src/config/servers.json).
export const DEFAULT_RELAY_URL = 'wss://dev-relay.adena.app';

// A QR shown on this page; keys are hex. Kept in storage so a reload still receives the wallet's answer.
export interface RelayPairing {
  // Proposal id: the wallet answers the Connect with it as requestId.
  id: string;
  topic: string;
  pairingKey: string;
  privateKey: string;
  uri: string;
  chainId?: string;
  expiresAt: number;
  // False until the proposal is stored on the relay; the QR is shown only then.
  ready: boolean;
}

export interface RelaySession {
  topic: string;
  key: string;
  proposalId: string;
  // Filled by the Connect response, which arrives on the session topic after the pairing response.
  address?: string;
  publicKey?: unknown;
  chainId?: string;
  createdAt: number;
  expiresAt: number;
}

export interface RelayState {
  pairing: RelayPairing | null;
  session: RelaySession | null;
  error?: string;
}

export const relayStore = createPersistedStore<RelayState>('mobile:relay:v1', { pairing: null, session: null });

export const relaySettingsStore = createPersistedStore<{ url: string }>('mobile:relay:settings:v1', { url: DEFAULT_RELAY_URL });

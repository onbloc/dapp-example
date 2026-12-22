import { createPersistedStore } from '@/lib/storage';

import type { DappSession, LinkBase } from './protocol';

export interface MobileSession {
  address: string;
  publicKey?: unknown;
  chainId?: string;
  connectedAt: number;
}

export interface MobileSettings {
  callback: string;
  dappName: string;
  expiresInMinutes: string;
  // Set per page; adena://request when left out.
  linkBase?: LinkBase;
}

export const defaultCallback = (): string => `${window.location.origin}${import.meta.env.BASE_URL}mobile`;

export const mobileSessionStore = createPersistedStore<MobileSession | null>('mobile:session:v1', null);

export interface StoredDappSession extends DappSession {
  // When the connect behind it was sent: the wallet keeps the session of the latest connect.
  requestedAt?: number;
}

// Deep link sessions from connect answers, by account address (one per account on any chain). The keys are secrets.
export const dappSessionsStore = createPersistedStore<Record<string, StoredDappSession>>('mobile:dapp-sessions:v2', {});

const sessionOf = (sessions: Record<string, StoredDappSession>, address: string): StoredDappSession | null =>
  Object.hasOwn(sessions, address) ? sessions[address] : null;

const without = (sessions: Record<string, StoredDappSession>, address: string) => Object.fromEntries(Object.entries(sessions).filter(([key]) => key !== address));

export const findDappSession = (address: string | undefined): DappSession | null => (address ? sessionOf(dappSessionsStore.get(), address) : null);

// Ignores a session from a request older than the stored one's.
export const saveDappSession = (address: string, session: DappSession, requestedAt = 0): void =>
  dappSessionsStore.update(sessions =>
    (sessionOf(sessions, address)?.requestedAt ?? 0) > requestedAt ? sessions : { ...sessions, [address]: { ...session, requestedAt } },
  );

export const deleteDappSession = (address: string): void => dappSessionsStore.update(sessions => without(sessions, address));

// For a session the wallet replaced with `current`.
export const dropReplacedSession = (address: string, current: DappSession): void =>
  dappSessionsStore.update(sessions => (sessionOf(sessions, address)?.id === current.id ? sessions : without(sessions, address)));

export const mobileSettingsStore = createPersistedStore<MobileSettings>('mobile:settings:v1', {
  callback: defaultCallback(),
  dappName: 'Adena dApp Example',
  expiresInMinutes: '10',
});

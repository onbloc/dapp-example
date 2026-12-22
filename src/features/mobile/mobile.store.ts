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

// Deep link sessions from connect answers, by account address (one per account on any chain). The keys are secrets.
export const dappSessionsStore = createPersistedStore<Record<string, DappSession>>('mobile:dapp-sessions:v2', {});

export const findDappSession = (address: string | undefined): DappSession | null => {
  const sessions = dappSessionsStore.get();
  return address && Object.hasOwn(sessions, address) ? sessions[address] : null;
};

export const saveDappSession = (address: string, session: DappSession): void =>
  dappSessionsStore.set(sessions => ({ ...sessions, [address]: session }));

export const deleteDappSession = (address: string): void =>
  dappSessionsStore.set(sessions => Object.fromEntries(Object.entries(sessions).filter(([key]) => key !== address)));

export const mobileSettingsStore = createPersistedStore<MobileSettings>('mobile:settings:v1', {
  callback: defaultCallback(),
  dappName: 'Adena dApp Example',
  expiresInMinutes: '10',
});

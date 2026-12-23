import type { MobileState } from '@adena-wallet/sdk/mobile';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DeepLinkAction } from '@/core/action';
import { ActionCard } from '@/features/actions/ActionCard';
import { addHistory, historyStore } from '@/features/history/history.store';

import { MOBILE_ACTION_GROUPS } from '../actions';
import { RelayStepCard } from '../MobileExamplePage';

const ADDRESS = 'g1ffzxha57dh0qgv9ma5v393ur0zexfvp6lsjpae';
const relay = vi.hoisted(() => ({ state: {} as MobileState }));

vi.mock('./use-relay', () => ({ useRelay: () => relay.state }));

const send = MOBILE_ACTION_GROUPS.flatMap(group => group.actions).find(item => item.id === 'mobile-send') as DeepLinkAction;
const action: DeepLinkAction = { ...send, defaults: { ...send.defaults, from: ADDRESS, to: ADDRESS, amount: '1' } };

const requested = (actionId: string, sent: boolean) => {
  addHistory({ platform: 'mobile', actionId, title: 'Send', values: {}, status: 'pending', requestId: 'sdk-0' });
  relay.state = { ...relay.state, requests: [{ id: 'sdk-0', method: 'sign-and-broadcast', expiresAt: 1, sent }] };
};

beforeEach(() => {
  historyStore.set([]);
  relay.state = {
    status: 'connected',
    account: { address: ADDRESS, publicKey: 'cHVi', chainId: 'dev.gnoswap', expiresAt: 1 },
    pairing: null,
    requests: [],
    walletLink: null,
  };
});

describe.each([
  ['ActionCard', () => <ActionCard action={action} />],
  ['RelayStepCard', () => <RelayStepCard action={action} address={ADDRESS} />],
])('relay send button of %s', (_name, card) => {
  const isDisabled = () => {
    const button = renderToStaticMarkup(card())
      .match(/<button[^>]*>.*?<\/button>/g)
      ?.find(item => item.includes('Send over relay'));
    expect(button).toBeDefined();
    return button!.includes('disabled');
  };

  it('is disabled until the relay holds the request', () => {
    expect(isDisabled()).toBe(false);
    requested(action.id, false);
    expect(isDisabled()).toBe(true);
    requested(action.id, true);
    expect(isDisabled()).toBe(false);
  });

  it('is enabled again once the request failed', () => {
    requested(action.id, false);
    relay.state = { ...relay.state, requests: [] };
    expect(isDisabled()).toBe(false);
  });

  it('ignores a request of another card', () => {
    requested('another-action', false);
    expect(isDisabled()).toBe(false);
  });
});

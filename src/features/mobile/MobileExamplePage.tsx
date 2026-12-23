import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';

import type { DeepLinkAction } from '@/core/action';
import { msgSend } from '@/core/gno-messages';
import { historyStore } from '@/features/history/history.store';
import { derivePkgAddress } from '@/lib/gno-address';
import { stringify } from '@/lib/json';
import { isMobileDevice } from '@/lib/platform';
import { createPersistedStore } from '@/lib/storage';
import { useStore } from '@/lib/use-store';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';
import { CodeBlock } from '@/ui/CodeBlock';
import { CopyButton } from '@/ui/CopyButton';
import { ExternalIcon, PhoneIcon } from '@/ui/icons';

import { CONNECT_QR_CAPTION, QrCode } from '../actions/QrCode';
import { CallbackBanner, useWalletCallback } from './MobilePage';
import { forgetAccount, prepareRequest, recordRequest } from './mobile.service';
import { dappSessionsStore, mobileSessionStore, mobileSettingsStore } from './mobile.store';
import type { GnoMessage, LinkBase } from './protocol';
import {
  ADDRESS_PARAM,
  CHAIN_PARAM,
  isGnoAddress,
  LINK_PARAM,
  MODE_PARAM,
  QUICK_CHAINS,
  quickPageUrl,
  resolveLinkBase,
  resolveQuickChain,
  resolveQuickMode,
} from './quick-links';
import { RelayCard } from './relay/RelayCard';
import { dappRelay, isSubmitting } from './relay/relay.service';
import { useRelay } from './relay/use-relay';
import { buildGnotToGnsSwap, GNOSWAP } from './templates/gnoswap-swap';
import { useLaunchLink } from './use-launch-link';
import { usePreparedRequest } from './use-prepared-request';

export const QUICK_RECIPIENT = 'g1ffzxha57dh0qgv9ma5v393ur0zexfvp6lsjpae';
const ONE_GNOT_UGNOT = '1000000';
// The wallet requires expiresAt on transaction requests, at most 24 h ahead.
const EXPIRES_IN_MINUTES = '60';

// Off by default: without a callback the wallet opens the broadcast transaction in the app.
const returnStore = createPersistedStore<boolean>('mobile:example:return:v1', false);

const tx = (chainId: string, messages: GnoMessage[]) => ({
  method: 'sign-and-broadcast' as const,
  chainId,
  params: { messages, memo: '' },
});

const buildSteps = (chainId: string, routerAddress: string): DeepLinkAction[] => [
  {
    kind: 'deeplink',
    id: 'quick-connect',
    group: 'quick',
    title: '1. Connect Account',
    description: `Connect on ${chainId}.`,
    fields: [],
    defaults: {},
    build: () => ({ method: 'connect', chainId }),
  },
  {
    kind: 'deeplink',
    id: 'quick-send',
    group: 'quick',
    title: '2. Send 1 GNOT',
    description: `/bank.MsgSend 1 GNOT to ${QUICK_RECIPIENT}.`,
    fields: [],
    defaults: {},
    build: values => tx(chainId, [msgSend(values.address, QUICK_RECIPIENT, `${ONE_GNOT_UGNOT}ugnot`)]),
  },
  {
    kind: 'deeplink',
    id: 'quick-swap',
    group: 'quick',
    title: '3. Swap 1 GNOT → GNS',
    description: 'Deposit → Approve → ExactInSwapRoute (wugnot:GNS 0.3%). Minimum received is 0.',
    fields: [],
    defaults: {},
    build: values => tx(chainId, buildGnotToGnsSwap(values.address, ONE_GNOT_UGNOT, routerAddress)),
  },
];

// The wallet accepts each request id once, so a displayed QR is replaced with a fresh request.
const QR_ROTATE_MS = 5_000;

const useRotation = (): number => {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const next = () => setTick(value => value + 1);
    const onVisible = () => document.visibilityState === 'visible' && next();
    const timer = setInterval(next, QR_ROTATE_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return tick;
};

interface StepCardProps {
  action: DeepLinkAction;
  chainId: string;
  address: string;
  returnToPage: boolean;
  linkBase: LinkBase;
}

const StepCard = ({ action, chainId, address, returnToPage, linkBase }: StepCardProps) => {
  const needsAddress = action.id !== 'quick-connect';
  const values = useMemo(() => ({ address }), [address]);
  const overrides = useMemo(() => {
    // Connect returns the address; a broadcast returns here only when asked to.
    const page = { [CHAIN_PARAM]: chainId, [LINK_PARAM]: linkBase === 'https' ? linkBase : '' };
    const callback = !needsAddress ? quickPageUrl(page) : returnToPage ? quickPageUrl({ ...page, [ADDRESS_PARAM]: address }) : '';
    return { callback, expiresInMinutes: EXPIRES_IN_MINUTES, linkBase };
  }, [needsAddress, returnToPage, chainId, address, linkBase]);

  const tick = useRotation();

  const settings = useStore(mobileSettingsStore);
  const account = useStore(mobileSessionStore);
  const dappSessions = useStore(dappSessionsStore);
  const inputError = !needsAddress
    ? null
    : !address
      ? 'Connect first, or enter the account address above.'
      : !isGnoAddress(address)
        ? `${address} is not a valid g1 address.`
        : null;
  const build = useCallback(() => prepareRequest(action, values, overrides), [action, values, overrides]);
  // tick only forces a new request id and expiry.
  const inputs = [build, inputError, settings, account, dappSessions];
  const built = usePreparedRequest(inputError ? null : build, inputs, tick);
  const launch = useLaunchLink(inputError ? null : build, inputs);
  const prepared = inputError ? { ok: false as const, error: inputError } : (built ?? { ok: false as const, error: 'Preparing the request…' });

  // Synchronous up to the navigation: the link was prepared before the click.
  const open = () => {
    // A request id is opened once, so the callback matches exactly one history entry.
    const request = launch.take();
    if (request) {
      recordRequest(action, values, request);
      window.location.href = request.url;
    }
  };

  return (
    <article className="card compact">
      <header className="card-header">
        <div>
          <h3>{action.title}</h3>
          <p>{action.description}</p>
        </div>
        <Badge tone={prepared.ok ? 'accent' : 'neutral'}>{prepared.ok ? 'ready' : 'not ready'}</Badge>
      </header>
      {prepared.ok ? (
        <>
          <QrCode value={prepared.url} caption={needsAddress ? undefined : CONNECT_QR_CAPTION} />
          <p className="hint">A new QR every {QR_ROTATE_MS / 1000} s: Adena accepts each request once.</p>
          <div className="card-actions">
            <Button variant="primary" size="lg" icon={<ExternalIcon />} disabled={!launch.ready} onClick={open}>
              Open in Adena
            </Button>
            <CopyButton text={prepared.url} label="Copy link" />
          </div>
        </>
      ) : (
        <p className="empty">{prepared.error}</p>
      )}
    </article>
  );
};

interface RelayStepCardProps {
  action: DeepLinkAction;
  address: string;
}

// Relay mode: the request goes to the paired phone and its answer completes the history entry shown here.
export const RelayStepCard = ({ action, address }: RelayStepCardProps) => {
  const history = useStore(historyStore);
  const [entryId, setEntryId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const relay = useRelay();
  const entry = entryId ? history.find(item => item.id === entryId) : undefined;
  const addressError = !address ? 'Connect over the relay first.' : !isGnoAddress(address) ? `${address} is not a valid g1 address.` : null;

  const send = () => {
    setError(null);
    setEntryId(null);
    try {
      setEntryId(dappRelay.send(action, { address }, { expiresInMinutes: EXPIRES_IN_MINUTES }).id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <article className="card compact">
      <header className="card-header">
        <div>
          <h3>{action.title}</h3>
          <p>{action.description}</p>
        </div>
        <Badge tone={addressError ? 'neutral' : 'accent'}>{addressError ? 'not ready' : 'ready'}</Badge>
      </header>
      {addressError ? <p className="empty">{addressError}</p> : <p className="hint">Approve it in Adena Mobile, which opens on this phone or gets a push notification.</p>}
      {error && <p className="inline-error">{error}</p>}
      <div className="card-actions">
        <Button variant="primary" size="lg" icon={<PhoneIcon />} disabled={Boolean(addressError)} loading={isSubmitting(relay, history, action.id)} onClick={send}>
          Send over relay
        </Button>
        {entry?.status === 'pending' && relay.walletLink && (
          <Button variant="ghost" size="sm" icon={<ExternalIcon />} onClick={() => dappRelay.openWallet()}>
            Open Adena
          </Button>
        )}
      </div>
      {entry && (
        <CodeBlock
          title={entry.status === 'pending' ? 'Pending' : entry.status === 'success' ? 'Response' : 'Error'}
          code={stringify(entry.result ?? 'Sent over the relay. Approve it in Adena Mobile…')}
          tone={entry.status}
        />
      )}
    </article>
  );
};

export const MobileExamplePage = () => {
  const [callback, dismiss] = useWalletCallback();
  const [params, setParams] = useSearchParams();
  const session = useStore(mobileSessionStore);
  const returnToPage = useStore(returnStore);
  const [routerAddress, setRouterAddress] = useState('');
  const relayAccount = useRelay().account;
  const chainId = resolveQuickChain(params.get(CHAIN_PARAM));
  const mode = resolveQuickMode(params.get(MODE_PARAM));
  const linkBase = resolveLinkBase(params.get(LINK_PARAM));
  const relayMode = mode === 'relay';
  const addressParam = params.get(ADDRESS_PARAM);
  // Relay requests are signed by the account the relay session was paired with.
  const address = relayMode ? (relayAccount?.address ?? '') : (addressParam ?? session?.address ?? '').trim();

  // Page settings live in the URL, so a link or QR to this page carries them.
  const setParam = (name: string, value: string, keepEmpty = false) =>
    setParams(
      prev => {
        if (value || keepEmpty) {
          prev.set(name, value);
        } else {
          prev.delete(name);
        }
        return prev;
      },
      { replace: true },
    );

  useEffect(() => {
    derivePkgAddress(GNOSWAP.routerPkg).then(setRouterAddress);
  }, []);

  useEffect(() => {
    // Also taken from an unmatched Connect, e.g. one opened from a desktop QR.
    const data = callback && 'response' in callback && callback.response.status === 'success' ? callback.response.data : undefined;
    if (data && typeof data.address === 'string' && 'publicKey' in data) {
      setParam(ADDRESS_PARAM, data.address);
    }
    // Runs once per wallet response; setParam is recreated on every render.
  }, [callback]);

  const steps = useMemo(() => (routerAddress ? buildSteps(chainId, routerAddress) : []), [chainId, routerAddress]);
  // Relay mode connects with the pairing card, so only the transaction steps remain.
  const relaySteps = useMemo(() => steps.filter(step => step.id !== 'quick-connect'), [steps]);

  return (
    <div className="page">
      <section className="hero">
        <Badge tone="accent">
          {chainId} · {relayMode ? 'relay' : 'QR'}
        </Badge>
        <h1>Mobile Quick Test</h1>
        <p>
          Fixed requests for testing Adena Mobile. Connect first: the send and swap requests are signed by the connected account and its session. In QR mode each request is a deep
          link QR and Adena shows the transaction in the app after a broadcast; in relay mode a pairing QR, or a link on the phone itself, connects once and
          requests are sent over the relay. Set <code>?mode=relay</code>, <code>?chain=</code>, <code>?address=</code> and <code>?link=https</code> in the URL to open this page
          preconfigured.
        </p>
        <Link to="/mobile">← All mobile examples</Link>
      </section>

      {callback && <CallbackBanner result={callback} onDismiss={dismiss} />}

      {chainId === 'gnoland-1' && <div className="notice">Mainnet: steps 2 and 3 move real GNOT, and the swap has no slippage protection.</div>}

      {!relayMode && !isMobileDevice() && (
        <div className="notice">
          To use deep links, open this page on the phone and tap Connect there: a Connect scanned from this screen is answered on the phone, which cannot complete it.
          From this computer, use the relay.
        </div>
      )}

      <article className="card compact">
        <header className="card-header">
          <div>
            <h3>Settings</h3>
            <p>Applied to every request on this page and kept in the URL.</p>
          </div>
          <Badge tone={address ? 'success' : 'neutral'}>{address ? (relayMode ? 'connected' : 'address set') : relayMode ? 'not connected' : 'no address'}</Badge>
        </header>
        <div className="fields">
          <div className="field">
            <label htmlFor="quick-mode">Connection</label>
            <select id="quick-mode" className="input" value={mode} onChange={event => setParam(MODE_PARAM, event.target.value === 'relay' ? 'relay' : '')}>
              <option value="qr">QR (deep link)</option>
              <option value="relay">Relay (pairing QR or link)</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="quick-chain">Chain</label>
            <select id="quick-chain" className="input" value={chainId} onChange={event => setParam(CHAIN_PARAM, event.target.value)}>
              {QUICK_CHAINS.map(network => (
                <option key={network.chainId} value={network.chainId}>
                  {network.label} ({network.chainId})
                </option>
              ))}
            </select>
          </div>
          {!relayMode && (
            <>
              <div className="field">
                <label htmlFor="quick-address">Address</label>
                <div className="input-group">
                  <input
                    id="quick-address"
                    className="input mono"
                    value={addressParam ?? session?.address ?? ''}
                    placeholder="g1..."
                    spellCheck={false}
                    onChange={event => setParam(ADDRESS_PARAM, event.target.value.trim(), true)}
                  />
                  <Button size="sm" variant="ghost" onClick={() => (setParam(ADDRESS_PARAM, ''), forgetAccount(address))}>
                    Clear
                  </Button>
                </div>
              </div>
              <div className="field">
                <label htmlFor="quick-link">Link base</label>
                <select id="quick-link" className="input" value={linkBase} onChange={event => setParam(LINK_PARAM, event.target.value === 'https' ? 'https' : '')}>
                  <option value="app">adena://request</option>
                  <option value="https">https://adena.app/request</option>
                </select>
                {linkBase === 'https' && <small className="hint">Opens Adena only once adena.app hosts its app-link files. Otherwise the browser loads adena.app with the request in the URL.</small>}
              </div>
              <label className="check">
                <input type="checkbox" checked={returnToPage} onChange={event => returnStore.set(event.target.checked)} />
                Return to this page after a broadcast (off: Adena shows the transaction)
              </label>
            </>
          )}
        </div>
      </article>

      <div className="grid">
        {relayMode ? (
          <>
            <RelayCard fixedChainId={chainId} />
            {relaySteps.map(step => (
              <RelayStepCard key={`${chainId}:${step.id}`} action={step} address={address} />
            ))}
          </>
        ) : (
          steps.map(step => <StepCard key={step.id} action={step} chainId={chainId} address={address} returnToPage={returnToPage} linkBase={linkBase} />)
        )}
      </div>
    </div>
  );
};

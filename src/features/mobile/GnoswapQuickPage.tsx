import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';

import type { DeepLinkAction } from '@/core/action';
import { msgSend } from '@/core/gno-messages';
import { derivePkgAddress } from '@/lib/gno-address';
import { isMobileDevice } from '@/lib/platform';
import { createPersistedStore } from '@/lib/storage';
import { useStore } from '@/lib/use-store';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';
import { CopyButton } from '@/ui/CopyButton';
import { ExternalIcon } from '@/ui/icons';

import { QrCode } from '../actions/QrCode';
import { CallbackBanner, useWalletCallback } from './MobilePage';
import { prepareRequest, recordRequest } from './mobile.service';
import { mobileSessionStore } from './mobile.store';
import type { GnoMessage } from './protocol';
import { buildGnotToGnsSwap, GNOSWAP } from './templates/gnoswap-swap';

export const QUICK_RECIPIENT = 'g1ffzxha57dh0qgv9ma5v393ur0zexfvp6lsjpae';
const ONE_GNOT_UGNOT = '1000000';
// The wallet requires expiresAt on transaction requests, at most 24 h ahead.
const EXPIRES_IN_MINUTES = '60';

// Persisted apart from the session so an unmatched Connect (opened from a QR) can still fill it.
const quickAddressStore = createPersistedStore<string>('mobile:gnoswap:address:v1', '');

// Off by default: without a callback the wallet opens the broadcast transaction in the app.
const returnStore = createPersistedStore<boolean>('mobile:gnoswap:return:v1', false);

const quickCallback = () => `${window.location.origin}${import.meta.env.BASE_URL}mobile/gnoswap`;

const tx = (messages: GnoMessage[]) => ({
  method: 'sign-and-broadcast' as const,
  chainId: GNOSWAP.chainId,
  params: { messages, memo: '' },
});

const buildSteps = (routerAddress: string): DeepLinkAction[] => [
  {
    kind: 'deeplink',
    id: 'gnoswap-quick-connect',
    group: 'gnoswap',
    title: '1. Connect Account',
    description: `Connect on ${GNOSWAP.chainId}.`,
    fields: [],
    defaults: {},
    build: () => ({ method: 'connect', chainId: GNOSWAP.chainId }),
  },
  {
    kind: 'deeplink',
    id: 'gnoswap-quick-send',
    group: 'gnoswap',
    title: '2. Send 1 GNOT',
    description: `/bank.MsgSend 1 GNOT to ${QUICK_RECIPIENT}.`,
    fields: [],
    defaults: {},
    build: values => tx([msgSend(values.address, QUICK_RECIPIENT, `${ONE_GNOT_UGNOT}ugnot`)]),
  },
  {
    kind: 'deeplink',
    id: 'gnoswap-quick-swap',
    group: 'gnoswap',
    title: '3. Swap 1 GNOT → GNS',
    description: 'Deposit → Approve → ExactInSwapRoute (wugnot:GNS 0.3%). Minimum received is 0.',
    fields: [],
    defaults: {},
    build: values => tx(buildGnotToGnsSwap(values.address, ONE_GNOT_UGNOT, routerAddress)),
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

const StepCard = ({ action, address, returnToPage }: { action: DeepLinkAction; address: string; returnToPage: boolean }) => {
  const needsAddress = action.id !== 'gnoswap-quick-connect';
  const values = useMemo(() => ({ address }), [address]);
  const overrides = useMemo(
    () => ({ callback: needsAddress && !returnToPage ? '' : quickCallback(), expiresInMinutes: EXPIRES_IN_MINUTES }),
    [needsAddress, returnToPage],
  );

  const tick = useRotation();

  const prepared = useMemo(() => {
    if (needsAddress && !address) {
      return { ok: false as const, error: 'Connect first, or enter the account address above.' };
    }
    try {
      return { ok: true as const, ...prepareRequest(action, values, overrides) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
    }
    // tick only forces a new request id and expiry.
  }, [action, values, overrides, needsAddress, address, tick]);

  const open = () => {
    // A fresh request id per launch, so the callback matches exactly one history entry.
    const request = prepareRequest(action, values, overrides);
    recordRequest(action, values, request);
    window.location.href = request.url;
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
          <QrCode value={prepared.url} />
          <p className="hint">A new QR every {QR_ROTATE_MS / 1000} s: Adena accepts each request once.</p>
          <div className="card-actions">
            <Button variant="primary" size="lg" icon={<ExternalIcon />} onClick={open}>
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

export const GnoswapQuickPage = () => {
  const [callback, dismiss] = useWalletCallback();
  const session = useStore(mobileSessionStore);
  const stored = useStore(quickAddressStore);
  const returnToPage = useStore(returnStore);
  const [routerAddress, setRouterAddress] = useState('');
  const address = (stored || session?.address || '').trim();

  useEffect(() => {
    derivePkgAddress(GNOSWAP.routerPkg).then(setRouterAddress);
  }, []);

  useEffect(() => {
    const data = callback && 'response' in callback && callback.response.status === 'success' ? callback.response.data : undefined;
    if (data && typeof data.address === 'string' && 'publicKey' in data) {
      quickAddressStore.set(data.address);
    }
  }, [callback]);

  const steps = useMemo(() => (routerAddress ? buildSteps(routerAddress) : []), [routerAddress]);

  return (
    <div className="page">
      <section className="hero">
        <Badge tone="accent">{GNOSWAP.chainId} · quick links</Badge>
        <h1>GnoSwap Dev</h1>
        <p>
          Fixed requests for testing Adena Mobile on <code>{GNOSWAP.chainId}</code>. Connect first: the send and swap links are signed by the connected account. After a
          broadcast, Adena shows the transaction in the app.
        </p>
        <Link to="/mobile">← All mobile examples</Link>
      </section>

      {callback && <CallbackBanner result={callback} onDismiss={dismiss} />}

      {!isMobileDevice() && (
        <div className="notice">Scan a QR with the phone camera. A QR Connect returns to the phone, so enter the address below to build the next QR codes here.</div>
      )}

      <article className="card compact">
        <header className="card-header">
          <div>
            <h3>Account</h3>
            <p>Filled from the Connect response. Used as the signer of steps 2 and 3.</p>
          </div>
          <Badge tone={address ? 'success' : 'neutral'}>{address ? 'set' : 'not set'}</Badge>
        </header>
        <div className="fields">
          <div className="field">
            <label htmlFor="quick-address">Address</label>
            <div className="input-group">
              <input
                id="quick-address"
                className="input mono"
                value={stored || session?.address || ''}
                placeholder="g1..."
                spellCheck={false}
                onChange={event => quickAddressStore.set(event.target.value)}
              />
              <Button size="sm" variant="ghost" onClick={() => (quickAddressStore.set(''), mobileSessionStore.set(null))}>
                Clear
              </Button>
            </div>
          </div>
          <label className="check">
            <input type="checkbox" checked={returnToPage} onChange={event => returnStore.set(event.target.checked)} />
            Return to this page after a broadcast (off: Adena shows the transaction)
          </label>
        </div>
      </article>

      <div className="grid">
        {steps.map(step => (
          <StepCard key={step.id} action={step} address={address} returnToPage={returnToPage} />
        ))}
      </div>
    </div>
  );
};

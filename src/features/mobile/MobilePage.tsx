import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { ActionGroups, GroupNav } from '@/features/actions/ActionGroups';
import { stringify } from '@/lib/json';
import { isMobileDevice } from '@/lib/platform';
import { useStore } from '@/lib/use-store';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';
import { CodeBlock } from '@/ui/CodeBlock';
import { CloseIcon } from '@/ui/icons';

import { MOBILE_ACTION_GROUPS } from './actions';
import { forgetAccount, handleCallback, type CallbackResult } from './mobile.service';
import { dappSessionsStore, defaultCallback, findDappSession, mobileSessionStore, mobileSettingsStore, type MobileSettings } from './mobile.store';
import { isHttpsUrl, readResponseFragment, validateCallback } from './protocol';
import { RelayCard } from './relay/RelayCard';

// Reads `#response=` once, records it, and replaces the history entry without it: it may hold the session key.
export const useWalletCallback = () => {
  const { pathname, search, hash } = useLocation();
  const navigate = useNavigate();
  const [result, setResult] = useState<CallbackResult | { error: string } | null>(null);
  const encoded = readResponseFragment(hash);
  // StrictMode runs effects twice in development; a response must be recorded once.
  const handled = useRef<string | null>(null);

  useEffect(() => {
    if (!encoded) {
      return;
    }
    if (handled.current !== encoded) {
      handled.current = encoded;
      try {
        setResult(handleCallback(encoded));
      } catch (error) {
        setResult({ error: error instanceof Error ? error.message : String(error) });
      }
    }
    // Removed every time, also when the same answer is opened again. history.replaceState through the router, so its location drops the fragment too.
    navigate({ pathname, search }, { replace: true });
  }, [encoded, pathname, search, navigate]);

  return [result, () => setResult(null)] as const;
};

export const CallbackBanner = ({ result, onDismiss }: { result: CallbackResult | { error: string }; onDismiss: () => void }) => {
  const failed = 'error' in result || result.response.status === 'failure';
  const title = 'error' in result ? 'Could not read the wallet response' : `${result.entry?.title ?? 'Unmatched request'} · ${result.response.status}`;

  return (
    <div className={`callback ${failed ? 'callback-failure' : 'callback-success'}`} role="status">
      <div className="callback-header">
        <strong>{title}</strong>
        <Button variant="ghost" size="sm" icon={<CloseIcon />} onClick={onDismiss} aria-label="Dismiss" />
      </div>
      {'error' in result ? <p>{result.error}</p> : <CodeBlock title="Wallet response" code={stringify(result.response)} tone={result.response.status} />}
      {'response' in result && !result.entry && (
        <p className="hint">
          This response does not match a request sent from this browser.
          {result.unmatchedConnect && ' The Connect was not completed: open this page on the phone and tap Connect there.'}
        </p>
      )}
    </div>
  );
};

const SessionCard = () => {
  const session = useStore(mobileSessionStore);
  useStore(dappSessionsStore);

  return (
    <article className="card compact">
      <header className="card-header">
        <div>
          <h3>Connected account</h3>
          <p>Saved from the last successful Connect response, by deep link or relay.</p>
        </div>
        <Badge tone={session ? 'success' : 'neutral'}>{session ? 'connected' : 'not connected'}</Badge>
      </header>
      {session ? (
        <>
          <dl className="kv">
            <dt>Address</dt>
            <dd className="mono">{session.address}</dd>
            <dt>Chain ID</dt>
            <dd className="mono">{session.chainId ?? '-'}</dd>
            <dt>Deep link session</dt>
            <dd>{findDappSession(session.address) ? 'ready' : 'none, run Connect below'}</dd>
          </dl>
          <div className="card-actions">
            <Button size="sm" variant="ghost" onClick={() => forgetAccount()}>
              Forget account
            </Button>
          </div>
        </>
      ) : (
        <p className="empty">Run Connect below. The wallet returns here with the address.</p>
      )}
    </article>
  );
};

const SettingsCard = () => {
  const settings = useStore(mobileSettingsStore);
  const callbackError = validateCallback(settings.callback);
  const update = (patch: Partial<MobileSettings>) => mobileSettingsStore.set(prev => ({ ...prev, ...patch }));

  return (
    <article className="card compact">
      <header className="card-header">
        <div>
          <h3>Request settings</h3>
          <p>Applied to every deep link. The wallet sends its response to the callback URL; Connect accepts only this site&apos;s mobile pages.</p>
        </div>
      </header>
      <div className="fields">
        <div className="field">
          <label htmlFor="callback">Callback URL</label>
          <div className="input-group">
            <input id="callback" className="input mono" value={settings.callback} spellCheck={false} onChange={event => update({ callback: event.target.value })} />
            <Button size="sm" variant="ghost" onClick={() => update({ callback: defaultCallback() })}>
              This page
            </Button>
          </div>
          {callbackError && (
            <small className="inline-error">
              {callbackError}.
              {!isHttpsUrl(settings.callback) && (
                <>
                  {' '}
                  Use <code>npm run dev:https</code> or the deployed page.
                </>
              )}
            </small>
          )}
        </div>
        <div className="field">
          <label htmlFor="dapp-name">dApp name</label>
          <input id="dapp-name" className="input" value={settings.dappName} maxLength={64} onChange={event => update({ dappName: event.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="expires">Expires in (min)</label>
          <input id="expires" className="input mono" inputMode="numeric" value={settings.expiresInMinutes} placeholder="1-1440" onChange={event => update({ expiresInMinutes: event.target.value })} />
          <small className="hint">Required for transaction and sign requests, at most 1440 (24 h). 0 leaves it out of Connect only.</small>
        </div>
      </div>
    </article>
  );
};

export const MobilePage = () => {
  const [callback, dismiss] = useWalletCallback();

  return (
    <div className="page">
      <section className="hero">
        <Badge tone="accent">adena://request · adena://pair · deep link protocol v2</Badge>
        <h1>Mobile app</h1>
        <p>
          Sends requests to Adena Mobile through deep links, or over the relay after a QR connection. A deep link answer opens the callback URL with{' '}
          <code>#response=</code>, and Connect returns the session that signs later requests; a relay answer comes back to this page. Pending requests are saved in the history and completed when the response arrives.
        </p>
        <Link to="/mobile/example">Quick test links →</Link>
      </section>

      {callback && <CallbackBanner result={callback} onDismiss={dismiss} />}

      {!isMobileDevice() && (
        <div className="notice">
          You are on a desktop browser. Connect with the relay QR to send transactions to Adena Mobile and get the answers here. To use deep links, open this page on the
          phone and tap Connect there.
        </div>
      )}

      <div className="layout">
        <GroupNav groups={MOBILE_ACTION_GROUPS} />
        <div className="content">
          <div className="grid">
            <SessionCard />
            <SettingsCard />
            <RelayCard />
          </div>
          <ActionGroups groups={MOBILE_ACTION_GROUPS} />
        </div>
      </div>
    </div>
  );
};

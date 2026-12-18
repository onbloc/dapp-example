import { useEffect, useState } from 'react';

import { GNO_MOBILE_NETWORKS } from '@/config/networks';
import { QrCode } from '@/features/actions/QrCode';
import { useStore } from '@/lib/use-store';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';
import { CopyButton } from '@/ui/CopyButton';

import { dappRelay } from './relay.service';
import { DEFAULT_RELAY_URL, relaySettingsStore, relayStore } from './relay.store';

const useNow = (active: boolean): number => {
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [active]);

  return now;
};

// Desktop connection: Adena Mobile scans a pairing QR, then requests and answers travel over the relay.
// fixedChainId pins the chain for a page that already has its own chain setting.
export const RelayCard = ({ fixedChainId }: { fixedChainId?: string }) => {
  const { pairing, session, error } = useStore(relayStore);
  const settings = useStore(relaySettingsStore);
  const [chosenChainId, setChosenChainId] = useState('');
  const chainId = fixedChainId ?? chosenChainId;
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const now = useNow(Boolean(pairing));

  const run = async (task: () => Promise<unknown>) => {
    setBusy(true);
    setActionError(null);
    try {
      await task();
    } catch (failure) {
      setActionError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  };

  const state = session?.address ? 'connected' : session ? 'waiting for account' : pairing ? 'waiting for scan' : 'not connected';

  return (
    <article className="card compact">
      <header className="card-header">
        <div>
          <h3>Relay connection (QR)</h3>
          <p>
            Scan the QR with the scanner in Adena Mobile (not the phone camera). Transaction requests then reach the phone over the relay, end-to-end encrypted, and
            the answers come back to this page.
          </p>
        </div>
        <Badge tone={session?.address ? 'success' : pairing || session ? 'pending' : 'neutral'}>{state}</Badge>
      </header>

      {session ? (
        <>
          <dl className="kv">
            <dt>Address</dt>
            <dd className="mono">{session.address ?? '-'}</dd>
            <dt>Chain ID</dt>
            <dd className="mono">{session.chainId ?? '-'}</dd>
            <dt>Expires</dt>
            <dd>{new Date(session.expiresAt).toLocaleString()}</dd>
          </dl>
          <p className="hint">Use &quot;Send over relay&quot; on a transaction below. Adena Mobile gets a push notification for each request.</p>
        </>
      ) : pairing ? (
        pairing.ready ? (
          <>
            <QrCode value={pairing.uri} caption="Scan with the QR scanner in Adena Mobile." />
            <p className="hint">Expires in {Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000))} s.</p>
          </>
        ) : (
          <p className="empty">Publishing the connection request…</p>
        )
      ) : (
        <div className="fields">
          {fixedChainId === undefined && (
            <div className="field">
              <label htmlFor="relay-chain">Chain ID</label>
              <select id="relay-chain" className="input" value={chainId} onChange={event => setChosenChainId(event.target.value)}>
                <option value="">Any (the wallet&apos;s current network)</option>
                {GNO_MOBILE_NETWORKS.map(network => (
                  <option key={network.chainId} value={network.chainId}>
                    {network.label} ({network.chainId})
                  </option>
                ))}
              </select>
            </div>
          )}
          <div className="field">
            <label htmlFor="relay-url">Relay URL</label>
            <div className="input-group">
              <input
                id="relay-url"
                className="input mono"
                value={settings.url}
                spellCheck={false}
                onChange={event => relaySettingsStore.set({ url: event.target.value })}
              />
              <Button size="sm" variant="ghost" onClick={() => relaySettingsStore.set({ url: DEFAULT_RELAY_URL })}>
                Dev
              </Button>
            </div>
            <small className="hint">Adena Mobile connects only to the relay its build uses; dev and QA builds use the dev relay.</small>
          </div>
        </div>
      )}

      {(actionError ?? error) && <p className="inline-error">{actionError ?? error}</p>}

      <div className="card-actions">
        {session ? (
          <Button variant="ghost" size="sm" loading={busy} onClick={() => run(() => dappRelay.disconnect())}>
            Disconnect
          </Button>
        ) : pairing ? (
          <>
            {pairing.ready && <CopyButton text={pairing.uri} label="Copy link" />}
            <Button variant="ghost" size="sm" onClick={() => dappRelay.cancelPairing()}>
              Cancel
            </Button>
          </>
        ) : (
          <Button variant="primary" loading={busy} onClick={() => run(() => dappRelay.pair(chainId || undefined))}>
            Connect with QR
          </Button>
        )}
      </div>
    </article>
  );
};

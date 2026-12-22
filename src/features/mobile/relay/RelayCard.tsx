import { useEffect, useState } from 'react';

import { GNO_MOBILE_NETWORKS } from '@/config/networks';
import { QrCode } from '@/features/actions/QrCode';
import { useStore } from '@/lib/use-store';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';
import { CopyButton } from '@/ui/CopyButton';

import { dappRelay } from './relay.service';
import { DEFAULT_RELAY_URL, relaySettingsStore } from './relay.store';
import { useRelay } from './use-relay';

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

// Adena Mobile scans a pairing QR, or is opened by a link on its own phone; requests and answers then travel over the relay.
// fixedChainId pins the chain for a page that already has its own chain setting.
export const RelayCard = ({ fixedChainId }: { fixedChainId?: string }) => {
  const { status, account, pairing, walletLink, error } = useRelay();
  const settings = useStore(relaySettingsStore);
  const [chosenChainId, setChosenChainId] = useState('');
  const chainId = fixedChainId ?? chosenChainId;
  const now = useNow(Boolean(pairing));
  const state = status === 'connecting' ? 'waiting for Adena' : status === 'connected' ? 'connected' : 'not connected';

  return (
    <article className="card compact">
      <header className="card-header">
        <div>
          <h3>Relay connection</h3>
          <p>
            On a computer, scan the QR with the scanner in Adena Mobile (not the phone camera). On the phone that has Adena, the button opens it. Requests and
            answers then travel over the relay, end-to-end encrypted.
          </p>
        </div>
        <Badge tone={status === 'connected' ? 'success' : status === 'connecting' ? 'pending' : 'neutral'}>{state}</Badge>
      </header>

      {account ? (
        <>
          <dl className="kv">
            <dt>Address</dt>
            <dd className="mono">{account.address}</dd>
            <dt>Chain ID</dt>
            <dd className="mono">{account.chainId}</dd>
            <dt>Expires</dt>
            <dd>{new Date(account.expiresAt).toLocaleString()}</dd>
          </dl>
          <p className="hint">Use &quot;Send over relay&quot; on a request below. Adena Mobile opens on this phone, or gets a push notification.</p>
        </>
      ) : status === 'connecting' ? (
        !pairing ? (
          <p className="empty">Connecting…</p>
        ) : (
          <>
            {pairing.sameDevice ? (
              <p className="empty">Approve the connection in Adena, then come back here.</p>
            ) : (
              <QrCode value={pairing.uri} caption="Scan with the QR scanner in Adena Mobile." />
            )}
            <p className="hint">Expires in {Math.max(0, Math.ceil((pairing.expiresAt - now) / 1000))} s.</p>
          </>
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

      {error && <p className="inline-error">{error}</p>}

      <div className="card-actions">
        {account ? (
          <Button variant="ghost" size="sm" onClick={() => dappRelay.disconnect()}>
            Disconnect
          </Button>
        ) : status === 'connecting' ? (
          <>
            {walletLink && (
              <Button variant="primary" onClick={() => dappRelay.openWallet()}>
                Open Adena
              </Button>
            )}
            {pairing && <CopyButton text={pairing.uri} label="Copy link" />}
            <Button variant="ghost" size="sm" onClick={() => dappRelay.cancelConnect()}>
              Cancel
            </Button>
          </>
        ) : (
          <Button variant="primary" onClick={() => dappRelay.connect(chainId || undefined)}>
            Connect Adena Mobile
          </Button>
        )}
      </div>
    </article>
  );
};

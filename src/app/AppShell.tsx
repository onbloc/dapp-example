import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router';

import type { Platform } from '@/core/action';
import { HistoryPanel } from '@/features/history/HistoryPanel';
import { historyStore } from '@/features/history/history.store';
import { dappRelay } from '@/features/mobile/relay/relay.service';
import { useStore } from '@/lib/use-store';
import { Button } from '@/ui/Button';
import { HistoryIcon, MonitorIcon, MoonIcon, PhoneIcon, SunIcon } from '@/ui/icons';

import { themeStore } from './theme';

const logo = `${import.meta.env.BASE_URL}favicon.svg`;

export const AppShell = () => {
  const platform: Platform = useLocation().pathname.startsWith('/mobile') ? 'mobile' : 'web';
  const [historyOpen, setHistoryOpen] = useState(false);
  const theme = useStore(themeStore);
  const count = useStore(historyStore).filter(entry => entry.platform === platform).length;

  // Relay answers complete history entries on any page, including after a reload.
  useEffect(() => dappRelay.start(), []);

  return (
    <div className="app">
      <header className="topbar">
        <a className="brand" href={import.meta.env.BASE_URL}>
          <img src={logo} alt="" width={28} height={28} />
          <span>
            Adena <em>dApp Examples</em>
          </span>
        </a>

        <nav className="platform-switch" aria-label="Platform">
          <NavLink to="/" end>
            <MonitorIcon />
            <span>Web</span>
          </NavLink>
          <NavLink to="/mobile">
            <PhoneIcon />
            <span>Mobile</span>
          </NavLink>
          <NavLink to="/ai">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
              <path d="M5 3h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-6 4V5a2 2 0 0 1 2-2ZM7 9h10M7 13h6" />
            </svg>
            <span>AI</span>
          </NavLink>
        </nav>

        <Button
          variant="ghost"
          size="sm"
          icon={theme === 'dark' ? <SunIcon /> : <MoonIcon />}
          onClick={() => themeStore.set(theme === 'dark' ? 'light' : 'dark')}
          aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
        />

        <Button variant="secondary" size="sm" icon={<HistoryIcon />} onClick={() => setHistoryOpen(true)} aria-label="Open history">
          <span className="hide-sm">History</span>
          {count > 0 && <span className="count">{count}</span>}
        </Button>
      </header>

      <main>
        <Outlet />
      </main>

      <footer className="footer">
        <a href="https://github.com/onbloc/dapp-example" target="_blank" rel="noreferrer">
          GitHub
        </a>
        <span>·</span>
        <a href="https://adena.app" target="_blank" rel="noreferrer">
          adena.app
        </a>
      </footer>

      <HistoryPanel platform={platform} open={historyOpen} onClose={() => setHistoryOpen(false)} />
    </div>
  );
};

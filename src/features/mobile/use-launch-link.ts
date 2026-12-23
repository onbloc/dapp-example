import { useCallback, useEffect, useMemo, useState } from 'react';

import { LaunchSlot } from './launch-slot';
import type { PreparedRequest } from './mobile.service';

const MIN_REBUILD_MS = 1_000;

// The link for the "Open in Adena" click. It is signed ahead of time, so the click can navigate
// synchronously (iOS Safari may not count a navigation after an await as the user's gesture).
// It is separate from the link shown as QR or copied, so their request ids are never opened twice.
export const useLaunchLink = (build: (() => Promise<PreparedRequest>) | null, inputs: unknown[]) => {
  const token = useMemo(() => ({}), inputs);
  const [slot] = useState(() => new LaunchSlot<PreparedRequest>());
  const [generation, setGeneration] = useState(0);
  const [readyToken, setReadyToken] = useState<object | null>(null);
  const rebuild = useCallback(() => setGeneration(value => value + 1), []);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    build?.().then(
      link => {
        if (active) {
          const age = slot.put(link, token);
          setReadyToken(token);
          // Rebuilt before it goes stale.
          timer = setTimeout(rebuild, Math.max(MIN_REBUILD_MS, age * 0.8));
        }
      },
      // The preview shows why.
      () => active && setReadyToken(null),
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token, generation]);

  // Timers stall in a background tab.
  useEffect(() => {
    const onVisible = () => document.visibilityState === 'visible' && rebuild();
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [rebuild]);

  // Null when the held link cannot be used; a new one is prepared either way.
  const take = (): PreparedRequest | null => {
    const link = slot.take(token);
    setReadyToken(null);
    rebuild();
    return link;
  };

  return { ready: build !== null && readyToken === token, take };
};

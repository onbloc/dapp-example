import { useEffect, useMemo, useState } from 'react';

import type { PreparedRequest } from './mobile.service';

export type PreparedState = ({ ok: true } & PreparedRequest) | { ok: false; error: string };

// Signing is async. Returns null until the link for the current `inputs` is ready, so a link built
// from earlier inputs is never shown; `refresh` rebuilds it while the old one stays up.
export const usePreparedRequest = (build: (() => Promise<PreparedRequest>) | null, inputs: unknown[], refresh = 0): PreparedState | null => {
  const token = useMemo(() => ({}), inputs);
  const [state, setState] = useState<{ token: object; result: PreparedState } | null>(null);

  useEffect(() => {
    let active = true;
    build?.().then(
      prepared => active && setState({ token, result: { ok: true, ...prepared } }),
      (error: unknown) => active && setState({ token, result: { ok: false, error: error instanceof Error ? error.message : String(error) } }),
    );
    return () => {
      active = false;
    };
  }, [token, refresh]);

  return state?.token === token ? state.result : null;
};

import { useSyncExternalStore } from 'react';

import { dappRelay, type RelayState } from './relay.service';

export const useRelay = (): RelayState => useSyncExternalStore(dappRelay.subscribe, dappRelay.getState, dappRelay.getState);

import { ADENA_DEV_RELAY_URL } from '@adena-wallet/sdk/mobile';

import { createPersistedStore } from '@/lib/storage';

// Adena Mobile debug and QA builds use the dev relay, released ones ADENA_RELAY_URL.
export const DEFAULT_RELAY_URL = ADENA_DEV_RELAY_URL;

export const relaySettingsStore = createPersistedStore<{ url: string }>('mobile:relay:settings:v1', { url: DEFAULT_RELAY_URL });

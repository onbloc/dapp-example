import { GNO_MOBILE_NETWORKS, type NetworkPreset } from '@/config/networks';

export const QUICK_PATH = 'mobile/example';
export const CHAIN_PARAM = 'chain';
export const ADDRESS_PARAM = 'address';

// GnoSwap (wugnot:GNS 0.3% pool, router and wugnot paths) is deployed on all three.
const QUICK_CHAIN_IDS = ['dev.gnoswap', 'gnoland-1', 'onyx-1'];

export const QUICK_CHAINS: NetworkPreset[] = QUICK_CHAIN_IDS.map(chainId => GNO_MOBILE_NETWORKS.find(network => network.chainId === chainId)!);
export const DEFAULT_QUICK_CHAIN = QUICK_CHAINS[0].chainId;

export const resolveQuickChain = (value: string | null): string =>
  QUICK_CHAINS.some(network => network.chainId === value) ? (value as string) : DEFAULT_QUICK_CHAIN;

export const isGnoAddress = (value: string): boolean => /^g1[02-9ac-hj-np-z]{38}$/.test(value);

export const quickPageUrl = (params: Record<string, string>): string => {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value)).toString();
  return `${window.location.origin}${import.meta.env.BASE_URL}${QUICK_PATH}${query ? `?${query}` : ''}`;
};

import { label, record, toolArtifact, unsigned, zonedTime } from './artifact';
import { type InputRequest, readInputRequest } from './input-request';

export type AnswerCard =
  | { kind: 'insufficient_balance'; required: string; available: string; shortfall: string }
  | { kind: 'token_price'; name: string; price: string; priceAt?: number; change?: number; stale: boolean; provider: string; sourceChain: string }
  | { kind: 'exchanges'; sourceChain: string; items: { name: string; url: string }[] }
  | { kind: 'realms'; items: { path: string; app: string | null }[]; notFound: string[] }
  | { kind: 'deposit_address'; address: string; chainId: string }
  | InputRequest;

/** Sent as `context.cards`. The service only makes the cards a client says it can draw. */
export const CARD_KINDS: AnswerCard['kind'][] = ['insufficient_balance', 'token_price', 'exchanges', 'realms', 'deposit_address', 'input_request'];

const isHttps = (value: unknown): value is string => {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
};
const isPrice = (value: unknown): value is string => typeof value === 'string' && /^\d{1,30}(?:\.\d{1,40})?$/.test(value);

/** Unknown, malformed or foreign cards are skipped: the text answer is complete without them. */
export function readCard(message: unknown, wallet: { address: string; chainId: string }): AnswerCard | undefined {
  const card = toolArtifact(message);
  if (!card || card.chain_id !== wallet.chainId) return;
  switch (card.kind) {
    case 'insufficient_balance': {
      const { required_ugnot: required, available_ugnot: available, shortfall_ugnot: shortfall } = card;
      if (card.account !== wallet.address || !unsigned(required) || !unsigned(available) || !unsigned(shortfall) ||
          shortfall === '0' || BigInt(required) - BigInt(available) !== BigInt(shortfall)) return;
      return { kind: card.kind, required, available, shortfall };
    }
    case 'token_price': {
      const { asset, symbol, price, change_24h_percent: change, stale, provider, source_chain: sourceChain } = card;
      const priceAt = zonedTime(card.price_at);
      if (!label(asset) || (symbol !== null && !label(symbol)) || card.currency !== 'USD' || !isPrice(price) ||
          (card.price_at !== null && priceAt === undefined) || (change !== null && !Number.isFinite(change)) ||
          typeof stale !== 'boolean' || !label(provider) || !label(sourceChain)) return;
      return { kind: card.kind, name: symbol ?? asset, price, priceAt, change: change === null ? undefined : change as number, stale, provider, sourceChain };
    }
    case 'exchanges': {
      if (!label(card.source_chain) || !Array.isArray(card.items) || !card.items.length) return;
      const items = [];
      for (const raw of card.items as unknown[]) {
        const { name, url } = record(raw) ?? {};
        if (!label(name) || !isHttps(url)) return;
        items.push({ name, url });
      }
      return { kind: card.kind, sourceChain: card.source_chain, items };
    }
    case 'realms': {
      if (!Array.isArray(card.items) || !Array.isArray(card.not_found) || !card.not_found.every(label)) return;
      const items = [];
      for (const raw of card.items as unknown[]) {
        const { path, app } = record(raw) ?? {};
        if (!label(path) || !path.startsWith('gno.land/r/') || (app !== null && !label(app))) return;
        items.push({ path, app });
      }
      return items.length || card.not_found.length ? { kind: card.kind, items, notFound: card.not_found } : undefined;
    }
    // The service's copy of the address is only compared: the one drawn is the wallet's own.
    case 'deposit_address':
      return card.account === wallet.address ? { kind: card.kind, address: wallet.address, chainId: wallet.chainId } : undefined;
    case 'input_request':
      return readInputRequest(card);
  }
}

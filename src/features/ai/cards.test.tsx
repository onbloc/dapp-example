import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { formatUnits } from './artifact';
import { Card } from './Card';
import { CARD_KINDS, readCard } from './cards';
import { InputRequestForm } from './InputRequestForm';

const address = 'g1' + 'q'.repeat(38);
const wallet = { address, chainId: 'onyx-1' };
const cards = {
  insufficient_balance: { kind: 'insufficient_balance', chain_id: 'onyx-1', account: address, required_ugnot: '5000000', available_ugnot: '1200000', shortfall_ugnot: '3800000' },
  token_price: { kind: 'token_price', chain_id: 'onyx-1', asset: 'gno-land', symbol: 'GNOT', currency: 'USD', price: '0.0336', price_at: '2026-12-23T09:54:35.440000Z', change_24h_percent: -6.75, stale: false, provider: 'CMC', source_chain: 'gnoland-1' },
  exchanges: { kind: 'exchanges', chain_id: 'onyx-1', source_chain: 'gnoland-1', items: [{ name: 'GnoSwap', url: 'https://gnoswap.io/' }] },
  realms: { kind: 'realms', chain_id: 'onyx-1', items: [{ path: 'gno.land/r/gnoswap/router', app: 'GnoSwap' }, { path: 'gno.land/r/demo/router', app: null }], not_found: ['gno.land/r/demo/missing'] },
  deposit_address: { kind: 'deposit_address', chain_id: 'onyx-1', account: address },
  input_request: { kind: 'input_request', chain_id: 'onyx-1', question: 'How much?', request: 'Send GNOT', fields: [{ type: 'amount', label: 'Amount', unit: 'GNOT', options: [] }] },
};
const read = (artifact: unknown, message = {}) => readCard({ type: 'tool', artifact, ...message }, wallet);
const render = (artifact: unknown) => {
  const card = read(artifact)!;
  return renderToStaticMarkup(card.kind === 'input_request' ? <InputRequestForm form={card} busy={false} onAnswer={() => {}} /> : <Card card={card} />);
};

it('draws every kind it asks the service for', () => {
  expect(Object.keys(cards)).toEqual(CARD_KINDS);
  expect(render(cards.insufficient_balance)).toMatch(/5 GNOT.*1\.2 GNOT.*3\.8 GNOT/);
  expect(render(cards.token_price)).toMatch(/GNOT price.*\$0\.0336.*-6\.75% in 24h/);
  expect(render(cards.exchanges)).toContain('href="https://gnoswap.io/"');
  const realms = render(cards.realms);
  expect(realms).toMatch(/gno\.land\/r\/demo\/missing<\/code> · Not found/);
  expect(realms).not.toContain('href');
  expect(render(cards.deposit_address)).toContain(address);
  expect(render(cards.input_request)).toMatch(/How much\?.*Send GNOT/s);
});

it('does not claim a change or a fresh price that the service left out', () => {
  const html = render({ ...cards.token_price, symbol: null, price_at: null, change_24h_percent: null, stale: true });
  expect(html).toContain('gno-land price');
  expect(html).toContain('may be out of date');
  expect(html).not.toContain('24h');
});

it('ignores unknown fields', () => {
  expect(read({ ...cards.exchanges, added_later: 1 })).toBeDefined();
});

it.each([
  [{ ...cards.realms, kind: 'later' }],
  [{ ...cards.realms, chain_id: 'gnoland-1' }],
  [{ structured_content: cards.realms }],
  [cards.realms, { type: 'ai' }],
  [cards.realms, { status: 'error' }],
  [{ ...cards.insufficient_balance, account: 'g1' + 'p'.repeat(38) }],
  [{ ...cards.insufficient_balance, shortfall_ugnot: '1' }],
  [{ ...cards.deposit_address, account: 'g1' + 'p'.repeat(38) }],
  [{ ...cards.input_request, fields: [] }],
  [{ ...cards.token_price, price: 'free' }],
  [{ ...cards.exchanges, items: [{ name: 'Bad', url: 'javascript:alert(1)' }] }],
  [{ ...cards.exchanges, items: [{ name: 'Bad', url: 'http://example.com' }] }],
] as [unknown, object?][])('skips an unknown, foreign or malformed card', (artifact, message) => {
  expect(read(artifact, message)).toBeUndefined();
});

it.each([['0', 6, '0'], ['1', 6, '0.000001'], ['1250000', 6, '1.25'], ['9007199254740993000001', 6, '9007199254740993.000001'], ['7', 0, '7']] as const)(
  'formats %s with %i decimals', (amount, decimals, expected) => {
    expect(formatUnits(amount, decimals)).toBe(expected);
  });

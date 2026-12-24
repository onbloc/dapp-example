import type { ReactNode } from 'react';

import { QrCode } from '@/features/actions/QrCode';
import { CopyButton } from '@/ui/CopyButton';

import { formatUnits } from './artifact';
import type { AnswerCard } from './cards';

const gnot = (ugnot: string) => `${formatUnits(ugnot, 6)} GNOT`;

const Frame = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="ai-card" aria-label={title}>
    <h3>{title}</h3>
    {children}
  </section>
);

export function Card({ card }: { card: Exclude<AnswerCard, { kind: 'input_request' }> }) {
  switch (card.kind) {
    case 'insufficient_balance':
      return <Frame title="Insufficient balance">
        <dl className="ai-proposal-fields">
          <dt>Required</dt><dd>{gnot(card.required)}</dd>
          <dt>Available</dt><dd>{gnot(card.available)}</dd>
          <dt>Short by</dt><dd><strong>{gnot(card.shortfall)}</strong></dd>
        </dl>
        <small>Network fee not included.</small>
      </Frame>;
    case 'token_price':
      return <Frame title={`${card.name} price`}>
        <p className="ai-proposal-value">${card.price}</p>
        {card.change !== undefined && <p>{card.change > 0 ? '+' : ''}{card.change}% in 24h</p>}
        <small>
          {card.stale && 'This price may be out of date. '}
          {card.provider} · {card.sourceChain}
          {card.priceAt !== undefined && ` · ${new Date(card.priceAt).toLocaleString()}`}
        </small>
      </Frame>;
    case 'exchanges':
      return <Frame title="Where to get GNOT">
        <ul>{card.items.map(({ name, url }) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{name}</a></li>)}</ul>
        <small>Trades {card.sourceChain} GNOT.</small>
      </Frame>;
    case 'realms':
      return <Frame title="Realms">
        <ul>
          {card.items.map(({ path, app }) => <li key={path}><code>{path}</code>{app && ` · ${app}`}</li>)}
          {/* Echoes what was asked for, so it is never a link. */}
          {card.notFound.map(path => <li key={`missing:${path}`}><code>{path}</code> · Not found</li>)}
        </ul>
      </Frame>;
    case 'deposit_address':
      return <Frame title="Your address">
        <p><code>{card.address}</code> <CopyButton text={card.address} label="Copy address" /></p>
        <QrCode value={card.address} caption={`Only send ${card.chainId} assets to this address.`} />
      </Frame>;
  }
}

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { Answer } from './Answer';

const render = (text: string) => renderToStaticMarkup(<Answer text={text} />);

it('renders inline emphasis next to Korean particles without striking price ranges', () => {
  const html = render('견적은 **약 0.367103 GNS**입니다. 1~2 GNOT, 3~4 GNS');
  expect(html).toContain('견적은 <strong>약 0.367103 GNS</strong>입니다. 1~2 GNOT, 3~4 GNS');
});

it('renders price tables and preserves literal code', () => {
  const html = render('|Token|Amount|\n|---|---:|\n|GNS|0.367103|\n\n```\n**not bold**\n```');
  expect(html).toContain('<table>');
  expect(html).toContain('<pre><code>**not bold**');
});

it('allows web links without loading remote images or rendering raw HTML', () => {
  const html = render('[Explorer](https://gno.land/) [other](javascript:alert) ![pixel](https://example.com/pixel) <iframe src="/" />');
  expect(html).toContain('href="https://gno.land/"');
  expect(html).not.toMatch(/javascript:|<img|<iframe/);
});

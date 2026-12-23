import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';

import { CallbackBanner } from './MobilePage';

const banner = (unmatchedConnect?: boolean) =>
  renderToStaticMarkup(<CallbackBanner result={{ response: { requestId: 'req-phone', status: 'success' }, unmatchedConnect }} onDismiss={() => {}} />);

it('tells where to connect after an unmatched successful Connect only', () => {
  expect(banner(true)).toContain('The Connect was not completed: open this page on the phone and tap Connect there.');
  expect(banner()).not.toContain('The Connect was not completed');
});

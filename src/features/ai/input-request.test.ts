import { expect, it } from 'vitest';

import { answerMessage, answerProblem, holdsSeedPhrase, type InputField, readAmount, readInputRequest, splitProblem } from './input-request';

const phrase = `${'abandon '.repeat(11)}about`;
const amount = { type: 'amount', label: 'Amount', unit: 'GNOT', options: [] };
const option = (value: string, extra = {}) => ({ label: value, value, description: null, ...extra });
const choice = { type: 'choice', label: 'Token', unit: null, options: [option('GNOT'), option('gno.land/r/demo/wugnot')] };
const text = { type: 'text', label: 'Note', unit: null, options: [] };
const form = { question: 'How much?', request: 'Send GNOT to g1…', fields: [amount, choice] };
const pick = { question: 'Which one?', request: null, fields: [choice] };

it('completes the request with a line per field', () => {
  expect(answerMessage(readInputRequest(form)!, [' 1.234 ', 'gno.land/r/demo/wugnot']))
    .toBe('Send GNOT to g1…\n\nAmount: 1.2340 GNOT\nToken: gno.land/r/demo/wugnot');
  expect(answerMessage(readInputRequest(form)!, ['1', ''])).toBeUndefined();
});

it('sends only the answer when the user picks between requests', () => {
  expect(answerMessage(readInputRequest(pick)!, ['GNOT'])).toBe('GNOT');
  expect(answerMessage(readInputRequest(pick)!, ['something\n else'])).toBe('something else');
});

it.each([
  { ...form, question: ' ' },
  { ...form, question: 'x'.repeat(301) },
  { ...form, request: undefined },
  { ...form, request: 'Send\u202e GNOT' },
  { ...form, fields: Array(7).fill(amount) },
  { ...form, fields: [{ ...amount, type: 'date' }] },
  { ...form, fields: [{ ...amount, label: 'Amount: 5' }] },
  { ...form, fields: [{ ...amount, unit: 'GNOT now' }] },
  { ...form, fields: [{ ...amount, options: [option('1')] }] },
  { ...form, fields: [{ ...choice, options: [option('GNOT')] }] },
  { ...form, fields: [{ ...choice, options: [option('GNOT'), option('a\u200bb')] }] },
  { ...form, fields: [{ ...choice, options: [option('GNOT'), option('b', { description: '' })] }] },
  { ...pick, fields: [text] },
  { ...pick, fields: [choice, choice] },
])('skips a malformed form', raw => {
  expect(readInputRequest(raw)).toBeUndefined();
});

it('keeps an emoji that is joined from others', () => {
  expect(readInputRequest({ ...form, question: 'For \u{1f469}\u200d\u{1f4bb}?' })).toBeDefined();
});

it.each([['1', '1'], ['007.50', '7.50'], ['.5', '0.5'], ['1.234', '1.2340'], ['0', undefined], ['1,000', undefined], ['-1', undefined], ['1e3', undefined]] as const)(
  'reads the amount %s as %s', (typed, expected) => {
    expect(readAmount(typed)).toBe(expected);
  });

it('says why an answer cannot be sent', () => {
  const field = (type: InputField['type']): InputField => ({ type, label: 'Field', unit: type === 'amount' ? 'GNOT' : null, options: [] });
  expect(answerProblem(field('amount'), '1.1234567')).toContain('6 decimals');
  expect(answerProblem(field('address'), 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5')).toBeUndefined();
  // One character off: the checksum no longer matches.
  expect(answerProblem(field('address'), 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf4')).toContain('not a valid');
  expect(answerProblem(field('text'), 'ab'.repeat(32))).toContain('private key');
  expect(answerProblem({ ...field('choice'), options: [option('ab'.repeat(32))] }, 'ab'.repeat(32))).toBeUndefined();
  expect(answerProblem(field('text'), '')).toBeUndefined();
});

it('never sends a seed phrase, also one inside other text or split over fields', () => {
  expect(holdsSeedPhrase(`my words: ${phrase.toUpperCase().replaceAll(' ', ', ')}!`)).toBe(true);
  expect(holdsSeedPhrase('abandon '.repeat(12))).toBe(false);
  const words = readInputRequest({ ...form, fields: [text, choice] })!;
  expect(answerMessage(words, [phrase, 'GNOT'])).toBeUndefined();
  const split = [phrase.slice(0, 40), phrase.slice(40)];
  expect(splitProblem(words, split)).toContain('seed phrase');
  expect(answerMessage(words, split)).toBeUndefined();
  expect(answerMessage(readInputRequest(pick)!, [phrase])).toBeUndefined();
});

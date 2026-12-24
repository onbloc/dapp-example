import { fromBech32 } from '@cosmjs/encoding';
import { validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';

import { record } from './artifact';

const TYPES = ['choice', 'amount', 'address', 'text'] as const;

export interface InputField {
  type: typeof TYPES[number];
  label: string;
  /** The token of an amount, when it is known. */
  unit: string | null;
  /** Of a choice. The page always offers a free answer beside them. */
  options: { label: string; value: string; description: string | null }[];
}

/** A form for what the AI needs to go on. Answering it only sends a message. */
export interface InputRequest {
  kind: 'input_request';
  question: string;
  /** The request the answers complete. Null when the user picks between requests. */
  request: string | null;
  fields: InputField[];
}

// What the user cannot see, or sees in another order, must not be sent in their name.
// Line breaks, tabs, the emoji form of a character and joiners inside an emoji or a Persian word are harmless.
const HIDDEN = /(?![\n\r\t]|\ufe0f)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/u;
const VISIBLE_JOINERS = /(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}]\ufe0f?)\u200d(?=\p{Extended_Pictographic})|(?<=\p{Script=Arabic})\u200c(?=\p{Script=Arabic})/gu;

const isText = (value: unknown, maxLength: number): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= maxLength && !HIDDEN.test(value.replace(VISIBLE_JOINERS, ''));

function readOption(raw: unknown): InputField['options'][number] | undefined {
  const { label, value, description } = record(raw) ?? {};
  if (!isText(label, 120) || !isText(value, 400) || (description !== null && !isText(description, 200))) return;
  return { label, value, description };
}

function readField(raw: unknown): InputField | undefined {
  const { type: rawType, label, unit, options: rawOptions } = record(raw) ?? {};
  const type = TYPES.find(known => known === rawType);
  if (!type || !isText(label, 60) || /[\n:]/.test(label) || !Array.isArray(rawOptions)) return;
  if (unit !== null && (!isText(unit, 200) || /\s/.test(unit))) return;
  if (type === 'choice' ? rawOptions.length < 2 || rawOptions.length > 6 : rawOptions.length > 0) return;
  const options = rawOptions.map(readOption).filter(option => option !== undefined);
  return options.length === rawOptions.length ? { type, label, unit, options } : undefined;
}

/** Reads the form of a card. One that is malformed in any part is skipped as a whole. */
export function readInputRequest({ question, request, fields: rawFields }: Record<string, unknown>): InputRequest | undefined {
  if (!isText(question, 300) || (request !== null && !isText(request, 1000))) return;
  if (!Array.isArray(rawFields) || !rawFields.length || rawFields.length > 6) return;
  const fields = rawFields.map(readField).filter(field => field !== undefined);
  if (fields.length !== rawFields.length) return;
  // Without a request the answer is the whole message, so there can only be one.
  if (request === null && (fields.length !== 1 || fields[0].type !== 'choice')) return;
  return { kind: 'input_request', question, request, fields };
}

/** The amount as it is sent, or undefined when it is not a positive decimal number with a point. */
export function readAmount(text: string): string | undefined {
  const match = /^(\d*)(?:\.(\d+))?$/.exec(text.trim());
  if (!match || !/[1-9]/.test(match[0])) return;
  const whole = match[1].replace(/^0+(?=\d)/, '') || '0';
  if (!match[2]) return whole;
  // Three digits after the point could be read as thousands.
  return `${whole}.${match[2].length === 3 ? `${match[2]}0` : match[2]}`;
}

const WORDS: ReadonlySet<string> = new Set(wordlist);

/** Whether a valid seed phrase is anywhere in the text, however its words are separated. */
export function holdsSeedPhrase(text: string): boolean {
  const words = text.normalize('NFKD').toLowerCase().match(/[a-z]+/g) ?? [];
  let start = 0;
  // Only words of the list in a row can be a phrase, so ordinary text costs next to nothing.
  for (let end = 1; end <= words.length; end++) {
    if (!WORDS.has(words[end - 1])) start = end;
    else if ([12, 15, 18, 21, 24].some(length => end - start >= length && validateMnemonic(words.slice(end - length, end).join(' '), wordlist))) return true;
  }
  return false;
}

function isAddress(text: string): boolean {
  try {
    const { prefix, data } = fromBech32(text, 90);
    return prefix === 'g' && data.length === 20;
  } catch {
    return false;
  }
}

const SEED_PHRASE = 'This is a seed phrase. Never share it, not even with the AI.';

/** Why an answer cannot be sent. An empty one is only missing. */
export function answerProblem({ type, unit, options }: InputField, answer: string): string | undefined {
  const text = answer.trim();
  if (!text) return;
  if (holdsSeedPhrase(text)) return SEED_PHRASE;
  switch (type) {
    case 'address':
      return isAddress(text) ? undefined : 'This is not a valid Gno.land address.';
    case 'amount':
      if (!readAmount(text)) return 'Enter a number above 0, such as 1.5.';
      return unit === 'GNOT' && (text.split('.')[1] ?? '').length > 6 ? 'GNOT has up to 6 decimals.' : undefined;
    default:
      // A transaction hash looks the same, so one among the offered options is no secret.
      return /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(text) && !options.some(({ value }) => value === answer)
        ? 'This looks like a private key. Never share one.' : undefined;
  }
}

/** A seed phrase can be spread over the fields that take words. */
export const splitProblem = ({ fields }: InputRequest, answers: string[]): string | undefined =>
  !answers.some(holdsSeedPhrase) && holdsSeedPhrase(answers.filter((_, index) => ['text', 'choice'].includes(fields[index].type)).join(' '))
    ? SEED_PHRASE : undefined;

/** The message that answers the form, with one answer per field. Undefined while one is missing or cannot be sent. */
export function answerMessage(form: InputRequest, answers: string[]): string | undefined {
  const { request, fields } = form;
  if (fields.some((field, index) => answerProblem(field, answers[index] ?? '')) || splitProblem(form, answers)) return;
  const values = fields.map(({ type, unit }, index) => {
    const answer = (answers[index] ?? '').trim().replace(/\s+/g, ' ');
    if (type !== 'amount') return answer;
    const amount = readAmount(answer);
    return amount && unit ? `${amount} ${unit}` : amount;
  });
  if (values.some(value => !value)) return;
  return request === null ? values[0] : `${request}\n\n${fields.map(({ label }, index) => `${label}: ${values[index]}`).join('\n')}`;
}

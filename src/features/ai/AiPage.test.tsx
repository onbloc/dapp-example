// @vitest-environment jsdom
import { Client } from '@langchain/langgraph-sdk';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { ChatSession } from './ai.service';
import { Conversation } from './AiPage';

const address = 'g1' + 'q'.repeat(38);
const option = (value: string) => ({ label: value, value, description: null });
const form = {
  kind: 'input_request', chain_id: 'onyx-1', question: 'Send what?', request: 'Send tokens',
  fields: [
    { type: 'amount', label: 'Amount', unit: 'GNOT', options: [] },
    { type: 'choice', label: 'Memo', unit: null, options: [option('rent'), option('food')] },
  ],
};
const answer = 'Send tokens\n\nAmount: 1.5 GNOT\nMemo: gift';
const asked = [
  { id: 'h1', type: 'human', content: 'Send' },
  { id: 't1', type: 'tool', tool_call_id: 'c1', name: 'ask', content: '', artifact: form },
];
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const events = (...list: [string, unknown][]) => new Response(
  list.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join(''),
  { headers: { 'Content-Type': 'text/event-stream' } });

let root: Root;
let stored: unknown[];
let readState: (() => Response | Promise<Response>) | undefined;
let runs: ((signal: AbortSignal) => Response | Promise<Response>)[];
const sent: string[][] = [];

// The real client and stream: what they keep after a failed run is part of what is tested.
const session = {
  client: new Client({
    apiUrl: 'https://ai.test', apiKey: null,
    callerOptions: {
      maxRetries: 0,
      fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
        // Read after a stop.
        if (String(input).includes('/state')) return readState?.() ?? json({ values: { messages: stored }, checkpoint: { thread_id: 'thread-1', checkpoint_id: 'c1' }, tasks: [], next: [] });
        if (!String(input).endsWith('/runs/stream')) return json({ thread_id: 'thread-1' });
        const body = JSON.parse(String(init?.body));
        sent.push(body.input.messages.map(({ content }: { content: string }) => content));
        return runs.shift()!(init!.signal!);
      },
    },
  }),
  address, chainId: 'onyx-1', signal: new AbortController().signal,
  checkWallet: async () => {},
  getPromptSuggestions: async () => ({ items: [], ad: null }),
} as unknown as ChatSession;

const untilAborted = (signal: AbortSignal) => new Promise<Response>((_, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason));
});
const find = <T extends Element = HTMLInputElement>(selector: string) => document.querySelector<T>(selector);
const composer = () => find<HTMLTextAreaElement>('textarea')!;
const field = (label: string) => find(`input[aria-label="${label}"]`);
const questions = () => [...document.querySelectorAll('.ai-human p')].map(({ textContent }) => textContent);
const settled = () => vi.waitFor(async () => {
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 5); }); });
  expect(find('[role="status"]')).toBeNull();
});

function type(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const click = (element: HTMLElement) => act(async () => element.click());
const sendTyped = () => click(find<HTMLButtonElement>('form:not(.ai-form) button[type="submit"]')!);
const stop = () => click([...document.querySelectorAll('button')].find(({ textContent }) => textContent === 'Stop')!);
const sendAnswer = () => click(find<HTMLButtonElement>('.ai-form button[type="submit"]')!);

async function openForm() {
  stored = asked;
  runs.push(() => events(['values', { messages: asked }]));
  type(composer(), 'Send');
  await sendTyped();
  await settled();
  type(field('Amount')!, '1.5');
  await click([...document.querySelectorAll<HTMLInputElement>('.ai-form input[type="radio"]')].at(-1)!);
  type(field('Other: Memo')!, 'gift');
}

function expectAnswersKept() {
  expect(field('Amount')?.value).toBe('1.5');
  expect(field('Other: Memo')?.value).toBe('gift');
  expect(find('.ai-form pre')?.textContent).toBe(answer);
  expect(questions()).toEqual(['Send']);
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  runs = [];
  stored = [];
  readState = undefined;
  sent.length = 0;
  document.body.innerHTML = '<main></main>';
  root = createRoot(find('main')!);
  await act(async () => root.render(<Conversation session={session} notice={null} onOutcome={() => {}} newChat={() => {}} signOut={() => {}} />));
});

afterEach(() => {
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  ['refused', () => json({}, 500)],
  ['failed before the service took the message', () => events(['metadata', { run_id: 'r2' }], ['error', { error: 'Failed', message: 'Failed' }])],
] as const)('keeps the answers of a form and the draft apart when the run is %s', async (_, fail) => {
  await openForm();
  type(composer(), 'Another question');
  let respond!: (response: Response) => void;
  runs.push(() => new Promise<Response>(resolve => { respond = resolve; }));
  await sendAnswer();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  // On its way: the answer is shown, and the form cannot be sent twice.
  expect(questions()).toEqual(['Send', answer]);
  expect(find<HTMLButtonElement>('.ai-form button[type="submit"]')?.disabled).toBe(true);
  await act(async () => respond(fail()));
  await settled();
  expect(find('[role="alert"]')).not.toBeNull();
  expectAnswersKept();
  expect(composer().value).toBe('Another question');

  runs.push(() => events(['values', { messages: [...asked, { id: 'h2', type: 'human', content: answer }] }]));
  await sendAnswer();
  await settled();
  expect(sent.slice(1)).toEqual([[answer], [answer]]);
  expect(questions()).toEqual(['Send', answer]);
  expect(find('.ai-form')).toBeNull();
  expect(composer().value).toBe('Another question');
});

it('does not copy the answers of a form into an empty composer', async () => {
  await openForm();
  runs.push(() => json({}, 500));
  await sendAnswer();
  await settled();
  expectAnswersKept();
  expect(composer().value).toBe('');
});

it('puts a refused question back into the composer only', async () => {
  runs.push(() => json({}, 500));
  type(composer(), 'Hello');
  await sendTyped();
  await settled();
  expect(composer().value).toBe('Hello');
  expect(questions()).toEqual([]);
});

it('loses nothing when a run is stopped before the service took the message', async () => {
  runs.push(untilAborted);
  type(composer(), 'Hello');
  await sendTyped();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  await stop();
  await settled();
  expect(composer().value).toBe('Hello');
  expect(questions()).toEqual([]);
});

it('keeps the answers of a form when its run is stopped before the service took the message', async () => {
  await openForm();
  type(composer(), 'Another question');
  runs.push(untilAborted);
  await sendAnswer();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  await stop();
  await settled();
  expectAnswersKept();
  expect(composer().value).toBe('Another question');
});

it('does not offer a stopped question again when the service already saved it', async () => {
  let respond!: () => void;
  readState = () => new Promise<Response>(resolve => {
    respond = () => resolve(json({ values: { messages: [{ id: 'h1', type: 'human', content: 'Hello' }] }, checkpoint: { thread_id: 'thread-1', checkpoint_id: 'c1' }, tasks: [], next: [] }));
  });
  runs.push(untilAborted);
  type(composer(), 'Hello');
  await sendTyped();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  await stop();
  await vi.waitFor(() => expect(respond).toBeDefined());
  // Not known yet, so nothing can be sent.
  expect(composer().value).toBe('');
  expect(composer().disabled).toBe(true);
  expect(questions()).toEqual(['Hello']);
  await act(async () => respond());
  await settled();
  expect(composer().value).toBe('');
  expect(questions()).toEqual(['Hello']);
});

it('closes a form when the service already saved the answers of the stopped run', async () => {
  await openForm();
  stored = [...asked, { id: 'h2', type: 'human', content: answer }];
  runs.push(untilAborted);
  await sendAnswer();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  await stop();
  await settled();
  expect(find('.ai-form')).toBeNull();
  expect(questions()).toEqual(['Send', answer]);
  expect(composer().value).toBe('');
});

it('puts a stopped question back when the history cannot be read', async () => {
  readState = () => json({}, 500);
  runs.push(untilAborted);
  type(composer(), 'Hello');
  await sendTyped();
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  await stop();
  await settled();
  expect(composer().value).toBe('Hello');
});

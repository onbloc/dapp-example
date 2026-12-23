import type { Message } from '@langchain/langgraph-sdk';
import { expect, it } from 'vitest';

import { isAnswering, readProgress } from './progress';

const step = { id: 'verify', title: 'Verifying the transaction', status: 'active' };

it('reads the steps and keeps ones with an unknown id', () => {
  expect(readProgress({ kind: 'progress', steps: [step, { ...step, id: 'later', status: 'skipped' }] }))
    .toEqual([step, { ...step, id: 'later', status: 'skipped' }]);
});

it.each([null, { kind: 'other', steps: [step] }, { kind: 'progress' }, { kind: 'progress', steps: [{ ...step, status: 'verified' }] }])(
  'ignores other custom events', data => {
    expect(readProgress(data)).toBeUndefined();
  });

it('ends the steps at the answer, not at text before a tool call', () => {
  const human: Message = { type: 'human', content: 'Swap 1 GNOT' };
  const call: Message = { type: 'ai', content: 'Checking.', tool_calls: [{ name: 'gnoswap_swap', args: {}, id: '1', type: 'tool_call' }] };
  const tool: Message = { type: 'tool', tool_call_id: '1', content: 'raw' };
  expect(isAnswering([human])).toBe(false);
  expect(isAnswering([human, call])).toBe(false);
  expect(isAnswering([human, call, tool])).toBe(false);
  expect(isAnswering([human, call, tool, { type: 'ai', content: '' }])).toBe(false);
  expect(isAnswering([human, call, tool, { type: 'ai', content: 'Ready' }])).toBe(true);
});

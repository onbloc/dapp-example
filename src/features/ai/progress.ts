import type { Message } from '@langchain/langgraph-sdk';

import { conversationText } from './ai.service';
import { label, record } from './artifact';

const STATUSES = ['pending', 'active', 'done', 'failed', 'skipped'] as const;

export interface ProgressStep {
  id: string;
  title: string;
  /** `skipped` means the check could not run, so nothing was verified. */
  status: typeof STATUSES[number];
}

/** Reads a `custom` stream event. Each one carries every step and replaces the previous list. */
export function readProgress(data: unknown): ProgressStep[] | undefined {
  const progress = record(data);
  if (progress?.kind !== 'progress' || !Array.isArray(progress.steps)) return;
  const steps: ProgressStep[] = [];
  for (const raw of progress.steps as unknown[]) {
    const { id, title, status: value } = record(raw) ?? {};
    const status = STATUSES.find(known => known === value);
    if (!label(id) || !label(title) || !status) return;
    steps.push({ id, title, status });
  }
  return steps;
}

/** No event ends the steps: they are over once the answer is being written. Text before a tool call is not the answer. */
export function isAnswering(messages: Message[]): boolean {
  const last = messages.at(-1);
  return last?.type === 'ai' && !last.tool_calls?.length && conversationText(last) !== '';
}

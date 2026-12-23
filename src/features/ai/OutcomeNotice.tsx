import { Button } from '@/ui/Button';

/** Transactions that may have been sent, by proposal id. */
export type Unresolved = Record<string, { title: string; text: string }>;

/** Stays outside the scrolling log, so the warning is in view when the next question is written. */
export function OutcomeNotice({ unresolved, onDismiss }: { unresolved: Unresolved; onDismiss(id: string): void }) {
  const entries = Object.entries(unresolved);
  return <div role="alert">
    {entries.map(([id, { title, text }]) => <div key={id} className="ai-notice">
      <p><strong>{title}:</strong> {text}</p>
      <Button size="sm" onClick={() => onDismiss(id)}>I checked my wallet</Button>
    </div>)}
  </div>;
}

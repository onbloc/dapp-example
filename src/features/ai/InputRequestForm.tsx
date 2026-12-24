import { useId, useState } from 'react';

import { Button } from '@/ui/Button';

import { answerMessage, answerProblem, type InputField, type InputRequest, splitProblem } from './input-request';

interface InputRequestFormProps {
  form: InputRequest;
  busy: boolean;
  onAnswer(message: string): void;
}

/** Answering only sends a message. A transaction it leads to is still reviewed and signed in the wallet. */
export function InputRequestForm({ form, busy, onAnswer }: InputRequestFormProps) {
  const { question, request, fields } = form;
  const [answers, setAnswers] = useState(() => fields.map(() => ''));
  const message = answerMessage(form, answers);
  const split = splitProblem(form, answers);
  return <form className="ai-card ai-form" aria-label={question} onSubmit={event => {
    event.preventDefault();
    if (message && !busy) onAnswer(message);
  }}>
    <h3>{question}</h3>
    {fields.map((field, index) => <Answer key={index} field={field} value={answers[index]} disabled={busy}
      onChange={value => setAnswers(previous => previous.map((answer, at) => at === index ? value : answer))} />)}
    {split && <p className="ai-error" role="alert">{split}</p>}
    {/* The AI wrote the request and the option values, so the whole message is shown before it is sent. */}
    {(message ?? request) && <><small>{message ? 'This will be sent:' : 'Your answers complete this request:'}</small><pre>{message ?? request}</pre></>}
    <small>Answers go to the AI service. Never enter a seed phrase, private key or password.</small>
    <Button type="submit" size="sm" variant="primary" disabled={busy || !message}>Send answer</Button>
  </form>;
}

const OTHER = 'other';

function Answer({ field, value, disabled, onChange }: { field: InputField; value: string; disabled: boolean; onChange(value: string): void }) {
  const id = useId();
  const [choice, setChoice] = useState('');
  const { type, label, unit, options } = field;
  const problem = answerProblem(field, value);
  const input = <input className="input" aria-label={type === 'choice' ? `Other: ${label}` : label} value={value} disabled={disabled}
    inputMode={type === 'amount' ? 'decimal' : undefined} placeholder={type === 'amount' ? '0' : type === 'address' ? 'g1…' : undefined}
    autoComplete="off" spellCheck={false} aria-invalid={!!problem} onChange={event => onChange(event.target.value)} />;
  return <fieldset disabled={disabled}>
    <legend>{label}{type === 'amount' && unit && <> (<code>{unit}</code>)</>}</legend>
    {options.map((option, index) => <label key={index}>
      <input type="radio" name={id} checked={choice === String(index)} onChange={() => { setChoice(String(index)); onChange(option.value); }} />
      <span>{option.label}
        {option.description && <small>{option.description}</small>}
        {option.value !== option.label && <small><code>{option.value}</code></small>}
      </span>
    </label>)}
    {type === 'choice' && <label>
      <input type="radio" name={id} checked={choice === OTHER} onChange={() => { setChoice(OTHER); onChange(''); }} />
      <span>Something else</span>
    </label>}
    {(type !== 'choice' || choice === OTHER) && input}
    {problem && <p className="ai-error" role="alert">{problem}</p>}
  </fieldset>;
}

import type { Message } from '@langchain/langgraph-sdk';
import { useStream } from '@langchain/langgraph-sdk/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { adena } from '@/features/web/adena';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';

import { type ChatSession, connect, conversationText, errorMessage, type PromptSuggestions, runContext, serviceUrl, SessionEnded } from './ai.service';
import { Answer } from './Answer';
import { Card } from './Card';
import { readCard } from './cards';
import { InputRequestForm } from './InputRequestForm';
import { isAnswering, type ProgressStep, readProgress } from './progress';
import { placeProposals, type Proposal, requestProposal } from './proposal';
import { OutcomeNotice, type Unresolved } from './OutcomeNotice';
import { ProposalCard, proposalTitle } from './ProposalCard';
import { followResult, lookupOn, type Outcome } from './transaction-result';
import './ai.css';

interface Question {
  question: string;
  /** Typed into the composer, which gets it back when it is not sent. The answers to a form are still in the form. */
  typed?: boolean;
  /** The run ended with an error. */
  failed?: boolean;
}

const lastQuestionId = (messages: Message[]) => messages.filter(({ type }) => type === 'human').at(-1)?.id;

interface ConversationProps {
  session: ChatSession;
  notice: ReactNode;
  onOutcome(proposal: Proposal, outcome: Outcome): void;
  newChat(): void;
  signOut(reason?: string): void;
}

export function Conversation({ session, notice, onOutcome, newChat, signOut }: ConversationProps) {
  const [draft, setDraft] = useState('');
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  // Questions to send again that found another draft in the composer.
  const [kept, setKept] = useState<string[]>([]);
  const [suggestions, setSuggestions] = useState<PromptSuggestions>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [walletStatus, setWalletStatus] = useState<Record<string, string>>({});
  // Kept after they expire: what happened to a transaction must stay visible, or it may be sent twice.
  const [handedOver, setHandedOver] = useState<Record<string, Proposal>>({});
  const [renewed, setRenewed] = useState<Record<string, Proposal>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [renewing, setRenewing] = useState(false);
  // Recorded results the AI may reply to, each with the number of questions asked when its proposal was handed over.
  const [finished, setFinished] = useState<{ id: string; questions: number }[]>([]);
  const questions = useRef(0);
  const [steps, setSteps] = useState<ProgressStep[]>([]);
  // How many messages there were when the run started: the answer to a result follows an older answer.
  const [runStart, setRunStart] = useState(0);
  // Kept out of the stream, which would not take it back when the service refuses it.
  const [sending, setSending] = useState<Question>();
  // Whether the service has a question whose run ended before it showed up. `unknown` when the history cannot be read.
  const [delivery, setDelivery] = useState<'checking' | 'unknown'>();
  // Read to find such a question. Shown until the stream has a newer question than `after`.
  const [history, setHistory] = useState<{ messages: Message[]; after?: string }>();
  const threadId = useRef<string>(undefined);
  const walletPending = useRef(false);
  const [approving, setApproving] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  function fail(cause: unknown) {
    if (cause instanceof SessionEnded || (cause && typeof cause === 'object' && 'status' in cause && cause.status === 401)) {
      signOut(errorMessage(cause));
    } else {
      setError(errorMessage(cause));
    }
  }

  const stream = useStream<{ messages: Message[] }>({
    client: session.client,
    assistantId: 'gnoland',
    fetchStateHistory: false,
    onError: fail,
    onThreadId: id => { threadId.current = id; },
    // Registering this listener is what adds `custom` to the run's stream modes.
    onCustomEvent: data => {
      const next = readProgress(data);
      if (next) setSteps(next);
    },
  });
  const busy = stream.isLoading || checking || approving || renewing || delivery === 'checking';
  const messages = history && lastQuestionId(stream.messages) === history.after ? history.messages : stream.messages;
  const visibleSteps = stream.isLoading && !isAnswering(messages.slice(runStart)) ? steps : [];
  const { placed, unplaced } = placeProposals(messages, session, handedOver, !stream.isLoading, renewed);
  const lastQuestion = messages.map(({ type }) => type).lastIndexOf('human');
  // Until the service has the question. A form stays open that long, so its answers survive a failure.
  const unsent = lastQuestion < runStart ? sending : undefined;
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, busy, steps, unsent]);

  useEffect(() => {
    let active = true;
    void session.getPromptSuggestions(navigator.language).then(result => {
      if (active) setSuggestions(result);
    }, () => {
      // Suggestions are optional; a failed request must not block the composer.
    });
    return () => { active = false; };
  }, [session]);

  function selectPrompt(prompt: string) {
    setDraft(prompt);
    input.current?.focus();
  }

  function putBack({ question, typed }: Question) {
    if (!typed) return;
    const current = latestDraft.current.trim();
    if (!current) setDraft(question);
    else if (current !== question) setKept(previous => [...previous, question]);
  }

  function takeKept(index: number, edit: boolean) {
    if (edit) selectPrompt(kept[index]);
    setKept(previous => previous.filter((_, at) => at !== index));
  }

  function settle() {
    setSending(undefined);
    setDelivery(undefined);
  }

  /** A failed read does not prove that the question was never sent, so only the user can decide to send it again. */
  async function confirmDelivery(turn: Question) {
    if (lastQuestion >= runStart) {
      if (turn.failed) putBack(turn);
      return settle();
    }
    try {
      // Without a thread there was no run.
      const saved = threadId.current ? (await session.client.threads.getState<{ messages?: Message[] }>(threadId.current)).values?.messages ?? [] : [];
      const id = lastQuestionId(saved);
      if (id && id !== lastQuestionId(messages)) setHistory({ messages: saved, after: lastQuestionId(stream.messages) });
      else putBack(turn);
      settle();
    } catch (cause) {
      setDelivery('unknown');
      if (cause && typeof cause === 'object' && 'status' in cause && cause.status === 401) fail(cause);
    }
  }

  // In an effect, so it sees the last messages of the run.
  useEffect(() => {
    if (delivery === 'checking' && sending) void confirmDelivery(sending);
  }, [delivery]);

  /** Asks a question, or has the AI reply to the result of a finished proposal. */
  async function run(turn: Question | { finishedProposal: string }) {
    if (busy || delivery) return;
    const question = 'question' in turn ? turn.question : undefined;
    if (question) questions.current++;
    setError('');
    setSteps([]);
    setRunStart(messages.length);
    setChecking(true);
    let refused = false;
    try {
      await session.checkWallet();
      if ('typed' in turn) setDraft('');
      setSending('question' in turn ? turn : undefined);
      await stream.submit({ messages: question ? [{ type: 'human', content: question }] : [] }, {
        context: runContext(session, navigator.language, 'finishedProposal' in turn ? turn.finishedProposal : undefined),
        onError: cause => {
          if (!('question' in turn)) return;
          const status = cause && typeof cause === 'object' && 'status' in cause ? Number(cause.status) : 0;
          refused = status >= 400 && status < 500;
          setSending({ ...turn, failed: true });
        },
      });
      if (!('question' in turn)) return;
      if (refused) {
        putBack(turn);
        settle();
      } else {
        setDelivery('checking');
      }
    } catch (cause) {
      if ('question' in turn) putBack(turn);
      settle();
      fail(cause);
    } finally {
      setChecking(false);
    }
  }

  function send() {
    const question = draft.trim();
    if (question) void run({ question, typed: true });
  }

  // One reply after the other, and none once the user has gone on with another question.
  useEffect(() => {
    if (busy || delivery || !finished.length) return;
    const [next, ...rest] = finished;
    setFinished(rest);
    if (next.questions === questions.current) void run({ finishedProposal: next.id });
  }, [busy, delivery, finished]);

  async function checkAgain(proposal: Proposal) {
    const thread = threadId.current;
    if (busy || !thread) return;
    const note = (text: string) => setNotes(previous => ({ ...previous, [proposal.id]: text }));
    note('');
    setRenewing(true);
    try {
      const renewal = await session.renewProposal(thread, proposal);
      switch (renewal.status) {
        case 'renewed':
          setRenewed(previous => ({ ...previous, [proposal.id]: renewal.proposal }));
          break;
        case 'new_proposal_required': {
          const question = messages[lastQuestion];
          if (question) setDraft(current => current || conversationText(question));
          note('This needs a new proposal. Send your request again.');
          break;
        }
        case 'finished':
          note('This transaction has already finished. Look in your wallet.');
          break;
        case 'refused':
          note('This transaction would fail now, so it cannot be signed.');
      }
    } catch (cause) {
      if (cause instanceof SessionEnded) fail(cause);
      else note(errorMessage(cause));
    } finally {
      setRenewing(false);
    }
  }

  async function approve(proposal: Proposal) {
    if (busy || walletPending.current || walletStatus[proposal.id]) return;
    const thread = threadId.current;
    const asked = questions.current;
    const show = (outcome: Outcome) => {
      setWalletStatus(previous => ({ ...previous, [proposal.id]: outcome.text }));
      onOutcome(proposal, outcome);
    };
    walletPending.current = true;
    setNotes(({ [proposal.id]: _, ...rest }) => rest);
    setHandedOver(previous => ({ ...previous, [proposal.id]: proposal }));
    setApproving(true);
    try {
      const response = await requestProposal(adena(), session, proposal);
      // Runs on its own, so the chat stays usable while the chain is checked.
      void followResult(response, {
        show,
        report: async result => {
          if (thread && await session.reportResult(thread, proposal.id, result)) {
            setFinished(previous => [...previous, { id: proposal.id, questions: asked }]);
          }
        },
        lookup: lookupOn(session.chainId, session.signal),
        signal: session.signal,
      });
    } catch (cause) {
      // It never reached the wallet, so it can be reviewed again.
      setHandedOver(({ [proposal.id]: _, ...rest }) => rest);
      if (cause instanceof SessionEnded) fail(cause);
      else setNotes(previous => ({ ...previous, [proposal.id]: errorMessage(cause) }));
    } finally {
      walletPending.current = false;
      setApproving(false);
    }
  }

  const proposalCard = (proposal: Proposal) => (
    <ProposalCard key={proposal.id} proposal={proposal} status={walletStatus[proposal.id]} renewed={Object.hasOwn(renewed, proposal.id)}
      note={notes[proposal.id]} busy={busy} onReview={() => void approve(proposal)} onCheckAgain={() => void checkAgain(proposal)} />
  );
  // The answer beside a form repeats its question.
  let formQuestion = '';

  return <>
    <div className="ai-controls">
      <code>{session.address}</code>
      <Button size="sm" disabled={busy} onClick={newChat}>New chat</Button>
      <Button size="sm" variant="ghost" disabled={approving} onClick={() => signOut()}>Sign out</Button>
    </div>
    <div className="ai-log" ref={log} role="log" aria-label="Conversation">
      {messages.map((message, index) => {
        const proposal = placed.get(index);
        if (proposal) return proposalCard(proposal);
        const card = readCard(message, session);
        if (card?.kind === 'input_request') {
          formQuestion = card.question;
          return index > lastQuestion
            ? <InputRequestForm key={message.id ?? index} form={card} busy={busy || !!delivery} onAnswer={question => void run({ question })} />
            : <p key={message.id ?? index}>{card.question}</p>;
        }
        if (card) return <Card key={message.id ?? index} card={card} />;
        const text = conversationText(message);
        if (!text || (message.type === 'ai' && formQuestion.startsWith(text.trim()))) return null;
        if (message.type === 'human') formQuestion = '';
        return <div key={message.id ?? index} className={`ai-${message.type}`}>
          <strong>{message.type === 'human' ? 'You' : 'Onbloc AI'}</strong>
          {message.type === 'human' ? <p>{text}</p> : <Answer text={text} />}
        </div>;
      })}
      {unsent && <div className="ai-human"><strong>You</strong><p>{unsent.question}</p></div>}
      {unplaced.map(proposalCard)}
      {visibleSteps.length > 0 && <ol className="ai-steps" aria-label="Progress">
        {visibleSteps.map(({ id, title, status }) => <li key={id} className={`ai-step-${status}`}>{title} <small>{status}</small></li>)}
      </ol>}
      {busy && <p role="status">{approving ? 'Waiting for Adena…' : renewing ? 'Checking the proposal…' : delivery ? 'Checking the chat history…' : checking && !stream.isLoading ? 'Checking wallet…' : 'Responding…'}</p>}
    </div>
    {error && <p className="ai-error" role="alert">{error}</p>}
    {!messages.length && !unsent && suggestions && (suggestions.items.length > 0 || suggestions.ad) ? <div className="ai-examples">
      {suggestions.items.map(({ title, reason, prompt }) => (
        <Button key={`${title}:${prompt}`} size="sm" disabled={busy} onClick={() => selectPrompt(prompt)}>
          {title}
          {reason && <small>{reason}</small>}
        </Button>
      ))}
      {suggestions.ad && (suggestions.ad.prompt
        ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => selectPrompt(suggestions.ad?.prompt ?? '')}>Sponsored: {suggestions.ad.title}</Button>
        : <small>Sponsored: {suggestions.ad.title}</small>)}
    </div> : null}
    {delivery === 'unknown' && <div className="ai-notice ai-unconfirmed" role="alert">
      <p>This message may already have been sent: the chat history could not be read. Sending it again may ask it twice.</p>
      <Button size="sm" disabled={busy} onClick={() => setDelivery('checking')}>Check again</Button>
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { if (sending) putBack(sending); settle(); }}>Try again anyway</Button>
    </div>}
    {kept.map((question, index) => <div key={index} className="ai-notice ai-kept">
      <p>Kept until the question box is empty: <q>{question}</q></p>
      <Button size="sm" disabled={busy || !!draft.trim()} onClick={() => takeKept(index, true)}>Edit</Button>
      <Button size="sm" variant="ghost" onClick={() => takeKept(index, false)}>Discard</Button>
    </div>)}
    {notice}
    <form onSubmit={event => { event.preventDefault(); send(); }}>
      <textarea ref={input} aria-label="Question" rows={3} placeholder="Ask about your wallet or network" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
      {stream.isLoading
        ? <Button onClick={() => void stream.stop().catch(fail)}>Stop</Button>
        : <Button type="submit" variant="primary" disabled={!draft.trim() || !!delivery} loading={checking}>Send</Button>}
    </form>
  </>;
}

export default function AiPage() {
  const [session, setSession] = useState<ChatSession>();
  const [conversation, setConversation] = useState(0);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  // Kept here, so a new chat or signing out does not hide that a transaction may have been sent.
  const [unresolved, setUnresolved] = useState<Unresolved>({});
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => () => lifetime.current?.abort(), []);

  function dismiss(id: string) {
    setUnresolved(({ [id]: _, ...rest }) => rest);
  }

  function onOutcome(proposal: Proposal, { text, unresolved: open }: Outcome) {
    if (open) setUnresolved(previous => ({ ...previous, [proposal.id]: { title: proposalTitle(proposal), text } }));
    else dismiss(proposal.id);
  }

  const notice = <OutcomeNotice unresolved={unresolved} onDismiss={dismiss} />;

  function signOut(reason = '') {
    lifetime.current?.abort();
    setSession(undefined);
    setError(reason);
  }

  useEffect(() => {
    if (!session) return;
    let active = true;
    const check = () => session.checkWallet().catch(() => {
      if (active) signOut('Wallet or network changed or disconnected. Connect again.');
    });
    window.addEventListener('focus', check);
    return () => {
      active = false;
      window.removeEventListener('focus', check);
    };
  }, [session]);

  async function signIn() {
    const controller = new AbortController();
    lifetime.current = controller;
    setConnecting(true);
    setError('');
    try {
      const chat = await connect(adena(), controller.signal);
      if (controller.signal.aborted) return;
      setSession(chat);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      setConnecting(false);
    }
  }

  return (
    <div className="page ai-page">
      <section className="hero">
        <Badge tone={session ? 'success' : 'pending'}>{session?.chainId ?? 'Not connected'}</Badge>
        <h1>Ask Onbloc AI</h1>
        <p>Explore Gno.land or ask for a transaction proposal. Only you can approve and submit a transaction in Adena.</p>
      </section>
      <section className="ai-panel" aria-label="Wallet chat">
        {session ? <Conversation key={conversation} session={session} notice={notice} onOutcome={onOutcome} newChat={() => setConversation(n => n + 1)} signOut={signOut} /> : (
          <div className="ai-intro">
            {notice}
            <h2>Sign in with Adena</h2>
            <p>Connect the browser extension and sign a message to prove wallet ownership. No transaction or gas fee is involved.</p>
            {location.protocol !== 'https:' ? <p>Run <code>npm run dev:https</code> and open the HTTPS address to sign in.</p>
              : !serviceUrl ? <p>Set <code>VITE_AI_SERVICE_URL</code> before building this example.</p>
              : <Button variant="primary" loading={connecting} onClick={signIn}>{connecting ? 'Connecting…' : 'Connect Adena'}</Button>}
            {error && <p className="ai-error" role="alert">{error}</p>}
          </div>
        )}
      </section>
      <details>
        <summary>Service settings</summary>
        <p>API: <code>{serviceUrl || 'Not configured'}</code></p>
        <p>The wallet signs this site's origin: <code>{location.origin}</code>. The server must allow this exact origin in <code>ONBLOC_AUTH_ALLOWED_ORIGINS</code>.</p>
        <p>The service deletes a thread 30 days after it was created. This page keeps your token in memory only. Signing out clears the local conversation, not the server thread.</p>
      </details>
    </div>
  );
}

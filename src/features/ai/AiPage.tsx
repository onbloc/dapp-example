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
import { isAnswering, type ProgressStep, readProgress } from './progress';
import { placeProposals, type Proposal, requestProposal } from './proposal';
import { OutcomeNotice, type Unresolved } from './OutcomeNotice';
import { ProposalCard, proposalTitle } from './ProposalCard';
import { followResult, lookupOn, type Outcome } from './transaction-result';
import './ai.css';

interface ConversationProps {
  session: ChatSession;
  notice: ReactNode;
  onOutcome(proposal: Proposal, outcome: Outcome): void;
  newChat(): void;
  signOut(reason?: string): void;
}

function Conversation({ session, notice, onOutcome, newChat, signOut }: ConversationProps) {
  const [draft, setDraft] = useState('');
  const [suggestions, setSuggestions] = useState<PromptSuggestions>();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [walletStatus, setWalletStatus] = useState<Record<string, string>>({});
  // Kept after they expire: what happened to a transaction must stay visible, or it may be sent twice.
  const [handedOver, setHandedOver] = useState<Record<string, Proposal>>({});
  const [steps, setSteps] = useState<ProgressStep[]>([]);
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
  const busy = stream.isLoading || checking || approving;
  const messages = stream.messages;
  const visibleSteps = stream.isLoading && !isAnswering(messages) ? steps : [];
  const { placed, unplaced } = placeProposals(messages, session, handedOver, !stream.isLoading);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, busy, steps]);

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

  async function send() {
    const question = draft.trim();
    if (busy || !question) return;
    setError('');
    setSteps([]);
    setChecking(true);
    try {
      await session.checkWallet();
      const message: Message = { type: 'human', content: question };
      setDraft('');
      await stream.submit({ messages: [message] }, {
        context: runContext(session, navigator.language),
        optimisticValues: previous => ({ messages: [...(previous.messages ?? []), message] }),
        onError: () => setDraft(question),
      });
    } catch (cause) {
      setDraft(question);
      fail(cause);
    } finally {
      setChecking(false);
    }
  }

  async function approve(proposal: Proposal) {
    if (busy || walletPending.current || walletStatus[proposal.id]) return;
    const thread = threadId.current;
    const show = (outcome: Outcome) => {
      setWalletStatus(previous => ({ ...previous, [proposal.id]: outcome.text }));
      onOutcome(proposal, outcome);
    };
    walletPending.current = true;
    setHandedOver(previous => ({ ...previous, [proposal.id]: proposal }));
    setApproving(true);
    try {
      const response = await requestProposal(adena(), session, proposal);
      // Runs on its own, so the chat stays usable while the chain is checked.
      void followResult(response, {
        show,
        report: async result => { if (thread) await session.reportResult(thread, proposal.id, result); },
        lookup: lookupOn(session.chainId, session.signal),
        signal: session.signal,
      });
    } catch (cause) {
      if (cause instanceof SessionEnded) fail(cause);
      show({ text: errorMessage(cause), unresolved: false });
    } finally {
      walletPending.current = false;
      setApproving(false);
    }
  }

  const proposalCard = (proposal: Proposal) => (
    <ProposalCard key={proposal.id} proposal={proposal} status={walletStatus[proposal.id]} busy={busy} onReview={() => void approve(proposal)} />
  );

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
        if (card) return <Card key={message.id ?? index} card={card} />;
        const text = conversationText(message);
        if (!text) return null;
        return <div key={message.id ?? index} className={`ai-${message.type}`}>
          <strong>{message.type === 'human' ? 'You' : 'Onbloc AI'}</strong>
          {message.type === 'human' ? <p>{text}</p> : <Answer text={text} />}
        </div>;
      })}
      {unplaced.map(proposalCard)}
      {visibleSteps.length > 0 && <ol className="ai-steps" aria-label="Progress">
        {visibleSteps.map(({ id, title, status }) => <li key={id} className={`ai-step-${status}`}>{title} <small>{status}</small></li>)}
      </ol>}
      {busy && <p role="status">{approving ? 'Waiting for Adena…' : checking && !stream.isLoading ? 'Checking wallet…' : 'Responding…'}</p>}
    </div>
    {error && <p className="ai-error" role="alert">{error}</p>}
    {!messages.length && suggestions && (suggestions.items.length > 0 || suggestions.ad) ? <div className="ai-examples">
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
    {notice}
    <form onSubmit={event => { event.preventDefault(); void send(); }}>
      <textarea ref={input} aria-label="Question" rows={3} placeholder="Ask about your wallet or network" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
      {stream.isLoading
        ? <Button onClick={() => void stream.stop().catch(fail)}>Stop</Button>
        : <Button type="submit" variant="primary" disabled={!draft.trim()} loading={checking}>Send</Button>}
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

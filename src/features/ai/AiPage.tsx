import type { Message } from '@langchain/langgraph-sdk';
import { useStream } from '@langchain/langgraph-sdk/react';
import { useEffect, useRef, useState } from 'react';

import { adena } from '@/features/web/adena';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';

import { type ChatSession, connect, conversationText, errorMessage, type PromptSuggestions, serviceUrl, SessionEnded } from './ai.service';
import { Answer } from './Answer';
import { readProposal, requestProposal, type Proposal } from './proposal';
import './ai.css';

interface ConversationProps {
  session: ChatSession;
  suggestions?: PromptSuggestions;
  newChat(): void;
  signOut(reason?: string): void;
}

function Conversation({ session, suggestions, newChat, signOut }: ConversationProps) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [walletStatus, setWalletStatus] = useState<Record<string, string>>({});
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
  });
  const busy = stream.isLoading || checking || approving;
  const messages = stream.messages;
  let newestUserMessage = messages.length - 1;
  while (newestUserMessage >= 0 && messages[newestUserMessage].type !== 'human') newestUserMessage--;
  const proposals = new Map<string, Proposal>();
  if (!stream.isLoading && newestUserMessage !== -1) {
    for (const message of messages.slice(newestUserMessage + 1)) {
      const proposal = readProposal(message, session);
      if (proposal) proposals.set(proposal.id, proposal);
    }
  }
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, busy]);

  function selectPrompt(prompt: string) {
    setDraft(prompt);
    input.current?.focus();
  }

  async function send() {
    const question = draft.trim();
    if (busy || !question) return;
    setError('');
    setChecking(true);
    try {
      await session.checkWallet();
      const message: Message = { type: 'human', content: question };
      setDraft('');
      await stream.submit({ messages: [message] }, {
        context: { account: session.address, chain_id: session.chainId, locale: navigator.language },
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
    walletPending.current = true;
    setApproving(true);
    try {
      const response = await requestProposal(adena(), session, proposal);
      setWalletStatus(previous => ({
        ...previous,
        [proposal.id]: response.status === 'success'
          ? 'Wallet reported success.'
          : response.message || 'Wallet request was cancelled or rejected.',
      }));
    } catch (cause) {
      if (cause instanceof SessionEnded) fail(cause);
      setWalletStatus(previous => ({ ...previous, [proposal.id]: errorMessage(cause) }));
    } finally {
      walletPending.current = false;
      setApproving(false);
    }
  }

  return <>
    <div className="ai-controls">
      <code>{session.address}</code>
      <Button size="sm" disabled={busy} onClick={newChat}>New chat</Button>
      <Button size="sm" variant="ghost" disabled={approving} onClick={() => signOut()}>Sign out</Button>
    </div>
    <div className="ai-log" ref={log} role="log" aria-label="Conversation">
      {messages.map((message, index) => {
        const text = conversationText(message);
        if (!text) return null;
        return <div key={message.id ?? index} className={`ai-${message.type}`}>
          <strong>{message.type === 'human' ? 'You' : 'Onbloc AI'}</strong>
          {message.type === 'human' ? <p>{text}</p> : <Answer text={text} />}
        </div>;
      })}
      {[...proposals.values()].map(proposal => <section key={proposal.id} className="ai-proposal" aria-label="Unsigned transaction">
        <header className="ai-proposal-header">
          <div>
            <p>Transaction proposal</p>
            <h3>{proposal.messages.length > 1 ? `${proposal.messages.length} actions` : proposal.messages[0].type === '/bank.MsgSend' ? 'Send funds' : 'Contract call'}</h3>
          </div>
          <span className="ai-proposal-network">{proposal.chain_id}</span>
        </header>
        <dl className="ai-proposal-fields ai-proposal-sender">
          <dt>From</dt><dd><code>{proposal.from_address}</code></dd>
        </dl>
        <ol className="ai-proposal-actions">
          {proposal.messages.map(({ value }, index) => <li key={index}>
            {proposal.messages.length > 1 && <p className="ai-proposal-step">Action {index + 1} · {'to_address' in value ? 'Send' : 'Contract call'}</p>}
            {'to_address' in value ? <>
              <p className="ai-proposal-value">{value.amount}</p>
              <dl className="ai-proposal-fields"><dt>To</dt><dd><code>{value.to_address}</code></dd></dl>
            </> : <>
              <p className="ai-proposal-value">{value.func}<span>()</span></p>
              <dl className="ai-proposal-fields">
                <dt>Realm</dt><dd><code>{value.pkg_path}</code></dd>
                {value.args?.length ? <><dt>Arguments</dt><dd><code>{JSON.stringify(value.args)}</code></dd></> : null}
                <dt>Attached</dt><dd><code>{value.send || 'None'}</code></dd>
                {value.max_deposit && <><dt>Max deposit</dt><dd><code>{value.max_deposit}</code></dd></>}
              </dl>
            </>}
          </li>)}
        </ol>
        <footer className="ai-proposal-footer">
          {walletStatus[proposal.id] ? <p role="status">{walletStatus[proposal.id]}</p> : <>
            <p>Not signed. Review in your wallet before submitting.</p>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void approve(proposal)}>Review in Adena</Button>
          </>}
        </footer>
      </section>)}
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
  const [suggestions, setSuggestions] = useState<PromptSuggestions>();
  const [conversation, setConversation] = useState(0);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState('');
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => () => lifetime.current?.abort(), []);

  function signOut(reason = '') {
    lifetime.current?.abort();
    setSession(undefined);
    setSuggestions(undefined);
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
      void chat.getPromptSuggestions(navigator.language).then(result => {
        if (!controller.signal.aborted) setSuggestions(result);
      }, () => {
        // Suggestions are optional; a failed request must not block the composer.
      });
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
        {session ? <Conversation key={conversation} session={session} suggestions={suggestions} newChat={() => setConversation(n => n + 1)} signOut={signOut} /> : (
          <div className="ai-intro">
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
        <p>Threads are stored by the service. This page keeps your token in memory only. Signing out clears the local conversation, not the server thread.</p>
      </details>
    </div>
  );
}

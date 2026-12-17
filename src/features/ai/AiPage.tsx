import type { Message } from '@langchain/langgraph-sdk';
import { useStream } from '@langchain/langgraph-sdk/react';
import { useEffect, useRef, useState } from 'react';

import { adena } from '@/features/web/adena';
import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';

import { type ChatSession, connect, conversationText, errorMessage, serviceUrl, SessionEnded } from './ai.service';
import { Answer } from './Answer';
import './ai.css';

const examples = ['What is my GNOT balance?', 'Show my latest transfers', 'What is the current block height?'];

interface ConversationProps {
  session: ChatSession;
  newChat(): void;
  signOut(reason?: string): void;
}

function Conversation({ session, newChat, signOut }: ConversationProps) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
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
  const busy = stream.isLoading || checking;
  const messages = stream.messages;
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, busy]);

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

  return <>
    <div className="ai-controls">
      <code>{session.address}</code>
      <Button size="sm" disabled={busy} onClick={newChat}>New chat</Button>
      <Button size="sm" variant="ghost" onClick={() => signOut()}>Sign out</Button>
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
      {busy && <p role="status">{checking && !stream.isLoading ? 'Checking wallet…' : 'Responding…'}</p>}
    </div>
    {error && <p className="ai-error" role="alert">{error}</p>}
    {!messages.length && <div className="ai-examples">
      {examples.map(text => <Button key={text} size="sm" disabled={busy} onClick={() => { setDraft(text); input.current?.focus(); }}>{text}</Button>)}
    </div>}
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
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => () => lifetime.current?.abort(), []);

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
      if (!controller.signal.aborted) setSession(chat);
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
        <p>Explore your Gno.land balances, transactions and network activity. The assistant can read data, but cannot send funds or approve transactions.</p>
      </section>
      <section className="ai-panel" aria-label="Wallet chat">
        {session ? <Conversation key={conversation} session={session} newChat={() => setConversation(n => n + 1)} signOut={signOut} /> : (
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
        <p>Set <code>ONBLOC_AUTH_ORIGIN</code> on the server to the HTTPS origin of this page: <code>{location.origin}</code>. The wallet signs this origin automatically.</p>
        <p>Threads are stored by the service. This page keeps your token in memory only. Signing out clears the local conversation, not the server thread.</p>
      </details>
    </div>
  );
}

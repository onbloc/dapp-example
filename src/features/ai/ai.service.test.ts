import { afterEach, expect, it, vi } from 'vitest';

import { connect, conversationText, errorMessage, runContext, SessionEnded } from './ai.service';
import { type Proposal, readProposal, requestProposal } from './proposal';

const address = 'g1jg8mtutu9khhfwc4nxmuhcpftf0pajdhfvsqf5';
const success = <T>(data: T) => ({ code: 0, type: '', status: 'success' as const, message: '', data });

function setup(chainId = 'onyx-1', origin = window.location.origin, finalMessages: unknown[] = [{ type: 'ai', content: 'Hello there' }]) {
  const account = { address, chainId };
  const proof = { signed: {}, signature: {} };
  const wallet = {
    AddEstablish: async () => success({}),
    GetAccount: async () => success(account),
    SignArbitrary: vi.fn(async () => success(proof)),
    DoContract: vi.fn(),
    SwitchNetwork: vi.fn(),
  };
  const request = vi.fn(async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    const headers = new Headers(options.headers);
    if (url.endsWith('/auth/challenge')) {
      expect(headers.has('authorization')).toBe(false);
      expect(body).toEqual({ signer: address, chain_id: chainId });
      return Response.json({ ...body, origin, data: 'login', purpose: 'auth/SignIn', challenge_id: 'challenge' });
    }
    if (url.endsWith('/auth/verify')) {
      expect(body).toEqual({ proof, challenge_id: 'challenge' });
      return Response.json({ access_token: 'test-token', token_type: 'Bearer' });
    }
    expect(headers.get('authorization')).toBe('Bearer test-token');
    if (url.endsWith('/threads')) return Response.json({ thread_id: 'example' });
    expect(url).toMatch(/\/threads\/example\/runs\/stream$/);
    expect(body.context).toEqual({ account: address, chain_id: chainId, locale: 'ko' });
    expect(body.assistant_id).toBe('gnoland');
    return new Response(`event: messages\ndata: [{"type":"AIMessageChunk","content":"Hello"},{}]\n\nevent: values\ndata: ${JSON.stringify({ messages: finalMessages })}\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  vi.stubGlobal('fetch', request);
  return { wallet, account, request, signal: new AbortController().signal };
}

afterEach(() => { vi.unstubAllGlobals(); });

it('loads suggestions with the wallet token and preserves the full prompt', async () => {
  const { wallet, signal } = setup();
  const session = await connect(wallet, signal);
  const item = { title: 'Send to g1jg…vsqf5', reason: 'Sent 6 times', prompt: `Send GNOT to ${address}` };
  const ad = { title: 'Try an app', prompt: null };
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    expect(new URL(url).pathname + new URL(url).search).toBe('/me/prompt-suggestions?locale=ko');
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer test-token');
    return Response.json({ items: [item], ad });
  }));
  await expect(session.getPromptSuggestions('ko-KR')).resolves.toEqual({ items: [item], ad });
});

it('keeps empty suggestions empty and rejects failed requests', async () => {
  const { wallet, signal } = setup();
  const session = await connect(wallet, signal);
  vi.stubGlobal('fetch', async () => Response.json({ items: [], ad: null }));
  await expect(session.getPromptSuggestions('en')).resolves.toEqual({ items: [], ad: null });
  vi.stubGlobal('fetch', async () => new Response(null, { status: 503 }));
  await expect(session.getPromptSuggestions('en')).rejects.toThrow('(503)');
});

it.each(['gnoland-1', 'onyx-1'])('authenticates and streams LangGraph responses on %s', async chain => {
  const { wallet, account, signal } = setup(chain);
  const session = await connect(wallet, signal);
  expect(wallet.SignArbitrary).toHaveBeenCalledWith({ signer: address, purpose: 'auth/SignIn', data: 'login' });
  const thread = await session.client.threads.create();
  const events = session.client.runs.stream(thread.thread_id, 'gnoland', {
    input: { messages: [{ type: 'human', content: 'Hello' }] },
    context: { account: session.address, chain_id: session.chainId, locale: 'ko' },
    streamMode: ['messages-tuple', 'values'],
  });
  const received = [];
  for await (const event of events) received.push(event.data);
  expect(received).toEqual([
    [{ type: 'AIMessageChunk', content: 'Hello' }, {}],
    { messages: [{ type: 'ai', content: 'Hello there' }] },
  ]);
  account.chainId = 'other';
  await expect(session.checkWallet()).rejects.toThrow(SessionEnded);
  account.chainId = chain;
  account.address = 'different';
  await expect(session.checkWallet()).rejects.toThrow(SessionEnded);
});

it.each(['prepare_transaction', 'wrap-gnot', 'gnoswap_swap', undefined])('passes the proposal from authenticated SSE to the wallet only on explicit approval (tool name: %s)', async name => {
  const messages = [
    { type: '/bank.MsgSend', value: { from_address: address, to_address: address, amount: '1000000ugnot' } },
    { type: '/vm.m_call', value: { caller: address, pkg_path: 'gno.land/r/demo/counter', func: 'Increment', args: null, send: '', max_deposit: '' } },
  ];
  const { wallet, signal } = setup('onyx-1', window.location.origin, [
    { type: 'ai', content: 'CONFIRM' },
    { type: 'tool', ...(name === undefined ? {} : { name }), content: '{"confirmation":"CONFIRM"}', artifact: {
      id: 'sse-proposal', kind: 'unsigned_transaction', chain_id: 'onyx-1', from_address: address,
      expires_at: '2099-01-01T00:00:00Z', messages,
    } },
  ]);
  const session = await connect(wallet, signal);
  const thread = await session.client.threads.create();
  const events = session.client.runs.stream(thread.thread_id, 'gnoland', {
    input: { messages: [{ type: 'human', content: 'Prepare the transaction' }] },
    context: { account: address, chain_id: 'onyx-1', locale: 'ko' },
    streamMode: ['messages-tuple', 'values'],
  });
  const proposals = [];
  for await (const event of events) {
    if (event.event !== 'values') continue;
    const data: unknown = event.data;
    if (!data || typeof data !== 'object' || !('messages' in data) || !Array.isArray(data.messages)) continue;
    for (const message of data.messages) {
      const proposal = readProposal(message, session);
      if (proposal) proposals.push(proposal);
    }
  }
  expect(proposals.map(proposal => proposal.id)).toEqual(['sse-proposal']);
  expect(wallet.DoContract).not.toHaveBeenCalled();
  await requestProposal(wallet, session, proposals[0]);
  expect(wallet.DoContract).toHaveBeenCalledExactlyOnceWith({ messages, gasFee: 1, gasWanted: 3_000_000 });
});

it('requests a fresh sign-in proof when Adena is already connected', async () => {
  const { wallet, signal } = setup();
  const connected = {
    ...wallet,
    AddEstablish: async () => ({ ...success({}), status: 'failure' as const, type: 'ALREADY_CONNECTED' }),
  };
  const session = await connect(connected, signal);
  expect(session.address).toBe(address);
  expect(wallet.SignArbitrary).toHaveBeenCalledWith({ signer: address, data: 'login', purpose: 'auth/SignIn' });
});

it('stops before the challenge when the user refuses the connection', async () => {
  const { wallet, signal, request } = setup();
  const rejected = {
    ...wallet,
    AddEstablish: async () => ({ ...success({}), status: 'failure' as const, type: 'REJECTED', message: 'Declined' }),
  };
  await expect(connect(rejected, signal)).rejects.toThrow('Declined');
  expect(request).not.toHaveBeenCalled();
  expect(wallet.SignArbitrary).not.toHaveBeenCalled();
});

it('rejects a mismatched origin before requesting a signature', async () => {
  const { wallet, signal } = setup('onyx-1', 'https://other.example');
  await expect(connect(wallet, signal)).rejects.toThrow('does not match');
  expect(wallet.SignArbitrary).not.toHaveBeenCalled();
});

it('explains a denied origin before requesting a signature', async () => {
  const { wallet, request, signal } = setup();
  request.mockResolvedValueOnce(new Response(null, { status: 403 }));
  await expect(connect(wallet, signal)).rejects.toThrow(`does not allow sign-in from ${window.location.origin}`);
  expect(wallet.SignArbitrary).not.toHaveBeenCalled();
});

it.each([[429, 'Request limit'], [401, 'Sign-in expired']] as const)('reports %s without retrying', async (status, message) => {
  const { wallet, request, signal } = setup();
  const session = await connect(wallet, signal);
  request.mockResolvedValueOnce(new Response(null, { status }));
  const result = await session.client.threads.create().catch(errorMessage);
  expect(result).toContain(message);
  expect(request).toHaveBeenCalledTimes(3);
});

it('excludes raw tool output from chat', () => {
  expect(conversationText({ type: 'tool', tool_call_id: '1', content: 'raw result' })).toBe('');
  expect(conversationText({ type: 'ai', content: [{ type: 'text', text: 'Final answer' }] })).toBe('Final answer');
});

it('tells the service which cards this page can draw', () => {
  expect(runContext({ address, chainId: 'onyx-1' }, 'ko')).toEqual({
    account: address, chain_id: 'onyx-1', locale: 'ko', cards: ['insufficient_balance', 'token_price', 'exchanges', 'realms', 'deposit_address', 'input_request'],
  });
  expect(runContext({ address, chainId: 'onyx-1' }, 'ko', 'proposal')).toMatchObject({ finished_proposal: 'proposal' });
});

it('reports a result with the wallet token and repeats it only after a 503', async () => {
  const { wallet, signal } = setup();
  const session = await connect(wallet, signal);
  const result = { status: 'confirmed' as const, tx_hash: 'a'.repeat(64) };
  const request = vi.fn(async (url: string, options: RequestInit) => {
    expect(new URL(url).pathname).toBe('/session-reviews/thread/proposal');
    expect(options.method).toBe('PUT');
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer test-token');
    expect(JSON.parse(String(options.body))).toEqual(result);
    return Response.json(result);
  });
  vi.stubGlobal('fetch', request);
  vi.useFakeTimers();
  try {
    request.mockResolvedValueOnce(new Response(null, { status: 503 }));
    const report = session.reportResult('thread', 'proposal', result);
    await vi.runAllTimersAsync();
    // A service that does not mention it cannot go on from a result.
    await expect(report).resolves.toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
    for (const status of [404, 409]) {
      request.mockClear();
      request.mockResolvedValueOnce(new Response(null, { status }));
      await expect(session.reportResult('thread', 'proposal', result)).rejects.toThrow(`(${status})`);
      expect(request).toHaveBeenCalledTimes(1);
    }
  } finally {
    vi.useRealTimers();
  }
});

it('tells whether the AI can go on from a recorded result', async () => {
  const { wallet, signal } = setup();
  const session = await connect(wallet, signal);
  for (const [can_continue, expected] of [[true, true], [false, false], ['true', false]]) {
    vi.stubGlobal('fetch', async () => Response.json({ status: 'confirmed', can_continue }));
    await expect(session.reportResult('thread', 'proposal', { status: 'confirmed', tx_hash: 'a'.repeat(64) })).resolves.toBe(expected);
  }
});

it('checks an expired proposal again with the wallet token', async () => {
  const { wallet, signal } = setup();
  const session = await connect(wallet, signal);
  const expired: Proposal = { id: 'a/b', chain_id: 'onyx-1', from_address: address, expires_at: 0, messages: [] };
  const request = vi.fn(async (url: string, options: RequestInit) => {
    expect(new URL(url).pathname).toBe('/session-reviews/thread/a%2Fb/renewal');
    expect(options.method).toBe('POST');
    expect(new Headers(options.headers).get('authorization')).toBe('Bearer test-token');
    return Response.json({ status: 'finished', proposal: null });
  });
  vi.stubGlobal('fetch', request);
  await expect(session.renewProposal('thread', expired)).resolves.toEqual({ status: 'finished' });
  request.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await expect(session.renewProposal('thread', expired)).resolves.toEqual({ status: 'new_proposal_required' });
  request.mockResolvedValueOnce(new Response(null, { status: 429 }));
  await expect(session.renewProposal('thread', expired)).rejects.toThrow('a few seconds');
  request.mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(session.renewProposal('thread', expired)).rejects.toThrow('(503)');
  request.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await expect(session.renewProposal('thread', expired)).rejects.toThrow(SessionEnded);
});

it('limits the time of a history read but not of a run', async () => {
  const { wallet, signal } = setup();
  const session = await connect(wallet, signal);
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(AbortSignal.abort(new Error('Too slow')));
  const request = vi.fn(async (_: string, options: RequestInit) => {
    options.signal?.throwIfAborted();
    return Response.json({ thread_id: 'example' });
  });
  vi.stubGlobal('fetch', request);
  await expect(session.client.threads.getState('example')).rejects.toThrow('Too slow');
  expect(timeout).toHaveBeenCalledWith(10_000);
  await expect(session.client.threads.create()).resolves.toMatchObject({ thread_id: 'example' });
  timeout.mockRestore();
});

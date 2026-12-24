import { describe, expect, it, vi } from 'vitest';

import { placeProposals, readProposal, readRenewal, requestProposal } from './proposal';

const address = 'g1' + 'q'.repeat(38);
const recipient = 'g1' + 'p'.repeat(38);
const session = { address, chainId: 'onyx-1' };
const send = { type: '/bank.MsgSend', value: { from_address: address, to_address: recipient, amount: '1000000ugnot' } };
const call = { type: '/vm.m_call', value: { caller: address, pkg_path: 'gno.land/r/demo/counter', func: 'Increment', args: null, send: '', max_deposit: '' } };
const artifact = { id: 'proposal', chain_id: session.chainId, kind: 'unsigned_transaction', from_address: address, expires_at: '2099-01-01T00:00:00Z', messages: [send, call] };
const tool = { type: 'tool', name: 'prepare_transaction', artifact };

describe('chat transaction proposal', () => {
  it('hands an ordered bank send and realm call to the wallet after checking the session', async () => {
    const proposal = readProposal(tool, session)!;
    const checkWallet = vi.fn().mockResolvedValue(undefined);
    const DoContract = vi.fn().mockResolvedValue({ status: 'failure', message: 'Rejected by user' });
    await expect(requestProposal({ DoContract } as unknown as AdenaProvider, { checkWallet }, proposal))
      .resolves.toMatchObject({ message: 'Rejected by user' });
    expect(checkWallet.mock.invocationCallOrder[0]).toBeLessThan(DoContract.mock.invocationCallOrder[0]);
    expect(DoContract).toHaveBeenCalledExactlyOnceWith({ messages: [send, call], gasFee: 1, gasWanted: 3_000_000 });
  });

  it.each([
    { type: 'ai', content: 'CONFIRM', artifact },
    { ...tool, status: 'error' },
    { ...tool, artifact: { structured_content: artifact } },
    { ...tool, artifact: { ...artifact, kind: 'quote' } },
    { ...tool, artifact: { ...artifact, expires_at: 'soon' } },
    { ...tool, artifact: { ...artifact, from_address: recipient } },
    { ...tool, artifact: { ...artifact, chain_id: 'gnoland-1' } },
    { ...tool, artifact: { ...artifact, messages: [{ type: '/vm.m_run', value: {} }] } },
    { ...tool, artifact: { ...artifact, messages: [{ ...call, value: { ...call.value, args: [123] } }] } },
    { ...tool, artifact: { ...artifact, messages: [{ ...send, value: { ...send.value, from_address: recipient } }] } },
    { ...tool, artifact: { ...artifact, schema_version: 2 } },
    { ...tool, artifact: { ...artifact, schema_version: null } },
    { ...tool, artifact: { ...artifact, messages: [{ ...call, note: 'unseen' }] } },
    { ...tool, artifact: { ...artifact, messages: [{ ...call, value: { ...call.value, session: 'unseen' } }] } },
    { ...tool, artifact: { ...artifact, messages: [{ ...send, value: { ...send.value, memo: 'unseen' } }] } },
  ])('does not expose an untrusted or unusable proposal', message => {
    expect(readProposal(message, session)).toBeUndefined();
  });

  it('reads the optional display fields and ignores unknown ones beside the messages', () => {
    const verification = { status: 'simulated', checked_at: '2026-01-01T00:00:00.123456Z', block_height: 2477839, gas_used: 1236842 };
    const estimated_output = { token: 'gno.land/r/gnoswap/gns.GNS', amount: '1250000', decimals: 6 };
    expect(readProposal({ ...tool, artifact: { ...artifact, schema_version: 1, verification, estimated_output, added_later: {} } }, session)).toMatchObject({
      verification: { checkedAt: Date.parse('2026-01-01T00:00:00.123Z'), blockHeight: 2477839 },
      estimatedOutput: estimated_output,
    });
  });

  it('keeps a proposal usable but unverified when the display fields are missing or malformed', () => {
    for (const extra of [{}, { verification: { status: 'skipped' }, estimated_output: { token: 'GNS', amount: '1.5', decimals: 6 } }]) {
      const proposal = readProposal({ ...tool, artifact: { ...artifact, ...extra } }, session);
      expect(proposal?.messages).toEqual([send, call]);
      expect(proposal?.verification).toBeUndefined();
      expect(proposal?.estimatedOutput).toBeUndefined();
    }
  });

  it('never invokes the wallet if account validation fails or the proposal expires while waiting', async () => {
    const DoContract = vi.fn();
    const wallet = { DoContract } as unknown as AdenaProvider;
    const proposal = readProposal(tool, session)!;
    await expect(requestProposal(wallet, { checkWallet: async () => { throw new Error('Wallet changed'); } }, proposal)).rejects.toThrow('Wallet changed');
    await expect(requestProposal(wallet, { checkWallet: async () => {} }, { ...proposal, expires_at: 0 })).rejects.toThrow('expired');
    expect(DoContract).not.toHaveBeenCalled();
  });
});

it('treats a lost wallet answer as a request that may have been sent', async () => {
  const wallet = { DoContract: async () => { throw new Error('Extension context invalidated.'); } } as unknown as AdenaProvider;
  await expect(requestProposal(wallet, { checkWallet: async () => {} }, readProposal(tool, session)!))
    .resolves.toMatchObject({ status: 'failure', type: 'UNEXPECTED_ERROR', message: 'Extension context invalidated.' });
});

describe('proposal placement', () => {
  const human = { type: 'human', content: 'Send' };
  const answer = { type: 'ai', content: 'Ready' };
  const later = { ...tool, artifact: { ...artifact, id: 'later' } };
  const proposal = readProposal(tool, session)!;
  const ids = (placed: Map<number, { id: string }>) => [...placed].map(([index, { id }]) => [index, id]);

  it('offers only the newest turn, at the message that made the proposal', () => {
    const messages = [human, tool, answer, human, later, answer];
    expect(ids(placeProposals(messages, session, {}, true).placed)).toEqual([[4, 'later']]);
    expect(placeProposals(messages, session, {}, false).placed.size).toBe(0);
    expect(placeProposals([tool], session, {}, true).placed.size).toBe(0);
  });

  it('keeps a handed-over proposal at its own message after it expired and later questions came', () => {
    const expired = { ...tool, artifact: { ...artifact, expires_at: '2000-01-01T00:00:00Z' } };
    const messages = [human, expired, answer, human, answer];
    expect(placeProposals(messages, session, {}, true).placed.size).toBe(0);
    for (const offer of [true, false]) {
      const { placed, unplaced } = placeProposals(messages, session, { proposal }, offer);
      expect(ids(placed)).toEqual([[1, 'proposal']]);
      expect(unplaced).toEqual([]);
    }
  });

  it('keeps an expired proposal of the newest turn, and draws the renewed one in its place', () => {
    const expired = { ...tool, artifact: { ...artifact, expires_at: '2000-01-01T00:00:00Z' } };
    expect(ids(placeProposals([human, expired, answer], session, {}, true).placed)).toEqual([[1, 'proposal']]);
    expect(placeProposals([human, expired], session, {}, true, { proposal }).placed.get(1)).toBe(proposal);
    // What was handed to the wallet is never replaced.
    const handedOver = { ...proposal };
    expect(placeProposals([human, expired], session, { proposal: handedOver }, true, { proposal }).placed.get(1)).toBe(handedOver);
  });

  it('draws a repeated proposal once and never drops one whose message is gone', () => {
    expect(ids(placeProposals([human, tool, tool], session, {}, true).placed)).toEqual([[2, 'proposal']]);
    expect(placeProposals([human], session, { proposal }, true).unplaced).toEqual([proposal]);
  });
});

describe('renewed proposal', () => {
  const expired = readProposal({ ...tool, artifact: { ...artifact, expires_at: '2000-01-01T00:00:00Z' } }, session)!;
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const renewed = { ...artifact, expires_at: at(300_000) };

  it.each(['renewed', 'not_expired'])('takes the same transaction with a new expiry (%s)', status => {
    expect(readRenewal({ status, proposal: renewed }, expired)).toEqual({
      status: 'renewed', proposal: { ...expired, expires_at: Date.parse(renewed.expires_at) },
    });
  });

  it.each([
    { ...renewed, id: 'other' },
    { ...renewed, from_address: recipient },
    { ...renewed, chain_id: 'gnoland-1' },
    { ...renewed, messages: [send] },
    { ...renewed, messages: [{ ...send, value: { ...send.value, amount: '2000000ugnot' } }, call] },
    { ...renewed, expires_at: at(-1_000) },
    { ...renewed, expires_at: at(2 * 60 * 60_000) },
    null,
  ])('refuses anything else', proposal => {
    for (const status of ['renewed', 'not_expired']) expect(() => readRenewal({ status, proposal }, expired)).toThrow('invalid renewal');
  });

  it('passes on why there is none', () => {
    for (const status of ['new_proposal_required', 'finished', 'refused']) expect(readRenewal({ status, proposal: null }, expired)).toEqual({ status });
    expect(() => readRenewal({ status: 'later' }, expired)).toThrow('invalid renewal');
  });
});

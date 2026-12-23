import { describe, expect, it, vi } from 'vitest';

import { readProposal, requestProposal } from './proposal';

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
    { ...tool, artifact: { ...artifact, expires_at: '2000-01-01T00:00:00Z' } },
    { ...tool, artifact: { ...artifact, from_address: recipient } },
    { ...tool, artifact: { ...artifact, chain_id: 'gnoland-1' } },
    { ...tool, artifact: { ...artifact, messages: [{ type: '/vm.m_run', value: {} }] } },
    { ...tool, artifact: { ...artifact, messages: [{ ...call, value: { ...call.value, args: [123] } }] } },
    { ...tool, artifact: { ...artifact, messages: [{ ...send, value: { ...send.value, from_address: recipient } }] } },
  ])('does not expose an untrusted or unusable proposal', message => {
    expect(readProposal(message, session)).toBeUndefined();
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

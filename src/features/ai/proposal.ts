type BankMessage = { type: '/bank.MsgSend'; value: { from_address: string; to_address: string; amount: string } };
type CallMessage = { type: '/vm.m_call'; value: { caller: string; pkg_path: string; func: string; args: string[] | null; send: string; max_deposit: string } };
export type Proposal = {
  id: string;
  chain_id: string;
  from_address: string;
  expires_at: number;
  messages: (BankMessage | CallMessage)[];
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const address = (value: unknown): value is string => typeof value === 'string' && /^g1[023456789acdefghjklmnpqrstuvwxyz]{38}$/.test(value);
const coins = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d*[a-z/][a-z0-9_.:/-]{2,273}(?:,[1-9]\d*[a-z/][a-z0-9_.:/-]{2,273})*$/.test(value);

export function readProposal(message: unknown, wallet: { address: string; chainId: string }): Proposal | undefined {
  const tool = record(message);
  if (tool?.type !== 'tool' || tool.name !== 'prepare_transaction' || tool.status === 'error') return;
  const artifact = record(tool.artifact);
  if (artifact?.kind !== 'unsigned_transaction' || typeof artifact.id !== 'string' || !artifact.id ||
      artifact.chain_id !== wallet.chainId || artifact.from_address !== wallet.address ||
      typeof artifact.expires_at !== 'string' || !Array.isArray(artifact.messages) || !artifact.messages.length) return;
  const expires_at = Date.parse(artifact.expires_at);
  if (!(expires_at > Date.now())) return;
  const messages: Proposal['messages'] = [];
  for (const raw of artifact.messages as unknown[]) {
    const msg = record(raw);
    const value = record(msg?.value);
    if (!value) return;
    if (msg?.type === '/bank.MsgSend' && value.from_address === wallet.address && address(value.to_address) && coins(value.amount)) {
      messages.push({ type: msg.type, value: { from_address: wallet.address, to_address: value.to_address, amount: value.amount } });
    } else if (msg?.type === '/vm.m_call' && value.caller === wallet.address &&
        typeof value.pkg_path === 'string' && value.pkg_path.startsWith('gno.land/r/') &&
        typeof value.func === 'string' && value.func.length > 0 &&
        (value.args === null || (Array.isArray(value.args) && value.args.every((arg: unknown) => typeof arg === 'string'))) &&
        (value.send === '' || coins(value.send)) && (value.max_deposit === '' || coins(value.max_deposit))) {
      messages.push({ type: msg.type, value: { caller: wallet.address, pkg_path: value.pkg_path, func: value.func, args: value.args, send: value.send, max_deposit: value.max_deposit } });
    } else return;
  }
  return { id: artifact.id, chain_id: wallet.chainId, from_address: wallet.address, expires_at, messages };
}

export async function requestProposal(wallet: AdenaProvider, session: { checkWallet(): Promise<void> }, proposal: Proposal) {
  await session.checkWallet();
  if (proposal.expires_at <= Date.now()) throw new Error('Transaction proposal expired. Ask for a new proposal.');
  return wallet.DoContract({ messages: proposal.messages, gasFee: 1, gasWanted: 3_000_000 });
}

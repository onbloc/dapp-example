import { label, record, toolArtifact, unsigned, zonedTime } from './artifact';

type BankMessage = { type: '/bank.MsgSend'; value: { from_address: string; to_address: string; amount: string } };
type CallMessage = { type: '/vm.m_call'; value: { caller: string; pkg_path: string; func: string; args: string[] | null; send: string; max_deposit: string } };
export type Proposal = {
  id: string;
  chain_id: string;
  from_address: string;
  expires_at: number;
  messages: (BankMessage | CallMessage)[];
  /** The service simulated exactly these messages. Absent when it could not, which does not make the proposal wrong. */
  verification?: { checkedAt: number; blockHeight: number };
  /** An estimate in base units. The guaranteed minimum is in the messages. */
  estimatedOutput?: { token: string; amount: string; decimals: number };
};

const SCHEMA_VERSION = 1;
const onlyKeys = (value: Record<string, unknown>, ...keys: string[]) => Object.keys(value).every(key => keys.includes(key));
const address = (value: unknown): value is string => typeof value === 'string' && /^g1[023456789acdefghjklmnpqrstuvwxyz]{38}$/.test(value);
const coins = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d*[a-z/][a-z0-9_.:/-]{2,273}(?:,[1-9]\d*[a-z/][a-z0-9_.:/-]{2,273})*$/.test(value);

// Display only: a malformed field is left out and never blocks the proposal.
function readVerification(raw: unknown): Proposal['verification'] {
  const { status, checked_at, block_height } = record(raw) ?? {};
  const checkedAt = zonedTime(checked_at);
  if (status !== 'simulated' || checkedAt === undefined || !Number.isSafeInteger(block_height)) return;
  return { checkedAt, blockHeight: block_height as number };
}

function readEstimatedOutput(raw: unknown): Proposal['estimatedOutput'] {
  const { token, amount, decimals } = record(raw) ?? {};
  if (!label(token) || !unsigned(amount) || !Number.isInteger(decimals) || (decimals as number) < 0 || (decimals as number) > 30) return;
  return { token, amount, decimals: decimals as number };
}

// Unknown top-level fields are ignored, but anything unknown inside the messages would be signed unseen.
export function readProposal(message: unknown, wallet: { address: string; chainId: string }): Proposal | undefined {
  const artifact = toolArtifact(message);
  if (artifact?.kind !== 'unsigned_transaction' || (artifact.schema_version !== undefined && artifact.schema_version !== SCHEMA_VERSION) ||
      typeof artifact.id !== 'string' || !artifact.id ||
      artifact.chain_id !== wallet.chainId || artifact.from_address !== wallet.address ||
      typeof artifact.expires_at !== 'string' || !Array.isArray(artifact.messages) || !artifact.messages.length) return;
  const expires_at = Date.parse(artifact.expires_at);
  if (!(expires_at > Date.now())) return;
  const messages: Proposal['messages'] = [];
  for (const raw of artifact.messages as unknown[]) {
    const msg = record(raw);
    const value = record(msg?.value);
    if (!msg || !value || !onlyKeys(msg, 'type', 'value')) return;
    if (msg.type === '/bank.MsgSend' && onlyKeys(value, 'from_address', 'to_address', 'amount') && value.from_address === wallet.address && address(value.to_address) && coins(value.amount)) {
      messages.push({ type: msg.type, value: { from_address: wallet.address, to_address: value.to_address, amount: value.amount } });
    } else if (msg.type === '/vm.m_call' && onlyKeys(value, 'caller', 'pkg_path', 'func', 'args', 'send', 'max_deposit') && value.caller === wallet.address &&
        typeof value.pkg_path === 'string' && value.pkg_path.startsWith('gno.land/r/') &&
        typeof value.func === 'string' && value.func.length > 0 &&
        (value.args === null || (Array.isArray(value.args) && value.args.every((arg: unknown) => typeof arg === 'string'))) &&
        (value.send === '' || coins(value.send)) && (value.max_deposit === '' || coins(value.max_deposit))) {
      messages.push({ type: msg.type, value: { caller: wallet.address, pkg_path: value.pkg_path, func: value.func, args: value.args, send: value.send, max_deposit: value.max_deposit } });
    } else return;
  }
  return { id: artifact.id, chain_id: wallet.chainId, from_address: wallet.address, expires_at, messages,
    verification: readVerification(artifact.verification), estimatedOutput: readEstimatedOutput(artifact.estimated_output) };
}

export async function requestProposal(wallet: AdenaProvider, session: { checkWallet(): Promise<void> }, proposal: Proposal) {
  await session.checkWallet();
  if (proposal.expires_at <= Date.now()) throw new Error('Transaction proposal expired. Ask for a new proposal.');
  return wallet.DoContract({ messages: proposal.messages, gasFee: 1, gasWanted: 3_000_000 });
}

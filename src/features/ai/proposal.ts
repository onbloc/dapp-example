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

/** The proposal of a tool message, also one that has expired: `requestProposal` refuses to hand that over. */
export const readProposal = (message: unknown, wallet: { address: string; chainId: string }): Proposal | undefined =>
  readProposalArtifact(toolArtifact(message), wallet);

// Unknown top-level fields are ignored, but anything unknown inside the messages would be signed unseen.
function readProposalArtifact(artifact: Record<string, unknown> | undefined, wallet: { address: string; chainId: string }): Proposal | undefined {
  if (artifact?.kind !== 'unsigned_transaction' || (artifact.schema_version !== undefined && artifact.schema_version !== SCHEMA_VERSION) ||
      typeof artifact.id !== 'string' || !artifact.id ||
      artifact.chain_id !== wallet.chainId || artifact.from_address !== wallet.address ||
      typeof artifact.expires_at !== 'string' || !Array.isArray(artifact.messages) || !artifact.messages.length) return;
  const expires_at = Date.parse(artifact.expires_at);
  if (Number.isNaN(expires_at)) return;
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

export type Renewal =
  | { status: 'renewed'; proposal: Proposal }
  /** Its terms may have changed, or the service does not know it any more. */
  | { status: 'new_proposal_required' }
  /** Its transaction was already reported as confirmed or failed. */
  | { status: 'finished' }
  /** The same messages would fail now. */
  | { status: 'refused' };

const MAX_LIFETIME_MS = 60 * 60 * 1_000;

/** Reads the answer to a renewal. Only the expiry and what is shown beside it may differ from the expired proposal. */
export function readRenewal(body: unknown, expired: Proposal): Renewal {
  const { status, proposal: artifact } = record(body) ?? {};
  switch (status) {
    case 'new_proposal_required':
    case 'finished':
    case 'refused':
      return { status };
    // `not_expired`: it was renewed before, but that answer never arrived.
    case 'not_expired':
    case 'renewed': {
      const proposal = readProposalArtifact(record(artifact), { address: expired.from_address, chainId: expired.chain_id });
      const left = proposal ? proposal.expires_at - Date.now() : 0;
      if (proposal?.id === expired.id && JSON.stringify(proposal.messages) === JSON.stringify(expired.messages) && left > 0 && left <= MAX_LIFETIME_MS) {
        return { status: 'renewed', proposal };
      }
    }
  }
  throw new Error('The AI service sent an invalid renewal.');
}

/**
 * Where to draw proposals, by message index. Those of the newest turn are offered unless `offer` is false.
 * A renewed one replaces the expired one of its message. Those handed to the wallet stay at their message even after they expire; `unplaced` are those whose
 * message is gone, because what happened to a transaction must stay visible.
 */
export function placeProposals(messages: unknown[], wallet: { address: string; chainId: string }, handedOver: Record<string, Proposal>, offer: boolean, renewed: Record<string, Proposal> = {}) {
  const newestTurn = messages.map(message => record(message)?.type).lastIndexOf('human');
  const placed = new Map<number, Proposal>();
  const seen = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index--) {
    const id = toolArtifact(messages[index])?.id;
    if (typeof id !== 'string' || seen.has(id)) continue;
    const proposal = Object.hasOwn(handedOver, id) ? handedOver[id]
      : offer && newestTurn !== -1 && index > newestTurn
        ? Object.hasOwn(renewed, id) ? renewed[id] : readProposal(messages[index], wallet) : undefined;
    if (!proposal) continue;
    seen.add(id);
    placed.set(index, proposal);
  }
  return { placed, unplaced: Object.values(handedOver).filter(({ id }) => !seen.has(id)) };
}

export async function requestProposal(wallet: AdenaProvider, session: { checkWallet(): Promise<void> }, proposal: Proposal): Promise<AdenaResponse> {
  await session.checkWallet();
  if (proposal.expires_at <= Date.now()) throw new Error('Transaction proposal expired. Check it again.');
  try {
    return await wallet.DoContract({ messages: proposal.messages, gasFee: 1, gasWanted: 3_000_000 });
  } catch (cause) {
    // The request reached the wallet, so a lost answer says nothing about the transaction.
    return { code: 0, status: 'failure', type: 'UNEXPECTED_ERROR', message: cause instanceof Error ? cause.message : '', data: null };
  }
}

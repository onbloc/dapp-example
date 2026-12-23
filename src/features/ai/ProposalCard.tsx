import { Badge } from '@/ui/Badge';
import { Button } from '@/ui/Button';

import { formatUnits } from './artifact';
import type { Proposal } from './proposal';

export const proposalTitle = (proposal: Proposal) =>
  proposal.messages.length > 1 ? `${proposal.messages.length} actions` : proposal.messages[0].type === '/bank.MsgSend' ? 'Send funds' : 'Contract call';

interface ProposalCardProps {
  proposal: Proposal;
  /** What happened after it was handed to the wallet. It cannot be reviewed again. */
  status?: string;
  busy: boolean;
  onReview(): void;
}

export function ProposalCard({ proposal, status, busy, onReview }: ProposalCardProps) {
  return <section className="ai-proposal" aria-label="Unsigned transaction">
    <header className="ai-proposal-header">
      <div>
        <p>Transaction proposal</p>
        <h3>{proposalTitle(proposal)}</h3>
      </div>
      <span className="ai-proposal-tags">
        {proposal.verification && <Badge tone="success">Simulated</Badge>}
        <span className="ai-proposal-network">{proposal.chain_id}</span>
      </span>
    </header>
    <dl className="ai-proposal-fields ai-proposal-sender">
      <dt>From</dt><dd><code>{proposal.from_address}</code></dd>
      {proposal.estimatedOutput && <><dt>Estimated</dt><dd>
        {formatUnits(proposal.estimatedOutput.amount, proposal.estimatedOutput.decimals)} <code>{proposal.estimatedOutput.token}</code>
      </dd></>}
      <dt>Simulation</dt><dd>{proposal.verification
        ? `Passed near block ${proposal.verification.blockHeight} at ${new Date(proposal.verification.checkedAt).toLocaleTimeString()}. The result can still change.`
        : 'Not available. Check the details in your wallet.'}</dd>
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
      {status ? <p role="status">{status}</p> : <>
        <p>Not signed. Review in your wallet before submitting.</p>
        <Button size="sm" variant="primary" disabled={busy} onClick={onReview}>Review in Adena</Button>
      </>}
    </footer>
  </section>;
}

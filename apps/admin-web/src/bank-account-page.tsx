import {
  describeApiError,
  type BankAccountChangeDto,
  type BankAccountDetailsDto,
  type BankAccountReviewInput,
} from '@ipoint/api-client';
import {
  Alert,
  Badge,
  Button,
  Card,
  FormField,
  Input,
  PageHeader,
  Textarea,
} from '@ipoint/ui';
import { useCallback, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { useAccessRights } from './access-change.js';
import { adminBankAccountApi } from './admin-api.js';
import { useAdminSession } from './admin-session.js';
import {
  bankAccountPermissions,
  describeBankAccountError,
  mcpExample,
  validAccountNumber,
  validBankAccountInput,
  validMcpRate,
} from './bank-account-model.js';
import { formatMerchantTimestamp } from './merchant-model.js';
import { useLoaded } from './use-loaded.js';
import {
  useVerifiedAction,
  VerifiedActionStatus,
  type VerifiedActionRequest,
} from './verified-action.js';

const PAGE_SIZE = 100;

/**
 * The bank account that receives merchant MCP top-ups (D-100). One person asks
 * for a change and another approves it. Account details stay in memory: they
 * are never logged, stored in the browser or put in the address.
 */
export function BankAccountPage() {
  const { marketId } = useParams<{ marketId: string }>();
  return marketId ? <BankAccount key={marketId} marketId={marketId} /> : null;
}

function BankAccount({ marketId }: { marketId: string }) {
  const [page, setPage] = useState(0);
  const { data, error, reload } = useLoaded(
    useCallback(
      () => adminBankAccountApi.getBankAccount(marketId, page * PAGE_SIZE),
      [marketId, page],
    ),
  );
  const market = useAdminSession().bootstrap?.currentMarket;
  const rights = useAccessRights();
  const action = useVerifiedAction(describeBankAccountError, reload);
  const busy = action.pending !== null;

  /** A refusal can mean that somebody else acted, so load again as well. */
  const start = (request: VerifiedActionRequest) =>
    action.start({
      ...request,
      run: async (token, key) => {
        try {
          await request.run(token, key);
        } catch (failure) {
          reload();
          throw failure;
        }
      },
    });

  return (
    <section className="commerce-queue">
      <PageHeader
        title="MCP receiving bank account"
        description="Merchants transfer money to this account to top up MCP. One person asks for a change and a different person approves it."
        actions={
          <Button
            variant="secondary"
            onClick={() => {
              // An old result must not stand above a newer change.
              if (!busy) action.cancel();
              reload();
            }}
          >
            Refresh
          </Button>
        }
      />
      {rights.desktop ? null : (
        <Alert tone="info" title="View only">
          Changing the bank account needs the Admin website on a computer.
        </Alert>
      )}
      <VerifiedActionStatus action={action} title="Receiving bank account" />
      {error ? (
        <Alert tone="error">{describeApiError(error).detail}</Alert>
      ) : null}
      {!data && !error ? <p role="status">Loading the bank account…</p> : null}
      {data ? (
        <>
          <Card className="commerce-queue-card">
            <h2>Merchants see now</h2>
            {data.current ? (
              <AccountDetails account={data.current} />
            ) : (
              <p>
                There is no bank account yet, so merchants cannot top up MCP by
                bank transfer.
              </p>
            )}
          </Card>
          {data.pending ? (
            <PendingChange
              key={data.pending.id}
              change={data.pending}
              current={data.current}
              own={data.pending.requested_by.id === rights.ownId}
              canReview={rights.can(bankAccountPermissions.review)}
              busy={busy}
              onReview={(input) => {
                const { id, account } = data.pending!;
                const approve = input.decision === 'APPROVE';
                start({
                  check: {
                    action_class: bankAccountPermissions.review,
                    market_id: marketId,
                    target: id,
                  },
                  summary: approve
                    ? `Approve ${account.bank_name}, account ${account.account_number}. Merchants use it at once.`
                    : `Reject ${account.bank_name}, account ${account.account_number}. Merchants keep what they see now.`,
                  success: approve
                    ? 'The change was approved. Merchants see the new account now.'
                    : 'The change was rejected. What merchants see is unchanged.',
                  run: (token) =>
                    adminBankAccountApi.reviewBankAccount(
                      marketId,
                      id,
                      input,
                      token,
                    ),
                });
              }}
            />
          ) : rights.can(bankAccountPermissions.propose) && market ? (
            <ChangeForm
              currency={market.currencyCode}
              busy={busy}
              onSend={(account, reason) =>
                start({
                  check: {
                    action_class: bankAccountPermissions.propose,
                    market_id: marketId,
                  },
                  summary: `Ask to use ${account.bank_name}, ${account.account_name}, account ${account.account_number}. ${mcpExample(account.currency, account.mcp_per_currency_unit)}.`,
                  success:
                    'The change was sent. Merchants see it after another person approves it.',
                  run: (stepUpToken, idempotencyKey) =>
                    adminBankAccountApi.proposeBankAccount(
                      marketId,
                      { ...account, reason },
                      { stepUpToken, idempotencyKey },
                    ),
                })
              }
            />
          ) : null}
          <h2>Earlier changes</h2>
          {data.history.length ? (
            data.history.map((change) => (
              <Card key={change.id} className="commerce-queue-card">
                <h3>
                  {change.account.bank_name}{' '}
                  <Badge
                    tone={change.status === 'APPROVED' ? 'success' : 'info'}
                  >
                    {change.status === 'APPROVED' ? 'Approved' : 'Rejected'}
                  </Badge>{' '}
                  {change.in_use ? <Badge tone="success">In use</Badge> : null}
                </h3>
                <AccountDetails account={change.account} />
                <People change={change} />
              </Card>
            ))
          ) : (
            <Card>No change has been decided yet.</Card>
          )}
          {page > 0 || data.history_total > PAGE_SIZE ? (
            <nav
              aria-label="Earlier changes pages"
              className="commerce-queue-actions"
            >
              <Button
                size="sm"
                variant="secondary"
                disabled={!page}
                onClick={() => setPage((value) => value - 1)}
              >
                Previous page
              </Button>
              <span>Page {page + 1}</span>
              <Button
                size="sm"
                variant="secondary"
                disabled={(page + 1) * PAGE_SIZE >= data.history_total}
                onClick={() => setPage((value) => value + 1)}
              >
                Next page
              </Button>
            </nav>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

/** Label, the text to compare, and how it is shown. */
function rows(
  account: BankAccountDetailsDto,
): Array<[label: string, text: string, shown?: ReactNode]> {
  const { currency, mcp_per_currency_unit: rate } = account;
  return [
    ['Bank', account.bank_name],
    ['Account name', account.account_name],
    [
      'Account number',
      account.account_number,
      <code key="number" className="admin-account-number">
        {account.account_number}
      </code>,
    ],
    ['Currency', currency],
    [`MCP for 1 ${currency}`, rate, `${rate} (${mcpExample(currency, rate)})`],
  ];
}

function AccountDetails({ account }: { account: BankAccountDetailsDto }) {
  return (
    <dl className="admin-merchant-definition admin-bank-account">
      {rows(account).map(([label, text, shown]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{shown ?? text}</dd>
        </div>
      ))}
    </dl>
  );
}

function People({ change }: { change: BankAccountChangeDto }) {
  return (
    <>
      <p>
        Asked by {change.requested_by.name} on{' '}
        {formatMerchantTimestamp(change.requested_at)}. Reason: {change.reason}
      </p>
      {change.reviewed_by && change.reviewed_at ? (
        <p>
          {change.status === 'APPROVED' ? 'Approved' : 'Rejected'} by{' '}
          {change.reviewed_by.name} on{' '}
          {formatMerchantTimestamp(change.reviewed_at)}. Reason:{' '}
          {change.review_reason}
        </p>
      ) : null}
    </>
  );
}

function PendingChange({
  change,
  current,
  own,
  canReview,
  busy,
  onReview,
}: {
  change: BankAccountChangeDto;
  current: BankAccountDetailsDto | null;
  own: boolean;
  canReview: boolean;
  busy: boolean;
  onReview: (input: BankAccountReviewInput) => void;
}) {
  const [reason, setReason] = useState('');
  const now = current ? rows(current) : null;
  const ready = !busy && reason.trim().length > 0;
  return (
    <Card className="commerce-queue-card">
      <h2 id="pending-account">Waiting for approval</h2>
      <People change={change} />
      <table className="admin-compare" aria-labelledby="pending-account">
        <thead>
          <tr>
            <th scope="col">Detail</th>
            <th scope="col">Merchants see now</th>
            <th scope="col">New</th>
          </tr>
        </thead>
        <tbody>
          {rows(change.account).map(([label, text, shown], index) => {
            const before = now?.[index];
            return (
              <tr key={label}>
                <th scope="row">{label}</th>
                <td>{before ? (before[2] ?? before[1]) : 'None'}</td>
                <td>
                  {shown ?? text}{' '}
                  {before && before[1] !== text ? (
                    <Badge tone="warning">Changed</Badge>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {own ? (
        <Alert tone="info" title="Another person must decide">
          You asked for this change, so you cannot approve or reject it. It
          cannot be edited or withdrawn. If something is wrong, ask the other
          person to reject it, then send a new one.
        </Alert>
      ) : canReview ? (
        <>
          <p>
            Compare every character of the account number with the bank&apos;s
            own document before you approve.
          </p>
          <FormField
            label="Reason for your decision"
            hint="Needed to approve or reject."
            htmlFor="review-reason"
          >
            <Textarea
              id="review-reason"
              maxLength={500}
              disabled={busy}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
          <div className="commerce-queue-actions">
            <Button
              disabled={!ready}
              onClick={() =>
                onReview({ decision: 'APPROVE', reason: reason.trim() })
              }
            >
              Approve account
            </Button>
            <Button
              variant="secondary"
              disabled={!ready}
              onClick={() =>
                onReview({ decision: 'REJECT', reason: reason.trim() })
              }
            >
              Reject account
            </Button>
          </div>
        </>
      ) : (
        <p>A finance approver decides on this change on a computer.</p>
      )}
    </Card>
  );
}

const nothing = {
  bank_name: '',
  account_name: '',
  account_number: '',
  repeated: '',
  mcp_per_currency_unit: '',
  reason: '',
};

function ChangeForm({
  currency,
  busy,
  onSend,
}: {
  currency: string;
  busy: boolean;
  onSend: (account: BankAccountDetailsDto, reason: string) => void;
}) {
  const [input, setInput] = useState(nothing);
  const text = (name: keyof typeof nothing) => input[name].trim();
  const number = text('account_number');
  const repeated = text('repeated');
  const rate = text('mcp_per_currency_unit');
  const account = {
    currency,
    bank_name: text('bank_name'),
    account_name: text('account_name'),
    account_number: number,
    mcp_per_currency_unit: rate,
  };
  const ready =
    number === repeated &&
    validBankAccountInput({ ...account, reason: text('reason') });
  /** The properties every field shares. */
  const field = (name: keyof typeof nothing) => ({
    id: `account-${name}`,
    autoComplete: 'off',
    disabled: busy,
    value: input[name],
    onChange: (event: { target: { value: string } }) =>
      setInput((before) => ({ ...before, [name]: event.target.value })),
  });

  return (
    <Card>
      <h2>Ask for a change</h2>
      <p>
        Merchants keep the current account until another person approves the new
        one. After sending, the change cannot be edited or withdrawn.
      </p>
      <form
        className="admin-reward-form"
        aria-label="Ask for a change"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready && !busy) onSend(account, text('reason'));
        }}
      >
        <FormField label="Bank" htmlFor="account-bank_name">
          <Input {...field('bank_name')} maxLength={150} />
        </FormField>
        <FormField label="Account name" htmlFor="account-account_name">
          <Input {...field('account_name')} maxLength={150} />
        </FormField>
        <FormField
          label="Account number"
          hint="5 to 34 letters or digits. Single spaces or hyphens between them are allowed."
          error={
            number.length >= 5 && !validAccountNumber(number)
              ? 'Use 5 to 34 letters or digits, with single spaces or hyphens between them.'
              : undefined
          }
          htmlFor="account-account_number"
        >
          <Input {...field('account_number')} maxLength={70} />
        </FormField>
        <FormField
          label="Account number again"
          hint="Type it again in the same way. Do not copy it from above."
          error={
            repeated && !number.startsWith(repeated)
              ? 'The two account numbers are different.'
              : undefined
          }
          htmlFor="account-repeated"
        >
          <Input {...field('repeated')} maxLength={70} />
        </FormField>
        <FormField
          label={`MCP for 1 ${currency}`}
          hint={
            validMcpRate(rate)
              ? `${mcpExample(currency, rate)}.`
              : 'Above 0, up to 1000000, with at most 10 decimal places.'
          }
          error={
            rate && !validMcpRate(rate)
              ? 'Enter a number above 0, up to 1000000, with at most 10 decimal places.'
              : undefined
          }
          htmlFor="account-mcp_per_currency_unit"
        >
          <Input {...field('mcp_per_currency_unit')} inputMode="decimal" />
        </FormField>
        <FormField label="Reason for the change" htmlFor="account-reason">
          <Textarea {...field('reason')} maxLength={500} />
        </FormField>
        <div>
          <Button type="submit" disabled={busy || !ready}>
            Send for approval
          </Button>
        </div>
      </form>
    </Card>
  );
}

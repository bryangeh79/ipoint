import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Badge, Button, Card, PageHeader, Skeleton } from '@ipoint/ui';
import { QRCodeSVG } from 'qrcode.react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  UsersRound,
} from 'lucide-react';
import { describeApiError } from '@ipoint/api-client';
import { memberTeamApi } from '../api/client';
import { trimAmount } from '../utils/amount';
import { REFERRAL_QUERY_PARAM } from '../utils/url';

const LEDGER_PAGE_SIZE = 20;

const AGENT_STATUS_TONE: Record<
  string,
  'success' | 'warning' | 'error' | 'neutral'
> = {
  ACTIVE: 'success',
  PENDING_PAYMENT: 'warning',
  PAYMENT_CONFIRMED: 'warning',
  COURSE_PENDING: 'warning',
  COURSE_COMPLETED: 'warning',
  PENDING_APPROVAL: 'warning',
  SUSPENDED: 'error',
  REJECTED: 'error',
  DEACTIVATED: 'neutral',
  NOT_APPLIED: 'neutral',
};

const POSTING_STATUS = {
  EARNED: 'success',
  REVERSED: 'error',
  COMPENSATED: 'warning',
} as const;

const TEAM_METRICS = [
  ['g1Count', 'directReferrals'],
  ['g2Count', 'indirectReferrals'],
  ['g1Agents', 'g1Agents'],
  ['g2Agents', 'g2Agents'],
] as const;

const loadTree = () => memberTeamApi.referralTree();
const loadAgent = () => memberTeamApi.agentStatus();
const loadSummary = () => memberTeamApi.commissionSummary();
const loadLedger = (offset: number) =>
  memberTeamApi.commissionLedger({ limit: LEDGER_PAGE_SIZE, offset });

type TeamRead<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'error'; error: ReturnType<typeof describeApiError> };

function useTeamRead<T>(load: (offset: number) => Promise<T>, offset = 0) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<TeamRead<T>>({ status: 'loading' });

  useEffect(() => {
    let current = true;
    setResult({ status: 'loading' });
    void load(offset)
      .then((data) => {
        if (current) setResult({ status: 'ready', data });
      })
      .catch((error: unknown) => {
        if (current)
          setResult({ status: 'error', error: describeApiError(error) });
      });
    return () => {
      current = false;
    };
  }, [load, offset, attempt]);

  return { result, retry: () => setAttempt((count) => count + 1) };
}

function TeamLoadError({
  title,
  onRetry,
  children,
}: {
  title: string;
  onRetry: () => void;
  children?: string;
}) {
  const { t } = useTranslation();
  return (
    <Alert tone="warning" title={title}>
      {children ? <p>{children}</p> : null}
      <Button variant="secondary" size="sm" onClick={onRetry}>
        {t('common.retry')}
      </Button>
    </Alert>
  );
}

function CopyReferralValue({
  value,
  kind,
}: {
  value: string;
  kind: 'code' | 'link';
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const isLink = kind === 'link';
  const [feedback, setFeedback] = useState<'copied' | 'copyManually' | null>(
    null,
  );

  async function copyValue(button: HTMLButtonElement) {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(value);
        setFeedback('copied');
        return;
      }
    } catch {
      // The value is still selectable when clipboard permission is denied.
    }

    const input = inputRef.current;
    input?.focus();
    input?.select();
    try {
      if (input && document.execCommand('copy')) {
        input.setSelectionRange(0, 0);
        button.focus();
        setFeedback('copied');
        return;
      }
    } catch {
      // Keep the value selected for manual copy.
    }
    setFeedback('copyManually');
  }

  return (
    <div
      className={isLink ? 'ip-team-code ip-team-code--link' : 'ip-team-code'}
      data-testid={isLink ? undefined : 'team-referral-code'}
    >
      <div className="ip-team-code__bar">
        <input
          ref={inputRef}
          value={value}
          readOnly
          aria-label={t(isLink ? 'team.inviteLink' : 'team.referralCode')}
          spellCheck={false}
        />
        <Button
          variant="primary"
          size="sm"
          onClick={(event) => void copyValue(event.currentTarget)}
        >
          {feedback === 'copied' ? (
            <Check size={16} aria-hidden="true" />
          ) : (
            <Copy size={16} aria-hidden="true" />
          )}
          {t(isLink ? 'team.copyInviteLink' : 'team.copyCode')}
        </Button>
      </div>
      <span className="ip-team-code__feedback" role="status">
        {feedback === 'copied'
          ? t(isLink ? 'team.inviteLinkCopied' : 'team.copied')
          : feedback === 'copyManually'
            ? t(isLink ? 'team.copyInviteLinkManually' : 'team.copyManually')
            : null}
      </span>
    </div>
  );
}

function ReferralInvite({ code }: { code: string }) {
  const { t } = useTranslation();
  const url = new URL('/register', window.location.origin);
  url.searchParams.set(REFERRAL_QUERY_PARAM, code);
  const link = url.href;

  return (
    <div className="ip-team-invite">
      <h3>{t('team.inviteTitle')}</h3>
      <CopyReferralValue value={link} kind="link" />
      <figure className="ip-team-invite__qr">
        <QRCodeSVG
          value={link}
          size={192}
          level="M"
          marginSize={4}
          role="img"
          title={t('team.inviteQr')}
        />
        <figcaption>{t('team.inviteQrHint')}</figcaption>
      </figure>
    </div>
  );
}

export function TeamPage() {
  const { t, i18n } = useTranslation();
  const [offset, setOffset] = useState(0);
  const treeRead = useTeamRead(loadTree);
  const agentRead = useTeamRead(loadAgent);
  const summaryRead = useTeamRead(loadSummary);
  const ledgerRead = useTeamRead(loadLedger, offset);
  const tree = treeRead.result.status === 'ready' ? treeRead.result.data : null;
  const agent =
    agentRead.result.status === 'ready' ? agentRead.result.data : null;
  const summary =
    summaryRead.result.status === 'ready' ? summaryRead.result.data : null;
  const ledger =
    ledgerRead.result.status === 'ready' ? ledgerRead.result.data : null;
  const dateFormat = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  const countsFormat = new Intl.NumberFormat(i18n.language);

  return (
    <div className="ip-member-team">
      <PageHeader title={t('team.title')} />

      <Card className="ip-team-overview">
        <div className="ip-team-overview__hero">
          <UsersRound size={28} aria-hidden="true" />
          <h2>{t('team.overview')}</h2>
          <div
            className="ip-team-overview__status"
            data-testid="team-agent-status"
          >
            <span>{t('team.agentStatusTitle')}</span>
            {agentRead.result.status === 'ready' ? (
              <Badge
                tone={
                  AGENT_STATUS_TONE[agent?.status ?? 'NOT_APPLIED'] ?? 'neutral'
                }
              >
                {agent
                  ? t(`team.agentStatus.${agent.status}`, {
                      defaultValue: agent.status,
                    })
                  : t('team.notApplied')}
              </Badge>
            ) : null}
            {agentRead.result.status === 'loading' ? (
              <span role="status">{t('common.loading')}</span>
            ) : null}
            {agent?.market ? <span>{agent.market}</span> : null}
            {agent?.activationFee != null ? (
              <span>
                {t('team.activationFee')} · {agent.activationFeeCurrency}{' '}
                {trimAmount(agent.activationFee)}
              </span>
            ) : null}
            {agent?.activatedAt ? (
              <span>
                {t('team.activatedAt')} ·{' '}
                {dateFormat.format(new Date(agent.activatedAt))}
              </span>
            ) : null}
          </div>
        </div>
        <div className="ip-team-overview__body">
          {tree ? (
            <dl className="ip-team-metrics" data-testid="team-referral-counts">
              {TEAM_METRICS.map(([field, label]) => (
                <div key={field}>
                  <dt>{t(`team.${label}`)}</dt>
                  <dd>{countsFormat.format(tree.referrals[field])}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {treeRead.result.status === 'loading' ? (
            <div aria-label={t('common.loading')}>
              <Skeleton width="100%" height="6rem" />
            </div>
          ) : null}
          {treeRead.result.status === 'error' ? (
            <TeamLoadError
              title={t(
                treeRead.result.error.kind === 'market'
                  ? 'errors.marketAccess'
                  : 'team.loadError',
              )}
              onRetry={treeRead.retry}
            >
              {t(
                treeRead.result.error.kind === 'market'
                  ? 'errors.marketAccessDescription'
                  : 'team.referralUnavailable',
              )}
            </TeamLoadError>
          ) : null}
          {agentRead.result.status === 'error' ? (
            <TeamLoadError
              title={t('team.agentUnavailable')}
              onRetry={agentRead.retry}
            />
          ) : null}
          {agentRead.result.status === 'ready' && !agent ? (
            <p className="ip-text-sm ip-text-muted">
              {t('team.notAppliedDescription')}
            </p>
          ) : null}
        </div>
      </Card>

      {tree ? (
        <Card className="ip-team-section">
          <h2>{t('team.referralCode')}</h2>
          <CopyReferralValue
            key={tree.myCode}
            value={tree.myCode}
            kind="code"
          />
          <div className="ip-team-referrer">
            <span>{t('team.referrer')}</span>
            <strong>
              {tree.referrer?.maskedReference ?? t('team.noReferrer')}
            </strong>
            {tree.referrer?.isAgent ? (
              <Badge tone="brand">{t('team.agentBadge')}</Badge>
            ) : null}
          </div>
          <ReferralInvite key={`invite-${tree.myCode}`} code={tree.myCode} />
        </Card>
      ) : null}

      <Card className="ip-team-section">
        <h2>{t('team.commissionSummary')}</h2>
        {summaryRead.result.status === 'loading' ? (
          <div aria-label={t('common.loading')}>
            <Skeleton width="100%" height="3rem" />
          </div>
        ) : null}
        {summaryRead.result.status === 'error' ? (
          <TeamLoadError
            title={t('team.summaryUnavailable')}
            onRetry={summaryRead.retry}
          >
            {t('team.summaryUnavailableDescription')}
          </TeamLoadError>
        ) : null}
        {summary ? (
          <div data-testid="team-commission-summary">
            {summary.markets.length ? (
              <ul className="ip-team-records">
                {summary.markets.map((market) => (
                  <li key={`${market.market}:${market.currency}`}>
                    <div>
                      <strong>
                        {t('team.marketTotal', { market: market.market })}
                      </strong>
                      <small>
                        {t('team.entryCount', { count: market.entryCount })}
                      </small>
                    </div>
                    <strong>
                      {market.currency} {trimAmount(market.totalEarned)}
                    </strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="ip-text-sm ip-text-muted">
                {t('wallet.noEarnedCommission')}
              </p>
            )}
          </div>
        ) : null}
      </Card>

      <Card className="ip-team-section">
        <h2>{t('team.commissionLedger')}</h2>
        {ledgerRead.result.status === 'loading' ? (
          <div aria-label={t('common.loading')}>
            <Skeleton width="100%" height="3rem" />
          </div>
        ) : null}
        {ledgerRead.result.status === 'error' ? (
          <TeamLoadError
            title={t('wallet.ledgerLoadError')}
            onRetry={ledgerRead.retry}
          />
        ) : null}
        {ledger && !ledger.entries.length ? (
          <div className="ip-team-empty">
            <strong>{t('team.noCommission')}</strong>
            <p className="ip-text-sm ip-text-muted">
              {t('team.noCommissionDescription')}
            </p>
          </div>
        ) : null}
        {ledger && ledger.entries.length ? (
          <ul className="ip-team-records">
            {ledger.entries.map((entry) => (
              <li key={entry.id} data-testid="team-ledger-entry">
                <div>
                  <strong>
                    {t(`wallet.commissionEntryTypes.${entry.entryType}`, {
                      defaultValue: entry.sourceType,
                    })}
                  </strong>
                  <small>
                    {entry.publicReference} · {entry.market}
                  </small>
                  <small>
                    {dateFormat.format(new Date(entry.effectiveTime))}
                  </small>
                </div>
                <div className="ip-team-records__amount">
                  <strong>
                    {entry.currency} {trimAmount(entry.amount)}
                  </strong>
                  <Badge
                    tone={
                      POSTING_STATUS[
                        entry.postingStatus as keyof typeof POSTING_STATUS
                      ] ?? 'neutral'
                    }
                  >
                    {t(`team.postingStatus.${entry.postingStatus}`, {
                      defaultValue: entry.postingStatus,
                    })}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
        {ledger && ledger.total > ledger.limit ? (
          <div className="ip-team-pagination">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setOffset(Math.max(0, ledger.offset - ledger.limit))
              }
              disabled={ledger.offset === 0}
            >
              <ChevronLeft size={16} aria-hidden="true" />
              {t('team.previous')}
            </Button>
            <span className="ip-text-sm ip-text-muted">
              {t('team.pageOf', {
                page: Math.floor(ledger.offset / ledger.limit) + 1,
                total: Math.ceil(ledger.total / ledger.limit),
              })}
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setOffset(ledger.offset + ledger.limit)}
              disabled={ledger.offset + ledger.limit >= ledger.total}
            >
              {t('team.next')}
              <ChevronRight size={16} aria-hidden="true" />
            </Button>
          </div>
        ) : null}
      </Card>
    </div>
  );
}

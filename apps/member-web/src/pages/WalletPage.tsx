import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Badge,
  Button,
  Card,
  FormField,
  PageHeader,
  Select,
  Skeleton,
} from '@ipoint/ui';
import {
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Coins,
  Gift,
  Receipt,
  Wallet,
} from 'lucide-react';
import {
  describeApiError,
  type MemberCommissionLedgerPageDto,
  type MemberWalletEntriesPageDto,
} from '@ipoint/api-client';
import {
  apiClient,
  memberRewardApi,
  memberTeamApi,
  memberWalletApi,
} from '../api/client';
import { formatGroupedAmount, trimAmount } from '../utils/amount';
import { WalletPurchaseRewards } from './WalletPurchaseRewards';

interface WalletMarket {
  id: string;
  code: string;
  name: string;
  isEnabled: boolean;
}

interface WalletMarketResponse {
  currentMarket: WalletMarket;
  enabledMarkets: WalletMarket[];
}

type LedgerKind = 'ipoint' | 'commission';
type LedgerPage =
  | { kind: 'ipoint'; data: MemberWalletEntriesPageDto }
  | { kind: 'commission'; data: MemberCommissionLedgerPageDto };
type ReadState<T> =
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; error: unknown };

const PAGE_SIZE = 20;
const REWARD_PAGE_SIZE = 5;

// Ignore responses for the previous market, page or retry.
function useWalletRead<T>(
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true,
) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: typeof load;
    attempt: number;
    state: ReadState<T>;
  }>();

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const finish = (state: ReadState<T>) => {
      if (!controller.signal.aborted) setResult({ load, attempt, state });
    };
    void load(controller.signal).then(
      (data) => finish({ status: 'success', data }),
      (error: unknown) => finish({ status: 'error', error }),
    );
    return () => controller.abort();
  }, [load, attempt, enabled]);

  const state: ReadState<T> =
    enabled && result?.load === load && result.attempt === attempt
      ? result.state
      : { status: 'loading' };
  return { state, retry: () => setAttempt((value) => value + 1) };
}

async function loadMarkets(signal: AbortSignal) {
  return (
    await apiClient.get<WalletMarketResponse>('/members/me/market', { signal })
  ).data;
}

async function loadPointWallets() {
  return memberWalletApi.listWallets();
}

async function loadCommissionSummary() {
  return memberTeamApi.commissionSummary();
}

export function WalletPage() {
  const { t, i18n } = useTranslation();
  const marketRead = useWalletRead(loadMarkets);
  const pointRead = useWalletRead(loadPointWallets);
  const [viewMarketId, setViewMarketId] = useState('');
  const [selectedLedgerKind, setLedgerKind] = useState<LedgerKind>('ipoint');
  const [offset, setOffset] = useState(0);
  const [rewardPage, setRewardPage] = useState(1);
  const historyHeading = useRef<HTMLHeadingElement>(null);

  const marketData =
    marketRead.state.status === 'success' ? marketRead.state.data : null;
  const currentMarket = marketData?.currentMarket;
  const markets =
    marketData?.enabledMarkets.filter(
      (market) => market.isEnabled && market.id !== currentMarket?.id,
    ) ?? [];
  const market =
    markets.find((entry) => entry.id === viewMarketId) ?? currentMarket;
  const marketCode = market?.code;
  const marketId = market?.id;
  const loadAgentStatus = useCallback(
    () =>
      marketCode
        ? memberTeamApi.agentStatus(marketCode)
        : Promise.resolve(null),
    [marketCode],
  );
  const agentRead = useWalletRead(loadAgentStatus, Boolean(marketCode));
  const showCommission =
    agentRead.state.status === 'success' &&
    agentRead.state.data?.status === 'ACTIVE' &&
    agentRead.state.data.market === marketCode;
  const commissionRead = useWalletRead(loadCommissionSummary, showCommission);
  const ledgerKind = showCommission ? selectedLedgerKind : 'ipoint';
  const loadPurchaseRewards = useCallback(
    (signal: AbortSignal) => {
      if (!marketId)
        throw new Error('Purchase rewards require a selected market');
      return memberRewardApi.purchases(
        { marketId, page: rewardPage, pageSize: REWARD_PAGE_SIZE },
        signal,
      );
    },
    [marketId, rewardPage],
  );
  const purchaseRead = useWalletRead(loadPurchaseRewards, Boolean(marketId));
  const purchaseRewards =
    purchaseRead.state.status === 'success' ? purchaseRead.state.data : null;
  const nextCredit = purchaseRewards?.nextCredit;
  const trustedNextCredit =
    purchaseRewards?.awaitingEstimate === false &&
    nextCredit &&
    typeof nextCredit.amount === 'string' &&
    /^\d+(?:\.\d+)?$/u.test(nextCredit.amount) &&
    trimAmount(nextCredit.amount) !== '0' &&
    /^\d{4}-\d{2}-\d{2}$/u.test(nextCredit.businessDate)
      ? nextCredit
      : null;
  const pointWallet =
    market && pointRead.state.status === 'success'
      ? pointRead.state.data.find((wallet) => wallet.marketId === market.id)
      : undefined;
  const pointWalletId = pointWallet?.id;
  const earnedByCurrency =
    marketCode && commissionRead.state.status === 'success'
      ? commissionRead.state.data.markets.filter(
          (entry) => entry.market === marketCode,
        )
      : [];

  const loadLedger = useCallback(async (): Promise<LedgerPage> => {
    const query = { limit: PAGE_SIZE, offset };
    if (ledgerKind === 'commission' && marketCode) {
      return {
        kind: 'commission',
        data: await memberTeamApi.commissionLedger({
          ...query,
          market: marketCode,
        }),
      };
    }
    if (ledgerKind === 'ipoint' && pointWalletId) {
      return {
        kind: 'ipoint',
        data: await memberWalletApi.walletEntries(pointWalletId, query),
      };
    }
    throw new Error('Wallet ledger requires a verified market or wallet');
  }, [ledgerKind, marketCode, pointWalletId, offset]);

  const canReadLedger =
    ledgerKind === 'commission' ? Boolean(marketCode) : Boolean(pointWalletId);
  const ledgerRead = useWalletRead(loadLedger, canReadLedger);
  const ledger =
    ledgerRead.state.status === 'success' ? ledgerRead.state.data : null;
  const formatDate = (value: string) =>
    new Date(value).toLocaleString(i18n.language);

  const showLedger = (kind: LedgerKind, focusHistory = false) => {
    if (kind !== ledgerKind) {
      setLedgerKind(kind);
      setOffset(0);
    }
    if (focusHistory) historyHeading.current?.focus();
  };

  const marketDenied = [marketRead.state, pointRead.state].some(
    (state) =>
      state.status === 'error' &&
      describeApiError(state.error).kind === 'market',
  );

  return (
    <div className="ip-member-wallet">
      <PageHeader title={t('wallet.title')} />

      {marketDenied && (
        <Alert tone="warning" title={t('errors.marketAccess')}>
          <p>{t('errors.marketAccessDescription')}</p>
          <Link
            className="ip-button ip-button--secondary ip-button--sm"
            to="/market"
          >
            {t('errors.selectMarket')}
          </Link>
        </Alert>
      )}
      {marketRead.state.status === 'loading' && (
        <div
          className="ip-member-wallet__loading"
          role="status"
          aria-label={t('common.loading')}
        >
          <Skeleton width="100%" height="150px" />
          <Skeleton width="100%" height="150px" />
        </div>
      )}
      {marketRead.state.status === 'error' && (
        <Alert tone="error" title={t('wallet.marketLoadError')}>
          <Button variant="secondary" size="sm" onClick={marketRead.retry}>
            {t('common.retry')}
          </Button>
        </Alert>
      )}

      {market && currentMarket && (
        <>
          <div className="ip-member-wallet__market">
            {markets.length > 0 ? (
              <FormField
                label={t('wallet.viewingMarket')}
                htmlFor="wallet-market"
              >
                <Select
                  id="wallet-market"
                  value={market.id}
                  onChange={(event) => {
                    setViewMarketId(event.target.value);
                    setLedgerKind('ipoint');
                    setOffset(0);
                    setRewardPage(1);
                  }}
                >
                  {[currentMarket, ...markets].map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name} ({entry.code})
                    </option>
                  ))}
                </Select>
              </FormField>
            ) : (
              <span>
                <span>{t('wallet.marketLabel')}</span>{' '}
                <strong>
                  {market.name} ({market.code})
                </strong>
              </span>
            )}
          </div>

          <div
            className={
              showCommission
                ? 'ip-member-wallet__cards ip-member-wallet__cards--with-commission'
                : 'ip-member-wallet__cards'
            }
          >
            <Card
              className="ip-member-wallet-card ip-member-wallet-card--points"
              data-testid="wallet-balance-card"
            >
              <div className="ip-member-wallet-card__hero">
                <h2>
                  <Wallet size={19} aria-hidden="true" />
                  {t('wallet.ipointWallet')}
                </h2>
                {pointRead.state.status === 'loading' && (
                  <div role="status" aria-label={t('common.loading')}>
                    <Skeleton width="55%" height="48px" />
                  </div>
                )}
                {pointRead.state.status === 'success' &&
                  (pointWallet ? (
                    <div className="ip-member-wallet-card__balance">
                      <span>{t('wallet.availablePoints')}</span>
                      <strong>
                        {trimAmount(pointWallet.availableBalance)}{' '}
                        <small>iPoint</small>
                      </strong>
                    </div>
                  ) : (
                    <p>{t('wallet.noWallet')}</p>
                  ))}
                {pointRead.state.status === 'error' && (
                  <p role="alert">{t('wallet.loadError')}</p>
                )}
              </div>
              <div className="ip-member-wallet-card__body">
                {pointWallet && (
                  <dl className="ip-member-wallet-card__metrics">
                    <div>
                      <dt>{t('wallet.pendingBalance')}</dt>
                      <dd>{trimAmount(pointWallet.pendingBalance)}</dd>
                    </div>
                    <div>
                      <dt>{t('wallet.reversedBalance')}</dt>
                      <dd>{trimAmount(pointWallet.reversedBalance)}</dd>
                    </div>
                  </dl>
                )}
                <div
                  className="ip-wallet-reward-estimate"
                  data-testid="wallet-reward-estimate"
                >
                  {purchaseRead.state.status === 'loading' && (
                    <div
                      role="status"
                      aria-label={t('wallet.rewardEstimateLoading')}
                    >
                      <Skeleton width="65%" height="24px" />
                    </div>
                  )}
                  {purchaseRewards && (
                    <dl>
                      <div className="ip-wallet-reward-estimate__row">
                        <dt>{t('wallet.nextReward')}</dt>
                        {trustedNextCredit ? (
                          <dd>
                            <time dateTime={trustedNextCredit.businessDate}>
                              {trustedNextCredit.businessDate}
                            </time>
                            <strong>
                              {formatGroupedAmount(trustedNextCredit.amount)}{' '}
                              iPoint
                            </strong>
                          </dd>
                        ) : (
                          <dd>
                            {t(
                              purchaseRewards.awaitingEstimate === false &&
                                nextCredit === null
                                ? 'wallet.noUpcomingReward'
                                : 'wallet.rewardEstimateUnavailable',
                            )}
                          </dd>
                        )}
                      </div>
                    </dl>
                  )}
                  {purchaseRead.state.status === 'error' && (
                    <dl className="ip-wallet-reward-estimate__row">
                      <dt>{t('wallet.nextReward')}</dt>
                      <dd>{t('wallet.rewardEstimateUnavailable')}</dd>
                    </dl>
                  )}
                  <div className="ip-wallet-reward-estimate__footer">
                    <a href="#wallet-purchase-rewards">
                      {t('wallet.viewPurchaseRewards')}
                    </a>
                  </div>
                </div>
                <div className="ip-member-wallet-card__actions">
                  {pointRead.state.status === 'error' ? (
                    <Button variant="secondary" onClick={pointRead.retry}>
                      {t('common.retry')}
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={() => showLedger('ipoint', true)}
                    >
                      <Receipt size={16} aria-hidden="true" />
                      {t('wallet.viewPointRecords')}
                    </Button>
                  )}
                  <Link
                    className="ip-button ip-button--primary ip-button--md ip-member-wallet-card__redeem"
                    to={
                      market.id === currentMarket.id ? '/redemption' : '/market'
                    }
                  >
                    {t(
                      market.id === currentMarket.id
                        ? 'wallet.redeemPoints'
                        : 'wallet.switchToRedeem',
                    )}
                    <ArrowRight size={16} aria-hidden="true" />
                  </Link>
                </div>
              </div>
            </Card>

            {showCommission && (
              <Card
                className="ip-member-wallet-card ip-member-wallet-card--commission"
                data-testid="commission-wallet-card"
              >
                <div className="ip-member-wallet-card__hero">
                  <h2>
                    <Coins size={19} aria-hidden="true" />
                    {t('wallet.commissionWallet')}
                  </h2>
                  {commissionRead.state.status === 'loading' && (
                    <div role="status" aria-label={t('common.loading')}>
                      <Skeleton width="55%" height="48px" />
                    </div>
                  )}
                  {commissionRead.state.status === 'error' && (
                    <p role="alert">{t('team.summaryUnavailable')}</p>
                  )}
                  {commissionRead.state.status === 'success' && (
                    <div className="ip-member-wallet-card__balance">
                      <span>{t('wallet.commissionEarned')}</span>
                      {earnedByCurrency.length ? (
                        earnedByCurrency.map((entry) => (
                          <strong key={entry.currency}>
                            <small>{entry.currency}</small> {entry.totalEarned}
                          </strong>
                        ))
                      ) : (
                        <p>{t('wallet.noEarnedCommission')}</p>
                      )}
                    </div>
                  )}
                </div>
                <div className="ip-member-wallet-card__body">
                  <dl className="ip-member-wallet-card__metrics">
                    <div>
                      <dt>{t('wallet.pendingBalance')}</dt>
                      <dd>{t('wallet.commissionPendingUnavailable')}</dd>
                    </div>
                  </dl>
                  <div className="ip-member-wallet-card__actions">
                    <Button
                      variant="secondary"
                      onClick={() => showLedger('commission', true)}
                    >
                      <Receipt size={16} aria-hidden="true" />
                      {t('wallet.viewCommissionRecords')}
                    </Button>
                    {commissionRead.state.status === 'error' && (
                      <Button
                        variant="secondary"
                        onClick={commissionRead.retry}
                      >
                        {t('common.retry')}
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            )}
          </div>

          <WalletPurchaseRewards
            data={purchaseRewards}
            status={purchaseRead.state.status}
            onRetry={purchaseRead.retry}
            onPage={setRewardPage}
          />
          <Card
            className="ip-member-wallet-history"
            aria-labelledby="wallet-history-title"
          >
            <h2 ref={historyHeading} id="wallet-history-title" tabIndex={-1}>
              {t('wallet.ledgerTitle')}
            </h2>
            {showCommission && (
              <div
                className="ip-member-wallet-history__switch"
                role="group"
                aria-label={t('wallet.ledgerTitle')}
              >
                <Button
                  variant="ghost"
                  aria-pressed={ledgerKind === 'ipoint'}
                  onClick={() => showLedger('ipoint')}
                >
                  {t('wallet.pointLedger')}
                </Button>
                <Button
                  variant="ghost"
                  aria-pressed={ledgerKind === 'commission'}
                  onClick={() => showLedger('commission')}
                >
                  {t('team.commissionLedger')}
                </Button>
              </div>
            )}

            {!canReadLedger && pointRead.state.status === 'success' && (
              <p>{t('wallet.noEntries')}</p>
            )}
            {canReadLedger && ledgerRead.state.status === 'loading' && (
              <div
                className="ip-member-wallet__loading"
                aria-label={t('common.loading')}
                role="status"
              >
                <Skeleton width="100%" height="52px" />
                <Skeleton width="100%" height="52px" />
              </div>
            )}
            {ledgerRead.state.status === 'error' && (
              <Alert tone="error" title={t('wallet.ledgerLoadError')}>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={ledgerRead.retry}
                >
                  {t('common.retry')}
                </Button>
              </Alert>
            )}
            {ledger && ledger.data.entries.length === 0 && (
              <div className="ip-member-wallet-history__empty">
                <Receipt size={24} aria-hidden="true" />
                <strong>
                  {t(
                    ledger.kind === 'commission'
                      ? 'team.noCommission'
                      : 'wallet.noEntries',
                  )}
                </strong>
                <p>
                  {t(
                    ledger.kind === 'commission'
                      ? 'team.noCommissionDescription'
                      : 'wallet.noEntriesDescription',
                  )}
                </p>
              </div>
            )}
            {ledger && ledger.data.entries.length > 0 && (
              <>
                <ul className="ip-member-wallet-history__list">
                  {ledger.kind === 'ipoint'
                    ? ledger.data.entries.map((entry) => {
                        const refundClawback =
                          entry.entryType === 'COMPENSATION' &&
                          entry.referenceType === 'TRANSACTION_CORRECTION' &&
                          entry.reason === 'TRANSACTION_REFUND';
                        const kind = t(
                          `wallet.entryTypes.${refundClawback ? 'TRANSACTION_REFUND' : entry.entryType}`,
                          {
                            defaultValue: t('wallet.entryGeneric'),
                          },
                        );
                        const transactionNumber = refundClawback
                          ? /^REFUND compensation for transaction ([1-9][0-9]*)$/u.exec(
                              entry.description ?? '',
                            )?.[1]
                          : undefined;
                        const description = transactionNumber
                          ? t('wallet.refundTransaction', {
                              number: transactionNumber,
                            })
                          : entry.description;
                        return (
                          <li key={entry.id} data-testid="wallet-ledger-entry">
                            <div>
                              <strong>{kind}</strong>
                              {description && <span>{description}</span>}
                              <time dateTime={entry.createdAt}>
                                {formatDate(entry.createdAt)}
                              </time>
                            </div>
                            <div>
                              <strong>
                                {refundClawback ||
                                entry.entryType === 'PENDING_RELEASE'
                                  ? '−'
                                  : ''}
                                {trimAmount(entry.amount)} iPoint
                              </strong>
                              <span>
                                {t('wallet.balanceAfter')}{' '}
                                {trimAmount(entry.balanceAfter)}
                              </span>
                            </div>
                          </li>
                        );
                      })
                    : ledger.data.entries.map((entry) => (
                        <li
                          key={entry.id}
                          data-testid="commission-ledger-entry"
                        >
                          <div>
                            <strong>
                              {t(
                                `wallet.commissionEntryTypes.${entry.entryType}`,
                                { defaultValue: t('wallet.commissionEntry') },
                              )}
                            </strong>
                            <span>{entry.publicReference}</span>
                            <time dateTime={entry.effectiveTime}>
                              {formatDate(entry.effectiveTime)}
                            </time>
                          </div>
                          <div>
                            <strong>
                              {entry.currency} {entry.amount}
                            </strong>
                            {entry.postingStatus === 'EARNED' && (
                              <Badge tone="success">
                                {t('wallet.commissionPosted')}
                              </Badge>
                            )}
                          </div>
                        </li>
                      ))}
                </ul>
                <div className="ip-member-wallet-history__pager">
                  <span>
                    {t('wallet.showing', {
                      from: ledger.data.offset + 1,
                      to: ledger.data.offset + ledger.data.entries.length,
                      total: ledger.data.total,
                    })}
                  </span>
                  <div>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t('wallet.previous')}
                      disabled={ledger.data.offset === 0}
                      onClick={() =>
                        setOffset(
                          Math.max(0, ledger.data.offset - ledger.data.limit),
                        )
                      }
                    >
                      <ChevronLeft size={18} aria-hidden="true" />
                    </Button>
                    <span>
                      {t('wallet.pageOf', {
                        page:
                          Math.floor(ledger.data.offset / ledger.data.limit) +
                          1,
                        total: Math.ceil(ledger.data.total / ledger.data.limit),
                      })}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={t('wallet.next')}
                      disabled={
                        ledger.data.offset + ledger.data.limit >=
                        ledger.data.total
                      }
                      onClick={() =>
                        setOffset(ledger.data.offset + ledger.data.limit)
                      }
                    >
                      <ChevronRight size={18} aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              </>
            )}
          </Card>
        </>
      )}

      <Card className="ip-member-wallet__rewards">
        <Gift size={22} aria-hidden="true" />
        <strong>{t('wallet.rewardSummary')}</strong>
        <Link
          to={
            marketId
              ? `/reward?marketId=${encodeURIComponent(marketId)}`
              : '/reward'
          }
        >
          {t('wallet.viewRewards')}
        </Link>
      </Card>
    </div>
  );
}

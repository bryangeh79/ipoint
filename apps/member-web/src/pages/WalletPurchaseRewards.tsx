import { useTranslation } from 'react-i18next';
import type { MemberPurchaseRewardsPageDto } from '@ipoint/api-client';
import { Badge, Button, Card, Skeleton } from '@ipoint/ui';
import { formatGroupedAmount, trimAmount } from '../utils/amount';

interface WalletPurchaseRewardsProps {
  data: MemberPurchaseRewardsPageDto | null;
  status: 'loading' | 'success' | 'error';
  onRetry: () => void;
  onPage: (page: number) => void;
}

export function WalletPurchaseRewards({
  data,
  status,
  onRetry,
  onPage,
}: WalletPurchaseRewardsProps) {
  const { t } = useTranslation();
  return (
    <Card
      className="ip-member-wallet-history"
      aria-labelledby="wallet-purchase-rewards"
    >
      <h2 id="wallet-purchase-rewards">{t('wallet.purchaseRewards')}</h2>
      {status === 'loading' && <Skeleton width="100%" height="80px" />}
      {status === 'error' && (
        <div className="ip-member-wallet-history__empty" role="alert">
          <p>{t('wallet.purchaseRewardsError')}</p>
          <Button variant="secondary" size="sm" onClick={onRetry}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {data && data.total === 0 && <p>{t('wallet.noPurchaseRewards')}</p>}
      {data && data.items.length > 0 && (
        <ul className="ip-wallet-purchase-list">
          {data.items.map((item) => (
            <li key={item.id} data-testid="wallet-purchase-reward">
              <header>
                <strong>{item.merchantName}</strong>
                <Badge tone={item.status === 'ACTIVE' ? 'success' : 'neutral'}>
                  {t(`reward.status.${item.status}`)}
                </Badge>
              </header>
              <p>
                {t('wallet.rewardPurchaseReference', {
                  number: item.transactionNumber,
                })}
                {' · '}
                <time dateTime={item.purchaseDate}>{item.purchaseDate}</time>
              </p>
              <dl className="ip-member-wallet-card__metrics">
                <div>
                  <dt>{t('wallet.rewardPurchaseAmount')}</dt>
                  <dd>
                    {item.currency} {trimAmount(item.purchaseAmount)}
                  </dd>
                </div>
                <div>
                  <dt>
                    {t(
                      item.status === 'REVERSED'
                        ? 'wallet.rewardPreviouslyPosted'
                        : 'reward.totalEarned',
                    )}
                  </dt>
                  <dd>{trimAmount(item.totalEarned)} iPoint</dd>
                </div>
                <div>
                  <dt>{t('reward.capAmount')}</dt>
                  <dd>{formatGroupedAmount(item.capAmount)} iPoint</dd>
                </div>
                {typeof item.remainingToCap === 'string' && (
                  <div>
                    <dt>
                      {t(
                        item.includedInRemainingEstimate
                          ? 'wallet.rewardEstimatedRemaining'
                          : 'wallet.rewardRemainingToCap',
                      )}
                    </dt>
                    <dd>{formatGroupedAmount(item.remainingToCap)} iPoint</dd>
                  </div>
                )}
                {item.nextCredit && (
                  <div>
                    <dt>{t('wallet.rewardDailyRate')}</dt>
                    <dd>{trimAmount(item.nextCredit.dailyRate)}%</dd>
                  </div>
                )}
              </dl>
              {item.includedInRemainingEstimate &&
                typeof item.remainingToCap === 'string' && (
                  <p>{t('wallet.rewardRemainingBasis')}</p>
                )}
              {item.nextCredit && (
                <p>
                  {t('wallet.rewardPurchaseNext', {
                    date: item.nextCredit.businessDate,
                    amount: trimAmount(item.nextCredit.amount),
                  })}
                </p>
              )}
              {item.awaitingEstimate && (
                <p>
                  {item.scheduledBusinessDate
                    ? t('wallet.rewardAwaitingDate', {
                        date: item.scheduledBusinessDate,
                      })
                    : t('wallet.rewardEstimateUnavailable')}
                </p>
              )}
              {item.includedInRemainingEstimate === false &&
                typeof item.remainingToCap === 'string' &&
                trimAmount(item.remainingToCap) !== '0' && (
                  <p>{t('wallet.rewardRemainingExcluded')}</p>
                )}
            </li>
          ))}
        </ul>
      )}
      {data && data.totalPages > 1 && (
        <div className="ip-member-wallet-history__pager">
          <Button
            variant="secondary"
            size="sm"
            disabled={data.page <= 1}
            onClick={() => onPage(data.page - 1)}
          >
            {t('wallet.previous')}
          </Button>
          <span>
            {t('wallet.pageOf', { page: data.page, total: data.totalPages })}
          </span>
          <Button
            variant="secondary"
            size="sm"
            disabled={data.page >= data.totalPages}
            onClick={() => onPage(data.page + 1)}
          >
            {t('wallet.next')}
          </Button>
        </div>
      )}
    </Card>
  );
}

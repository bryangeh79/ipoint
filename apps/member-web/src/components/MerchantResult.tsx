import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { Badge } from '@ipoint/ui';
import { ChevronRight, MapPin, Store } from 'lucide-react';
import { useStorefrontImage } from '../api/use-storefront-image';
import type { MerchantListItem } from '../api/types';
import { useCategoryName } from '../hooks/useCategoryName';
import {
  formatDailyRewardRate,
  merchantChannelKey,
  publicHttpUrl,
} from '../utils/merchantPresentation';

export type MerchantReturnState =
  | { merchantListSearch: string }
  | { nearbySearch: string };

export function MerchantResult({
  merchant,
  returnState,
  compact = false,
}: {
  merchant: MerchantListItem;
  /** Tells the store page where "back" leads. */
  returnState: MerchantReturnState;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const approvedImage = useStorefrontImage(merchant.storefrontThumbnailId);
  const image = approvedImage ?? publicHttpUrl(merchant.thumbnailUrl);
  const reward = formatDailyRewardRate(merchant.dailyRewardRate);
  const branchName =
    merchant.branchName !== merchant.displayName ? merchant.branchName : '';
  const channel = merchantChannelKey(merchant);
  const channelLabel = channel && t(channel);
  const descriptionId = useId();

  return (
    <Link
      className={`ip-card ip-card--interactive ip-merchant-card${compact ? ' ip-merchant-card--compact' : ''}`}
      to={`/merchants/${encodeURIComponent(merchant.merchantId)}`}
      state={returnState}
      aria-label={`${merchant.displayName}${branchName ? ` - ${branchName}` : ''}`}
      aria-describedby={descriptionId}
    >
      <div className="ip-merchant-card__media" aria-hidden="true">
        {image && image !== failedImage ? (
          <img
            src={image}
            alt=""
            loading="lazy"
            onError={() => setFailedImage(image)}
          />
        ) : (
          <Store size={26} />
        )}
      </div>
      <div className="ip-merchant-card__info">
        <strong className="ip-merchant-card__name">
          {merchant.displayName}
        </strong>
        {branchName && (
          <span className="ip-merchant-card__branch">{branchName}</span>
        )}
        <div id={descriptionId} className="ip-merchant-card__details">
          {merchant.category && (
            <span className="ip-merchant-card__category">
              {categoryName(merchant.category)}
            </span>
          )}
          {!compact && reward && (
            <span className="ip-merchant-card__reward">
              <strong>{reward}</strong> {t('merchants.dailyReward')}
            </span>
          )}
          {!compact &&
            (channelLabel ||
              merchant.openNow === 'OPEN' ||
              merchant.openNow === 'CLOSED' ||
              merchant.distance !== undefined) && (
              <div className="ip-merchant-card__meta">
                {channelLabel && <span>{channelLabel}</span>}
                {merchant.openNow === 'OPEN' && (
                  <Badge tone="success">{t('merchants.open')}</Badge>
                )}
                {merchant.openNow === 'CLOSED' && (
                  <Badge tone="neutral">{t('merchants.closed')}</Badge>
                )}
                {merchant.distance !== undefined && (
                  <span className="ip-merchant-card__distance">
                    <MapPin size={13} aria-hidden="true" />
                    {t('merchants.distanceKm', {
                      distance: merchant.distance.toFixed(1),
                    })}
                  </span>
                )}
              </div>
            )}
        </div>
      </div>
      {!compact && (
        <ChevronRight
          className="ip-merchant-card__action"
          size={18}
          aria-hidden="true"
        />
      )}
    </Link>
  );
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  PageHeader,
  SearchField,
  Select,
  Skeleton,
} from '@ipoint/ui';
import { Check, ChevronRight, LayoutGrid, MapPin, Store } from 'lucide-react';
import { apiClient } from '../api/client';
import { useStorefrontImage } from '../api/use-storefront-image';
import {
  formatDailyRewardRate,
  publicHttpUrl,
} from '../utils/merchantPresentation';
import type {
  CategoryResponse,
  MerchantListItem,
  PaginatedResponse,
} from '../api/types';

type FetchState =
  | 'loading'
  | 'error'
  | 'success'
  | 'loading-more'
  | 'page-error';

export function MerchantListPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const committedQuery = searchParams.get('q') ?? '';
  const [searchQuery, setSearchQuery] = useState(committedQuery);
  const categoryFilter = searchParams.get('category') ?? '';
  const channel = searchParams.get('status');
  const channelFilter =
    channel === 'online' || channel === 'offline' ? channel : '';
  const filtered = Boolean(
    committedQuery.trim() || categoryFilter || channelFilter,
  );

  const [result, setResult] =
    useState<PaginatedResponse<MerchantListItem> | null>(null);
  const [categories, setCategories] = useState<CategoryResponse[]>([]);
  const [fetchState, setFetchState] = useState<FetchState>('loading');
  const [online, setOnline] = useState(navigator.onLine);
  const pendingRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const updateOnline = () => setOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void apiClient
      .get<
        CategoryResponse[]
      >('/members/merchant-categories', { signal: controller.signal })
      .then(
        ({ data }) => {
          if (!controller.signal.aborted) setCategories(data);
        },
        () => {
          // The unfiltered list remains available.
        },
      );
    return () => controller.abort();
  }, []);

  const fetchMerchants = useCallback(
    async (page: number) => {
      const append = page > 1;
      pendingRequest.current?.abort();
      const controller = new AbortController();
      pendingRequest.current = controller;
      setFetchState(append ? 'loading-more' : 'loading');

      const params = new URLSearchParams({
        page: String(page),
        pageSize: '20',
      });
      if (committedQuery.trim()) params.set('query', committedQuery.trim());
      if (categoryFilter) params.set('category', categoryFilter);
      if (channelFilter === 'online') params.set('isOnline', 'true');
      if (channelFilter === 'offline') params.set('isOffline', 'true');

      try {
        const { data } = await apiClient.get<
          PaginatedResponse<MerchantListItem>
        >(`/members/merchants?${params.toString()}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setResult((previous) =>
          append && previous
            ? { ...data, items: [...previous.items, ...data.items] }
            : data,
        );
        setFetchState('success');
      } catch (error) {
        if (
          controller.signal.aborted ||
          (error instanceof DOMException && error.name === 'AbortError')
        )
          return;
        setFetchState(append ? 'page-error' : 'error');
      }
    },
    [committedQuery, categoryFilter, channelFilter],
  );

  useEffect(() => {
    void fetchMerchants(1);
    return () => pendingRequest.current?.abort();
  }, [fetchMerchants]);

  const updateFilter = useCallback(
    (field: 'q' | 'category' | 'status', value: string) => {
      setSearchParams(
        (current) => {
          const next = new URLSearchParams(current);
          if (value) next.set(field, value);
          else next.delete(field);
          return next;
        },
        { replace: true },
      );
    },
    [setSearchParams],
  );

  useEffect(() => {
    setSearchQuery(committedQuery);
  }, [committedQuery]);

  useEffect(() => {
    if (searchQuery === committedQuery) return;
    const timer = window.setTimeout(() => updateFilter('q', searchQuery), 400);
    return () => window.clearTimeout(timer);
  }, [searchQuery, committedQuery, updateFilter]);

  function clearFilters() {
    setSearchQuery('');
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('q');
        next.delete('category');
        next.delete('status');
        return next;
      },
      { replace: true },
    );
  }

  const list =
    fetchState === 'loading' || fetchState === 'error' ? null : result;
  const listedCategory = categories.some(
    (category) => category.code === categoryFilter,
  );
  const returnState = { merchantListSearch: searchParams.toString() };

  return (
    <div className="ip-merchant-discovery">
      <PageHeader title={t('merchants.title')} />

      {!online && (
        <Alert tone="warning" title={t('errors.offline')}>
          <p>{t('errors.offlineDescription')}</p>
        </Alert>
      )}

      <div className="ip-merchant-filters">
        <div className="ip-merchant-filters__search">
          <SearchField
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            onClear={() => {
              setSearchQuery('');
              updateFilter('q', '');
            }}
            label={t('merchants.searchLabel')}
            placeholder={t('merchants.searchPlaceholder')}
          />
          {(categories.length > 0 || categoryFilter) && (
            <div
              className="ip-merchant-categories"
              role="group"
              aria-label={t('merchants.categories')}
            >
              <button
                type="button"
                aria-pressed={!categoryFilter}
                onClick={() => updateFilter('category', '')}
              >
                <LayoutGrid size={16} aria-hidden="true" />
                {t('merchants.categoryAll')}
              </button>
              {categoryFilter && !listedCategory && (
                <button
                  type="button"
                  aria-pressed="true"
                  onClick={() => updateFilter('category', '')}
                >
                  <Check size={16} aria-hidden="true" />
                  {t('merchants.categorySelected')}
                </button>
              )}
              {categories.map((category) => (
                <button
                  type="button"
                  key={category.id}
                  aria-pressed={category.code === categoryFilter}
                  onClick={() => updateFilter('category', category.code)}
                >
                  {category.code === categoryFilter && (
                    <Check size={16} aria-hidden="true" />
                  )}
                  {category.name}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="ip-merchant-filters__results">
          <div className="ip-merchant-filters__summary">
            <p className="ip-merchant-result-count" role="status">
              {list ? t('merchants.resultCount', { count: list.total }) : null}
            </p>
            {filtered && (
              <button
                className="ip-merchant-clear"
                type="button"
                onClick={clearFilters}
              >
                {t('merchants.clearFilters')}
              </button>
            )}
          </div>
          <Select
            aria-label={t('merchants.channelFilter')}
            value={channelFilter}
            onChange={(event) => updateFilter('status', event.target.value)}
          >
            <option value="">{t('merchants.channelAll')}</option>
            <option value="online">{t('merchants.channelOnline')}</option>
            <option value="offline">{t('merchants.channelInStore')}</option>
          </Select>
        </div>
      </div>

      {fetchState === 'loading' && (
        <div
          className="ip-merchant-list"
          aria-label={t('merchants.loading')}
          aria-busy="true"
        >
          {[1, 2, 3].map((item) => (
            <Card key={item} className="ip-merchant-card">
              <Skeleton width="100%" height="5.5rem" />
              <div className="ip-merchant-card-skeleton__content">
                <Skeleton width="80%" height="1.125rem" />
                <Skeleton width="55%" height="0.875rem" />
              </div>
            </Card>
          ))}
        </div>
      )}

      {fetchState === 'error' && (
        <Alert tone="error" title={t('merchants.loadError')}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void fetchMerchants(1)}
          >
            {t('merchants.retryLoad')}
          </Button>
        </Alert>
      )}

      {list?.items.length === 0 && (
        <EmptyState
          icon={<Store size={34} aria-hidden="true" />}
          title={t('merchants.notFound')}
          description={t(
            filtered
              ? 'merchants.notFoundDescription'
              : 'merchants.marketEmpty',
          )}
        />
      )}

      {list && list.items.length > 0 && (
        <ul className="ip-merchant-list" aria-label={t('merchants.title')}>
          {list.items.map((merchant) => (
            <li key={merchant.merchantId}>
              <MerchantResult merchant={merchant} returnState={returnState} />
            </li>
          ))}
        </ul>
      )}

      {list && list.page < list.totalPages && (
        <div className="ip-merchant-load-more">
          {fetchState === 'page-error' && (
            <Alert tone="warning" title={t('merchants.loadMoreError')} />
          )}
          <Button
            variant="secondary"
            fullWidth
            onClick={() => void fetchMerchants(list.page + 1)}
            loading={fetchState === 'loading-more'}
            loadingLabel={t('merchants.loading')}
          >
            {t(
              fetchState === 'page-error'
                ? 'merchants.retryLoad'
                : 'merchants.loadMore',
            )}
          </Button>
        </div>
      )}
    </div>
  );
}

function MerchantResult({
  merchant,
  returnState,
}: {
  merchant: MerchantListItem;
  returnState: { merchantListSearch: string };
}) {
  const { t } = useTranslation();
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const approvedImage = useStorefrontImage(merchant.storefrontThumbnailId);
  const image = approvedImage ?? publicHttpUrl(merchant.thumbnailUrl);
  const reward = formatDailyRewardRate(merchant.dailyRewardRate);
  const branchName =
    merchant.branchName !== merchant.displayName ? merchant.branchName : '';
  const channelLabel =
    merchant.isOnline && merchant.isOffline
      ? t('merchants.channelBoth')
      : merchant.isOnline
        ? t('merchants.channelOnline')
        : merchant.isOffline
          ? t('merchants.channelInStore')
          : null;
  const descriptionId = `merchant-meta-${encodeURIComponent(merchant.merchantId)}`;

  return (
    <Link
      className="ip-card ip-card--interactive ip-merchant-card"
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
              {merchant.category.name}
            </span>
          )}
          {reward && (
            <span className="ip-merchant-card__reward">
              <strong>{reward}</strong> {t('merchants.dailyReward')}
            </span>
          )}
          {(channelLabel ||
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
      <ChevronRight
        className="ip-merchant-card__action"
        size={18}
        aria-hidden="true"
      />
    </Link>
  );
}

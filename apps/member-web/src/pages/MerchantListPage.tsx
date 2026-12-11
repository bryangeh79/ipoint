import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  PageHeader,
  SearchField,
  Select,
  Skeleton,
} from '@ipoint/ui';
import {
  Check,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  MapPin,
  Store,
  X,
} from 'lucide-react';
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

const NEW_STORES_LIMIT = 10;
const NEW_STORES_PREVIEW = 4;
const INDUSTRY_PREVIEW = 3;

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
  const [panel, setPanel] = useState<'categories' | 'new' | null>(null);
  const closePanel = useCallback(() => setPanel(null), []);
  const [newStores, setNewStores] = useState<MerchantListItem[]>([]);
  const [newStoresError, setNewStoresError] = useState(false);
  const [newStoresAttempt, setNewStoresAttempt] = useState(0);
  const [fetchState, setFetchState] = useState<FetchState>('loading');
  const [online, setOnline] = useState(navigator.onLine);
  const pendingRequest = useRef<AbortController | null>(null);
  const filtersRef = useRef<HTMLDivElement>(null);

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

  useEffect(() => {
    if (filtered) return;
    const controller = new AbortController();
    setNewStoresError(false);
    void apiClient
      .get<
        PaginatedResponse<MerchantListItem>
      >(`/members/merchants?page=1&pageSize=${NEW_STORES_LIMIT}&sort=recently-listed`, { signal: controller.signal })
      .then(
        ({ data }) => {
          if (!controller.signal.aborted)
            setNewStores(data.items.slice(0, NEW_STORES_LIMIT));
        },
        () => {
          if (!controller.signal.aborted) setNewStoresError(true);
        },
      );
    return () => controller.abort();
  }, [filtered, newStoresAttempt]);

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
  const selectedCategory = categories.find(
    (category) => category.code === categoryFilter,
  );
  const returnState = { merchantListSearch: searchParams.toString() };
  const newStoreIds = new Set(newStores.map((store) => store.merchantId));
  const byCategory = new Map<
    string,
    { name: string; stores: MerchantListItem[] }
  >();
  const uncategorized: MerchantListItem[] = [];
  if (!filtered) {
    for (const merchant of list?.items ?? []) {
      if (newStoreIds.has(merchant.merchantId)) continue;
      const category = merchant.category;
      if (!category) {
        uncategorized.push(merchant);
        continue;
      }
      const group = byCategory.get(category.code);
      if (group) group.stores.push(merchant);
      else
        byCategory.set(category.code, {
          name: category.name,
          stores: [merchant],
        });
    }
  }
  const categoryOrder = new Map(
    categories.map((category, index) => [category.code, index]),
  );
  const industryGroups = [...byCategory.entries()].sort(
    ([left], [right]) =>
      (categoryOrder.get(left) ?? Infinity) -
        (categoryOrder.get(right) ?? Infinity) || left.localeCompare(right),
  );

  function selectCategory(code: string) {
    updateFilter('category', code);
    closePanel();
  }

  return (
    <div className="ip-merchant-discovery">
      <PageHeader title={t('merchants.title')} />

      {!online && (
        <Alert tone="warning" title={t('errors.offline')}>
          <p>{t('errors.offlineDescription')}</p>
        </Alert>
      )}

      <div className="ip-merchant-filters" ref={filtersRef}>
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
          <div className="ip-merchant-filter-controls">
            <div className="ip-merchant-category-control">
              <Button
                variant="secondary"
                aria-haspopup="dialog"
                aria-expanded={panel === 'categories'}
                onClick={() => setPanel('categories')}
              >
                <LayoutGrid size={16} aria-hidden="true" />
                <span>
                  {selectedCategory?.name ??
                    t(
                      categoryFilter
                        ? 'merchants.categorySelected'
                        : 'merchants.categoryAll',
                    )}
                </span>
                <ChevronDown size={14} aria-hidden="true" />
              </Button>
              {categoryFilter && (
                <button
                  type="button"
                  className="ip-merchant-clear-category"
                  aria-label={t('merchants.clearCategory')}
                  onClick={() => selectCategory('')}
                >
                  <X size={16} aria-hidden="true" />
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
        </div>
      </div>

      <Drawer
        placement="bottom"
        className="ip-merchant-sheet"
        open={panel === 'categories'}
        onClose={closePanel}
        title={t('merchants.categories')}
        closeLabel={t('common.close')}
      >
        <div className="ip-merchant-category-grid">
          {[
            { id: 'all', code: '', name: t('merchants.categoryAll') },
            ...categories,
          ].map((category) => (
            <Button
              key={category.id}
              variant={
                categoryFilter === category.code ? 'primary' : 'secondary'
              }
              aria-pressed={categoryFilter === category.code}
              onClick={() => selectCategory(category.code)}
            >
              {categoryFilter === category.code ? (
                <Check size={16} aria-hidden="true" />
              ) : (
                <Store size={16} aria-hidden="true" />
              )}
              <span>{category.name}</span>
            </Button>
          ))}
        </div>
      </Drawer>

      {!filtered && newStoresError && list && list.items.length > 0 && (
        <Alert tone="warning" title={t('merchants.newStoresError')}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setNewStoresAttempt((attempt) => attempt + 1)}
          >
            {t('merchants.retryLoad')}
          </Button>
        </Alert>
      )}

      {!filtered && newStores.length > 0 && (
        <section
          aria-labelledby="merchant-new-heading"
          className="ip-merchant-section"
        >
          <div className="ip-merchant-section__heading">
            <h2 id="merchant-new-heading">{t('merchants.newStores')}</h2>
            {newStores.length > NEW_STORES_PREVIEW && (
              <Button
                variant="ghost"
                size="sm"
                aria-haspopup="dialog"
                onClick={() => setPanel('new')}
              >
                {t('merchants.viewAll')}
              </Button>
            )}
          </div>
          <ul className="ip-merchant-new-grid">
            {newStores.slice(0, NEW_STORES_PREVIEW).map((merchant) => (
              <li key={merchant.merchantId}>
                <MerchantResult
                  merchant={merchant}
                  returnState={returnState}
                  compact
                />
              </li>
            ))}
          </ul>
          <Drawer
            placement="bottom"
            className="ip-merchant-sheet"
            open={panel === 'new'}
            onClose={closePanel}
            title={t('merchants.newStores')}
            closeLabel={t('common.close')}
          >
            <ul className="ip-merchant-new-grid">
              {newStores.map((merchant) => (
                <li key={merchant.merchantId}>
                  <MerchantResult
                    merchant={merchant}
                    returnState={returnState}
                    compact
                  />
                </li>
              ))}
            </ul>
          </Drawer>
        </section>
      )}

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

      {filtered && list && list.items.length > 0 && (
        <ul className="ip-merchant-list" aria-label={t('merchants.title')}>
          {list.items.map((merchant) => (
            <li key={merchant.merchantId}>
              <MerchantResult merchant={merchant} returnState={returnState} />
            </li>
          ))}
        </ul>
      )}

      {!filtered && (industryGroups.length > 0 || uncategorized.length > 0) && (
        <section
          aria-labelledby="merchant-industry-heading"
          className="ip-merchant-section"
        >
          <h2 id="merchant-industry-heading">
            {t('merchants.browseIndustries')}
          </h2>
          {industryGroups.map(([code, { name, stores }]) => (
            <div className="ip-merchant-industry" key={code}>
              <div className="ip-merchant-section__heading">
                <h3>{name}</h3>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t('merchants.viewCategory', { category: name })}
                  onClick={() => {
                    selectCategory(code);
                    filtersRef.current?.scrollIntoView?.({ block: 'start' });
                  }}
                >
                  {t('merchants.viewAll')}
                </Button>
              </div>
              <ul className="ip-merchant-list">
                {stores.slice(0, INDUSTRY_PREVIEW).map((merchant) => (
                  <li key={merchant.merchantId}>
                    <MerchantResult
                      merchant={merchant}
                      returnState={returnState}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {uncategorized.length > 0 && (
            <div className="ip-merchant-industry">
              <h3>{t('merchants.otherStores')}</h3>
              <ul className="ip-merchant-list">
                {uncategorized.map((merchant) => (
                  <li key={merchant.merchantId}>
                    <MerchantResult
                      merchant={merchant}
                      returnState={returnState}
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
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
  compact = false,
}: {
  merchant: MerchantListItem;
  returnState: { merchantListSearch: string };
  compact?: boolean;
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
              {merchant.category.name}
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

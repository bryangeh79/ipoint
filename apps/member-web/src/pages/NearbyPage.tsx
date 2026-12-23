import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';
import {
  Alert,
  Button,
  EmptyState,
  FormField,
  PageHeader,
  Select,
  Skeleton,
} from '@ipoint/ui';
import { MapPin, Navigation } from 'lucide-react';
import { apiClient } from '../api/client';
import { MerchantResult } from '../components/MerchantResult';
import { useCategoryName } from '../hooks/useCategoryName';
import type {
  CategoryResponse,
  MerchantListItem,
  PaginatedResponse,
} from '../api/types';

const RADIUS_OPTIONS = [1, 3, 5, 10, 25, 50];
const DEFAULT_RADIUS = 5;
const PAGE_SIZE = 20;

type LocationProblem = 'denied' | 'unavailable' | 'timeout';
type FetchState =
  | 'loading'
  | 'success'
  | 'error'
  | 'loading-more'
  | 'page-error';

const PROBLEM_TEXT = {
  denied: ['nearby.noLocationAccess', 'nearby.noLocationAccessDescription'],
  unavailable: [
    'nearby.locationUnavailable',
    'nearby.locationUnavailableDescription',
  ],
  timeout: ['nearby.locationTimeout', 'nearby.locationTimeoutDescription'],
} as const;

function locationProblem(error: GeolocationPositionError): LocationProblem {
  if (error.code === error.PERMISSION_DENIED) return 'denied';
  return error.code === error.TIMEOUT ? 'timeout' : 'unavailable';
}

export function NearbyPage() {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const [searchParams, setSearchParams] = useSearchParams();
  const category = searchParams.get('category') ?? '';
  const requestedRadius = Number(searchParams.get('radius'));
  const radius = RADIUS_OPTIONS.includes(requestedRadius)
    ? requestedRadius
    : DEFAULT_RADIUS;

  // The member's position stays in memory and is never stored.
  const [position, setPosition] = useState<GeolocationCoordinates | null>(null);
  const [problem, setProblem] = useState<LocationProblem | null>(null);
  const [locationAttempt, setLocationAttempt] = useState(0);
  const [categories, setCategories] = useState<CategoryResponse[]>([]);
  const [result, setResult] =
    useState<PaginatedResponse<MerchantListItem> | null>(null);
  const [fetchState, setFetchState] = useState<FetchState>('loading');
  const pendingRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!('geolocation' in navigator)) {
      setProblem('unavailable');
      return;
    }
    let current = true;
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (current) setPosition(coords);
      },
      (error) => {
        if (current) setProblem(locationProblem(error));
      },
      { enableHighAccuracy: false, timeout: 15_000, maximumAge: 300_000 },
    );
    return () => {
      current = false;
    };
  }, [locationAttempt]);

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
          // Nearby works without the category filter.
        },
      );
    return () => controller.abort();
  }, []);

  const fetchMerchants = useCallback(
    async (page: number) => {
      if (!position) return;
      const append = page > 1;
      pendingRequest.current?.abort();
      const controller = new AbortController();
      pendingRequest.current = controller;
      setFetchState(append ? 'loading-more' : 'loading');

      const params = new URLSearchParams({
        latitude: String(position.latitude),
        longitude: String(position.longitude),
        radius: String(radius),
        page: String(page),
        pageSize: String(PAGE_SIZE),
      });
      if (category) params.set('category', category);
      try {
        const { data } = await apiClient.get<
          PaginatedResponse<MerchantListItem>
        >(`/members/merchants/nearby?${params.toString()}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setResult((previous) =>
          append && previous
            ? { ...data, items: [...previous.items, ...data.items] }
            : data,
        );
        setFetchState('success');
      } catch {
        if (!controller.signal.aborted)
          setFetchState(append ? 'page-error' : 'error');
      }
    },
    [position, radius, category],
  );

  useEffect(() => {
    void fetchMerchants(1);
    return () => pendingRequest.current?.abort();
  }, [fetchMerchants]);

  function updateFilter(field: 'category' | 'radius', value: string) {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set(field, value);
        else next.delete(field);
        return next;
      },
      { replace: true },
    );
  }

  const browseAll = (
    <Link to="/merchants" className="ip-button ip-button--ghost ip-button--md">
      {t('nearby.browseAll')}
    </Link>
  );

  if (problem) {
    const [title, description] = PROBLEM_TEXT[problem];
    return (
      <div className="ip-merchant-discovery">
        <PageHeader title={t('nearby.title')} />
        <EmptyState
          icon={
            problem === 'denied' ? (
              <MapPin size={34} aria-hidden="true" />
            ) : (
              <Navigation size={34} aria-hidden="true" />
            )
          }
          title={t(title)}
          description={t(description)}
          action={
            <>
              <Button
                variant="secondary"
                onClick={() => {
                  setProblem(null);
                  setLocationAttempt((attempt) => attempt + 1);
                }}
              >
                {t('nearby.retryLocation')}
              </Button>
              {browseAll}
            </>
          }
        />
      </div>
    );
  }

  const list =
    fetchState === 'loading' || fetchState === 'error' ? null : result;

  return (
    <div className="ip-merchant-discovery">
      <PageHeader title={t('nearby.title')} />

      <div className="ip-merchant-filters">
        <div className="ip-merchant-filters__search">
          <div className="ip-merchant-filter-controls">
            <FormField
              label={t('nearby.categoryFilter')}
              htmlFor="nearby-category"
            >
              <Select
                id="nearby-category"
                value={category}
                onChange={(event) =>
                  updateFilter('category', event.target.value)
                }
              >
                <option value="">{t('nearby.allCategories')}</option>
                {category &&
                  !categories.some(({ code }) => code === category) && (
                    <option value={category}>
                      {t('merchants.categorySelected')}
                    </option>
                  )}
                {categories.map((item) => (
                  <option key={item.id} value={item.code}>
                    {categoryName(item)}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField
              label={t('nearby.radiusOptions')}
              htmlFor="nearby-radius"
            >
              <Select
                id="nearby-radius"
                value={String(radius)}
                onChange={(event) => updateFilter('radius', event.target.value)}
              >
                {RADIUS_OPTIONS.map((value) => (
                  <option key={value} value={String(value)}>
                    {t('nearby.radiusKm', { value })}
                  </option>
                ))}
              </Select>
            </FormField>
          </div>
        </div>
        <p className="ip-merchant-result-count" role="status">
          {list && list.total > 0
            ? `${t('merchants.resultCount', { count: list.total })} · ${t('nearby.sortByDistance')}`
            : null}
        </p>
      </div>

      {fetchState === 'loading' && (
        <div className="ip-merchant-list" aria-busy="true">
          <p className="ip-merchant-result-count">
            {t(position ? 'nearby.loadingMerchants' : 'nearby.loadingLocation')}
          </p>
          <Skeleton width="100%" height="6rem" />
          <Skeleton width="100%" height="6rem" />
        </div>
      )}

      {fetchState === 'error' && (
        <Alert tone="error" title={t('nearby.loadError')}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void fetchMerchants(1)}
          >
            {t('nearby.retryLoad')}
          </Button>
        </Alert>
      )}

      {list?.items.length === 0 && (
        <EmptyState
          icon={<MapPin size={34} aria-hidden="true" />}
          title={t('nearby.noNearbyMerchants')}
          description={t('nearby.noNearbyMerchantsDescription')}
          action={browseAll}
        />
      )}

      {list && list.items.length > 0 && (
        <ul className="ip-merchant-list" aria-label={t('nearby.title')}>
          {list.items.map((merchant) => (
            <li key={merchant.merchantId}>
              <MerchantResult
                merchant={merchant}
                returnState={{ nearbySearch: searchParams.toString() }}
              />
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

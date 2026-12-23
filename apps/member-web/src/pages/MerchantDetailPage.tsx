import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  PageHeader,
  Card,
  Badge,
  Alert,
  Button,
  EmptyState,
  Skeleton,
} from '@ipoint/ui';
import {
  Store,
  MapPin,
  Phone,
  Globe,
  Mail,
  Clock,
  ArrowLeft,
  ImageOff,
  ExternalLink,
  Navigation,
  Tag,
} from 'lucide-react';
import { apiClient } from '../api/client';
import { useStorefrontImage } from '../api/use-storefront-image';
import {
  formatDailyRewardRate,
  formatMerchantAddress,
  merchantChannelKey,
  publicHttpUrl,
} from '../utils/merchantPresentation';
import { useCategoryName } from '../hooks/useCategoryName';
import type { MerchantDetailResponse } from '../api/types';

type FetchState = 'loading' | 'success' | 'error';

function StorefrontItemImage({ id, title }: { id: string; title: string }) {
  const source = useStorefrontImage(id);
  return (
    <div className="ip-merchant-detail__gallery-item">
      {source ? (
        <img
          className="ip-merchant-detail__gallery-img"
          src={source}
          alt={title}
          loading="lazy"
        />
      ) : (
        <div
          className="ip-merchant-detail__gallery-fallback"
          aria-hidden="true"
        >
          <ImageOff size={24} />
        </div>
      )}
    </div>
  );
}

export function MerchantDetailPage() {
  const { t } = useTranslation();
  const categoryName = useCategoryName();
  const navigate = useNavigate();
  const location = useLocation();
  const { id: merchantId } = useParams<{ id: string }>();
  const pendingRequest = useRef<AbortController | null>(null);

  const [merchant, setMerchant] = useState<MerchantDetailResponse | null>(null);
  const [fetchState, setFetchState] = useState<FetchState>('loading');
  const [error, setError] = useState<string | null>(null);
  const [brokenImages, setBrokenImages] = useState<Set<string>>(new Set());
  const [notFound, setNotFound] = useState(false);
  const storefront = merchant?.storefront ?? [];
  const uploadedLogo = useStorefrontImage(
    storefront.find((item) => item.kind === 'AVATAR')?.id,
  );
  const uploadedBanner = useStorefrontImage(
    storefront.find((item) => item.kind === 'BANNER')?.id,
  );

  const fetchMerchant = useCallback(
    async (background = false) => {
      if (!merchantId) return;
      pendingRequest.current?.abort();
      const controller = new AbortController();
      pendingRequest.current = controller;
      if (!background) {
        setFetchState('loading');
        setError(null);
        setNotFound(false);
      }

      try {
        const response = await apiClient.get<MerchantDetailResponse>(
          `/members/merchants/${encodeURIComponent(merchantId)}`,
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setMerchant(response.data);
        setNotFound(false);
        setFetchState('success');
      } catch (err: unknown) {
        if (
          controller.signal.aborted ||
          (err instanceof DOMException && err.name === 'AbortError')
        )
          return;
        const apiErr = err as { status?: number; body?: { code?: string } };
        if (apiErr.status === 404) {
          setNotFound(true);
          setFetchState('error');
        } else if (!background) {
          setError(t('merchants.loadMerchantError'));
          setFetchState('error');
        }
      }
    },
    [merchantId, t],
  );

  useEffect(() => {
    void fetchMerchant();
    return () => pendingRequest.current?.abort();
  }, [fetchMerchant]);

  useEffect(() => {
    if (fetchState !== 'success') return;
    const refresh = () => {
      if (document.visibilityState === 'visible') void fetchMerchant(true);
    };
    window.addEventListener('focus', refresh);
    const interval = window.setInterval(refresh, 15000);
    return () => {
      window.removeEventListener('focus', refresh);
      window.clearInterval(interval);
    };
  }, [fetchState, fetchMerchant]);

  const handleImageError = useCallback((url: string) => {
    setBrokenImages((prev) => new Set(prev).add(url));
  }, []);

  const handleBack = useCallback(() => {
    const state = location.state as {
      merchantListSearch?: unknown;
      nearbySearch?: unknown;
    } | null;
    if (typeof state?.nearbySearch === 'string') {
      void navigate({
        pathname: '/merchants/nearby',
        search: state.nearbySearch,
      });
      return;
    }
    const search =
      typeof state?.merchantListSearch === 'string'
        ? state.merchantListSearch
        : '';
    void navigate({ pathname: '/merchants', search });
  }, [navigate, location.state]);

  const backLabel = t(
    typeof (location.state as { nearbySearch?: unknown } | null)
      ?.nearbySearch === 'string'
      ? 'merchants.backToNearby'
      : 'merchants.backToMerchants',
  );

  const openNowBadge = () => {
    if (!merchant) return null;
    if (merchant.openNow === 'OPEN')
      return <Badge tone="success">{t('merchants.open')}</Badge>;
    if (merchant.openNow === 'CLOSED')
      return <Badge tone="neutral">{t('merchants.closed')}</Badge>;
    return null;
  };

  // Loading
  if (fetchState === 'loading') {
    return (
      <>
        <PageHeader
          title={t('merchants.pageTitle')}
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={handleBack}
              aria-label={backLabel}
            >
              <ArrowLeft size={18} />
            </Button>
          }
        />
        <div className="ip-merchant-detail-skeleton">
          <Skeleton width="100%" height="200px" />
          <Skeleton width="70%" height="28px" />
          <Skeleton width="50%" height="20px" />
          <Skeleton width="100%" height="120px" />
        </div>
      </>
    );
  }

  // Error / not found
  if (fetchState === 'error') {
    return (
      <>
        <PageHeader
          title={
            notFound
              ? t('merchants.merchantNotFound')
              : t('merchants.pageTitle')
          }
          actions={
            <Button
              variant="ghost"
              size="sm"
              onClick={handleBack}
              aria-label={backLabel}
            >
              <ArrowLeft size={18} />
            </Button>
          }
        />
        {notFound ? (
          <EmptyState
            icon={<Store size={48} />}
            title={t('merchants.merchantNotFound')}
            description={t('merchants.merchantNotFoundDescription')}
            action={
              <Button variant="secondary" onClick={handleBack}>
                {backLabel}
              </Button>
            }
          />
        ) : (
          <Alert tone="error" title={t('merchants.loadMerchantError')}>
            <p>{error}</p>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void fetchMerchant()}
            >
              {t('merchants.retryMerchant')}
            </Button>
          </Alert>
        )}
      </>
    );
  }

  if (!merchant) return null;

  const { text: address, destination: streetAddress } = formatMerchantAddress(
    merchant.address,
  );
  const { latitude, longitude } = merchant.coordinates ?? {};
  const coordinates =
    typeof latitude === 'number' &&
    typeof longitude === 'number' &&
    Math.abs(latitude) <= 90 &&
    Math.abs(longitude) <= 180
      ? `${latitude},${longitude}`
      : null;
  const destination = coordinates ?? streetAddress;
  const mapsUrl = destination
    ? `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`
    : null;
  const wazeUrl = coordinates
    ? `https://waze.com/ul?ll=${encodeURIComponent(coordinates)}&navigate=yes`
    : null;
  const logo = uploadedLogo ?? publicHttpUrl(merchant.logoUrl);
  const banner = uploadedBanner ?? publicHttpUrl(merchant.bannerUrl);
  const hero = [
    banner,
    ...(merchant.gallery ?? []).map((image) => publicHttpUrl(image.url)),
  ].find(
    (image): image is string => image !== null && !brokenImages.has(image),
  );
  const website = publicHttpUrl(merchant.website);
  const rewardRate = formatDailyRewardRate(merchant.dailyRewardRate);
  const categories = merchant.categories?.length
    ? merchant.categories
    : merchant.category
      ? [merchant.category]
      : [];
  const channel = merchantChannelKey(merchant);
  const onlineOnly = merchant.isOnline && !merchant.isOffline;
  const branchName =
    merchant.branchName !== merchant.displayName ? merchant.branchName : '';

  return (
    <div
      className="ip-merchant-detail"
      role="region"
      aria-label={merchant.displayName}
    >
      <Button
        className="ip-merchant-detail__back"
        variant="ghost"
        onClick={handleBack}
      >
        <ArrowLeft size={18} aria-hidden="true" />
        {backLabel}
      </Button>
      <Card className="ip-merchant-detail__header">
        {hero && (
          <div className="ip-merchant-detail__banner">
            <img
              src={hero}
              alt={t('merchants.bannerAlt', { name: merchant.displayName })}
              className="ip-merchant-detail__banner-img"
              onError={() => handleImageError(hero)}
            />
          </div>
        )}
        <div className="ip-merchant-detail__header-content">
          <div className="ip-merchant-detail__logo-wrapper">
            {logo && !brokenImages.has(logo) ? (
              <img
                src={logo}
                alt={t('merchants.logoAlt', { name: merchant.displayName })}
                className="ip-merchant-detail__logo"
                onError={() => handleImageError(logo)}
              />
            ) : (
              <div
                className="ip-merchant-detail__logo-fallback"
                aria-hidden="true"
              >
                <Store size={32} />
              </div>
            )}
          </div>
          <div className="ip-merchant-detail__title-section">
            <h1 className="ip-merchant-detail__name">{merchant.displayName}</h1>
            {branchName && (
              <p className="ip-merchant-detail__branch">{branchName}</p>
            )}
            <div className="ip-merchant-detail__badges">
              {categories.map((category) => (
                <Badge key={category.id} tone="neutral">
                  {categoryName(category)}
                </Badge>
              ))}
              {openNowBadge()}
              {channel && <Badge tone="neutral">{t(channel)}</Badge>}
            </div>
          </div>
        </div>
        {rewardRate && (
          <div className="ip-merchant-detail__reward">
            <Tag size={20} aria-hidden="true" />
            <div>
              <strong>{rewardRate}</strong>{' '}
              <span>{t('merchants.dailyReward')}</span>
              <p>{t('merchants.rewardConditions')}</p>
            </div>
          </div>
        )}
      </Card>

      {!onlineOnly && (
        <Card className="ip-merchant-detail__section ip-merchant-detail__location">
          <h2 className="ip-merchant-detail__section-title">
            {t('merchants.address')}
          </h2>
          <div className="ip-merchant-detail__info-grid">
            <div className="ip-merchant-detail__info-item">
              <MapPin size={16} aria-hidden="true" />
              <span>{address || t('merchants.noAddress')}</span>
            </div>
          </div>
          {mapsUrl && (
            <div className="ip-merchant-detail__direction-buttons">
              <a
                href={mapsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ip-button ip-button--primary ip-button--md ip-merchant-detail__directions"
              >
                <Navigation size={17} aria-hidden="true" />
                {t('merchants.getDirections')}{' '}
                <span>{t('merchants.googleMaps')}</span>
              </a>
              {wazeUrl && (
                <a
                  href={wazeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ip-button ip-button--secondary ip-button--md"
                >
                  {t('merchants.waze')}
                </a>
              )}
            </div>
          )}
        </Card>
      )}

      {(merchant.phone || website || merchant.email) && (
        <Card className="ip-merchant-detail__section">
          <h2 className="ip-merchant-detail__section-title">
            {t('merchants.contact')}
          </h2>
          <div className="ip-merchant-detail__info-grid">
            {/* Phone */}
            {merchant.phone && (
              <div className="ip-merchant-detail__info-item">
                <Phone size={16} aria-hidden="true" />
                <a
                  href={`tel:${merchant.phone}`}
                  className="ip-merchant-detail__link"
                >
                  {merchant.phone}
                </a>
              </div>
            )}

            {/* Website */}
            {website && (
              <div className="ip-merchant-detail__info-item">
                <Globe size={16} aria-hidden="true" />
                <a
                  href={website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ip-merchant-detail__link"
                >
                  {t('merchants.website')}
                  <ExternalLink size={12} aria-hidden="true" />
                </a>
              </div>
            )}

            {/* Email */}
            {merchant.email && (
              <div className="ip-merchant-detail__info-item">
                <Mail size={16} aria-hidden="true" />
                <a
                  href={`mailto:${merchant.email}`}
                  className="ip-merchant-detail__link"
                >
                  {merchant.email}
                </a>
              </div>
            )}
          </div>
        </Card>
      )}

      {/* Operating Hours */}
      {Boolean(merchant.businessHours) && (
        <Card className="ip-merchant-detail__section">
          <h2 className="ip-merchant-detail__section-title">
            <Clock size={16} aria-hidden="true" />
            {t('merchants.operatingHours')}
          </h2>
          <MerchantBusinessHours hours={merchant.businessHours} />
        </Card>
      )}

      {/* About Us */}
      <Card className="ip-merchant-detail__section">
        <h2 className="ip-merchant-detail__section-title">
          {t('merchants.aboutUs')}
        </h2>
        <p className="ip-merchant-detail__about-text">
          {merchant.aboutUs || t('merchants.noAbout')}
        </p>
      </Card>

      {/* Gallery */}
      {merchant.gallery && merchant.gallery.length > 0 && (
        <Card className="ip-merchant-detail__section">
          <h2 className="ip-merchant-detail__section-title">
            {t('merchants.gallery')}
          </h2>
          <div className="ip-merchant-detail__gallery">
            {merchant.gallery.map((item, idx) => {
              const image = publicHttpUrl(item.url);
              return (
                <div
                  key={`${item.url}-${idx}`}
                  className="ip-merchant-detail__gallery-item"
                >
                  {image && !brokenImages.has(image) ? (
                    <img
                      src={image}
                      alt={`${merchant.displayName} photo ${idx + 1}`}
                      className="ip-merchant-detail__gallery-img"
                      onError={() => handleImageError(image)}
                      loading="lazy"
                    />
                  ) : (
                    <div
                      className="ip-merchant-detail__gallery-fallback"
                      aria-hidden="true"
                    >
                      <ImageOff size={24} />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {(
        [
          [
            'PRODUCT',
            t('merchants.storeProducts', { defaultValue: 'Products' }),
          ],
          [
            'PROMOTION',
            t('merchants.storePromotions', {
              defaultValue: 'Store promotions',
            }),
          ],
        ] as const
      ).map(([kind, label]) => {
        const items = storefront.filter((item) => item.kind === kind);
        if (!items.length) return null;
        return (
          <Card key={kind} className="ip-merchant-detail__section">
            <h2 className="ip-merchant-detail__section-title">{label}</h2>
            <div className="ip-merchant-detail__storefront">
              {items.map((item) => (
                <article key={item.id}>
                  <StorefrontItemImage id={item.id} title={item.title} />
                  <h3>{item.title}</h3>
                  {item.description ? <p>{item.description}</p> : null}
                  {item.referencePrice !== null ? (
                    <p>
                      {t('merchants.storeReferencePrice', {
                        defaultValue: 'Reference price',
                      })}{' '}
                      {merchant.currencyCode ? `${merchant.currencyCode} ` : ''}
                      {item.referencePrice}
                    </p>
                  ) : null}
                  {item.expiresAt ? (
                    <p>
                      {t('merchants.storePromotionEnds', {
                        defaultValue: 'Ends',
                      })}{' '}
                      {new Date(item.expiresAt).toLocaleDateString()}
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
          </Card>
        );
      })}

      {/* Packages / service info (display only) */}
      {merchant.packages && merchant.packages.length > 0 && (
        <Card className="ip-merchant-detail__section">
          <h2 className="ip-merchant-detail__section-title">
            {t('merchants.packages')}
          </h2>
          <div className="ip-merchant-detail__packages">
            {merchant.packages.map((pkg) => (
              <div key={pkg.code} className="ip-merchant-detail__package">
                <span className="ip-merchant-detail__package-name">
                  {pkg.name}
                </span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Business Hours Display                                             */
/* ------------------------------------------------------------------ */

interface WeeklyInterval {
  open: string;
  close: string;
}

type WeeklySchedule = Partial<Record<string, WeeklyInterval[]>>;

const DAY_ORDER = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

const DAY_LABELS: Record<string, string> = {
  monday: 'Monday',
  tuesday: 'Tuesday',
  wednesday: 'Wednesday',
  thursday: 'Thursday',
  friday: 'Friday',
  saturday: 'Saturday',
  sunday: 'Sunday',
};

function MerchantBusinessHours({ hours }: { hours: unknown }) {
  const { t } = useTranslation();

  if (!hours || typeof hours !== 'object' || Array.isArray(hours)) {
    return <p className="ip-text-muted">{t('merchants.unknownStatus')}</p>;
  }

  const schedule = hours as WeeklySchedule;
  const hasSchedule = Object.values(schedule).some(Array.isArray);

  if (!hasSchedule) {
    return <p className="ip-text-muted">{t('merchants.unknownStatus')}</p>;
  }

  const today = new Date()
    .toLocaleDateString('en-US', { weekday: 'long' })
    .toLowerCase();

  return (
    <div className="ip-merchant-detail__hours">
      {DAY_ORDER.map((day) => {
        const intervals = schedule[day];
        const isToday = day === today;

        return (
          <div
            key={day}
            className={`ip-merchant-detail__hours-row ${isToday ? 'ip-merchant-detail__hours-row--today' : ''}`}
          >
            <span className="ip-merchant-detail__hours-day">
              {DAY_LABELS[day] ?? day}
              {isToday && <Badge tone="brand">{t('merchants.open')}</Badge>}
            </span>
            <span className="ip-merchant-detail__hours-time">
              {Array.isArray(intervals) && intervals.length > 0
                ? intervals
                    .map((interval) => `${interval.open} – ${interval.close}`)
                    .join(', ')
                : '—'}
            </span>
          </div>
        );
      })}
    </div>
  );
}

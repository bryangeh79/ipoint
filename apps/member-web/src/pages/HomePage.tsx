import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PageHeader, Card, Badge, Skeleton, Alert, Button } from '@ipoint/ui';
import {
  QrCode,
  Store,
  ShieldCheck,
  Wallet,
  Globe,
  MapPin,
  ChevronRight,
  Newspaper,
} from 'lucide-react';
import type {
  MemberHomeContentDto,
  MemberWalletAccountDto,
} from '@ipoint/api-client';
import { apiClient, memberAdsContentApi, memberWalletApi } from '../api/client';
import { trimAmount } from '../utils/amount';

interface ProfileData {
  id: string;
  name?: string | null;
  email: string;
  countryCode?: string;
  marketCode?: string;
  kycStatus: 'not_started' | 'pending' | 'approved' | 'rejected';
  status?: string;
  createdAt: string;
}

interface MemberMarketData {
  currentMarket: { id: string; code: string };
}

type FetchState = 'idle' | 'loading' | 'error' | 'success';
type WalletSummary =
  | { status: 'loading'; marketCode: null }
  | { status: 'error'; marketCode: string | null }
  | {
      status: 'success';
      marketCode: string;
      wallet: MemberWalletAccountDto | null;
    };

function QuickCard({
  icon,
  title,
  description,
  onClick,
  badge,
}: {
  icon: React.ReactNode;
  title: string;
  description?: string;
  onClick?: () => void;
  badge?: React.ReactNode;
}) {
  return (
    <Card
      interactive
      className="ip-quick-card"
      onClick={onClick}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      role={onClick ? 'button' : undefined}
      aria-label={title}
    >
      <div className="ip-quick-card__icon">{icon}</div>
      <div className="ip-quick-card__content">
        <strong>{title}</strong>
        {description && (
          <span className="ip-text-sm ip-text-muted">{description}</span>
        )}
      </div>
      <div className="ip-quick-card__action">
        {badge || <ChevronRight size={18} aria-hidden="true" />}
      </div>
    </Card>
  );
}

export function HomePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [profile, setProfile] = useState<ProfileData | null>(null);
  const [profileError, setProfileError] = useState(false);
  const [profileAttempt, setProfileAttempt] = useState(0);
  const [walletAttempt, setWalletAttempt] = useState(0);
  const [walletSummary, setWalletSummary] = useState<WalletSummary>({
    status: 'loading',
    marketCode: null,
  });
  const [homeContent, setHomeContent] = useState<MemberHomeContentDto | null>(
    null,
  );
  const [contentState, setContentState] = useState<FetchState>('idle');
  useEffect(() => {
    const controller = new AbortController();
    setProfileError(false);
    void apiClient
      .get<ProfileData>('/members/me', { signal: controller.signal })
      .then(
        ({ data }) => {
          if (!controller.signal.aborted) setProfile(data);
        },
        () => {
          if (!controller.signal.aborted) setProfileError(true);
        },
      );
    return () => controller.abort();
  }, [profileAttempt]);

  useEffect(() => {
    const controller = new AbortController();
    setWalletSummary({ status: 'loading', marketCode: null });
    void Promise.allSettled([
      apiClient.get<MemberMarketData>('/members/me/market', {
        signal: controller.signal,
      }),
      memberWalletApi.listWallets(),
    ]).then(([marketResult, walletResult]) => {
      if (controller.signal.aborted) return;
      const market =
        marketResult.status === 'fulfilled'
          ? marketResult.value.data.currentMarket
          : null;
      if (!market?.id || walletResult.status === 'rejected') {
        setWalletSummary({ status: 'error', marketCode: market?.code ?? null });
        return;
      }
      setWalletSummary({
        status: 'success',
        marketCode: market.code,
        wallet:
          walletResult.value.find((wallet) => wallet.marketId === market.id) ??
          null,
      });
    });
    return () => controller.abort();
  }, [walletAttempt]);

  const fetchHomeContent = useCallback(async () => {
    setContentState('loading');
    try {
      setHomeContent(await memberAdsContentApi.home());
      setContentState('success');
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setContentState('error');
    }
  }, []);

  useEffect(() => {
    void fetchHomeContent();
  }, [fetchHomeContent]);

  const kycBadgeTone =
    profile?.kycStatus === 'approved'
      ? 'success'
      : profile?.kycStatus === 'pending'
        ? 'warning'
        : profile?.kycStatus === 'rejected'
          ? 'error'
          : 'neutral';

  const kycBadgeText =
    profile?.kycStatus === 'approved'
      ? t('home.kycApprovedLabel')
      : profile?.kycStatus === 'pending'
        ? t('profile.kycPending')
        : profile?.kycStatus === 'rejected'
          ? t('profile.kycRejected')
          : t('home.kycVerifyNow');
  const wallet =
    walletSummary.status === 'success' ? walletSummary.wallet : null;
  const showHighlights =
    contentState === 'error' ||
    (contentState === 'success' &&
      homeContent &&
      (homeContent.ads.length > 0 || homeContent.articles.length > 0));

  return (
    <div className="ip-home">
      <PageHeader
        title={
          profile?.name
            ? t('home.welcomeMessage', { name: profile.name })
            : t('home.title')
        }
        description={t('home.subtitle')}
      />

      {profile?.status === 'suspended' && (
        <Alert tone="error" title={t('home.accountStatus')}>
          <p>{t('home.accountSuspended')}</p>
        </Alert>
      )}

      <section className="ip-home-balance" aria-labelledby="home-wallet-title">
        <div className="ip-home-balance__header">
          <h2 id="home-wallet-title">
            <Wallet size={18} aria-hidden="true" />
            {t('home.walletTitle')}
          </h2>
          {walletSummary.marketCode && (
            <span className="ip-home-balance__market">
              {walletSummary.marketCode}
            </span>
          )}
        </div>
        {walletSummary.status === 'loading' ? (
          <div
            className="ip-home-balance__loading"
            role="status"
            aria-label={t('common.loading')}
          >
            <Skeleton width="55%" height="40px" />
          </div>
        ) : walletSummary.status === 'error' ? (
          <p role="status">{t('home.walletUnavailable')}</p>
        ) : wallet ? (
          <div>
            <span>{t('wallet.availableBalance')}</span>
            <strong className="ip-home-balance__value">
              {trimAmount(wallet.availableBalance)}
            </strong>
          </div>
        ) : (
          <p role="status">{t('home.walletEmpty')}</p>
        )}
        <div className="ip-home-balance__footer">
          {wallet && (
            <span>
              {t('wallet.pendingBalance')}{' '}
              <strong>{trimAmount(wallet.pendingBalance)}</strong>
            </span>
          )}
          {walletSummary.status === 'error' ? (
            <button
              type="button"
              onClick={() => setWalletAttempt((value) => value + 1)}
            >
              {t('common.retry')}
            </button>
          ) : (
            <button type="button" onClick={() => navigate('/wallet')}>
              {t('home.openWallet')}{' '}
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </section>

      <Button className="ip-home-qr" fullWidth onClick={() => navigate('/qr')}>
        <QrCode size={28} aria-hidden="true" />
        <span>{t('home.myQr')}</span>
        <ChevronRight size={20} aria-hidden="true" />
      </Button>

      {showHighlights && (
        <section
          className={'ip-home-content'}
          aria-labelledby={'home-content-title'}
        >
          <h2 id={'home-content-title'} className={'ip-section-title'}>
            {t('home.marketHighlights')}
          </h2>
          {contentState === 'error' ? (
            <Alert tone={'warning'} title={t('home.contentUnavailable')}>
              <Button
                variant={'secondary'}
                size={'sm'}
                onClick={() => void fetchHomeContent()}
              >
                {t('common.retry')}
              </Button>
            </Alert>
          ) : null}
          {contentState === 'success' &&
            homeContent?.ads.map((ad) => (
              <Card key={ad.public_id} className={'ip-sponsored-banner'}>
                <img
                  src={ad.creative_media_url}
                  alt={ad.creative_alt_text}
                  loading={'lazy'}
                />
                <div className={'ip-sponsored-banner__copy'}>
                  <Badge tone={'warning'}>
                    {ad.sponsor_label || t('home.sponsored')}
                  </Badge>
                  <h3>{ad.title}</h3>
                  {ad.summary ? <p>{ad.summary}</p> : null}
                  {ad.target_url ? (
                    <a
                      href={ad.target_url}
                      target={'_blank'}
                      rel={'noopener noreferrer'}
                    >
                      {t('home.learnMore')}
                    </a>
                  ) : null}
                </div>
              </Card>
            ))}
          {contentState === 'success' &&
            homeContent?.articles.map((article) => (
              <Card key={article.public_id} className={'ip-market-article'}>
                {article.cover_media_url ? (
                  <img
                    src={article.cover_media_url}
                    alt={article.cover_alt_text ?? ''}
                    loading={'lazy'}
                  />
                ) : (
                  <Newspaper size={24} aria-hidden={'true'} />
                )}
                <div>
                  {article.is_promoted ? (
                    <Badge tone={'warning'}>
                      {article.sponsor_label || t('home.promoted')}
                    </Badge>
                  ) : null}
                  <h3>{article.title}</h3>
                  <p>{article.excerpt}</p>
                </div>
              </Card>
            ))}
        </section>
      )}

      {profileError && (
        <Alert tone="error" title={t('common.error')}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setProfileAttempt((value) => value + 1)}
          >
            {t('common.retry')}
          </Button>
        </Alert>
      )}

      <section aria-labelledby="home-actions-title" className="ip-home-actions">
        <h2 id="home-actions-title" className="ip-section-title">
          {t('home.quickActions')}
        </h2>
        <QuickCard
          icon={<Store size={24} />}
          title={t('merchants.title')}
          description={t('home.merchantDiscoveryDescription')}
          onClick={() => navigate('/merchants')}
        />
        <QuickCard
          icon={<ShieldCheck size={24} />}
          title={t('home.kycStatus')}
          description={
            profile?.kycStatus === 'approved'
              ? undefined
              : t('home.kycStatusDescription')
          }
          onClick={() => navigate('/kyc')}
          badge={
            profile ? (
              <Badge tone={kycBadgeTone}>{kycBadgeText}</Badge>
            ) : undefined
          }
        />
      </section>

      <Card>
        <div className="ip-home-market">
          <div className="ip-home-market__item">
            <MapPin size={16} aria-hidden="true" />
            <span>
              {t('home.accountCountryLabel')}:{' '}
              <strong>{profile?.countryCode || '—'}</strong>
            </span>
          </div>
          <div className="ip-home-market__item">
            <Globe size={16} aria-hidden="true" />
            <span>
              {t('home.currentMarketLabel')}:{' '}
              <strong>
                {walletSummary.marketCode ?? profile?.marketCode ?? '—'}
              </strong>
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => navigate('/market')}
            >
              {t('home.switchMarket')}
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

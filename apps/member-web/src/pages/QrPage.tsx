import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { ArrowLeft, QrCode, RefreshCw, ShieldCheck } from 'lucide-react';
import { Alert, Button, Skeleton } from '@ipoint/ui';
import { ApiError, createIdempotencyKey } from '@ipoint/api-client';
import { apiClient } from '../api/client';

interface DisplayQr {
  display_token: string;
  expires_at: string;
}
type Result = { qr: DisplayQr | null };
type Status =
  | 'loading'
  | 'ready'
  | 'missing'
  | 'expired'
  | 'unavailable'
  | 'error';
const endpoint = '/members/me/qr';

export function QrPage() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>('loading');
  const [qr, setQr] = useState<DisplayQr | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const pending = useRef<AbortController | null>(null);
  const attempt = useRef<string | undefined>(undefined);
  const load = useCallback(async (rotate: boolean) => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus('loading');
    setQr(null);
    try {
      const options = { signal: controller.signal };
      const { data } = rotate
        ? await apiClient.post<Result>(
            endpoint,
            {},
            {
              ...options,
              idempotencyKey: (attempt.current ??= createIdempotencyKey()),
            },
          )
        : await apiClient.get<Result>(endpoint, options);
      if (controller.signal.aborted) return;
      attempt.current = undefined;
      if (
        data.qr?.display_token &&
        Date.parse(data.qr.expires_at) > Date.now()
      ) {
        setSecondsLeft(
          Math.ceil((Date.parse(data.qr.expires_at) - Date.now()) / 1000),
        );
        setQr(data.qr);
        setStatus('ready');
      } else {
        setStatus(data.qr ? 'expired' : 'missing');
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      const code =
        error instanceof ApiError
          ? error.status
          : (error as { response?: { status?: number } } | null)?.response
              ?.status;
      setStatus(code === 404 ? 'unavailable' : 'error');
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }, []);

  useEffect(() => {
    void load(false);
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      pending.current?.abort();
      pending.current = null;
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, [load]);

  useEffect(() => {
    if (!qr) return;
    const expiresAt = Date.parse(qr.expires_at);
    let timer: number | undefined;
    const tick = () => {
      window.clearTimeout(timer);
      const remaining = expiresAt - Date.now();
      setSecondsLeft(Math.max(0, Math.ceil(remaining / 1000)));
      if (remaining <= 0) {
        setQr(null);
        setStatus('expired');
      } else {
        timer = window.setTimeout(tick, remaining % 1000 || 1000);
      }
    };
    tick();
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [qr]);

  const canDisplay = online && qr && Date.parse(qr.expires_at) > Date.now();
  const generate = status === 'missing' || status === 'expired';
  const actionLabel = t(
    status === 'error'
      ? 'qr.retry'
      : generate
        ? 'qr.refreshHint'
        : 'qr.refresh',
  );

  return (
    <div className="ip-qr-page">
      <div className="ip-qr-page__header">
        <Link
          className="ip-qr-page__back"
          to="/"
          aria-label={t('qr.backToHome')}
        >
          <ArrowLeft size={22} aria-hidden="true" />
        </Link>
        <h1>{t('qr.title')}</h1>
      </div>
      <section className="ip-qr-card" aria-label={t('qr.scanRegion')}>
        {!online && (
          <Alert tone="warning" title={t('qr.offline')}>
            {t('qr.offlineDescription')}
          </Alert>
        )}
        {status === 'loading' ? (
          <div
            className="ip-qr-card__frame ip-qr-card__frame--loading"
            role="status"
            aria-label={t('qr.loading')}
          >
            <Skeleton width="100%" height="100%" />
          </div>
        ) : canDisplay ? (
          <div className="ip-qr-card__frame">
            <QRCodeSVG
              value={qr.display_token}
              size={240}
              marginSize={4}
              role="img"
              title={t('qr.title')}
            />
          </div>
        ) : (
          <div className="ip-qr-card__placeholder">
            <QrCode size={48} aria-hidden="true" />
            {status === 'error' && online ? (
              <Alert tone="error" title={t('qr.error')}>
                {t('qr.errorDescription')}
              </Alert>
            ) : online && (generate || status === 'unavailable') ? (
              <div role="status">
                <h2>
                  {t(
                    generate
                      ? status === 'expired'
                        ? 'qr.expiredTitle'
                        : 'qr.readyToGenerate'
                      : 'qr.qrNotAvailable',
                  )}
                </h2>
                <p>{t('qr.qrNotAvailableDescription')}</p>
              </div>
            ) : null}
          </div>
        )}
        {canDisplay && (
          <>
            <p className="ip-qr-card__instruction">{t('qr.scanInstruction')}</p>
            <p className="ip-qr-card__timer" role="timer" aria-live="off">
              {t('qr.countdown', { seconds: secondsLeft })}
            </p>
          </>
        )}
      </section>
      <Button
        className="ip-qr-page__action"
        fullWidth
        disabled={!online}
        loading={status === 'loading'}
        loadingLabel={t('qr.loading')}
        onClick={() =>
          void load(generate || status === 'ready' || !!attempt.current)
        }
      >
        <RefreshCw size={18} aria-hidden="true" />
        {actionLabel}
      </Button>
      <p className="ip-qr-page__note">
        <ShieldCheck size={18} aria-hidden="true" />
        {t('qr.codeExpires')}
      </p>
    </div>
  );
}

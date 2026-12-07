import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { Alert, Button, Card, PageHeader, Skeleton } from '@ipoint/ui';
import { ApiError, createIdempotencyKey } from '@ipoint/api-client';
import { apiClient } from '../api/client';

interface DisplayQr {
  display_token: string;
  expires_at: string;
}
type Result = { qr: DisplayQr | null };
type Status = 'loading' | 'ready' | 'missing' | 'unavailable' | 'error';
const endpoint = '/members/me/qr';

export function QrPage() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>('loading');
  const [qr, setQr] = useState<DisplayQr | null>(null);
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
        setQr(data.qr);
        setStatus('ready');
      } else {
        setStatus('missing');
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
    const expire = () => {
      if (Date.parse(qr.expires_at) <= Date.now()) {
        setQr(null);
        setStatus('missing');
      }
    };
    const timer = window.setTimeout(
      expire,
      Math.max(0, Date.parse(qr.expires_at) - Date.now()),
    );
    document.addEventListener('visibilitychange', expire);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', expire);
    };
  }, [qr]);

  return (
    <>
      <PageHeader title={t('qr.title')} />
      <div className="ip-qr-page">
        {!online && (
          <Alert tone="warning" title={t('qr.offline')}>
            {t('qr.offlineDescription')}
          </Alert>
        )}
        <Card className="ip-qr-card">
          {status === 'loading' ? (
            <Skeleton width="240px" height="240px" />
          ) : (
            <>
              {online && qr && Date.parse(qr.expires_at) > Date.now() && (
                <QRCodeSVG
                  value={qr.display_token}
                  size={240}
                  marginSize={4}
                  role="img"
                  title={t('qr.title')}
                />
              )}
              {status === 'error' && (
                <Alert tone="error" title={t('qr.error')}>
                  {t('qr.errorDescription')}
                </Alert>
              )}
              {(status === 'unavailable' || status === 'missing') && (
                <>
                  <h2>{t('qr.qrNotAvailable')}</h2>
                  <p>{t('qr.qrNotAvailableDescription')}</p>
                </>
              )}
              <Button
                disabled={!online}
                aria-label={
                  status === 'error' ? t('qr.retry') : t('qr.refreshHint')
                }
                onClick={() =>
                  void load(
                    status === 'missing' ||
                      status === 'ready' ||
                      !!attempt.current,
                  )
                }
              >
                {status === 'error'
                  ? t('qr.retry')
                  : status === 'missing'
                    ? t('qr.refreshHint')
                    : t('qr.refresh')}
              </Button>
              <p>{t('qr.codeExpires')}</p>
            </>
          )}
        </Card>
      </div>
    </>
  );
}

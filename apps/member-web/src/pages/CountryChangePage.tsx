import { useEffect, useState, useCallback, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import {
  PageHeader,
  Card,
  FormField,
  Select,
  Textarea,
  Button,
  Alert,
  Skeleton,
  Badge,
} from '@ipoint/ui';
import { MapPin, Clock, CheckCircle, XCircle, ArrowRight } from 'lucide-react';
import { ApiError } from '@ipoint/api-client';
import { apiClient } from '../api/client';
import { useAbortController } from '../hooks/useAbortController';
import { isMinLength } from '../utils/validation';

const COUNTRY_CHANGE_PATH = '/members/me/account-country-change';

interface CountryChangeRequest {
  id: string;
  requestedCountry: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  submittedAt: string;
  reviewedAt: string | null;
  reviewReason: string | null;
}

interface ProfileInfo {
  countryCode?: string;
}

const SUPPORTED_COUNTRIES = [
  { code: 'MY', nameKey: 'countryMY' },
  { code: 'SG', nameKey: 'countrySG' },
  { code: 'VN', nameKey: 'countryVN' },
  { code: 'TH', nameKey: 'countryTH' },
  { code: 'ID', nameKey: 'countryID' },
  { code: 'PH', nameKey: 'countryPH' },
];

type FetchState = 'idle' | 'loading' | 'error' | 'success';
type SubmitState = 'idle' | 'submitting' | 'error';

function formatDate(dateStr: string): string {
  try {
    const date = new Date(dateStr);
    return date.toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

const SUBMIT_ERROR_KEYS: Record<string, string> = {
  COUNTRY_CHANGE_COUNTRY_SAME: 'country.sameCountry',
  COUNTRY_CHANGE_INVALID_COUNTRY: 'country.countryUnavailable',
};

export function CountryChangePage() {
  const { t } = useTranslation();
  const abortController = useAbortController();
  const submittedRef = useRef(false);

  const [fetchState, setFetchState] = useState<FetchState>('idle');
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [submitState, setSubmitState] = useState<SubmitState>('idle');
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [currentCountry, setCurrentCountry] = useState<string | null>(null);
  const [request, setRequest] = useState<CountryChangeRequest | null>(null);

  const [targetCountry, setTargetCountry] = useState('');
  const [reason, setReason] = useState('');
  const [fieldError, setFieldError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setFetchState('loading');
    setFetchError(null);
    try {
      const [profileRes, requestsRes] = await Promise.all([
        apiClient.get<ProfileInfo>('/members/me', {
          signal: abortController.signal,
        }),
        apiClient.get<CountryChangeRequest[]>(COUNTRY_CHANGE_PATH, {
          signal: abortController.signal,
        }),
      ]);

      setCurrentCountry(profileRes.data.countryCode ?? null);
      // The API lists the newest request first.
      setRequest(requestsRes.data[0] ?? null);
      setFetchState('success');
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setFetchState('error');
      setFetchError(t('common.error'));
    }
  }, [abortController, t]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const validate = useCallback((): boolean => {
    if (!targetCountry) {
      setFieldError(t('register.countryRequired'));
      return false;
    }
    if (!isMinLength(reason, 10)) {
      setFieldError(t('country.reasonMinLength'));
      return false;
    }
    setFieldError(null);
    return true;
  }, [targetCountry, reason, t]);

  const handleSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault();
      if (submittedRef.current || submitState === 'submitting') return;
      submittedRef.current = true;

      if (!validate()) {
        submittedRef.current = false;
        return;
      }

      setSubmitState('submitting');
      setSubmitError(null);

      try {
        const res = await apiClient.post<CountryChangeRequest>(
          COUNTRY_CHANGE_PATH,
          {
            requested_country: targetCountry,
            reason: reason.trim(),
          },
        );
        setRequest(res.data);
        setSubmitState('idle');
      } catch (err: unknown) {
        const code = err instanceof ApiError ? err.body.code : undefined;
        if (code === 'COUNTRY_CHANGE_ALREADY_PENDING') {
          // Submitted elsewhere: show the request that is already waiting.
          setSubmitError(t('country.duplicatePending'));
          setSubmitState('error');
          await fetchData();
          return;
        }
        setSubmitState('error');
        setSubmitError(
          t(SUBMIT_ERROR_KEYS[code ?? ''] ?? 'country.submitFailed'),
        );
      } finally {
        submittedRef.current = false;
      }
    },
    [targetCountry, reason, validate, submitState, fetchData, t],
  );

  if (fetchState === 'loading') {
    return (
      <>
        <PageHeader title={t('country.title')} />
        <Card>
          <Skeleton width="100%" height="40px" />
          <Skeleton width="100%" height="80px" />
        </Card>
      </>
    );
  }

  if (fetchState === 'error') {
    return (
      <>
        <PageHeader title={t('country.title')} />
        <Alert tone="error" title={t('common.error')}>
          <p>{fetchError}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void fetchData()}
          >
            {t('common.retry')}
          </Button>
        </Alert>
      </>
    );
  }

  const showForm = !request || request.status === 'CANCELLED';

  return (
    <>
      <PageHeader title={t('country.title')} />

      {/* Current Account Country */}
      <Card>
        <div className="ip-country-current">
          <MapPin size={20} aria-hidden="true" />
          <div>
            <span className="ip-country-current__label">
              {t('country.currentCountry')}
            </span>
            <strong>{currentCountry || '—'}</strong>
          </div>
        </div>
      </Card>

      {submitState === 'error' && submitError && (
        <Alert tone="error" title={t('common.error')}>
          <p>{submitError}</p>
        </Alert>
      )}

      {/* Status-based content */}
      {showForm && (
        <>
          {request && (
            <Alert tone="info" title={t('country.cancelledTitle')}>
              <p>{t('country.cancelledDescription')}</p>
            </Alert>
          )}

          <Card>
            <form onSubmit={handleSubmit} noValidate>
              <FormField
                label={t('country.targetCountry')}
                htmlFor="country-target"
                error={fieldError && !targetCountry ? fieldError : undefined}
              >
                <Select
                  id="country-target"
                  value={targetCountry}
                  onChange={(e) => {
                    setTargetCountry(e.target.value);
                    setFieldError(null);
                  }}
                >
                  <option value="">{t('country.selectCountry')}</option>
                  {SUPPORTED_COUNTRIES.filter(
                    (c) => c.code !== currentCountry,
                  ).map((c) => (
                    <option key={c.code} value={c.code}>
                      {t(`country.${c.nameKey}`)} ({c.code})
                    </option>
                  ))}
                </Select>
              </FormField>

              <FormField
                label={t('country.reason')}
                htmlFor="country-reason"
                error={fieldError && targetCountry ? fieldError : undefined}
              >
                <Textarea
                  id="country-reason"
                  value={reason}
                  onChange={(e) => {
                    setReason(e.target.value);
                    setFieldError(null);
                  }}
                  placeholder={t('country.reasonPlaceholder')}
                  rows={4}
                  maxLength={500}
                />
              </FormField>

              <div className="ip-form-actions">
                <Button
                  type="submit"
                  variant="primary"
                  loading={submitState === 'submitting'}
                  loadingLabel={t('country.submitting')}
                  disabled={submitState === 'submitting'}
                  fullWidth
                >
                  {t('country.submit')}
                </Button>
              </div>
            </form>
          </Card>
        </>
      )}

      {request?.status === 'PENDING' && (
        <Card>
          <div className="ip-country-status">
            <Clock size={32} aria-hidden="true" />
            <h3>{t('country.pendingTitle')}</h3>
            <Badge tone="warning">{t('country.pendingStatus')}</Badge>
            <p className="ip-text-sm">
              {t('country.pendingDate', {
                date: formatDate(request.submittedAt),
              })}
            </p>
            <p className="ip-text-sm">
              <ArrowRight size={14} aria-hidden="true" />
              {t('country.targetCountry')}: {request.requestedCountry}
            </p>
          </div>
        </Card>
      )}

      {request?.status === 'APPROVED' && (
        <Card>
          <div className="ip-country-status">
            <CheckCircle size={32} aria-hidden="true" />
            <h3>{t('country.approvedTitle')}</h3>
            <Badge tone="success">{t('profile.kycApproved')}</Badge>
            {request.reviewedAt && (
              <p className="ip-text-sm">
                {t('country.approvedDate', {
                  date: formatDate(request.reviewedAt),
                })}
              </p>
            )}
          </div>
        </Card>
      )}

      {request?.status === 'REJECTED' && (
        <Card>
          <div className="ip-country-status">
            <XCircle size={32} aria-hidden="true" />
            <h3>{t('country.rejectedTitle')}</h3>
            <Badge tone="error">{t('profile.kycRejected')}</Badge>
            {request.reviewReason && (
              <p className="ip-text-sm">
                {t('country.rejectedReason', {
                  reason: request.reviewReason,
                })}
              </p>
            )}
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setRequest(null);
                setSubmitState('idle');
                setTargetCountry('');
                setReason('');
              }}
            >
              {t('country.resubmit')}
            </Button>
          </div>
        </Card>
      )}
    </>
  );
}

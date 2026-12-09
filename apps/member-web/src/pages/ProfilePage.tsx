import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Alert, Badge, Button, Card, PageHeader, Skeleton } from '@ipoint/ui';
import {
  ChevronDown,
  ChevronRight,
  Globe,
  Pencil,
  Settings,
  ShieldCheck,
  UserRound,
} from 'lucide-react';
import { apiClient, memberTeamApi } from '../api/client';

interface MemberSelf {
  email: string;
  name: string | null;
  phone: string | null;
  countryCode: string;
  kycStatus: 'not_started' | 'pending' | 'approved' | 'rejected';
}

interface MemberProfile {
  displayName: string | null;
  phone: string | null;
  birthDate: string | null;
}

interface MemberMarket {
  currentMarket: { code: string; name: string };
}

const KYC_STATUS = {
  approved: { tone: 'success', label: 'profile.kycApproved' },
  pending: { tone: 'warning', label: 'profile.kycPending' },
  rejected: { tone: 'error', label: 'profile.kycRejected' },
  not_started: { tone: 'neutral', label: 'profile.kycNotStarted' },
} as const;

function ProfileLink({
  to,
  icon,
  label,
  children,
}: {
  to: string;
  icon: ReactNode;
  label: string;
  children?: ReactNode;
}) {
  return (
    <Link to={to} className="ip-profile-menu__row">
      <span className="ip-profile-menu__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="ip-profile-menu__label">{label}</span>
      {children}
      <ChevronRight size={17} aria-hidden="true" />
    </Link>
  );
}

export function ProfilePage() {
  const { t } = useTranslation();
  const [member, setMember] = useState<MemberSelf | null>(null);
  const [profile, setProfile] = useState<MemberProfile | null>(null);
  const [market, setMarket] = useState<MemberMarket['currentMarket'] | null>(
    null,
  );
  const [activeAgent, setActiveAgent] = useState(false);
  const [memberError, setMemberError] = useState(false);
  const [profileError, setProfileError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void apiClient
      .get<MemberSelf>('/members/me', { signal })
      .then(({ data }) => {
        if (!signal.aborted) setMember(data);
      })
      .catch(() => {
        if (!signal.aborted) setMemberError(true);
      });

    void apiClient
      .get<MemberProfile>('/members/me/profile', { signal })
      .then(({ data }) => {
        if (!signal.aborted) setProfile(data);
      })
      .catch(() => {
        if (!signal.aborted) setProfileError(true);
      });

    void apiClient
      .get<MemberMarket>('/members/me/market', { signal })
      .then(async ({ data }) => {
        if (signal.aborted || !data.currentMarket) return;
        setMarket(data.currentMarket);
        const status = await memberTeamApi.agentStatus(data.currentMarket.code);
        if (!signal.aborted) {
          setActiveAgent(
            status?.status === 'ACTIVE' &&
              status.market === data.currentMarket.code,
          );
        }
      })
      .catch(() => {
        if (!signal.aborted) setActiveAgent(false);
      });

    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setMemberError(false);
    setProfileError(false);
    setAttempt((count) => count + 1);
  }

  const name = profile?.displayName?.trim() || member?.name?.trim();
  const initial = name ? Array.from(name)[0]?.toLocaleUpperCase() : null;
  const kyc = member ? KYC_STATUS[member.kycStatus] : null;

  return (
    <div className="ip-member-profile">
      <PageHeader title={t('profile.title')} />

      {memberError ? (
        <Alert tone="error" title={t('common.error')}>
          <Button variant="secondary" size="sm" onClick={retry}>
            {t('common.retry')}
          </Button>
        </Alert>
      ) : null}

      {member ? (
        <Card className="ip-profile-hero">
          <div className="ip-profile-avatar" aria-hidden="true">
            {initial || <UserRound size={26} />}
          </div>
          <div className="ip-profile-hero__identity">
            <h2>{name || t('profile.notProvided')}</h2>
            {activeAgent ? (
              <Badge tone="warning">{t('profile.officialAgent')}</Badge>
            ) : null}
          </div>
          <Link
            className="ip-profile-hero__edit"
            to="/profile/edit"
            aria-label={t('profile.edit')}
          >
            <Pencil size={16} aria-hidden="true" />
            {t('profile.editButton')}
          </Link>
        </Card>
      ) : !memberError ? (
        <Card>
          <div aria-label={t('common.loading')}>
            <Skeleton width="100%" height="72px" />
          </div>
        </Card>
      ) : null}

      <Card className="ip-profile-menu">
        {member ? (
          <details className="ip-profile-menu__details">
            <summary className="ip-profile-menu__row">
              <span className="ip-profile-menu__icon" aria-hidden="true">
                <UserRound size={19} />
              </span>
              <span className="ip-profile-menu__label">
                {t('profile.personalInformation')}
              </span>
              <ChevronDown size={17} aria-hidden="true" />
            </summary>
            <div className="ip-profile-menu__information">
              <dl>
                <div>
                  <dt>{t('profile.email')}</dt>
                  <dd>{member.email}</dd>
                </div>
                <div>
                  <dt>{t('profile.phone')}</dt>
                  <dd>{profile?.phone ?? member.phone ?? '—'}</dd>
                </div>
                {profile ? (
                  <div>
                    <dt>{t('profile.birthDate')}</dt>
                    <dd>{profile.birthDate ?? '—'}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>{t('profile.accountCountry')}</dt>
                  <dd>{member.countryCode || '—'}</dd>
                </div>
              </dl>
              {profileError ? (
                <Alert tone="warning" title={t('profile.detailsUnavailable')}>
                  <Button variant="ghost" size="sm" onClick={retry}>
                    {t('common.retry')}
                  </Button>
                </Alert>
              ) : !profile ? (
                <div aria-label={t('common.loading')}>
                  <Skeleton width="45%" height="1.25rem" />
                </div>
              ) : null}
            </div>
          </details>
        ) : null}
        <ProfileLink
          to="/kyc"
          icon={<ShieldCheck size={19} />}
          label={t('profile.kycVerification')}
        >
          {kyc ? <Badge tone={kyc.tone}>{t(kyc.label)}</Badge> : null}
        </ProfileLink>
      </Card>

      <Card className="ip-profile-menu">
        <ProfileLink
          to="/market"
          icon={<Globe size={19} />}
          label={t('profile.currentMarket')}
        >
          {market ? (
            <span className="ip-profile-menu__value">{market.name}</span>
          ) : null}
        </ProfileLink>
        <ProfileLink
          to="/settings"
          icon={<Settings size={19} />}
          label={t('settings.title')}
        />
      </Card>
    </div>
  );
}

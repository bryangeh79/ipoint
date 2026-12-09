import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import wordmark from '../assets/ipoint-wordmark.png';

interface PublicLayoutProps {
  children: ReactNode;
  variant?: 'standard' | 'login';
}

/**
 * Shared brand and form layout for member authentication routes.
 */
export function PublicLayout({
  children,
  variant = 'standard',
}: PublicLayoutProps) {
  const { t } = useTranslation();
  const isLogin = variant === 'login';

  return (
    <main
      className={`ip-member-public-layout${isLogin ? ' ip-member-public-layout--login' : ''}`}
    >
      <div className="ip-member-public-layout__container">
        <div className="ip-member-public-layout__brand">
          <div className="ip-member-public-layout__logo">
            <img
              src={wordmark}
              alt={isLogin ? 'iPoint' : ''}
              width={1672}
              height={941}
            />
          </div>
          {isLogin ? (
            <div className="ip-member-public-layout__intro">
              <p>{t('auth.memberPortal')}</p>
              <p>{t('auth.memberIntro')}</p>
            </div>
          ) : (
            <span className="ip-member-public-layout__label">
              {t('app.name')}
            </span>
          )}
        </div>
        <div className="ip-member-public-layout__card">{children}</div>
      </div>
    </main>
  );
}

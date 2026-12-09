import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from 'react';
import { useNavigate, useSearchParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Input, FormField, Alert, IconButton } from '@ipoint/ui';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { ApiError } from '@ipoint/api-client';
import { isValidEmail } from '../utils/validation';
import { validateReturnUrl } from '../utils/url';
import { useAuth } from '../auth/useAuth';
import { PublicLayout } from '../layouts/PublicLayout';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface LoginState {
  kind: 'form' | 'submitting' | 'error';
  fieldErrors: { email?: string; password?: string };
  globalError: string | null;
  errorTitle: string | null;
}

/* ------------------------------------------------------------------ */
/*  LoginPage                                                          */
/* ------------------------------------------------------------------ */

export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isAuthenticated, login } = useAuth();
  const [searchParams] = useSearchParams();

  const returnUrl = validateReturnUrl(searchParams.get('returnUrl'));

  const [state, setState] = useState<LoginState>({
    kind: 'form',
    fieldErrors: {},
    globalError: null,
    errorTitle: null,
  });
  const [passwordVisible, setPasswordVisible] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Redirect if already authenticated (useEffect to avoid concurrent render hooks mismatch)
  useEffect(() => {
    if (isAuthenticated) {
      void navigate(returnUrl ?? '/', { replace: true });
    }
  }, [isAuthenticated, navigate, returnUrl]);

  const validate = useCallback((): {
    email?: string;
    password?: string;
  } | null => {
    const errors: { email?: string; password?: string } = {};
    const email = emailRef.current?.value?.trim() ?? '';
    const password = passwordRef.current?.value ?? '';

    if (!email) {
      errors.email = t('register.fieldRequired');
    } else if (!isValidEmail(email)) {
      errors.email = t('register.invalidEmail');
    }

    if (!password) {
      errors.password = t('register.fieldRequired');
    }

    return Object.keys(errors).length > 0 ? errors : null;
  }, [t]);

  const handleSubmit = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      if (state.kind === 'submitting') return;

      const fieldErrors = validate();
      if (fieldErrors) {
        setState({
          kind: 'form',
          fieldErrors,
          globalError: null,
          errorTitle: null,
        });
        return;
      }

      const email = emailRef.current?.value?.trim().toLowerCase() ?? '';
      const password = passwordRef.current?.value ?? '';

      setState({
        kind: 'submitting',
        fieldErrors: {},
        globalError: null,
        errorTitle: null,
      });

      try {
        await login(email, password);

        // If login succeeded, redirect
        const target = returnUrl ?? '/';
        void navigate(target, { replace: true });
      } catch (error: unknown) {
        if (error instanceof ApiError) {
          const code = error.body.code;
          const message = Array.isArray(error.body.message)
            ? (error.body.message[0] ?? null)
            : error.body.message;

          // Don't reveal which field is wrong — unified error
          if (code === 'AUTH_INVALID_CREDENTIALS') {
            setState({
              kind: 'error',
              fieldErrors: {},
              globalError: t('auth.invalidCredentials'),
              errorTitle: null,
            });
            return;
          }

          // Account inactive (suspended)
          if (code === 'AUTH_ACCOUNT_INACTIVE') {
            // Backend may send a more specific message
            if (message?.toLowerCase().includes('suspend')) {
              setState({
                kind: 'error',
                fieldErrors: {},
                globalError: t('auth.accountSuspended'),
                errorTitle: null,
              });
              return;
            }
            if (message?.toLowerCase().includes('close')) {
              setState({
                kind: 'error',
                fieldErrors: {},
                globalError: t('auth.accountClosed'),
                errorTitle: null,
              });
              return;
            }
            // Generic inactive
            setState({
              kind: 'error',
              fieldErrors: {},
              globalError: message ?? t('auth.somethingWentWrong'),
              errorTitle: code ?? t('common.error'),
            });
            return;
          }

          if (error.status === 0) {
            setState({
              kind: 'error',
              fieldErrors: {},
              globalError: t('auth.networkError'),
              errorTitle: t('errors.offline'),
            });
            return;
          }

          // Other errors
          setState({
            kind: 'error',
            fieldErrors: {},
            globalError: message ?? t('auth.somethingWentWrong'),
            errorTitle: code ?? t('common.error'),
          });
          return;
        }

        // Non-ApiError (programming error)
        setState({
          kind: 'error',
          fieldErrors: {},
          globalError: t('auth.somethingWentWrong'),
          errorTitle: t('common.error'),
        });
      }
    },
    [state.kind, validate, login, navigate, returnUrl, t],
  );

  const handleRetry = useCallback(() => {
    setState({
      kind: 'form',
      fieldErrors: {},
      globalError: null,
      errorTitle: null,
    });
  }, []);

  const isSubmitting = state.kind === 'submitting';

  return (
    <PublicLayout variant="login">
      <h1 className="ip-member-login__title">{t('auth.login')}</h1>

      {/* Error */}
      {state.kind === 'error' && (
        <Alert tone="error" className="ip-mb-3">
          <p>{state.globalError}</p>
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRetry}
            className="ip-mt-2"
          >
            {t('common.retry')}
          </Button>
        </Alert>
      )}

      <form
        className="ip-member-login__form"
        onSubmit={handleSubmit}
        noValidate
      >
        {/* Email */}
        <FormField
          label={t('auth.email')}
          htmlFor="login-email"
          error={state.fieldErrors.email}
        >
          <Input
            ref={emailRef}
            id="login-email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={t('auth.emailPlaceholder')}
            error={!!state.fieldErrors.email}
            disabled={isSubmitting}
            required
          />
        </FormField>

        {/* Password */}
        <FormField
          label={t('auth.password')}
          htmlFor="login-password"
          error={state.fieldErrors.password}
        >
          <div className="ip-member-login__password">
            <Input
              ref={passwordRef}
              id="login-password"
              type={passwordVisible ? 'text' : 'password'}
              autoComplete="current-password"
              autoCapitalize="none"
              spellCheck={false}
              error={!!state.fieldErrors.password}
              disabled={isSubmitting}
              required
            />
            <IconButton
              className="ip-member-login__password-toggle"
              type="button"
              label={t(
                passwordVisible ? 'auth.hidePassword' : 'auth.showPassword',
              )}
              icon={
                passwordVisible ? (
                  <EyeOff size={19} aria-hidden="true" />
                ) : (
                  <Eye size={19} aria-hidden="true" />
                )
              }
              aria-controls="login-password"
              disabled={isSubmitting}
              onClick={() => setPasswordVisible((visible) => !visible)}
            />
          </div>
        </FormField>

        <Link className="ip-member-login__recovery" to="/forgot-password">
          {t('auth.forgotPassword')}
        </Link>

        {/* Submit */}
        <Button
          type="submit"
          variant="primary"
          fullWidth
          loading={isSubmitting}
          loadingLabel={t('auth.loginSubmitting')}
          disabled={isSubmitting}
          className="ip-member-login__submit"
        >
          {t('auth.loginButton')}
          <ArrowRight size={17} aria-hidden="true" />
        </Button>
      </form>

      {/* Links */}
      <div className="ip-member-login__register">
        <span>{t('auth.noAccount')}</span>
        <Link to="/register">{t('auth.register')}</Link>
      </div>
    </PublicLayout>
  );
}

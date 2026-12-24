import {
  ApiError,
  createIdempotencyKey,
  describeApiError,
  type MerchantStoreDto,
} from '@ipoint/api-client';
import { loadedBuild } from '@ipoint/ui/loaded-build';
import {
  merchantActivityFields,
  type MerchantApplicationActivity,
  type MerchantBusinessMode,
} from '@ipoint/types';
import {
  ArrowLeft,
  ChevronRight,
  CircleCheck,
  Eye,
  EyeOff,
  House,
  Megaphone,
  MoreHorizontal,
  ScanLine,
  Wallet,
} from 'lucide-react';
import {
  Alert,
  AppShell,
  Badge,
  BottomNavigation,
  Button,
  Card,
  EmptyState,
  FormField,
  Input,
  PageHeader,
  SideNavigation,
  Skeleton,
  Table,
  Textarea,
  TopBar,
  type NavigationItem,
} from '@ipoint/ui';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';

import { api, merchantTransactionApi } from './api/client';
import { money, trimAmount } from './amount';
import ipointWordmark from './assets/ipoint-wordmark.png';
import ipointIcon from './assets/ipoint-icon.png';
import { MerchantIndustryFields } from './merchant-industry-fields';
import {
  announceAccount,
  onOtherTabAccountChange,
  loadStores,
  rememberStore,
  savePage,
  savedPage,
  startSession,
  type MerchantContext,
  type StoreAccess,
} from './merchant-session';
import {
  CurrentStore,
  RegistrationMarketField,
  StoreChooser,
} from './store-chooser';
import { StorefrontPage, WalletTopups } from './merchant-commerce';
import { useMerchantMobile } from './mobile';
import { OpeningHoursHint, OpeningHoursPage } from './opening-hours';
import { StoreDetailsPage } from './store-details';
import { StoreListingStatus } from './store-listing';
import { TransactionsPage } from './transactions-page';

type MerchantPage =
  | 'overview'
  | 'access'
  | 'profile'
  | 'store-details'
  | 'opening-hours'
  | 'verification'
  | 'packages'
  | 'transactions'
  | 'mcp'
  | 'ads'
  | 'stores'
  | 'more';
type JsonRecord = Record<string, unknown>;
interface SessionNotice {
  tone: 'info' | 'warning' | 'error';
  title: string;
  detail: string;
}

const signedOutElsewhere = 'SIGNED_OUT_IN_ANOTHER_TAB';
function endedSessionNotice(code?: string): SessionNotice {
  if (code === 'SESSION_ACCOUNT_CHANGED')
    return {
      tone: 'warning',
      title: 'Another account signed in',
      detail:
        'Someone signed in with a different account in another tab. Sign in again to continue here.',
    };
  if (code === signedOutElsewhere)
    return {
      tone: 'info',
      title: 'Signed out',
      detail: 'You signed out in another tab.',
    };
  return {
    tone: 'error',
    title: 'Session expired',
    detail: 'Sign in again to continue.',
  };
}

async function signIn(email: string, password: string) {
  const { accountId } = await api.login(email, password);
  if (accountId) announceAccount(accountId);
}

const navigation: ReadonlyArray<NavigationItem> = [
  { id: 'overview', label: 'Overview' },
  { id: 'access', label: 'Access' },
  { id: 'profile', label: 'Profile' },
  { id: 'store-details', label: 'Store details' },
  { id: 'opening-hours', label: 'Opening hours' },
  { id: 'verification', label: 'Verification' },
  { id: 'packages', label: 'Packages' },
  { id: 'transactions', label: 'Transactions' },
  { id: 'mcp', label: 'MCP' },
  { id: 'ads', label: 'Storefront' },
];
function isMerchantPage(value: string | null): value is MerchantPage {
  return value === 'more' || navigation.some(({ id }) => id === value);
}
const salesPages: ReadonlyArray<MerchantPage> = [
  'transactions',
  'access',
  'stores',
  'more',
];
/** The page to show: staff who only handle sales go to Transactions instead. */
function pageFor(page: MerchantPage, access?: StoreAccess): MerchantPage {
  return access === 'sales' && !salesPages.includes(page)
    ? 'transactions'
    : page;
}
const mobileNavigation: ReadonlyArray<NavigationItem> = [
  { id: 'overview', label: 'Home', icon: <House size={20} /> },
  { id: 'transactions', label: 'Transaction', icon: <ScanLine size={20} /> },
  { id: 'mcp', label: 'Wallet', icon: <Wallet size={20} /> },
  { id: 'ads', label: 'Ads', icon: <Megaphone size={20} /> },
  { id: 'more', label: 'More', icon: <MoreHorizontal size={20} /> },
].map((item) => ({ ...item, href: `#${item.id}` }));

export function MerchantApp() {
  const mobile = useMerchantMobile();
  const [requestedPage, setPageState] = useState<MerchantPage>('overview');
  const [startCheckout, setStartCheckout] = useState(false);
  const [sessionVersion, setSessionVersion] = useState(0);
  /** The open store. The server has listed it for this account. */
  const [store, setStore] = useState<MerchantStoreDto>();
  const [stores, setStores] = useState<MerchantStoreDto[]>();
  const [storesFailed, setStoresFailed] = useState(false);
  /** Goes up with every read, so a late answer of an earlier one is dropped. */
  const storesRead = useRef(0);
  const branchId = store?.branch_id;
  const marketId = store?.market_id;
  const context = useMemo(
    () => (branchId && marketId ? { branchId, marketId } : undefined),
    [branchId, marketId],
  );
  const several = (stores?.length ?? 0) > 1;
  const [notice, setNotice] = useState<SessionNotice>();
  const forcedState = new URLSearchParams(window.location.search).get('state');
  const [start, setStart] = useState<'restoring' | 'unavailable' | 'ready'>(
    forcedState ? 'ready' : 'restoring',
  );
  const page = pageFor(requestedPage, store?.access);
  const allowed = ({ id }: NavigationItem) =>
    pageFor(id as MerchantPage, store?.access) === id &&
    // Without a store there is only the choice of one and the sign-in.
    (!api.tokens ||
      store !== undefined ||
      id === 'overview' ||
      id === 'access');
  const items = navigation
    .filter(allowed)
    .map((item) => ({ ...item, href: `#${item.id}` }));

  const setPage = useCallback((next: MerchantPage) => {
    savePage(next);
    setPageState(next);
  }, []);
  /** Leaves nothing of the ended sign-in on the screen. */
  const showSignIn = useCallback((reason?: SessionNotice) => {
    savePage(null);
    setPageState('access');
    setStartCheckout(false);
    storesRead.current += 1;
    setStore(undefined);
    setStores(undefined);
    setStoresFailed(false);
    setNotice(reason);
    setStart('ready');
    setSessionVersion((value) => value + 1);
  }, []);

  useEffect(() => {
    api.onSessionExpired = (code) => showSignIn(endedSessionNotice(code));
    const stop = onOtherTabAccountChange((accountId) => {
      if (api.tokens)
        api.clearSession(
          accountId ? 'SESSION_ACCOUNT_CHANGED' : signedOutElsewhere,
        );
    });
    return () => {
      api.onSessionExpired = null;
      stop();
    };
  }, [showSignIn]);

  useEffect(() => {
    if (start !== 'restoring') return;
    let active = true;
    void startSession().then((result) => {
      if (!active) return;
      if (result.state === 'restored') {
        const last = savedPage();
        if (result.store) rememberStore(result.store);
        setStores(result.stores);
        setStore(result.store);
        if (isMerchantPage(last) && last !== 'access') setPageState(last);
        setStart('ready');
      } else if (result.state === 'unavailable') setStart('unavailable');
      else {
        setPageState('access');
        setStart('ready');
      }
    });
    return () => {
      active = false;
    };
  }, [start]);

  useEffect(() => {
    if (start !== 'unavailable') return;
    const retry = () => setStart('restoring');
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [start]);

  const signOut = async () => {
    const told = api.logout();
    announceAccount(null);
    showSignIn({
      tone: 'info',
      title: 'Signed out',
      detail: 'You are signed out on this device.',
    });
    if (await told) return;
    setNotice({
      tone: 'warning',
      title: 'Signed out on this device',
      detail:
        'iPoint could not be reached. The sign-out finishes when this app is opened with a connection.',
    });
  };

  /** After a sign-in: nothing of the store before it stays. */
  const enterStore = async (preferred?: string) => {
    const read = (storesRead.current += 1);
    setStore(undefined);
    setStores(undefined);
    setStoresFailed(false);
    try {
      const found = await loadStores(preferred);
      if (read !== storesRead.current) return;
      if (found.store) rememberStore(found.store);
      setStores(found.stores);
      setStore(found.store);
    } catch {
      if (read === storesRead.current) setStoresFailed(true);
    }
  };
  /** Reads the list again, for example after access was given or removed. */
  const refreshStores = async () => {
    const read = (storesRead.current += 1);
    setStoresFailed(false);
    try {
      const { stores: found } = await loadStores();
      if (read !== storesRead.current) return;
      setStores(found);
      setStore((open) =>
        found.find((item) => item.branch_id === open?.branch_id),
      );
    } catch {
      if (read === storesRead.current) setStoresFailed(true);
    }
  };
  const chooseStore = (next: MerchantStoreDto) => {
    storesRead.current += 1;
    rememberStore(next);
    setStore(next);
    setStartCheckout(false);
    setPage('overview');
  };
  const openPage = (next: MerchantPage) => {
    if (next === 'stores') void refreshStores();
    setStartCheckout(false);
    setPage(next);
    if (api.tokens) setNotice(undefined);
  };
  const navigate = (item: NavigationItem) => openPage(item.id as MerchantPage);
  const signInScreen =
    mobile && (!api.tokens || page === 'access') && !forcedState;

  if (start !== 'ready')
    return (
      <AppShell
        className="merchant-app merchant-app--starting"
        topBar={<TopBar brand={<TopBrand />} />}
      >
        {start === 'restoring' ? (
          <Loading />
        ) : (
          <EmptyState
            title="iPoint cannot be reached"
            description="You may still be signed in. Check the connection and try again."
            action={
              <Button onClick={() => setStart('restoring')}>Try again</Button>
            }
          />
        )}
      </AppShell>
    );

  return (
    <AppShell
      className={`merchant-app${signInScreen ? ' merchant-app--access' : ''}`}
      topBar={
        <TopBar
          brand={<TopBrand />}
          actions={
            <div className="merchant-top-actions">
              {store && !forcedState ? (
                <CurrentStore
                  store={store}
                  several={several}
                  onChange={() => openPage('stores')}
                />
              ) : null}
              {!mobile ? (
                <Badge tone={api.tokens ? 'success' : 'warning'}>
                  {api.tokens ? 'Live API' : 'Sign in'}
                </Badge>
              ) : null}
            </div>
          }
        />
      }
      sideNavigation={
        <SideNavigation
          items={items}
          activeId={page}
          onNavigate={navigate}
          label="Merchant navigation"
        />
      }
      bottomNavigation={
        api.tokens && store && !signInScreen ? (
          <BottomNavigation
            items={mobileNavigation.filter(allowed)}
            activeId={
              [
                'profile',
                'store-details',
                'opening-hours',
                'verification',
                'packages',
                'stores',
              ].includes(page)
                ? 'more'
                : page
            }
            onNavigate={navigate}
            label="Merchant mobile navigation"
          />
        ) : undefined
      }
    >
      {notice ? (
        <Alert tone={notice.tone} title={notice.title}>
          {notice.detail}
        </Alert>
      ) : null}
      {forcedState ? (
        <ForcedState state={forcedState} />
      ) : (
        <MerchantPageView
          // Another store starts every page, form and sale from nothing.
          key={`${page}-${sessionVersion}-${startCheckout}-${page === 'access' ? '' : branchId}`}
          page={page}
          context={context}
          access={store?.access}
          mobile={mobile}
          startCheckout={startCheckout}
          stores={stores}
          storesFailed={storesFailed}
          onSignedIn={enterStore}
          onChooseStore={chooseStore}
          onStoresChanged={() => void (store ? refreshStores() : enterStore())}
          onSignOut={() => void signOut()}
          onNavigate={openPage}
          onCheckout={() => {
            setStartCheckout(true);
            setPage('transactions');
          }}
        />
      )}
      {!forcedState && (page === 'more' || (!mobile && page === 'access')) && (
        <small className="merchant-muted">
          Version {loadedBuild.version} · Build {loadedBuild.buildId}
        </small>
      )}
    </AppShell>
  );
}

function TopBrand() {
  return (
    <span className="merchant-top-brand">
      <img src={ipointIcon} alt="" width={36} height={36} />
      <span>iPoint Merchant</span>
    </span>
  );
}

function MerchantPageView(props: {
  page: MerchantPage;
  context?: MerchantContext;
  access?: StoreAccess;
  stores?: MerchantStoreDto[];
  storesFailed: boolean;
  mobile: boolean;
  startCheckout: boolean;
  onSignedIn: (preferred?: string) => Promise<void>;
  onChooseStore: (store: MerchantStoreDto) => void;
  /** Something about the stores may have changed: read them again. */
  onStoresChanged: () => void;
  onSignOut: () => void;
  onNavigate: (page: MerchantPage) => void;
  onCheckout: () => void;
}) {
  if (props.page === 'access' || (props.mobile && !api.tokens))
    return <AccessPage {...props} />;
  if (!api.tokens)
    return <SignInRequired onSignIn={() => props.onNavigate('access')} />;
  if (!props.context || props.page === 'stores')
    return (
      <StoreChooser
        stores={props.stores}
        failed={props.storesFailed}
        current={props.context?.branchId}
        onChoose={props.onChooseStore}
        onRetry={props.onStoresChanged}
        onSignOut={props.onSignOut}
      />
    );
  switch (props.page) {
    case 'profile':
      return (
        <ProfilePage context={props.context} onSaved={props.onStoresChanged} />
      );
    case 'store-details':
      return (
        <StoreDetailsPage
          key={props.context.branchId}
          context={props.context}
        />
      );
    case 'opening-hours':
      return (
        <OpeningHoursPage
          key={props.context.branchId}
          context={props.context}
        />
      );
    case 'verification':
      return <VerificationPage context={props.context} />;
    case 'packages':
      return <PackagesPage context={props.context} />;
    case 'transactions':
      return (
        <TransactionsPage
          context={props.context}
          mobile={props.mobile}
          startCheckout={props.startCheckout}
        />
      );
    case 'mcp':
      return (
        <McpPage
          key={props.context.branchId}
          context={props.context}
          mobile={props.mobile}
        />
      );
    case 'ads':
      return (
        <StorefrontPage
          key={props.context.branchId}
          context={props.context}
          onNavigate={props.onNavigate}
        />
      );
    case 'more':
      return (
        <MerchantMore
          access={props.access}
          several={(props.stores?.length ?? 0) > 1}
          onNavigate={props.onNavigate}
        />
      );
    default:
      return (
        <OverviewPage
          context={props.context}
          mobile={props.mobile}
          onNavigate={props.onNavigate}
          onCheckout={props.onCheckout}
        />
      );
  }
}

function AccessPage(props: {
  mobile: boolean;
  onSignedIn: (preferred?: string) => Promise<void>;
  onSignOut: () => void;
  onNavigate: (page: MerchantPage) => void;
}) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const [otp, setOtp] = useState<{ id: string; code: string }>();
  const [marketsVersion, setMarketsVersion] = useState(0);
  const register: typeof api.request = async (path, options) => {
    try {
      return await api.request(path, options);
    } catch (caught) {
      // The market was closed in the meantime: offer the current ones.
      if (
        caught instanceof ApiError &&
        caught.body.code === 'MERCHANT_MARKET_INVALID'
      )
        setMarketsVersion((value) => value + 1);
      throw caught;
    }
  };
  const [resetOtp, setResetOtp] = useState<{ id: string; code: string }>();
  const run = async (operation: () => Promise<void>) => {
    setError(undefined);
    setNotice('');
    try {
      await operation();
    } catch (caught) {
      setError(caught);
    }
  };
  return (
    <>
      {props.mobile ? (
        <header className="merchant-access-header">
          {mode !== 'login' || api.tokens ? (
            <button
              type="button"
              className="merchant-back"
              aria-label="Back"
              onClick={() => {
                setError(undefined);
                setNotice('');
                if (mode === 'login') props.onNavigate('more');
                else setMode('login');
              }}
            >
              <ArrowLeft size={20} />
            </button>
          ) : null}
          {mode === 'login' ? (
            <div className="merchant-login-brand">
              <img
                src={ipointWordmark}
                alt="iPoint"
                width={1672}
                height={941}
              />
              <small>Merchant</small>
            </div>
          ) : (
            <Wordmark />
          )}
          <h1>
            {mode === 'login'
              ? 'Welcome Back'
              : mode === 'register'
                ? 'Create Account'
                : 'Reset Password'}
          </h1>
          {mode === 'login' ? <p>Login to your account</p> : null}
        </header>
      ) : (
        <PageHeader
          eyebrow="Secure merchant access"
          title="Account access"
          description="Registration, OTP verification, login, refresh, and password recovery use the live Auth API."
        />
      )}
      {error ? <ErrorAlert error={error} /> : null}
      {notice ? (
        <Alert tone="success" title="Request completed">
          {notice}
        </Alert>
      ) : null}
      <div
        className={
          props.mobile ? 'merchant-access-forms' : 'merchant-two-column'
        }
      >
        {!props.mobile || mode === 'login' ? (
          <Card>
            {!props.mobile ? <SectionHeading title="Login" /> : null}
            <LiveForm
              submitLabel="Login"
              onSubmit={(data) =>
                run(async () => {
                  await signIn(text(data, 'email'), text(data, 'password'));
                  await props.onSignedIn();
                  props.onNavigate('overview');
                })
              }
            >
              <Field name="email" label="Login email" type="email" required />
              {props.mobile ? (
                <FormField label="Password" htmlFor="merchant-login-password">
                  <div className="merchant-password-control">
                    <Input
                      id="merchant-login-password"
                      name="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      autoCapitalize="none"
                      spellCheck={false}
                      required
                      minLength={12}
                    />
                    <button
                      type="button"
                      className="merchant-back"
                      aria-label={
                        showPassword ? 'Hide password' : 'Show password'
                      }
                      aria-controls="merchant-login-password"
                      onClick={() => setShowPassword(!showPassword)}
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </FormField>
              ) : (
                <Field
                  name="password"
                  label="Password"
                  type="password"
                  required
                  minLength={12}
                />
              )}
              {props.mobile ? (
                <button
                  type="button"
                  className="merchant-text-action merchant-forgot"
                  onClick={() => setMode('reset')}
                >
                  Forgot Password?
                </button>
              ) : null}
            </LiveForm>
            {props.mobile ? (
              <p className="merchant-register-link">
                Don’t have an account?{' '}
                <button
                  type="button"
                  className="merchant-text-action"
                  onClick={() => setMode('register')}
                >
                  Register
                </button>
              </p>
            ) : null}
            {api.tokens ? (
              <Button variant="secondary" onClick={props.onSignOut}>
                Sign out
              </Button>
            ) : null}
          </Card>
        ) : null}
        {!props.mobile || mode === 'register' ? (
          <Card>
            {!props.mobile ? (
              <SectionHeading title="Register merchant" />
            ) : null}
            <LiveForm
              submitLabel={otp ? 'Verify OTP and register' : 'Issue email OTP'}
              onSubmit={(data) =>
                run(async () => {
                  const email = text(data, 'email');
                  if (!otp) {
                    const issued = await api.request<{
                      otp_id: string;
                      development_code?: string;
                    }>('/auth/otp/issue', {
                      method: 'POST',
                      anonymous: true,
                      body: {
                        destination: email,
                        purpose: 'EMAIL_VERIFICATION',
                      },
                    });
                    setOtp({
                      id: issued.otp_id,
                      code: issued.development_code ?? '',
                    });
                    setNotice(
                      'OTP issued. Enter the delivered code and submit again.',
                    );
                    return;
                  }
                  const code = text(data, 'otpCode') || otp.code;
                  await api.request('/auth/otp/verify', {
                    method: 'POST',
                    anonymous: true,
                    body: { otp_id: otp.id, code },
                  });
                  const registered = await register<{ branch_id: string }>(
                    '/merchant/register',
                    {
                      method: 'POST',
                      anonymous: true,
                      idempotencyKey: createIdempotencyKey(),
                      body: {
                        email,
                        password: text(data, 'password'),
                        otp_id: otp.id,
                        otp_code: code,
                        market_id: text(data, 'marketId'),
                        account_country: text(data, 'country'),
                        channel: text(data, 'channel'),
                        display_name: text(data, 'displayName'),
                        phone: text(data, 'phone') || undefined,
                        terms_version: text(data, 'termsVersion'),
                        locale: 'en-MY',
                      },
                    },
                  );
                  setOtp(undefined);
                  try {
                    await signIn(email, text(data, 'password'));
                  } catch {
                    setMode('login');
                    setNotice(
                      'Your business is registered. Log in with your email and password to open it.',
                    );
                    return;
                  }
                  await props.onSignedIn(registered.branch_id);
                  props.onNavigate('profile');
                })
              }
            >
              <Field name="email" label="Email" type="email" required />
              <Field
                name="password"
                label="Password"
                type="password"
                required
                minLength={12}
              />
              <Field
                name="displayName"
                label="Business display name"
                required
              />
              <Field name="phone" label="Phone" />
              <RegistrationMarketField version={marketsVersion} />
              <Field
                name="country"
                label="Account country"
                defaultValue="MY"
                required
                maxLength={2}
              />
              <Field
                name="channel"
                label="Channel"
                defaultValue="web"
                required
              />
              <Field
                name="termsVersion"
                label="Terms version"
                defaultValue="merchant-terms-v1"
                required
              />
              {otp ? (
                <Field
                  name="otpCode"
                  label="OTP code"
                  defaultValue={otp.code}
                  required
                />
              ) : null}
            </LiveForm>
          </Card>
        ) : null}
        {!props.mobile || mode === 'reset' ? (
          <Card>
            {!props.mobile ? <SectionHeading title="Password reset" /> : null}
            <LiveForm
              submitLabel={
                resetOtp ? 'Verify and reset password' : 'Issue reset OTP'
              }
              onSubmit={(data) =>
                run(async () => {
                  const email = text(data, 'email');
                  if (!resetOtp) {
                    const issued = await api.request<{
                      otp_id: string;
                      development_code?: string;
                    }>('/auth/otp/issue', {
                      method: 'POST',
                      anonymous: true,
                      body: { destination: email, purpose: 'PASSWORD_RESET' },
                    });
                    setResetOtp({
                      id: issued.otp_id,
                      code: issued.development_code ?? '',
                    });
                    setNotice('Password reset OTP issued.');
                    return;
                  }
                  const code = text(data, 'otpCode') || resetOtp.code;
                  await api.request('/auth/otp/verify', {
                    method: 'POST',
                    anonymous: true,
                    body: { otp_id: resetOtp.id, code },
                  });
                  await api.request('/auth/password/reset', {
                    method: 'POST',
                    anonymous: true,
                    body: {
                      otp_id: resetOtp.id,
                      new_password: text(data, 'newPassword'),
                    },
                  });
                  setNotice('Password reset completed.');
                  setResetOtp(undefined);
                })
              }
            >
              <Field name="email" label="Login email" type="email" required />
              {resetOtp ? (
                <>
                  <Field
                    name="otpCode"
                    label="OTP code"
                    defaultValue={resetOtp.code}
                    required
                  />
                  <Field
                    name="newPassword"
                    label="New password"
                    type="password"
                    required
                    minLength={12}
                  />
                </>
              ) : null}
            </LiveForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}

function MerchantMore({
  access,
  several,
  onNavigate,
}: {
  access?: StoreAccess;
  several: boolean;
  onNavigate: (page: MerchantPage) => void;
}) {
  const sections: Array<{ page: MerchantPage; label: string }> = [
    ...(several ? [{ page: 'stores' as const, label: 'Change store' }] : []),
    { page: 'profile', label: 'Merchant Profile' },
    { page: 'store-details', label: 'Store details' },
    { page: 'opening-hours', label: 'Opening hours' },
    { page: 'ads', label: 'Store content' },
    { page: 'verification', label: 'KYC Verification' },
    { page: 'packages', label: 'Service Fee Profiles' },
    { page: 'access', label: 'Account Access' },
  ];
  return (
    <section className="merchant-phone-section">
      <PageHeader title="More" />
      <Card className="merchant-more">
        {sections
          .filter(({ page }) => pageFor(page, access) === page)
          .map(({ page, label }) => (
            <button type="button" key={page} onClick={() => onNavigate(page)}>
              {label}
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          ))}
      </Card>
    </section>
  );
}

function OverviewPage({
  context,
  mobile,
  onNavigate,
  onCheckout,
}: {
  context: MerchantContext;
  mobile: boolean;
  onNavigate: (page: MerchantPage) => void;
  onCheckout: () => void;
}) {
  const resource = useLiveResource(async () => {
    const options = { marketId: context.marketId };
    const [profile, application, kyc, packages, mcp] = await Promise.all([
      api.request<JsonRecord>(
        `/merchant/branches/${context.branchId}/profile`,
        options,
      ),
      api.request<JsonRecord>(
        `/merchant/branches/${context.branchId}/application`,
        options,
      ),
      api.request<JsonRecord>(
        `/merchant/branches/${context.branchId}/kyc`,
        options,
      ),
      api.request<JsonRecord>(
        `/merchant/branches/${context.branchId}/packages`,
        options,
      ),
      api.request<JsonRecord>(
        `/merchant/branches/${context.branchId}/mcp`,
        options,
      ),
    ]);
    return { profile, application, kyc, packages, mcp };
  }, [context.branchId, context.marketId]);
  return (
    <ResourceBoundary
      resource={resource}
      emptyMessage="No merchant branch data is available."
    >
      {(data) =>
        mobile ? (
          <MobileOverview
            context={context}
            {...data}
            onNavigate={onNavigate}
            onCheckout={onCheckout}
            onRefresh={resource.reload}
          />
        ) : (
          <>
            <PageHeader
              eyebrow={`Branch ${context.branchId}`}
              title={display(
                data.profile.display_name ?? data.profile.name,
                'Merchant overview',
              )}
              description="Live onboarding, package, and MCP state from PostgreSQL-backed APIs."
              actions={
                <>
                  <Button
                    className="merchant-scan-shortcut"
                    onClick={onCheckout}
                  >
                    <ScanLine size={20} aria-hidden="true" />
                    Scan Member QR
                  </Button>
                  <Button variant="secondary" onClick={resource.reload}>
                    Refresh
                  </Button>
                </>
              }
            />
            <div className="merchant-stat-grid">
              <LiveCard
                title="Operational status"
                value={display(
                  data.application.operational_status ??
                    data.profile.operational_status ??
                    data.profile.status,
                  'Pending',
                ).replaceAll('_', ' ')}
              />
              <LiveCard
                title="Application"
                value={nestedStatus(data.application)}
              />
              <LiveCard title="KYC" value={nestedStatus(data.kyc)} />
              <LiveCard
                title="MCP available"
                value={mcpAmount(data.mcp.available_balance)}
              />
            </div>
            <StoreListingStatus
              context={context}
              storeStatus={storeStatus(data.application, data.profile)}
              onNavigate={onNavigate}
            />
            <OpeningHoursHint
              saved={data.profile.business_hours}
              onOpen={() => onNavigate('opening-hours')}
            />
            <Card>
              <SectionHeading title="Activation evidence" />
              <JsonDetails value={data} />
            </Card>
          </>
        )
      }
    </ResourceBoundary>
  );
}

function storeStatus(
  application: JsonRecord,
  profile: JsonRecord,
): string | undefined {
  const status = application.operational_status ?? profile.operational_status;
  return typeof status === 'string' ? status : undefined;
}

function MobileOverview({
  context,
  profile,
  application,
  kyc,
  mcp,
  onNavigate,
  onCheckout,
  onRefresh,
}: {
  context: MerchantContext;
  profile: JsonRecord;
  application: JsonRecord;
  kyc: JsonRecord;
  mcp: JsonRecord;
  onNavigate: (page: MerchantPage) => void;
  onCheckout: () => void;
  onRefresh: () => void;
}) {
  const recent = useLiveResource(
    () => merchantTransactionApi.list({ branchId: context.branchId, limit: 3 }),
    [context.branchId],
  );
  const operationalStatus = storeStatus(application, profile);
  const status = display(operationalStatus, 'Unknown');
  const balance = display(mcp.available_balance);
  const ready = status === 'ACTIVE';
  return (
    <div className="merchant-home">
      <header className="merchant-home-title">
        <div>
          <p>Merchant Dashboard</p>
          <h1>
            {display(
              profile.display_name ?? profile.name,
              recent.data?.items[0]?.merchant.branchName ?? 'Welcome Back',
            )}
          </h1>
        </div>
        <button
          className="merchant-text-action"
          type="button"
          onClick={() => {
            onRefresh();
            recent.reload();
          }}
        >
          Refresh
        </button>
      </header>
      <Button
        className="merchant-scan-shortcut"
        size="lg"
        fullWidth
        onClick={onCheckout}
      >
        <ScanLine size={24} aria-hidden="true" />
        Scan Member QR
      </Button>
      <Card
        className={`merchant-health${ready ? ' merchant-health--active' : ''}`}
      >
        <div>
          <p>Merchant Health</p>
          <strong>{ready ? 'Active' : status.replaceAll('_', ' ')}</strong>
          <small>
            Application: {nestedStatus(application)} · KYC: {nestedStatus(kyc)}
          </small>
        </div>
        {ready ? <CircleCheck size={25} aria-hidden="true" /> : null}
      </Card>
      <StoreListingStatus
        context={context}
        storeStatus={operationalStatus}
        onNavigate={onNavigate}
      />
      <OpeningHoursHint
        saved={profile.business_hours}
        onOpen={() => onNavigate('opening-hours')}
      />
      <button
        type="button"
        className="merchant-home-balance"
        onClick={() => onNavigate('mcp')}
      >
        <span>MCP Balance</span>
        <strong>
          {balance ? trimAmount(balance) : '—'} <small>MCP</small>
        </strong>
        <span>
          Available balance <ChevronRight size={16} aria-hidden="true" />
        </span>
      </button>
      <section aria-labelledby="merchant-quick-actions">
        <h2 id="merchant-quick-actions">Quick Actions</h2>
        <div className="merchant-quick-actions">
          <button type="button" onClick={() => onNavigate('mcp')}>
            <Wallet aria-hidden="true" />
            Wallet
          </button>
          <button type="button" onClick={() => onNavigate('ads')}>
            <Megaphone aria-hidden="true" />
            Ads
          </button>
          <button type="button" onClick={() => onNavigate('more')}>
            <MoreHorizontal aria-hidden="true" />
            More
          </button>
        </div>
      </section>
      <section aria-labelledby="merchant-recent-transactions">
        <div className="merchant-home-section-heading">
          <h2 id="merchant-recent-transactions">Recent Transactions</h2>
          <button
            type="button"
            className="merchant-text-action"
            onClick={() => onNavigate('transactions')}
          >
            View all
          </button>
        </div>
        <ResourceBoundary resource={recent}>
          {({ items }) =>
            items.length ? (
              <ul className="merchant-recent-sales">
                {items.map((item) => (
                  <li key={item.transactionNumber}>
                    <div>
                      <strong>
                        {money(item.currency, item.purchaseAmount)}
                      </strong>
                      <small>#{item.transactionNumber}</small>
                    </div>
                    <span>{item.currentTransactionStatus ?? item.status}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="merchant-muted">No transactions yet.</p>
            )
          }
        </ResourceBoundary>
      </section>
    </div>
  );
}

function ProfilePage({
  context,
  onSaved,
}: {
  context: MerchantContext;
  onSaved: () => void;
}) {
  const resource = useLiveResource(
    () =>
      api.request<JsonRecord>(
        `/merchant/branches/${context.branchId}/profile`,
        { marketId: context.marketId },
      ),
    [context.branchId, context.marketId],
  );
  const [result, setResult] = useState<unknown>();
  const [error, setError] = useState<unknown>();
  return (
    <ResourceBoundary resource={resource}>
      {(profile) => (
        <>
          <PageHeader
            eyebrow="Public merchant profile"
            title="Profile and media"
            description="Fields load from and save to the live branch profile endpoint."
          />
          {error ? <ErrorAlert error={error} /> : null}
          {result ? <Alert tone="success">Profile saved.</Alert> : null}
          <Card>
            <LiveForm
              submitLabel="Save profile"
              onSubmit={async (data) => {
                setError(undefined);
                try {
                  const saved = await api.request(
                    `/merchant/branches/${context.branchId}/profile`,
                    {
                      method: 'PATCH',
                      marketId: context.marketId,
                      idempotencyKey: createIdempotencyKey(),
                      body: {
                        display_name: text(data, 'displayName'),
                        phone: nullableText(data, 'phone'),
                        about: nullableText(data, 'about'),
                        website: nullableText(data, 'website'),
                        address: {
                          line_1: text(data, 'line1'),
                          city: text(data, 'city'),
                          state: text(data, 'state'),
                          postcode: text(data, 'postcode'),
                          country_code: text(data, 'country'),
                        },
                      },
                    },
                  );
                  setResult(saved);
                  onSaved();
                  resource.reload();
                } catch (caught) {
                  setError(caught);
                }
              }}
            >
              <div className="merchant-form-grid">
                <Field
                  name="displayName"
                  label="Display name"
                  defaultValue={stringValue(
                    profile.display_name ?? profile.name,
                  )}
                  required
                />
                <Field
                  name="phone"
                  label="Phone"
                  defaultValue={stringValue(profile.phone)}
                />
                <Field
                  name="website"
                  label="Website"
                  type="url"
                  defaultValue={stringValue(profile.website)}
                />
                <Field
                  name="line1"
                  label="Address line"
                  defaultValue={nestedString(profile, 'address', 'line_1')}
                  required
                />
                <Field
                  name="city"
                  label="City"
                  defaultValue={nestedString(profile, 'address', 'city')}
                  required
                />
                <Field
                  name="state"
                  label="State"
                  defaultValue={nestedString(profile, 'address', 'state')}
                  required
                />
                <Field
                  name="postcode"
                  label="Postcode"
                  defaultValue={nestedString(profile, 'address', 'postcode')}
                  required
                />
                <Field
                  name="country"
                  label="Country"
                  defaultValue={
                    nestedString(profile, 'address', 'country_code') || 'MY'
                  }
                  required
                  maxLength={2}
                />
              </div>
              <FormField label="About us" htmlFor="about">
                <Textarea
                  id="about"
                  name="about"
                  defaultValue={stringValue(profile.about)}
                  rows={4}
                />
              </FormField>
            </LiveForm>
          </Card>
        </>
      )}
    </ResourceBoundary>
  );
}

type ApplicationView = JsonRecord & {
  status: string;
  default_business_mode?: MerchantBusinessMode;
  submissions: Array<{
    activity?: MerchantApplicationActivity;
    submitted_at: string;
  }>;
  reviews: Array<{ reason: string; decided_at: string }>;
};

type KycView = {
  current: {
    status: string;
    submitted_at: string;
    review: {
      reason: string;
      reviewed_at: string;
      rejected_fields: string[];
    } | null;
  } | null;
};

function VerificationPage({ context }: { context: MerchantContext }) {
  const resource = useLiveResource(
    async () => ({
      application: await api.request<ApplicationView>(
        `/merchant/branches/${context.branchId}/application`,
        { marketId: context.marketId },
      ),
      kyc: await api.request<KycView>(
        `/merchant/branches/${context.branchId}/kyc`,
        { marketId: context.marketId },
      ),
    }),
    [context.branchId, context.marketId],
  );
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const submit = async (operation: () => Promise<void>) => {
    setError(undefined);
    setNotice('');
    try {
      await operation();
      resource.reload();
    } catch (caught) {
      setError(caught);
    }
  };
  return (
    <ResourceBoundary resource={resource}>
      {(data) => (
        <>
          <PageHeader
            eyebrow="Application and KYC"
            title="Verification center"
            description="Check your business application and KYC verification separately."
          />
          {error ? <ErrorAlert error={error} /> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <div className="merchant-two-column">
            <Card className="merchant-application-card">
              <SectionHeading
                title={`Application · ${verificationStatus(data.application.status)}`}
              />
              <ApplicationActivity application={data.application} />
              {data.application.status === 'APPROVED' ? (
                <p className="merchant-muted">
                  Your business application has been approved.
                </p>
              ) : null}
              {['DRAFT', 'RESUBMISSION_REQUIRED'].includes(
                data.application.status,
              ) ? (
                <LiveForm
                  submitLabel="Submit application"
                  onSubmit={(form) =>
                    submit(async () => {
                      await api.request(
                        `/merchant/branches/${context.branchId}/application/submit`,
                        {
                          method: 'POST',
                          marketId: context.marketId,
                          idempotencyKey: createIdempotencyKey(),
                          body: {
                            application_data: {
                              registration_number: text(
                                form,
                                'registrationNumber',
                              ),
                              industry_classification: {
                                primary: text(form, 'primaryIndustry'),
                                subcategory:
                                  text(form, 'industrySubcategory') ||
                                  undefined,
                                secondary: form
                                  .getAll('secondaryIndustry')
                                  .filter(Boolean),
                                other_activity:
                                  text(form, 'otherActivity') || undefined,
                              },
                              business_mode:
                                text(form, 'businessMode') || undefined,
                            },
                          },
                        },
                      );
                      setNotice('Application submitted.');
                    })
                  }
                >
                  <Field
                    name="registrationNumber"
                    label="Registration number"
                    required
                  />
                  <MerchantIndustryFields
                    activity={data.application.submissions[0]?.activity}
                    defaultMode={data.application.default_business_mode}
                  />
                </LiveForm>
              ) : null}
            </Card>
            <Card className="merchant-application-card">
              <SectionHeading
                title={`KYC · ${verificationStatus(data.kyc.current?.status)}`}
              />
              {data.kyc.current ? (
                <VerificationDetails
                  submittedAt={data.kyc.current.submitted_at}
                  reviewedAt={data.kyc.current.review?.reviewed_at}
                  reviewNote={data.kyc.current.review?.reason}
                  fieldsToUpdate={data.kyc.current.review?.rejected_fields}
                />
              ) : (
                <p className="merchant-muted">
                  This store has no KYC submission. Application approval and KYC
                  are separate.
                </p>
              )}
              {!data.kyc.current ||
              data.kyc.current.status === 'RESUBMISSION_REQUIRED' ? (
                <>
                  <Alert tone="info">
                    Real document upload is unavailable. Use test information
                    only.
                  </Alert>
                  <details className="merchant-kyc-test">
                    <summary>Open test KYC form</summary>
                    <LiveForm
                      submitLabel="Submit test KYC"
                      onSubmit={(form) =>
                        submit(async () => {
                          const ids: string[] = [];
                          for (const [type, character] of [
                            ['business_registration', 'a'],
                            ['pic_identity', 'b'],
                            ['pic_address_proof', 'c'],
                          ] as const) {
                            const document = await api.request<{ id: string }>(
                              `/merchant/branches/${context.branchId}/documents/upload-intent`,
                              {
                                method: 'POST',
                                marketId: context.marketId,
                                idempotencyKey: createIdempotencyKey(),
                                body: {
                                  document_type: type,
                                  file_name: `${type}.pdf`,
                                  mime_type: 'application/pdf',
                                  file_size_bytes: 1024,
                                  content_hash: character.repeat(64),
                                },
                              },
                            );
                            ids.push(document.id);
                          }
                          await api.request(
                            `/merchant/branches/${context.branchId}/kyc/submit`,
                            {
                              method: 'POST',
                              marketId: context.marketId,
                              idempotencyKey: createIdempotencyKey(),
                              body: {
                                business_certification: {
                                  registration_number: text(
                                    form,
                                    'registrationNumber',
                                  ),
                                  business_name_registered: text(
                                    form,
                                    'businessName',
                                  ),
                                  business_type: 'private_limited',
                                  tax_id: text(form, 'taxId'),
                                  registered_address: text(form, 'address'),
                                  proof_of_registration_document_id: ids[0],
                                },
                                pic_identity: {
                                  full_name: text(form, 'fullName'),
                                  identity_type: 'nric',
                                  identity_number: text(form, 'identityNumber'),
                                  date_of_birth: text(form, 'dateOfBirth'),
                                  nationality: text(form, 'nationality'),
                                  proof_of_identity_document_id: ids[1],
                                  proof_of_address_document_id: ids[2],
                                },
                                pic_contact: {
                                  email: text(form, 'email'),
                                  phone: text(form, 'phone'),
                                },
                              },
                            },
                          );
                          setNotice(
                            'Test KYC submitted. No files were uploaded.',
                          );
                        })
                      }
                    >
                      <Field
                        name="registrationNumber"
                        label="Registration number"
                        required
                      />
                      <Field
                        name="businessName"
                        label="Registered business name"
                        required
                      />
                      <Field name="taxId" label="Tax ID" required />
                      <Field
                        name="address"
                        label="Registered address"
                        required
                      />
                      <Field
                        name="fullName"
                        label="Person in charge"
                        required
                      />
                      <Field
                        name="identityNumber"
                        label="Identity number"
                        required
                      />
                      <Field
                        name="dateOfBirth"
                        label="Date of birth"
                        type="date"
                        required
                      />
                      <Field
                        name="nationality"
                        label="Nationality"
                        defaultValue="MY"
                        required
                      />
                      <Field
                        name="email"
                        label="Contact email"
                        type="email"
                        required
                      />
                      <Field name="phone" label="Contact phone" required />
                    </LiveForm>
                  </details>
                </>
              ) : null}
            </Card>
          </div>
        </>
      )}
    </ResourceBoundary>
  );
}

function PackagesPage({ context }: { context: MerchantContext }) {
  const resource = useLiveResource(
    () =>
      api.request<{ items: JsonRecord[] }>(
        `/merchant/branches/${context.branchId}/packages`,
        { marketId: context.marketId },
      ),
    [context.branchId, context.marketId],
  );
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  const action = async (
    path: string,
    method: 'POST' | 'PATCH',
    body?: unknown,
  ) => {
    setError(undefined);
    try {
      await api.request(path, {
        method,
        body,
        marketId: context.marketId,
        idempotencyKey: createIdempotencyKey(),
      });
      setNotice('Package request completed.');
      resource.reload();
    } catch (caught) {
      setError(caught);
    }
  };
  return (
    <ResourceBoundary
      resource={resource}
      empty={(data) => data.items.length === 0}
    >
      {(data) => (
        <>
          <PageHeader
            eyebrow="Versioned service fees"
            title="Service fee packages"
            description="Live assignment state; last-active protection remains enforced by the API."
          />
          {error ? <ErrorAlert error={error} /> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          <Card>
            <Table>
              <thead>
                <tr>
                  <th>Assignment</th>
                  <th>Rate</th>
                  <th>Status</th>
                  <th>Default</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((item) => (
                  <tr key={String(item.assignment_id ?? item.id)}>
                    <td>
                      {display(item.name ?? item.code, 'Special service fee')}
                    </td>
                    <td>
                      {trimAmount(
                        display(
                          item.version_rate ?? item.special_rate ?? item.rate,
                        ),
                      )}
                      %
                    </td>
                    <td>
                      <Badge>{String(item.status)}</Badge>
                    </td>
                    <td>{item.isDefault || item.is_default ? 'Yes' : 'No'}</td>
                    <td>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          action(
                            `/merchant/branches/${context.branchId}/packages/assignments/${String(item.assignment_id ?? item.id)}/${String(item.status).toUpperCase() === 'PAUSED' ? 'resume' : 'pause'}`,
                            'PATCH',
                          )
                        }
                      >
                        {String(item.status).toUpperCase() === 'PAUSED'
                          ? 'Resume'
                          : 'Pause'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
          <Card>
            <LiveForm
              submitLabel="Request package change"
              onSubmit={(form) =>
                action(
                  `/merchant/branches/${context.branchId}/packages/change-requests`,
                  'POST',
                  {
                    service_fee_version_id: text(form, 'versionId'),
                    reason: text(form, 'reason'),
                  },
                )
              }
            >
              <Field name="versionId" label="Service fee version ID" required />
              <Field name="reason" label="Reason" required />
            </LiveForm>
          </Card>
        </>
      )}
    </ResourceBoundary>
  );
}

function McpPage({
  context,
  mobile,
}: {
  context: MerchantContext;
  mobile: boolean;
}) {
  const resource = useLiveResource(
    async () => ({
      summary: await api.request<JsonRecord>(
        `/merchant/branches/${context.branchId}/mcp`,
        { marketId: context.marketId },
      ),
      ledger: await api.request<{ items: JsonRecord[] }>(
        `/merchant/branches/${context.branchId}/mcp/ledger`,
        { marketId: context.marketId },
      ),
    }),
    [context.branchId, context.marketId],
  );
  const [error, setError] = useState<unknown>();
  const [notice, setNotice] = useState('');
  // A refresh keeps the page, and with it a top-up that is being filled in.
  const loaded = resource.data !== undefined;
  return (
    <ResourceBoundary
      resource={{
        ...resource,
        loading: resource.loading && !loaded,
        error: loaded ? undefined : resource.error,
      }}
    >
      {(data) => (
        <>
          <PageHeader
            eyebrow={mobile ? undefined : 'Append-only merchant credit'}
            title={mobile ? 'MCP Wallet' : 'MCP account'}
            description={
              mobile
                ? undefined
                : 'Balances and entries load from the immutable MCP ledger.'
            }
          />
          {error ? <ErrorAlert error={error} /> : null}
          {resource.error ? <ErrorAlert error={resource.error} /> : null}
          {notice ? <Alert tone="success">{notice}</Alert> : null}
          {mobile ? (
            <Card className="merchant-wallet-balance">
              <div>Available MCP</div>
              <strong>
                {trimAmount(display(data.summary.available_balance)) || '—'}{' '}
                <small>MCP</small>
              </strong>
              <div>
                Account status: {display(data.summary.status, 'Unknown')}
              </div>
            </Card>
          ) : (
            <div className="merchant-stat-grid">
              <LiveCard
                title="Available"
                value={mcpAmount(data.summary.available_balance)}
              />
              <LiveCard
                title="Total"
                value={mcpAmount(data.summary.total_balance)}
              />
              <LiveCard title="Status" value={display(data.summary.status)} />
            </div>
          )}
          <WalletTopups
            key={context.branchId}
            context={context}
            onBalanceRefresh={resource.reload}
          />
          <Card>
            {mobile ? (
              <>
                <SectionHeading title="MCP History" />
                {data.ledger.items.length ? (
                  <ul className="merchant-recent-sales">
                    {data.ledger.items.map((item) => (
                      <li key={String(item.id)}>
                        <div>
                          <strong>
                            {display(
                              item.entryType ?? item.entry_type,
                            ).replaceAll('_', ' ')}
                          </strong>
                          <small>
                            {display(item.createdAt ?? item.created_at)}
                          </small>
                        </div>
                        <strong>
                          {item.direction === 'DEBIT'
                            ? '−'
                            : item.direction === 'CREDIT'
                              ? '+'
                              : ''}
                          {trimAmount(display(item.amount))} MCP
                        </strong>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="merchant-muted">No MCP entries yet.</p>
                )}
              </>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Sequence</th>
                    <th>Type</th>
                    <th>Direction</th>
                    <th>Amount</th>
                    <th>Time</th>
                  </tr>
                </thead>
                <tbody>
                  {data.ledger.items.map((item) => (
                    <tr key={String(item.id)}>
                      <td>{String(item.sequence)}</td>
                      <td>{String(item.entryType ?? item.entry_type)}</td>
                      <td>{String(item.direction)}</td>
                      <td>{mcpAmount(item.amount)}</td>
                      <td>{String(item.createdAt ?? item.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>
          <div className="merchant-two-column">
            <Card>
              <SectionHeading title="Refund request" />
              <LiveForm
                submitLabel="Submit refund"
                onSubmit={async (form) => {
                  setError(undefined);
                  try {
                    await api.request(
                      `/merchant/branches/${context.branchId}/mcp/refunds`,
                      {
                        method: 'POST',
                        marketId: context.marketId,
                        idempotencyKey: createIdempotencyKey(),
                        body: {
                          amount: text(form, 'amount'),
                          reason: text(form, 'reason'),
                        },
                      },
                    );
                    setNotice('Refund request submitted.');
                  } catch (caught) {
                    setError(caught);
                  }
                }}
              >
                <Field name="amount" label="Amount" required />
                <Field name="reason" label="Reason" required />
              </LiveForm>
            </Card>
          </div>
        </>
      )}
    </ResourceBoundary>
  );
}

function ResourceBoundary<T>({
  resource,
  children,
  empty,
  emptyMessage = 'No records found.',
}: {
  resource: Resource<T>;
  children: (data: T) => ReactNode;
  empty?: (data: T) => boolean;
  emptyMessage?: string;
}) {
  if (resource.loading) return <Loading />;
  if (resource.error)
    return (
      <>
        <ErrorState error={resource.error} retry={resource.reload} />
      </>
    );
  if (resource.data === undefined || empty?.(resource.data))
    return (
      <EmptyState
        title="Nothing here yet"
        description={emptyMessage}
        action={<Button onClick={resource.reload}>Retry</Button>}
      />
    );
  return children(resource.data);
}

interface Resource<T> {
  data?: T;
  error?: unknown;
  loading: boolean;
  reload: () => void;
}
function useLiveResource<T>(
  loader: () => Promise<T>,
  dependencies: ReadonlyArray<unknown>,
): Resource<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(undefined);
    loader()
      .then((value) => {
        if (active) setData(value);
      })
      .catch((caught: unknown) => {
        if (active) setError(caught);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [...dependencies, version]);
  return { data, error, loading, reload };
}

function LiveForm({
  children,
  submitLabel,
  onSubmit,
}: {
  children: ReactNode;
  submitLabel: string;
  onSubmit: (data: FormData) => void | Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  return (
    <form
      className="merchant-panel"
      onSubmit={async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setPending(true);
        try {
          await onSubmit(new FormData(event.currentTarget));
        } finally {
          setPending(false);
        }
      }}
    >
      {children}
      <Button type="submit" disabled={pending}>
        {pending ? 'Working…' : submitLabel}
      </Button>
    </form>
  );
}
function Field(props: {
  name: string;
  label: string;
  type?: string;
  required?: boolean;
  defaultValue?: string;
  minLength?: number;
  maxLength?: number;
}) {
  const id = useId();
  return (
    <FormField label={props.label} htmlFor={id}>
      <Input id={id} {...props} />
    </FormField>
  );
}
function ErrorAlert({ error }: { error: unknown }) {
  const described = describeApiError(error);
  return (
    <Alert tone="error" title={described.title}>
      {described.detail}
    </Alert>
  );
}
function ErrorState({ error, retry }: { error: unknown; retry: () => void }) {
  const described = describeApiError(error);
  return (
    <EmptyState
      title={described.title}
      description={described.detail}
      action={<Button onClick={retry}>Retry</Button>}
    />
  );
}
function Loading() {
  return (
    <section
      aria-label="Loading merchant workspace"
      className="merchant-loading"
    >
      <Skeleton width="38%" height={28} />
      <Skeleton width="70%" height={18} />
      <Skeleton height={180} />
    </section>
  );
}
function SignInRequired({ onSignIn }: { onSignIn: () => void }) {
  return (
    <EmptyState
      title="Sign in required"
      description="Authenticate before loading protected merchant data."
      action={<Button onClick={onSignIn}>Open account access</Button>}
    />
  );
}
function ForcedState({ state }: { state: string }) {
  if (state === 'loading') return <Loading />;
  const map: Record<string, [string, string]> = {
    empty: [
      'No merchant data yet',
      'Complete registration to create the first branch.',
    ],
    offline: ['You are offline', 'Reconnect to load live merchant data.'],
    forbidden: [
      'Permission denied',
      'This account does not own the requested branch.',
    ],
    expired: ['Session expired', 'Log in again to continue.'],
    error: [
      'Unable to load the workspace',
      'Retry the request or contact support.',
    ],
  };
  const copy = map[state] ?? map.error!;
  return <EmptyState title={copy[0]} description={copy[1]} />;
}
function LiveCard({ title, value }: { title: string; value: string }) {
  return (
    <Card>
      <small>{title}</small>
      <h2>{value}</h2>
    </Card>
  );
}
function ApplicationActivity({
  application,
}: {
  application: ApplicationView;
}) {
  const latest = application.submissions[0];
  const review = application.reviews[0];
  const fields = merchantActivityFields(latest?.activity);
  return (
    <>
      {fields.length > 0 ? (
        <dl
          className="merchant-application-activity"
          aria-label="Submitted business activity"
        >
          {fields.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <VerificationDetails
        submittedAt={latest?.submitted_at}
        reviewedAt={review?.decided_at}
        reviewNote={review?.reason}
      />
    </>
  );
}

function verificationStatus(status?: string) {
  const labels: Record<string, string> = {
    DRAFT: 'Draft',
    SUBMITTED: 'Submitted',
    UNDER_REVIEW: 'Under review',
    APPROVED: 'Approved',
    REJECTED: 'Rejected',
    RESUBMISSION_REQUIRED: 'Updates required',
  };
  return status ? (labels[status] ?? 'Status unavailable') : 'Not submitted';
}

function VerificationDetails({
  submittedAt,
  reviewedAt,
  reviewNote,
  fieldsToUpdate,
}: {
  submittedAt?: string;
  reviewedAt?: string;
  reviewNote?: string;
  fieldsToUpdate?: string[];
}) {
  const dateLabel = (value?: string) => {
    const time = value ? new Date(value) : undefined;
    if (!time || Number.isNaN(time.getTime())) return undefined;
    return time.toLocaleDateString(undefined, { dateStyle: 'medium' });
  };
  const fields = [
    ['Submitted on', dateLabel(submittedAt)],
    ['Reviewed on', dateLabel(reviewedAt)],
    ['Review note', reviewNote],
    [
      'Fields to update',
      fieldsToUpdate
        ?.map((field) =>
          field.replace(/_document_id\b/gu, '').replace(/[._]/gu, ' '),
        )
        .join(', '),
    ],
  ].filter(([, value]) => Boolean(value));
  if (!fields.length) return null;
  return (
    <dl className="merchant-application-activity">
      {fields.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function JsonDetails({ value }: { value: unknown }) {
  return (
    <pre className="merchant-live-json">
      {JSON.stringify(
        value,
        (key, item: unknown) =>
          key.endsWith('_balance') && typeof item === 'string'
            ? trimAmount(item)
            : item,
        2,
      )}
    </pre>
  );
}
function SectionHeading({ title }: { title: string }) {
  return (
    <div className="merchant-section-heading">
      <h2>{title}</h2>
    </div>
  );
}
function Wordmark() {
  return (
    <span className="merchant-wordmark">
      <span aria-hidden="true">i</span>
      <strong>Point</strong>
      <small>Merchant</small>
    </span>
  );
}
function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === 'string' ? value.trim() : '';
}
function nullableText(data: FormData, key: string): string | null {
  return text(data, key) || null;
}
function stringValue(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
/** An MCP balance or entry without the zeros at the end. */
function mcpAmount(value: unknown): string {
  return trimAmount(display(value, '0'));
}
function display(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean')
    return `${value}`;
  return fallback;
}
function nestedString(
  value: JsonRecord,
  parent: string,
  child: string,
): string {
  const item = value[parent];
  return item && typeof item === 'object'
    ? stringValue((item as JsonRecord)[child])
    : '';
}
function nestedStatus(value: JsonRecord): string {
  const current = value.current;
  if (current && typeof current === 'object')
    return display((current as JsonRecord).status, 'Not submitted');
  return display(value.status ?? value.application_status, 'Not submitted');
}

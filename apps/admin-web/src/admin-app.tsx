import { loadedBuild } from '@ipoint/ui/loaded-build';
import {
  Alert,
  AppShell,
  Badge,
  Drawer,
  EmptyState,
  PageHeader,
  TopBar,
} from '@ipoint/ui';
import { useEffect, useState } from 'react';
import {
  Link,
  Navigate,
  Outlet,
  RouterProvider,
  createBrowserRouter,
  createMemoryRouter,
  matchPath,
  useLocation,
  useRouteError,
  type RouteObject,
} from 'react-router-dom';
import { MarketAccessPage, RolesPage } from './access-overview-pages.js';
import { StaffDetailPage } from './staff-detail-page.js';
import { StaffPage } from './staff-page.js';
import { AdminSessionProvider, useAdminSession } from './admin-session.js';
import {
  LoginScreen,
  MarketSelector,
  MfaChallengeScreen,
  MfaEnrollmentScreen,
  MfaRecoveryScreen,
  SessionsScreen,
} from './auth-screens.js';
import {
  ProtectedAdminRoute,
  hasEffectivePermission,
  isPublicAdminRoute,
} from './route-guards.js';
import {
  adminRouteManifest,
  navigationGroups,
  routePath,
  type AdminRoute,
} from './route-manifest.js';
import { ApiErrorState, ShellState } from './shell-states.js';
import { useAdminWriteEnvironment } from './pwa-policy.js';
import { DashboardPage } from './dashboard-page.js';
import { MerchantsPage } from './merchants-page.js';
import { MerchantDetailPage } from './merchant-detail-page.js';
import { MemberListPage } from './member-list-page.js';
import { MemberDetailPage } from './member-detail-page.js';
import { MemberKycQueuePage } from './kyc-member-queue-page.js';
import { PackageConfigPage } from './package-config-page.js';
import { CommissionConfigPage } from './commission-config-page.js';
import { MarketConfigPage } from './market-config-page.js';
import { IpointAdjustQueuePage } from './ipoint-adjust-queue-page.js';
import { IpointAdjustCreatePage } from './ipoint-adjust-create-page.js';
import { IpointAdjustDetailPage } from './ipoint-adjust-detail-page.js';
import { RedemptionConfigPage } from './redemption-config-page.js';
import { RewardConfigPage } from './reward-config-page.js';
import { MemberKycDetailPage } from './kyc-member-detail-page.js';
import { MerchantKycQueuePage } from './kyc-merchant-queue-page.js';
import { MerchantKycDetailPage } from './kyc-merchant-detail-page.js';
import { AgentOpsListPage } from './agent-ops-list-page.js';
import { AgentOpsDetailPage } from './agent-ops-detail-page.js';
import { AuditPage } from './audit-page.js';
import { ReportsPage } from './reports-page.js';
import { ReconciliationPage } from './reconciliation-page.js';
import { RiskReviewPage } from './risk-review-page.js';
import { RedemptionQueuesPage } from './redemption-queues-page.js';
import { RedemptionOrderDetailPage } from './redemption-order-detail-page.js';
import { RedemptionRefundsPage } from './redemption-refunds-page.js';
import { SaleRefundsPage } from './sale-refunds-page.js';
import { RedemptionRefundDetailPage } from './redemption-refund-detail-page.js';
import { AdsContentPage } from './ads-content-page.js';
import { BankAccountPage } from './bank-account-page.js';
import {
  BankTopupQueuePage,
  StorefrontReviewPage,
} from './merchant-commerce-page.js';

const routeObjects: RouteObject[] = [
  { path: '/', element: <Navigate replace to="/admin/login" /> },
  {
    element: <AdminShell />,
    children: adminRouteManifest.map((definition) => ({
      id: definition.id,
      path: definition.path,
      element: <RoutePlaceholder route={definition} />,
      loader: () => ({ routeId: definition.id, loader: definition.loader }),
      hydrateFallbackElement: <ShellState kind="loading" />,
      errorElement: <RouteErrorBoundary />,
    })),
  },
  { path: '*', element: <NotFound /> },
];

export function createAdminRouter() {
  return createBrowserRouter(routeObjects);
}

export function createAdminMemoryRouter(initialEntries: string[]) {
  return createMemoryRouter(routeObjects, { initialEntries });
}

export function AdminApp({
  router,
}: {
  router?: ReturnType<typeof createAdminRouter>;
}) {
  const [resolvedRouter] = useState(() => router ?? createAdminRouter());
  return (
    <AdminSessionProvider>
      <RouterProvider router={resolvedRouter} />
    </AdminSessionProvider>
  );
}

function AdminShell() {
  const location = useLocation();
  const session = useAdminSession();
  const environment = useAdminWriteEnvironment();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const publicRoute =
    location.pathname.startsWith('/admin/login') ||
    location.pathname.startsWith('/admin/mfa/');

  useEffect(() => {
    setDrawerOpen(false);
    document.title = `${currentRouteTitle(location.pathname)} | iPoint Admin`;
    const frame = requestAnimationFrame(() => {
      document.getElementById('main-content')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [location.pathname]);

  return (
    <AppShell
      className={`admin-app${publicRoute ? ' admin-app--public' : ''}`}
      topBar={
        <TopBar
          brand={<Wordmark />}
          onMenuClick={publicRoute ? undefined : () => setDrawerOpen(true)}
          navigationLabel="Open Admin navigation"
          actions={
            publicRoute ? (
              <Badge tone="warning">Protected</Badge>
            ) : (
              <div className="admin-topbar-context">
                <MarketSelector compact />
                <Badge
                  tone={
                    session.status === 'authenticated' ? 'success' : 'warning'
                  }
                >
                  {session.bootstrap?.actor.displayName ?? 'Authenticating'}
                </Badge>
              </div>
            )
          }
        />
      }
      sideNavigation={publicRoute ? undefined : <AdminNavigation />}
    >
      {!environment.online && !publicRoute ? (
        <Alert tone="warning" title="Offline — read-only shell" role="status">
          Current server data is unavailable and stale. No Admin write is queued
          or replayed.
        </Alert>
      ) : null}
      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Admin navigation"
        description="Only routes allowed by effective server permissions are shown."
        placement="left"
      >
        <AdminNavigation mobile onNavigate={() => setDrawerOpen(false)} />
      </Drawer>
      <Outlet />
    </AppShell>
  );
}

function RoutePlaceholder({ route }: { route: AdminRoute }) {
  return (
    <ProtectedAdminRoute route={route}>
      <RouteContent route={route} />
    </ProtectedAdminRoute>
  );
}

function RouteContent({ route }: { route: AdminRoute }) {
  const session = useAdminSession();
  if (route.id === 'login') {
    if (session.status === 'authenticated') {
      const target = session.bootstrap?.currentMarket?.id
        ? routePath('dashboard', {
            marketId: session.bootstrap.currentMarket.id,
          })
        : '/admin/settings';
      return <Navigate replace to={target} />;
    }
    return <LoginScreen />;
  }
  if (route.id === 'mfa-enroll') return <MfaEnrollmentScreen />;
  if (route.id === 'mfa-challenge') return <MfaChallengeScreen />;
  if (route.id === 'mfa-recovery') return <MfaRecoveryScreen />;
  if (route.id === 'sessions') return <SessionsScreen />;
  if (route.id === 'dashboard') return <DashboardPage />;
  // P7-S5B merchant operations (append-only at the end of the route switch).
  if (route.id === 'merchants') return <MerchantsPage />;
  if (route.id === 'merchant-detail') return <MerchantDetailPage />;
  if (route.id === 'ads') return <AdsContentPage mode={'ads'} />;
  if (route.id === 'content') return <AdsContentPage mode={'content'} />;
  if (route.id === 'storefront-review') return <StorefrontReviewPage />;
  if (route.id === 'mcp-bank-topups') return <BankTopupQueuePage />;
  if (route.id === 'mcp-bank-account') return <BankAccountPage />;
  /* P7-S5A Member Operations (append-only route cases). */
  if (route.id === 'members') return <MemberListPage />;
  if (route.id === 'member-detail') return <MemberDetailPage />;
  /* P7-S5C KYC review + privacy (append-only at the end of the route switch). */
  if (route.id === 'member-kyc') return <MemberKycQueuePage />;
  if (route.id === 'member-kyc-detail') return <MemberKycDetailPage />;
  if (route.id === 'merchant-kyc') return <MerchantKycQueuePage />;
  if (route.id === 'merchant-kyc-detail') return <MerchantKycDetailPage />;
  /* P7-S6A package configuration (append-only route case). */
  if (route.id === 'packages') return <PackageConfigPage />;
  /* P7-S6B reward configuration (append-only route case). */
  if (route.id === 'reward-rates') return <RewardConfigPage />;
  /* P7-S6C redemption rate configuration (append-only route case). */
  if (route.id === 'redemption-rates') return <RedemptionConfigPage />;
  /* P7-S6D commission rate configuration (append-only route case). */
  if (route.id === 'commissions') return <CommissionConfigPage />;
  /* P7-S6E market configuration (append-only route case). */
  if (route.id === 'market') return <MarketConfigPage />;
  /* P7-S7B manual iPoint adjustment Maker/Checker (append-only route cases). */
  if (route.id === 'ipoint-adjustments') return <IpointAdjustQueuePage />;
  if (route.id === 'ipoint-adjust-create') return <IpointAdjustCreatePage />;
  if (route.id === 'ipoint-adjust-detail') return <IpointAdjustDetailPage />;
  /* P7-S8 agent operations + redemption fulfilment/refund operations
     (append-only route cases, Command Center 2026-08-07 §6). */
  if (route.id === 'agents') return <AgentOpsListPage />;
  if (route.id === 'agent-detail') return <AgentOpsDetailPage />;
  if (route.id === 'redemption-orders')
    return <RedemptionQueuesPage initialStatus="FULFILMENT_EXCEPTION" />;
  if (route.id === 'fulfilment-exceptions')
    return <RedemptionQueuesPage initialStatus="FULFILMENT_EXCEPTION" />;
  if (route.id === 'redemption-order-detail')
    return <RedemptionOrderDetailPage />;
  if (route.id === 'sale-refunds') return <SaleRefundsPage />;
  if (route.id === 'refunds') return <RedemptionRefundsPage />;
  if (route.id === 'refund-detail') return <RedemptionRefundDetailPage />;
  /* P7-S9 audit viewer + basic reports (append-only route cases, Command
     Center 2026-08-07 §7). */
  if (route.id === 'audit') return <AuditPage />;
  if (route.id === 'reports') return <ReportsPage />;
  if (route.id === 'reconciliation') return <ReconciliationPage />;
  if (route.id === 'risk-review') return <RiskReviewPage />;
  /* D-098 staff, roles and market access. */
  if (route.id === 'admin-users') return <StaffPage />;
  if (route.id === 'admin-user-detail') return <StaffDetailPage />;
  if (route.id === 'roles') return <RolesPage />;
  if (route.id === 'market-access') return <MarketAccessPage />;
  return (
    <section aria-labelledby="admin-route-title">
      <PageHeader
        eyebrow={route.navigationGroup}
        title={<span id="admin-route-title">{route.title}</span>}
        description="This routed shell is ready for server-authorized Admin context. Domain controls are intentionally not implemented here."
      />
      <ShellState
        kind="disabled"
        title="Admin shell ready"
        description={`The ${route.title} domain adapter is outside P7-S3A. Unavailable is shown instead of fabricated data or a fake control.`}
      />
    </section>
  );
}

function RouteErrorBoundary() {
  return <ApiErrorState error={useRouteError()} />;
}

function AdminNavigation({
  mobile = false,
  onNavigate,
}: {
  mobile?: boolean;
  onNavigate?: () => void;
}) {
  const session = useAdminSession();
  const location = useLocation();
  const marketId = session.bootstrap?.currentMarket?.id;
  const visible = visibleNavigationRoutes(
    session.bootstrap?.effectivePermissions ?? [],
  );
  return (
    <nav
      className={`admin-navigation${mobile ? ' admin-navigation--drawer' : ''}`}
      aria-label={mobile ? 'Mobile Admin navigation' : 'Admin navigation'}
    >
      {navigationGroups.map((group) => {
        const routes = visible.filter(
          (route) => route.navigationGroup === group,
        );
        if (routes.length === 0) return null;
        return (
          <section key={group} aria-labelledby={`admin-nav-${slug(group)}`}>
            <h2 id={`admin-nav-${slug(group)}`}>{group}</h2>
            <ul>
              {routes.map((route) => {
                const href = navigationHref(route, marketId);
                const active = href
                  ? Boolean(
                      matchPath(
                        { path: route.path, end: false },
                        location.pathname,
                      ),
                    )
                  : false;
                return (
                  <li key={route.id}>
                    {href ? (
                      <Link
                        to={href}
                        aria-current={active ? 'page' : undefined}
                        onClick={onNavigate}
                      >
                        {route.title}
                        {route.capabilityGate ? <span>Blocked</span> : null}
                      </Link>
                    ) : (
                      <span aria-disabled="true">{route.title}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      <small className="admin-build">
        Version {loadedBuild.version} · Build {loadedBuild.buildId}
      </small>
    </nav>
  );
}

export function visibleNavigationRoutes(
  effectivePermissions: ReadonlyArray<string>,
): AdminRoute[] {
  return adminRouteManifest.filter(
    (route) =>
      route.navigation &&
      !isPublicAdminRoute(route) &&
      (!route.permission ||
        hasEffectivePermission(effectivePermissions, route.permission)),
  );
}

function navigationHref(
  route: AdminRoute,
  marketId?: string,
): string | undefined {
  if (route.market === 'none') return route.path;
  if (!marketId) return undefined;
  return routePath(route.id, { marketId });
}

function slug(value: string): string {
  return value.toLowerCase().replaceAll(' ', '-');
}

function currentRouteTitle(pathname: string): string {
  return (
    adminRouteManifest.find((route) =>
      matchPath({ path: route.path, end: true }, pathname),
    )?.title ?? 'Route not found'
  );
}

function NotFound() {
  return (
    <main className="admin-not-found" id="main-content">
      <EmptyState
        title="Admin route not found"
        description="The requested path is not part of the approved Admin route manifest."
      />
    </main>
  );
}

function Wordmark() {
  return (
    <span className="admin-wordmark">
      <span aria-hidden="true">i</span>
      <strong>Point</strong>
      <small>Admin</small>
    </span>
  );
}

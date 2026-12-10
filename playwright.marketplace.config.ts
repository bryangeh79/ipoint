import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const database = process.env.E2E_DATABASE_URL;
const url = database && new URL(database);
if (
  !url ||
  !['127.0.0.1', 'localhost'].includes(url.hostname) ||
  !/^\/ipoint_p8s8_marketplace_[a-z0-9_]+$/.test(url.pathname)
) {
  throw new Error(
    'Marketplace QA requires a fresh local ipoint_p8s8_marketplace_* database.',
  );
}

const servers = Array.isArray(base.webServer) ? base.webServer : [];
export default defineConfig({
  ...base,
  grep: /MARKETPLACE synthetic/,
  webServer: servers.map((server, index) => ({
    ...server,
    reuseExistingServer: false,
    env: {
      ...server.env,
      ...(index === 0
        ? {
            AUTH_REGISTRATION_IP_RATE_LIMIT_COUNT: '100',
            AUTH_LOGIN_IP_RATE_LIMIT_COUNT: '120',
          }
        : {}),
    },
  })),
});

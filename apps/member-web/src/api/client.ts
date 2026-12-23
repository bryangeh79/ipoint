import {
  ApiClient,
  MemberAdsContentApiClient,
  MemberWalletApiClient,
  MemberRewardApiClient,
  MemberTeamApiClient,
  MemberRedemptionApiClient,
} from '@ipoint/api-client';

const DEFAULT_BASE_URL = 'http://localhost:3000/api/v1';

function getBaseUrl(): string {
  try {
    // Vite exposes env vars through import.meta.env
    const envUrl =
      typeof import.meta !== 'undefined' &&
      import.meta.env &&
      (import.meta.env.VITE_API_BASE_URL as string | undefined);
    return envUrl || DEFAULT_BASE_URL;
  } catch {
    return DEFAULT_BASE_URL;
  }
}

/**
 * Singleton API client instance for the member-web app.
 * The access token stays in memory (never localStorage/sessionStorage). The
 * sign-in survives a reload through an HttpOnly cookie this code cannot read.
 */
export const apiClient = new ApiClient(getBaseUrl(), {
  browserSession: 'member',
});
export const memberAdsContentApi = new MemberAdsContentApiClient(apiClient);
export const memberWalletApi = new MemberWalletApiClient(apiClient);
export const memberRewardApi = new MemberRewardApiClient(apiClient);
export const memberTeamApi = new MemberTeamApiClient(apiClient);
export const memberRedemptionApi = new MemberRedemptionApiClient(apiClient);

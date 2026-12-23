/** Staff, their roles and the markets they may work in (D-098). */
import type { ApiClient } from './index.js';

export type AdminStaffStatus = 'ACTIVE' | 'SUSPENDED' | 'ARCHIVED';

export interface AdminStaffDto {
  id: string;
  account_id: string;
  email: string;
  display_name: string;
  status: AdminStaffStatus;
  /** Send back with a status change, so that a stale page cannot win. */
  updated_at: string;
  mfa_enrolled: boolean;
}

export interface AdminStaffListItemDto extends AdminStaffDto {
  role_codes: string[];
  market_codes: string[];
}

export interface AdminStaffDetailDto extends AdminStaffDto {
  roles: { id: string; code: string }[];
  /** Every grant ever made; only those without `revokedAt` count. */
  market_grants: { marketId: string; code: string; revokedAt: string | null }[];
}

export interface AdminAccountLookupDto {
  account_id: string;
  email: string;
  status: string;
  is_admin: boolean;
}

export interface AdminRoleTemplateDto {
  id: string;
  code: string;
  name: string;
  description: string | null;
  permissions: string[];
}

export interface AdminPermissionDto {
  code: string;
  description: string;
  owner: string;
  marketScoped: boolean;
  stepUpRequired: boolean;
}

export interface AdminGrantableMarketDto {
  id: string;
  code: string;
  name: string;
}

/** Every change needs a reason and a fresh identity check for its target. */
export interface AdminAccessChange {
  reason: string;
  idempotencyKey: string;
  stepUpToken: string;
}

const seg = encodeURIComponent;

export class AdminAccessApiClient {
  constructor(private readonly client: ApiClient) {}

  /** At most 100 people, newest first. */
  async staff(): Promise<AdminStaffListItemDto[]> {
    return this.items<AdminStaffListItemDto>('/admin/users?limit=100');
  }

  async staffDetail(id: string): Promise<AdminStaffDetailDto> {
    return this.client.request(`/admin/users/${seg(id)}`);
  }

  async roles(): Promise<AdminRoleTemplateDto[]> {
    return this.items<AdminRoleTemplateDto>('/admin/roles');
  }

  async permissions(): Promise<AdminPermissionDto[]> {
    return this.items<AdminPermissionDto>('/admin/permissions');
  }

  async markets(): Promise<AdminGrantableMarketDto[]> {
    return this.items<AdminGrantableMarketDto>('/admin/access/markets');
  }

  async findAccount(email: string): Promise<AdminAccountLookupDto> {
    return this.client.request('/admin/users/account-lookup', {
      method: 'POST',
      body: { email },
    });
  }

  /** Identity check: `admin.user.manage` for the account id. */
  async addStaff(
    input: { account_id: string; display_name: string },
    change: AdminAccessChange,
  ): Promise<{ id: string }> {
    return this.change('POST', '/admin/users', input, change);
  }

  /** Identity check: `admin.user.manage` for the staff id. */
  async setStatus(
    id: string,
    input: { status: AdminStaffStatus; expected_updated_at: string },
    change: AdminAccessChange,
  ): Promise<unknown> {
    return this.change(
      'PATCH',
      `/admin/users/${seg(id)}/status`,
      input,
      change,
    );
  }

  /** Identity check: `rbac.role.assign` for `<staff id>:<role id>`. */
  async giveRole(id: string, roleId: string, change: AdminAccessChange) {
    return this.change<{ assigned: boolean }>(
      'POST',
      `/admin/users/${seg(id)}/roles`,
      { role_id: roleId },
      change,
    );
  }

  /** Identity check: `rbac.role.assign` for `<staff id>:<role id>`. */
  async removeRole(id: string, roleId: string, change: AdminAccessChange) {
    return this.change<{ revoked: boolean }>(
      'DELETE',
      `/admin/users/${seg(id)}/roles/${seg(roleId)}`,
      {},
      change,
    );
  }

  /** Identity check: `rbac.market.grant` for `<staff id>:<market id>`. */
  async giveMarket(id: string, marketId: string, change: AdminAccessChange) {
    return this.change<{ granted: boolean }>(
      'POST',
      `/admin/users/${seg(id)}/market-grants`,
      { market_id: marketId },
      change,
    );
  }

  /** Identity check: `rbac.market.grant` for `<staff id>:<market id>`. */
  async removeMarket(id: string, marketId: string, change: AdminAccessChange) {
    return this.change<{ revoked: boolean }>(
      'DELETE',
      `/admin/users/${seg(id)}/market-grants/${seg(marketId)}`,
      {},
      change,
    );
  }

  /**
   * Remove the authenticator of someone who lost it. Identity check:
   * `admin.mfa.reset` for the staff id. The confirmation code is the token of
   * another Super Admin's check for `admin.mfa.reset.confirm` on that id.
   */
  async resetAuthenticator(
    id: string,
    input: { reason: string; caseReference: string; confirmationCode: string },
    stepUpToken: string,
  ): Promise<{ revokedSessions: number }> {
    return this.client.request('/auth/admin/mfa/reset', {
      method: 'POST',
      body: {
        target_admin_user_id: id,
        confirmation_code: input.confirmationCode,
        reason: input.reason,
        case_reference: input.caseReference,
        step_up_token: stepUpToken,
      },
    });
  }

  private async items<T>(path: string): Promise<T[]> {
    return (await this.client.request<{ items: T[] }>(path)).items;
  }

  private change<T>(
    method: string,
    path: string,
    input: object,
    { reason, idempotencyKey, stepUpToken }: AdminAccessChange,
  ): Promise<T> {
    return this.client.request<T>(path, {
      method,
      body: { ...input, reason },
      idempotencyKey,
      headers: { 'x-step-up-token': stepUpToken },
    });
  }
}

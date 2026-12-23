/** Bank account that receives merchant MCP top-ups of a market (D-100). */
import type { ApiClient } from './index.js';

export interface BankAccountDetailsDto {
  /** Always the currency of the market. */
  currency: string;
  bank_name: string;
  account_name: string;
  account_number: string;
  /** MCP for one unit of the currency, as a decimal string. */
  mcp_per_currency_unit: string;
}

export interface BankAccountChangeDto {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  account: BankAccountDetailsDto;
  reason: string;
  requested_by: { id: string; name: string };
  requested_at: string;
  review_reason: string | null;
  reviewed_by: { id: string; name: string } | null;
  reviewed_at: string | null;
  /** Merchants see this account now. */
  in_use: boolean;
}

export interface MarketBankAccountDto {
  /** What merchants transfer to now, or null while top-ups are closed. */
  current: (BankAccountDetailsDto & { id: string }) | null;
  pending: BankAccountChangeDto | null;
  /** Decided changes, newest first, up to 100 from `offset`. */
  history: BankAccountChangeDto[];
  history_total: number;
}

export type BankAccountChangeInput = BankAccountDetailsDto & { reason: string };

export interface BankAccountReviewInput {
  decision: 'APPROVE' | 'REJECT';
  reason: string;
}

export class AdminBankAccountApiClient {
  constructor(private readonly client: ApiClient) {}

  /** Needs `merchant.mcp.topup.view`. */
  async getBankAccount(
    marketId: string,
    offset = 0,
  ): Promise<MarketBankAccountDto> {
    return (
      await this.client.get<MarketBankAccountDto>(
        `${path(marketId)}?offset=${offset}`,
      )
    ).data;
  }

  /**
   * Asks for a change; merchants keep the current account until another person
   * approves it. Needs `merchant.mcp.topup.verify` and a step-up grant for that
   * action class without a target.
   */
  async proposeBankAccount(
    marketId: string,
    input: BankAccountChangeInput,
    options: { idempotencyKey: string; stepUpToken: string },
  ): Promise<{ id: string; status: 'PENDING' }> {
    return (
      await this.client.post<{ id: string; status: 'PENDING' }>(
        `${path(marketId)}/changes`,
        input,
        {
          idempotencyKey: options.idempotencyKey,
          headers: { 'x-step-up-token': options.stepUpToken },
        },
      )
    ).data;
  }

  /**
   * Approves or rejects another person's change. Needs
   * `merchant.mcp.topup.approve` and a step-up grant for that action class with
   * the change ID as target.
   */
  async reviewBankAccount(
    marketId: string,
    changeId: string,
    input: BankAccountReviewInput,
    stepUpToken: string,
  ): Promise<{ id: string; status: 'APPROVED' | 'REJECTED' }> {
    return (
      await this.client.post<{ id: string; status: 'APPROVED' | 'REJECTED' }>(
        `${path(marketId)}/changes/${encodeURIComponent(changeId)}/review`,
        input,
        { headers: { 'x-step-up-token': stepUpToken } },
      )
    ).data;
  }
}

const path = (marketId: string) =>
  `/admin/markets/${encodeURIComponent(marketId)}/mcp/bank-account`;

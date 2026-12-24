import type { ApiClient } from './index.js';

/** A store the signed-in account can open (D-102). */
export interface MerchantStoreDto {
  branch_id: string;
  market_id: string;
  name: string;
  /** The merchant number that iPoint shows, not an internal identifier. */
  merchant_id: string;
  market_name: string;
  status: string;
  /** `full` for the owner, `sales` for staff who only handle sales. */
  access: 'full' | 'sales';
}

export interface MerchantRegistrationMarketDto {
  id: string;
  code: string;
  name: string;
}

export class MerchantStoresApiClient {
  constructor(private readonly client: ApiClient) {}

  async listStores(): Promise<MerchantStoreDto[]> {
    return (
      await this.client.get<{ items: MerchantStoreDto[] }>('/merchant/stores')
    ).data.items;
  }

  /** Active markets for registration. Needs no sign-in. */
  async listRegistrationMarkets(): Promise<MerchantRegistrationMarketDto[]> {
    return (
      await this.client.get<{ items: MerchantRegistrationMarketDto[] }>(
        '/merchant/markets',
        { skipAuth: true },
      )
    ).data.items;
  }
}

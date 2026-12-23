/** Store listing: whether members can find a store, and why not (D-098). */
import type { ApiClient } from './index.js';

export type MerchantListingReason =
  /** Never listed by iPoint. */
  | 'NOT_LISTED_YET'
  /** Listed before, then taken off the list by iPoint. */
  | 'UNLISTED'
  | 'STORE_NOT_ACTIVE'
  | 'STORE_PAGE_NOT_APPROVED'
  /** Does not block listing, but members cannot find the store without one. */
  | 'NO_ACTIVE_PACKAGE';

/** `GET /merchant/branches/:branchId/listing` returns the same shape. */
export interface MerchantListingDto {
  branch_id: string;
  is_listed: boolean;
  visible_to_members: boolean;
  can_be_listed: boolean;
  /** Empty when members can find the store. */
  reasons: MerchantListingReason[];
}

export class AdminMerchantListingApiClient {
  constructor(private readonly client: ApiClient) {}

  /** List a store for members or take it off the list. A reason is required. */
  async setListing(
    marketId: string,
    branchId: string,
    input: { listed: boolean; reason: string },
    idempotencyKey: string,
  ): Promise<MerchantListingDto> {
    return (
      await this.client.post<MerchantListingDto>(
        `/admin/markets/${encodeURIComponent(marketId)}/merchants/${encodeURIComponent(branchId)}/listing`,
        input,
        { idempotencyKey },
      )
    ).data;
  }
}

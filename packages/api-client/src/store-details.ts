/** Category, way of selling and map location of a store (D-099). */
import type { MerchantBusinessMode, MerchantIndustryCode } from '@ipoint/types';
import type { ApiClient } from './index.js';

export interface StoreCoordinates {
  latitude: number;
  longitude: number;
}

/** Null where the merchant has not given the detail yet. */
export interface StoreDetailsDto {
  category: { code: MerchantIndustryCode; name: string } | null;
  business_mode: MerchantBusinessMode | null;
  coordinates: StoreCoordinates | null;
}

export interface StoreDetailsInput {
  category: MerchantIndustryCode;
  business_mode: MerchantBusinessMode;
  /** Required for `in_store` and `both`, and null for `online`. */
  coordinates: StoreCoordinates | null;
}

export interface MerchantStoreDetailsDto {
  branch_id: string;
  /** What members see now, also while a change waits for review. */
  approved: StoreDetailsDto;
  /** The last request, or null when nothing was ever submitted. */
  latest_request: {
    id: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED';
    details: StoreDetailsDto;
    /** Why the request was rejected. */
    review_note: string | null;
    submitted_at: string;
    reviewed_at: string | null;
  } | null;
}

export interface StoreDetailsReviewItemDto {
  id: string;
  branch_id: string;
  branch_name: string;
  submitted_at: string;
  approved: StoreDetailsDto;
  requested: StoreDetailsDto;
}

export type StoreDetailsReviewInput =
  | { decision: 'APPROVE'; reason?: string }
  | { decision: 'REJECT'; reason: string };

export class MerchantStoreDetailsApiClient {
  constructor(private readonly client: ApiClient) {}

  async getStoreDetails(
    branchId: string,
    marketId: string,
  ): Promise<MerchantStoreDetailsDto> {
    return (
      await this.client.get<MerchantStoreDetailsDto>(
        `/merchant/branches/${encodeURIComponent(branchId)}/store-details`,
        { marketId },
      )
    ).data;
  }

  /** Sends the details for review. Only one request can wait at a time. */
  async submitStoreDetails(
    branchId: string,
    marketId: string,
    input: StoreDetailsInput,
    idempotencyKey: string,
  ): Promise<MerchantStoreDetailsDto> {
    return (
      await this.client.post<MerchantStoreDetailsDto>(
        `/merchant/branches/${encodeURIComponent(branchId)}/store-details`,
        input,
        { marketId, idempotencyKey },
      )
    ).data;
  }
}

export class AdminStoreDetailsApiClient {
  constructor(private readonly client: ApiClient) {}

  /** Requests that wait for review, oldest first, up to 100 from `offset`. */
  async listStoreDetailsRequests(
    marketId: string,
    offset = 0,
  ): Promise<{ items: StoreDetailsReviewItemDto[]; total: number }> {
    return (
      await this.client.get<{
        items: StoreDetailsReviewItemDto[];
        total: number;
      }>(
        `/admin/markets/${encodeURIComponent(marketId)}/store-details?offset=${offset}`,
      )
    ).data;
  }

  async reviewStoreDetails(
    marketId: string,
    requestId: string,
    input: StoreDetailsReviewInput,
  ): Promise<{ id: string; status: 'APPROVED' | 'REJECTED' }> {
    return (
      await this.client.post<{ id: string; status: 'APPROVED' | 'REJECTED' }>(
        `/admin/markets/${encodeURIComponent(marketId)}/store-details/${encodeURIComponent(requestId)}/review`,
        input,
      )
    ).data;
  }
}

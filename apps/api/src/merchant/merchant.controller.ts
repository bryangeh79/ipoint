import {
  ConflictException,
  DefaultValuePipe,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Ip,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { CurrentActor } from '../auth/current-actor.decorator.js';
import type { RequestActor } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { RbacGuard, RequirePermission } from '../platform-access/rbac.guard.js';
import {
  merchantApplicationQueueSchema,
  merchantListSchema,
  merchantStatusActionSchema,
  reviewMerchantApplicationSchema,
  submitMerchantApplicationSchema,
  type MerchantApplicationQueueDto,
  type MerchantListDto,
  type MerchantStatusActionDto,
  type ReviewMerchantApplicationDto,
  type SubmitMerchantApplicationDto,
} from './dto/application.dto.js';
import {
  merchantListingSchema,
  type MerchantListingDto,
} from './dto/listing.dto.js';
import {
  storeDetailsReviewSchema,
  storeDetailsSchema,
  type StoreDetailsDto,
  type StoreDetailsReviewDto,
} from './dto/store-details.dto.js';
import {
  updateMerchantProfileSchema,
  type UpdateMerchantProfileDto,
} from './dto/profile.dto.js';
import {
  createMerchantDocumentIntentSchema,
  merchantKycQueueSchema,
  reviewMerchantKycSchema,
  submitMerchantKycSchema,
  type CreateMerchantDocumentIntentDto,
  type MerchantKycQueueDto,
  type ReviewMerchantKycDto,
  type SubmitMerchantKycDto,
} from './dto/kyc.dto.js';
import {
  registerMerchantSchema,
  type RegisterMerchantDto,
} from './dto/registration.dto.js';
import { MerchantOwnershipGuard } from './guards/merchant-ownership.guard.js';
import { merchantBadRequest, merchantErrorCodes } from './merchant.errors.js';
import { MerchantListingService } from './merchant-listing.service.js';
import { MerchantStoreDetailsService } from './merchant-store-details.service.js';
import {
  MerchantService,
  requireAccountActor,
  requireAdminActor,
  type MerchantRequestContext,
} from './merchant.service.js';

@Controller()
export class MerchantController {
  constructor(
    @Inject(MerchantService) private readonly merchants: MerchantService,
    @Inject(MerchantListingService)
    private readonly listings: MerchantListingService,
    @Inject(MerchantStoreDetailsService)
    private readonly storeDetails: MerchantStoreDetailsService,
  ) {}

  @Post('merchant/register')
  register(
    @Body(new ZodValidationPipe(registerMerchantSchema))
    input: RegisterMerchantDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.register(
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Get('merchant/branches/:branchId/profile')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  getProfile(@Param('branchId', new ParseUUIDPipe()) branchId: string) {
    return this.merchants.getProfile(branchId);
  }

  @Patch('merchant/branches/:branchId/profile')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  updateProfile(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(updateMerchantProfileSchema))
    input: UpdateMerchantProfileDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    if (
      input.logo_object_key !== undefined ||
      input.banner_object_key !== undefined
    ) {
      throw new ConflictException(
        'Submit store images through storefront review.',
      );
    }
    return this.merchants.updateProfile(
      branchId,
      requireAccountActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Post('merchant/branches/:branchId/profile/gallery')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  addGalleryEntry() {
    throw new ConflictException(
      'Submit store images through storefront review.',
    );
  }

  @Post('merchant/branches/:branchId/application/submit')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  submitApplication(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(submitMerchantApplicationSchema))
    input: SubmitMerchantApplicationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.submitApplication(
      branchId,
      requireAccountActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Get('merchant/branches/:branchId/application')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  getApplication(@Param('branchId', new ParseUUIDPipe()) branchId: string) {
    return this.merchants.getApplication(branchId);
  }

  /** Whether members can find the store, and why not. */
  @Get('merchant/branches/:branchId/listing')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  getListing(@Param('branchId', new ParseUUIDPipe()) branchId: string) {
    return this.listings.get(branchId);
  }

  /** What members see now, and the last request with its review. */
  @Get('merchant/branches/:branchId/store-details')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  getStoreDetails(@Param('branchId', new ParseUUIDPipe()) branchId: string) {
    return this.storeDetails.get(branchId);
  }

  @Post('merchant/branches/:branchId/store-details')
  @HttpCode(200)
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  submitStoreDetails(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @Headers('x-market-id') marketId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(storeDetailsSchema)) input: StoreDetailsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.storeDetails.submit(
      marketId,
      branchId,
      requireAccountActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Post('merchant/branches/:branchId/kyc/submit')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  submitKyc(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(submitMerchantKycSchema))
    input: SubmitMerchantKycDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.submitKyc(
      branchId,
      requireAccountActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Get('merchant/branches/:branchId/kyc')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  getKyc(@Param('branchId', new ParseUUIDPipe()) branchId: string) {
    return this.merchants.getKyc(branchId);
  }

  @Post('merchant/branches/:branchId/documents/upload-intent')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  createDocumentUploadIntent(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(createMerchantDocumentIntentSchema))
    input: CreateMerchantDocumentIntentDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.createDocumentUploadIntent(
      branchId,
      requireAccountActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Get('merchant/branches/:branchId/documents')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  listDocuments(@Param('branchId', new ParseUUIDPipe()) branchId: string) {
    return this.merchants.listDocuments(branchId);
  }

  @Get('merchant/branches/:branchId/documents/:documentId')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  getDocument(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
  ) {
    return this.merchants.getDocument(branchId, documentId);
  }

  @Get('merchant/branches/:branchId/documents/:documentId/download-metadata')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  getDocumentDownloadMetadata(
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @Param('documentId', new ParseUUIDPipe()) documentId: string,
  ) {
    return this.merchants.getDocumentDownloadMetadata(branchId, documentId);
  }

  @Get('admin/markets/:marketId/merchants/applications')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.view', { marketScoped: true })
  listApplications(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Query(new ZodValidationPipe(merchantApplicationQueueSchema))
    query: MerchantApplicationQueueDto,
  ) {
    return this.merchants.listApplications(marketId, query);
  }

  @Get('admin/markets/:marketId/merchants')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.view', { marketScoped: true })
  listMerchants(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Query(new ZodValidationPipe(merchantListSchema)) query: MerchantListDto,
  ) {
    return this.merchants.listMerchants(marketId, query);
  }

  @Get('admin/markets/:marketId/merchants/kyc')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.kyc.view', { marketScoped: true })
  listKycQueue(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Query(new ZodValidationPipe(merchantKycQueueSchema))
    query: MerchantKycQueueDto,
  ) {
    return this.merchants.listKycQueue(marketId, query);
  }

  @Get('admin/markets/:marketId/merchants/:branchId/kyc/review')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.kyc.approve', { marketScoped: true })
  getKycForReview(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.getKycForReview(
      marketId,
      branchId,
      requireAdminActor(actor),
      requestContext(request, ipAddress),
    );
  }

  @Post('admin/markets/:marketId/merchants/:branchId/kyc/review')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.kyc.approve', { marketScoped: true })
  reviewKyc(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(reviewMerchantKycSchema))
    input: ReviewMerchantKycDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.reviewKyc(
      marketId,
      branchId,
      requireAdminActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Post('admin/markets/:marketId/merchants/:branchId/application/review')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.approve', { marketScoped: true })
  reviewApplication(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(reviewMerchantApplicationSchema))
    input: ReviewMerchantApplicationDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.reviewApplication(
      marketId,
      branchId,
      requireAdminActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Post('admin/markets/:marketId/merchants/:branchId/suspend')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.suspend', { marketScoped: true })
  suspend(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(merchantStatusActionSchema))
    input: MerchantStatusActionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.suspend(
      marketId,
      branchId,
      requireAdminActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Post('admin/markets/:marketId/merchants/:branchId/reactivate')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.suspend', { marketScoped: true })
  reactivate(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(merchantStatusActionSchema))
    input: MerchantStatusActionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.reactivate(
      marketId,
      branchId,
      requireAdminActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  /** Reviewed by the same people as the store page. */
  @Get('admin/markets/:marketId/store-details')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('content.manage', { marketScoped: true })
  listStoreDetails(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    return this.storeDetails.list(marketId, offset);
  }

  @Post('admin/markets/:marketId/store-details/:requestId/review')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('content.manage', { marketScoped: true })
  reviewStoreDetails(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('requestId', new ParseUUIDPipe()) requestId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(storeDetailsReviewSchema))
    input: StoreDetailsReviewDto,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.storeDetails.review(
      marketId,
      requestId,
      requireAdminActor(actor),
      input,
      requestContext(request, ipAddress),
    );
  }

  /**
   * Lists a store for members or takes it off the list. Suspending and
   * reactivating a store changes the same thing, so the permission is shared.
   */
  @Post('admin/markets/:marketId/merchants/:branchId/listing')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.suspend', { marketScoped: true })
  setListing(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(merchantListingSchema))
    input: MerchantListingDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.listings.set(
      marketId,
      branchId,
      requireAdminActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }

  @Post('admin/markets/:marketId/merchants/:branchId/close')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.close', { marketScoped: true })
  close(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(merchantStatusActionSchema))
    input: MerchantStatusActionDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.merchants.close(
      marketId,
      branchId,
      requireAdminActor(actor),
      input,
      requireIdempotencyKey(idempotencyKey),
      requestContext(request, ipAddress),
    );
  }
}

function requireIdempotencyKey(value: string | undefined): string {
  const key = value?.trim();
  if (!key || key.length > 200) {
    merchantBadRequest(
      merchantErrorCodes.idempotencyRequired,
      'A valid Idempotency-Key header is required.',
    );
  }
  return key;
}

function requestContext(
  request: Request,
  ipAddress: string,
): MerchantRequestContext {
  const requestId = (request as unknown as Record<string, unknown>)[
    'requestId'
  ];
  return {
    ipAddress,
    userAgent: request.headers['user-agent'],
    ...(typeof requestId === 'string' ? { requestId } : {}),
  };
}

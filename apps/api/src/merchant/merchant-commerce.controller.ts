import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '../auth/auth.guard.js';
import { CurrentActor } from '../auth/current-actor.decorator.js';
import type { RequestActor } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { RbacGuard, RequirePermission } from '../platform-access/rbac.guard.js';
import { MerchantOwnershipGuard } from './guards/merchant-ownership.guard.js';
import {
  bankDecision,
  bankTopup,
  bankVerification,
  storefrontDecision,
  storefrontDraft,
  type BankDecision,
  type BankTopup,
  type BankVerification,
  type CommerceFile,
  type StorefrontDecision,
  type StorefrontDraft,
} from './merchant-commerce.dto.js';
import { MerchantStorefrontService } from './merchant-storefront.service.js';
import { McpBankTopupService } from './mcp-bank-topup.service.js';
import { requireAccountActor, requireAdminActor } from './merchant.service.js';
import { TransactionSecurityInterceptor } from '../transaction/transaction-security.interceptor.js';

function key(value: string | undefined) {
  const result = value?.trim();
  if (!result || result.length > 200)
    throw new BadRequestException('A valid Idempotency-Key is required.');
  return result;
}

@Controller()
@UseInterceptors(TransactionSecurityInterceptor)
export class MerchantCommerceController {
  constructor(
    @Inject(MerchantStorefrontService)
    private readonly storefront: MerchantStorefrontService,
    @Inject(McpBankTopupService) private readonly topups: McpBankTopupService,
  ) {}

  @Get('merchant/branches/:branchId/storefront')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  merchantContent(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Headers('x-market-id') marketId: string,
  ) {
    return this.storefront.list(marketId, branchId);
  }

  @Post('merchant/branches/:branchId/storefront')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 2 * 1024 * 1024,
        files: 1,
        fields: 7,
        fieldSize: 1024,
      },
    }),
  )
  draft(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Headers('x-market-id') marketId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @UploadedFile() file: CommerceFile | undefined,
    @Body(new ZodValidationPipe(storefrontDraft)) input: StorefrontDraft,
  ) {
    return this.storefront.draft(
      branchId,
      marketId,
      requireAccountActor(actor),
      input,
      file,
    );
  }

  @Post('merchant/branches/:branchId/storefront/:id/submit')
  @HttpCode(200)
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  submitContent(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-market-id') marketId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.storefront.merchantAction(
      branchId,
      marketId,
      requireAccountActor(actor),
      id,
      true,
    );
  }

  @Post('merchant/branches/:branchId/storefront/:id/archive')
  @HttpCode(200)
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  archiveContent(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-market-id') marketId: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.storefront.merchantAction(
      branchId,
      marketId,
      requireAccountActor(actor),
      id,
      false,
    );
  }

  @Get('merchant/branches/:branchId/storefront/:id/image')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  async merchantImage(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('x-market-id') marketId: string,
  ) {
    const image = await this.storefront.image(id, { marketId, branchId });
    return { type: image.type, base64: image.bytes.toString('base64') };
  }

  @Get('admin/markets/:marketId/storefront')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('content.manage', { marketScoped: true })
  adminContent(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    return this.storefront.list(marketId, undefined, offset);
  }

  @Get('admin/markets/:marketId/storefront/:id/image')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('content.manage', { marketScoped: true })
  async adminImage(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const image = await this.storefront.image(id, { marketId });
    return { type: image.type, base64: image.bytes.toString('base64') };
  }

  @Post('admin/markets/:marketId/storefront/:id/review')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('content.manage', { marketScoped: true })
  review(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(storefrontDecision)) input: StorefrontDecision,
  ) {
    return this.storefront.review(
      marketId,
      requireAdminActor(actor),
      id,
      input,
    );
  }

  @Get('merchant/branches/:branchId/mcp/bank-topups')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  async merchantTopups(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Headers('x-market-id') marketId: string,
  ) {
    const [destination, items] = await Promise.all([
      this.topups.destination(marketId),
      this.topups.list(marketId, branchId),
    ]);
    return { destination, items };
  }

  @Post('merchant/branches/:branchId/mcp/bank-topups')
  @UseGuards(AuthGuard, MerchantOwnershipGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: 5 * 1024 * 1024,
        files: 1,
        fields: 3,
        fieldSize: 1024,
      },
    }),
  )
  requestTopup(
    @Param('branchId', ParseUUIDPipe) branchId: string,
    @Headers('x-market-id') marketId: string,
    @Headers('idempotency-key') attempt: string | undefined,
    @CurrentActor() actor: RequestActor | undefined,
    @UploadedFile() file: CommerceFile | undefined,
    @Body(new ZodValidationPipe(bankTopup)) input: BankTopup,
  ) {
    return this.topups.submit(
      branchId,
      marketId,
      requireAccountActor(actor),
      key(attempt),
      input,
      file,
    );
  }

  @Get('admin/markets/:marketId/mcp/bank-topups')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.mcp.topup.view', { marketScoped: true })
  adminTopups(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    return this.topups.list(marketId, undefined, offset);
  }

  @Get('admin/markets/:marketId/mcp/bank-topups/:id/receipt')
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.mcp.topup.view', { marketScoped: true })
  receipt(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    return this.topups.receipt(marketId, id, requireAdminActor(actor));
  }

  @Post('admin/markets/:marketId/mcp/bank-topups/:id/verify')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.mcp.topup.verify', { marketScoped: true })
  verify(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(bankVerification)) input: BankVerification,
  ) {
    return this.topups.verify(marketId, id, requireAdminActor(actor), input);
  }

  @Post('admin/markets/:marketId/mcp/bank-topups/:id/decision')
  @HttpCode(200)
  @UseGuards(AuthGuard, RbacGuard)
  @RequirePermission('merchant.mcp.topup.approve', {
    marketScoped: true,
    targetParams: ['id'],
  })
  decide(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(bankDecision)) input: BankDecision,
  ) {
    return this.topups.decide(marketId, id, requireAdminActor(actor), input);
  }
}

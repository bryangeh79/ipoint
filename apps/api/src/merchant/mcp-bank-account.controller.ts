import {
  BadRequestException,
  Body,
  Controller,
  DefaultValuePipe,
  Get,
  Headers,
  HttpCode,
  Inject,
  Ip,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import type { RequestActor } from '../auth/auth.types.js';
import { CurrentActor } from '../auth/current-actor.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { RbacGuard, RequirePermission } from '../platform-access/rbac.guard.js';
import { TransactionSecurityInterceptor } from '../transaction/transaction-security.interceptor.js';
import {
  bankAccountChangeSchema,
  bankAccountReviewSchema,
  type BankAccountChangeDto,
  type BankAccountReviewDto,
} from './dto/bank-account.dto.js';
import { McpBankAccountService } from './mcp-bank-account.service.js';
import { merchantErrorCodes } from './merchant.errors.js';
import { requireAdminActor } from './merchant.service.js';

/** Receiving bank account of a market for merchant MCP top-ups (D-100). */
@Controller('admin/markets/:marketId/mcp/bank-account')
@UseGuards(AuthGuard, RbacGuard)
@UseInterceptors(TransactionSecurityInterceptor)
export class McpBankAccountController {
  constructor(
    @Inject(McpBankAccountService)
    private readonly accounts: McpBankAccountService,
  ) {}

  @Get()
  @RequirePermission('merchant.mcp.topup.view', { marketScoped: true })
  get(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Query('offset', new DefaultValuePipe(0), ParseIntPipe) offset: number,
  ) {
    return this.accounts.get(marketId, offset);
  }

  @Post('changes')
  @RequirePermission('merchant.mcp.topup.verify', {
    marketScoped: true,
    stepUpRequired: true,
  })
  propose(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(bankAccountChangeSchema))
    input: BankAccountChangeDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    const key = idempotencyKey?.trim();
    if (!key || key.length > 200)
      throw new BadRequestException({
        code: merchantErrorCodes.idempotencyRequired,
        message: 'A valid Idempotency-Key header is required.',
      });
    return this.accounts.propose(
      marketId,
      requireAdminActor(actor),
      input,
      key,
      context(request, ipAddress),
    );
  }

  @Post('changes/:changeId/review')
  @HttpCode(200)
  @RequirePermission('merchant.mcp.topup.approve', {
    marketScoped: true,
    targetParams: ['changeId'],
  })
  review(
    @Param('marketId', ParseUUIDPipe) marketId: string,
    @Param('changeId', ParseUUIDPipe) changeId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(bankAccountReviewSchema))
    input: BankAccountReviewDto,
    @Ip() ipAddress: string,
    @Req() request: Request,
  ) {
    return this.accounts.review(
      marketId,
      changeId,
      requireAdminActor(actor),
      input,
      context(request, ipAddress),
    );
  }
}

function context(request: Request, ipAddress: string) {
  const id = (request as Request & { requestId?: unknown }).requestId;
  return { ipAddress, ...(typeof id === 'string' ? { requestId: id } : {}) };
}

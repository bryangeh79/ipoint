import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Inject,
  UseGuards,
  Headers,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthGuard } from '../auth/auth.guard.js';
import { CurrentActor } from '../auth/current-actor.decorator.js';
import type { RequestActor } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { RequirePermission, RbacGuard } from '../platform-access/rbac.guard.js';
import { TransactionCorrectionService } from './transaction-correction.service.js';

const decisionSchema = z.enum(['approve', 'reject']);
const bodySchema = z
  .object({ reason: z.string().trim().min(1).max(500) })
  .strict();
const keySchema = z.string().uuid();

@ApiTags('Admin sale refunds')
@ApiBearerAuth()
@Controller('admin/sale-refunds/markets/:marketId')
@UseGuards(AuthGuard, RbacGuard)
export class AdminSaleRefundsController {
  constructor(
    @Inject(TransactionCorrectionService)
    private readonly corrections: TransactionCorrectionService,
  ) {}

  @Get('pending')
  @Header('Cache-Control', 'private, no-store')
  @RequirePermission('transaction.refund.review', {
    roleCode: 'FINANCE_APPROVER',
    marketScoped: true,
    stepUpRequired: false,
  })
  pending(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Query('after', new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return this.corrections.pendingRefunds(marketId, after);
  }

  @Post(':refundId/:decision')
  @RequirePermission('transaction.refund.review', {
    roleCode: 'FINANCE_APPROVER',
    marketScoped: true,
    targetParams: ['refundId', 'decision'],
  })
  decide(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('refundId', new ParseUUIDPipe()) refundId: string,
    @Param('decision', new ZodValidationPipe(decisionSchema))
    decision: 'approve' | 'reject',
    @Body(new ZodValidationPipe(bodySchema)) body: { reason: string },
    @Headers('idempotency-key') key: string,
    @CurrentActor() actor: RequestActor | undefined,
  ) {
    if (!actor?.adminUserId || actor.type !== 'ADMIN_USER')
      throw new ForbiddenException();
    if (!keySchema.safeParse(key).success)
      throw new BadRequestException('A UUID idempotency key is required.');
    return this.corrections.decideRefund(
      marketId,
      refundId,
      decision,
      {
        adminUserId: actor.adminUserId,
        sessionId: actor.sessionId,
        accountId: actor.accountId,
      },
      body.reason,
      key,
    );
  }
}

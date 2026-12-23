import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  Inject,
  InternalServerErrorException,
  Ip,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard.js';
import { CurrentActor } from '../auth/current-actor.decorator.js';
import type { RequestActor } from '../auth/auth.types.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { RbacGuard, RequirePermission } from '../platform-access/rbac.guard.js';
import {
  createRewardRuleSchema,
  storeRateLimitQuerySchema,
  type CreateRewardRuleDto,
  type StoreRateLimitQueryDto,
} from './admin-reward-ops.dto.js';
import { AdminRewardOpsError } from './admin-reward-ops.types.js';
import { AdminRewardOpsService } from './admin-reward-ops.service.js';
import type {
  AdminRewardOpsActor,
  AdminRewardRuleCreateResponse,
  AdminRewardRuleListResponse,
  AdminRewardStoreLimitDto,
} from './admin-reward-ops.types.js';

/**
 * P7-S6B Admin Reward Configuration adapter endpoints (frozen contract
 * §7.1, decisions P7-OD-04 / P7-OD-05).
 *
 * - `GET .../rules` — selected-market reward schedule projection
 *   (`reward.rule.read`, all admin roles, marketScoped): every rule
 *   version for the server-owned Current Admin Market with exact `%/day`
 *   decimal strings, the §7.1 package references, and the projected
 *   effective windows in market-local time AND resolved UTC.
 * - `POST .../rules` — schedule a new rule version (`reward.rule.schedule`,
 *   SUPER_ADMIN only, marketScoped, mandatory Idempotency-Key + reason).
 *   The adapter performs only Phase 7 orchestration (package maxima
 *   classification, market-local date → UTC instant conversion) and
 *   delegates the ENTIRE create to the secured canonical Phase 3 owner
 *   command (D-050): RBAC re-check, selected-market enforcement,
 *   exact 0%–0.05%/day rate bounds, future market-local 00:00 activation,
 *   append-only strictly-increasing windows under a transaction-safe
 *   advisory lock, operation-scoped idempotency, mandatory reason and the
 *   atomic owner audit. The server Current Admin Market (RbacGuard
 *   `adminMarketContext`) is passed through into the owner command.
 *
 * The market contract is enforced by the canonical RbacGuard
 * (`marketScoped`): the URL market must equal the server-owned Current
 * Admin Market and the actor must hold the market grant; any client-
 * supplied market disagreement returns 409 `MARKET_CONTEXT_MISMATCH`.
 * The owner command re-enforces the same contract in-process.
 */
@ApiTags('Admin Reward Operations')
@ApiBearerAuth()
@Controller('admin/reward-ops')
@UseGuards(AuthGuard, RbacGuard)
export class AdminRewardOpsController {
  constructor(
    @Inject(AdminRewardOpsService)
    private readonly ops: AdminRewardOpsService,
  ) {}

  @Get('markets/:marketId/rules')
  @RequirePermission('reward.rule.read', { marketScoped: true })
  @ApiOperation({
    summary: 'Selected-market reward schedule with package references.',
    description:
      'Read-only projection of the frozen Phase 3 reward rule versions for the server-owned Current Admin Market. Rates are exact decimal strings in %/day; every version shows the market-local activation time AND the resolved UTC. §7.1 package references (A 0.0125, B 0.025, C/D/E/F 0.05 %/day maxima) are included for the configuration surface. Writing stays on the POST endpoint, which delegates to the frozen Phase 3 owner command.',
  })
  @ApiResponse({ status: 200, description: 'Reward schedule.' })
  @ApiResponse({ status: 403, description: 'Permission or market denied.' })
  @ApiResponse({ status: 409, description: 'Market context mismatch.' })
  listRules(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
  ): Promise<AdminRewardRuleListResponse> {
    return this.ops.listRules(marketId);
  }

  @Get('markets/:marketId/stores/:branchId/rate-limit')
  @RequirePermission('reward.rule.read', { marketScoped: true })
  @ApiOperation({
    summary: 'Highest daily rate one store can be given.',
    description:
      'The lowest maximum among the packages the store sells on `effective_date` (today when omitted), or the 0.05%/day ceiling when it only has a special fee. Creating a store rate applies the same limit.',
  })
  @ApiResponse({ status: 200, description: 'Store rate limit.' })
  @ApiResponse({ status: 403, description: 'Permission or market denied.' })
  @ApiResponse({ status: 404, description: 'Store not in this market.' })
  @ApiResponse({ status: 409, description: 'Market context mismatch.' })
  storeRateLimit(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @Param('branchId', new ParseUUIDPipe()) branchId: string,
    @Query(new ZodValidationPipe(storeRateLimitQuerySchema))
    query: StoreRateLimitQueryDto,
  ): Promise<AdminRewardStoreLimitDto> {
    return this.handle(() =>
      this.ops.storeRateLimit(marketId, branchId, query.effective_date),
    );
  }

  @Post('markets/:marketId/rules')
  @RequirePermission('reward.rule.schedule', { marketScoped: true })
  @HttpCode(201)
  @ApiOperation({
    summary:
      'Schedule a reward rule version (Super Admin; future market-local 00:00 only).',
    description:
      'Phase 7 orchestration over the secured canonical Phase 3 owner command (D-050): the adapter classifies the §7.1 package maxima and converts the market-local activation date to the exact UTC instant, then delegates the entire create (RBAC, selected market, exact 0%–0.05%/day rate bounds, future market-local 00:00 activation, append-only strictly-increasing windows, operation-scoped idempotency, mandatory reason, atomic owner audit) to AdminRewardService.createRuleVersion. The Idempotency-Key header is mandatory: same key + same payload replays the original result; same key + different payload returns 409. The reason is mandatory and stored durably on the version row by the owner. `cap_percent` limits the iPoint one purchase can earn as a percent of its amount (default 100, must be above zero); above 100 also needs `cap_above_100_confirmed`. Send either `package_reference` or `merchant_branch_id`: a store rate replaces the package rate at that store, the store must belong to the selected market, its rate cannot exceed the maximum of the package the store sells, and its cap cannot exceed 100. From its start date a new rate also sets the daily iPoint of earlier sales. iPoint already credited does not change. A new cap applies to new sales only.',
  })
  @ApiResponse({ status: 201, description: 'Rule version scheduled.' })
  @ApiResponse({ status: 400, description: 'Invalid body or missing key.' })
  @ApiResponse({
    status: 404,
    description: 'Market not found, or store not in the selected market.',
  })
  @ApiResponse({
    status: 409,
    description: 'Overlap, idempotency conflict, or market context mismatch.',
  })
  @ApiResponse({
    status: 422,
    description:
      'Rate range/precision/package maximum or activation-time violation.',
  })
  createRule(
    @Param('marketId', new ParseUUIDPipe()) marketId: string,
    @CurrentActor() actor: RequestActor | undefined,
    @Body(new ZodValidationPipe(createRewardRuleSchema))
    input: CreateRewardRuleDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Ip() ip: string,
    @Req() request: Request,
  ): Promise<AdminRewardRuleCreateResponse> {
    return this.handle(() =>
      this.ops.createRule(
        this.actor(actor, request, ip),
        marketId,
        input,
        this.requireIdempotencyKey(idempotencyKey),
      ),
    );
  }

  // ─── Helpers ────────────────────────────────────────────────────────

  private actor(
    actor: RequestActor | undefined,
    request: Request,
    ipAddress: string,
  ): AdminRewardOpsActor {
    if (actor?.type !== 'ADMIN_USER' || !actor.adminUserId) {
      throw new ForbiddenException({
        code: 'PERMISSION_DENIED',
        message: 'You do not have permission for this action.',
      });
    }
    const requestId = (request as unknown as Record<string, unknown>)[
      'requestId'
    ];
    // Server-owned Current Admin Market resolved by the canonical RbacGuard
    // (marketScoped): passed through into the owner command so the create
    // gets the exact same selected-market enforcement as the canonical
    // route (D-050 contract).
    const marketContext = (
      request as Request & {
        adminMarketContext?: { marketId: string; contextVersion: number };
      }
    ).adminMarketContext;
    return {
      adminUserId: actor.adminUserId,
      ipAddress,
      ...(typeof requestId === 'string' ? { requestId } : {}),
      ...(marketContext
        ? {
            currentMarketId: marketContext.marketId,
            marketContextVersion: marketContext.contextVersion,
          }
        : {}),
    };
  }

  private requireIdempotencyKey(value: string | undefined): string {
    const key = value?.trim();
    if (!key || key.length > 200) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'A valid Idempotency-Key header is required.',
      });
    }
    return key;
  }

  private async handle<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof AdminRewardOpsError)) throw error;
      const body = {
        code: error.code,
        message: error.message,
        details: error.details,
      };
      switch (error.code) {
        case 'REWARD_MARKET_NOT_FOUND':
        case 'REWARD_STORE_NOT_FOUND':
        case 'REWARD_RULE_VERSION_NOT_FOUND':
          throw new NotFoundException(body);
        case 'PERMISSION_DENIED':
        case 'MARKET_ACCESS_DENIED':
          throw new ForbiddenException(body);
        case 'REWARD_RATE_OUT_OF_RANGE':
        case 'REWARD_RATE_PRECISION_EXCEEDED':
        case 'REWARD_RATE_EXCEEDS_GOVERNANCE_LIMIT':
        case 'REWARD_RATE_EXCEEDS_PACKAGE_MAX':
        case 'REWARD_CAP_CONFIRMATION_REQUIRED':
        case 'REWARD_STORE_CAP_INVALID':
        case 'REWARD_ACTIVATION_NOT_FUTURE':
          throw new UnprocessableEntityException(body);
        case 'REWARD_EFFECTIVE_WINDOW_OVERLAP':
        case 'REWARD_IDEMPOTENCY_CONFLICT':
        case 'MARKET_SELECTION_REQUIRED':
        case 'MARKET_CONTEXT_MISMATCH':
          throw new ConflictException(body);
        case 'IDEMPOTENCY_KEY_REQUIRED':
        case 'REASON_REQUIRED':
          throw new BadRequestException(body);
        default:
          throw new InternalServerErrorException(body);
      }
    }
  }
}

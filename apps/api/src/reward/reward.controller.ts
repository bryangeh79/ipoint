import {
  ConflictException,
  Controller,
  Get,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/auth.guard.js';
import { AuthenticatedMember } from '../auth/authenticated-member.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  planListQuerySchema,
  purchaseRewardListQuerySchema,
  ruleListQuerySchema,
  type PlanListQueryDto,
  type PurchaseRewardListQueryDto,
  type RuleListQueryDto,
} from './reward.dto.js';
import { RewardError } from './reward.types.js';
import { RewardService } from './reward.service.js';

@ApiTags('Rewards')
@Controller({ path: 'rewards', version: '1' })
export class RewardController {
  constructor(@Inject(RewardService) private readonly reward: RewardService) {}

  // ─── Member endpoints ─────────────────────────────────────────────

  @Get('plans')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List reward plans for the authenticated member' })
  @ApiResponse({ status: 200, description: 'Paginated list of reward plans.' })
  async listMemberPlans(
    @AuthenticatedMember() accountId: string,
    @Query(new ZodValidationPipe(planListQuerySchema)) query: PlanListQueryDto,
  ) {
    const memberId = await this.reward.resolveMemberId(accountId);
    return this.handle(() => this.reward.getMemberPlans(memberId, query));
  }

  @Get('plans/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get reward plan detail' })
  @ApiResponse({ status: 200, description: 'Reward plan detail.' })
  async getPlan(
    @AuthenticatedMember() accountId: string,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const memberId = await this.reward.resolveMemberId(accountId);
    return this.handle(() => this.reward.getPlan(id, memberId));
  }

  @Get('purchases')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({
    summary:
      'List member purchase rewards and the next estimated credit in one market',
  })
  @ApiQuery({
    name: 'marketId',
    required: true,
    schema: { type: 'string', format: 'uuid' },
  })
  @ApiQuery({
    name: 'page',
    required: false,
    schema: { type: 'integer', minimum: 1, default: 1 },
  })
  @ApiQuery({
    name: 'pageSize',
    required: false,
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
  })
  @ApiResponse({
    status: 200,
    description: 'Paginated purchases and a market-wide estimate.',
  })
  async listPurchaseRewards(
    @AuthenticatedMember() accountId: string,
    @Query(new ZodValidationPipe(purchaseRewardListQuerySchema))
    query: PurchaseRewardListQueryDto,
  ) {
    const memberId = await this.reward.resolveMemberId(accountId);
    return this.handle(() =>
      this.reward.getMemberPurchaseRewards(memberId, query),
    );
  }

  // ─── Admin Rule Version endpoints ──────────────────────────────────

  @Get('rules')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List reward rule versions (admin)' })
  @ApiResponse({ status: 200, description: 'Paginated list of rule versions.' })
  async listRules(
    @Query(new ZodValidationPipe(ruleListQuerySchema)) query: RuleListQueryDto,
  ) {
    return this.handle(() => this.reward.getRuleVersions(query));
  }

  @Get('rules/:id')
  @UseGuards(AuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get reward rule version detail' })
  @ApiResponse({ status: 200, description: 'Rule version detail.' })
  async getRule(@Param('id') id: string) {
    return this.handle(() => this.reward.getRuleVersion(id));
  }

  // ─── Error Handling ────────────────────────────────────────────────

  private async handle<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof RewardError)) throw error;

      const body = {
        code: error.code,
        message: error.message,
        details: error.details,
      };

      switch (error.code) {
        case 'REWARD_PLAN_NOT_FOUND':
        case 'REWARD_RULE_VERSION_NOT_FOUND':
        case 'REWARD_SOURCE_NOT_FOUND':
          throw new NotFoundException(body);
        case 'REWARD_PLAN_DUPLICATE':
        case 'REWARD_SOURCE_DUPLICATE':
        case 'REWARD_SOURCE_ALREADY_CONSUMED':
          throw new ConflictException(body);
        case 'REWARD_PLAN_INVALID_STATE':
        case 'REWARD_RULE_NO_EFFECTIVE_VERSION':
          throw new HttpException(body, HttpStatus.UNPROCESSABLE_ENTITY);
        case 'REWARD_MARKET_ACCESS_DENIED':
          throw new HttpException(body, HttpStatus.FORBIDDEN);
        default:
          throw new HttpException(body, HttpStatus.INTERNAL_SERVER_ERROR);
      }
    }
  }
}

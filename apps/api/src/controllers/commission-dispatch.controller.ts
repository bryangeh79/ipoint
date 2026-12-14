import { createHash } from 'node:crypto';
import {
  BadRequestException,
  CanActivate,
  ConflictException,
  Controller,
  ExecutionContext,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Injectable,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { sql } from 'drizzle-orm';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { RbacGuard, RequirePermission } from '../platform-access/rbac.guard.js';
import {
  controlAudit,
  families,
  type Control,
  type Family,
} from '../domain/commission/dispatch-control.js';
import { reconcileDispatch } from '../domain/commission/dispatch-review.js';

type Request = AuthenticatedRequest & {
  adminMarketContext?: { marketId: string; contextVersion: number };
};
const actions = ['PAUSE', 'REVIEW', 'RESUME'] as const;
type Action = (typeof actions)[number];
const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');

function operation(req: Request) {
  const body = req.body as { action?: Action } | undefined;
  return req.method === 'GET'
    ? 'STATUS'
    : (actions.find((a) => a === body?.action) ?? 'INVALID');
}

// Guard rejection happens before Nest invokes the handler. Record the trusted
// session identity where available, without copying headers, tokens or body.
async function auditFailure(
  db: DatabaseService,
  req: Request,
  error: unknown,
): Promise<never> {
  const status = error instanceof HttpException ? error.getStatus() : 500;
  const response = error instanceof HttpException ? error.getResponse() : null;
  const reason =
    response && typeof response === 'object' && 'code' in response
      ? String(response.code)
      : 'HTTP_' + status;
  const scope = req.params['marketId'];
  const actor = req.actor;
  await db.runTransaction((tx) =>
    controlAudit(tx, {
      actor: actor?.adminUserId,
      account: actor?.accountId,
      marketId: req.adminMarketContext?.marketId,
      family: families.find((f) => f === req.params['family']) ?? 'MARKET',
      action: operation(req),
      result: status < 500 ? 'DENIED' : 'FAILURE',
      reason,
      after: {
        status,
        requestedMarket:
          typeof scope === 'string' && /^[a-f0-9-]{36}$/i.test(scope)
            ? scope
            : null,
      },
    }),
  );
  throw error;
}

@Injectable()
export class DispatchGuard implements CanActivate {
  constructor(
    @Inject(AuthGuard) private readonly auth: AuthGuard,
    @Inject(RbacGuard) private readonly rbac: RbacGuard,
    @Inject(DatabaseService) private readonly db: DatabaseService,
  ) {}
  async canActivate(context: ExecutionContext) {
    try {
      if (
        !(await this.auth.canActivate(context)) ||
        !(await this.rbac.canActivate(context))
      )
        throw new ForbiddenException();
      return true;
    } catch (error) {
      return auditFailure(
        this.db,
        context.switchToHttp().getRequest<Request>(),
        error,
      );
    }
  }
}

function conflict(code: string): never {
  throw new ConflictException({
    code,
    message: 'Refresh the dispatch status and reconcile before continuing.',
  });
}

// The rate page supplies the existing navigation and authenticated market
// context. The dedicated bit on that exact access grant is mandatory even
// for SUPER_ADMIN. Recheck and lock authority in the command transaction.
async function authorize(
  tx: DatabaseTransaction,
  req: Request,
  marketId: string,
) {
  const actor = req.actor;
  if (
    !actor?.adminUserId ||
    actor.type !== 'ADMIN_USER' ||
    req.adminMarketContext?.marketId !== marketId
  )
    throw new ForbiddenException();
  const result = await tx.execute(sql`
   SELECT 1 FROM sessions s
   JOIN admin_users u ON u.id=s.admin_user_id AND u.account_id=s.account_id
   JOIN accounts a ON a.id=u.account_id
   JOIN role_assignments ra ON ra.admin_user_id=u.id AND ra.revoked_at IS NULL
   JOIN roles r ON r.id=ra.role_id AND r.archived_at IS NULL AND r.code='SUPER_ADMIN'
   JOIN market_access ma ON ma.admin_user_id=u.id AND ma.market_id=s.current_admin_market_id
   JOIN markets m ON m.id=ma.market_id AND m.status='ACTIVE'
   WHERE s.id=${actor.sessionId} AND u.id=${actor.adminUserId} AND s.account_id=${actor.accountId}
     AND s.market_context_version=${req.adminMarketContext.contextVersion} AND s.current_admin_market_id=${marketId}
     AND s.actor_purpose='ADMIN' AND s.revoked_at IS NULL AND s.access_expires_at>now()
     AND a.status='ACTIVE' AND u.status='ACTIVE' AND u.archived_at IS NULL
     AND ma.revoked_at IS NULL AND ma.commission_dispatch_control
   FOR SHARE OF s,u,a,ra,r,ma,m`);
  if (!result.rowCount)
    throw new ForbiddenException({
      code: 'DISPATCH_GRANT_REQUIRED',
      message: 'A market-specific dispatch grant is required.',
    });
  return actor.adminUserId;
}

@ApiTags('Admin Commission Operations')
@ApiBearerAuth()
@Controller('admin/commission-ops/markets/:marketId/dispatch')
@UseGuards(DispatchGuard)
@RequirePermission('commission.rate.read', { marketScoped: true })
export class CommissionDispatchController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @ApiOperation({
    summary:
      'View market transaction commission holds and reconciliation evidence',
  })
  status(@Req() req: Request, @Param('marketId') marketId: string) {
    return this.db
      .runTransaction(async (tx) => {
        const admin = await authorize(tx, req, marketId);
        const { rows } = await tx.execute<
          Control & { pending: number; claimed: number; failed: number }
        >(sql`
       SELECT c.*,f.family AS event_type,q.pending,q.claimed,q.failed
       FROM (VALUES ('MEMBER_CONSUMPTION'),('MERCHANT_RECRUITMENT')) AS f(family)
       LEFT JOIN commission_dispatch_control c ON c.market_id=${marketId} AND c.event_type=f.family
       CROSS JOIN LATERAL (
         SELECT count(*) FILTER(WHERE d.status='PENDING')::int pending,
           count(*) FILTER(WHERE d.status='PROCESSING')::int claimed,
           count(*) FILTER(WHERE d.status='FAILED')::int failed
         FROM transaction_commission_dispatch d JOIN transactions t ON t.id=d.transaction_id
         WHERE t.market_id=${marketId} AND d.event_type=f.family AND d.status<>'COMPLETED'
       ) q ORDER BY f.family`);
        const controls = [];
        for (const row of rows) {
          const mine = row.requested_by === admin;
          const snapshot =
            row.phase === 'PAUSED'
              ? await reconcileDispatch(tx, marketId, row.event_type)
              : null;
          const reviewed = !!snapshot && snapshot.digest === row.review_digest;
          controls.push({
            family: row.event_type,
            phase: row.phase ?? 'RUNNING',
            revision: row.revision ?? 0,
            reason: row.reason,
            requestedBy: row.requested_by,
            updatedAt: row.updated_at,
            pending: row.pending,
            claimed: row.claimed,
            failed: row.failed,
            mine,
            reviewed,
            snapshot,
          });
        }
        return { marketId, controls };
      })
      .catch((error) => auditFailure(this.db, req, error));
  }

  @Post(':family')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Request a market hold, review a paused scope or approve its release',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['action', 'revision', 'reason'],
      properties: {
        action: { type: 'string', enum: [...actions] },
        revision: { type: 'integer', minimum: 0 },
        reason: { type: 'string', minLength: 8, maxLength: 500 },
        digest: { type: 'string' },
      },
    },
  })
  command(
    @Req() req: Request,
    @Param('marketId') marketId: string,
    @Param('family') family: Family,
    @Headers('idempotency-key') key?: string,
  ) {
    return this.db
      .runTransaction(async (tx) => {
        const admin = await authorize(tx, req, marketId);
        const { action, reason, revision, digest } = (req.body ?? {}) as Record<
          string,
          unknown
        >;
        if (
          !key ||
          key.length > 200 ||
          !key.trim() ||
          !families.includes(family) ||
          !actions.includes(action as Action) ||
          typeof reason !== 'string' ||
          reason.trim().length < 8 ||
          reason.length > 500 ||
          typeof revision !== 'number' ||
          !Number.isSafeInteger(revision) ||
          revision < 0 ||
          (action !== 'PAUSE' &&
            (typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)))
        )
          throw new BadRequestException({
            code: 'DISPATCH_COMMAND_INVALID',
            message: 'Supply a reason, current revision and request key.',
          });
        const requestId = hash(JSON.stringify([admin, family, key]));
        const signature = hash(
          JSON.stringify([action, revision, reason.trim(), digest]),
        );
        await tx.execute(sql`INSERT INTO commission_dispatch_control(market_id,event_type,phase)
       VALUES(${marketId},${family},'RUNNING') ON CONFLICT DO NOTHING`);
        const {
          rows: [row],
        } =
          await tx.execute<Control>(sql`SELECT * FROM commission_dispatch_control
       WHERE market_id=${marketId} AND event_type=${family} FOR UPDATE`);
        if (!row) throw new Error('DISPATCH_SCOPE_UNAVAILABLE');
        const prior = await tx.execute<{
          after: { signature: string; response: unknown };
        }>(sql`
       SELECT after FROM audit_logs WHERE market_id=${marketId} AND request_id=${requestId}
         AND entity_type='commission_dispatch_control' AND result='SUCCESS'`);
        if (prior.rows[0]) {
          if (prior.rows[0].after.signature !== signature)
            conflict('DISPATCH_KEY_CONFLICT');
          await controlAudit(tx, {
            actor: admin,
            marketId,
            family,
            action: 'REPLAY',
            reason: reason.trim(),
            after: { requestId, action, revision },
          });
          return prior.rows[0].after.response;
        }
        if (row.revision !== revision) conflict('DISPATCH_CHANGED');
        let phase: Control['phase'];
        let snapshot = null;
        if (action === 'PAUSE') {
          if (row.phase !== 'RUNNING') conflict('DISPATCH_NOT_RUNNING');
          phase = 'REQUESTED';
        } else {
          if (row.phase !== 'PAUSED') conflict('DISPATCH_NOT_PAUSED');
          const requester = row.requested_by === admin;
          if (
            (action === 'RESUME' && requester) ||
            (action === 'REVIEW' && !requester)
          )
            throw new ForbiddenException({
              code: 'DISPATCH_SEPARATION_REQUIRED',
              message:
                'The requester reviews and another authorized administrator resumes.',
            });
          snapshot = await reconcileDispatch(tx, marketId, family);
          if (
            snapshot.claimed ||
            snapshot.exceptions ||
            snapshot.digest !== digest
          )
            conflict('DISPATCH_RECONCILIATION_REQUIRED');
          if (action === 'RESUME' && row.review_digest !== digest)
            conflict('DISPATCH_REVIEW_REQUIRED');
          phase = action === 'REVIEW' ? 'PAUSED' : 'RUNNING';
        }
        await tx.execute(sql`
       UPDATE commission_dispatch_control SET phase=${phase},revision=revision+1,updated_at=clock_timestamp(),
        requested_by=${phase === 'RUNNING' ? null : admin}::uuid,
        reason=${action === 'REVIEW' ? row.reason : reason.trim()},review_digest=${action === 'REVIEW' ? digest : null}
       WHERE market_id=${marketId} AND event_type=${family}`);
        const response = { marketId, family, phase, revision: revision + 1 };
        await controlAudit(tx, {
          actor: admin,
          marketId,
          family,
          action: String(action),
          requestId,
          reason: reason.trim(),
          before: { phase: row.phase, revision, requestedBy: row.requested_by },
          after: { signature, response, snapshot },
        });
        return response;
      })
      .catch((error) => auditFailure(this.db, req, error));
  }
}

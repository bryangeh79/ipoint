import {
  ApiError,
  createIdempotencyKey,
  type AdminRewardRuleCreateInput,
  type AdminRewardRuleListDto,
  type AdminRewardStoreLimitDto,
} from '@ipoint/api-client';
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  FormField,
  Input,
  PageHeader,
  Select,
  Table,
} from '@ipoint/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { adminRewardOpsApi } from './admin-api.js';
import { useAdminSession } from './admin-session.js';
import {
  canScheduleRewardRules,
  canViewRewardRules,
  describeRewardReadError,
  describeRewardWriteError,
  describeStoreLimit,
  formatRewardCap,
  formatRewardUtc,
  formatRewardWindow,
  marketLocalTomorrow,
  orderRewardRules,
  resolveLocalMidnightUtc,
  rewardAboveMaxNote,
  rewardCapAbove100,
  rewardCapDefaultPercent,
  rewardCapValid,
  rewardCheckoutNote,
  rewardEffectiveDateFuture,
  rewardRateGrammarValid,
  rewardRateWithinGovernance,
  rewardRateWithinPackageMax,
  rewardRuleScope,
  type RewardPageErrorCopy,
} from './reward-config-model.js';
import {
  RewardEmptyState,
  RewardErrorState,
  RewardScheduleBlockedNotice,
  RewardScheduleSkeleton,
  RewardWindowStatusBadge,
} from './reward-config-states.js';
import { RewardStorePicker, type RewardStore } from './reward-store-picker.js';
import {
  canPerformSensitiveAdminWrite,
  useAdminWriteEnvironment,
} from './pwa-policy.js';

/**
 * P7-S6B Admin Reward Configuration page (frozen contract §7.1, decisions
 * P7-OD-04 / P7-OD-05, D-046).
 *
 * - Selected-market reward schedule: every rule version with exact `%/day`
 *   decimal rates, the §7.1 package references (A 0.0125, B 0.025,
 *   C/D/E/F 0.05 %/day maxima) and the projected effective windows in
 *   market-local time AND resolved UTC. Read via the Phase 7 adapter
 *   (`reward.rule.read`, all admin roles).
 * - Scheduling a new version is SUPER_ADMIN-only
 *   (`reward.rule.schedule`, marketScoped): rate validated client-side as
 *   a UI affordance (0%–0.05%/day, at most six decimals, package A–F
 *   maxima), activation only at a strictly future market-local 00:00
 *   (the picker shows the market-local wall time AND the resolved UTC),
 *   a mandatory reason, and an Idempotency-Key (same key + same payload
 *   replays the original result). The server delegates the insert to the
 *   frozen Phase 3 owner command and records the privileged audit.
 *
 * All rates are exact decimal strings and are never parsed client-side.
 * UI affordances are never authorization — the server enforces permission,
 * market, and state.
 */

type ScheduleLoad =
  | { status: 'loading' }
  | { status: 'ready'; schedule: AdminRewardRuleListDto }
  | ({ status: 'error' } & RewardPageErrorCopy);

interface ActionMessage {
  tone: 'success' | 'error';
  text: string;
}

export function useRewardSchedule(marketId: string | undefined): {
  load: ScheduleLoad;
  retry: () => void;
} {
  const [load, setLoad] = useState<ScheduleLoad>({ status: 'loading' });
  const [retryKey, setRetryKey] = useState(0);
  useEffect(() => {
    if (!marketId) return;
    let cancelled = false;
    setLoad({ status: 'loading' });
    adminRewardOpsApi
      .listRules(marketId)
      .then((schedule) => {
        if (!cancelled) setLoad({ status: 'ready', schedule });
      })
      .catch((error: unknown) => {
        if (!cancelled)
          setLoad({ status: 'error', ...describeRewardReadError(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [marketId, retryKey]);
  const retry = useCallback(() => setRetryKey((value) => value + 1), []);
  return { load, retry };
}

/** Reads the limit of the chosen store; null while loading or not chosen. */
function useStoreLimit(
  marketId: string | undefined,
  storeId: string | undefined,
  effectiveDate: string | undefined,
): { limit: AdminRewardStoreLimitDto | null; failed: boolean } {
  const [state, setState] = useState<{
    limit: AdminRewardStoreLimitDto | null;
    failed: boolean;
  }>({ limit: null, failed: false });
  useEffect(() => {
    setState({ limit: null, failed: false });
    if (!marketId || !storeId) return;
    let cancelled = false;
    adminRewardOpsApi
      .storeRateLimit(marketId, storeId, effectiveDate)
      .then((limit) => {
        if (!cancelled) setState({ limit, failed: false });
      })
      .catch(() => {
        if (!cancelled) setState({ limit: null, failed: true });
      });
    return () => {
      cancelled = true;
    };
  }, [marketId, storeId, effectiveDate]);
  return state;
}

interface ScheduleDraft {
  scope: 'PACKAGE' | 'STORE';
  store: RewardStore | null;
  package_reference: string;
  rate: string;
  cap_percent: string;
  cap_confirmed: boolean;
  effective_date: string;
  reason: string;
}

const emptyDraft: ScheduleDraft = {
  scope: 'PACKAGE',
  store: null,
  package_reference: 'C',
  rate: '',
  cap_percent: rewardCapDefaultPercent,
  cap_confirmed: false,
  effective_date: '',
  reason: '',
};

export function RewardConfigPage() {
  const { marketId } = useParams<{ marketId: string }>();
  const session = useAdminSession();
  const permissions = session.bootstrap?.effectivePermissions ?? [];
  const environment = useAdminWriteEnvironment();
  const canWrite = canPerformSensitiveAdminWrite(environment);
  const { load: scheduleLoad, retry: retrySchedule } =
    useRewardSchedule(marketId);

  const [draft, setDraft] = useState<ScheduleDraft>(emptyDraft);
  const [message, setMessage] = useState<ActionMessage | null>(null);
  const [saving, setSaving] = useState(false);
  // An unchanged request keeps its key, so a retry cannot schedule it twice.
  const attempt = useRef({ request: '', key: '' });
  const canSchedule = canScheduleRewardRules(permissions) && canWrite;

  const timezone =
    scheduleLoad.status === 'ready' ? scheduleLoad.schedule.timezone : 'UTC';

  // Resolved-UTC preview of the chosen activation (display helper only).
  const resolvedPreview = useMemo(() => {
    const midnight = resolveLocalMidnightUtc(draft.effective_date, timezone);
    if (!midnight) return null;
    return {
      utc: formatRewardUtc(midnight.toISOString()),
      local: `${draft.effective_date} 00:00:00`,
    };
  }, [draft.effective_date, timezone]);

  const forStore = draft.scope === 'STORE';
  const packageMax =
    scheduleLoad.status === 'ready' && !forStore
      ? scheduleLoad.schedule.packages.find(
          (entry) => entry.code === draft.package_reference,
        )?.max_rate_per_day
      : undefined;

  // Asked again for the start date: the store may sell another package then.
  const { limit: storeLimit, failed: storeLimitFailed } = useStoreLimit(
    marketId,
    forStore ? draft.store?.id : undefined,
    rewardEffectiveDateFuture(draft.effective_date, timezone)
      ? draft.effective_date
      : undefined,
  );

  const capAbove100 = rewardCapAbove100(draft.cap_percent);

  const rules = useMemo(() => {
    if (scheduleLoad.status !== 'ready') return [];
    return orderRewardRules(scheduleLoad.schedule.rules);
  }, [scheduleLoad]);

  async function scheduleRate() {
    if (!marketId || !canSchedule || saving) return;
    if (forStore && !draft.store) {
      setMessage({ tone: 'error', text: 'Choose the store for this rate.' });
      return;
    }
    if (!rewardRateGrammarValid(draft.rate)) {
      setMessage({
        tone: 'error',
        text: 'Rate must be a non-negative decimal string with at most 6 decimal places.',
      });
      return;
    }
    if (!rewardRateWithinGovernance(draft.rate)) {
      setMessage({
        tone: 'error',
        text: 'A reward rate above 0.05% per day requires a new governance decision.',
      });
      return;
    }
    if (
      packageMax !== undefined &&
      !rewardRateWithinPackageMax(draft.rate, packageMax)
    ) {
      setMessage({
        tone: 'error',
        text: `The reward rate exceeds the ${draft.package_reference} package maximum of ${packageMax}% per day.`,
      });
      return;
    }
    if (
      storeLimit &&
      !rewardRateWithinPackageMax(draft.rate, storeLimit.max_rate_per_day)
    ) {
      setMessage({
        tone: 'error',
        text: `This rate is too high. ${describeStoreLimit(storeLimit)}`,
      });
      return;
    }
    if (!rewardCapValid(draft.cap_percent)) {
      setMessage({
        tone: 'error',
        text: 'The cap must be above 0% with at most 6 decimal places.',
      });
      return;
    }
    if (capAbove100 && forStore) {
      setMessage({
        tone: 'error',
        text: 'The cap of a store rate must be above 0% and at most 100%.',
      });
      return;
    }
    if (capAbove100 && !draft.cap_confirmed) {
      setMessage({
        tone: 'error',
        text: 'Confirm the cap above 100% before scheduling.',
      });
      return;
    }
    if (!rewardEffectiveDateFuture(draft.effective_date, timezone)) {
      setMessage({
        tone: 'error',
        text: 'Reward rates activate only at a strictly future market-local 00:00.',
      });
      return;
    }
    if (draft.reason.trim().length === 0) {
      setMessage({
        tone: 'error',
        text: 'A reason is mandatory for every scheduled reward rate.',
      });
      return;
    }
    const input: AdminRewardRuleCreateInput = {
      ...(draft.store && forStore
        ? { merchant_branch_id: draft.store.id }
        : {
            package_reference: draft.package_reference as
              | 'A'
              | 'B'
              | 'C'
              | 'D'
              | 'E'
              | 'F',
          }),
      rate: draft.rate.trim(),
      cap_percent: draft.cap_percent.trim(),
      ...(capAbove100 ? { cap_above_100_confirmed: true } : {}),
      effective_date: draft.effective_date,
      reason: draft.reason.trim(),
    };
    const request = JSON.stringify([marketId, input]);
    if (attempt.current.request !== request)
      attempt.current = { request, key: createIdempotencyKey() };
    setSaving(true);
    try {
      await adminRewardOpsApi.createRule(marketId, input, attempt.current.key);
      attempt.current = { request: '', key: '' };
      setMessage({
        tone: 'success',
        text: `Reward rate scheduled for ${
          forStore ? draft.store?.name : `package ${draft.package_reference}`
        }.`,
      });
      setDraft(emptyDraft);
      retrySchedule();
    } catch (error: unknown) {
      const unanswered =
        !(error instanceof ApiError) ||
        error.status >= 500 ||
        (error.status === 0 && error.body.code !== 'NETWORK_OFFLINE');
      setMessage({
        tone: 'error',
        text: unanswered
          ? 'The server did not confirm this rate. Submit it again unchanged; it will not be scheduled twice.'
          : describeRewardWriteError(error),
      });
    } finally {
      setSaving(false);
    }
  }

  const minDate = marketLocalTomorrow(timezone);

  return (
    <div className="admin-page">
      <PageHeader
        title="Reward rate configuration"
        description="Selected-market reward schedule with §7.1 package references. Rates are exact decimals (%/day, 0%–0.05%); every version activates at a future market-local 00:00 and scheduling is Super Admin only."
      />

      {message ? (
        <Alert tone={message.tone} title="Reward configuration" role="status">
          {message.text}
        </Alert>
      ) : null}

      {/* ── Schedule ────────────────────────────────────────────────── */}
      <section aria-label="Reward schedule">
        <h2 className="admin-reward-section">Reward schedule</h2>
        {scheduleLoad.status === 'loading' ? <RewardScheduleSkeleton /> : null}
        {scheduleLoad.status === 'error' ? (
          <RewardErrorState
            title={scheduleLoad.title}
            description={scheduleLoad.description}
            onRetry={retrySchedule}
          />
        ) : null}
        {scheduleLoad.status === 'ready' && rules.length === 0 ? (
          <RewardEmptyState />
        ) : null}
        {scheduleLoad.status === 'ready' && rules.length > 0 ? (
          <Card>
            {rules.some((rule) => rule.checkout_use === 'NO_CAP') ? (
              <p className="admin-reward-muted">
                Checkout needs a cap. To replace a rate that has none, schedule
                a new rate for the same package or store.
              </p>
            ) : null}
            {rules.some((rule) => rewardAboveMaxNote(rule)) ? (
              <p className="admin-reward-muted">
                A store rate above the maximum of a package the store sells is
                not used for that package. Checkout and daily iPoint use the
                package&apos;s own rate.
              </p>
            ) : null}
            <Table aria-label="Reward schedule">
              <thead>
                <tr>
                  <th scope="col">Rule scope</th>
                  <th scope="col">Rate (%/day)</th>
                  <th scope="col">Cap per purchase</th>
                  <th scope="col">Window status</th>
                  <th scope="col">Effective window (market-local)</th>
                  <th scope="col">Resolved UTC</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((rule) => {
                  const aboveMax = rewardAboveMaxNote(rule);
                  const note =
                    aboveMax && rule.checkout_use === 'RATE_NOT_USED'
                      ? null
                      : rewardCheckoutNote(rule.checkout_use);
                  return (
                    <tr key={rule.id}>
                      <td data-testid={`reward-package-${rule.id}`}>
                        {rewardRuleScope(rule)}
                      </td>
                      <td data-testid={`reward-rate-${rule.id}`}>
                        {rule.reward_rate}
                        {aboveMax ? (
                          <>
                            {' '}
                            <Badge tone="error">{aboveMax}</Badge>
                          </>
                        ) : null}
                      </td>
                      <td data-testid={`reward-cap-${rule.id}`}>
                        {formatRewardCap(rule)}
                        {note ? (
                          <>
                            {' '}
                            <Badge tone={note.tone}>{note.text}</Badge>
                          </>
                        ) : null}
                      </td>
                      <td>
                        <RewardWindowStatusBadge status={rule.window_status} />
                      </td>
                      <td>{formatRewardWindow(rule)}</td>
                      <td>
                        <span className="admin-reward-muted">
                          {rule.effective_from_utc}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </Card>
        ) : null}
      </section>

      {/* ── §7.1 package references ─────────────────────────────────── */}
      <section aria-label="Package rate maxima">
        <h2 className="admin-reward-section">Package rate maxima (§7.1)</h2>
        {scheduleLoad.status === 'ready' ? (
          <Card>
            <p className="admin-reward-muted">
              A version for a package cannot exceed its locked maximum; the
              global governance ceiling is 0.05%/day.
            </p>
            <Table aria-label="Package rate maxima">
              <thead>
                <tr>
                  <th scope="col">Package</th>
                  <th scope="col">Max rate (%/day)</th>
                </tr>
              </thead>
              <tbody>
                {scheduleLoad.schedule.packages.map((entry) => (
                  <tr key={entry.code}>
                    <td data-testid={`reward-max-${entry.code}`}>
                      {entry.code}
                    </td>
                    <td>{entry.max_rate_per_day}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Card>
        ) : null}
      </section>

      {/* ── Schedule action (SUPER_ADMIN only) ──────────────────────── */}
      <section aria-label="Schedule a reward rate">
        <h2 className="admin-reward-section">Schedule a reward rate</h2>
        {!canViewRewardRules(permissions) ? (
          <RewardErrorState
            title="Permission denied"
            description="The server did not grant the reward.rule.read permission for this market."
            onRetry={retrySchedule}
          />
        ) : null}
        {canViewRewardRules(permissions) && !canSchedule ? (
          <RewardScheduleBlockedNotice />
        ) : null}
        {canViewRewardRules(permissions) && canSchedule ? (
          <Card>
            {scheduleLoad.status !== 'ready' ? (
              <RewardScheduleSkeleton rows={2} />
            ) : (
              <div className="admin-reward-form">
                <FormField label="Rate applies to" htmlFor="reward-scope">
                  <Select
                    id="reward-scope"
                    aria-label="Rate applies to"
                    value={draft.scope}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        scope: event.target.value as ScheduleDraft['scope'],
                        store: null,
                        cap_confirmed: false,
                      }))
                    }
                  >
                    <option value="PACKAGE">A package</option>
                    <option value="STORE">One store</option>
                  </Select>
                </FormField>
                {forStore && marketId ? (
                  <RewardStorePicker
                    marketId={marketId}
                    store={draft.store}
                    onChange={(store) =>
                      setDraft((current) => ({ ...current, store }))
                    }
                  />
                ) : (
                  <FormField label="Package reference" htmlFor="reward-package">
                    <Select
                      id="reward-package"
                      aria-label="Package reference"
                      value={draft.package_reference}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          package_reference: event.target.value,
                        }))
                      }
                    >
                      {['A', 'B', 'C', 'D', 'E', 'F'].map((code) => (
                        <option key={code} value={code}>
                          Package {code}
                          {packageMax !== undefined &&
                          code === draft.package_reference
                            ? ` (max ${packageMax}%/day)`
                            : ''}
                        </option>
                      ))}
                    </Select>
                  </FormField>
                )}
                {storeLimit || storeLimitFailed ? (
                  <p
                    className="admin-reward-muted"
                    role="status"
                    data-testid="reward-store-limit"
                  >
                    {storeLimit
                      ? describeStoreLimit(storeLimit)
                      : 'The highest rate for this store could not be loaded. The server checks it when you submit.'}
                  </p>
                ) : null}
                <FormField
                  label="Rate (%/day)"
                  htmlFor="reward-rate"
                  hint={`From the activation date, this also changes the daily iPoint of earlier sales ${forStore ? 'at this store' : 'on this package'}. iPoint already credited does not change.`}
                >
                  <Input
                    id="reward-rate"
                    aria-label="Rate percent per day"
                    placeholder="e.g. 0.0125"
                    value={draft.rate}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        rate: event.target.value,
                      }))
                    }
                  />
                </FormField>
                <FormField
                  label="Cap per purchase (% of purchase amount)"
                  htmlFor="reward-cap"
                  hint={`The most iPoint one purchase can earn${forStore ? ', up to 100%' : ''}. A new cap applies to new sales only; earlier sales keep theirs.`}
                >
                  <Input
                    id="reward-cap"
                    aria-label="Cap percent of purchase amount"
                    inputMode="decimal"
                    value={draft.cap_percent}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        cap_percent: event.target.value,
                        cap_confirmed: false,
                      }))
                    }
                  />
                </FormField>
                {capAbove100 && !forStore ? (
                  <Checkbox
                    label={`I confirm a cap of ${draft.cap_percent.trim()}%. A member can earn more iPoint than the purchase amount.`}
                    checked={draft.cap_confirmed}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        cap_confirmed: event.target.checked,
                      }))
                    }
                  />
                ) : null}
                <FormField
                  label="Activation date (market-local)"
                  htmlFor="reward-effective-date"
                >
                  <Input
                    id="reward-effective-date"
                    aria-label="Activation date"
                    type="date"
                    min={minDate}
                    value={draft.effective_date}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        effective_date: event.target.value,
                      }))
                    }
                  />
                </FormField>
                {resolvedPreview ? (
                  <p
                    className="admin-reward-muted"
                    data-testid="reward-utc-preview"
                  >
                    Activates {resolvedPreview.local} ({timezone}) ={' '}
                    {resolvedPreview.utc} UTC
                  </p>
                ) : null}
                <FormField label="Reason (mandatory)" htmlFor="reward-reason">
                  <Input
                    id="reward-reason"
                    aria-label="Reason"
                    placeholder="Why is this rate being scheduled?"
                    value={draft.reason}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        reason: event.target.value,
                      }))
                    }
                  />
                </FormField>
                <Button
                  variant="primary"
                  disabled={saving}
                  onClick={() => void scheduleRate()}
                >
                  Schedule reward rate (Super Admin, audited)
                </Button>
              </div>
            )}
          </Card>
        ) : null}
      </section>
    </div>
  );
}

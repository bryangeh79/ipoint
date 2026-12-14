import {
  ApiError,
  createIdempotencyKey,
  type DispatchControlDto,
  type DispatchAction,
} from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Input } from '@ipoint/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { adminCommissionOpsApi } from './admin-api.js';
import './commission-dispatch-controls.css';

const phases = {
  RUNNING: 'Running',
  REQUESTED: 'Pause requested',
  DRAINING: 'Draining in-flight work',
  PAUSED: 'Paused',
};
const labels = {
  PAUSE: 'Request pause',
  REVIEW: 'Confirm reconciliation',
  RESUME: 'Approve and resume',
};
const names = {
  MEMBER_CONSUMPTION: 'Member consumption',
  MERCHANT_RECRUITMENT: 'Merchant recruitment',
};

export function DispatchControls({
  marketId,
  marketCode,
  currency,
  canWrite,
}: {
  marketId: string;
  marketCode: string;
  currency: string;
  canWrite: boolean;
}) {
  const [rows, setRows] = useState<DispatchControlDto[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'denied' | 'error'>(
    'loading',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const serial = useRef(0);
  const refresh = useCallback(async () => {
    const seq = ++serial.current;
    try {
      const result = await adminCommissionOpsApi.dispatchStatus(marketId);
      if (seq !== serial.current) return;
      if (
        result.marketId !== marketId ||
        result.controls.length !== 2 ||
        new Set(result.controls.map((r) => r.family)).size !== 2 ||
        result.controls.some(
          (r) =>
            !Object.hasOwn(names, r.family) || !Object.hasOwn(phases, r.phase),
        )
      )
        throw new Error('Unknown dispatch state');
      setRows(result.controls);
      setState('ready');
    } catch (e) {
      if (seq !== serial.current) return;
      setRows([]);
      setState(e instanceof ApiError && e.status === 403 ? 'denied' : 'error');
    }
  }, [marketId]);
  useEffect(() => {
    void refresh();
    return () => {
      serial.current++;
    };
  }, [refresh]);
  useEffect(() => {
    if (busy || state !== 'ready') return;
    const update = () => {
      if (!document.hidden) void refresh();
    };
    window.addEventListener('focus', update);
    const timer = rows.some(
      (r) => r.phase === 'REQUESTED' || r.phase === 'DRAINING',
    )
      ? window.setTimeout(update, 2000)
      : undefined;
    return () => {
      window.removeEventListener('focus', update);
      window.clearTimeout(timer);
    };
  }, [rows, busy, state, refresh]);

  async function execute(
    row: DispatchControlDto,
    action: DispatchAction,
    reason: string,
    key: string,
  ) {
    if (busy || !canWrite) return;
    setBusy(true);
    setError('');
    serial.current++;
    try {
      await adminCommissionOpsApi.dispatchCommand(
        marketId,
        row.family,
        {
          action,
          reason,
          revision: row.revision,
          digest: row.snapshot?.digest,
        },
        key,
      );
    } catch (e) {
      setError(
        e instanceof ApiError && e.status === 403
          ? 'The action was denied. Check your market grant and the two-person rule.'
          : e instanceof ApiError && e.status === 409
            ? 'The dispatch or ledger changed. Review the refreshed evidence before continuing.'
            : 'The result could not be confirmed. Check the current status before retrying.',
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  if (state === 'denied')
    return (
      <p role="status">Issuance controls require a dedicated market grant.</p>
    );
  return (
    <section aria-label="Commission issuance" className="commission-dispatch">
      <h2 className="admin-reward-section">
        Commission issuance · {marketCode}
      </h2>
      {state === 'loading' && <p role="status">Checking issuance status…</p>}
      {state === 'error' && (
        <Alert tone="error" title="Issuance status unavailable">
          Check the connection before continuing.
        </Alert>
      )}
      {error && (
        <Alert tone="error" title="Commission control">
          {error}
        </Alert>
      )}
      {state === 'ready' && (
        <>
          <p>
            Pausing stops automatic and manual earnings for the selected source.
            Checkout and refunds continue.
          </p>
          {!canWrite && (
            <p>Use an online desktop browser to change issuance.</p>
          )}
          <div className="commission-dispatch__scopes">
            {rows.map((r) => (
              <ScopeControl
                key={r.family + '-' + r.revision}
                row={r}
                currency={currency}
                busy={busy || !canWrite}
                execute={execute}
              />
            ))}
          </div>
        </>
      )}
      <Button disabled={busy} onClick={() => void refresh()}>
        Refresh issuance status
      </Button>
    </section>
  );
}

function ScopeControl({
  row,
  currency,
  busy,
  execute,
}: {
  row: DispatchControlDto;
  currency: string;
  busy: boolean;
  execute: (
    r: DispatchControlDto,
    a: DispatchAction,
    reason: string,
    key: string,
  ) => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [key, setKey] = useState(() => createIdempotencyKey());
  const name = names[row.family];
  const evidence = row.snapshot;
  const blocked = !!(evidence?.exceptions || evidence?.claimed);
  const action: DispatchAction | null =
    row.phase === 'RUNNING'
      ? 'PAUSE'
      : row.phase !== 'PAUSED' || !evidence || blocked
        ? null
        : row.mine
          ? row.reviewed
            ? null
            : 'REVIEW'
          : row.reviewed
            ? 'RESUME'
            : null;
  const id = 'dispatch-' + row.family;
  return (
    <Card>
      <h3>{name}</h3>
      <p role="status">
        <strong data-phase={row.phase}>{phases[row.phase]}</strong> ·{' '}
        {row.pending} pending · {row.claimed} claimed · {row.failed} failed
      </p>
      {row.updatedAt && (
        <p>
          {new Date(row.updatedAt).toUTCString()} · {row.reason}
        </p>
      )}
      {row.phase === 'PAUSED' && evidence && (
        <>
          <p>
            Reconciliation · {evidence.earnings} earnings · {evidence.offsets}{' '}
            offsets · Net {currency}{' '}
            {evidence.net.replace(/(\.\d{2}\d*?)0+$/, '$1')}
          </p>
          <p>
            {evidence.deferred} deferred · {evidence.posted} posted awaiting
            acknowledgement · {evidence.exceptions} exceptions
          </p>
          {blocked ? (
            <Alert tone="error" title="Release blocked">
              Resolve outstanding work or ledger differences before release.
            </Alert>
          ) : (
            <p>
              {row.reviewed
                ? 'Reconciled. Another authorized super administrator must approve release.'
                : 'The administrator who paused issuance must review the current evidence.'}
            </p>
          )}
        </>
      )}
      {action && (
        <>
          <FormField label={name + ' reason'} htmlFor={id}>
            <Input
              id={id}
              maxLength={500}
              disabled={busy}
              placeholder="Enter at least 8 characters"
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setKey(createIdempotencyKey());
              }}
            />
          </FormField>
          <Button
            disabled={busy || reason.trim().length < 8}
            onClick={() => void execute(row, action, reason.trim(), key)}
          >
            {labels[action]} · {name}
          </Button>
        </>
      )}
    </Card>
  );
}

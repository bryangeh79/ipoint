import { useParams } from 'react-router-dom';
import {
  ActionForm,
  display,
  field,
  Fields,
  Reason,
  useWritePermission,
  Workspace,
  type DetailProps,
} from './operations-workspace.js';
import './operations-workspace.css';
const kinds = [
  'MCP',
  'IPOINT',
  'TRANSACTION_LEDGER',
  'COMMISSION',
  'REFUND',
  'REDEMPTION',
];
const tabs = [
  { path: 'runs', label: 'Runs', itemLabel: 'Run' },
  { path: 'exceptions', label: 'Exceptions', itemLabel: 'Exception' },
];

export function ReconciliationPage() {
  const { marketId = '' } = useParams();
  const base = '/admin/reconciliation/markets/' + encodeURIComponent(marketId);
  const run = useWritePermission('reconciliation.run');
  const manage = useWritePermission('reconciliation.exception.manage');
  return (
    <Workspace
      key={marketId}
      title="Reconciliation"
      base={base}
      tabs={tabs}
      create={(refresh) =>
        run && (
          <details>
            <summary>New reconciliation run</summary>
            <ActionForm
              label="Create run"
              path={base + '/runs'}
              onSaved={refresh}
              body={(form) => {
                const windowStart = new Date(
                  field(form, 'start'),
                ).toISOString();
                const windowEnd = new Date(field(form, 'end')).toISOString();
                if (windowEnd <= windowStart)
                  throw new Error('End must follow start.');
                return {
                  kind: field(form, 'kind'),
                  windowStart,
                  windowEnd,
                  reason: field(form, 'reason'),
                };
              }}
            >
              <label>
                Reconciliation type
                <select name="kind">
                  {kinds.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Start (local time)
                <input type="datetime-local" name="start" required />
              </label>
              <label>
                End (local time)
                <input type="datetime-local" name="end" required />
              </label>
              <Reason />
            </ActionForm>
          </details>
        )
      }
      detail={(tab, p) =>
        tab === 'runs' ? (
          <Run {...p} canRun={run} />
        ) : (
          <Exception {...p} canManage={manage} />
        )
      }
    />
  );
}
function Run({
  row,
  path,
  refresh,
  canRun,
}: DetailProps & { canRun: boolean }) {
  return (
    <>
      <Fields
        entries={[
          ['Type', row.kind],
          ['Start', row.window_start_at],
          ['End', row.window_end_at],
          ['Expected total', row.expected_total],
          ['Actual total', row.actual_total],
          ['Difference', row.difference_total],
          ['Matched', row.matched_count],
          ['Exceptions', row.exception_count],
          ['Failure', row.failure_reason],
        ]}
      />
      {canRun && ['PENDING', 'FAILED', 'CANCELLED'].includes(row.status) && (
        <ActionForm
          label="Execute run"
          path={path + '/execute'}
          body={() => ({})}
          onSaved={refresh}
        />
      )}
      {canRun && ['PENDING', 'RUNNING'].includes(row.status) && (
        <details>
          <summary>Cancel run</summary>
          <ActionForm
            label="Confirm cancellation"
            path={path + '/cancel'}
            body={(f) => ({
              expectedVersion: row.version,
              reason: field(f, 'reason'),
            })}
            onSaved={refresh}
          >
            <Reason />
          </ActionForm>
        </details>
      )}
      <h3>Evidence ({row.items?.length ?? 0})</h3>
      {row.items?.map((item) => (
        <details key={item.id}>
          <summary>
            {item.reference_type} · {item.status} · {item.reference_id}
          </summary>
          <Fields
            entries={[
              ['Expected', item.expected_amount],
              ['Actual', item.actual_amount],
              ['Difference', item.difference_amount],
              ...Object.entries(item.evidence ?? {}),
            ]}
          />
        </details>
      ))}
    </>
  );
}
function Exception({
  row,
  path,
  refresh,
  canManage,
}: DetailProps & { canManage: boolean }) {
  const actions: Record<string, string> = {
    OPEN: 'acknowledge',
    ACKNOWLEDGED: 'resolve',
    RESOLVED: 'close',
  };
  const action = actions[row.status];
  const input = (form: FormData) => ({
    expectedVersion: row.version,
    reason: field(form, 'reason'),
  });
  return (
    <>
      <Fields
        entries={[
          ['Type', row.kind],
          ['Reference', row.reference_id],
          ['Expected', row.expected_amount],
          ['Actual', row.actual_amount],
          ['Difference', row.difference_amount],
          ['Investigation notes', row.investigation_notes],
        ]}
      />
      {canManage && action && (
        <ActionForm
          label={display(action) + ' exception'}
          path={path + '/' + action}
          body={input}
          onSaved={refresh}
        >
          <Reason />
        </ActionForm>
      )}
      {canManage && row.status !== 'CLOSED' && (
        <details>
          <summary>Add investigation note</summary>
          <ActionForm
            label="Save note"
            path={path + '/notes'}
            body={(f) => ({ ...input(f), notes: field(f, 'notes') })}
            onSaved={refresh}
          >
            <label>
              Note
              <textarea required name="notes" maxLength={10000} />
            </label>
            <Reason />
          </ActionForm>
        </details>
      )}
    </>
  );
}

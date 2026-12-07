import { useParams } from 'react-router-dom';
import {
  ActionForm,
  field,
  Fields,
  Reason,
  useWritePermission,
  Workspace,
  type DetailProps,
  type OperationRecord,
} from './operations-workspace.js';
import './operations-workspace.css';

const tabs = [
  { path: 'queue', label: 'Review queue', itemLabel: 'Task' },
  { path: 'events', label: 'Events', itemLabel: 'Indicator' },
  { path: 'runs', label: 'Detection runs', itemLabel: 'Run' },
];

function EventEvidence({ row }: { row: OperationRecord }) {
  return (
    <Fields
      entries={[
        ['Category', row.category],
        ['Severity', row.severity],
        ['Entity', row.entity_type],
        ['Reference', row.entity_id],
        ...Object.entries(row.payload ?? {}),
      ]}
    />
  );
}
function ReviewTask({
  row,
  path,
  refresh,
  canManage,
}: DetailProps & { canManage: boolean }) {
  const base = (form: FormData) => ({
    expectedVersion: row.version,
    reason: field(form, 'reason'),
  });
  return (
    <>
      <Fields
        entries={[
          ['Indicator', row.indicator_code],
          ['Severity', row.severity],
          ['Entity', row.entity_type],
          ['Reference', row.entity_id],
          ['Assignee', row.assigned_admin_user_id],
          ['Decision', row.decision],
          ['Decision reason', row.decision_reason],
          ['Review notes', row.notes],
        ]}
      />
      {canManage && row.status === 'OPEN' && (
        <ActionForm
          label="Assign task"
          path={path + '/assign'}
          onSaved={refresh}
          body={(f) => {
            const id = field(f, 'assignee');
            return { ...base(f), ...(id ? { assigneeAdminUserId: id } : {}) };
          }}
        >
          <label>
            Assignee admin ID (leave blank to claim)
            <input
              name="assignee"
              pattern="[A-Fa-f0-9]{8}(-[A-Fa-f0-9]{4}){3}-[A-Fa-f0-9]{12}"
            />
          </label>
          <Reason />
        </ActionForm>
      )}
      {canManage && row.status === 'IN_REVIEW' && (
        <ActionForm
          label="Record decision"
          path={path + '/decide'}
          onSaved={refresh}
          body={(f) => ({
            ...base(f),
            decision: field(f, 'decision'),
            decisionReason: field(f, 'decisionReason'),
          })}
        >
          <label>
            Decision
            <select name="decision" required defaultValue="">
              <option value="" disabled>
                Select decision
              </option>
              <option value="NO_ACTION">No action</option>
              <option value="WATCH">Watch</option>
              <option value="ESCALATED">Escalated</option>
            </select>
          </label>
          <label>
            Decision rationale
            <textarea name="decisionReason" maxLength={2000} required />
          </label>
          <Reason />
        </ActionForm>
      )}
      {canManage && row.status === 'IN_REVIEW' && row.decision && (
        <ActionForm
          label="Resolve task"
          path={path + '/resolve'}
          onSaved={refresh}
          body={base}
        >
          <Reason />
        </ActionForm>
      )}
      {canManage && row.status !== 'RESOLVED' && (
        <details>
          <summary>Add review note</summary>
          <ActionForm
            label="Save note"
            path={path + '/notes'}
            body={(f) => ({ ...base(f), notes: field(f, 'notes') })}
            onSaved={refresh}
          >
            <label>
              Note
              <textarea required name="notes" maxLength={20000} />
            </label>
            <Reason />
          </ActionForm>
        </details>
      )}
    </>
  );
}
export function RiskReviewPage() {
  const { marketId = '' } = useParams();
  const canManage = useWritePermission('risk.review.manage');
  return (
    <Workspace
      key={marketId}
      title="Risk review"
      base={'/admin/risk-controls/markets/' + encodeURIComponent(marketId)}
      tabs={tabs}
      detail={(tab, props) => {
        if (tab === 'queue')
          return <ReviewTask {...props} canManage={canManage} />;
        if (tab === 'events') return <EventEvidence row={props.row} />;
        const { row } = props;
        return (
          <>
            <Fields
              entries={[
                ['Category', row.category],
                ['Start', row.window_start_at],
                ['End', row.window_end_at],
                ['Failure', row.failure_reason],
              ]}
            />
            <h3>Detected events ({row.events?.length ?? 0})</h3>
            {row.events?.map((event) => (
              <details key={event.id}>
                <summary>
                  {event.indicator_code} · {event.severity}
                </summary>
                <EventEvidence row={event} />
              </details>
            ))}
          </>
        );
      }}
    />
  );
}

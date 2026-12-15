import { createIdempotencyKey } from '@ipoint/api-client';
import { Badge, Button, Card, PageHeader, Table } from '@ipoint/ui';
import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from 'react';
import { operationsApi } from './admin-api.js';
import { useAdminSession } from './admin-session.js';
import {
  canPerformSensitiveAdminWrite,
  useAdminWriteEnvironment,
} from './pwa-policy.js';
import { ApiErrorState } from './shell-states.js';

export interface OperationRecord {
  id: string;
  status: string;
  version: number;
  created_at: string;
  public_id?: string;
  kind?: string;
  category?: string;
  classification?: string;
  reference_type?: string;
  reference_id?: string;
  indicator_code?: string;
  entity_type?: string;
  entity_id?: string;
  severity?: string;
  event_id?: string;
  decision?: string;
  decision_reason?: string;
  notes?: string;
  investigation_notes?: string;
  expected_amount?: string;
  actual_amount?: string;
  difference_amount?: string;
  expected_total?: string;
  actual_total?: string;
  difference_total?: string;
  matched_count?: number;
  exception_count?: number;
  window_start_at?: string;
  window_end_at?: string;
  failure_reason?: string;
  assigned_admin_user_id?: string;
  items?: OperationRecord[];
  events?: OperationRecord[];
  evidence?: Record<string, unknown>;
  payload?: Record<string, unknown>;
}
interface OperationList {
  items: OperationRecord[];
  total: number;
}
export interface OperationTab {
  path: string;
  label: string;
  itemLabel: string;
}
export type DetailProps = {
  row: OperationRecord;
  path: string;
  refresh: () => void;
};
export function useWritePermission(permission: string) {
  const session = useAdminSession();
  const environment = useAdminWriteEnvironment();
  return (
    canPerformSensitiveAdminWrite(environment) &&
    !!session.bootstrap?.effectivePermissions.includes(permission)
  );
}
export function display(value: string) {
  return value
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/^./, (c) => c.toUpperCase());
}

function useRead<T>(path: string, revision: number) {
  const [result, setResult] = useState<{
    path: string;
    revision: number;
    data?: T;
    error?: unknown;
  }>();
  useEffect(() => {
    const controller = new AbortController();
    operationsApi
      .get<T>(path, { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setResult({ path, revision, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ path, revision, error });
      });
    return () => controller.abort();
  }, [path, revision]);
  return result?.path === path && result.revision === revision
    ? result
    : undefined;
}

export function ActionForm({
  label,
  path,
  body,
  children,
  onSaved,
}: {
  label: string;
  path: string;
  body: (form: FormData) => Record<string, unknown>;
  children?: ReactNode;
  onSaved: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>();
  const attempt = useRef<{ fingerprint: string; key: string } | undefined>(
    undefined,
  );
  const busy = useRef(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy.current) return;
    const form = event.currentTarget;
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      const payload = body(new FormData(form));
      const fingerprint = JSON.stringify([path, payload]);
      if (attempt.current?.fingerprint !== fingerprint)
        attempt.current = { fingerprint, key: createIdempotencyKey() };
      await operationsApi.post(path, payload, {
        idempotencyKey: attempt.current.key,
      });
      attempt.current = undefined;
      form.reset();
      onSaved();
    } catch (caught) {
      setError(caught);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <form className="ops-form" onSubmit={submit}>
      {children}
      {error != null && <ApiErrorState error={error} />}
      <Button type="submit" disabled={pending}>
        {pending ? 'Saving…' : label}
      </Button>
    </form>
  );
}
export function Reason() {
  return (
    <label>
      Reason
      <input name="reason" required maxLength={500} pattern=".*\S.*" />
    </label>
  );
}
export function field(form: FormData, key: string) {
  return String(form.get(key) ?? '').trim();
}
export function Fields({
  entries,
}: {
  entries: ReadonlyArray<[string, unknown]>;
}) {
  return (
    <dl className="ops-facts">
      {entries
        .filter(
          ([, value]) => value !== undefined && value !== null && value !== '',
        )
        .map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{String(value)}</dd>
          </div>
        ))}
    </dl>
  );
}

export function Workspace({
  title,
  base,
  tabs,
  initialTab,
  detail,
  create,
}: {
  title: string;
  base: string;
  tabs: OperationTab[];
  initialTab?: string;
  detail: (tab: string, props: DetailProps) => ReactNode;
  create?: (refresh: () => void) => ReactNode;
}) {
  const [tab, setTab] = useState(
    () => tabs.find(({ path }) => path === initialTab) ?? tabs[0]!,
  );
  const [offset, setOffset] = useState(0);
  const [id, select] = useState('');
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision((r) => r + 1);
  const path = base + '/' + tab.path;
  const page = useRead<OperationList>(
    path + '?limit=20&offset=' + offset,
    revision,
  );
  return (
    <section className="ops-space">
      <PageHeader title={title} />
      <div className="ops-controls">
        {tabs.map((t) => (
          <Button
            key={t.path}
            variant={tab.path === t.path ? 'primary' : 'secondary'}
            aria-pressed={tab.path === t.path}
            onClick={() => {
              setTab(t);
              setOffset(0);
              select('');
            }}
          >
            {t.label}
          </Button>
        ))}
        <Button variant="ghost" onClick={refresh}>
          Refresh
        </Button>
      </div>
      {tab.path === 'runs' && create?.(refresh)}
      {id ? (
        <>
          <Button variant="secondary" onClick={() => select('')}>
            Back to {tab.label.toLowerCase()}
          </Button>
          <Detail
            key={path + '/' + id}
            path={path + '/' + encodeURIComponent(id)}
            revision={revision}
            refresh={refresh}
            render={(p) => detail(tab.path, p)}
          />
        </>
      ) : (
        <Card>
          <h2>{tab.label}</h2>
          {!page ? (
            <p role="status">Loading…</p>
          ) : page.error ? (
            <ApiErrorState error={page.error} retry={refresh} />
          ) : (
            page.data && (
              <>
                {page.data.items.length === 0 ? (
                  <p>No {tab.label.toLowerCase()} in this market.</p>
                ) : (
                  <div className="ops-scroll">
                    <Table>
                      <thead>
                        <tr>
                          <th>{tab.itemLabel}</th>
                          <th>Status</th>
                          <th>Created</th>
                        </tr>
                      </thead>
                      <tbody>
                        {page.data.items.map((row) => (
                          <tr key={row.id}>
                            <td>
                              <Button
                                variant="secondary"
                                onClick={() => select(row.id)}
                              >
                                {row.public_id ??
                                  row.indicator_code ??
                                  row.classification ??
                                  row.kind ??
                                  row.id}
                              </Button>
                            </td>
                            <td>
                              <Badge>{row.status}</Badge>
                            </td>
                            <td>{new Date(row.created_at).toLocaleString()}</td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </div>
                )}
                <div className="ops-controls">
                  {offset > 0 && (
                    <Button onClick={() => setOffset((n) => n - 20)}>
                      Previous
                    </Button>
                  )}
                  {offset + 20 < page.data.total && (
                    <Button onClick={() => setOffset((n) => n + 20)}>
                      Next
                    </Button>
                  )}
                </div>
              </>
            )
          )}
        </Card>
      )}
    </section>
  );
}
function Detail({
  path,
  revision,
  refresh,
  render,
}: {
  path: string;
  revision: number;
  refresh: () => void;
  render: (props: DetailProps) => ReactNode;
}) {
  const item = useRead<OperationRecord>(path, revision);
  if (!item) return <p role="status">Loading detail…</p>;
  if (item.error || !item.data)
    return <ApiErrorState error={item.error} retry={refresh} />;
  return (
    <Card>
      <h2>
        {item.data.public_id ??
          item.data.indicator_code ??
          item.data.classification ??
          'Record details'}
      </h2>
      <Badge>{item.data.status}</Badge>
      {render({ row: item.data, path, refresh })}
    </Card>
  );
}

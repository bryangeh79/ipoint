import type { AdminAccountLookupDto } from '@ipoint/api-client';
import {
  Alert,
  Badge,
  Button,
  Card,
  EmptyState,
  FormField,
  Input,
  PageHeader,
  SearchField,
  Table,
} from '@ipoint/ui';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AccessChangePanel,
  useAccessChange,
  useAccessRights,
  ViewOnlyNotice,
} from './access-change.js';
import {
  describeAccessError,
  roleName,
  statusLabel,
  statusTone,
} from './access-model.js';
import { adminAccessApi } from './admin-api.js';
import { routePath } from './route-manifest.js';
import { ApiErrorState, ShellState } from './shell-states.js';
import { useLoaded } from './use-loaded.js';

const loadStaff = () => adminAccessApi.staff();

export function StaffPage() {
  const { data: staff, error, reload } = useLoaded(loadStaff);
  const rights = useAccessRights();
  const [query, setQuery] = useState('');
  const text = query.trim().toLowerCase();
  const shown = (staff ?? []).filter((person) =>
    `${person.display_name} ${person.email}`.toLowerCase().includes(text),
  );

  return (
    <section aria-labelledby="staff-title" className="admin-access">
      <PageHeader
        eyebrow="Access Control"
        title={<span id="staff-title">Staff</span>}
        description="People who can sign in to iPoint Admin, their roles and their markets."
      />
      <ViewOnlyNotice desktop={rights.desktop} />
      {error ? (
        <ApiErrorState error={error} retry={reload} />
      ) : !staff ? (
        <ShellState kind="loading" />
      ) : (
        <>
          <SearchField
            label="Search staff by name or email"
            placeholder="Search by name or email"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {staff.length === 100 ? (
            <Alert tone="info">Only the 100 newest people are shown.</Alert>
          ) : null}
          {shown.length ? (
            <Table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Status</th>
                  <th>Roles</th>
                  <th>Markets</th>
                  <th>Authenticator</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((person) => (
                  <tr key={person.id}>
                    <td>
                      <Link
                        to={routePath('admin-user-detail', {
                          adminUserId: person.id,
                        })}
                      >
                        {person.display_name}
                      </Link>
                      <div className="admin-reward-muted">{person.email}</div>
                    </td>
                    <td>
                      <Badge tone={statusTone[person.status]}>
                        {statusLabel[person.status]}
                      </Badge>
                    </td>
                    <td>
                      {person.role_codes.map(roleName).join(', ') || 'No role'}
                    </td>
                    <td>{person.market_codes.join(', ') || 'No market'}</td>
                    <td>{person.mfa_enrolled ? 'Set up' : 'Not set up'}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          ) : (
            <EmptyState title="No staff found" />
          )}
          {rights.can('admin.user.manage') ? (
            <AddStaff onAdded={reload} />
          ) : null}
        </>
      )}
    </section>
  );
}

function AddStaff({ onAdded }: { onAdded: () => void }) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [account, setAccount] = useState<AdminAccountLookupDto>();
  const [problem, setProblem] = useState('');
  const [searching, setSearching] = useState(false);
  const change = useAccessChange(() => {
    setAccount(undefined);
    setEmail('');
    setName('');
    onAdded();
  });

  async function find() {
    setSearching(true);
    setProblem('');
    setAccount(undefined);
    try {
      const found = await adminAccessApi.findAccount(email.trim());
      if (found.is_admin)
        setProblem('This account is already on the staff list.');
      else if (found.status !== 'ACTIVE')
        setProblem(
          'This account is not verified or not active, so it cannot be added yet.',
        );
      else setAccount(found);
    } catch (error: unknown) {
      setProblem(describeAccessError(error));
    } finally {
      setSearching(false);
    }
  }

  function add() {
    if (!account) return;
    const display_name = name.trim();
    change.ask({
      permission: 'admin.user.manage',
      target: account.account_id,
      summary: `Add ${display_name} (${account.email}) as staff.`,
      success: `${display_name} was added. Open the name in the list to give a role and a market.`,
      run: (input) =>
        adminAccessApi.addStaff(
          { account_id: account.account_id, display_name },
          input,
        ),
    });
  }

  return (
    <>
      <Card>
        <h2 className="admin-reward-section">Add staff</h2>
        <p className="admin-reward-muted">
          The person must first register and verify their own iPoint account.
          New staff have no role and no market until you give them.
        </p>
        <form
          className="admin-reward-form"
          onSubmit={(event) => {
            event.preventDefault();
            void find();
          }}
        >
          <FormField label="Account email" htmlFor="staff-email">
            <Input
              id="staff-email"
              type="email"
              autoComplete="off"
              required
              value={email}
              disabled={change.busy}
              onChange={(event) => {
                setEmail(event.target.value);
                setAccount(undefined);
              }}
            />
          </FormField>
          <div>
            <Button
              type="submit"
              variant="secondary"
              disabled={searching || change.busy || !email.trim()}
            >
              Find account
            </Button>
          </div>
        </form>
        {problem ? <Alert tone="error">{problem}</Alert> : null}
        {account ? (
          <form
            className="admin-reward-form"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Alert tone="success">Account found: {account.email}</Alert>
            <FormField label="Name shown in Admin" htmlFor="staff-name">
              <Input
                id="staff-name"
                autoComplete="off"
                maxLength={120}
                value={name}
                disabled={change.busy}
                onChange={(event) => setName(event.target.value)}
              />
            </FormField>
            <div>
              <Button
                type="submit"
                disabled={change.busy || name.trim().length < 2}
              >
                Add as staff
              </Button>
            </div>
          </form>
        ) : null}
      </Card>
      <AccessChangePanel change={change} />
    </>
  );
}

import type {
  AdminAccessChange,
  AdminStaffDetailDto,
  AdminStaffStatus,
} from '@ipoint/api-client';
import {
  Alert,
  Badge,
  Button,
  Card,
  FormField,
  PageHeader,
  Select,
} from '@ipoint/ui';
import { useCallback, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  AccessChangePanel,
  useAccessChange,
  useAccessRights,
  ViewOnlyNotice,
} from './access-change.js';
import { roleName, roleUse, statusLabel, statusTone } from './access-model.js';
import { adminAccessApi } from './admin-api.js';
import { AuthenticatorReset } from './authenticator-reset.js';
import { routePath } from './route-manifest.js';
import { ApiErrorState, ShellState } from './shell-states.js';
import { useLoaded } from './use-loaded.js';

export function StaffDetailPage() {
  const { adminUserId = '' } = useParams();
  const load = useCallback(async () => {
    const [person, roles, markets, staff] = await Promise.all([
      adminAccessApi.staffDetail(adminUserId),
      adminAccessApi.roles(),
      adminAccessApi.markets(),
      adminAccessApi.staff(),
    ]);
    return { person, roles, markets, staff };
  }, [adminUserId]);
  const { data, error, reload } = useLoaded(load);
  const rights = useAccessRights();
  const change = useAccessChange(reload);
  const [wasReset, setWasReset] = useState(false);

  if (error) return <ApiErrorState error={error} retry={reload} />;
  if (!data) return <ShellState kind="loading" />;

  const { person } = data;
  const name = person.display_name;
  const archived = person.status === 'ARCHIVED';
  const self = person.id === rights.ownId;
  const markets = person.market_grants.filter((grant) => !grant.revokedAt);
  const marketName = (id: string, code: string) =>
    data.markets.find((market) => market.id === id)?.name ?? code;

  const setStatus = (status: AdminStaffStatus) =>
    change.ask({
      permission: 'admin.user.manage',
      target: person.id,
      summary:
        status === 'ACTIVE'
          ? `Let ${name} sign in to Admin again, with the roles and markets shown here.`
          : `Suspend ${name}. They are signed out at once and cannot sign in until restored.${self ? ' This is your own account.' : ''}`,
      success:
        status === 'ACTIVE'
          ? `${name} was restored.`
          : `${name} was suspended.`,
      run: (input) =>
        adminAccessApi.setStatus(
          person.id,
          { status, expected_updated_at: person.updated_at },
          input,
        ),
    });

  const setRole = (id: string, code: string, give: boolean) => {
    const last = !give && person.roles.length === 1;
    change.ask({
      permission: 'rbac.role.assign',
      target: `${person.id}:${id}`,
      summary: give
        ? `Give ${name} the role ${roleName(code)}.`
        : `Remove the role ${roleName(code)} from ${name}.${last ? ' It is their only role, so they are signed out at once.' : ''}${self ? ' This is your own account.' : ''}`,
      success: give
        ? `${name} now has the role ${roleName(code)}.`
        : `${name} no longer has the role ${roleName(code)}.`,
      run: (input: AdminAccessChange) =>
        give
          ? adminAccessApi.giveRole(person.id, id, input)
          : adminAccessApi.removeRole(person.id, id, input),
    });
  };

  const setMarket = (id: string, market: string, give: boolean) =>
    change.ask({
      permission: 'rbac.market.grant',
      target: `${person.id}:${id}`,
      summary: give
        ? `Let ${name} work in ${market}.`
        : `Stop ${name} from working in ${market}. They stay signed in.`,
      success: give
        ? `${name} can now work in ${market}.`
        : `${name} can no longer work in ${market}.`,
      run: (input: AdminAccessChange) =>
        give
          ? adminAccessApi.giveMarket(person.id, id, input)
          : adminAccessApi.removeMarket(person.id, id, input),
    });

  return (
    <section aria-labelledby="staff-detail-title" className="admin-access">
      <PageHeader
        eyebrow="Access Control"
        title={<span id="staff-detail-title">{name}</span>}
        description={person.email}
      />
      <Link to={routePath('admin-users')}>Back to staff</Link>
      <ViewOnlyNotice desktop={rights.desktop} />
      {wasReset ? (
        <Alert tone="success" title="Authenticator reset" role="status">
          {name} was signed out everywhere and sets up a new authenticator at
          the next sign-in.
        </Alert>
      ) : null}
      <AccessChangePanel change={change} />
      <div className="admin-merchant-detail-grid">
        <StatusCard
          person={person}
          disabled={change.busy}
          canChange={rights.can('admin.user.manage') && !archived}
          onChange={setStatus}
        />
        <GrantCard
          title="Roles"
          empty="No role, so this person cannot sign in."
          held={person.roles.map(({ id, code }) => ({
            id,
            name: roleName(code),
            note: roleUse(code),
          }))}
          choices={data.roles.map(({ id, code }) => ({
            id,
            name: roleName(code),
          }))}
          disabled={change.busy}
          canChange={rights.can('rbac.role.assign') && !archived}
          onChange={(id, give) =>
            setRole(
              id,
              [...data.roles, ...person.roles].find((role) => role.id === id)!
                .code,
              give,
            )
          }
        />
        <GrantCard
          title="Markets"
          empty="No market, so this person sees no market data."
          held={markets.map((grant) => ({
            id: grant.marketId,
            name: marketName(grant.marketId, grant.code),
          }))}
          choices={data.markets}
          disabled={change.busy}
          canChange={rights.can('rbac.market.grant') && !archived}
          onChange={(id, give) =>
            setMarket(
              id,
              marketName(
                id,
                markets.find((grant) => grant.marketId === id)?.code ?? '',
              ),
              give,
            )
          }
        />
      </div>
      {rights.can('admin.mfa.reset') &&
      person.mfa_enrolled &&
      !self &&
      !archived ? (
        <AuthenticatorReset
          person={person}
          helpers={data.staff.filter(
            ({ id, status, role_codes }) =>
              id !== rights.ownId &&
              id !== person.id &&
              status === 'ACTIVE' &&
              role_codes.includes('SUPER_ADMIN'),
          )}
          onReset={() => {
            setWasReset(true);
            reload();
          }}
        />
      ) : null}
    </section>
  );
}

function StatusCard({
  person,
  disabled,
  canChange,
  onChange,
}: {
  person: AdminStaffDetailDto;
  disabled: boolean;
  canChange: boolean;
  onChange: (status: AdminStaffStatus) => void;
}) {
  const active = person.status === 'ACTIVE';
  return (
    <Card className="admin-merchant-section">
      <h2>Sign-in</h2>
      <p>
        <Badge tone={statusTone[person.status]}>
          {statusLabel[person.status]}
        </Badge>
      </p>
      <p>
        Authenticator:{' '}
        {person.mfa_enrolled ? 'set up' : 'not set up, needed at next sign-in'}
      </p>
      {canChange ? (
        <Button
          type="button"
          variant={active ? 'danger' : 'primary'}
          disabled={disabled}
          onClick={() => onChange(active ? 'SUSPENDED' : 'ACTIVE')}
        >
          {active ? 'Suspend' : 'Restore'}
        </Button>
      ) : null}
    </Card>
  );
}

interface Grant {
  id: string;
  name: string;
  note?: string;
}

/** What a person has, with a button to remove each and a list to add from. */
function GrantCard({
  title,
  empty,
  held,
  choices,
  disabled,
  canChange,
  onChange,
}: {
  title: 'Roles' | 'Markets';
  empty: string;
  held: Grant[];
  choices: Grant[];
  disabled: boolean;
  canChange: boolean;
  onChange: (id: string, give: boolean) => void;
}) {
  const [picked, setPicked] = useState('');
  const open = choices.filter(({ id }) => !held.some((one) => one.id === id));
  const choice = open.some(({ id }) => id === picked) ? picked : '';
  const noun = title === 'Roles' ? 'role' : 'market';
  return (
    <Card className="admin-merchant-section">
      <h2>{title}</h2>
      {held.length ? (
        <ul className="admin-access-list">
          {held.map(({ id, name, note }) => (
            <li key={id}>
              <div>
                <strong>{name}</strong>
                {note ? <p className="admin-reward-muted">{note}</p> : null}
              </div>
              {canChange ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={disabled}
                  aria-label={`Remove ${name}`}
                  onClick={() => onChange(id, false)}
                >
                  Remove
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>{empty}</p>
      )}
      {canChange && open.length ? (
        <>
          <FormField label={`Add a ${noun}`} htmlFor={`add-${noun}`}>
            <Select
              id={`add-${noun}`}
              value={choice}
              disabled={disabled}
              onChange={(event) => setPicked(event.target.value)}
            >
              <option value="">Choose a {noun}</option>
              {open.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </Select>
          </FormField>
          <Button
            type="button"
            disabled={disabled || !choice}
            onClick={() => onChange(choice, true)}
          >
            Give {noun}
          </Button>
        </>
      ) : null}
    </Card>
  );
}

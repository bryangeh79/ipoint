import type { AdminPermissionDto } from '@ipoint/api-client';
import { Card, PageHeader } from '@ipoint/ui';
import { Link } from 'react-router-dom';
import { roleName, roleUse } from './access-model.js';
import { adminAccessApi } from './admin-api.js';
import { routePath } from './route-manifest.js';
import { ApiErrorState, ShellState } from './shell-states.js';
import { useLoaded } from './use-loaded.js';

const loadRoles = async () => {
  const [roles, permissions] = await Promise.all([
    adminAccessApi.roles(),
    adminAccessApi.permissions(),
  ]);
  return { roles, permissions };
};

/** The six fixed roles and what each one may do. */
export function RolesPage() {
  const { data, error, reload } = useLoaded(loadRoles);
  return (
    <section aria-labelledby="roles-title" className="admin-access">
      <PageHeader
        eyebrow="Access Control"
        title={<span id="roles-title">Roles and permissions</span>}
        description="What each role may do. The roles are fixed; open a person in Staff to give or remove one."
      />
      {error ? (
        <ApiErrorState error={error} retry={reload} />
      ) : !data ? (
        <ShellState kind="loading" />
      ) : (
        data.roles.map((role) => {
          const granted = data.permissions.filter(({ code }) =>
            role.permissions.includes(code),
          );
          return (
            <Card key={role.id}>
              <h2 className="admin-reward-section">{roleName(role.code)}</h2>
              <p>{roleUse(role.code)}</p>
              <details>
                <summary>Show {granted.length} permissions</summary>
                {byOwner(granted).map(([owner, items]) => (
                  <div key={owner}>
                    <h3>{owner}</h3>
                    <ul>
                      {items.map((item) => (
                        <li key={item.code}>
                          {item.description}
                          {item.stepUpRequired
                            ? ' Needs an authenticator code.'
                            : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </details>
            </Card>
          );
        })
      )}
    </section>
  );
}

function byOwner(items: AdminPermissionDto[]) {
  const groups = new Map<string, AdminPermissionDto[]>();
  for (const item of items)
    groups.set(item.owner, [...(groups.get(item.owner) ?? []), item]);
  return [...groups];
}

const loadMarkets = async () => {
  const [markets, staff] = await Promise.all([
    adminAccessApi.markets(),
    adminAccessApi.staff(),
  ]);
  return { markets, staff };
};

/** Who may work in each market. */
export function MarketAccessPage() {
  const { data, error, reload } = useLoaded(loadMarkets);
  return (
    <section aria-labelledby="market-access-title" className="admin-access">
      <PageHeader
        eyebrow="Access Control"
        title={<span id="market-access-title">Market access</span>}
        description="Active staff who may work in each market. Open a person to give or remove a market."
      />
      {error ? (
        <ApiErrorState error={error} retry={reload} />
      ) : !data ? (
        <ShellState kind="loading" />
      ) : (
        <div className="admin-merchant-detail-grid">
          {data.markets.map((market) => {
            const people = data.staff.filter(
              (person) =>
                person.status === 'ACTIVE' &&
                person.market_codes.includes(market.code),
            );
            return (
              <Card key={market.id} className="admin-merchant-section">
                <h2>{market.name}</h2>
                {people.length ? (
                  <ul>
                    {people.map((person) => (
                      <li key={person.id}>
                        <Link
                          to={routePath('admin-user-detail', {
                            adminUserId: person.id,
                          })}
                        >
                          {person.display_name}
                        </Link>{' '}
                        (
                        {person.role_codes.map(roleName).join(', ') ||
                          'No role'}
                        )
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>Nobody may work in this market.</p>
                )}
              </Card>
            );
          })}
        </div>
      )}
    </section>
  );
}

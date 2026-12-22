import { Alert } from '@ipoint/ui';
import { useEffect, useState } from 'react';
import { api } from './api/client';
import { trimAmount } from './amount';

export interface ServiceProfile {
  assignment_id: string;
  status: string;
  version_status: string | null;
  special_percentage_id: string | null;
  name: string | null;
  version_rate: string | null;
  special_rate: string | null;
}

export interface ServiceProfiles {
  /** Usable profiles, undefined until the first successful read. */
  profiles?: ServiceProfile[];
  failed: boolean;
  retry: () => void;
}

/** Active service fee profiles of the branch, shared by both checkouts. */
export function useServiceProfiles({
  branchId,
  marketId,
}: {
  branchId: string;
  marketId: string;
}): ServiceProfiles {
  const [profiles, setProfiles] = useState<ServiceProfile[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    api
      .request<{ items: ServiceProfile[] }>(
        `/merchant/branches/${branchId}/packages`,
        { marketId },
      )
      .then(({ items }) => {
        if (active)
          setProfiles(
            items.filter(
              (item) =>
                item.status === 'ACTIVE' &&
                (item.version_status === 'ACTIVE' ||
                  item.special_percentage_id),
            ),
          );
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [branchId, marketId, attempt]);

  return {
    profiles,
    failed,
    retry: () => {
      setFailed(false);
      setAttempt((value) => value + 1);
    },
  };
}

export function ServiceProfileChoices({
  profiles,
  failed,
  retry,
  selected,
  onSelect,
  disabled = false,
}: ServiceProfiles & {
  selected: string;
  onSelect: (assignmentId: string) => void;
  disabled?: boolean;
}) {
  return (
    <>
      {profiles === undefined && !failed ? (
        <p role="status">Loading service fee profiles…</p>
      ) : null}
      {failed ? (
        <Alert tone="info">
          Service fee profiles unavailable. The server will check the applicable
          profile when you preview.{' '}
          <button
            type="button"
            className="merchant-text-action"
            onClick={retry}
          >
            Retry profiles
          </button>
        </Alert>
      ) : null}
      {profiles?.length === 1 ? (
        <p className="merchant-selected-profile">
          {profileLabel(profiles[0]!)}
        </p>
      ) : null}
      {profiles && profiles.length > 1 ? (
        <fieldset className="merchant-profile-choices" disabled={disabled}>
          <legend>Select Service Fee Profile</legend>
          {profiles.map((item) => (
            <label key={item.assignment_id}>
              <input
                type="radio"
                name="profile"
                value={item.assignment_id}
                checked={selected === item.assignment_id}
                onChange={() => onSelect(item.assignment_id)}
              />
              {profileLabel(item)}
            </label>
          ))}
        </fieldset>
      ) : null}
    </>
  );
}

function profileLabel(profile: ServiceProfile) {
  const rate = profile.version_rate ?? profile.special_rate;
  return `${profile.name ?? 'Special service fee'}${rate ? ` (${trimAmount(rate)}%)` : ''}`;
}

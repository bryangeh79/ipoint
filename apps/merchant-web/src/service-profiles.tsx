import {
  ApiError,
  type MerchantTransactionPackageDto,
} from '@ipoint/api-client';
import { Alert } from '@ipoint/ui';
import { useEffect, useState } from 'react';
import { merchantTransactionApi } from './api/client';
import { trimAmount } from './amount';

export interface ServiceProfiles {
  /** What the store can sell now, undefined until the first successful read. */
  profiles?: MerchantTransactionPackageDto[];
  failed: boolean;
  retry: () => void;
}

/**
 * Service fee profiles the store can use now, for the owner and for staff who
 * make sales (D-100). Shared by both checkouts. Another `version` reads the
 * list again and drops the old one, so a profile that is gone cannot be chosen.
 */
export function useServiceProfiles(
  { branchId, marketId }: { branchId: string; marketId: string },
  version: number,
): ServiceProfiles {
  const [profiles, setProfiles] = useState<MerchantTransactionPackageDto[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setProfiles(undefined);
    setFailed(false);
    merchantTransactionApi
      .packages(branchId, marketId)
      .then(({ items }) => {
        if (active) setProfiles(items);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [branchId, marketId, version, attempt]);

  return {
    profiles,
    failed,
    retry: () => setAttempt((value) => value + 1),
  };
}

/** The choice as long as the store still offers it and there is one to make. */
export function chosenProfile(
  profiles: MerchantTransactionPackageDto[] | undefined,
  choice: string,
): string {
  return profiles &&
    profiles.length > 1 &&
    profiles.some(({ id }) => id === choice)
    ? choice
    : '';
}

/** The quote was refused because the profiles on the screen are out of date. */
export function profilesChanged(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    [
      'TRANSACTION_PACKAGE_INVALID',
      'TRANSACTION_PACKAGE_SELECTION_REQUIRED',
      'TRANSACTION_PACKAGE_MISSING',
    ].includes(error.body.code ?? '')
  );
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
  onSelect: (id: string) => void;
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
      {profiles?.length === 0 ? (
        <Alert tone="error" title="No active service fee profile">
          This store cannot record a sale yet. The store owner can resume a
          profile under Packages, or ask iPoint to assign one.{' '}
          <button
            type="button"
            className="merchant-text-action"
            onClick={retry}
          >
            Check again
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
            <label key={item.id}>
              <input
                type="radio"
                name="profile"
                value={item.id}
                checked={selected === item.id}
                onChange={() => onSelect(item.id)}
              />
              {profileLabel(item)}
            </label>
          ))}
        </fieldset>
      ) : null}
    </>
  );
}

function profileLabel({ name, rate }: MerchantTransactionPackageDto) {
  return `${name} (${trimAmount(rate)}%)`;
}

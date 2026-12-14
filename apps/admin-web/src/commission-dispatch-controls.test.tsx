import { ApiError, type DispatchControlDto } from '@ipoint/api-client';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { adminCommissionOpsApi as api } from './admin-api.js';
import { DispatchControls } from './commission-dispatch-controls.js';

const initial: DispatchControlDto = {
  family: 'MEMBER_CONSUMPTION',
  phase: 'RUNNING',
  revision: 0,
  requestedBy: null,
  updatedAt: null,
  reason: null,
  pending: 0,
  claimed: 0,
  failed: 0,
  mine: false,
  reviewed: false,
  snapshot: null,
};
const snapshot = {
  digest: '1'.repeat(64),
  pending: 4,
  posted: 0,
  failed: 0,
  claimed: 0,
  deferred: 1,
  earnings: '2',
  offsets: '1',
  gross: '0.06',
  net: '0.03',
  exceptions: 0,
};
const response = (row: Partial<DispatchControlDto>) => ({
  marketId: 'MY',
  controls: [
    { ...initial, ...row },
    { ...initial, family: 'MERCHANT_RECRUITMENT' as const },
  ],
});
function show(canWrite = true) {
  render(
    <DispatchControls
      marketId="MY"
      marketCode="MY"
      currency="MYR"
      canWrite={canWrite}
    />,
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
describe('A3 selected market issuance', () => {
  it('uses the reviewed revision and digest only for a different approver', async () => {
    vi.spyOn(api, 'dispatchStatus')
      .mockResolvedValueOnce(
        response({ phase: 'PAUSED', snapshot, reviewed: true, revision: 4 }),
      )
      .mockResolvedValue(response({ revision: 5 }));
    const write = vi
      .spyOn(api, 'dispatchCommand')
      .mockResolvedValue({ ...initial, marketId: 'MY', revision: 5 });
    show();
    const approve = await screen.findByRole('button', {
      name: /Approve and resume/,
    });
    expect(approve).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Member consumption reason'), {
      target: { value: 'Evidence verified' },
    });
    fireEvent.click(approve);
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith(
        'MY',
        initial.family,
        {
          action: 'RESUME',
          revision: 4,
          digest: snapshot.digest,
          reason: 'Evidence verified',
        },
        expect.any(String),
      ),
    );
    expect(
      await screen.findByRole('button', { name: /Request pause · Member/ }),
    ).toBeInTheDocument();
  });
  it.each(['REQUESTED', 'DRAINING', 'PAUSED'] as const)(
    'does not offer self-approval or replay during %s',
    async (phase) => {
      vi.spyOn(api, 'dispatchStatus').mockResolvedValue(
        response({
          phase,
          mine: true,
          snapshot: phase === 'PAUSED' ? snapshot : null,
          reviewed: true,
        }),
      );
      show();
      await screen.findByText('Member consumption');
      expect(
        screen.queryByLabelText('Member consumption reason'),
      ).not.toBeInTheDocument();
      expect(
        screen.getByLabelText('Merchant recruitment reason'),
      ).toBeEnabled();
    },
  );
  it('blocks release for mismatches and high-risk mobile writes', async () => {
    vi.spyOn(api, 'dispatchStatus').mockResolvedValue(
      response({
        phase: 'PAUSED',
        snapshot: { ...snapshot, exceptions: 1 },
        reviewed: true,
      }),
    );
    show(false);
    await screen.findByText('Release blocked');
    expect(
      screen.queryByRole('button', { name: /Approve and resume/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText('Merchant recruitment reason')).toBeDisabled();
  });
  it('never treats the wrong market or missing authority as running', async () => {
    vi.spyOn(api, 'dispatchStatus')
      .mockResolvedValueOnce({ ...response({}), marketId: 'ZX' })
      .mockRejectedValue(
        new ApiError(403, {
          code: 'DISPATCH_GRANT_REQUIRED',
          message: 'Denied',
        }),
      );
    show();
    await screen.findByText('Issuance status unavailable');
    fireEvent.click(
      screen.getByRole('button', { name: 'Refresh issuance status' }),
    );
    await screen.findByText(/dedicated market grant/);
    expect(screen.queryByText('Running')).not.toBeInTheDocument();
  });
});

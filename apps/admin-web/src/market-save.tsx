import type { AdminMarketUpdateInput } from '@ipoint/api-client';
import { adminMarketOpsApi } from './admin-api.js';
import { describeMarketWriteError } from './market-config-model.js';
import { useVerifiedAction } from './verified-action.js';

export interface MarketSaveRequest {
  input: AdminMarketUpdateInput;
  /** What is about to be saved, in plain words. */
  summary: string;
  /** Shown once the server has confirmed the save. */
  success: string;
}

/** Saves a market change after the check the server needs for `market.manage`. */
export function useMarketSave(
  marketId: string | undefined,
  onSaved: () => void,
) {
  const action = useVerifiedAction(describeMarketWriteError, onSaved);
  return {
    ...action,
    start({ input, summary, success }: MarketSaveRequest) {
      if (!marketId) return;
      action.start({
        check: { action_class: 'market.manage', market_id: marketId },
        summary,
        success,
        run: (token, key) =>
          adminMarketOpsApi.updateMarket(marketId, input, key, token),
      });
    },
  };
}

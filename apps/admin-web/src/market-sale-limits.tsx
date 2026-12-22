import type { AdminMarketDetailDto } from '@ipoint/api-client';
import { Alert, Button, Card, FormField, Input } from '@ipoint/ui';
import { useState } from 'react';
import {
  saleLimitsProblem,
  suggestedSaleLimits,
} from './market-config-model.js';
import type { MarketSaveRequest } from './market-save.js';

/**
 * Smallest and largest purchase checkout accepts (D-094). Mount it again
 * after each load so the fields show the stored values.
 */
export function MarketSaleLimitsForm({
  market,
  disabled,
  onSave,
}: {
  market: AdminMarketDetailDto;
  disabled: boolean;
  onSave: (request: MarketSaveRequest) => void;
}) {
  const saved = market.sale_limits;
  const currency = saved?.currency_code ?? market.currency_code;
  const [minimum, setMinimum] = useState(
    saved?.minimum_amount ?? suggestedSaleLimits.minimum,
  );
  const [maximum, setMaximum] = useState(
    saved?.maximum_amount ?? suggestedSaleLimits.maximum,
  );
  const [reason, setReason] = useState('');
  const problem = saleLimitsProblem(minimum, maximum, market.currency_scale);
  const unchanged =
    saved?.minimum_amount === minimum.trim() &&
    saved?.maximum_amount === maximum.trim();

  return (
    <Card>
      <form
        aria-label="Sale limits form"
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled || problem || unchanged || !reason.trim()) return;
          onSave({
            input: {
              minimumSaleAmount: minimum.trim(),
              maximumSaleAmount: maximum.trim(),
              reason: reason.trim(),
            },
            summary: `New sales in ${market.name} from ${currency} ${minimum.trim()} to ${currency} ${maximum.trim()}.`,
            success: `Sale limits for ${market.market_code} saved.`,
          });
        }}
      >
        <h2 className="admin-reward-section">Sale limits</h2>
        <p className="admin-reward-muted">
          The smallest and largest purchase checkout accepts. Changes apply to
          new sales only.
        </p>
        {saved ? null : (
          <Alert tone="warning" title="Sale limits are not set">
            Merchants in this market cannot check out until limits are saved.
            The amounts below are suggestions.
          </Alert>
        )}
        <fieldset className="admin-market-fields" disabled={disabled}>
          <FormField
            label={`Minimum sale (${currency})`}
            htmlFor="market-sale-minimum"
          >
            <Input
              id="market-sale-minimum"
              inputMode="decimal"
              value={minimum}
              onChange={(event) => setMinimum(event.target.value)}
            />
          </FormField>
          <FormField
            label={`Maximum sale (${currency})`}
            htmlFor="market-sale-maximum"
          >
            <Input
              id="market-sale-maximum"
              inputMode="decimal"
              value={maximum}
              onChange={(event) => setMaximum(event.target.value)}
            />
          </FormField>
          {problem ? <p role="alert">{problem}</p> : null}
          <FormField
            label="Reason for the sale limits"
            hint="Mandatory (1..500 characters)."
            htmlFor="market-sale-reason"
          >
            <Input
              id="market-sale-reason"
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </FormField>
          <Button
            type="submit"
            disabled={
              disabled || problem !== null || unchanged || !reason.trim()
            }
          >
            Save sale limits
          </Button>
        </fieldset>
      </form>
    </Card>
  );
}

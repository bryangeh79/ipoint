import { ApiError, type BankAccountChangeInput } from '@ipoint/api-client';

/** Rules and wording of the MCP receiving bank account page (D-100). */

export const bankAccountPermissions = {
  propose: 'merchant.mcp.topup.verify',
  review: 'merchant.mcp.topup.approve',
} as const;

const errors: Record<string, string> = {
  MCP_BANK_ACCOUNT_CHANGE_PENDING:
    'Another change is already waiting for approval. It must be decided first.',
  MCP_BANK_ACCOUNT_CURRENCY_MISMATCH:
    'The currency of this market has changed. Open the page again.',
  MCP_BANK_ACCOUNT_SALE_LIMITS_MISSING:
    'This market has no sale limits yet. Set them under Market settings first.',
  MCP_BANK_ACCOUNT_OWN_CHANGE:
    'You asked for this change, so another person must decide on it.',
  MCP_BANK_ACCOUNT_CHANGE_ALREADY_REVIEWED:
    'Someone else already decided on this change. The page now shows the result.',
  MCP_BANK_ACCOUNT_CHANGE_NOT_FOUND:
    'This change is no longer available in this market.',
  PERMISSION_DENIED: 'You do not have permission to do this.',
  MARKET_ACCESS_DENIED: 'You no longer have access to this market.',
  MARKET_CONTEXT_MISMATCH:
    'The selected market has changed. Choose the market again.',
  VALIDATION_ERROR: 'The server did not accept these details. Check each one.',
};

/** For refusals only: the server has saved nothing then. */
export function describeBankAccountError(error: unknown): string {
  const code = error instanceof ApiError ? error.body.code : undefined;
  return `${errors[code ?? ''] ?? 'The server refused this change.'} Your request was not saved.`;
}

export const validAccountNumber = (value: string) =>
  /^[0-9A-Za-z](?:[ -]?[0-9A-Za-z]){4,33}$/u.test(value);

export const validMcpRate = (value: string) =>
  /^\d{1,7}(?:\.\d{1,10})?$/u.test(value) &&
  Number(value) > 0 &&
  Number(value) <= 1_000_000;

export const validBankAccountInput = (input: BankAccountChangeInput) =>
  input.bank_name.length > 0 &&
  input.account_name.length > 0 &&
  validAccountNumber(input.account_number) &&
  validMcpRate(input.mcp_per_currency_unit) &&
  input.reason.length > 0;

/** MCP for 100 units of the currency, moved by two places without rounding. */
export function mcpForHundred(rate: string): string {
  const [whole = '', decimals = ''] = rate.split('.');
  const padded = decimals.padEnd(2, '0');
  const integer = (whole + padded.slice(0, 2)).replace(/^0+(?=\d)/u, '');
  const rest = padded.slice(2).replace(/0+$/u, '');
  return rest ? `${integer}.${rest}` : integer;
}

export const mcpExample = (currency: string, rate: string) =>
  `${currency} 100 gives ${mcpForHundred(rate)} MCP`;

# First Super Admin and Market Setup

Create the first Super Admin and the first market of a new installation. Authority: D-098 and D-099.

Both commands run only on the server. No page or API endpoint can do this.

## First Super Admin

This command works once: after anyone has held the Super Admin role, it refuses, so it is not a way to add staff or to recover access.

### Before you start

- You can run commands on the server and `DATABASE_URL` points to the right database.
- The person has an email that has no iPoint account yet, and an authenticator app.
- The person who will use the account types the password.

### Steps

1. Prepare the database. The seed creates the roles.

   ```powershell
   pnpm db:migrate
   pnpm db:seed
   ```

2. Create the account. Use the person's own email, name and two-letter account country.

   ```powershell
   pnpm admin:create-first --email name@example.com --name "Full Name" --country MY
   ```

   The command asks for the password twice and does not show it. The password has 12 to 256 characters. Never put it in the command, a file or a message.

3. Open the Admin app at `/admin/mfa/enroll`. Enter the email and password, add the shown value to the authenticator app, and confirm with a code.
4. Save the ten recovery codes offline. They are shown once.
5. Sign in at `/admin/login` with the password and a new authenticator code.
6. Create a second Super Admin soon. Resetting a lost authenticator needs another Super Admin.

The audit log records the creation as `admin.super_admin.first_created`, with the system as actor.

### If the command refuses

| Message                              | What to do                                                    |
| ------------------------------------ | ------------------------------------------------------------- |
| The roles are missing                | Run step 1, then try again.                                   |
| A Super Admin already exists         | Nothing was changed. Ask that Super Admin to add staff.       |
| This email already has an account    | Nothing was changed. Use an email without an iPoint account.  |
| The password must have 12 to 256 ... | Try again with a longer password.                             |
| The database refused the request     | Nothing was changed. Check `DATABASE_URL` and the shown code. |

## First market

This command works while the installation has no market at all. It creates the market, activates it and writes `market.first_created` to the audit log with the system as actor. The database adds the store categories in the same step. It does not set sale limits, rates or bank details.

1. Create the market. The seed can run before or after this step.

   ```powershell
   pnpm market:create-first --code MY --name "Malaysia" --currency MYR --timezone Asia/Kuala_Lumpur --locale en-MY
   ```

   The code has two characters, because commission rates keep the market in two characters. The command cannot change a market afterwards. The Admin market page can change the name, timezone and locale. The currency is fixed once the sale limits use it.

2. Sign in to Admin as the Super Admin. On the staff pages, open your own account and give yourself the market.
3. Select the market. The market pages open.

| Message                          | What to do                                                    |
| -------------------------------- | ------------------------------------------------------------- |
| A market already exists          | Nothing was changed. The command cannot add more markets.     |
| Usage: ...                       | A value is missing or an option is unknown. Give all five.    |
| Use a market code of two ...     | Nothing was changed. Use a two-character code.                |
| Another message about a value    | Nothing was changed. Correct the named value.                 |
| The database refused the request | Nothing was changed. Check `DATABASE_URL` and the shown code. |

## Settings before the first sale

The business values are not chosen here. Each needs its own approval.

| Setting                                                   | Where                                                                                                                    |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Smallest and largest sale                                 | Admin, Market configuration                                                                                              |
| iPoint rate of the store or package (D-094)               | Admin, Reward rate management                                                                                            |
| Package of the store                                      | Admin, Merchant package management. The seed adds the standard packages A to F.                                          |
| Commission rates                                          | `MY` starts with rates from the migrations. Admin, Commission configuration adds versions.                               |
| MCP balance of the store, at least 100 for the first time | Merchant bank top-up, after the receiving bank account is approved: see below.                                           |
| Redemption rate limits, MCP and iPoint adjustment limits  | The seed adds them only for `MY`. No page adds them for another market, where these functions stay blocked until seeded. |

**The receiving bank account (D-100).** Merchants can top up MCP only while the market has an approved bank account. Set the sale limits first, because top-ups follow the same currency.

1. A Finance Operator or Super Admin asks for the account: bank, account name, account number, MCP for one unit of the currency, and a reason. The MCP value has no default.
2. A different person, a Finance Approver or Super Admin, approves or rejects it with a reason. Both steps need a new authenticator check. So a second staff account must exist before the first account can be approved.
3. After approval merchants see the account. A later change works the same way, and merchants keep the current account until the change is approved.

The server part is `/admin/markets/:marketId/mcp/bank-account`. The Admin page for it is separate work; see the progress board. Enter real bank details only in the running system, never in this repository, tests or chat.

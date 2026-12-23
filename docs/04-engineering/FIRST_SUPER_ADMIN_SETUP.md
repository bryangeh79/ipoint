# First Super Admin Setup

Create the first Super Admin of a new installation. Authority: D-098.

The command runs only on the server. No page or API endpoint can do this. It works once: after anyone has held the Super Admin role, it refuses, so it is not a way to add staff or to recover access.

## Before you start

- You can run commands on the server and `DATABASE_URL` points to the right database.
- The person has an email that has no iPoint account yet, and an authenticator app.
- The person who will use the account types the password.

## Steps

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

## If the command refuses

| Message                              | What to do                                                    |
| ------------------------------------ | ------------------------------------------------------------- |
| The roles are missing                | Run step 1, then try again.                                   |
| A Super Admin already exists         | Nothing was changed. Ask that Super Admin to add staff.       |
| This email already has an account    | Nothing was changed. Use an email without an iPoint account.  |
| The password must have 12 to 256 ... | Try again with a longer password.                             |
| The database refused the request     | Nothing was changed. Check `DATABASE_URL` and the shown code. |

## Not yet possible: the first market

A new installation has no market, and no command, seed or page creates one. Until this is decided and added, the new Super Admin can sign in and manage staff but cannot select a market, so market pages stay closed.

- `pnpm db:seed` adds Malaysia (`MY`) adjustment and redemption rules, but not the market itself.
- The API code can create a market (inactive) and activate it, with an audit record, but nothing that an operator can use calls it.
- The Admin market page only changes a market that is already active and granted to the signed-in Admin.

Once a market exists and is active, a Super Admin grants access to it on the staff pages, including their own access.

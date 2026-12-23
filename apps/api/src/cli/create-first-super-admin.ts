import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { createDatabase } from '@ipoint/database';
import { ZodError } from 'zod';
import {
  createFirstSuperAdmin,
  FirstSuperAdminError,
  firstSuperAdminSchema,
} from './first-super-admin.js';

const usage =
  'Usage: pnpm admin:create-first --email <email> --name <display name> --country <two letters>\n' +
  'The password is asked for. It is never accepted as an argument.';

/** Asks without showing what is typed, or reads one line per question from a pipe. */
function openPrompt() {
  const terminal = process.stdin.isTTY;
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const reader = createInterface({
    input: process.stdin,
    output: silent,
    terminal,
  });
  reader.on('SIGINT', () => {
    process.stderr.write('\nCancelled. Nothing was changed.\n');
    process.exit(130);
  });
  const lines = reader[Symbol.asyncIterator]();
  return {
    terminal,
    close: () => reader.close(),
    async ask(question: string): Promise<string> {
      if (terminal) process.stderr.write(question);
      const line = await lines.next();
      if (terminal) process.stderr.write('\n');
      return line.done ? '' : line.value;
    },
  };
}

async function readPassword(): Promise<string> {
  const prompt = openPrompt();
  try {
    const password = await prompt.ask('Password (12 to 256 characters): ');
    if (
      prompt.terminal &&
      password !== (await prompt.ask('Repeat the password: '))
    )
      throw new FirstSuperAdminError(
        'The passwords do not match. Nothing was changed.',
      );
    return password;
  } finally {
    prompt.close();
  }
}

function readArguments() {
  try {
    const { values } = parseArgs({
      options: {
        email: { type: 'string' },
        name: { type: 'string' },
        country: { type: 'string' },
      },
    });
    return firstSuperAdminSchema.omit({ password: true }).parse({
      email: values.email,
      displayName: values.name,
      accountCountry: values.country,
    });
  } catch {
    // The rejected arguments are not repeated: one may be a mistyped password.
    throw new FirstSuperAdminError(usage);
  }
}

async function main(): Promise<void> {
  const details = readArguments();
  const databaseUrl = process.env['DATABASE_URL'];
  if (!databaseUrl) throw new FirstSuperAdminError('DATABASE_URL is required.');
  const password = await readPassword();
  const { db, pool } = createDatabase(databaseUrl);
  try {
    const { adminUserId } = await createFirstSuperAdmin(db, {
      ...details,
      password,
    });
    console.log(`The first Super Admin was created. Admin ID: ${adminUserId}`);
    console.log(
      'Next: open the Admin app at /admin/mfa/enroll and set up the authenticator.',
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  if (error instanceof FirstSuperAdminError) console.error(error.message);
  else if (error instanceof ZodError)
    console.error('The password must have 12 to 256 characters.');
  else {
    // A database error can carry query values, so only its code is shown.
    const cause = (error as { cause?: unknown }).cause ?? error;
    const code = (cause as { code?: unknown }).code;
    console.error(
      `Nothing was changed. The database refused the request${
        typeof code === 'string' ? ` (${code})` : ''
      }.`,
    );
  }
  process.exitCode = 1;
});

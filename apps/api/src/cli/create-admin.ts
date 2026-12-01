// Creates the first admin. Usage: node dist/cli/create-admin.js admin@example.org
// The password is read from standard input. An argument or environment variable could be saved in
// shell history or seen by other users.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { ZodError } from 'zod';
import { createFirstAdmin } from '../admin.js';
import { loadConfig } from '../config.js';
import { createDb } from '../db.js';
import { Privacy } from '../privacy.js';

async function readPassword(): Promise<string> {
  if (process.stdin.isTTY) process.stderr.write('Password (at least 12 characters): ');
  // Discards readline's output, so the password isn't shown while it's typed.
  const output = new Writable({ write: (_chunk, _encoding, done) => done() });
  const prompt = createInterface({
    input: process.stdin,
    output,
    terminal: process.stdin.isTTY === true,
  });
  try {
    return await prompt.question('');
  } finally {
    prompt.close();
    if (process.stdin.isTTY) process.stderr.write('\n');
  }
}

const email = process.argv[2];
if (!email) {
  console.error('Usage: create-admin <email>');
  process.exit(2);
}

const config = loadConfig(process.env);
const db = createDb(config.DATABASE_URL);
try {
  const id = await createFirstAdmin(db, new Privacy(config), {
    email,
    password: await readPassword(),
    name: 'Platform admin',
  });
  console.log(`Created admin ${id}`);
} catch (error) {
  console.error(
    error instanceof ZodError
      ? error.issues.map((issue) => issue.message).join('\n')
      : error instanceof Error
        ? error.message
        : 'Could not create the admin',
  );
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}

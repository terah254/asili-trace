// Creates the first admin. Usage: node dist/cli/create-admin.js admin@example.org
// The password is read from standard input. An argument or environment variable could be saved in
// shell history or seen by other users.
import { ZodError } from 'zod';
import { createFirstAdmin } from '../admin.js';
import { loadConfig } from '../config.js';
import { createDb } from '../db.js';
import { Privacy } from '../privacy.js';
import { readPassword } from './password.js';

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
    password: await readPassword('Password (at least 12 characters): '),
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

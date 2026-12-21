// Backs up and restores the Docker Compose database. Run from the repository root:
//
//   node infra/backup.mjs backup [--dir backups]
//       Writes backups/asili_trace-<UTC time>.dump (pg_dump custom format) and a .sha256 file.
//   node infra/backup.mjs restore <file> [--database <name>]
//       Checks the file's SHA-256, then restores it into a NEW database (by default
//       asili_trace_restore_<UTC time>). It never writes over an existing database. See
//       docs/runbook.md for switching the API to the restored database.
//   node infra/backup.mjs test [--keep]
//       The restore test: backs up the live database, restores it into a new one, and compares
//       them. The new database is dropped afterwards unless --keep is given.
//
// A backup holds farmers' personal data, encrypted with APP_ENCRYPTION_KEY, and their HMACs. It is
// useless without the keys in .env, which are never in the backup: keep both, separately and safely.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, resolve } from 'node:path';
import process from 'node:process';

const SOURCE = 'asili_trace';
const USER = 'asili';

/** Runs `docker compose exec -T db <args>`, piping `input` in and `output` out if given. */
function inDb(args, { input, output, quiet = false } = {}) {
  return new Promise((done, failed) => {
    const child = spawn('docker', ['compose', 'exec', '-T', 'db', ...args], {
      stdio: [input ? 'pipe' : 'ignore', output ? 'pipe' : 'pipe', 'pipe'],
    });
    let text = '';
    let errors = '';
    if (output) child.stdout.pipe(output);
    else child.stdout.on('data', (chunk) => (text += chunk));
    child.stderr.on('data', (chunk) => (errors += chunk));
    if (input) {
      input.pipe(child.stdin);
      input.on('error', failed);
    }
    child.on('error', failed);
    child.on('close', (code) => {
      if (code === 0) done(text);
      else
        failed(
          new Error(
            `${args[0]} failed (exit ${code})${quiet ? '' : `: ${errors.trim().slice(0, 2000)}`}`,
          ),
        );
    });
  });
}

const sql = (database, query) =>
  inDb(['psql', '-U', USER, '-d', database, '-v', 'ON_ERROR_STOP=1', '-tAc', query]);

const stamp = () =>
  new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');

function sha256Of(path) {
  return new Promise((done, failed) => {
    const hash = createHash('sha256');
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => done(hash.digest('hex')))
      .on('error', failed);
  });
}

function option(args, name, fallback) {
  const index = args.indexOf(name);
  return index === -1 ? fallback : args[index + 1];
}

const validName = (name) => /^[a-z_][a-z0-9_]{0,62}$/.test(name);

export async function backup(directory = 'backups') {
  mkdirSync(directory, { recursive: true });
  const file = resolve(directory, `${SOURCE}-${stamp()}.dump`);
  const output = createWriteStream(file, { mode: 0o600 });
  const finished = new Promise((done, failed) => output.on('finish', done).on('error', failed));
  // Custom format is compressed, and pg_restore can check and restore it table by table.
  await inDb(['pg_dump', '-U', USER, '-d', SOURCE, '--format=custom', '--no-owner'], { output });
  await finished;
  // pg_restore --list reads the whole table of contents, so a cut-off file fails here.
  await inDb(['pg_restore', '--list'], { input: createReadStream(file), quiet: true });
  const sha256 = await sha256Of(file);
  writeFileSync(`${file}.sha256`, `${sha256}  ${basename(file)}\n`, { mode: 0o600 });
  return { file, sha256 };
}

export async function restore(file, database = `${SOURCE}_restore_${stamp().toLowerCase()}`) {
  if (!existsSync(file)) throw new Error(`No such file: ${file}`);
  if (!validName(database)) throw new Error(`Not a valid database name: ${database}`);
  const checksum = `${file}.sha256`;
  if (existsSync(checksum)) {
    const expected = readFileSync(checksum, 'utf8').split(/\s+/)[0];
    if ((await sha256Of(file)) !== expected) throw new Error('The file does not match its .sha256');
  } else {
    process.stderr.write(`No ${basename(checksum)}, so the file's checksum was not checked.\n`);
  }
  const exists = await sql('postgres', `SELECT 1 FROM pg_database WHERE datname = '${database}'`);
  if (exists.trim() === '1')
    throw new Error(`Database ${database} already exists. Choose another name.`);
  await inDb(['createdb', '-U', USER, '-T', 'template0', database]);
  // One transaction: a restore that fails part-way leaves an empty database, never half of one.
  await inDb(
    [
      'pg_restore',
      '-U',
      USER,
      '-d',
      database,
      '--no-owner',
      '--exit-on-error',
      '--single-transaction',
    ],
    { input: createReadStream(file) },
  );
  return { database };
}

/** What must match between the live and the restored database. */
async function fingerprint(database) {
  const tables = (
    await sql(
      database,
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'spatial_ref_sys' ORDER BY 1`,
    )
  )
    .trim()
    .split('\n')
    .filter(Boolean);
  const counts = {};
  for (const table of tables) {
    counts[table] = Number((await sql(database, `SELECT count(*) FROM "${table}"`)).trim());
  }
  const events = (
    await sql(
      database,
      `SELECT count(*) || ':' || coalesce(md5(string_agg("id"::text || "event_hash", ',' ORDER BY "id")), '') FROM "event"`,
    )
  ).trim();
  const plots = (
    await sql(
      database,
      `SELECT count(*) || ':' || coalesce(md5(string_agg("id"::text || ST_AsEWKB("geometry")::text, ',' ORDER BY "id")), '') FROM "plot"`,
    )
  ).trim();
  const triggers = (
    await sql(
      database,
      `SELECT string_agg(tgname, ',' ORDER BY tgname) FROM pg_trigger WHERE NOT tgisinternal`,
    )
  ).trim();
  const postgis = (await sql(database, 'SELECT postgis_lib_version()')).trim();
  return { tables: counts, events, plots, triggers, postgis };
}

export async function restoreTest({ keep = false } = {}) {
  const before = await fingerprint(SOURCE);
  const { file, sha256 } = await backup(resolve('backups', 'restore-test'));
  const { database } = await restore(file);
  try {
    const after = await fingerprint(database);
    const problems = [];
    for (const [table, count] of Object.entries(before.tables)) {
      if (after.tables[table] !== count)
        problems.push(`${table}: ${count} rows, restored ${after.tables[table]}`);
    }
    for (const key of ['events', 'plots', 'triggers', 'postgis']) {
      if (after[key] !== before[key]) problems.push(`${key} differ after the restore`);
    }
    // The restored copy still refuses changes to events, so the triggers work, not just exist.
    // The change is tried on the copy only, which is dropped afterwards.
    if (Number(before.events.split(':')[0]) > 0) {
      const changed = await sql(
        database,
        `UPDATE "event" SET "type" = 'changed' WHERE "id" = (SELECT "id" FROM "event" LIMIT 1)`,
      ).then(
        () => true,
        () => false,
      );
      if (changed) problems.push('the restored event table accepted a change');
    }
    if (problems.length > 0)
      throw new Error(`The restore test failed:\n- ${problems.join('\n- ')}`);
    const rows = Object.values(before.tables).reduce((sum, count) => sum + count, 0);
    return {
      file,
      sha256,
      database,
      tables: Object.keys(before.tables).length,
      rows,
      events: before.events.split(':')[0],
    };
  } finally {
    if (!keep) await sql('postgres', `DROP DATABASE IF EXISTS "${database}"`);
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'backup') {
    const { file, sha256 } = await backup(option(args, '--dir', 'backups'));
    process.stdout.write(`Backed up to ${file}\nSHA-256 ${sha256}\n`);
  } else if (command === 'restore' && args[0]) {
    const { database } = await restore(resolve(args[0]), option(args, '--database'));
    process.stdout.write(
      `Restored into the new database ${database}. See docs/runbook.md to use it.\n`,
    );
  } else if (command === 'test') {
    const result = await restoreTest({ keep: args.includes('--keep') });
    process.stdout.write(
      `Restore test passed: ${result.tables} tables, ${result.rows} rows and ${result.events} events match after restoring ${basename(result.file)}.\n`,
    );
  } else {
    process.stderr.write(
      'Usage: node infra/backup.mjs backup [--dir DIR] | restore FILE [--database NAME] | test [--keep]\n',
    );
    process.exitCode = 2;
  }
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}

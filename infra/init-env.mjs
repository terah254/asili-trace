// Prepares .env for local use: node infra/init-env.mjs
//
// Adds any settings that are in .env.example but not in .env, and generates random keys for the
// blank ones. It never changes a value that's already set, so it's safe to run again. It never
// prints secrets.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';

const GENERATED_KEYS = [
  'APP_ENCRYPTION_KEY',
  'APP_HMAC_SECRET',
  'JWT_SECRET',
  'AT_CALLBACK_SECRET',
  // Any 32 random bytes are a valid Ed25519 private key.
  'AGENT_SIGNING_KEY',
];

const directory = resolve(process.argv[2] ?? '.');
const examplePath = resolve(directory, '.env.example');
const envPath = resolve(directory, '.env');

const nameOf = (line) => /^([A-Z][A-Z0-9_]*)=/.exec(line)?.[1];
const readLines = (path) => readFileSync(path, 'utf8').split(/\r?\n/);

const example = readLines(examplePath);
const isNew = !existsSync(envPath);
const lines = isNew ? [...example] : readLines(envPath);

const existing = new Set(lines.map(nameOf));
const missing = example.filter((line) => nameOf(line) && !existing.has(nameOf(line)));
if (missing.length > 0) {
  if (lines.at(-1) === '') lines.pop();
  lines.push('', '# Added by infra/init-env.mjs. See .env.example for what each one does.');
  lines.push(...missing, '');
}

const generated = [];
const result = lines.map((line) => {
  const name = nameOf(line);
  if (!GENERATED_KEYS.includes(name) || line.trim() !== `${name}=`) return line;
  generated.push(name);
  return `${name}=${randomBytes(32).toString('base64')}`;
});

if (isNew || missing.length > 0 || generated.length > 0) {
  // Only the owner can read a new file. Windows ignores this and uses the folder's permissions.
  writeFileSync(envPath, result.join('\n'), { mode: 0o600 });
}

const list = (names) => (names.length > 0 ? names.join(', ') : 'none');
process.stdout.write(
  `${isNew ? 'Created' : 'Checked'} ${envPath}\n` +
    `Settings added: ${isNew ? 'all' : list(missing.map(nameOf))}\n` +
    `Keys generated: ${list(generated)}\n`,
);

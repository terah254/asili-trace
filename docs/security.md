# Security review

Milestone 8's review against the [OWASP Application Security Verification Standard (ASVS)](https://owasp.org/www-project-application-security-verification-standard/) level 1, the level for any application on the internet. Each row says what the platform does and where the evidence is. **This is a self-review by the software team.** It is not a penetration test or an audit. Before the pilot, someone independent should test the deployed system.

Status: ✅ done, ⚠️ done with a limit to know about, 🔲 for the pilot's deployment, which isn't part of this repository.

## Authentication (ASVS chapter 2 in v4, 6 in v5)

| Requirement                                    | Status | How                                                                                                                                              |
| ---------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Passwords of at least 12 characters, up to 128 | ✅     | `passwordSchema` in `packages/shared`. No composition rules, as ASVS advises                                                                     |
| Passwords stored with a slow, salted hash      | ✅     | Argon2id with OWASP's minimum settings (19 MiB, 2 passes), `auth/secrets.ts`                                                                     |
| Brute force limited                            | ✅     | 5 failed sign-ins lock an account for 15 minutes. Sign-in routes allow 10 requests a minute per address. Failed and blocked sign-ins are audited |
| Same answer whether or not an account exists   | ✅     | A dummy hash is checked for unknown accounts, so timing doesn't tell (`auth/secrets.ts`)                                                         |
| Clerks' PINs need a registered phone           | ✅     | A 6-digit PIN only works with the phone's own secret, so it can't be guessed from elsewhere                                                      |
| First admin created safely                     | ✅     | `create-admin` reads the password from standard input, never an argument                                                                         |
| Multi-factor sign-in                           | ⚠️     | None yet. ASVS level 1 doesn't require it. Recommended for admins before the pilot                                                               |

## Sessions (chapter 3 / 7)

| Requirement                                  | Status | How                                                                                                                 |
| -------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| Short-lived tokens, checked on every request | ✅     | Access tokens last 15 minutes. Each request checks that the session, user and phone are still active                |
| Sessions can be ended                        | ✅     | Sign-out revokes the refresh token. Deactivating a user or revoking a phone ends its sessions at once               |
| Refresh tokens are stored hashed             | ✅     | SHA-256 of a random 32-byte token. Each refresh replaces the token                                                  |
| Browser session cookies                      | ✅     | httpOnly, `SameSite=Strict`, and `Secure` over https. Page scripts never see the tokens (`apps/web/lib/session.ts`) |
| Cross-site request forgery                   | ✅     | SameSite cookies, and changes need the `x-asili-request` header, which other sites can't send                       |

## Access control (chapter 4 / 8)

| Requirement                                    | Status | How                                                                                                                                    |
| ---------------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Checked on the server for every request        | ✅     | Every route must name the roles that can use it, or the API refuses to start (`auth/access.ts`). Tests check each route for every role |
| Records limited to the user's organisation     | ✅     | Every query is scoped. Another cooperative's record gets the same "not found" as a missing one. Tests prove it                         |
| Exact locations only for those allowed         | ✅     | The farmer's cooperative, admins, and auditors of organisations a lot is shared with (SPEC section 6)                                  |
| Records can't be changed behind the API's back | ✅     | Database triggers keep events, the audit log, quality tests, scores, checks and payments append-only                                   |

## Validation, encoding and injection (chapter 5 / 1–2)

| Requirement                | Status | How                                                                                                       |
| -------------------------- | ------ | --------------------------------------------------------------------------------------------------------- |
| All input validated        | ✅     | Zod schemas, mostly strict (unknown fields refused), and Pydantic with `extra="forbid"` in the ML service |
| No SQL injection           | ✅     | Prisma and tagged-template SQL only. There are no `$queryRawUnsafe` calls in the application              |
| Body size limits           | ✅     | 1 MiB by default, 6 MiB for statement imports                                                             |
| No HTML injection in pages | ✅     | React escapes all text. There is no `dangerouslySetInnerHTML`                                             |
| CSV export injection       | ✅     | Cells that start with `=`, `+`, `-` or `@` are prefixed, so spreadsheets don't run them (`evidence.ts`)   |

## Data protection and cryptography (chapters 6, 8, 9 / 11, 14)

| Requirement                        | Status | How                                                                                                                                                         |
| ---------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Personal fields encrypted at rest  | ✅     | AES-256-GCM, with the key ID stored for rotation (`privacy.ts`)                                                                                             |
| No personal data on the blockchain | ✅     | Only Merkle roots and batch details. Events have HMACs instead of personal fields. Tests check it                                                           |
| Keys from the environment only     | ✅     | Never in code or Git. The API refuses to start with a missing, malformed or reused key                                                                      |
| Signed compliance verdicts         | ✅     | Ed25519, checked by the API before saving and by the browser on the verify page                                                                             |
| No caching of private responses    | ✅     | The API sends `cache-control: no-store`, and so do the web app's API routes                                                                                 |
| TLS                                | 🔲     | Docker Compose only publishes on localhost. The pilot must put an https proxy in front of the web app and the API (see the [runbook](runbook.md#deploying)) |

## Errors and logging (chapter 7 / 16)

| Requirement                    | Status | How                                                                                                                                                       |
| ------------------------------ | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Errors don't leak details      | ✅     | Every error has the form `{error: {code, message}}`. Unexpected errors say "Something went wrong"                                                         |
| Logs don't hold personal data  | ✅     | Request bodies and headers aren't logged. Database errors are logged by code only. Callback secrets are hidden in logged addresses                        |
| Security events are recorded   | ✅     | Sign-ins, failures, lockouts and every change go to the append-only audit log                                                                             |
| Someone is told about failures | ✅     | `ERROR_REPORT_URL` sends error log entries, with only safe fields, to a webhook (`monitoring.ts`). Anchor batches unconfirmed after 30 minutes are errors |

## HTTP security (chapter 14 / 3, 13)

| Requirement                 | Status | How                                                                                                                                                                                      |
| --------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Security headers on the API | ✅     | Helmet, with `default-src 'none'` and `frame-ancestors 'none'`                                                                                                                           |
| Security headers on pages   | ✅     | A Content Security Policy with a new nonce per request and no `unsafe-inline` scripts, `connect-src` limited to the site and the mirror node, no framing, `nosniff`, and HSTS over https |
| CORS                        | ✅     | An allow-list (`CORS_ORIGINS`). Empty by default, since the browser only talks to the web app                                                                                            |
| Rate limits                 | ⚠️     | 300 requests a minute per address, 10 for sign-in and for heavy requests (imports, evidence packs, risk checks, CSV exports). Counted in memory, so per API process. See below           |
| Callbacks                   | ✅     | Africa's Talking and Daraja don't sign callbacks, so a 32-byte secret is in each address. It's compared in constant time and hidden in logs                                              |

## Dependencies and build (chapter 14 / 15)

| Requirement                  | Status | How                                                                               |
| ---------------------------- | ------ | --------------------------------------------------------------------------------- |
| Exact versions in lock files | ✅     | `pnpm-lock.yaml` and `uv.lock`, installed with `--frozen-lockfile` and `--locked` |
| New releases wait a day      | ✅     | pnpm refuses versions less than a day old, against hijacked releases              |
| Install scripts blocked      | ✅     | Each allowed one is reviewed in `pnpm-workspace.yaml`                             |
| Known vulnerabilities        | ✅     | CI runs `pnpm audit --audit-level high` and `pip-audit`. See below                |
| Images pinned, non-root      | ✅     | Base images pinned by digest. Every container runs as a non-root user             |
| CI actions pinned            | ✅     | By commit, with read-only permissions                                             |

### Dependency audit (21 December 2026)

- **npm** (`pnpm audit`): no high or critical advisories. Three fixes were applied:
  - protobufjs, used by the Hedera SDK, is overridden from 8.6.6 to 8.8.1, for a moderate advisory.
  - mysql2, which the Prisma command-line tool includes for MySQL databases, is overridden from 3.24.4 to 3.27.0, for a high one ([GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)). Asili Trace uses PostgreSQL, so it never runs.
  - plist, used by Expo's config plugins through `simple-plist`, is overridden from 3.1.1 to 5.2.2, for a high one ([GHSA-rwwr-mcmf-whxp](https://github.com/advisories/GHSA-rwwr-mcmf-whxp)). 3.1.1 has no binary parser, where the flaw is, but the advisory covers every version before 5.0.1.

  Five moderate advisories remain, all in the field app's build tools and SVG library, with no fix in a version they accept:

  | Package          | Advisories                                 | Used by                                  | Why it stays                                                                                       |
  | ---------------- | ------------------------------------------ | ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
  | minimatch 10.2.6 | Two denial-of-service and escaping issues  | `@expo/fingerprint`, at build time       | Fixed only in 11.x. Expo asks for `^10.2.6`. It only reads the project's own file patterns         |
  | css-what 6.2.2   | Three about deeply nested or malformed CSS | `react-native-svg`, through `css-select` | Fixed only in 8.x, two major versions on. The app only draws its own SVGs, never ones from outside |

  Each should be dropped when Expo or react-native-svg updates.

- **Python** (`pip-audit` 2.10.1): no known vulnerabilities in the 105 locked packages, including the optional Whisp extra.

## Known limits

- **Rate limits are per process.** One API process is enough for the pilot. With more, the limits need a shared store such as Redis.
- **The ML service has no sign-in.** It must only be reachable from the API. Docker Compose only publishes it on localhost.
- **No multi-factor sign-in** for staff yet.
- **Statements are trusted as uploaded.** A manager could import a made-up statement. Daraja's check, once it's set up, catches payments M-Pesa doesn't know about.
- **The demo and placeholders.** Every agronomic number and pass mark is still a placeholder (`TODO(confirm-with-partner)`).

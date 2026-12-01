# Decisions

Choices made where the spec was unclear, or where current tools and the spec didn't match. Newest milestone first.

## Milestone 0 (1 December 2026)

1. **Milestone 0 came first.** Milestone 1 was requested, but the project only contained `SPEC.md`. The project owner chose to build Milestone 0 and stop, in line with rule 1.
2. **Compose file location.** The services are defined in `infra/docker-compose.yml`, as the spec asks. A small `compose.yaml` in the root includes that file, so `docker compose up` works from the root.
3. **Database password.** Compose won't start without `POSTGRES_PASSWORD`, so there's no hidden default. `.env.example` has a placeholder for local use.
4. **Ports.** The database uses port 5440 and the ML service uses 8100, avoiding the common 5432 and 8000. All ports are limited to localhost and can be changed in `.env`.
5. **What `/health` covers.** It only checks that the service is running. Checks for dependencies will be added once the services use them, starting with the database in Milestone 1.
6. **TypeScript 6.0.3, not 7.0.2.** `typescript-eslint` 8.74.0 only supports TypeScript below 6.1. Upgrade once it supports version 7.
7. **pnpm supply-chain checks.** pnpm refuses npm packages published less than a day ago, and strict mode stops it from adding its own exceptions. That's why Playwright is pinned to 1.65.1: version 1.65.2 was only hours old. This rule doesn't cover Python packages.
8. **Install scripts.** Dependency install scripts are blocked by default. esbuild's script stays blocked because `tsx` works without it.
9. **`httpx2` for Python tests.** Starlette 1.10 has deprecated `httpx` for its test client. `httpx2` is listed in Starlette's and FastAPI's own package metadata. It's only used in tests.
10. **uv for Python packages.** uv pins every Python package, including indirect ones, in `uv.lock`. The same checks can run in Docker without installing Python 3.12.
11. **No unused dependencies.** Prisma, scikit-learn, Whisp, the Hedera SDK, Expo and similar packages will be added in the milestone that first uses them, with versions checked then. `apps/field` is a placeholder until Milestone 2.
12. **Security middleware comes with the first data endpoints.** The API currently has only `/health`. Rate limiting, the CORS allow-list and security headers are needed in Milestone 1, before any endpoint handles data. Milestone 8 reviews and hardens them.
13. **Next.js standalone output is only for Docker.** It uses symlinks, which Windows can block for users without administrator rights. Local builds use the standard output.

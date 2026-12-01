# Security policy

## Supported versions

Security fixes target the `main` branch. There are no maintained release branches or tagged
versions at this time. If you deploy an older commit, update to the latest `main` or backport the
fix yourself.

| Version                 | Supported                   |
| ----------------------- | --------------------------- |
| `main`                  | Yes                         |
| Older commits and forks | Best effort, not guaranteed |

## Reporting a vulnerability

Use GitHub's private vulnerability reporting:

1. Open the repository's **Security** tab.
2. Select **Report a vulnerability**.
3. Include the details listed below.

If private reporting is not available, contact a maintainer through a private channel listed on
their GitHub profile. Do not open a public issue with exploit details.

Please include:

- the affected commit or version;
- the affected service, endpoint, or configuration;
- a reproduction, including commands and relevant environment (without real secrets);
- the impact you observed or expect;
- logs or traces with secrets removed;
- whether the issue is already public.

Do not include real credentials, private keys, customer data, or production database dumps. If a
secret is required to reproduce, use a local fixture.

The maintainers will acknowledge the report on a best-effort basis, validate it, and coordinate a
fix and disclosure. There is no bug bounty and no guaranteed response time. Please give the
maintainers a reasonable window before publishing details.

## Scope

In scope:

- the five Node services, the shared packages, and the dashboard;
- the nginx edge configuration and the TLS setup;
- the Compose files and the documented deployment contract;
- authentication, authorization, session handling, CSRF, API keys, and secret handling;
- event payload validation, idempotency, and queue processing;
- dependency vulnerabilities that are reachable from this code.

Out of scope:

- the development defaults in `.env.example` and the Compose files, when they are used only for a
  local demo. They are documented as public and development-only.
- vulnerabilities in a modified fork, a custom deployment, or an operator's own infrastructure;
- missing hardening that is already listed as a known limitation in
  [ADR 016](docs/adr/016-despliegue-portable.md), unless it creates an unexpected remote
  compromise;
- denial of service through unlimited resources on a host the reporter controls.

## Security model

- nginx is the only public entry point. It terminates TLS, redirects HTTP to HTTPS, sets HSTS and
  basic security headers, and applies rate limits.
- Reads and writes require authentication. The dashboard uses an httpOnly session cookie plus a
  CSRF double-submit token. Machine clients use `X-Api-Key` or a Bearer token.
- API keys are compared in constant time and can be scoped to `read`, `write`, or `admin`. A
  read-only key cannot reach admin routes.
- Passwords are stored as scrypt hashes in `AUTH_USERS`. There is no plaintext password in the
  environment.
- Production startup fails closed if no API key and no `JWT_SECRET` are configured.
- The Node service images run as the unprivileged `node` user, with a read-only root filesystem and
  `no-new-privileges` in the base Compose file where configured.
- PostgreSQL and Redis are not published publicly in the base stack. The Redis and database ports
  are bound to `127.0.0.1`.

## Dependency posture (2026-12-01)

Measured with the committed lockfiles on 2026-12-01:

| Scope                      | Command                                   | Result                          |
| -------------------------- | ----------------------------------------- | ------------------------------- |
| Root workspace, production | `npm audit --omit=dev`                    | 7 moderate, 0 high, 0 critical  |
| Root workspace, full tree  | `npm audit`                               | 12 moderate, 0 high, 0 critical |
| Dashboard, production      | `npm --prefix dashboard audit --omit=dev` | 2 moderate, 0 high, 0 critical  |

Counts are a point-in-time snapshot of the public advisory database (2026-12-01); the registry can
add or change findings between runs.

- The root production findings are `gaxios`/`gcp-metadata`/`rimraf` in the OpenTelemetry GCP
  resource detector and `glob`/`minimatch` under the Bull Board static-file plugin. The full tree
  adds the Testcontainers archiver chain (`archiver`, `archiver-utils`, `zip-stream`) and
  `@testcontainers/postgresql`, which are development-only.
- The dashboard findings are `react-router` and `react-router-dom`; the dashboard has its own
  lockfile and is audited separately.
- CI runs `npm audit --omit=dev --audit-level=critical` for the root workspace and for the
  dashboard. A moderate advisory is recorded here and does not block a pull request; a high or
  critical finding does.
- Dependabot covers the root npm workspace, the dashboard, GitHub Actions, and Docker base images.
  CI installs from `package-lock.json`; the release workflow emits BuildKit provenance and SBOM
  attestations; CodeQL runs on push, pull request, and a weekly schedule.
- The audit is a point-in-time signal, not a guarantee. A reachable vulnerability that the registry
  database does not flag is still in scope for a report.

## Known limitations

These are documented gaps, not surprises:

- **No multi-tenancy.** One deployment serves one organization. Do not share it between tenants.
- **No internal TLS.** PostgreSQL and Redis traffic is not encrypted by this repository. Use a
  private network or a provider that terminates TLS in front of them.
- **Development secrets are public.** `.env.example` and the base Compose file contain fixed
  passwords and keys. Replace them before any shared deployment.
- **No OIDC, SSO, or refresh tokens.** Dashboard users are configured in `AUTH_USERS`; there is no
  user database, password reset, or account lockout beyond the login rate limit.
- **No centralized audit log for admin actions.** Events and application logs are the record. They
  are not tamper-evident.
- **Images are not signed yet.** The release workflow produces SBOMs and provenance attestations,
  but cosign signing and a verification policy are not implemented. Verify the source commit and
  build your own images if you need a trusted chain.
- **No PITR in the repository scripts.** Use provider snapshots or WAL archiving.

## Hardening checklist for operators

- Replace every default credential from `.env.example` and the base Compose file.
- Use a real TLS certificate and remove `certgen` from production.
- Set `NODE_ENV=production`, `ADMIN_API_KEY` or `API_KEYS`, and a random `JWT_SECRET` of at least
  32 characters.
- Set `AUTH_USERS` with scrypt hashes and a long password; disable the dashboard if you do not need
  it.
- Keep PostgreSQL and Redis on a private network. Require Redis authentication.
- Store secrets in a secret manager or a file referenced by `*_FILE`; do not bake them into images.
- Scrape `/metrics` internally. Do not publish it.
- Run `npm audit --omit=dev` in the root and in `dashboard/`, and review the moderate findings before
  a release. CI fails on high or critical findings only.
- Back up the databases and test a restore.
- Monitor the DLQ and the outbox lag.

See [deployment](docs/deployment.md) for the full checklist and
[threat-model.md](docs/threat-model.md) (Spanish) for the STRIDE analysis.

# Contributing

Contributions are welcome. This project is a reference implementation of an event-driven inventory
system, and it improves when people run it in environments the maintainers do not have.

By participating, you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md). Report security
issues through the private channel in [SECURITY.md](SECURITY.md), not in a public issue.

## Before you start

- For a bug or a small documentation fix, open a pull request directly. You can also open an issue
  first if you are unsure about the cause.
- For a new feature, a contract change, a migration, or a new service, open an issue before writing
  code. Explain the problem, the proposed behavior, and the alternatives. Architectural decisions
  need an ADR in [`docs/adr`](docs/adr/).
- Check the limits in the [README](README.md#limits-and-no-goals) and
  [ADR 015](docs/adr/015-open-source-gobernanza.md). Multi-tenancy, OIDC, multi-currency conversion,
  and a Helm chart are not planned.

## Development setup

Follow [docs/development.md](docs/development.md). The short version:

```bash
npm ci
cp .env.example .env
npm run build:packages
npm --prefix dashboard ci
make doctor
make dev
```

`node_modules` is not committed. `.env` is local and ignored by git. Never commit a real secret,
a private key, a production database URL, or a generated certificate.

## Checks before a pull request

Run the checks that match your change. The full local suite is:

```bash
npm run build:packages
npm run lint
npm run format:check
npm run type-check
npm run test:unit
npm run test:integration --workspace=@erp/svc-ordenes
npm run test:integration --workspace=@erp/svc-stock
npm run test:integration --workspace=@erp/svc-productos
npm --prefix dashboard test
npm --prefix dashboard run build
```

`make test-all` runs the same set and requires Docker and the dashboard dependencies. The CI
workflow in [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs lint, format, type-check,
unit and contract tests, integration tests, Compose validation, E2E, the dashboard tests, and a
dependency audit.

If your change touches a migration, test it against PostgreSQL 16 and run:

```bash
make migrate
make migrate-validate
```

If your change touches TLS, sessions, or API keys, run the E2E suite and describe the coverage in
the pull request.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/). The local `commit-msg` hook runs
commitlint. Allowed types are `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `ci`, `perf`,
`security`, `revert`, and `build`.

```text
feat(ordenes): add pre-shipment cancellation
fix(stock): consume reservations when an order ships
docs(deployment): document the external secret names
chore(deps): group minor npm updates
```

Keep each commit focused. A commit should build and leave its tests passing. Avoid mixing a
refactor with a behavior change in the same commit.

## Pull requests

- Fork the repository and create a branch from `main`. Do not open a pull request from a branch
  that contains unrelated changes.
- Fill in the pull request template. Link the issue when one exists.
- Describe the behavior change, the tests you ran, and anything you could not verify.
- Update the documentation in the same pull request when the public behavior changes. Update
  [`CHANGELOG.md`](CHANGELOG.md) for user-visible changes.
- Keep the diff small enough to review. Split a large change into coherent commits.
- Do not include generated `dist/`, coverage, logs, or local certificates.

A maintainer reviews for correctness, tests, documentation, and scope. The default is lazy
consensus. Review time is best effort; there is no guaranteed response time.

## Documentation

- New reference pages are written in English. Keep [`README.es.md`](README.es.md) in sync when you
  change the English README.
- Link to existing files with relative paths. Do not add a link to a file or section that does not
  exist.
- Do not invent features, commands, ports, or variables. Verify them against the code.
- Mark demo defaults as development only.
- Record architectural decisions in an ADR. Proposed, Accepted, and Superseded are the allowed
  statuses. Do not rewrite an accepted ADR to hide a reversal; add a new one.

## License

The project is MIT licensed. By submitting a pull request you agree that your contribution is
licensed under the same terms. There is no contributor license agreement.

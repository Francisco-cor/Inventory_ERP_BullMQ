# Support

This is a community project. Support is best effort, without a service-level agreement.

## Read first

- [README](README.md) for the quickstart, architecture, and limits.
- [docs/development.md](docs/development.md) for local setup and debugging.
- [docs/deployment.md](docs/deployment.md) for Compose, TLS, secrets, and orchestrator requirements.
- [docs/configuration.md](docs/configuration.md) for every environment variable and its default.
- [docs/runbook.md](docs/runbook.md) for operations, DLQ replay, backups, and rollbacks (Spanish).
- [CHANGELOG.md](CHANGELOG.md) for changes and planned work.

Run the built-in checks before opening an issue:

```bash
make doctor
docker compose ps
curl -k https://localhost/health
docker compose logs --tail=100 svc-ordenes svc-stock svc-obs
```

`make doctor` catches most local setup problems: missing tools, a missing or weak `.env`, expired
certificates, invalid Compose configuration, and occupied ports.

## Asking a question

Open a GitHub issue and choose the closest template:

- **Bug report** for a reproducible defect. Include the commit, the environment, the steps, the
  expected result, the actual result, and logs with secrets removed.
- **Feature request** for a behavior change or a new capability. Explain the problem and the
  proposed solution, and check the limits first.

If the template does not fit, open an issue with a short title and enough context to reproduce the
problem. Please avoid duplicate issues; search first.

## What to include

- The commit hash or version.
- Operating system, Node version, npm version, Docker version, and Compose version.
- Whether you use the base stack, the development stack, or a custom deployment.
- The command you ran and its output.
- Relevant environment variable names, not their secret values.
- Health output and logs from the affected service.
- For a data problem, the request ID or correlation ID.

## What is not supported

- Production incident response or a guaranteed fix time.
- Custom deployments, forks, or modifications maintained by someone else.
- Features that are explicitly out of scope in the [README](README.md#limits-and-no-goals):
  multi-tenancy, OIDC, multi-currency conversion, a Helm chart, or a Kubernetes operator.
- Recovery of lost data. Use backups; the repository scripts are a starting point, not a managed
  backup service.

## Security issues

Do not use a public issue. Follow [SECURITY.md](SECURITY.md) and use GitHub's private
vulnerability reporting.

## Commercial support

There is no commercial support offering. If you need one, hire a maintainer or a consultancy
directly; this repository does not endorse or coordinate it.

## Contributing a fix

If you can reproduce a problem and know how to fix it, a pull request is the fastest path. Read
[CONTRIBUTING.md](CONTRIBUTING.md) first.

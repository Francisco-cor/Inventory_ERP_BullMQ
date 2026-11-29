# ADR 015: Open-source governance and release practice

- **Status:** Proposed
- **Date:** 2026-11-28
- **Deciders:** Project maintainers
- **Related:** [README](../../README.md), [CONTRIBUTING](../../CONTRIBUTING.md), [SECURITY](../../SECURITY.md)

## Context

The repository is published under the MIT license, but until now it had no contribution guide,
code of conduct, security policy, support policy, changelog, issue templates, pull request template,
or dependency update configuration. The README mixed Spanish and English, linked to the author's
repository for badges, and described capabilities that a reader had to verify by reading the code.
That made the project dependent on its author and hard to fork or audit.

The codebase already uses Conventional Commits, commitlint, Prettier, ESLint, a shared TypeScript
configuration, and a CI workflow. The open-source layer should build on those habits rather than
introduce a second process.

## Decision

1. **License.** Keep the MIT license in [LICENSE](../../LICENSE). Contributions are accepted under the
   same license. No contributor license agreement is required.
2. **Documentation language.** New reference material is written in English. The Spanish README is
   maintained as a complete translation. Existing operational notes and ADRs 001 to 012 remain in
   Spanish and stay valid. New ADRs use English titles and may reference Spanish documents.
3. **Contribution path.** Contributors open an issue or a pull request, run the local checks listed
   in [docs/development.md](../development.md), and use Conventional Commits. Small fixes can go
   straight to a pull request. Architectural changes need an ADR.
4. **Review and merge.** A maintainer reviews for correctness, tests, documentation, and scope.
   The default is lazy consensus. A maintainer may merge after CI is green and comments are
   resolved. The project does not require a minimum number of approvals because it currently has a
   small maintainer group.
5. **Versioning and releases.** Use Semantic Versioning for public contracts, Keep a Changelog for
   the changelog, and annotated git tags for releases. A release note must list breaking changes and
   migration steps. The project does not publish versioned container images yet; when it does, the
   changelog must say where they are published.
6. **Security and conduct.** Security reports go through the private channel in
   [SECURITY.md](../../SECURITY.md). Community behavior follows
   [CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md), adapted from Contributor Covenant 2.1.
7. **Dependency updates.** Dependabot groups routine updates for the root npm workspace, the
   dashboard, GitHub Actions, and Docker images. Security updates stay ungrouped so they are visible
   on their own.
8. **No telemetry.** The software does not send usage data to the maintainers. Operators keep their
   own logs, metrics, and traces.

## Implementation status

| Item                                             | Status                                                                      |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| MIT license                                      | Implemented in [LICENSE](../../LICENSE)                                     |
| English README and Spanish translation           | Implemented in this change                                                  |
| CONTRIBUTING, CODE_OF_CONDUCT, SECURITY, SUPPORT | Implemented in this change                                                  |
| Issue forms and pull request template            | Implemented in this change                                                  |
| Dependabot configuration                         | Implemented in this change                                                  |
| Changelog and versioning policy                  | Implemented in this change                                                  |
| CI on pull requests and `main`                   | Implemented in [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) |
| Tagged releases with generated notes             | Not implemented                                                             |
| Published container images and SBOM              | Not implemented                                                             |
| CODEOWNERS or a formal maintainer roster         | Not implemented                                                             |
| Complete Spanish translation of all docs         | Not implemented; README.es.md is the maintained translation                 |

## Governance details

- **Maintainers.** The repository owner acts as the current maintainer. Additional maintainers are
  added by invitation and by commit access after a sustained contribution record. The project does
  not claim a steering committee.
- **Decisions.** Day-to-day changes use pull requests. Cross-cutting or irreversible changes use an
  ADR in the `docs/adr/` directory. An ADR starts as Proposed, becomes Accepted when a maintainer
  merges it, and can be Superseded by a later ADR. Do not edit an accepted ADR to hide a reversal;
  write a new one.
- **Scope.** The project is a reference implementation of an event-driven inventory ERP. Features
  that require multi-tenancy, OIDC, a full accounting ledger, or a specific cloud provider are out
  of scope unless an ADR accepts them.
- **Forks.** Forks are welcome. Change the repository owner in badges and links, keep the MIT
  notice, and do not present a fork as the upstream project. The docs use relative links so a fork
  keeps working without editing every page.

## Consequences

- The project gains a written path for contributions and security reports. This is a maintenance
  cost, not a one-time document.
- English-first documentation reduces the author dependency. The Spanish translation can lag behind
  the English README until a second translator joins.
- Dependabot adds pull request volume. Grouping and limits keep that manageable; the maintainer
  still has to review updates and run the test suite.
- SemVer is only meaningful for documented public contracts: the HTTP API, event payloads, the
  environment variable contract, and the Compose entry points. Internal file layout is not a
  contract.

## Alternatives considered

- **Stay single-language and author-maintained.** This keeps the project small but defeats the goal
  of being understandable and runnable by a stranger. Rejected.
- **Use a Contributor License Agreement.** A CLA adds legal and tooling work for a small project.
  The MIT inbound contribution model is sufficient. Rejected.
- **Adopt a foundation or a formal governance charter now.** There is no maintainer group to
  govern. A lightweight policy that can grow is more honest. Deferred.
- **Publish images on every commit.** This needs a registry, signing, and a release process that do
  not exist yet. Deferred.

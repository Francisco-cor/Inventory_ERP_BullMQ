# Documentation

Start with the [README](../README.md) for the overview and the three-command quickstart. This index
groups the rest by task.

New reference pages are written in English. The operational runbook, the SLO notes, the threat
model, and ADRs 001 to 012 are in Spanish and remain valid. The Spanish README is a full
translation of the English one.

## Getting started

- [Configuration](configuration.md): every environment variable, its default, production
  requirements, secret files, and the Compose-only variables.
- [Development](development.md): local setup, commands, conventions, migrations, adding a service
  or an event, debugging, and the test commands.
- [Deployment](deployment.md): the Compose stacks, ports, TLS, secrets, migrations, and the
  requirements for Kubernetes or another orchestrator.
- [Kubernetes](kubernetes.md): Kustomize base and overlays, external database contract, probes,
  network policies, and the limitations of the provided manifests.

## Understand the system

- [Architecture](architecture.md): services, data ownership, order flow, event delivery, money,
  failure boundaries, and the decision index.
- [ADR 001: database per service](adr/001-db-por-servicio.md)
- [ADR 002: order state machine](adr/002-state-machine-ordenes.md)
- [ADR 003: events instead of synchronous calls](adr/003-event-bus-vs-http.md)
- [ADR 004: tooling and developer experience](adr/004-tooling-dx.md)
- [ADR 005: layered security](adr/005-seguridad-por-capas.md)
- [ADR 006: transactional outbox](adr/006-outbox-pattern.md)
- [ADR 007: retention and migrations](adr/007-retencion-datos.md)
- [ADR 008: resilience and scaling](adr/008-resiliencia-escalabilidad.md)
- [ADR 009: observability](adr/009-observabilidad.md)
- [ADR 010: test strategy](adr/010-estrategia-testing.md)
- [ADR 011: dashboard stack](adr/011-dashboard-stack.md)
- [ADR 012: authenticated reads, sessions, and TLS](adr/012-auth-tls.md)
- [ADR 013: money representation and currency](adr/013-dinero-y-moneda.md) (Proposed, largely
  implemented)
- [ADR 014: inventory lifecycle](adr/014-ciclo-inventario.md) (Proposed, largely implemented)
- [ADR 015: open-source governance](adr/015-open-source-gobernanza.md) (Proposed)
- [ADR 016: portable deployment](adr/016-despliegue-portable.md) (Proposed)
- [ADR 017: canonical resource contracts and catalog inbox](adr/017-contrato-canonico-y-bandeja-catalogo.md)

## Operate and test

- [Runbook](runbook.md): start and stop, secrets, DLQ, migration rollback, SLA, health, retention,
  backup and restore, scaling, chaos, and observability (Spanish).
- [Testing](testing.md): the test pyramid, commands, CI jobs, and troubleshooting (Spanish).
- [SLOs](slo.md): service-level objectives and the Prometheus queries behind them (Spanish).
- [Threat model](threat-model.md): actors, trust boundaries, and STRIDE analysis (Spanish).
- [Dashboard](../dashboard/README.md): the React stack and its local commands.

## Project policy

- [Release process](release.md): SemVer tags, GHCR images, SBOMs, provenance, and known limits.
- [Contributing](../CONTRIBUTING.md)
- [Code of conduct](../CODE_OF_CONDUCT.md)
- [Security policy](../SECURITY.md)
- [Support](../SUPPORT.md)
- [Changelog](../CHANGELOG.md)

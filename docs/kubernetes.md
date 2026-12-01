# Kubernetes deployment

> **Validation status:** the manifests were rendered with `kubectl kustomize` and validated against
> the Kubernetes 1.30 schemas with `kubeconform -strict` (base and both overlays). They were **not**
> applied to a live cluster, and no image from the release workflow has been pulled by a cluster yet.
> Treat this page as a reviewed starting point, not as a certified production deployment.

The Kustomize base runs the stateless workloads of the project. PostgreSQL (four databases, one per
data service) and Redis are **external dependencies**: the base does not create them, and it does not
include an in-cluster HA database. That is intentional — see [Deployment](deployment.md) and
[ADR 016](adr/016-despliegue-portable.md).

## What is included

```text
deploy/k8s/
├── base/
│   ├── kustomization.yaml          namespace, labels, configMapGenerator
│   ├── namespace.yaml
│   ├── configmap.yaml              non-secret runtime configuration
│   ├── secret.example.yaml         template only; NOT part of the base
│   ├── deployments/                one Deployment per workload
│   ├── services.yaml               ClusterIP Services (nginx is the entry point)
│   ├── ingress.yaml                networking.k8s.io/v1 Ingress
│   ├── networkpolicy.yaml          default-deny ingress plus explicit allowances
│   ├── pdb.yaml                    disruption budgets for orders, stock and nginx
│   ├── nginx/nginx.conf            vendored edge config (cluster DNS, ports 8080/8443)
│   └── jobs/migrate.example.yaml   optional one-off migration Job
└── overlays/
    ├── local/                      one replica, NodePort, erp.localhost, no PDBs
    └── prod/                       three replicas, image placeholders, real host placeholder
```

## Prerequisites

- Kubernetes 1.27 or newer and `kubectl` 1.27+.
- An Ingress controller. The base uses annotations for **ingress-nginx**; with another controller,
  replace the annotations and keep the backend (`nginx` Service, port 443) — nginx itself owns the
  routes, rate limits, headers, and TLS listener.
- Four PostgreSQL databases reachable from the cluster, one owner per service:
  `productos_db`, `ordenes_db`, `stock_db`, `obs_db`.
- A Redis instance (BullMQ). Redis authentication is optional (`REDIS_PASSWORD`).
- Images built from this repository (see below) or access to the release workflow's GHCR packages.
- A TLS key pair for the ingress host (the development CA from `scripts/gen-dev-certs.sh` is not
  trusted by browsers or by `ingress-nginx` certificate checks).

## Build and publish images

The release workflow (`.github/workflows/release.yml`, see [Release](release.md)) publishes six
images: `svc-productos`, `svc-ordenes`, `svc-stock`, `svc-obs`, `svc-auth`, and `dashboard`.

For a manual build, the context is always the repository root:

```bash
REGISTRY=ghcr.io/example/inventory-erp
for svc in svc-productos svc-ordenes svc-stock svc-obs svc-auth; do
  docker buildx build --platform linux/amd64 --push \
    -t "$REGISTRY/$svc:1.0.0" -f "services/$svc/Dockerfile" .
done
docker buildx build --platform linux/amd64 --push \
  -t "$REGISTRY/dashboard:1.0.0" -f dashboard/Dockerfile .
```

The base references `ghcr.io/example/inventory-erp/<image>:1.0.0` placeholders. The release
workflow publishes `ghcr.io/<owner>/<repository>/<image>:<version>`, with the repository name
lowercased (for example `ghcr.io/francisco-cor/inventory_erp_bullmq/svc-productos`). Replace
`example` and `inventory-erp` in the `prod` overlay (and in the base if you apply it directly),
then pin digests before deploying:

```yaml
images:
  - name: ghcr.io/example/inventory-erp/svc-ordenes
    newName: ghcr.io/<owner>/<repository>/svc-ordenes
    digest: sha256:...
```

`deploy/k8s/overlays/prod/kustomization.yaml` already overrides all six images with the same
placeholder and tag, so the base and the overlay cannot drift. `kubectl kustomize` and
`kubeconform -strict` run in the CI `k8s` job.

## Create the secrets

`secret.example.yaml` is a template; it is not a Kustomize resource and is never applied
automatically. Copy it, fill the values, and apply it from outside the repository (or use
`kubectl create secret`):

```bash
kubectl create namespace inventory-erp

kubectl -n inventory-erp create secret generic erp-secrets \
  --from-literal=PRODUCTOS_DATABASE_URL='postgres://productos_user:...@db.example.internal:5432/productos_db' \
  --from-literal=ORDENES_DATABASE_URL='postgres://ordenes_user:...@db.example.internal:5432/ordenes_db' \
  --from-literal=STOCK_DATABASE_URL='postgres://stock_user:...@db.example.internal:5432/stock_db' \
  --from-literal=OBS_DATABASE_URL='postgres://obs_user:...@db.example.internal:5432/obs_db' \
  --from-literal=JWT_SECRET="$(openssl rand -hex 32)" \
  --from-literal=ADMIN_API_KEY="$(openssl rand -hex 32)" \
  --from-literal=API_KEYS='' \
  --from-literal=AUTH_USERS='' \
  --from-literal=REDIS_PASSWORD=''

kubectl -n inventory-erp create secret tls erp-nginx-tls \
  --cert=path/to/tls.crt --key=path/to/tls.key
```

Each Deployment maps its own secret key into `DATABASE_URL` (`PRODUCTOS_DATABASE_URL` for
`svc-productos`, and so on). `svc-obs` also uses `OBS_DATABASE_URL`. The four databases must be
distinct: a service never reads another service's schema.

## Configure

`configmap.yaml` holds the non-secret contract: `ERP_CURRENCY`, `LOG_LEVEL`, outbox tuning,
`STOCK_ALERTA_UMBRAL`, SLA settings, `SSE_ADAPTER`, and the in-cluster service URLs. Change
environment-specific values with an overlay patch:

```yaml
patches:
  - path: patch-configmap.yaml
    target:
      kind: ConfigMap
      name: erp-config
```

`REDIS_HOST` and the `*_DATABASE_URL` hosts are placeholders (`*.example.internal`). Point them at
your managed services before the pods can become ready. `SSE_ADAPTER=redis` is required when
`svc-obs` runs with more than one replica (the base uses two).

Optional observability: set `OTEL_ENABLED=true` and `OTEL_EXPORTER_OTLP_ENDPOINT` in the ConfigMap
when a collector is reachable from the cluster. Prometheus/Loki/Tempo are not part of this base.

## Apply

```bash
# Render and review first
kubectl kustomize deploy/k8s/base | less

# Base (two replicas per workload, Ingress host erp.example.com)
kubectl apply -k deploy/k8s/base

# Local demo overlay (one replica, NodePort 30080/30443, host erp.localhost)
kubectl apply -k deploy/k8s/overlays/local

# Production-shaped overlay (three replicas, replace image and host placeholders first)
kubectl apply -k deploy/k8s/overlays/prod
```

The namespace object is part of the base, so `apply -k` creates it.

## Access

- **Port forwarding (recommended for verification):**

  ```bash
  kubectl -n inventory-erp port-forward svc/nginx 8080:80 8443:443
  curl -k http://127.0.0.1:8080/health
  curl -k https://127.0.0.1:8443/health
  ```

  The dashboard is served on the same origin (`https://127.0.0.1:8443/`).

- **Local overlay:** `http://<node-ip>:30080` and `https://<node-ip>:30443`, or
  `minikube service nginx -n inventory-erp --url`.
- **Ingress:** point `erp.example.com` at the ingress controller and install a matching certificate
  in `erp-nginx-tls`. The Ingress terminates client TLS and re-encrypts to nginx
  (`backend-protocol: HTTPS`).

## Migrations

Every service runs its own migrations at startup under a PostgreSQL advisory lock. This is enough
for additive migrations and for the demo, but a long `ALTER TABLE` still races with every new
replica. For controlled releases:

1. Back up the database (`scripts/backup.sh` or your managed-service snapshot).
2. Apply `deploy/k8s/base/jobs/migrate.example.yaml` (copy it per service, change image and secret
   key), wait for completion, then roll out the new image.
3. Never run a migration Job for the same service twice at once, and never run one concurrently
   with a rolling update of that service.

## Health probes

| Workload        | Endpoint                        |
| --------------- | ------------------------------- |
| `svc-productos` | `/health/live`, `/health/ready` |
| `svc-ordenes`   | `/health/live`, `/health/ready` |
| `svc-stock`     | `/health/live`, `/health/ready` |
| `svc-obs`       | `/health`                       |
| `svc-auth`      | `/health`                       |
| dashboard       | `/`                             |
| nginx           | `/health/nginx` on port 8080    |

Kubelet probes originate from the node. Some CNIs enforce `NetworkPolicy` for that traffic and would
block every probe in the namespace; if yours does, allow the node CIDR on the probe ports or switch to
`exec` probes. See the comment in `networkpolicy.yaml`.

## Scaling and disruption

- The base uses two replicas per workload; `overlays/prod` uses three. Add a `HorizontalPodAutoscaler`
  if your cluster has metrics-server; it is not included.
- `PodDisruptionBudgets` (`minAvailable: 1`) cover `svc-ordenes`, `svc-stock`, and `nginx`. The local
  overlay removes them because a single replica would block every node drain.
- Graceful shutdown: services stop accepting requests and drain the queue worker for up to
  `terminationGracePeriodSeconds` (30 s); nginx sleeps 10 s in `preStop` so endpoints are removed
  before it exits.
- `topologySpreadConstraints` and rolling updates (`maxUnavailable: 0`) keep one pod serving during
  a deploy.

## Out of scope

- In-cluster PostgreSQL/Redis, high availability, PITR, and backup CronJobs. Use managed services
  and your provider's snapshot/restore.
- A Helm chart or an operator. Kustomize is the supported artifact.
- Service mesh, mTLS between workloads, OIDC/SSO, and multi-tenant RBAC.
- Automatic image promotion: the `prod` overlay's tags are placeholders on purpose. Pin digests
  from a reviewed release.

## Local demo caveat

The `local` overlay still needs reachable PostgreSQL and Redis. The Compose databases publish only
on loopback (`127.0.0.1:5433-5436`), so pods cannot use them through the host's `127.0.0.1`
address. Options:

- Run the databases in the cluster with a development-only manifest (not provided), or
- Use a host address reachable from the kind node, or
- Use the Compose stack for demos (`make demo`) and Kubernetes for topology verification against
  externally managed databases.

The base has not been exercised against a live cluster in this repository; verify the Secret keys,
the reachability of the external services, and the ingress controller annotations before relying on
it.

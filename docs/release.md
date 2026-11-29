# Release process

The release workflow (`.github/workflows/release.yml`) turns a SemVer tag into six multi-arch
container images on GHCR, one standalone SPDX SBOM per image, and a GitHub Release. It uses only
the workflow-scoped `GITHUB_TOKEN`; there are no repository secrets to configure.

> **Validation status:** the workflow and this page were checked statically (YAML parse, Prettier,
> and every action pin resolved to the commit behind its upstream tag when the workflow was added).
> The shell in the prepare, tag, and release steps was exercised locally. Nothing ran on GitHub
> Actions yet: the Docker builds, arm64 emulation, GHCR pushes, Syft scans, artifact uploads, and
> release creation are unverified end to end.

## Versioning policy

The project follows [Semantic Versioning 2.0.0](https://semver.org/).

| Change                                                                               | Version bump |
| ------------------------------------------------------------------------------------ | ------------ |
| Breaking HTTP API, event schema, database schema, or a required environment variable | MAJOR        |
| Backwards-compatible feature, endpoint, event, or optional environment variable      | MINOR        |
| Backwards-compatible fix, documentation, or dependency update                        | PATCH        |

Tag format:

- Stable: `vMAJOR.MINOR.PATCH`, for example `v1.4.0`.
- Pre-release: `vMAJOR.MINOR.PATCH-IDENTIFIER`, for example `v1.4.0-rc.1`.

Build metadata (`v1.4.0+build.7`) is rejected by the workflow. The version comes from the tag only;
the versions in `package.json` files are not read or checked. Cut tags from `main` after CI is
green. Do not move or delete a published tag: image tags are mutable, but a digest is a fixed
record.

## Published images

Every image is pushed under the repository path, lowercased because container references require
lowercase names:

```text
ghcr.io/<owner>/<repository>/<image>
```

For example, `Francisco-cor/Inventory_ERP_BullMQ` becomes
`ghcr.io/francisco-cor/inventory_erp_bullmq/svc-productos`.

| Image           | Dockerfile                          | Build context   |
| --------------- | ----------------------------------- | --------------- |
| `svc-productos` | `services/svc-productos/Dockerfile` | repository root |
| `svc-ordenes`   | `services/svc-ordenes/Dockerfile`   | repository root |
| `svc-stock`     | `services/svc-stock/Dockerfile`     | repository root |
| `svc-obs`       | `services/svc-obs/Dockerfile`       | repository root |
| `svc-auth`      | `services/svc-auth/Dockerfile`      | repository root |
| `dashboard`     | `dashboard/Dockerfile`              | repository root |

The service Dockerfiles copy repository-root paths, and `dashboard/Dockerfile` copies
`dashboard/...`, so the build context is the repository root for all six images. Each image is
built for `linux/amd64` and `linux/arm64`.

Tags pushed per image:

- `v1.4.0` publishes `1.4.0`, `1.4`, and `latest`.
- `v1.4.0-rc.1` publishes `1.4.0-rc.1` and `1.4`; `latest` is not moved by a pre-release.

`latest` is whatever stable tag ran most recently, so re-running an older stable release moves
`latest` backwards. Publish stable tags one at a time if that matters.

## Running the workflow

### From a tag

```bash
git tag -a v1.4.0 -m "v1.4.0"
git push origin v1.4.0
```

The tag push starts the workflow for that commit. The workflow file must already be on the tagged
commit, so merge the release workflow before creating the first tag.

### Manually

Open Actions, select Release, and choose Run workflow. The button is available only after the
workflow exists on the default branch.

- `tag`: an existing tag such as `v1.4.0`. If empty, the tag or branch the run starts from is used,
  but it must still be a SemVer tag. The ref is checked against the repository before any image
  build starts.
- `push_images`: defaults to `true`. With `false`, all six multi-arch images are built without
  logging in to GHCR or pushing; SBOM generation, artifact upload, and the GitHub Release are
  skipped. Use it to verify the Dockerfiles before publishing.

Manual runs do not create tags. A tag that does not exist fails in the prepare job.

## Jobs and permissions

| Job       | Permissions                                                                   | Purpose                                               |
| --------- | ----------------------------------------------------------------------------- | ----------------------------------------------------- |
| `prepare` | `contents: read`                                                              | Validate the tag and compute version and image names  |
| `images`  | `contents: read`, `packages: write`, `id-token: write`, `attestations: write` | Build and push the six images and generate SBOMs      |
| `release` | `contents: write`, `actions: read`                                            | Download SBOM artifacts and create the GitHub Release |

The workflow default is `contents: read`. There is no `pull_request` trigger, so fork pull requests
cannot publish packages or releases. Runs for the same ref are serialized; a release run is never
cancelled halfway through a push.

`GITHUB_TOKEN` needs `packages: write` to push to GHCR, and `contents: write` to create the
release. The `images` job currently writes BuildKit attestations to the registry, which only needs
`packages: write`; `id-token: write` and `attestations: write` are granted so GitHub-native
attestations can be added later without changing permissions.

## Verifying a published image

### Manifest and digest

```bash
docker buildx imagetools inspect ghcr.io/<owner>/<repository>/svc-productos:1.4.0
```

The output lists both platforms and the digest of the multi-arch index. Pull by digest when the
exact build matters:

```bash
docker pull ghcr.io/<owner>/<repository>/svc-productos@sha256:<digest>
```

The GitHub Release assets and the SBOM filenames include the image name but not the digest. Record
the digest from the build run if you need to tie an SBOM to one exact image.

### BuildKit provenance and SBOM attestations

`provenance: mode=max` and `sbom: true` attach provenance and SBOM attestations to the image index
as OCI referrers. Inspect them with:

```bash
docker buildx imagetools inspect ghcr.io/<owner>/<repository>/svc-productos:1.4.0 \
  --format '{{json .Provenance}}'

docker buildx imagetools inspect ghcr.io/<owner>/<repository>/svc-productos:1.4.0 \
  --format '{{json .SBOM}}'
```

These attestations are unsigned: they record the build inputs and outputs that BuildKit produced,
but they are not a signature and do not prove who pushed the image.

### GitHub-native attestations and cosign

`gh attestation verify` reads attestations stored through GitHub's artifact attestation API:

```bash
gh attestation verify oci://ghcr.io/<owner>/<repository>/svc-productos:1.4.0 \
  --repo <owner>/<repository>
```

This workflow does not create those attestations, so the command reports that none were found. To
enable it, add `actions/attest-build-provenance` (and `actions/attest-sbom` if you also want the
SBOM attested) after the build step, using the built image name and digest; the permissions are
already in place.

`cosign verify-attestation` also needs a signature to verify:

```bash
cosign verify-attestation --type slsaprovenance \
  ghcr.io/<owner>/<repository>/svc-productos@sha256:<digest>
```

The workflow does not sign images or attestations with cosign, keyless or otherwise, so this
command fails until signing is added.

## Inspecting the SBOMs

Each image job uploads an artifact named `sbom-<image>`, and the release job attaches the files to
the GitHub Release as `sbom-<image>.spdx.json`. Download them with:

```bash
gh release download v1.4.0 --pattern 'sbom-*.spdx.json' --dir sboms
```

The files are SPDX 2.3 JSON. Basic queries:

```bash
jq '.packages | length' sboms/sbom-svc-productos.spdx.json

jq -r '.packages[] | select(.versionInfo != null) | [.name, .versionInfo] | @tsv' \
  sboms/sbom-svc-productos.spdx.json | sort -u
```

Syft scans the pushed image digest on the runner's platform (`linux/amd64`), so the standalone file
describes the amd64 image. The BuildKit SBOM attestation is generated per platform during the
build and covers the architecture that was built.

## Fork and visibility notes

- Actions must be enabled in a fork before the workflow can run. A fork uses its own
  `GITHUB_TOKEN`, so it can only publish to the fork's GHCR namespace, not to the upstream
  repository. Test releases in a fork only if the fork has packages enabled.
- `GITHUB_TOKEN` needs `packages: write`. Organization policy or the repository setting under
  Settings, Actions, General, Workflow permissions can cap token permissions below what the job
  requests; in that case the push fails with a permission error.
- GHCR package visibility is separate from repository visibility. Packages are private by default,
  even when the repository is public. To allow anonymous pulls, set the package visibility to
  public in the package settings, and link the package to the repository so repository access is
  inherited.
- The first push creates the package. If package creation is restricted by the organization, or an
  existing package grants this repository no access, the push fails until access is granted under
  the package's Manage Actions access settings.

## What this is not

- No cosign keyless signing, transparency log entry, or image signature.
- No GitHub-native artifact attestations, so `gh attestation verify` has nothing to verify.
- No registry mirroring, Docker Hub publishing, or promotion between registries.
- No reproducible-build guarantee. Base images, npm dependencies, and build timestamps can change
  the digest between runs.
- No deployment. The workflow publishes images; it does not roll out or update any environment.
- No vulnerability scanning or policy gate on the SBOMs.
- No automatic version bump, changelog generation, or tag creation.
- No arm64 runtime test. The arm64 image is built with QEMU but never started.
- No protection against a re-run that moves `latest` to an older stable tag, and no serialization
  between different tags that race on `latest`.
- No enforcement of branch or tag rules. Protect `v*` tags in the repository settings if a tag must
  not be moved.

# Security Policy

## Supported versions

The latest minor release receives security fixes (from `0.1.0`). Before 1.0, fixes are released as a new patch version of the latest minor only.

## Reporting a vulnerability

Please do **not** open a public issue for security problems. Use GitHub's private vulnerability reporting ("Report a vulnerability" on the repository's Security tab) once the repository is public. Include affected component (SDK package, server, dashboard), version, reproduction steps and impact.

We aim to acknowledge reports within 5 working days and to agree on a disclosure timeline with the reporter.

## Scope

In scope: the SDK packages, the reference server, the dashboard, the protocol specification, Docker images published by this project.

Out of scope: vulnerabilities in a developer's own authorizer/authenticator code or deployment configuration, unless caused by misleading documentation or unsafe defaults in OfflineSync.

The design-level security model is in [docs/architecture/07-security.md](docs/architecture/07-security.md); the review before the first release, with its fixes and known limitations, is [docs/security-review.md](docs/security-review.md).

## Verifying what you install

- npm packages are published with [provenance](https://docs.npmjs.com/generating-provenance-statements): `npm audit signatures` checks that they were built by this repository's release workflow.
- Docker images carry build provenance and an SBOM; the PyPI package is uploaded by trusted publishing from the same workflow.
- The npm scope is **`@offline-sync`**. Packages under `@offlinesync` are an unrelated project.

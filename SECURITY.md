# Security Policy

## Supported versions

No release exists yet. Once `0.1.0` is published, the latest minor release receives security fixes.

## Reporting a vulnerability

Please do **not** open a public issue for security problems. Use GitHub's private vulnerability reporting ("Report a vulnerability" on the repository's Security tab) once the repository is public. Include affected component (SDK package, server, dashboard), version, reproduction steps and impact.

We aim to acknowledge reports within 5 working days and to agree on a disclosure timeline with the reporter.

## Scope

In scope: the SDK packages, the reference server, the dashboard, the protocol specification, Docker images published by this project.

Out of scope: vulnerabilities in a developer's own authorizer/authenticator code or deployment configuration, unless caused by misleading documentation or unsafe defaults in OfflineSync.

The design-level security model is in [docs/architecture/07-security.md](docs/architecture/07-security.md).

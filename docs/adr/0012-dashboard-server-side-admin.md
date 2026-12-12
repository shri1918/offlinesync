# ADR-0012: Dashboard uses the admin API from its server side only

Status: Proposed

## Context

The dashboard needs privileged access (devices, conflicts, recovery actions). Putting an admin credential in browser JavaScript would expose it.

## Decision

The dashboard is a Next.js app whose route handlers and server components call the server's `/admin/v1` API with an admin token from environment variables. Browsers authenticate to the dashboard with an `HttpOnly` session cookie. The admin API is disabled unless configured and can listen on a separate interface.

## Consequences

- No admin credentials in the browser; the dashboard is optional and the server runs without it.
- The dashboard must be deployed as a Node server (not a static export).

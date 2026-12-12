# ADR-0012: Dashboard uses the admin API from its server side only

Status: Accepted (Phase 5)

## Context

The dashboard needs privileged access (devices, conflicts, recovery actions). Putting an admin credential in browser JavaScript would expose it.

## Decision

The dashboard is a Next.js app whose route handlers and server components call the server's `/admin/v1` API with an admin token from environment variables. Browsers authenticate to the dashboard with an `HttpOnly` session cookie. The admin API is disabled unless configured and can listen on a separate interface.

## Consequences

- No admin credentials in the browser; the dashboard is optional and the server runs without it.
- The dashboard must be deployed as a Node server (not a static export).

## As implemented (Phase 5)

- `dashboard/` is a Next.js app. Pages are server components and changes are server actions; both call `/admin/v1` with `OFFLINESYNC_ADMIN_TOKEN` from the environment. Browsers receive rendered HTML only.
- Operators sign in with one shared password (`DASHBOARD_PASSWORD_SHA256`); the session cookie is HMAC-signed, `HttpOnly`, `SameSite=Strict`, `Secure` in production, expires after 12 hours, and is bound to the current password. Login attempts are rate-limited per client and overall. Every page and every server action checks the session itself.
- There is one operator role. Per-operator accounts and roles are left to the reverse proxy or SSO in front of the dashboard; the server's audit log records actions as the dashboard's admin token.
- Record contents stay hidden unless the project sets `admin_show_record_values = true`. The configuration view never receives secrets: the admin API sends only the auth type and a fixed list of public options.

# OfflineSync dashboard

Optional, self-hosted operations dashboard for an OfflineSync server: sync health, devices (revoke, reactivate, request resync), failed operations, conflicts, request log, audit log, entity and configuration views, and maintenance. The SDK and server work without it.

It talks only to **your** server's admin API (`/admin/v1`), from its own server side: the admin token never reaches a browser ([ADR-0012](../docs/adr/0012-dashboard-server-side-admin.md)). Operators sign in with one shared password.

## Configure

| Variable                       | Meaning                                                                                                                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `OFFLINESYNC_SERVER_URL`       | Your server's base URL, e.g. `http://offlinesync:8000` (a trailing `/sync` is accepted).                                                       |
| `OFFLINESYNC_ADMIN_TOKEN`      | The admin token. The server stores only its SHA-256 (`OFFLINESYNC_ADMIN_TOKEN_SHA256`; `offlinesync-server admin-token` generates both).       |
| `DASHBOARD_PASSWORD_SHA256`    | SHA-256 (hex) of the operators' password: `printf '%s' 'the password' \| sha256sum`. Or `DASHBOARD_PASSWORD` (≥ 12 characters) in development. |
| `DASHBOARD_SESSION_SECRET`     | Random value of at least 32 characters (`openssl rand -base64 32`). Changing it, or the password, signs everyone out.                          |
| `DASHBOARD_INSECURE_COOKIES=1` | Only for plain-HTTP testing: allows the session cookie without HTTPS in production builds.                                                     |

The dashboard refuses to start a session until all of these are valid, and says which one is wrong.

## Run

```sh
pnpm install
pnpm --dir dashboard build
pnpm --dir dashboard start          # http://localhost:3100
```

`pnpm --dir dashboard dev` for development. Serve it over HTTPS, on an internal network or behind your SSO proxy; the password is a second layer, not a replacement for network controls.

Record contents (operation payloads, conflict values) are shown only for projects with `admin_show_record_values = true` in the server config; otherwise operators see that something happened, not the user's data.

## What it shows

| Page          | Content                                                                                               |
| ------------- | ----------------------------------------------------------------------------------------------------- |
| Overview      | Devices, records, scopes, operations, open conflicts, rejections and failed requests; hourly charts.  |
| Devices       | Every device with its user, status, last push/pull and telemetry; revoke, reactivate, request resync. |
| Operations    | Pushed changes by result; rejected ones with the server's error.                                      |
| Conflicts     | Open, auto-resolved and resolved conflicts; dismiss.                                                  |
| Sync activity | Push and pull requests with outcome, size, duration and request id (matches the server's logs).       |
| Entities      | Conflict policy, record count, and where records live (record store or your own table and columns).   |
| Configuration | Auth, authorization, CORS origins, limits — never secrets; tombstone and log cleanup.                 |
| Audit log     | Administrator actions and refused device-binding attempts.                                            |
| Server health | Process and database probes, migration version.                                                       |

## Tests

`pnpm test:e2e:dashboard` (repository root; needs PostgreSQL and uv, and `pnpm build`) starts a throwaway server, creates real traffic with SDK clients — records, a rejected operation, a conflict between two users — and drives the dashboard in a browser: sign-in, overview, operations, conflict dismissal and audit, device revocation and reactivation (checked from the device's side), entities, configuration, health, and a phone-sized layout.

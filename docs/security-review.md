# Security review — release 0.1.0

Review of the server, SDK, dashboard, examples, dependencies and build/release pipeline before the first release. The design-level model is [architecture/07-security.md](architecture/07-security.md); this document records what was checked against the code, what was fixed, and what remains.

**Method.** Code reading of every trust boundary, targeted probes against a running server, dependency audits, and a test for each fix that fails without it. This was a review by the project's own developers, not an independent audit; an external review before 1.0 is recommended.

## Fixed in this review

| #   | Area              | Finding                                                                                                                                                                                                                                                                                                                                                                      | Severity                         | Fix and test                                                                                                                                                                                                                                                                             |
| --- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Server input      | A push body or pull cursor nested deeply enough to overflow Python's JSON parser (≈200,000 levels, well under the body limit) produced `500 INTERNAL_ERROR`, marked retryable, with a stack trace per request.                                                                                                                                                               | Low (availability, log noise)    | Parser overflow is a permanent `400 MALFORMED_REQUEST` / `INVALID_CURSOR`. `test_pathologically_nested_json_is_a_permanent_400_not_a_server_error`.                                                                                                                                      |
| 2   | Server input      | Request bodies were accumulated with `bytes +=`, copying the buffer for every chunk: a body sent in many tiny chunks cost time quadratic in its size (≈0.5 s for 200 KB in 1-byte chunks, ≈13 s projected at the 1 MB limit). Authenticated clients only.                                                                                                                    | Low (CPU)                        | `bytearray` accumulation (5 ms for the same 200 KB).                                                                                                                                                                                                                                     |
| 3   | Server rate limit | The limiter keyed buckets by (project, user, device). Rotating device ids gave a user unlimited request rate, and because the size cap was only checked when a request was refused, a stream of always-allowed requests under new device ids grew the bucket table without bound (memory). When the cap did trigger, it cleared every bucket, resetting all clients' limits. | Medium (authenticated DoS)       | A per-user budget shared by the user's devices (4 devices' worth) next to the per-device one; a refused request consumes neither; idle buckets (as good as full) are swept instead of clearing the table. `tests/test_rate_limit.py` (5 tests; the memory test fails without the sweep). |
| 4   | Server logs       | SQLAlchemy appends statement parameters — record data — to exception messages, which `log.exception` writes to the server log for unexpected database errors.                                                                                                                                                                                                                | Low (data in logs)               | `hide_parameters=True` on the engine. `test_database_errors_never_carry_record_data_into_logs`. (PostgreSQL itself repeats a rejected value in some messages; those data errors are answered to the client as rejections and not logged.)                                                |
| 5   | SDK               | An unused helper (`pick`) assigned fields by name; a field called `__proto__` would have replaced the object's prototype. Not reachable from the engine.                                                                                                                                                                                                                     | Informational                    | Removed. A scenario test syncs records with `__proto__` and `constructor` fields through two devices and checks no prototype changes.                                                                                                                                                    |
| 6   | Dependencies      | `minimatch` < 11.0.1 (GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4, moderate) inside Expo's build tooling (`@expo/fingerprint`) in the React Native example. Build-time only; not in OfflineSync's packages or the app bundle.                                                                                                                                                   | Low                              | npm `overrides` to `minimatch` 11.0.12; `npm audit` clean; the tool still works.                                                                                                                                                                                                         |
| 7   | Release           | Packages would have been published under `@offlinesync`, an npm scope owned by an unrelated project — users installing the documented names would have received someone else's code.                                                                                                                                                                                         | High (supply chain, if released) | Renamed to `@offline-sync/*` before any release.                                                                                                                                                                                                                                         |

## Checked, no change needed

**Authentication**

- JWT: algorithms fixed by configuration; `none` refused; HS\* with a public key refused; audience required; `exp` and the subject claim required; issuer checked when configured; HS256 secrets at least 32 characters and preferably from the environment (`secret_env`); JWKS only over HTTPS, cached, with PyJWT's refresh cooldown limiting key-set fetches triggered by unknown key ids.
- Trusted-header authentication only from configured proxy networks. `dev` authentication and `allow-all` authorization refused unless `OFFLINESYNC_ENV=development`.
- Admin API: token compared as SHA-256 with `hmac.compare_digest`; only the hash is configured.

**Authorization and isolation**

- Every push operation and pull checks the principal's access to the scope (`readwrite` for writes) before reading the record or decoding the cursor.
- An operation may not move a record to another scope (`SCOPE_MISMATCH`), including in mapped application tables, where PostgreSQL row-level security does not apply.
- OfflineSync's own tables use row-level security with `FORCE`, keyed on the project of the transaction; the server refuses to start as a superuser or `BYPASSRLS` role.
- Mapped tables: only configured columns can be written (unknown fields are rejected before SQL); table and column identifiers come from configuration, validated and quoted; values are bound parameters.
- Conflict responses include the server's record only after the scope check passed.

**Input limits**: body size enforced while streaming and after authentication; operations per push, record size, pull page size and JSON depth limited; `NaN`/`Infinity` rejected; rate limits per device and per user (fix 3).

**Transport**: HTTPS required outside development (`X-Forwarded-Proto` only with `trust_proxy_headers`); the SDK refuses `http://` except to localhost unless `allowInsecure` is set; CORS allows only configured origins, two methods and a fixed header list, without credentials.

**Errors**: clients receive codes and short messages; database data errors return PostgreSQL's primary message only (never its detail line, which can contain other rows' values).

**SDK**: no secrets in bundles (tokens come from the app's `getAuthToken` at request time and are not stored); every server response is validated before use; ids use a cryptographically secure random source and the React Native platform refuses to run without one; no `console` output in library code.

**Dashboard**: the admin token stays on the dashboard server; session cookie `HttpOnly`, `SameSite=Strict`, `Secure` in production, HMAC-signed, bound to the password, 12-hour expiry; login rate limited per client and overall; every page and server action checks the session; React escapes all rendered data; record contents hidden unless the project opts in; `X-Frame-Options: DENY`, `no-store`.

**Containers and CI**: both images run as non-root users; CI workflows default to `contents: read`; release jobs get only the permissions they need (`id-token` for provenance and trusted publishing, `packages: write` for images) and pin third-party actions to commit SHAs; npm packages are published with provenance and images with SBOM and provenance attestations.

**Dependency audits** (December 2026): `pnpm audit` — none; `pip-audit` on the locked server dependencies — none; `npm audit` for the React Native example — none after the override.

## Known limitations (documented, not fixed)

- **Record ids are unique per project and entity across scopes.** Writing an id that exists in a scope the caller cannot access is refused with `SCOPE_MISMATCH`, which confirms that the id exists. SDK ids are random (UUIDv7, 74 random bits), so this matters only for mapped tables whose ids are guessable; such apps should not treat id secrecy as a protection. Likewise, a unique constraint spanning tenants in a mapped table reveals that a value exists.
- **CORS origins are merged across projects** on one server. A page allowed for one project can send requests to another project's endpoints, but still needs a valid token for that project.
- **Devices per user are not capped.** An authenticated user can register many device ids (one row each); the per-user rate limit bounds how fast. Revoke devices from the dashboard if needed.
- **Rate limits are per server process.** With several replicas each enforces its own budget; put a shared limiter in the reverse proxy for a global limit.
- **The dashboard has one shared operator password and role;** per-person accounts and audit attribution belong to an SSO or reverse proxy in front of it.
- **Browser storage can be evicted** unless the origin has persistent storage; the SDK warns but cannot prevent it.
- **Not verified here**: the Docker images and the release workflow have not run yet (the first release tag is their first run); the React Native example has not run on a device.

## Reporting

See [SECURITY.md](../SECURITY.md).

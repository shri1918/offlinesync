# ADR-0014: Reference server implementation choices

Status: Accepted (Phase 3)

## Context

Phase 3 built the FastAPI + PostgreSQL reference server. A few choices are not obvious from the design documents.

## Decisions

1. **SQLAlchemy Core with explicit SQL, synchronous psycopg 3, endpoints run in a thread pool.** The push path is a carefully ordered transaction (scope locks, savepoints, `FOR UPDATE`, seq allocation). Explicit SQL keeps that order reviewable. Synchronous connections avoid async-driver subtleties inside long transactions. FastAPI runs the blocking work off the event loop with `run_in_threadpool`.
2. **Row-level security with `FORCE`, and a startup check.** Every table has a policy on `current_setting('offlinesync.project_id')`, set per transaction. `FORCE ROW LEVEL SECURITY` makes the policy apply to the table owner too, so one non-superuser role can own and use the database. The server refuses to start as a superuser or `BYPASSRLS` role unless explicitly overridden.
3. **Project configuration in TOML** (stdlib `tomllib`, no extra dependency), per project: auth, authorization, entities, limits. Development-only options (`dev` auth, `allow-all`) are refused unless `OFFLINESYNC_ENV=development`.
4. **Admin token stored as a SHA-256 digest**, not Argon2: the token is 256 random bits, so a slow hash adds no protection (changes the plan in 07-security).
5. **Admin-requested resync reuses `410 CURSOR_EXPIRED`**, answered once per scope, so existing SDKs need no new protocol message.
6. **JSON Schema validation** (`jsonschema`, MIT) of the full record after merging, configured per entity.
7. **Non-standard JSON (`NaN`, `Infinity`) is refused** at parse time (found by fuzzing).

## Consequences

- Throughput per scope is bounded by serialized commits (ADR-0005); to be benchmarked with realistic hardware before release.
- The in-process rate limiter is per replica.
- The conformance suite (`tests/protocol-conformance`) is the contract other server implementations are checked against.

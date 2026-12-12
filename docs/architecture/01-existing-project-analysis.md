# 01 — Existing Project Analysis

Inspection date: 2026-12-11.

## What exists

| Path        | Content                                                           |
| ----------- | ----------------------------------------------------------------- |
| `claude.md` | The master project prompt (product vision, rules, phases). 16 KB. |

There is no source code, no `package.json`, no `pyproject.toml`, no git history, no tests, no license file and no CI configuration. The folder is not a git repository.

## Consequences

- There is no prior work to preserve or migrate. Phase 1 creates the repository's documentation baseline.
- No conventions are inherited (formatting, package manager, Python tooling), so Phase 1 makes those choices explicitly in [03-repository-structure.md](03-repository-structure.md) and the ADRs.
- `claude.md` is kept as is. It is the project brief and the instructions for future coding sessions. Architecture decisions live in `docs/`, not in `claude.md`, so the brief and the design can evolve separately.
- The folder is not under version control. Initialising git (`git init`, first commit of these docs) is recommended before Phase 2 so every later change can be reviewed. This was not done automatically.

## Requirements extracted from the brief

The brief's requirements were consolidated into four groups, and every design document refers back to them.

| Group       | Key requirements                                                                                                                                                        |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Integrity   | No lost committed local operations; no duplicate logical effects; cursor never advances before local apply; correct restart recovery; no silent discard of user changes |
| Portability | Backend-independent protocol; storage-independent core; FastAPI/PostgreSQL are a reference, not a requirement                                                           |
| Security    | Server-side authorization; tenant isolation; no secrets in SDK bundles; auditability                                                                                    |
| Openness    | MIT; no paid features, managed cloud, or mandatory external service; self-hosted; no custom database                                                                    |

## Requirements that need interpretation

These points in the brief are ambiguous or in tension. The interpretation chosen is stated here and in [open-questions.md](open-questions.md).

1. **"Integrate into existing applications" vs. a reference server with its own schema.** The reference server stores synced data in a generic record table by default (JSONB). Developers whose data lives in their own tables need either the protocol implemented in their backend or a table-mapping store. Both are planned; the generic store ships first. → Open question Q1.
2. **Authorization granularity.** "Server must enforce data access permissions" can mean per-scope or per-row. Per-row filtering makes revocation (a record leaving a user's view) a hard problem. The MVP authorizes per scope and supports per-record _write_ checks. → Open question Q2.
3. **"Open the application without internet."** Caching the application shell (HTML/JS) is the job of a service worker or the native app bundle, not of a data-sync SDK. The SDK covers data. The examples will show a service worker for the web app shell. → documented in the quick start.
4. **Dashboard "configuration".** Entity and conflict configuration is defined in server code/config files (reviewable, versioned in git). The MVP dashboard shows it read-only. → Open question Q4.
5. **Attachments.** `POST /sync/attachments` is reserved in the protocol and returns `501 Not Implemented` until the attachments phase.

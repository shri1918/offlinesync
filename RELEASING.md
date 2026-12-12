# Releasing

All npm packages (`@offline-sync/*`) and the Python server (`offlinesync-server`) share one version. A release is a git tag; [`.github/workflows/release.yml`](.github/workflows/release.yml) verifies everything again and then publishes npm packages, the PyPI package, Docker images and the GitHub release.

## One-time setup

1. **npm**: create the free organization **`offline-sync`** on npmjs.com (the `@offlinesync` scope belongs to an unrelated project). Create an automation token with publish rights and store it as the repository secret `NPM_TOKEN`. After the first release you can switch to npm trusted publishing for this workflow and delete the token.
2. **PyPI**: on pypi.org, add a _pending trusted publisher_ for the project `offlinesync-server`: owner `shri1918`, repository `offlinesync`, workflow `release.yml`, environment `pypi`. No token is needed.
3. **GitHub**: create the environments `npm` and `pypi` (Settings → Environments), optionally with required reviewers so a tag alone cannot publish. Images go to GitHub Container Registry (`ghcr.io/shri1918/offlinesync-server`, `…/offlinesync-dashboard`) with the workflow's own token; make the packages public after the first push.
4. Enable private vulnerability reporting (Settings → Security).

## Each release

```sh
git checkout main && git pull
node scripts/version.mjs set 0.2.0
(cd server/python && uv lock)
# add a "## [0.2.0]" section at the top of CHANGELOG.md
pnpm check                              # and the e2e suites if the change touches them
git commit -am "Release 0.2.0"
git tag v0.2.0
git push origin main v0.2.0
```

The workflow refuses a tag whose version does not match every package or that has no CHANGELOG section. If a publish step fails half-way, fix the cause and re-run the failed job: pnpm skips npm versions that are already published.

## Before 1.0

Minor versions may change APIs and the protocol version; the CHANGELOG says what to do. The protocol version and the client schema-version checks (`min_client_schema_version`) let old clients be told to upgrade instead of failing.

# Publishing

How to ship a new release of each package in this repo. Current versions (2026-11-11, the
day this project renamed from **OpenJev** to **Umpirix** — see the README's
[Renamed from OpenJev](./README.md#renamed-from-openjev) section; none of the rows below
have ever actually been published, under either name):

| Package | Registry | Current version | Automation |
|---|---|---|---|
| `umpirix` (`sdk/js`, formerly `@openjev/sdk`) | npm | 0.6.1 | tag-triggered CI exists but is currently non-functional (see below) — publish manually |
| `umpirix-lite` (`sdk/js-lite`, formerly `@openjev/lite`) | npm | 0.2.1 | none — manual |
| `umpirix-ai-sdk` (`sdk/ai-sdk`, formerly `@openjev/ai-sdk`) | npm | 0.1.0 | none — manual |
| `umpirix-client` (`sdk/python`, formerly `openjev-client`; import `openjev`) | PyPI | 0.7.2 | tag-triggered CI (`sdk/python/.github/workflows/publish.yml`) |
| `umpirix-adapters` (`adapters/python`, formerly `openjev-adapters`) | PyPI | 0.2.2 | tag-triggered CI (`adapters/python/.github/workflows/publish.yml`) |
| `otsone` (`otsone/`) | PyPI | 0.3.0 | none — manual |

Verified: `uv build` + `uvx twine check dist/*` pass cleanly for both `umpirix-client`
(`sdk/python`) and `umpirix-adapters` (`adapters/python`) under their new names. For the
JavaScript side, under the new unscoped names: `sdk/js` — lint, typecheck, 197/197 tests,
build, `test:dist` and `check:package` (`npm run check`, which `prepublishOnly` also runs)
all pass, and `npm pack --dry-run` packs `umpirix` cleanly; `sdk/js-lite` builds and tests
clean; `sdk/ai-sdk` installs, typechecks, builds and passes its 14 tests against the local
`umpirix` package. No PyPI token (`~/.pypirc`, `UV_PUBLISH_TOKEN`) exists on this machine, so
the PyPI publish commands below have not been run — they're left exact for whoever holds the
real credentials. The npm side has no token problem (see the 2FA note below); the blocker
there is the owner's own browser confirmation, not a missing credential.

`sdk/js-lite`, `sdk/ai-sdk` and `otsone` have no publish workflow by design — this repo does
not add CI/CD automation (standing rule), so all three ship via a direct local command instead
of a GitHub Action.

## Packages with tag-triggered CI (`sdk/js`, `sdk/python`, `adapters/python`)

One command, from a clean `main` with the version already bumped in `package.json`/`pyproject.toml`
**and** a matching `## vX.Y.Z (YYYY-MM-DD)` heading as the top (non-"Unreleased") entry of that
package's `docs/changelog.md` (`sdk/js` also additionally needs `jsr.json` and `src/version.ts` in
sync — enforced by `node scripts/check-version.mjs`, which the workflow runs before anything else):

```sh
git tag vX.Y.Z   # e.g. v0.6.1 for a sdk/js patch
git push origin vX.Y.Z
```

Pushing the tag runs the full pipeline for real, unattended: build → `test:dist`/`check:package`
(or `uv build` + `check_distributions.py`, which rebuilds a wheel from the sdist and installs both
in isolated environments) → pack/validate the installable artifact → publish → create or update the
matching GitHub Release from the changelog entry. A `workflow_dispatch` run with `dry_run: true`
(js) or `target: dry-run`/`testpypi` (python) exercises the same pipeline without actually
publishing — use that to rehearse a release before tagging for real.

**npm, JavaScript SDKs — no org needed, the real blocker is per-publish 2FA:** `umpirix`,
`umpirix-lite` and `umpirix-ai-sdk` are all plain, **unscoped** package names (the project
dropped the `@umpirix` scope — no npm org to create, nothing to claim first; all three names
are confirmed free on npm as of this writing). That removes the old bootstrap problem, but a
new one replaced it: this npm account (`npm whoami` → `recoder.xyz`) now requires an interactive
browser 2FA confirmation on every `npm publish`, scoped or not, token or no token. That makes
`npm publish` an owner-only step — it cannot run unattended in a loop or from CI with a plain
`NPM_TOKEN`. The one command that publishes all three, in dependency order (`umpirix` must land
before `umpirix-ai-sdk`, which peer-depends on it), each prompting for 2FA in the browser:

```sh
! (cd sdk/js && npm publish) && (cd sdk/js-lite && npm publish) && (cd sdk/ai-sdk && npm publish)
```

Run that from the repo root. Each `npm publish` pauses for its own browser confirmation; approve
each before the next one starts.

- **npm `sdk/js` tag-triggered CI:** `sdk/js/.github/workflows/publish.yml` exists and gates on
  `github.repository == 'caelum0x/openjev'` — the **old** repo slug; this repo is now
  `caelum0x/umpirix`, so that guard will not match and the workflow will not run as pushed. Even
  if that were fixed, the account-wide 2FA-on-publish requirement above would still block a
  token-only CI run. Until both are addressed, the manual one-liner above is the real publish
  path for the JS SDKs — this is not CI/CD work to fix here (standing rule: this repo does not
  add CI/CD automation), it is a known gap to flag, not patch.
- **PyPI (`sdk/python`, `adapters/python`):** the workflow uses `pypa/gh-action-pypi-publish` with
  `id-token: write` and no token at all — pure OIDC Trusted Publishing. Before the first tag push,
  log into pypi.org, create the project (or use "pending publisher" for a project that doesn't
  exist yet) and add a Trusted Publisher: repo `caelum0x/umpirix`, workflow filename
  `publish.yml`, environment `pypi` (and separately `testpypi` for the `workflow_dispatch`
  dry-run path against `test.pypi.org`). Both `umpirix-adapters` and `umpirix-client` are
  **unclaimed on PyPI** (confirmed 404 on `pypi.org/pypi/<name>/json` as of 2026-11-11, and no
  git tag or GitHub Release has ever been pushed in this repo) — neither has ever actually been
  published; the version numbers in the table above only reflect what's set in each package's
  local `pyproject.toml`. Both need "pending publisher" bootstrap (the project doesn't exist yet,
  so Trusted Publishing must be configured via PyPI's pending-publisher flow before the first
  real tag push).
  **No PyPI API token exists on this machine** (no `~/.pypirc`, no `UV_PUBLISH_TOKEN` env var) —
  it was removed per the owner's note, so this whole PyPI path is owner-gated until a token (or
  the Trusted Publishing bootstrap above) is back in place.

## Packages without CI (`sdk/js-lite`, `sdk/ai-sdk`, `otsone`) — manual one-liner

No workflow exists for these three; the npm two (`umpirix-lite`, `umpirix-ai-sdk`) are covered
by the single combined command in the npm/2FA note above, alongside `umpirix` itself. `otsone`
ships separately, to PyPI, by whoever holds the real registry credentials:

```sh
# otsone — from otsone/, after bumping pyproject.toml's version (see docs/changelog.md for the format)
cd otsone && uv build && uv publish
```

`npm publish`/`uv publish` both need the owner logged in (`npm login` plus the per-publish
browser 2FA confirmation noted above; a PyPI API token via `UV_PUBLISH_TOKEN` or `~/.pypirc`
for `uv publish`) — that login/2FA/token step is the only owner-gated part; everything else
(install, build, local test run) needs no credentials and can be verified ahead of time.

## Verifying a build before any of the above (no credentials needed)

```sh
# npm packages — dry-run pack shows exactly what would ship, writes nothing to a registry
cd sdk/js && npm run build && npm pack --dry-run
cd sdk/js-lite && npm run build && npm pack --dry-run
cd sdk/ai-sdk && npm install && npm run build && npm pack --dry-run

# python packages — build real wheel + sdist locally, then lint their metadata
cd sdk/python && uv build && uvx twine check dist/*
cd adapters/python && uv build && uvx twine check dist/*
cd otsone && uv build && uvx twine check dist/*
```

`uvx twine check` runs `twine` from PyPI's own cache without installing it into any project venv —
no credentials needed, it only validates the built artifacts' metadata/README rendering.

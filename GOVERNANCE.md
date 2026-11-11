# Governance

Umpirix is a BDFL-style open-source project: a benevolent-dictator maintainer makes the
final call, informed by public discussion, so decisions stay fast and accountable instead
of stalling on consensus.

## Roles

- **Maintainer** — currently [@caelum0x](https://github.com/caelum0x), the project's
  founder. Has final say on design direction, releases, and who else becomes a
  maintainer or gets write access. Reviews and merges pull requests, triages issues,
  and is responsible for security response (see [SECURITY.md](./SECURITY.md)).
- **Contributors** — anyone who opens an issue, a pull request, or participates in
  [Discussions](https://github.com/caelum0x/umpirix/discussions). No application or
  approval is needed to contribute; see [CONTRIBUTING.md](./CONTRIBUTING.md).
- **Additional maintainers** may be added as the project and its contributor base grow.
  There is no fixed process for this yet — it will be announced in a Discussion when it
  happens, and this file will be updated to describe it.

## How decisions are made

- Small fixes and additive changes: reviewed and merged directly by the maintainer, no
  separate proposal needed.
- Larger or breaking changes (new wire-protocol behaviour, a dependency with a
  restrictive license, a licensing change, dropping a supported SDK): open an issue or
  Discussion first to agree on the approach before sending a pull request, per
  [CONTRIBUTING.md](./CONTRIBUTING.md#before-you-start).
- Disagreements are resolved by the maintainer's judgment call, aiming to explain the
  reasoning in the issue or PR rather than deciding silently.

## Scope

This file governs the whole monorepo: the API server/console, `engine/`, `otsone/`, the
SDKs under `sdk/` and `adapters/`, and `skills/` — regardless of which of those
directories' own license (Apache-2.0 or MIT; see [NOTICE](./NOTICE)) a given change
touches. Licensing of code is independent from governance of the project.

## Changing this document

Maintainers may update this file as the project's contributor base grows; substantive
changes (adding/removing a maintainer role, changing how decisions are made) are
announced in a GitHub Discussion.

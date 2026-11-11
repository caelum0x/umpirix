# Changelog

## v0.6.1 (2026-11-11)

### Bug fixes

- the API key is now optional: `new OpenJevClient()` no longer throws when no key is configured,
  and requests are then sent without an `Authorization` header, which is what a self-hosted server
  without keys expects

## v0.6.0 (2026-09-15)

### Breaking changes

- accept `Score.criteria` as an ordered sequence instead of a dictionary keyed by integers

## v0.5.7 (2026-09-11)

This is the initial public release. This SDK is a rebranded fork of the official TypeSafe JavaScript and TypeScript SDK.

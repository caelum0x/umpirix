# Changelog

## v0.2.1 (2026-11-11)

### Bug fixes

- the API key is now optional: `new OpenJevClient()` no longer throws `No API key provided` when
  no key is configured, and requests are then sent without an `Authorization` header, which is
  what a self-hosted server without keys expects. A key that is present still gets the
  unknown-prefix warning.

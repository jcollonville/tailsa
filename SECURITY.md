# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private
vulnerability reporting on this repository (Security → Report a vulnerability).
You should get an answer within a week. Fixes are released as a new version and
credited in the changelog unless you prefer otherwise.

## Supported versions

Only the latest release of `tailsa-server` and the `ghcr.io/jcollonville/tailsa-server`
image receive security fixes.

## Scope

In scope: the `tailsa-server` server, the `tailsa-web` image, its Docker image, and the library crates in
`crates/`. Out of scope: Tesla's own services, and deployments that expose the
logger without TLS or with `TRUSTED_PROXIES` set to networks that are not under
the operator's control.

## What the logger protects

* Fleet OAuth tokens and authenticator secrets are encrypted at rest (AES-256-GCM).
  The key is `TESLA_TOKEN_ENCRYPTION_KEY`, or `secret.key` generated in the data
  volume on first start.
* Passwords are hashed with Argon2id. Sessions, API tokens and recovery codes are
  stored as SHA-256 hashes only.
* `X-Forwarded-For` and `X-Forwarded-Proto` are believed only from `TRUSTED_PROXIES`.

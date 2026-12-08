# `web.lock` in tesla-rs

Since the front is deployed on its own (see README), tesla-rs `web.lock` is only the
**reference of the Tailsa build tested together with the logger** (grouped releases). Nothing
reads it to deploy: the deploy compose pins `TAILSA_WEB_IMAGE` itself.

For every `ghcr.io/jcollonville/tailsa-web` image published from `main`, the `weblock` job of
`.github/workflows/publish.yml` opens (or updates) **one** pull request in
`jcollonville/tesla-rs`, branch `tailsa-web/web-lock`, that records the new digest in `web.lock`.
It is **never** merged automatically: tesla-rs CI checks the pin exists, and Jean merges it.

## Required secret (created and stored by Jean only)

- Name: `TESLA_RS_WEBLOCK_TOKEN`, an Actions secret of the `jcollonville/tailsa-app` repository.
- Type: **fine-grained** personal access token.
  - Resource owner: `jcollonville`.
  - Repository access: “Only select repositories” → `jcollonville/tesla-rs` only.
  - Repository permissions: **Contents: Read and write**, **Pull requests: Read and write**
    (Metadata: Read, added automatically). No other permission, no account permission.
  - Expiration: short (90 days recommended), to renew.
- Without this secret, the job only writes the digest in the run summary.

## GHCR package visibility

The `tailsa-web` package must be **public** (the repository is public and the image holds only the
static build), so the deploy host and tesla-rs CI pull it without credentials.

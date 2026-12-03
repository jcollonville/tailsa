# Updating `web.lock` in tesla-rs

For every `ghcr.io/jcollonville/tailsa-web` image published from `main`, the `weblock` job of
`.github/workflows/publish.yml` opens (or updates) **one** pull request in
`jcollonville/tesla-rs`, branch `tailsa-web/web-lock`, that pins the new digest in `web.lock`.
It is **never** merged automatically: tesla-rs CI runs on it, and Jean merges it.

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

The tesla-rs server image build pulls `tailsa-web` with tesla-rs's `GITHUB_TOKEN`. In the
*Package settings* of `tailsa-web`, either:
- **Public** (the tailsa-app repository is public, and the image only holds static files); or
- private, adding `jcollonville/tesla-rs` with the **Read** role in *Manage Actions access*.

# Car Render Placeholder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve an embedded generic car silhouette PNG from `car.png` when no Tesla render is available, and always set summary `image_url`.

**Architecture:** Embed `server/assets/car-placeholder.png`. Both car.png handlers fall back to those bytes on missing Spec / failed fetch / disabled renders. Summary builds `image_url` even without a Spec.

**Tech Stack:** Rust (`tailsa-server`), existing `png` crate for tests, Axum routes in `server/src/http/render.rs` and summary in `contract.rs`.

## Global Constraints

- One generic silhouette (not per-model).
- Visible vehicle never 404s for “missing picture”; inaccessible vehicle still 404.
- `car_render` flag meaning unchanged (official Tesla render only).
- Keep placeholder PNG small.

---

## File map

| File | Role |
| --- | --- |
| `server/assets/car-placeholder.png` | Embedded silhouette |
| `server/src/http/render.rs` | Fallback bytes + route behaviour + tests |
| `server/src/http/contract.rs` | Always set `image_url` |
| `server/src/http/api.rs` | OpenAPI wording if it claims 404 for missing picture |
| `server/src/http/car.rs` | Module docs (no drawn silhouette → placeholder PNG) |

---

### Task 1: Placeholder asset + route fallback

**Files:** `server/assets/car-placeholder.png`, `server/src/http/render.rs`

- [x] Add failing tests: renders disabled / no Spec → 200 PNG placeholder; official cache hit unchanged; inaccessible → 404
- [x] Generate/embed small transparent silhouette PNG
- [x] Fall back in `car_png` and `api_car_png`
- [x] Run `cargo test -p tailsa-server render::`

### Task 2: Always set `image_url`

**Files:** `server/src/http/contract.rs`, related tests

- [x] Add/adjust test: vehicle without Spec → non-null `image_url` with `?v=placeholder` (or equivalent)
- [x] Set `image_url` for every visible vehicle
- [x] Update OpenAPI/docs comments that say missing picture → 404
- [x] Run targeted tests

### Task 3: Verify

- [x] `cargo test -p tailsa-server` for render + contract/summary paths
- [ ] Manual: with `CAR_RENDERS_ENABLED=false`, overview shows silhouette

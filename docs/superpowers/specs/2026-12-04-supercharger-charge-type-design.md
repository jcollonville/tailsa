# Supercharger charge type from telemetry

## Goal

Record Tesla’s fast-charger type on each charge so Superchargers are distinguishable from other DC sessions (CCS Combo, CHAdeMO, etc.). No UI polish, no stats/filters, no V2/V3/V4 inference.

## Context

- `charges.charger_type` already exists and is exposed on charge APIs.
- Fleet polling already maps `charge_state.fast_charger_type` into `Observation.fast_charger_type` (sanitized) and persists it on open/close.
- The charge list UI already shows `charger_type` next to the DC chip.
- Fleet Telemetry exposes `FastChargerType` (enum: Supercharger, CHAdeMO, GB, Combo, …) but the logger neither subscribes to it nor applies it, so telemetry-driven DC charges often end with `is_dc = true` and `charger_type` null.

## Approach

Subscribe to and apply `FastChargerType` in the telemetry path so it uses the same `charger_type` pipeline as polling.

Out of scope: backfill of old charges, generation heuristics, `fast_charger_brand`, UI label remapping, energy-share stats.

## Design

### Telemetry subscription

Add `FastChargerType` to `telemetry::subscription` with the same pacing as other charge cable/state fields (`interval_seconds: 60`, `resend_interval_seconds: Some(900)`). No `minimum_delta` (enum).

### Observation mapping

In `apply_field` for `Field::FastChargerType`:

- Map known enum values to stable strings aligned with polling / TeslaMate-style labels:
  - `FastChargerSupercharger` → `Supercharger`
  - `FastChargerCHAdeMO` → `CHAdeMO`
  - `FastChargerGB` → `GB`
  - `FastChargerACSingleWireCAN` → `ACSingleWireCAN`
  - `FastChargerCombo` → `Combo`
  - `FastChargerMCSingleWireCAN` → `MCSingleWireCAN`
  - `FastChargerOther` → `Other`
- Drop `Unknown` / `SNA` (store nothing).
- Accept a non-empty string payload the same way other enum fields do, then pass through `sanitize_charger_type`.

Set `obs.fast_charger_type` only when a label survives sanitization.

### Persistence (unchanged)

- Open charge binds `obs.fast_charger_type`.
- Close summary takes the first sanitized sample type; SQL `COALESCE` keeps an existing real type and ignores placeholders.
- No schema migration.

### Edge cases

| Case | Behaviour |
| --- | --- |
| AC / no fast charger | `charger_type` stays null; UI still falls back to `AC` when `is_dc === false` |
| Type arrives mid-session | Later sample fills type if still null at close |
| Placeholder already stored | Existing sanitize / COALESCE rules clear or ignore it |
| Telemetry config push failure | Existing retry/skip; no special path |

### Tests

- Enum → label mapping (including Unknown/SNA → none).
- Telemetry payload with `FastChargerType` sets `obs.fast_charger_type`.
- Existing charge-summary path: DC session with type → `summary.charger_type` (extend or reuse current state tests).

## Success criteria

New telemetry DC sessions at a Tesla Supercharger store `charger_type = "Supercharger"`; other DC types store their Tesla label (`Combo`, etc.). Polling behaviour remains unchanged.

# Supercharger Charge Type Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fill `charges.charger_type` from Fleet Telemetry `FastChargerType` so Superchargers are stored as `Supercharger` (vs `Combo`, etc.).

**Architecture:** Subscribe to `FastChargerType`, map the enum onto `Observation.fast_charger_type` with the same sanitized strings as Fleet polling, and leave open/close persistence unchanged.

**Tech Stack:** Rust (`server/src/telemetry.rs`), `tesla_fleet_telemetry` proto (`FastCharger` / `DatumValue::FastCharger`), existing `sanitize_charger_type` in `state.rs`.

## Global Constraints

- No UI changes, stats, brand field, V2/V3/V4 heuristics, or schema migration.
- Labels: `Supercharger`, `CHAdeMO`, `GB`, `ACSingleWireCAN`, `Combo`, `MCSingleWireCAN`, `Other`; drop Unknown/SNA.
- Always prefix shell commands with `rtk` (e.g. `rtk cargo test`).
- Code and comments in English; commit messages match recent repo style (short, French OK when that is the local convention).

---

## File map

| File | Role |
| --- | --- |
| `server/src/telemetry.rs` | Subscription, `apply_field`, `fast_charger_label`, unit tests |
| `server/src/state.rs` | Already has `sanitize_charger_type` + charge summary tests — do not change unless a compile fix is required |
| Spec | `docs/superpowers/specs/2026-12-04-supercharger-charge-type-design.md` |

---

### Task 1: Map `FastChargerType` onto observations

**Files:**
- Modify: `server/src/telemetry.rs` (imports, `apply_field`, new `fast_charger_label`, tests)
- Test: `server/src/telemetry.rs` (`#[cfg(test)] mod tests`)

**Interfaces:**
- Consumes: `DatumValue::FastCharger(TypedEnum<FastCharger>)`, `Field::FastChargerType`, `crate::state::sanitize_charger_type`
- Produces: `fn fast_charger_label(value: &DatumValue) -> Option<String>`; sets `obs.fast_charger_type`

- [ ] **Step 1: Write the failing tests**

Near the other charge telemetry tests in `server/src/telemetry.rs` (after `charger_power_tells_ac_from_dc` is fine), add:

```rust
    #[test]
    fn fast_charger_type_maps_supercharger_and_drops_sna() {
        use super::{DecodedDatum, fold_datums};
        use tesla_fleet_telemetry::proto::vehicle_data::{FastCharger, Field};
        use tesla_fleet_telemetry::{DatumValue, FieldKey, TypedEnum};

        let mut obs = Observation::at(Utc::now(), Presence::Online);
        fold_datums(
            &mut obs,
            &[DecodedDatum {
                field: FieldKey::Known(Field::FastChargerType),
                value: DatumValue::FastCharger(TypedEnum::Known(FastCharger::Supercharger)),
            }],
            true,
        );
        assert_eq!(obs.fast_charger_type.as_deref(), Some("Supercharger"));

        fold_datums(
            &mut obs,
            &[DecodedDatum {
                field: FieldKey::Known(Field::FastChargerType),
                value: DatumValue::FastCharger(TypedEnum::Known(FastCharger::Combo)),
            }],
            true,
        );
        assert_eq!(obs.fast_charger_type.as_deref(), Some("Combo"));

        fold_datums(
            &mut obs,
            &[DecodedDatum {
                field: FieldKey::Known(Field::FastChargerType),
                value: DatumValue::FastCharger(TypedEnum::Known(FastCharger::Sna)),
            }],
            true,
        );
        // SNA means "signal not available"; keep the last real type rather than
        // clearing it with a placeholder.
        assert_eq!(obs.fast_charger_type.as_deref(), Some("Combo"));
    }

    #[test]
    fn fast_charger_label_covers_known_types() {
        use super::fast_charger_label;
        use tesla_fleet_telemetry::proto::vehicle_data::FastCharger;
        use tesla_fleet_telemetry::{DatumValue, TypedEnum};

        let cases = [
            (FastCharger::Supercharger, Some("Supercharger")),
            (FastCharger::ChAdeMo, Some("CHAdeMO")),
            (FastCharger::Gb, Some("GB")),
            (FastCharger::AcSingleWireCan, Some("ACSingleWireCAN")),
            (FastCharger::Combo, Some("Combo")),
            (FastCharger::McSingleWireCan, Some("MCSingleWireCAN")),
            (FastCharger::Other, Some("Other")),
            (FastCharger::Unknown, None),
            (FastCharger::Sna, None),
        ];
        for (kind, expected) in cases {
            let value = DatumValue::FastCharger(TypedEnum::Known(kind));
            assert_eq!(
                fast_charger_label(&value).as_deref(),
                expected,
                "{kind:?}"
            );
        }
        assert_eq!(
            fast_charger_label(&DatumValue::String("  Supercharger  ".into())).as_deref(),
            Some("Supercharger")
        );
        assert_eq!(
            fast_charger_label(&DatumValue::String("<invalid>".into())),
            None
        );
    }
```

**Note:** Prost-generated enum variant names may differ (`ChAdeMo` vs `ChaDeMo`, `AcSingleWireCan`, etc.). After writing the test, run `rtk cargo test -p tesla-logger --lib telemetry::tests::fast_charger_label` once; if compile fails on variant names, open `crates/tesla-fleet-telemetry` generated/proto rust and match the exact identifiers (or `rg "FastCharger" target/...` / the `vehicle_data` module). Adjust the match arms to the real names while keeping the **string labels** exactly as listed above.

- [ ] **Step 2: Run tests to verify they fail**

```bash
rtk cargo test -p tesla-logger --lib telemetry::tests::fast_charger_type_maps_supercharger -- --nocapture
rtk cargo test -p tesla-logger --lib telemetry::tests::fast_charger_label_covers_known_types -- --nocapture
```

Expected: compile error (`fast_charger_label` not found / `FastChargerType` not handled) or FAIL asserting `fast_charger_type`.

- [ ] **Step 3: Implement mapping**

1. Extend imports at the top of `server/src/telemetry.rs`:

```rust
use tesla_fleet_telemetry::proto::vehicle_data::{
    CableType, ChargePortLatchValue, ChargingState, DetailedChargeStateValue, DistanceUnit,
    FastCharger, Field, HvacPowerState, ScheduledChargingModeValue, ShiftState, WindowState,
};
```

2. Import sanitizer next to other `state` imports:

```rust
use crate::state::{Observation, Presence, refresh_plugged_in, sanitize_charger_type};
```

(If `Observation` / `Presence` are only used via other paths today, only add `sanitize_charger_type` to the existing `use crate::state::{...}` line.)

3. In `apply_field`, after the `ChargingCableType` arm, add:

```rust
        Field::FastChargerType => {
            if let Some(label) = fast_charger_label(value) {
                obs.fast_charger_type = Some(label);
            }
        }
```

4. Add `fast_charger_label` next to `cable_label`:

```rust
fn fast_charger_label(value: &DatumValue) -> Option<String> {
    let raw = match value {
        DatumValue::FastCharger(TypedEnum::Known(kind)) => match kind {
            FastCharger::Supercharger => Some("Supercharger"),
            FastCharger::ChAdeMo => Some("CHAdeMO"),
            FastCharger::Gb => Some("GB"),
            FastCharger::AcSingleWireCan => Some("ACSingleWireCAN"),
            FastCharger::Combo => Some("Combo"),
            FastCharger::McSingleWireCan => Some("MCSingleWireCAN"),
            FastCharger::Other => Some("Other"),
            FastCharger::Unknown | FastCharger::Sna => None,
        },
        DatumValue::String(text) if !text.trim().is_empty() => Some(text.trim()),
        _ => None,
    }?;
    sanitize_charger_type(Some(raw))
}
```

Fix variant names to match the crate if the compiler complains. For SNA/Unknown mid-session: do **not** clear `obs.fast_charger_type` (only set when `Some(label)`).

- [ ] **Step 4: Run tests to verify they pass**

```bash
rtk cargo test -p tesla-logger --lib telemetry::tests::fast_charger_type_maps_supercharger -- --nocapture
rtk cargo test -p tesla-logger --lib telemetry::tests::fast_charger_label_covers_known_types -- --nocapture
rtk cargo test -p tesla-logger --lib state::tests::dc_charge_records_the_peak_power -- --nocapture
```

Expected: all PASS. The state test confirms the existing summary path still stores `Combo` when samples carry `fast_charger_type`.

- [ ] **Step 5: Commit**

```bash
rtk git add server/src/telemetry.rs
rtk git commit -m "$(cat <<'EOF'
Télémétrie : mapper FastChargerType vers charger_type.

EOF
)"
```

---

### Task 2: Subscribe to `FastChargerType`

**Files:**
- Modify: `server/src/telemetry.rs` (`subscription`, existing subscription test)

**Interfaces:**
- Consumes: Task 1 mapping (cars must send the field for observations to fill)
- Produces: telemetry config field `"FastChargerType"` with `pace(60, None, Some(900))`

- [ ] **Step 1: Extend the subscription test (fail first)**

In `telemetry_subscription_includes_charge_gear_and_location_deltas`, after the `ChargingCableType`-adjacent assertions (or near other charge fields), add:

```rust
        assert!(fields.contains_key("FastChargerType"));
        assert_eq!(fields["FastChargerType"].interval_seconds, 60);
        assert_eq!(fields["FastChargerType"].minimum_delta, None);
        assert_eq!(fields["FastChargerType"].resend_interval_seconds, Some(900));
```

- [ ] **Step 2: Run test to verify it fails**

```bash
rtk cargo test -p tesla-logger --lib telemetry::tests::telemetry_subscription_includes_charge_gear_and_location_deltas -- --nocapture
```

Expected: FAIL — key `FastChargerType` missing / panic on index.

- [ ] **Step 3: Add the field to `subscription`**

In `subscription`, next to `ChargingCableType`:

```rust
        .field_with("ChargingCableType", pace(60, None, Some(900)))
        .field_with("FastChargerType", pace(60, None, Some(900)))
```

- [ ] **Step 4: Run tests to verify they pass**

```bash
rtk cargo test -p tesla-logger --lib telemetry::tests::telemetry_subscription_includes_charge_gear_and_location_deltas -- --nocapture
rtk cargo test -p tesla-logger --lib telemetry::tests::fast_charger -- --nocapture
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
rtk git add server/src/telemetry.rs
rtk git commit -m "$(cat <<'EOF'
Télémétrie : s'abonner à FastChargerType.

EOF
)"
```

---

## Spec coverage (self-review)

| Spec item | Task |
| --- | --- |
| Subscribe `FastChargerType` pace 60 / resend 900 | Task 2 |
| Map enum → stable labels; drop Unknown/SNA | Task 1 |
| Pass through `sanitize_charger_type` | Task 1 |
| Persistence unchanged / no migration | N/A (reuse) |
| Tests: mapping, payload → obs, summary path | Task 1 (+ existing `dc_charge_records_the_peak_power`) |
| No UI / stats / generation / brand | Global constraints |

No placeholders left; label strings match the design doc.

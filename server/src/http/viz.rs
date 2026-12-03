// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Mini-map model for the JSON API.
//!
//! The overview mini-map is drawn from the archive's own positions with a local
//! equirectangular projection: screen units only, latitude and longitude never
//! leave `Frame`.

use std::fmt::Write as _;

use serde::Serialize;

/// A stream fix this close to another point covers it on the map and charts.
const STREAM_COVER_SECS: i64 = 15;

/// Which points of a drive to draw, given each point's time and whether it
/// came from the Owner stream. Input is ordered by time.
///
/// The logger no longer records the stream, but older drives still hold
/// its `source = 'stream'` rows. The stream sent about one fix per second;
/// telemetry and polling are sparser and sampled on another clock, so
/// interleaving them zigzags between two tracks. Where the stream covers a span only its fixes are kept; elsewhere
/// every point is kept, so a telemetry-only stretch still draws.
pub(crate) fn one_source_mask(points: &[(chrono::DateTime<chrono::Utc>, bool)]) -> Vec<bool> {
    let stream: Vec<i64> = points
        .iter()
        .filter(|(_, is_stream)| *is_stream)
        .map(|(at, _)| at.timestamp_millis())
        .collect();
    let cover = STREAM_COVER_SECS.saturating_mul(1_000);
    points
        .iter()
        .map(|(at, is_stream)| {
            if *is_stream {
                return true;
            }
            let ms = at.timestamp_millis();
            let next = stream.partition_point(|stamp| *stamp < ms);
            let near = |index: usize| {
                stream
                    .get(index)
                    .is_some_and(|stamp| stamp.abs_diff(ms) <= cover.unsigned_abs())
            };
            !(near(next) || next.checked_sub(1).is_some_and(near))
        })
        .collect()
}

/// Metres per degree of latitude.
const M_PER_DEG: f64 = 111_320.0;

/// Flat projection around a reference latitude, in metres.
#[derive(Clone, Copy)]
pub(crate) struct Projection {
    lat0: f64,
    lon0: f64,
    cos: f64,
}

impl Projection {
    pub(crate) fn around(lat: f64, lon: f64) -> Self {
        Self {
            lat0: lat,
            lon0: lon,
            cos: lat.to_radians().cos().max(0.01),
        }
    }

    /// East and north offsets in metres.
    pub(crate) fn metres(&self, lat: f64, lon: f64) -> (f64, f64) {
        (
            (lon - self.lon0) * M_PER_DEG * self.cos,
            (lat - self.lat0) * M_PER_DEG,
        )
    }
}

/// Screen transform from projected metres into a `width` × `height` box.
#[derive(Clone, Copy)]
pub(crate) struct Frame {
    projection: Projection,
    scale: f64,
    cx: f64,
    cy: f64,
    mx: f64,
    my: f64,
}

impl Frame {
    /// Centres the box on one point, `half_height_m` metres above and below it.
    pub(crate) fn centred(lat: f64, lon: f64, width: f64, height: f64, half_height_m: f64) -> Self {
        Self {
            projection: Projection::around(lat, lon),
            scale: height / 2.0 / half_height_m,
            cx: width / 2.0,
            cy: height / 2.0,
            mx: 0.0,
            my: 0.0,
        }
    }

    pub(crate) fn point(&self, lat: f64, lon: f64) -> (f64, f64) {
        let (x, y) = self.projection.metres(lat, lon);
        (
            self.cx + (x - self.mx) * self.scale,
            self.cy - (y - self.my) * self.scale,
        )
    }

    /// Screen units per metre.
    pub(crate) fn scale(&self) -> f64 {
        self.scale
    }
}

fn path_of(points: impl Iterator<Item = (f64, f64)>) -> String {
    let mut path = String::new();
    for (index, (x, y)) in points.enumerate() {
        let command = if index == 0 { 'M' } else { 'L' };
        let _ = write!(path, "{command}{x:.1} {y:.1}");
    }
    path
}

/// Round scale-bar length in metres that fits about a fifth of the width.
fn scale_bar(frame: &Frame, width: f64) -> (f64, String) {
    let target = width / 5.0 / frame.scale();
    let steps = [
        50.0, 100.0, 200.0, 250.0, 500.0, 1_000.0, 2_000.0, 5_000.0, 10_000.0, 20_000.0, 50_000.0,
        100_000.0,
    ];
    let metres = steps
        .iter()
        .copied()
        .rev()
        .find(|step| *step <= target)
        .unwrap_or(50.0);
    let label = if metres >= 1_000.0 {
        format!("{}\u{202f}km", metres / 1_000.0)
    } else {
        format!("{metres}\u{202f}m")
    };
    (metres * frame.scale(), label)
}

const MINI_W: f64 = 360.0;
const MINI_H: f64 = 220.0;

/// What the overview mini-map knows about the car.
pub(crate) struct MiniMap<'a> {
    pub lat: f64,
    pub lon: f64,
    pub heading: Option<f64>,
    pub moving: bool,
    pub tracks: &'a [Vec<(f64, f64)>],
    pub label: &'a str,
}

/// Projected mini-map. Screen units only: latitude and longitude never leave `Frame`.
#[derive(Clone, Debug, Serialize, utoipa::ToSchema)]
pub(crate) struct MiniMapModel {
    pub label: String,
    pub moving: bool,
    pub empty: bool,
    pub width: f64,
    pub height: f64,
    pub roads: Vec<String>,
    pub heading: Option<f64>,
    pub scale_width: f64,
    pub scale_label: String,
}

impl Default for MiniMapModel {
    fn default() -> Self {
        mini_map_empty_model()
    }
}

pub(crate) fn mini_map_model(map: &MiniMap<'_>) -> MiniMapModel {
    let frame = Frame::centred(map.lat, map.lon, MINI_W, MINI_H, 1_100.0);
    let mut roads = Vec::new();
    for track in map.tracks {
        if track.len() < 2 {
            continue;
        }
        roads.push(path_of(
            track.iter().map(|(lat, lon)| frame.point(*lat, *lon)),
        ));
    }
    let (bar, label) = scale_bar(&frame, MINI_W);
    MiniMapModel {
        label: format!("Position : {}", map.label),
        moving: map.moving,
        empty: false,
        width: MINI_W,
        height: MINI_H,
        roads,
        heading: map.heading,
        scale_width: bar,
        scale_label: label,
    }
}

pub(crate) fn mini_map_empty_model() -> MiniMapModel {
    MiniMapModel {
        label: "Position inconnue".to_owned(),
        moving: false,
        empty: true,
        width: MINI_W,
        height: MINI_H,
        roads: Vec::new(),
        heading: None,
        scale_width: 0.0,
        scale_label: String::new(),
    }
}

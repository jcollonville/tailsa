// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Local SRTM-style HGT terrain tiles, used when the car does not report altitude.
//!
//! Tiles live under `TESLA_DEM_DIR` (default `data/dem`) as `{N49}/{N49E002}.hgt`.
//! They are never downloaded while the logger is serving traffic. `fetch-dem`
//! is the only command that talks to the public AWS Terrain Tiles bucket.

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use flate2::read::GzDecoder;

use crate::error::AppError;

/// Public, anonymous source of gzip-compressed 1° HGT tiles (Tilezen/Mapzen
/// Terrain Tiles on AWS Open Data). Verified on 2026-12-01: HTTP 200, no login.
pub const DEFAULT_BASE_URL: &str = "https://s3.amazonaws.com/elevation-tiles-prod/skadi";

/// Default directory, relative to the process working directory.
pub const DEFAULT_DIR: &str = "data/dem";

const SRTM1: usize = 3601;
const SRTM3: usize = 1201;
const VOID: i16 = -32768;
const MAX_CACHED: usize = 8;
const MAX_GZ_BYTES: u64 = 20 * 1024 * 1024;
const SRTM1_BYTES: u64 = 3601 * 3601 * 2;
const SRTM3_BYTES: u64 = 1201 * 1201 * 2;

/// A 1° cell named like `N49E002`. Built only from bounded integers.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct TileId {
    lat_deg: i16,
    lon_deg: i16,
}

impl TileId {
    /// Floor of a WGS84 coordinate, or `None` when it is not a finite in-range fix.
    pub fn from_coord(lat: f64, lon: f64) -> Option<Self> {
        if !lat.is_finite() || !lon.is_finite() {
            return None;
        }
        if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
            return None;
        }
        // After the range check, floor(lat) is in -90..=89 (90 is capped)
        // and floor(lon) is in -180..=179 (180 wraps to -180).
        #[expect(
            clippy::cast_possible_truncation,
            reason = "WGS84 degrees already bounded"
        )]
        let lat_deg = if lat >= 90.0 { 89 } else { lat.floor() as i16 };
        #[expect(
            clippy::cast_possible_truncation,
            reason = "WGS84 degrees already bounded"
        )]
        let lon_deg = if lon >= 180.0 {
            -180
        } else {
            lon.floor() as i16
        };
        Self::from_degrees(lat_deg, lon_deg)
    }

    pub(crate) fn from_degrees(lat_deg: i16, lon_deg: i16) -> Option<Self> {
        if !(-90..=89).contains(&lat_deg) || !(-180..=179).contains(&lon_deg) {
            return None;
        }
        Some(Self { lat_deg, lon_deg })
    }

    /// Strict `N49E002` / `S01W120` parse. Reconstructs the id from integers.
    pub fn parse(name: &str) -> Option<Self> {
        let bytes = name.as_bytes();
        if bytes.len() != 7 {
            return None;
        }
        let ns = *bytes.first()?;
        let ew = *bytes.get(3)?;
        let lat = parse_digits(bytes.get(1..3)?)?.cast_signed();
        let lon = parse_digits(bytes.get(4..7)?)?.cast_signed();
        let lat_deg = match ns {
            b'N' => lat,
            b'S' => -lat,
            _ => return None,
        };
        let lon_deg = match ew {
            b'E' => lon,
            b'W' => -lon,
            _ => return None,
        };
        // Reject N00 or E000 written as S00 / W000? N00 is valid (0..=1).
        // S00 would be lat_deg 0 with a south letter — not produced by `name()`.
        if (ns == b'S' && lat_deg == 0) || (ew == b'W' && lon_deg == 0) {
            return None;
        }
        Self::from_degrees(lat_deg, lon_deg)
    }

    /// `N49E002`.
    pub fn name(self) -> String {
        format!(
            "{}{:02}{}{:03}",
            if self.lat_deg >= 0 { 'N' } else { 'S' },
            self.lat_deg.unsigned_abs(),
            if self.lon_deg >= 0 { 'E' } else { 'W' },
            self.lon_deg.unsigned_abs()
        )
    }

    /// Latitude band directory, `N49`.
    pub fn band(self) -> String {
        format!(
            "{}{:02}",
            if self.lat_deg >= 0 { 'N' } else { 'S' },
            self.lat_deg.unsigned_abs()
        )
    }

    fn sw_lat(self) -> f64 {
        f64::from(self.lat_deg)
    }

    fn sw_lon(self) -> f64 {
        f64::from(self.lon_deg)
    }
}

fn is_integer_deg(value: f64) -> bool {
    value.is_finite() && (value - value.round()).abs() <= 1e-9
}

fn parse_digits(bytes: &[u8]) -> Option<u16> {
    let mut value = 0u16;
    for byte in bytes {
        if !byte.is_ascii_digit() {
            return None;
        }
        value = value
            .saturating_mul(10)
            .saturating_add(u16::from(byte - b'0'));
    }
    Some(value)
}

/// One decompressed HGT grid.
struct Tile {
    size: usize,
    samples: Vec<i16>,
}

impl Tile {
    fn from_bytes(bytes: &[u8]) -> Result<Self, AppError> {
        let size = match bytes.len() {
            n if n == SRTM1 * SRTM1 * 2 => SRTM1,
            n if n == SRTM3 * SRTM3 * 2 => SRTM3,
            _ => {
                return Err(AppError::message(
                    "DEM tile rejected: decompressed size is not 1201² or 3601² × 2 bytes",
                ));
            }
        };
        let mut samples = Vec::with_capacity(size * size);
        for chunk in bytes.as_chunks::<2>().0 {
            samples.push(i16::from_be_bytes(*chunk));
        }
        Ok(Self { size, samples })
    }

    fn sample(&self, row: usize, col: usize) -> Option<f64> {
        let value = *self
            .samples
            .get(row.saturating_mul(self.size).saturating_add(col))?;
        if value == VOID {
            None
        } else {
            Some(f64::from(value))
        }
    }

    /// Bilinear interpolation. Row 0 is the north edge.
    #[expect(
        clippy::cast_precision_loss,
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "grid size is 1201 or 3601, well inside the f64 mantissa"
    )]
    fn elevation(&self, id: TileId, lat: f64, lon: f64) -> Option<f64> {
        let steps = (self.size - 1) as f64;
        let fy = (lat - id.sw_lat()) * steps;
        let fx = (lon - id.sw_lon()) * steps;
        if !(0.0..=steps).contains(&fy) || !(0.0..=steps).contains(&fx) {
            return None;
        }
        // `y` is the row coordinate from the north (0) toward the south (`steps`).
        let y = steps - fy;
        let row_north = (y.floor() as usize).min(self.size - 1);
        let col_west = (fx.floor() as usize).min(self.size - 1);
        let row_south = (row_north + 1).min(self.size - 1);
        let col_east = (col_west + 1).min(self.size - 1);
        let ty = y - row_north as f64;
        let tx = fx - col_west as f64;
        let nw = self.sample(row_north, col_west)?;
        let ne = self.sample(row_north, col_east)?;
        let sw = self.sample(row_south, col_west)?;
        let se = self.sample(row_south, col_east)?;
        let north = nw.mul_add(1.0 - tx, ne * tx);
        let south = sw.mul_add(1.0 - tx, se * tx);
        Some(north.mul_add(1.0 - ty, south * ty))
    }
}

/// On-disk tile cache with a bounded in-memory LRU.
#[derive(Clone)]
pub struct Dem {
    dir: PathBuf,
    tiles: Arc<Mutex<Lru>>,
}

struct Lru {
    order: VecDeque<TileId>,
    map: HashMap<TileId, Arc<Tile>>,
}

impl Dem {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            tiles: Arc::new(Mutex::new(Lru {
                order: VecDeque::new(),
                map: HashMap::new(),
            })),
        }
    }

    #[cfg(test)]
    pub fn dir(&self) -> &Path {
        &self.dir
    }

    /// Blocking lookup. Returns `None` when the fix is unusable or the tile is missing.
    ///
    /// Must not run on the async worker; use [`Self::lookup_async`].
    ///
    /// A point exactly on a north or east edge belongs to the next tile's
    /// south-west corner in the naming scheme, but is also stored on this
    /// tile. If the next tile is absent, the previous one is tried.
    pub fn lookup(&self, lat: f64, lon: f64) -> Option<f64> {
        let id = TileId::from_coord(lat, lon)?;
        if let Some(value) = self.elevate(id, lat, lon) {
            return Some(value);
        }
        let on_south = is_integer_deg(lat);
        let on_west = is_integer_deg(lon);
        if !on_south && !on_west {
            return None;
        }
        let lat_deg = if on_south {
            id.lat_deg.checked_sub(1)?
        } else {
            id.lat_deg
        };
        let lon_deg = if on_west {
            id.lon_deg.checked_sub(1)?
        } else {
            id.lon_deg
        };
        let previous = TileId::from_degrees(lat_deg, lon_deg)?;
        self.elevate(previous, lat, lon)
    }

    fn elevate(&self, id: TileId, lat: f64, lon: f64) -> Option<f64> {
        self.load(id)?.elevation(id, lat, lon)
    }

    /// File I/O and interpolation run on a blocking thread.
    pub async fn lookup_async(&self, lat: f64, lon: f64) -> Option<f64> {
        let dem = self.clone();
        tokio::task::spawn_blocking(move || dem.lookup(lat, lon))
            .await
            .ok()
            .flatten()
    }

    fn load(&self, id: TileId) -> Option<Arc<Tile>> {
        if let Some(tile) = self.cached(id) {
            return Some(tile);
        }
        let path = self.tile_path(id);
        let bytes = std::fs::read(&path).ok()?;
        let tile = Arc::new(Tile::from_bytes(&bytes).ok()?);
        self.remember(id, Arc::clone(&tile));
        Some(tile)
    }

    fn cached(&self, id: TileId) -> Option<Arc<Tile>> {
        let Ok(mut lru) = self.tiles.lock() else {
            return None;
        };
        if lru.map.contains_key(&id) {
            if let Some(pos) = lru.order.iter().position(|held| *held == id) {
                lru.order.remove(pos);
            }
            lru.order.push_front(id);
        }
        lru.map.get(&id).cloned()
    }

    fn remember(&self, id: TileId, tile: Arc<Tile>) {
        let Ok(mut lru) = self.tiles.lock() else {
            return;
        };
        if lru.map.contains_key(&id) {
            return;
        }
        while lru.order.len() >= MAX_CACHED {
            if let Some(old) = lru.order.pop_back() {
                lru.map.remove(&old);
            }
        }
        lru.order.push_front(id);
        lru.map.insert(id, tile);
    }

    /// Path under `dir`, using only the reconstructed band and name.
    pub fn tile_path(&self, id: TileId) -> PathBuf {
        self.dir.join(id.band()).join(format!("{}.hgt", id.name()))
    }

    /// Whether the tile that would cover this fix is already on disk.
    #[cfg(test)]
    pub fn tile_path_exists(&self, lat: f64, lon: f64) -> bool {
        TileId::from_coord(lat, lon).is_some_and(|id| self.tile_path(id).is_file())
    }

    pub fn has_tile(&self, id: TileId) -> bool {
        self.tile_path(id).is_file()
    }
}

/// Tiles that cover the given coordinates. No I/O.
#[cfg(test)]
pub fn tiles_covering(coords: impl IntoIterator<Item = (f64, f64)>) -> BTreeSet<TileId> {
    coords
        .into_iter()
        .filter_map(|(lat, lon)| TileId::from_coord(lat, lon))
        .collect()
}

/// Inclusive bounding box, floored to 1° cells.
pub fn tiles_in_bbox(
    lat_min: f64,
    lon_min: f64,
    lat_max: f64,
    lon_max: f64,
) -> Option<BTreeSet<TileId>> {
    if !lat_min.is_finite()
        || !lon_min.is_finite()
        || !lat_max.is_finite()
        || !lon_max.is_finite()
        || lat_min > lat_max
        || lon_min > lon_max
    {
        return None;
    }
    let sw = TileId::from_coord(lat_min, lon_min)?;
    let ne = TileId::from_coord(lat_max, lon_max)?;
    let mut tiles = BTreeSet::new();
    for lat_deg in sw.lat_deg..=ne.lat_deg {
        for lon_deg in sw.lon_deg..=ne.lon_deg {
            if let Some(id) = TileId::from_degrees(lat_deg, lon_deg) {
                tiles.insert(id);
            }
        }
    }
    Some(tiles)
}

/// URL of one gzip object on the public bucket.
pub fn tile_url(base: &str, id: TileId) -> String {
    let base = base.trim_end_matches('/');
    format!(
        "{base}/{band}/{name}.hgt.gz",
        band = id.band(),
        name = id.name()
    )
}

/// Decompress, check the HGT size, and write `{band}/{name}.hgt` atomically.
pub fn store_gzip(dir: &Path, id: TileId, gzip: &[u8]) -> Result<PathBuf, AppError> {
    if gzip.len() as u64 > MAX_GZ_BYTES {
        return Err(AppError::message(
            "DEM tile rejected: compressed file too large",
        ));
    }
    let mut decoder = GzDecoder::new(gzip);
    let mut bytes = Vec::new();
    std::io::copy(&mut decoder, &mut bytes)
        .map_err(|_| AppError::message("DEM tile rejected: the download was not valid gzip"))?;
    let _ = Tile::from_bytes(&bytes)?;
    write_atomic(dir, id, &bytes)
}

pub(crate) fn write_atomic(dir: &Path, id: TileId, bytes: &[u8]) -> Result<PathBuf, AppError> {
    let folder = dir.join(id.band());
    std::fs::create_dir_all(&folder)
        .map_err(|_| AppError::message("DEM directory could not be created"))?;
    let dest = folder.join(format!("{}.hgt", id.name()));
    let tmp = folder.join(format!("{}.hgt.part", id.name()));
    let write = (|| {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(err) = write {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::message(format!(
            "DEM tile could not be written ({})",
            err.kind()
        )));
    }
    if let Err(err) = std::fs::rename(&tmp, &dest) {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::message(format!(
            "DEM tile could not be installed ({})",
            err.kind()
        )));
    }
    Ok(dest)
}

/// Fetch one tile from `base` and store it under `dir`.
pub async fn fetch_tile(dir: &Path, base: &str, id: TileId) -> Result<PathBuf, AppError> {
    let existing = dir.join(id.band()).join(format!("{}.hgt", id.name()));
    if let Ok(meta) = std::fs::metadata(&existing) {
        let len = meta.len();
        if len == SRTM1_BYTES || len == SRTM3_BYTES {
            return Ok(existing);
        }
    }
    let url = tile_url(base, id);
    let client = reqwest::Client::builder()
        .user_agent("tailsa-server/fetch-dem")
        .redirect(reqwest::redirect::Policy::limited(3))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|_| AppError::message("DEM download client failed"))?;
    let response = client
        .get(&url)
        .send()
        .await
        .map_err(|_| AppError::message("DEM tile download failed"))?;
    if !response.status().is_success() {
        return Err(AppError::message(format!(
            "DEM tile download failed (HTTP {})",
            response.status().as_u16()
        )));
    }
    if let Some(len) = response.content_length()
        && len > MAX_GZ_BYTES
    {
        return Err(AppError::message(
            "DEM tile rejected: compressed file too large",
        ));
    }
    let gzip = response
        .bytes()
        .await
        .map_err(|_| AppError::message("DEM tile download failed"))?;
    if gzip.len() as u64 > MAX_GZ_BYTES {
        return Err(AppError::message(
            "DEM tile rejected: compressed file too large",
        ));
    }
    let dir = dir.to_path_buf();
    let bytes = gzip.to_vec();
    tokio::task::spawn_blocking(move || store_gzip(&dir, id, &bytes))
        .await
        .map_err(|_| AppError::message("DEM tile could not be stored"))?
}

/// Print one tile name per line.
pub fn format_tile_list(tiles: &BTreeSet<TileId>) -> String {
    let mut out = String::new();
    for id in tiles {
        out.push_str(&id.name());
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::Compression;
    use flate2::write::GzEncoder;

    fn plane_tile(size: usize) -> Vec<u8> {
        // z = 100 + 10*(lat-sw) + 20*(lon-sw) on a 1° cell, integer samples.
        // sw is implicit 0, so at row r (0 = north) lat = 1 - r/(size-1)
        // col c, lon = c/(size-1)
        // z = 100 + 10*(1 - r/s) + 20*(c/s) = 110 - 10*r/s + 20*c/s
        let mut bytes = Vec::with_capacity(size * size * 2);
        let steps = i32::try_from(size.saturating_sub(1)).expect("test grid");
        for row in 0..size {
            for col in 0..size {
                let lat_part = steps - i32::try_from(row).expect("row");
                let col = i32::try_from(col).expect("col");
                let value = 100 + (10 * lat_part + 20 * col) / steps;
                bytes.extend_from_slice(&i16::try_from(value).expect("sample").to_be_bytes());
            }
        }
        bytes
    }

    fn write_tile(dir: &Path, id: TileId, bytes: &[u8]) -> PathBuf {
        write_atomic(dir, id, bytes).expect("write tile")
    }

    #[test]
    fn tile_names_come_from_bounded_integers_only() {
        let id = TileId::from_coord(10.25, 20.5).unwrap();
        assert_eq!(id.name(), "N10E020");
        assert_eq!(id.band(), "N10");
        let south = TileId::from_coord(-0.25, -1.1).unwrap();
        assert_eq!(south.name(), "S01W002");
        assert_eq!(south.band(), "S01");
        assert!(TileId::from_coord(f64::NAN, 0.0).is_none());
        assert!(TileId::from_coord(0.0, f64::INFINITY).is_none());
        assert!(TileId::from_coord(91.0, 0.0).is_none());
        assert!(TileId::from_coord(0.0, 181.0).is_none());
        assert_eq!(TileId::from_coord(90.0, 180.0).unwrap().name(), "N89W180");
    }

    #[test]
    fn parse_rejects_paths_and_odd_spellings() {
        assert!(TileId::parse("N10E020").is_some());
        assert!(TileId::parse("N10E020/../etc").is_none());
        assert!(TileId::parse("../N10E020").is_none());
        assert!(TileId::parse("n10e020").is_none());
        assert!(TileId::parse("N10E20").is_none());
        assert!(TileId::parse("N10E020.hgt").is_none());
        assert!(TileId::parse("S00E000").is_none());
        assert!(TileId::parse("N00W000").is_none());
        assert_eq!(TileId::parse("N00E000").unwrap().name(), "N00E000");
        // Reconstructing from parse never preserves attacker input.
        let id = TileId::parse("N10E020").unwrap();
        assert_eq!(id.name(), "N10E020");
    }

    #[test]
    fn tile_path_stays_under_the_directory() {
        let dem = Dem::new(PathBuf::from("/var/dem"));
        let path = dem.tile_path(TileId::parse("N10E020").unwrap());
        assert_eq!(path, PathBuf::from("/var/dem/N10/N10E020.hgt"));
    }

    #[test]
    fn bilinear_interpolation_on_a_synthetic_grid() {
        let dir = tempfile();
        let id = TileId::parse("N10E020").unwrap();
        // 1201² would be large; from_bytes requires 1201 or 3601. Build 1201
        // but only fill a plane — 2.8 MiB, generated in the test, not committed.
        write_tile(&dir, id, &plane_tile(SRTM3));
        let dem = Dem::new(dir.clone());
        assert_eq!(dem.dir(), dir.as_path());
        assert!(dem.tile_path_exists(10.25, 20.25));
        // SW corner: lat 10, lon 20 → 100
        let sw = dem.lookup(10.0, 20.0).unwrap();
        assert!((sw - 100.0).abs() < 0.6, "{sw}");
        // NE corner: lat 11, lon 21 → 130
        let ne = dem.lookup(11.0, 21.0).unwrap();
        assert!((ne - 130.0).abs() < 0.6, "{ne}");
        // Centre: 115
        let mid = dem.lookup(10.5, 20.5).unwrap();
        assert!((mid - 115.0).abs() < 0.6, "{mid}");
        // Off the grid nodes: z = 100 + 10*dlat + 20*dlon = 107.5
        let off = dem.lookup(10.25, 20.25).unwrap();
        assert!((off - 107.5).abs() < 0.6, "{off}");
        // Missing tile
        assert!(dem.lookup(12.0, 20.0).is_none());
    }

    #[test]
    fn void_samples_are_none() {
        let mut bytes = plane_tile(SRTM3);
        // SW sample is the last row, first column.
        let sw = (SRTM3 - 1) * SRTM3 * 2;
        bytes[sw] = VOID.to_be_bytes()[0];
        bytes[sw + 1] = VOID.to_be_bytes()[1];
        let tile = Tile::from_bytes(&bytes).unwrap();
        let id = TileId::parse("N10E020").unwrap();
        assert!(tile.elevation(id, 10.0, 20.0).is_none());
    }

    #[test]
    fn from_bytes_rejects_the_wrong_size() {
        assert!(Tile::from_bytes(&[0, 1, 2]).is_err());
        assert!(Tile::from_bytes(&plane_tile(SRTM3)).is_ok());
    }

    #[test]
    fn store_gzip_checks_size_and_writes_atomically() {
        let dir = tempfile();
        let id = TileId::parse("N10E020").unwrap();
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&plane_tile(SRTM3)).unwrap();
        let gz = encoder.finish().unwrap();
        let path = store_gzip(&dir, id, &gz).unwrap();
        assert_eq!(path, dir.join("N10").join("N10E020.hgt"));
        assert!(path.is_file());
        assert!(!dir.join("N10").join("N10E020.hgt.part").exists());
        assert!(store_gzip(&dir, id, b"not gzip").is_err());
        let mut bad = GzEncoder::new(Vec::new(), Compression::default());
        bad.write_all(&[1, 2, 3]).unwrap();
        assert!(store_gzip(&dir, id, &bad.finish().unwrap()).is_err());
    }

    #[test]
    fn tiles_in_a_bbox_and_covering_points() {
        let tiles = tiles_covering([(10.1, 20.1), (10.9, 20.9), (f64::NAN, 0.0)]);
        assert_eq!(tiles.len(), 1);
        assert_eq!(tiles.iter().next().unwrap().name(), "N10E020");
        let box_tiles = tiles_in_bbox(10.0, 20.0, 11.5, 21.5).unwrap();
        let names: Vec<_> = box_tiles.iter().map(|id| id.name()).collect();
        assert_eq!(names, ["N10E020", "N10E021", "N11E020", "N11E021"]);
        assert!(tiles_in_bbox(12.0, 20.0, 10.0, 21.0).is_none());
    }

    #[test]
    fn tile_url_uses_the_band_directory() {
        let id = TileId::parse("N10E020").unwrap();
        assert_eq!(
            tile_url(DEFAULT_BASE_URL, id),
            "https://s3.amazonaws.com/elevation-tiles-prod/skadi/N10/N10E020.hgt.gz"
        );
        let west = TileId::parse("S13W078").unwrap();
        assert_eq!(
            tile_url(DEFAULT_BASE_URL, west),
            "https://s3.amazonaws.com/elevation-tiles-prod/skadi/S13/S13W078.hgt.gz"
        );
    }

    #[test]
    fn format_tile_list_is_one_name_per_line() {
        let tiles = tiles_covering([(10.1, 20.1), (11.0, 20.0)]);
        assert_eq!(format_tile_list(&tiles), "N10E020\nN11E020\n");
    }

    fn tempfile() -> PathBuf {
        let path = std::env::temp_dir().join(format!(
            "tesla-dem-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).unwrap();
        path
    }
}

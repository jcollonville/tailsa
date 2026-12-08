/** Size of a box in CSS pixels. */
export type Size = { width: number; height: number };
/** Point in CSS pixels from the top-left corner of the map. */
export type Point = { x: number; y: number };
/** MapLibre padding, in CSS pixels. */
export type Padding = { top: number; right: number; bottom: number; left: number };
/**
 * Top-left corner of the car image inside the map box. The car is right- and bottom-aligned, so
 * `left` is where its covered strip starts and `top` where the band above it ends.
 */
export type CarBox = { left: number; top: number };

/** Room kept around the marker (halo, heading arrow) and for the map viewport. */
const MARGIN = 20;

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Padding that shows the map centre at `target`. With MapLibre padding, the centre is drawn in
 * the middle of the unpadded area: x = (width + left − right) / 2, y = (height + top − bottom) / 2.
 */
export function markerPadding(map: Size, target: Point): Padding {
  const dx = 2 * target.x - map.width;
  const dy = 2 * target.y - map.height;
  const limitX = Math.max(0, map.width - 2 * MARGIN + 8);
  const limitY = Math.max(0, map.height - 2 * MARGIN + 8);
  return {
    left: Math.min(Math.max(0, dx), limitX),
    right: Math.min(Math.max(0, -dx), limitX),
    top: Math.min(Math.max(0, dy), limitY),
    bottom: Math.min(Math.max(0, -dy), limitY),
  };
}

/**
 * Where the car position marker should be on the overview minimap, so that the car image drawn
 * over the map (right-aligned, bottom-aligned, 3/4 of the width) never covers it:
 * - horizontally, in the middle of the left strip the car does not cover;
 * - vertically, in the middle of the band above the car when it is tall enough, otherwise a bit
 *   above the middle of the left strip.
 * Without a car image, the centre of the map.
 */
export function markerTarget(map: Size, car: CarBox | null): Point {
  if (car === null) return { x: map.width / 2, y: map.height / 2 };
  const strip = clamp(car.left, 0, map.width);
  const x = clamp(strip / 2, MARGIN, strip - MARGIN);
  const above = clamp(car.top, 0, map.height);
  const y = above >= 2 * MARGIN + 16 ? above / 2 : clamp(map.height * 0.38, MARGIN, map.height - MARGIN);
  return { x, y };
}

/**
 * Translation (CSS px) that moves the centre of a drawing that fills the map box (`slice`: scaled
 * to cover, centred) onto `target`. Used for the drawn mini-map shown when the basemap is off.
 */
export function centreShift(box: Size, target: Point): Point {
  return { x: target.x - box.width / 2, y: target.y - box.height / 2 };
}

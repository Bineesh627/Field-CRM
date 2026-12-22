/** Web Mercator, the projection map tiles use. Coordinates are in pixels of the whole world. */
export const TILE = 256;

export function project(lat: number, lng: number, zoom: number) {
  const size = TILE * 2 ** zoom;
  const sin = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return {
    x: ((lng + 180) / 360) * size,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  };
}

export interface Point {
  lat: number;
  lng: number;
}

/** The centre and the closest zoom at which every point fits. */
export function fit(points: Point[], width: number, height: number) {
  if (!points.length) return { center: { lat: 0, lng: 0 }, zoom: 1 };
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const north = Math.max(...lats), south = Math.min(...lats);
  const east = Math.max(...lngs), west = Math.min(...lngs);
  let zoom = 16;
  for (; zoom > 1; zoom--) {
    const a = project(north, west, zoom);
    const b = project(south, east, zoom);
    if (b.x - a.x <= width - 80 && b.y - a.y <= height - 80) break;
  }
  return { center: { lat: (north + south) / 2, lng: (east + west) / 2 }, zoom };
}

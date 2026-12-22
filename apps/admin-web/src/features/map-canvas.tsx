import { type PointerEvent, useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n/index.js';
import { fit, type Point, project, TILE } from '../lib/geo.js';
import { Button } from '../ui/index.js';

/** A tile address such as https://tiles.example/{z}/{x}/{y}.png. No provider is built in. */
const TILES = import.meta.env['VITE_MAP_TILE_URL'] as string | undefined;
const ATTRIBUTION = import.meta.env['VITE_MAP_ATTRIBUTION'] as string | undefined;

export interface Marker extends Point {
  id: string;
  label: string;
  title: string;
  tone: string;
}

export function MapCanvas({
  markers, route, selected, onSelect,
}: {
  markers: Marker[];
  route: Point[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 800, height: 500 });
  const [view, setView] = useState(() => fit(markers, 800, 500));
  const drag = useRef<{ x: number; y: number } | null>(null);
  const signature = markers.map((m) => m.id).join();

  useEffect(() => {
    const node = ref.current!;
    const measure = () => setSize({ width: node.clientWidth || 800, height: node.clientHeight || 500 });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // A different set of jobs is framed afresh; a refresh of the same set keeps the view.
  useEffect(() => setView(fit(markers, size.width, size.height)), [signature, size.width, size.height]); // markers are identified by `signature`

  const centre = project(view.center.lat, view.center.lng, view.zoom);
  const origin = { x: centre.x - size.width / 2, y: centre.y - size.height / 2 };
  const place = (p: Point) => {
    const world = project(p.lat, p.lng, view.zoom);
    return { left: world.x - origin.x, top: world.y - origin.y };
  };
  /** Several jobs at one address sit side by side, so that none hides another. */
  const beside = (marker: Marker, index: number) => {
    const before = markers.slice(0, index).filter((m) => m.lat === marker.lat && m.lng === marker.lng).length;
    const at = place(marker);
    return { left: at.left + before * 38, top: at.top };
  };
  const zoomBy = (delta: number) => setView((v) => ({ ...v, zoom: Math.max(1, Math.min(18, v.zoom + delta)) }));

  function pan(dx: number, dy: number) {
    setView((v) => {
      const scale = TILE * 2 ** v.zoom;
      const at = project(v.center.lat, v.center.lng, v.zoom);
      const x = at.x - dx;
      const y = at.y - dy;
      const n = Math.PI - (2 * Math.PI * y) / scale;
      return { ...v, center: { lng: (x / scale) * 360 - 180, lat: (180 / Math.PI) * Math.atan(Math.sinh(n)) } };
    });
  }

  const tiles: Array<{ key: string; url: string; left: number; top: number }> = [];
  if (TILES) {
    const max = 2 ** view.zoom;
    for (let x = Math.floor(origin.x / TILE); x * TILE < origin.x + size.width; x++) {
      for (let y = Math.floor(origin.y / TILE); y * TILE < origin.y + size.height; y++) {
        if (y < 0 || y >= max) continue;
        const url = TILES.replace('{z}', String(view.zoom)).replace('{x}', String(((x % max) + max) % max)).replace('{y}', String(y));
        tiles.push({ key: `${view.zoom}/${x}/${y}`, url, left: x * TILE - origin.x, top: y * TILE - origin.y });
      }
    }
  }

  return (
    <>
      <div
        ref={ref}
        className="map"
        role="region"
        aria-label={t('map.label')}
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          const step = { ArrowLeft: [80, 0], ArrowRight: [-80, 0], ArrowUp: [0, 80], ArrowDown: [0, -80] }[e.key];
          if (step) { e.preventDefault(); pan(step[0]!, step[1]!); }
          if (e.key === '+') zoomBy(1);
          if (e.key === '-') zoomBy(-1);
        }}
        onPointerDown={(e: PointerEvent<HTMLDivElement>) => {
          if (e.target instanceof HTMLButtonElement) return;
          drag.current = { x: e.clientX, y: e.clientY };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          pan(e.clientX - drag.current.x, e.clientY - drag.current.y);
          drag.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerUp={() => (drag.current = null)}
      >
        {tiles.map((tile) => <img key={tile.key} src={tile.url} alt="" draggable={false} style={{ left: tile.left, top: tile.top }} />)}
        {route.length > 1 && (
          <svg aria-hidden="true">
            <polyline fill="none" stroke="#0b5cad" strokeWidth="3" strokeDasharray="6 5"
              points={route.map((p) => { const q = place(p); return `${q.left},${q.top}`; }).join(' ')} />
          </svg>
        )}
        {markers.map((marker, index) => (
          <button key={marker.id} type="button" className={`marker ${marker.tone}`} style={beside(marker, index)} title={marker.title}
            aria-label={marker.title} aria-pressed={selected === marker.id} onClick={() => onSelect(marker.id)}>
            {marker.label}
          </button>
        ))}
        <div className="map-tools">
          <Button variant="secondary" aria-label={t('map.zoomIn')} onClick={() => zoomBy(1)}>+</Button>
          <Button variant="secondary" aria-label={t('map.zoomOut')} onClick={() => zoomBy(-1)}>−</Button>
          <Button variant="secondary" onClick={() => setView(fit(markers, size.width, size.height))}>{t('map.fit')}</Button>
        </div>
      </div>
      <p className="hint">{TILES ? ATTRIBUTION : t('map.noBase')}</p>
    </>
  );
}

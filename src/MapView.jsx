import { useEffect, useRef, useState } from 'react';
import { TRAFFIC_TILES, tripKm } from './lib/traffic.js';
import { track } from './posthog.js';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import mlWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

maplibregl.setWorkerUrl(mlWorkerUrl);

const STYLE = 'https://tiles.openfreemap.org/styles/positron';
const FALLBACK_STYLE = {
  version: 8,
  sources: {
    osm: {
      type: 'raster',
      tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
      tileSize: 256,
      attribution: '© OpenStreetMap contributors',
      maxzoom: 19,
    },
  },
  layers: [{ id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-saturation': -0.6 } }],
};

const EMPTY = { type: 'FeatureCollection', features: [] };

// A map button in MapLibre's own control style that turns the live traffic layer on and off.
class TrafficControl {
  constructor(onToggle) { this.onToggle = onToggle; }
  onAdd() {
    this.el = document.createElement('div');
    this.el.className = 'maplibregl-ctrl maplibregl-ctrl-group traffic-ctrl';
    this.btn = document.createElement('button');
    this.btn.type = 'button';
    this.btn.className = 'traffic-btn';
    this.btn.textContent = 'Traffic';
    this.btn.title = 'Show live traffic';
    this.btn.setAttribute('aria-pressed', 'false');
    this.btn.addEventListener('click', () => this.onToggle());
    this.el.appendChild(this.btn);
    return this.el;
  }
  onRemove() { this.el.remove(); }
  set(on) { this.btn.setAttribute('aria-pressed', String(on)); this.btn.title = on ? 'Hide live traffic' : 'Show live traffic'; }
}

// Route lines are drawn in a light tint of each person's color, so traffic can sit on top in red and orange.
function tint(hex, amt = 0.5) {
  const n = parseInt(hex.slice(1), 16);
  const mix = c => Math.round(c + (255 - c) * amt);
  return `rgb(${mix(n >> 16)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`;
}
const TRAFFIC_COLOR = { moderate: '#E8820C', heavy: '#D3271C' };
const CAR = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M5.6 6.6A2 2 0 0 1 7.5 5.2h9a2 2 0 0 1 1.9 1.4l1.4 4.2A2 2 0 0 1 21 12.6V17a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-1H6v1a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4.4a2 2 0 0 1 1.2-1.8zm1.9.6-1.1 3.3h11.2l-1.1-3.3zM6.5 12.3a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4zm11 0a1.2 1.2 0 1 0 0 2.4 1.2 1.2 0 0 0 0-2.4z"/></svg>';
const minsOf = s => Math.max(1, Math.round(s / 60));

// Where a person's time card sits: about a third of the way along their route from home,
// so the cards of different people spread out instead of piling up at the meetup spot.
function cardPoint(trip, origin, venue) {
  const pts = [[origin.lon, origin.lat]];
  trip.legs.forEach(l => { if ((l.kind === 'ride' || l.kind === 'drive') && l.path) pts.push(...l.path); });
  pts.push([venue.lon, venue.lat]);
  const d = (a, b) => Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]);
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += d(pts[i - 1], pts[i]);
  let run = 0;
  const target = total * 0.38;
  for (let i = 1; i < pts.length; i++) {
    const seg = d(pts[i - 1], pts[i]);
    if (run + seg >= target && seg > 0) {
      const f = (target - run) / seg;
      return [pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f];
    }
    run += seg;
  }
  return pts[pts.length - 1];
}

function tripLines(trip, origin, venue, color) {
  const feats = [];
  let cur = [origin.lon, origin.lat];
  for (const leg of trip.legs) {
    if (leg.kind === 'drive') {
      feats.push({ type: 'Feature', properties: { color, kind: leg.estimate ? 'estimate' : 'ride' }, geometry: { type: 'LineString', coordinates: leg.path } });
      cur = leg.path[leg.path.length - 1];
    } else if (leg.kind === 'ride') {
      const start = [leg.fromLL[1], leg.fromLL[0]];
      if (cur[0] !== start[0] || cur[1] !== start[1]) {
        feats.push({ type: 'Feature', properties: { color, kind: 'walk' }, geometry: { type: 'LineString', coordinates: [cur, start] } });
      }
      // Pieces OSM doesn't map (leg.gaps) are drawn dashed, like an estimate, instead of a solid line over buildings.
      const cuts = leg.gaps || [];
      let from = 0;
      for (const [gs, ge] of cuts) {
        if (gs > from) feats.push({ type: 'Feature', properties: { color, kind: 'ride' }, geometry: { type: 'LineString', coordinates: leg.path.slice(from, gs + 1) } });
        feats.push({ type: 'Feature', properties: { color, kind: 'estimate' }, geometry: { type: 'LineString', coordinates: leg.path.slice(gs, ge + 1) } });
        from = ge;
      }
      if (from < leg.path.length - 1) feats.push({ type: 'Feature', properties: { color, kind: 'ride' }, geometry: { type: 'LineString', coordinates: leg.path.slice(from) } });
      cur = leg.path[leg.path.length - 1];
    }
  }
  feats.push({ type: 'Feature', properties: { color, kind: 'walk' }, geometry: { type: 'LineString', coordinates: [cur, [venue.lon, venue.lat]] } });
  return feats;
}

// Some older phones and in-app browsers have no WebGL2, which MapLibre needs.
function webgl2() {
  try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; }
}

export default function MapView({ people, colors, result, alternatives, onSelectAlt, picking, onPick, traffic, live, onUnavailable }) {
  const [noMap, setNoMap] = useState(false);
  const cards = useRef([]);
  const [trafficOn, setTrafficOn] = useState(false);
  const trafficCtrl = useRef(null);
  const box = useRef(null);
  const map = useRef(null);
  const markers = useRef([]);
  const loaded = useRef(false);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;

  useEffect(() => {
    let m;
    try {
      if (!webgl2()) throw new Error('no WebGL2');
      m = new maplibregl.Map({
        container: box.current,
        style: STYLE,
        center: [121.02, 14.58],
        zoom: 10.6,
        attributionControl: { compact: true },
      });
    } catch (err) {
      setNoMap(true);
      onUnavailable?.(err.message);
      return undefined;
    }
    map.current = m;
    let fellBack = false;
    m.on('error', () => {
      if (!loaded.current && !fellBack) { fellBack = true; m.setStyle(FALLBACK_STYLE); }
    });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    const addLayers = () => {
      loaded.current = true;
      if (m.getSource('routes')) return;
      m.addSource('routes', { type: 'geojson', data: EMPTY });
      m.addLayer({ id: 'route-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'kind'], 'ride'],
        layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': '#ffffff', 'line-width': 7 } });
      m.addLayer({ id: 'route-ride', type: 'line', source: 'routes', filter: ['==', ['get', 'kind'], 'ride'],
        layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 5 } });
      m.addSource('jams', { type: 'geojson', data: EMPTY });
      m.addLayer({ id: 'route-jams', type: 'line', source: 'jams',
        layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 5 } });
      // A driver's route before the live route arrives: a straight dashed guide, not a road.
      m.addLayer({ id: 'route-estimate', type: 'line', source: 'routes', filter: ['==', ['get', 'kind'], 'estimate'],
        layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4, 'line-dasharray': [2, 1.5] } });
      m.addLayer({ id: 'route-walk', type: 'line', source: 'routes', filter: ['==', ['get', 'kind'], 'walk'],
        layout: { 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 2.5, 'line-dasharray': [0.5, 2] } });
      m.fire('halfway:ready');
    };
    m.on('style.load', addLayers);
    m.on('click', e => pickRef.current && pickRef.current(e.lngLat.lat, e.lngLat.lng));
    return () => m.remove();
  }, []);

  useEffect(() => {
    const m = map.current;
    if (m) m.getCanvas().style.cursor = picking ? 'crosshair' : '';
  }, [picking]);

  // markers: DOM elements, independent of the base map style loading
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    markers.current.forEach(x => x.remove());
    markers.current = [];
    const bounds = new maplibregl.LngLatBounds();
    people.forEach((p, i) => {
      if (p.lat == null) return;
      const el = document.createElement('div');
      el.className = 'pin-person';
      el.style.setProperty('--c', colors[i]);
      el.textContent = (p.name || '?').trim().charAt(0).toUpperCase() || '?';
      el.title = p.name;
      markers.current.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(m));
      bounds.extend([p.lon, p.lat]);
    });
    (alternatives || []).forEach((r, i) => {
      const el = document.createElement('button');
      el.className = 'pin-alt';
      el.type = 'button';
      el.setAttribute('aria-label', 'Show ' + r.venue.name);
      const label = document.createElement('span');
      label.textContent = r.venue.name;
      el.appendChild(label);
      el.addEventListener('click', ev => { ev.stopPropagation(); onSelectAlt(i); });
      markers.current.push(new maplibregl.Marker({ element: el, anchor: 'left', offset: [-6, 0] }).setLngLat([r.venue.lon, r.venue.lat]).addTo(m));
    });
    if (result) {
      const el = document.createElement('div');
      el.className = 'pin-pick';
      el.textContent = result.venue.name;
      markers.current.push(new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([result.venue.lon, result.venue.lat]).addTo(m));
      bounds.extend([result.venue.lon, result.venue.lat]);
      result.trips.forEach(t => t.legs.forEach(l => l.path && l.path.forEach(c => bounds.extend(c))));
    }
    if (!bounds.isEmpty()) {
      const narrow = window.innerWidth < 860;
      m.fitBounds(bounds, {
        padding: narrow ? { top: 56, bottom: 28, left: 28, right: 28 } : { top: 80, bottom: 64, left: 64, right: 64 },
        maxZoom: 14, duration: 600,
      });
    }
  }, [people, colors, result, alternatives, onSelectAlt]);

  // route lines: need the style's GeoJSON source
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const draw = () => {
      const src = m.getSource('routes');
      if (!src) return;
      const feats = result ? result.trips.flatMap((t, i) => tripLines(t, people[i], result.venue, tint(colors[i], 0.45))) : [];
      src.setData({ type: 'FeatureCollection', features: feats });
      const jams = [];
      if (result && live) {
        live.trips.forEach(t => t.legs.forEach(l => l && l.segs.forEach(sg => jams.push({
          type: 'Feature', properties: { color: TRAFFIC_COLOR[sg.level], level: sg.level },
          geometry: { type: 'LineString', coordinates: sg.coords },
        }))));
      }
      m.getSource('jams')?.setData({ type: 'FeatureCollection', features: jams });
    };
    if (m.getSource('routes')) draw();
    m.on('halfway:ready', draw);
    return () => m.off('halfway:ready', draw);
  }, [people, colors, result, live]);

  // a time card on each person's route: trip time, distance, and the traffic delay when known
  useEffect(() => {
    const m = map.current;
    cards.current.forEach(x => x.remove());
    cards.current = [];
    if (!m || !result) return;
    result.trips.forEach((t, i) => {
      const p = people[i];
      if (!p || p.lat == null) return;
      const lt = live ? live.trips[i] : null;
      const time = lt ? lt.time : t.time;
      const el = document.createElement('div');
      el.className = 'trip-card';
      el.style.setProperty('--c', colors[i]);
      const top = document.createElement('div');
      top.className = 'tc-top';
      const dot = document.createElement('span');
      dot.className = 'tc-dot';
      dot.textContent = (p.name || '?').trim().charAt(0).toUpperCase() || '?';
      const strong = document.createElement('strong');
      strong.textContent = `${minsOf(time)} min`;
      const km = document.createElement('span');
      km.className = 'tc-km';
      km.textContent = `${tripKm(t).toFixed(tripKm(t) < 10 ? 1 : 0)} km`;
      top.append(dot, strong, km);
      el.appendChild(top);
      if (lt) {
        const worst = lt.legs.reduce((a, l) => (l && ['light', 'moderate', 'heavy', 'closed'].indexOf(l.level) > ['light', 'moderate', 'heavy', 'closed'].indexOf(a) ? l.level : a), 'light');
        const delay = Math.round(lt.legs.reduce((a, l) => a + (l ? l.shown ?? l.extra : 0), 0) / 60);
        const road = lt.legs.some(Boolean);
        const row = document.createElement('div');
        row.className = 'tc-traffic ' + (!road ? 'none' : delay < 1 ? 'light' : worst === 'closed' ? 'heavy' : worst);
        row.innerHTML = CAR;
        const txt = document.createElement('span');
        // "Train, no traffic" only when the trip really is all rail; a later trip's jeep and bus legs aren't checked.
        const onRoad = t.legs.some(l => l.kind === 'ride' && !/^(lrt1|lrt2|mrt3)$/.test(l.mode));
        txt.textContent = !road ? (t.driver || onRoad ? 'Estimated' : 'Train, no traffic') : delay < 1 ? 'No delay' : `+${delay} min`;
        row.appendChild(txt);
        el.appendChild(row);
      }
      el.title = `${p.name}: ${minsOf(time)} min`;
      cards.current.push(new maplibregl.Marker({ element: el, anchor: 'bottom', offset: [0, -6] }).setLngLat(cardPoint(t, p, result.venue)).addTo(m));
    });
    return () => { cards.current.forEach(x => x.remove()); cards.current = []; };
  }, [people, colors, result, live]);

  // live traffic: a map button, and a raster layer drawn under the route lines
  useEffect(() => {
    const m = map.current;
    if (!m || traffic !== true) return;
    const ctrl = new TrafficControl(() => setTrafficOn(on => { track('traffic_layer_toggled', { on: !on }); return !on; }));
    trafficCtrl.current = ctrl;
    m.addControl(ctrl, 'top-right');
    return () => { m.removeControl(ctrl); trafficCtrl.current = null; };
  }, [traffic]);

  useEffect(() => {
    const m = map.current;
    if (!m || traffic !== true) return;
    if (trafficCtrl.current) trafficCtrl.current.set(trafficOn);
    const apply = () => {
      if (!m.getSource('traffic')) {
        m.addSource('traffic', { type: 'raster', tiles: TRAFFIC_TILES(), tileSize: 256, minzoom: 8, maxzoom: 18, attribution: 'Traffic © TomTom' });
        m.addLayer({ id: 'traffic', type: 'raster', source: 'traffic', paint: { 'raster-opacity': 0.85 }, layout: { visibility: 'none' } },
          m.getLayer('route-casing') ? 'route-casing' : undefined);
      }
      m.setLayoutProperty('traffic', 'visibility', trafficOn ? 'visible' : 'none');
    };
    if (m.getSource('routes')) apply();
    m.on('halfway:ready', apply);
    return () => m.off('halfway:ready', apply);
  }, [traffic, trafficOn]);

  if (noMap) {
    return (
      <div className="map no-map" role="note">
        <p>This browser can't show the map. Results and directions still work. For the map, open Halfway in Chrome or Safari.</p>
      </div>
    );
  }
  return <div className="map" ref={box} role="region" aria-label="Map" />;
}

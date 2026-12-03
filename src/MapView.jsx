import { useEffect, useRef, useState } from 'react';
import { TRAFFIC_TILES } from './lib/traffic.js';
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

function tripLines(trip, origin, venue, color) {
  const feats = [];
  let cur = [origin.lon, origin.lat];
  for (const leg of trip.legs) {
    if (leg.kind === 'ride') {
      const start = [leg.fromLL[1], leg.fromLL[0]];
      if (cur[0] !== start[0] || cur[1] !== start[1]) {
        feats.push({ type: 'Feature', properties: { color, kind: 'walk' }, geometry: { type: 'LineString', coordinates: [cur, start] } });
      }
      feats.push({ type: 'Feature', properties: { color, kind: 'ride' }, geometry: { type: 'LineString', coordinates: leg.path } });
      cur = leg.path[leg.path.length - 1];
    }
  }
  feats.push({ type: 'Feature', properties: { color, kind: 'walk' }, geometry: { type: 'LineString', coordinates: [cur, [venue.lon, venue.lat]] } });
  return feats;
}

export default function MapView({ people, colors, result, alternatives, onSelectAlt, picking, onPick, traffic }) {
  const [trafficOn, setTrafficOn] = useState(false);
  const trafficCtrl = useRef(null);
  const box = useRef(null);
  const map = useRef(null);
  const markers = useRef([]);
  const loaded = useRef(false);
  const pickRef = useRef(onPick);
  pickRef.current = onPick;

  useEffect(() => {
    const m = new maplibregl.Map({
      container: box.current,
      style: STYLE,
      center: [121.02, 14.58],
      zoom: 10.6,
      attributionControl: { compact: true },
    });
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
        layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': ['get', 'color'], 'line-width': 4 } });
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
      const feats = result ? result.trips.flatMap((t, i) => tripLines(t, people[i], result.venue, colors[i])) : [];
      src.setData({ type: 'FeatureCollection', features: feats });
    };
    if (m.getSource('routes')) draw();
    m.on('halfway:ready', draw);
    return () => m.off('halfway:ready', draw);
  }, [people, colors, result]);

  // live traffic: a map button, and a raster layer drawn under the route lines
  useEffect(() => {
    const m = map.current;
    if (!m || !traffic) return;
    const ctrl = new TrafficControl(() => setTrafficOn(on => { track('traffic_layer_toggled', { on: !on }); return !on; }));
    trafficCtrl.current = ctrl;
    m.addControl(ctrl, 'top-right');
    return () => { m.removeControl(ctrl); trafficCtrl.current = null; };
  }, [traffic]);

  useEffect(() => {
    const m = map.current;
    if (!m || !traffic) return;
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

  return <div className="map" ref={box} role="region" aria-label="Map" />;
}

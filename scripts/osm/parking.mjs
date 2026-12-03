// Parking for every venue Halfway can pick (OSM malls, curated landmarks, rail stations).
// Input: OpenStreetMap amenity=parking features. Output: public/data/parking.json
//   { built, venues: { <venueId>: [code, latE5, lonE5] } }  code 1 = on-site (<=150 m), 2 = nearby (<=300 m)
import { Engine } from '../../src/engine/engine.js';
import { VENUES } from '../../src/data/venues.js';
import { Grid } from '../../src/engine/geo.js';

const centroid = pts => {
  const ok = pts.filter(p => p && p.lat != null);
  if (!ok.length) return null;
  return { lat: ok.reduce((a, p) => a + p.lat, 0) / ok.length, lon: ok.reduce((a, p) => a + p.lon, 0) / ok.length };
};

/** Parking lots open to the public, as points, from Overpass- or OPL-style elements. */
export function parkingPoints(elements) {
  const ways = new Map(elements.filter(e => e.type === 'way').map(e => [e.id, e]));
  const out = [];
  for (const e of elements) {
    const t = e.tags || {};
    if (t.amenity !== 'parking' || /^(private|no)$/.test(t.access || '')) continue;
    let p = null;
    if (e.type === 'node') p = { lat: e.lat, lon: e.lon };
    else if (e.center) p = e.center;
    else if (e.type === 'way' && e.geometry) p = centroid(e.geometry);
    else if (e.type === 'relation') p = centroid((e.members || []).flatMap(m => m.geometry || ways.get(m.ref)?.geometry || []));
    if (p) out.push(p);
  }
  return out;
}

export function assignParking(network, points) {
  const engine = new Engine(network, VENUES);
  const lat = Float64Array.from(points, p => p.lat), lon = Float64Array.from(points, p => p.lon);
  const grid = new Grid(lat, lon);
  const venues = {};
  for (const v of engine.venues) {
    const hit = grid.near(v.lat, v.lon, 300)[0];
    if (!hit) continue;
    const [i, d] = hit;
    venues[v.id] = [d <= 150 ? 1 : 2, Math.round(lat[i] * 1e5), Math.round(lon[i] * 1e5)];
  }
  return { built: new Date().toISOString().slice(0, 10), points: points.length, venues };
}

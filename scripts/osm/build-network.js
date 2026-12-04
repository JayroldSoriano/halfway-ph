// Turns an Overpass extract of Metro Manila public transport routes into the compact network the app routes on.
// Pure JS (no Node APIs) so it runs in Node, in CI, and in a browser for debugging.
//
// Input: Overpass JSON with route relations (out body), their ways (out geom) and member nodes (out body).
// Output: { v, source, built, osmBase, stops:{lat,lon,name}, routes:[{n,l,m,osm}], patterns:[{r,s,t,h,g,a}] }
// g: road shape as delta-encoded lon/lat ×1e5; a: index into the shape of each stop in s.

import { REGION } from './region.js';

const R = 6371000;
const RAD = Math.PI / 180;
function dist(a, b) {
  const x = (b.lon - a.lon) * RAD * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const y = (b.lat - a.lat) * RAD;
  return R * Math.hypot(x, y);
}

// Travel speed along the route line (m/s) and dwell at an official stop (s).
const MODE = {
  jeep:     { speed: 3.9, dwell: 0,  headway: 360,  hail: true },
  mjeep:    { speed: 3.9, dwell: 0,  headway: 480,  hail: true },
  bus:      { speed: 4.2, dwell: 15, headway: 600,  hail: true },
  free:     { speed: 4.0, dwell: 15, headway: 1200, hail: false },
  uv:       { speed: 5.0, dwell: 0,  headway: 900,  hail: true },
  bgc:      { speed: 3.3, dwell: 15, headway: 600,  hail: false },
  carousel: { speed: 5.6, dwell: 30, headway: 240,  hail: false },
  p2p:      { speed: 5.6, dwell: 0,  headway: 1800, hail: false },
  lrt1:     { speed: 8.5, dwell: 30, headway: 300,  hail: false },
  lrt2:     { speed: 9.0, dwell: 30, headway: 420,  hail: false },
  mrt3:     { speed: 11,  dwell: 30, headway: 300,  hail: false },
};
const VIRTUAL_SPACING = 400; // m between hail points on jeepney/bus lines
const OFFICIAL_NEAR = 150;   // a hail point within this of an official stop is dropped

export function classify(tags) {
  const name = tags.name || '';
  const net = tags.network || '';
  const ref = (tags.ref || '').trim();
  const route = tags.route;
  if (/proposed|construction|disused|abandoned/i.test([tags.state, tags.status, tags.lifecycle].join(' '))) return null;
  if (route === 'light_rail' || route === 'subway' || route === 'train') {
    if (!/Manila (LRT|MRT)/i.test(net) && !/^(LRT|MRT) Line/i.test(name)) return null; // PNR (suspended), Metro Manila Subway (not open)
    if (ref === '1' || /LRT Line 1/i.test(name)) return 'lrt1';
    if (ref === '2' || /LRT Line 2/i.test(name)) return 'lrt2';
    if (ref === '3' || /MRT Line 3/i.test(name)) return 'mrt3';
    return null;
  }
  if (/Interregional/i.test(net)) return null; // provincial buses: limited stops in the metro
  if (/carousel|busway/i.test(name)) return 'carousel';
  if (/^P2P$/i.test(net) || /\bP2P\b/.test(name)) return 'p2p';
  if (/UV/i.test(net) || /UV Express/i.test(name)) return 'uv';
  if (/BGC Bus/i.test(net)) return 'bgc';
  if (/QCityBus|Quezon City Bus Service|Pasig Transport|PH:PUB:Pasig/i.test(net)) return 'free';
  if (/^T\d/i.test(ref) || /jeepney|\bPUJ\b/i.test(name + ' ' + net)) return /modern/i.test(name + ' ' + net) ? 'mjeep' : 'jeep';
  if (tags.bus === 'share_taxi' || route === 'share_taxi' || route === 'minibus') {
    const num = parseInt(ref, 10);
    return Number.isFinite(num) && num >= 100 ? 'mjeep' : 'jeep';
  }
  if (route === 'bus') {
    const num = /^\d+$/.test(ref) ? parseInt(ref, 10) : NaN;
    if (Number.isFinite(num) && num >= 100) return 'mjeep'; // rationalized modern PUJ route numbers
    return 'bus';
  }
  return null;
}

function cleanName(tags) {
  let n = tags.name || [tags.from, tags.to].filter(Boolean).join(' – ') || tags.ref || 'Unnamed route';
  n = n.replace(/^((Modern\s+)?(PUJ|Jeepney|City\s+Bus|Bus)\s+)?(Route)?\s*[A-Z]?\d*[A-Z]?\s*:\s*/i, '');
  n = n.replace(/\s*\((north|south|east|west|in|out)bound\)\s*$/i, '');
  n = n.replace(/\s*(→|->)\s*/g, ' – ').replace(/\s*–\s*/g, ' – ');
  return n.trim();
}

/** Chain a relation's way members into one ordered polyline, remembering the road name at each point. */
function chain(members, ways) {
  const segs = [];
  for (const m of members) {
    if (m.type !== 'way' || /platform/.test(m.role)) continue;
    const w = ways.get(m.ref);
    const geom = m.geometry || w?.geometry; // relation `out geom` puts geometry on the member
    if (!geom || geom.length < 2) continue;
    segs.push({ pts: geom.filter(Boolean).map(p => ({ lat: p.lat, lon: p.lon })), name: w?.tags?.name || w?.tags?.ref || '' });
  }
  if (!segs.length) return null;
  // orient the first segment toward the second
  if (segs.length > 1) {
    const a = segs[0].pts, b = segs[1].pts;
    const endA = a[a.length - 1], startA = a[0];
    const dEnd = Math.min(dist(endA, b[0]), dist(endA, b[b.length - 1]));
    const dStart = Math.min(dist(startA, b[0]), dist(startA, b[b.length - 1]));
    if (dStart < dEnd) a.reverse();
  }
  const pts = [], names = [];
  for (const s of segs) {
    let p = s.pts;
    if (pts.length) {
      const last = pts[pts.length - 1];
      if (dist(last, p[p.length - 1]) < dist(last, p[0])) p = [...p].reverse();
      if (dist(last, p[0]) < 1) p = p.slice(1);
    }
    for (const q of p) { pts.push(q); names.push(s.name); }
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    cum.push(cum[i - 1] + (d > 2000 ? 0 : d)); // gaps between unconnected ways don't count as travel
  }
  return { pts, names, cum };
}

/** Distance along the line of the closest point to p, searching from a starting index (keeps stops in order). */
function project(line, p, fromIdx = 0) {
  let best = { d: Infinity, along: 0, idx: fromIdx };
  const { pts, cum } = line;
  for (let i = Math.max(0, fromIdx); i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    const ax = 0, ay = 0;
    const kx = Math.cos(a.lat * RAD) * RAD * R;
    const bx = (b.lon - a.lon) * kx, by = (b.lat - a.lat) * RAD * R;
    const px = (p.lon - a.lon) * kx, py = (p.lat - a.lat) * RAD * R;
    const len2 = bx * bx + by * by;
    let t = len2 ? ((px - ax) * bx + (py - ay) * by) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(px - t * bx, py - t * by);
    if (d < best.d) best = { d, along: cum[i] + t * (cum[i + 1] - cum[i]), idx: i };
  }
  return best;
}

// Road shape between stops, so the map draws each ride along the road instead of straight lines between stops.
const SHAPE_TOL = 8; // m: Douglas-Peucker tolerance
function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const kx = Math.cos(pts[0].lat * RAD) * RAD * R, ky = RAD * R;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    const ax = pts[i].lon * kx, ay = pts[i].lat * ky, bx = pts[j].lon * kx - ax, by = pts[j].lat * ky - ay;
    const len2 = bx * bx + by * by;
    let best = -1, bi = -1;
    for (let k = i + 1; k < j; k++) {
      const px = pts[k].lon * kx - ax, py = pts[k].lat * ky - ay;
      const t = len2 ? Math.max(0, Math.min(1, (px * bx + py * by) / len2)) : 0;
      const d = Math.hypot(px - t * bx, py - t * by);
      if (d > best) { best = d; bi = k; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([i, bi], [bi, j]); }
  }
  return pts.filter((_, k) => keep[k]);
}
/**
 * Shape through the stops at the given distances along the line:
 * { g: delta-encoded lon/lat e5, a: vertex index of each stop, x: [start, end] vertex pairs, flattened, of gaps }.
 * A gap is where the relation is missing ways (over 2 km between consecutive points). fetch.mjs fills gaps with a
 * road route where it can; the map draws gaps dashed either way, since that stretch is a guess.
 */
const GAP_M = 2000;
function shapeFor(line, alongs) {
  const out = [pointAt(line, alongs[0])], a = [0], x = [];
  let i = 0;
  for (let k = 1; k < alongs.length; k++) {
    const lo = alongs[k - 1], hi = alongs[k];
    const seg = [out[out.length - 1]];
    while (i < line.cum.length && line.cum[i] <= lo) i++;
    let j = i;
    while (j < line.cum.length && line.cum[j] < hi) { seg.push(line.pts[j]); j++; }
    seg.push(pointAt(line, hi));
    // Split at gaps, simplify each run, and remember where each gap starts.
    let run = [seg[0]];
    const flush = () => { const simp = simplify(run, SHAPE_TOL); for (let q = 1; q < simp.length; q++) out.push(simp[q]); };
    for (let q = 1; q < seg.length; q++) {
      if (dist(seg[q - 1], seg[q]) > GAP_M) {
        flush();
        x.push(out.length - 1, out.length);
        out.push(seg[q]);
        run = [seg[q]];
      } else run.push(seg[q]);
    }
    flush();
    a.push(out.length - 1);
  }
  const g = [];
  let plon = 0, plat = 0;
  for (const p of out) {
    const lon = Math.round(p.lon * 1e5), lat = Math.round(p.lat * 1e5);
    g.push(lon - plon, lat - plat); plon = lon; plat = lat;
  }
  return x.length ? { g, a, x } : { g, a };
}

function pointAt(line, along) {
  const { pts, cum, names } = line;
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1] < along) i++;
  const seg = cum[i + 1] - cum[i] || 1;
  const t = Math.max(0, Math.min(1, (along - cum[i]) / seg));
  return {
    lat: pts[i].lat + t * (pts[i + 1].lat - pts[i].lat),
    lon: pts[i].lon + t * (pts[i + 1].lon - pts[i].lon),
    road: names[i] || names[i + 1] || '',
  };
}

function centroid(geom) {
  let la = 0, lo = 0;
  for (const p of geom) { la += p.lat; lo += p.lon; }
  return { lat: la / geom.length, lon: lo / geom.length };
}

// Malls people know by name rank higher as meetup spots.
const BIG_MALL = /^(SM (City|Mall|Megamall|Center|Aura|Southmall|North EDSA|Fairview|Seaside)|SM Megamall|Robinsons (Place|Galleria|Magnolia|Metro East|Town Mall)|Ayala Malls|Glorietta|Greenbelt|TriNoma|Trinoma|UP Town Center|Festival Mall|Alabang Town Center|Market! Market!|Gateway Mall|Shangri-La|Uptown Mall|Bonifacio High Street|Eastwood Mall|Vista Mall|Fairview Terraces|Power Plant|Lucky Chinatown|Fisher Mall|Evia|The District|Ever Gotesco|Waltermart|Walter Mart|Starmall|Sta\.? Lucia)/i;
const KNOWN_MALL = /(mall|plaza|center|centre|town|square|galleria|lifestyle|market|terminal|arcade|commercial)/i;

function venueFrom(e, ways) {
  const t = e.tags || {};
  const name = (t.name || '').trim();
  if (!name || t.shop !== 'mall') return null;
  let p = null;
  if (e.type === 'node') p = { lat: e.lat, lon: e.lon };
  else if (e.center) p = { lat: e.center.lat, lon: e.center.lon };
  else if (e.type === 'way' && e.geometry?.length) p = centroid(e.geometry.filter(Boolean));
  else if (e.type === 'relation') {
    const pts = [];
    for (const m of e.members || []) {
      const g = m.geometry || ways.get(m.ref)?.geometry;
      if (m.type === 'way' && g) pts.push(...g.filter(Boolean));
    }
    if (pts.length) p = centroid(pts);
  }
  if (!p || p.lat == null) return null;
  const q = BIG_MALL.test(name) ? 3 : KNOWN_MALL.test(name) ? 2 : 1;
  const area = t['addr:city'] || t['addr:municipality'] || t['is_in:city'] || '';
  return { id: `osm-${e.type[0]}${e.id}`, name, cat: 'mall', area, lat: +p.lat.toFixed(5), lon: +p.lon.toFixed(5), q, kind: e.type };
}

export function buildNetwork(osm, { bbox = REGION } = {}) {
  const rels = [], ways = new Map(), nodes = new Map();
  const mallEls = [];
  for (const e of osm.elements) {
    if (e.tags?.shop === 'mall') { mallEls.push(e); if (e.type !== 'way') continue; }
    if (e.type === 'relation') rels.push(e);
    else if (e.type === 'way') ways.set(e.id, e);
    else if (e.type === 'node') nodes.set(e.id, e);
  }

  const stops = { lat: [], lon: [], name: [] }; // name = index into names (many hail points share a road name)
  const names = [], nameIndex = new Map();
  const nameId = n => { if (!nameIndex.has(n)) { nameIndex.set(n, names.length); names.push(n); } return nameIndex.get(n); };
  const stopIndex = new Map();
  const addStop = (key, lat, lon, name) => {
    if (stopIndex.has(key)) return stopIndex.get(key);
    const i = stops.lat.length;
    stopIndex.set(key, i);
    stops.lat.push(Math.round(lat * 1e5));
    stops.lon.push(Math.round(lon * 1e5));
    stops.name.push(nameId(name));
    return i;
  };
  const inBox = p => p.lat >= bbox[0] && p.lat <= bbox[2] && p.lon >= bbox[1] && p.lon <= bbox[3];

  const routes = [], patterns = [];
  const skipped = { mode: 0, geometry: 0, stops: 0 };
  const seen = new Set();

  for (const rel of rels) {
    const tags = rel.tags || {};
    const mode = classify(tags);
    if (!mode) { skipped.mode++; continue; }
    const cfg = MODE[mode];
    const line = chain(rel.members, ways);
    if (!line || line.cum[line.cum.length - 1] < 300) { skipped.geometry++; continue; }
    const total = line.cum[line.cum.length - 1];

    // Official stops, in member order, projected onto the line (search moves forward to keep order on loops).
    const official = [];
    let cursor = 0;
    const seenNodes = new Set();
    for (const m of rel.members) {
      if (!/stop|platform/.test(m.role)) continue;
      let p = null, name = '', key = '';
      if (m.type === 'node') {
        const n = nodes.get(m.ref) || (m.lat != null ? { lat: m.lat, lon: m.lon } : null);
        if (!n) continue;
        p = { lat: n.lat, lon: n.lon };
        name = n.tags?.name || n.tags?.['name:en'] || '';
        key = 'n' + m.ref;
      } else if (m.type === 'way') {
        const w = ways.get(m.ref);
        const geom = (m.geometry || w?.geometry || []).filter(Boolean);
        if (!geom.length) continue;
        p = centroid(geom);
        name = w?.tags?.name || '';
        key = 'w' + m.ref;
      } else continue;
      if (seenNodes.has(key)) continue;
      seenNodes.add(key);
      const pr = project(line, p, Math.max(0, cursor - 5));
      if (pr.d > 250) continue; // stop not on this line
      cursor = pr.idx;
      official.push({ along: pr.along, lat: p.lat, lon: p.lon, name, key });
    }
    // Merge a stop_position and its platform (same place) into one stop, preferring the named one.
    official.sort((a, b) => a.along - b.along);
    const merged = [];
    for (const s of official) {
      const prev = merged[merged.length - 1];
      if (prev && s.along - prev.along < 60) {
        if (!prev.name && s.name) Object.assign(prev, { name: s.name, key: s.key, lat: s.lat, lon: s.lon });
        continue;
      }
      merged.push({ ...s });
    }

    let points = merged.map(s => ({ ...s, official: true }));
    if (cfg.hail) {
      for (let a = 0; a <= total; a += VIRTUAL_SPACING) {
        if (merged.some(s => Math.abs(s.along - a) < OFFICIAL_NEAR)) continue;
        const pt = pointAt(line, a);
        points.push({ along: a, lat: pt.lat, lon: pt.lon, name: pt.road ? `Along ${pt.road}` : '', key: `v${rel.id}_${Math.round(a)}` });
      }
      const end = pointAt(line, total);
      if (!points.some(s => total - s.along < 120)) points.push({ along: total, lat: end.lat, lon: end.lon, name: end.road ? `Along ${end.road}` : '', key: `v${rel.id}_end` });
      points.sort((a, b) => a.along - b.along);
    }
    // Stations without a name aren't usable as boarding points on rail lines.
    if (!cfg.hail) points = points.filter(p => p.name);
    // Name unnamed points by their road.
    for (const s of points) {
      if (!s.name) { const pt = pointAt(line, s.along); s.name = pt.road ? `Along ${pt.road}` : 'Unnamed stop'; }
    }
    points = points.filter(inBox);
    if (points.length < 2) { skipped.stops++; continue; }

    // Run times: distance along the line at the mode's speed, plus dwell at official stops.
    const t = [];
    let dwell = 0;
    for (let i = 0; i < points.length; i++) {
      if (i > 0 && points[i - 1].official) dwell += cfg.dwell;
      t.push(Math.round((points[i].along - points[0].along) / cfg.speed + dwell));
    }
    for (let i = 1; i < t.length; i++) if (t[i] <= t[i - 1]) t[i] = t[i - 1] + 5;

    const s = points.map(p => addStop(p.key, p.lat, p.lon, p.name));
    const sig = mode + '|' + s.join(',');
    if (seen.has(sig)) continue;
    seen.add(sig);

    const ref = (tags.ref || '').trim();
    routes.push({ n: ref, l: cleanName(tags), m: mode, osm: rel.id });
    const shape = shapeFor(line, points.map(p => p.along));
    patterns.push({ r: routes.length - 1, s, t, h: cfg.headway, ...shape });
  }

  // Malls from OSM, deduped (a mall is often mapped as both a node and an outline).
  const venues = [];
  const typeRank = { relation: 0, way: 1, node: 2 };
  const malls = mallEls.map(e => venueFrom(e, ways)).filter(v => v && v.q >= 2 && inBox(v))
    .sort((a, b) => typeRank[a.kind] - typeRank[b.kind]);
  for (const v of malls) {
    const key = v.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (venues.some(u => u.key === key && dist(u, v) < 600)) continue;
    venues.push({ ...v, key });
  }
  for (const v of venues) { delete v.key; delete v.kind; }

  const counts = {};
  for (const r of routes) counts[r.m] = (counts[r.m] || 0) + 1;
  return {
    network: {
      v: 3,
      source: 'OpenStreetMap contributors (ODbL). Route relations and malls for Greater Manila: jeepneys, buses, EDSA Carousel, LRT and MRT.',
      built: new Date().toISOString().slice(0, 10),
      osmBase: osm.osm3s?.timestamp_osm_base || null,
      region: bbox,
      venues,
      names,
      stops,
      routes,
      patterns,
    },
    stats: { relations: rels.length, routes: routes.length, stops: stops.lat.length, malls: venues.length, counts, skipped },
  };
}

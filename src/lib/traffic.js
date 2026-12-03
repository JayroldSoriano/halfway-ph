// Live traffic on top of Halfway's average-speed estimates.
// The app still plans every route on its own network; this only checks current road speeds
// on each person's road legs (jeep, bus, UV, Carousel) and adds the extra time traffic causes.
//
// Add ?demo-traffic to the URL to see the feature with simulated traffic (no API key needed).

const ROAD = new Set(['jeep', 'mjeep', 'bus', 'bgc', 'free', 'uv', 'p2p', 'carousel']);
const TTL = 150_000; // keep a reading for 2.5 minutes in the browser
// Jeepneys and buses stop often, so in moving traffic they run slower than the cars TomTom measures.
const VEHICLE_SHARE = 0.85;
// The EDSA Carousel has its own lane: car traffic slows it only a little.
const CAROUSEL_DAMPING = 0.3;

export const DEMO = typeof location !== 'undefined' && new URLSearchParams(location.search).has('demo-traffic');

let statusPromise = null;
const flows = new Map();

/** 'demo' with ?demo-traffic, true when the server has a key, else false. */
export function trafficAvailable() {
  if (DEMO) return Promise.resolve('demo');
  if (!statusPromise) {
    statusPromise = fetch('/api/traffic?kind=status')
      .then(r => (r.ok ? r.json() : { enabled: false }))
      .then(d => Boolean(d && d.enabled))
      .catch(() => false);
  }
  return statusPromise;
}

// Simulated speeds for the demo: EDSA and its approaches crawl, Ortigas and Pasig are slow, the rest flows.
function demoFlow(lon, lat) {
  const edsa = lon > 121.015 && lon < 121.062 && lat > 14.535 && lat < 14.66;
  const ortigas = lon > 121.055 && lon < 121.095 && lat > 14.565 && lat < 14.6;
  const wobble = Math.sin(lat * 900) + Math.cos(lon * 700);
  const current = edsa ? 6 + wobble : ortigas ? 12 + wobble : 34 + wobble;
  return Promise.resolve({ current, free: 45, confidence: 0.9, closed: false });
}

function flowAt(lon, lat, fresh) {
  if (DEMO) return demoFlow(lon, lat);
  const key = `${lat.toFixed(4)},${lon.toFixed(4)}`;
  const hit = flows.get(key);
  if (hit && !fresh && Date.now() - hit.at < TTL) return hit.p;
  const p = fetch(`/api/traffic?kind=flow&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`)
    .then(r => (r.ok ? r.json() : null))
    .catch(() => null);
  flows.set(key, { at: Date.now(), p });
  return p;
}

export const levelOf = ratio => (ratio >= 0.75 ? 'light' : ratio >= 0.5 ? 'moderate' : 'heavy');
const usable = f => f && f.current > 0 && f.free > 0 && (f.confidence == null || f.confidence >= 0.5);

// Sample positions along a leg's stop list: 3 points, or 5 on legs longer than 3 km.
function sampleIdx(n, km) {
  const k = km > 3 ? 5 : 3;
  return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / (k - 1))))];
}

async function liveLeg(leg, fresh) {
  // A driver's leg already carries live traffic from its routing request (see drive.js).
  if (leg.kind === 'drive') {
    if (leg.estimate || leg.delay == null) return null;
    const ratio = leg.sec > 0 ? Math.max(0, (leg.sec - leg.delay) / leg.sec) : 1;
    const heavy = leg.segs.some(sg => sg.level === 'heavy'), moderate = leg.segs.some(sg => sg.level === 'moderate');
    const level = heavy && leg.delay >= 300 ? 'heavy' : heavy || moderate ? 'moderate' : 'light';
    return { extra: 0, shown: leg.delay, ratio, level, segs: leg.segs };
  }
  if (leg.kind !== 'ride' || !ROAD.has(leg.mode) || !leg.path || leg.path.length < 2 || leg.km < 0.3) return null;
  const idx = sampleIdx(leg.path.length, leg.km);
  const read = await Promise.all(idx.map(i => flowAt(leg.path[i][0], leg.path[i][1], fresh)));
  const got = read.filter(usable);
  if (!got.length) return null;
  const closed = got.some(f => f.closed);
  const current = got.reduce((a, f) => a + f.current, 0) / got.length;
  const free = got.reduce((a, f) => a + f.free, 0) / got.length;
  const ratio = Math.min(1, current / free);

  const inVehicle = Math.max(60, leg.sec - (leg.wait || 0));
  const modelKmh = leg.km / (inVehicle / 3600);
  const trafficKmh = Math.max(3, current * VEHICLE_SHARE);
  let extra = 0;
  if (trafficKmh < modelKmh) {
    const slower = (leg.km / trafficKmh) * 3600 - inVehicle;
    extra = leg.mode === 'carousel' ? slower * CAROUSEL_DAMPING : slower;
  }
  extra = Math.min(extra, inVehicle * 2);

  // Color the line piece by piece: each stretch of the path takes the reading of its nearest sample.
  const pointLevel = read.map(f => (usable(f) ? (f.closed ? 'heavy' : levelOf(Math.min(1, f.current / f.free))) : null));
  const segs = [];
  for (let s = 0; s < idx.length; s++) {
    const from = s === 0 ? 0 : Math.round((idx[s - 1] + idx[s]) / 2);
    const to = s === idx.length - 1 ? leg.path.length - 1 : Math.round((idx[s] + idx[s + 1]) / 2);
    const lvl = pointLevel[s];
    if (to > from && lvl && lvl !== 'light') segs.push({ level: lvl, coords: leg.path.slice(from, to + 1) });
  }
  return { extra, ratio, level: closed ? 'closed' : levelOf(ratio), current: Math.round(current), segs };
}

/** Live check for every trip in a result: { trips: [{ legs: [live|null], extra, time }], checked, at, demo }. */
export async function liveResult(result, { fresh = false, predicted = false } = {}) {
  // For a later trip, today's traffic on jeepney and bus roads says nothing; only drivers' predicted routes count.
  const trips = await Promise.all(result.trips.map(async t => {
    const legs = await Promise.all(t.legs.map(l => (predicted && l.kind !== 'drive' ? null : liveLeg(l, fresh))));
    const extra = legs.reduce((a, l) => a + (l ? l.extra : 0), 0);
    return { legs, extra, time: t.time + extra };
  }));
  const checked = trips.reduce((a, t) => a + t.legs.filter(Boolean).length, 0);
  return { trips, checked, at: Date.now(), demo: DEMO, predicted };
}

/** Distance of a trip in km: rides plus walks. */
export const tripKm = t => t.legs.reduce((a, l) => a + (l.kind === 'ride' || l.kind === 'drive' ? l.km : (l.m || 0) / 1000), 0);

export const TRAFFIC_TILES = () => [`${location.origin}/api/traffic?kind=tile&z={z}&x={x}&y={y}`];

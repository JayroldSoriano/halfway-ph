// Live traffic on top of Halfway's average-speed estimates.
// The app still plans every route on its own network; this only checks current road speeds
// on each person's road legs (jeep, bus, UV, Carousel) and adds the extra time traffic causes.

const ROAD = new Set(['jeep', 'mjeep', 'bus', 'bgc', 'free', 'uv', 'p2p', 'carousel']);
const TTL = 150_000; // keep a reading for 2.5 minutes in the browser
// Jeepneys and buses stop often, so in moving traffic they run slower than the cars TomTom measures.
const VEHICLE_SHARE = 0.85;
// The EDSA Carousel has its own lane: car traffic slows it only a little.
const CAROUSEL_DAMPING = 0.3;

let statusPromise = null;
const flows = new Map();

export function trafficAvailable() {
  if (!statusPromise) {
    statusPromise = fetch('/api/traffic?kind=status')
      .then(r => (r.ok ? r.json() : { enabled: false }))
      .then(d => Boolean(d && d.enabled))
      .catch(() => false);
  }
  return statusPromise;
}

function flowAt(lon, lat, fresh) {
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

async function liveLeg(leg, fresh) {
  if (leg.kind !== 'ride' || !ROAD.has(leg.mode) || !leg.path || leg.path.length < 2 || leg.km < 0.3) return null;
  const pts = [leg.path[0], leg.path[Math.floor(leg.path.length / 2)], leg.path[leg.path.length - 1]];
  const got = (await Promise.all(pts.map(([lon, lat]) => flowAt(lon, lat, fresh))))
    .filter(f => f && f.current > 0 && f.free > 0 && (f.confidence == null || f.confidence >= 0.5));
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
  return { extra, ratio, level: closed ? 'closed' : levelOf(ratio), current: Math.round(current) };
}

/** Live check for every trip in a result: { trips: [{ legs: [live|null], extra, time }], checked, at }. */
export async function liveResult(result, { fresh = false } = {}) {
  const trips = await Promise.all(result.trips.map(async t => {
    const legs = await Promise.all(t.legs.map(l => liveLeg(l, fresh)));
    const extra = legs.reduce((a, l) => a + (l ? l.extra : 0), 0);
    return { legs, extra, time: t.time + extra };
  }));
  const checked = trips.reduce((a, t) => a + t.legs.filter(Boolean).length, 0);
  return { trips, checked, at: Date.now() };
}

export const TRAFFIC_TILES = () => [`${location.origin}/api/traffic?kind=tile&z={z}&x={x}&y={y}`];

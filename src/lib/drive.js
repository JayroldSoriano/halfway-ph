// Car mode: live driving routes for drivers, number coding, and the "a fairer spot is available" check.
import { DEMO } from './traffic.js';
import { DRIVE, PRIORITIES } from '../engine/engine.js';
import { dist } from '../engine/geo.js';

// ---- Time in Manila ------------------------------------------------------------------------------

/** Departure Date: now, or the "For later" value (a datetime-local string, read as Manila time). */
export function departAt(later) {
  if (!later) return new Date();
  const d = new Date(`${later}:00+08:00`);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export function manila(date) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Manila', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
    .formatToParts(date).reduce((a, p) => ({ ...a, [p.type]: p.value }), {});
  const day = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { day, hour: Number(parts.hour), minute: Number(parts.minute) };
}

// ---- Number coding (MMDA expanded UVVRP) --------------------------------------------------------
// Weekdays 7-10 AM and 5-8 PM by the plate's last digit; Makati runs 7 AM-7 PM. Suspended on holidays.
const CODING_DAY = { 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 3, 7: 4, 8: 4, 9: 5, 0: 5 };

/** Returns { day, hours } when the drive overlaps the plate's coding hours, else null. */
export function codingClash(plate, depart, driveSec, venue) {
  if (plate === '' || plate == null) return null;
  const d = CODING_DAY[Number(plate)];
  const start = manila(depart);
  if (start.day !== d) return null;
  const makati = /makati/i.test(`${venue.area || ''} ${venue.name || ''}`);
  const windows = makati ? [[7 * 60, 19 * 60]] : [[7 * 60, 10 * 60], [17 * 60, 20 * 60]];
  const a = start.hour * 60 + start.minute, b = a + driveSec / 60;
  const hit = windows.find(([w0, w1]) => a < w1 && b > w0);
  if (!hit) return null;
  const fmt = m => { const h = Math.floor(m / 60); return `${((h + 11) % 12) + 1} ${h < 12 ? 'AM' : 'PM'}`; };
  return { day: DAYS[d], hours: `${fmt(hit[0])} to ${fmt(hit[1])}`, makati };
}

// ---- Live driving routes ---------------------------------------------------------------------------

const routes = new Map();

function demoRoute(from, to) {
  // Simulated: a gently bent line, slow through the EDSA corridor and Ortigas.
  const n = 24, pts = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, bend = Math.sin(f * Math.PI) * 0.004;
    pts.push([from[1] + (to[1] - from[1]) * f + bend, from[0] + (to[0] - from[0]) * f - bend]);
  }
  const slow = ([lon, lat]) => (lon > 121.015 && lon < 121.062 && lat > 14.535 && lat < 14.66 ? 'heavy'
    : lon > 121.055 && lon < 121.095 && lat > 14.565 && lat < 14.6 ? 'moderate' : null);
  const jams = [];
  pts.forEach((p, i) => {
    const lv = slow(p);
    if (!lv || i === pts.length - 1) return;
    const last = jams[jams.length - 1];
    if (last && last.level === lv && last.to === i) last.to = i + 1; else jams.push({ from: i, to: i + 1, level: lv });
  });
  const m = (dist(from[0], from[1], to[0], to[1]) * DRIVE.detour);
  const base = (m / 1000 / 24) * 3600;
  const jamShare = jams.reduce((a, j) => a + (j.to - j.from), 0) / n;
  const delay = Math.round(base * jamShare * 1.6);
  return Promise.resolve({ source: 'demo', sec: Math.round(base + delay), m: Math.round(m), delay, pts, jams, tolls: [] });
}

function fetchRoute(from, to, depart, avoid) {
  if (DEMO) return demoRoute(from, to);
  const key = [from.map(x => x.toFixed(4)).join(','), to.map(x => x.toFixed(4)).join(','), depart || '', avoid ? 1 : 0].join('|');
  const hit = routes.get(key);
  if (hit && Date.now() - hit.at < 150_000) return hit.p;
  const params = new URLSearchParams({ kind: 'route', from: from.map(x => x.toFixed(4)).join(','), to: to.map(x => x.toFixed(4)).join(',') });
  if (depart) params.set('depart', depart);
  if (avoid) params.set('avoid', '1');
  const p = fetch(`/api/traffic?${params}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  routes.set(key, { at: Date.now(), p });
  return p;
}

const lineKm = pts => pts.reduce((a, p, i) => (i ? a + dist(pts[i - 1][1], pts[i - 1][0], p[1], p[0]) / 1000 : 0), 0);

/** A driver's trip rebuilt from a live route: real drive time, distance, gas, traffic and tolls. */
function withLive(trip, r, person, fuelPrice) {
  if (!r || !r.pts || r.pts.length < 2) return trip;
  const [drive, park, walk] = trip.legs;
  const km = r.m / 1000;
  const gas = (km / (person.kmpl || DRIVE.defaultKmpl)) * fuelPrice;
  const segs = r.jams.map(j => ({ level: j.level, coords: r.pts.slice(j.from, j.to + 1) })).filter(s => s.coords.length > 1);
  const tollKm = r.tolls.reduce((a, t) => a + lineKm(r.pts.slice(t.from, t.to + 1)), 0);
  const live = { ...drive, km, gas, sec: r.sec, estimate: false, path: r.pts, delay: r.delay, segs, tollKm, source: r.source };
  return { ...trip, time: r.sec + park.sec + walk.sec, fare: gas, gas, legs: [live, park, walk] };
}

/**
 * Live driving routes for every driver in every result (one request per driver per spot, cached).
 * Returns results with the drivers' trips replaced, or the same results when nothing could be fetched.
 */
export async function liveDriving(results, people, { later, fuelPrice }) {
  const depart = later ? departAt(later).toISOString() : null;
  const out = await Promise.all(results.map(async res => {
    const trips = await Promise.all(res.trips.map(async (t, i) => {
      if (!t.driver) return t;
      const p = people[i], leg = t.legs[0];
      const r = await fetchRoute([p.lat, p.lon], leg.toLL, depart, p.avoidTolls);
      return withLive(t, r, p, fuelPrice);
    }));
    const T = trips.map(t => t.time);
    return { ...res, trips, tMax: Math.max(...T) / 60, gap: (Math.max(...T) - Math.min(...T)) / 60 };
  }));
  const fetched = out.some(r => r.trips.some(t => t.driver && t.legs[0].estimate === false));
  return fetched ? out : null;
}

/** After live times, is another spot now clearly better? Returns its index, or -1. */
export function betterSpot(results, priority) {
  if (!results || results.length < 2) return -1;
  const w = PRIORITIES[priority] || PRIORITIES.fair;
  const score = r => {
    const T = r.trips.map(t => t.time / 60);
    const max = Math.max(...T), min = Math.min(...T), sum = T.reduce((a, b) => a + b, 0);
    return w.max * max + w.gap * (max - min) + w.sum * sum;
  };
  const best = results.reduce((b, r, i) => (score(r) < score(results[b]) ? i : b), 0);
  if (best === 0) return -1;
  const m0 = Math.max(...results[0].trips.map(t => t.time)), m1 = Math.max(...results[best].trips.map(t => t.time));
  return m0 - m1 > 300 ? best : -1;
}

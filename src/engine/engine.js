// Halfway PH routing + scoring engine. Pure JS: runs in a Web Worker and in Node for tests.
import { dist, walkSeconds, Grid } from './geo.js';
import { legFare } from './fares.js';

const RAIL = new Set(['lrt1', 'lrt2', 'mrt3']);
const ROAD = new Set(['jeep', 'mjeep', 'bus', 'bgc', 'free', 'uv', 'p2p', 'carousel']);
// Rush-hour slowdown by mode. The EDSA Carousel runs in its own lane, so it slows less.
const RUSH = { carousel: 1.15, p2p: 1.35 };
const LINE = { lrt1: 'LRT-1', lrt2: 'LRT-2', mrt3: 'MRT-3' };

const ACCESS_WALK_M = 900;      // walk to/from transit
const ACCESS_TRIKE_M = 3500;    // beyond walking: tricycle / pedicab / habal-habal
const TRANSFER_WALK_M = 450;    // walking between stops when changing rides
const EGRESS_M = 900;           // stop to venue
const MAX_RIDES = 4;
const RAIL_ACCESS_S = 150;      // stairs, ticketing, security check
const TRIKE_SPEED = 3.5;        // m/s incl. waiting for a ride
const RIDE_PENALTY_S = 240;     // each extra ride feels worse than its minutes

export function cleanStopName(name) {
  return name
    .replace(/,\s*(Manila|Lungsod ng [A-Za-zñ ]+, Manila)$/i, '')
    .replace(/,\s*Manila,\s*Manila$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+,/g, ',')
    .trim();
}

const isRealName = s => !!s && /[A-Za-z]{2}/.test(s) && !/^(unnamed stop|stop|bus stop)$/i.test(s);
export function cleanRouteName(s) {
  return (s || '')
    .replace(/^((modern\s+)?(puj|jeepney|city\s+bus|bus)\s+)?route\s*[A-Z]?\d+[A-Z]?\s*:\s*/i, '')
    .replace(/\)\s*$/, m => (s.includes('(') ? m : ''))
    .trim();
}

export class Engine {
  constructor(net, venues, parking = null) {
    this.routes = net.routes;
    this.patterns = net.patterns;
    const n = net.stops.lat.length;
    this.n = n;
    this.lat = Float64Array.from(net.stops.lat, v => v / 1e5);
    this.lon = Float64Array.from(net.stops.lon, v => v / 1e5);
    // v2 networks store stop names as indices into a shared names table
    const rawNames = net.names ? net.stops.name.map(i => net.names[i]) : net.stops.name;
    this.names = rawNames.map(cleanStopName);
    this.grid = new Grid(this.lat, this.lon);
    // Stops OSM leaves unnamed get a name from the closest named stop, so directions never say "Unnamed stop".
    const named = i => isRealName(this.names[i]) && !this.names[i].startsWith('near ');
    for (let i = 0; i < n; i++) {
      if (isRealName(this.names[i])) continue;
      const near = this.grid.near(this.lat[i], this.lon[i], 400).find(([j]) => j !== i && named(j));
      const nm = near && this.names[near[0]];
      this.names[i] = !nm ? 'an unmarked stop' : nm.startsWith('Along ') ? nm : `near ${nm}`;
    }
    // Route names: drop "Route 12:" style prefixes and stray brackets left in OSM names.
    this.routes = this.routes.map(r => ({ ...r, l: cleanRouteName(r.l) }));

    // stop -> [patternIndex, position]
    this.through = Array.from({ length: n }, () => []);
    this.patterns.forEach((p, pi) => p.s.forEach((s, pos) => this.through[s].push(pi, pos)));

    // rail info per pattern
    for (const p of this.patterns) {
      p.mode = this.routes[p.r].m;
      p.wait = Math.min(p.h / 2, 600) + (RAIL.has(p.mode) ? RAIL_ACCESS_S : 0);
      // Road shape (network v3+): decode the delta-encoded lon/lat, so rides draw along the road.
      if (p.g && p.a) {
        const shape = new Array(p.g.length / 2);
        let lon = 0, lat = 0;
        for (let k = 0; k < p.g.length; k += 2) { lon += p.g[k]; lat += p.g[k + 1]; shape[k / 2] = [lon / 1e5, lat / 1e5]; }
        p.shape = shape;
        delete p.g;
      }
      p.cumKm = [0];
      for (let i = 1; i < p.s.length; i++) {
        const a = p.s[i - 1], b = p.s[i];
        p.cumKm.push(p.cumKm[i - 1] + dist(this.lat[a], this.lon[a], this.lat[b], this.lon[b]) / 1000);
      }
    }

    // walking transfers
    this.foot = Array.from({ length: n }, () => []);
    for (let s = 0; s < n; s++) {
      for (const [t, d] of this.grid.near(this.lat[s], this.lon[s], TRANSFER_WALK_M)) {
        if (t !== s) this.foot[s].push(t, d);
      }
    }

    // rail stations become venues too
    const stationSeen = new Set();
    const stations = [];
    this.patterns.forEach(p => {
      if (!RAIL.has(p.mode)) return;
      p.s.forEach(s => {
        if (!isRealName(this.names[s]) || /^(Along|near) /.test(this.names[s]) || this.names[s] === 'an unmarked stop') return;
        const base = this.names[s].replace(/\s*(LRT|MRT)(-?\d)?\s*(Station)?$/i, '').replace(/\s+Station$/i, '').trim();
        const key = p.mode + '|' + base.toLowerCase();
        if (stationSeen.has(key)) return;
        stationSeen.add(key);
        stations.push({
          id: 'st-' + p.mode + '-' + s,
          name: `${base} (${LINE[p.mode]})`,
          cat: 'station',
          area: LINE[p.mode] + ' station',
          lat: this.lat[s],
          lon: this.lon[s],
          q: 1,
        });
      });
    });
    // Malls come from OpenStreetMap when the network has them; the curated list then only adds parks and landmarks.
    const osmMalls = Array.isArray(net.venues) && net.venues.length > 20 ? net.venues : null;
    const curated = osmMalls ? venues.filter(v => v.cat !== 'mall') : venues;
    this.venues = [...(osmMalls || []), ...curated, ...stations];
    for (const v of this.venues) v.egress = this.grid.near(v.lat, v.lon, EGRESS_M);
    // Parking for drivers: [code, lat, lon], code 1 = on-site, 2 = nearby. Big malls without OSM data are "likely".
    const pk = parking?.venues || {};
    for (const v of this.venues) {
      const hit = pk[v.id];
      if (hit) v.pk = { kind: hit[0] === 1 ? 'onsite' : 'nearby', lat: hit[1] / 1e5, lon: hit[2] / 1e5 };
      else if (v.cat === 'mall' && v.q >= 2) v.pk = { kind: 'likely', lat: v.lat, lon: v.lon };
    }
  }

  lineStations(mode) {
    let max = 0;
    for (const p of this.patterns) if (p.mode === mode) max = Math.max(max, p.s.length);
    return max;
  }

  /**
   * One-to-all frequency-based RAPTOR from an origin point.
   * @returns rounds: [{ arr: Float64Array, par: Array }]
   */
  search(origin, opts = {}) {
    const roadMult = opts.rush ? 1.45 : 1.0;
    const n = this.n;
    const best = new Float64Array(n).fill(Infinity);
    const rounds = [];

    const arr0 = new Float64Array(n).fill(Infinity);
    const par0 = new Array(n);
    let access = this.grid.near(origin.lat, origin.lon, ACCESS_WALK_M);
    let trike = false;
    if (access.length === 0) {
      access = this.grid.near(origin.lat, origin.lon, ACCESS_TRIKE_M).slice(0, 25);
      trike = true;
    }
    let marked = new Set();
    for (const [s, d] of access) {
      const t = trike ? (d * 1.3) / TRIKE_SPEED + 300 : walkSeconds(d);
      if (t < arr0[s]) {
        arr0[s] = t; best[s] = Math.min(best[s], t);
        par0[s] = { kind: trike ? 'trike' : 'walk', m: d };
        marked.add(s);
      }
    }
    rounds.push({ arr: arr0, par: par0 });

    for (let k = 1; k <= MAX_RIDES && marked.size; k++) {
      const prev = rounds[k - 1].arr;
      const arr = new Float64Array(n).fill(Infinity);
      const par = new Array(n);
      // collect patterns to scan, from their earliest marked position
      const q = new Map();
      for (const s of marked) {
        const th = this.through[s];
        for (let i = 0; i < th.length; i += 2) {
          const pi = th[i], pos = th[i + 1];
          const cur = q.get(pi);
          if (cur === undefined || pos < cur) q.set(pi, pos);
        }
      }
      const improved = new Set();
      for (const [pi, start] of q) {
        const p = this.patterns[pi];
        const mult = ROAD.has(p.mode) && opts.rush ? (RUSH[p.mode] ?? roadMult) : 1;
        let boardPos = -1, boardKey = Infinity; // boardKey = boardTime - t[boardPos]*mult
        for (let i = start; i < p.s.length; i++) {
          const s = p.s[i];
          if (boardPos >= 0) {
            const t = boardKey + p.t[i] * mult;
            if (t < arr[s] && t < best[s]) {
              arr[s] = t; best[s] = t;
              par[s] = { kind: 'ride', p: pi, from: boardPos, to: i };
              improved.add(s);
            }
          }
          if (prev[s] < Infinity) {
            const key = prev[s] + p.wait - p.t[i] * mult;
            if (key < boardKey) { boardKey = key; boardPos = i; }
          }
        }
      }
      // walking transfers (one hop, from stops reached by a ride this round)
      const afterFoot = new Set(improved);
      for (const s of improved) {
        const f = this.foot[s];
        for (let i = 0; i < f.length; i += 2) {
          const t2 = f[i], d = f[i + 1];
          const t = arr[s] + walkSeconds(d);
          if (t < arr[t2] && t < best[t2]) {
            arr[t2] = t; best[t2] = t;
            par[t2] = { kind: 'xfer', from: s, m: d };
            afterFoot.add(t2);
          }
        }
      }
      rounds.push({ arr, par });
      marked = afterFoot;
    }
    return { rounds, origin, trike, noAccess: access.length === 0 };
  }

  /** Best way to reach a venue from a search result. */
  reach(res, venue, discounted) {
    const { rounds, origin } = res;
    let bestOpt = null;
    const direct = dist(origin.lat, origin.lon, venue.lat, venue.lon);
    if (direct <= 1500) {
      const t = walkSeconds(direct);
      bestOpt = { cost: t, time: t, k: 0, stop: -1, egress: direct };
    }
    for (let k = 1; k < rounds.length; k++) {
      const arr = rounds[k].arr;
      for (const [s, d] of venue.egress) {
        if (arr[s] === Infinity) continue;
        const time = arr[s] + walkSeconds(d);
        const cost = time + RIDE_PENALTY_S * (k - 1);
        if (!bestOpt || cost < bestOpt.cost) bestOpt = { cost, time, k, stop: s, egress: d };
      }
    }
    if (!bestOpt) return null;
    const legs = this.legs(res, bestOpt, venue, discounted);
    const fare = legs.reduce((a, l) => a + (l.fare || 0), 0);
    const fareUnknown = legs.some(l => l.fare === null);
    const rides = legs.filter(l => l.kind === 'ride').length;
    return { time: bestOpt.time, fare, fareUnknown, rides, legs };
  }

  legs(res, opt, venue, discounted) {
    const { rounds, origin } = res;
    if (opt.k === 0) {
      return [{ kind: 'walk', m: opt.egress, sec: opt.time, to: venue.name, final: true }];
    }
    const out = [];
    let s = opt.stop, k = opt.k;
    out.push({ kind: 'walk', m: opt.egress, sec: walkSeconds(opt.egress), to: venue.name, final: true });
    let guard = 0;
    while (k > 0 && guard++ < 50) {
      const par = rounds[k].par[s];
      if (!par) break;
      if (par.kind === 'xfer') {
        out.push({ kind: 'walk', m: par.m, sec: walkSeconds(par.m), to: this.names[s], xfer: true });
        s = par.from;
        continue;
      }
      const p = this.patterns[par.p];
      const route = this.routes[p.r];
      const fromStop = p.s[par.from];
      const km = p.cumKm[par.to] - p.cumKm[par.from];
      const stations = par.to - par.from + 1;
      const fare = legFare(p.mode, km, stations, this.lineStations(p.mode), discounted);
      const terminus = this.names[p.s[p.s.length - 1]];
      const startT = rounds[k - 1].arr[fromStop];
      out.push({
        kind: 'ride', mode: p.mode, route: route.n || route.l, routeLong: route.l,
        from: this.names[fromStop], to: this.names[s], toward: terminus,
        stops: par.to - par.from, km, fare,
        sec: rounds[k].arr[s] - startT, wait: p.wait,
        fromLL: [this.lat[fromStop], this.lon[fromStop]], toLL: [this.lat[s], this.lon[s]],
        path: p.shape && p.a[par.to] > p.a[par.from] ? p.shape.slice(p.a[par.from], p.a[par.to] + 1)
          : p.s.slice(par.from, par.to + 1).map(i => [this.lon[i], this.lat[i]]),
        // Where OSM is missing part of the route, the path jumps; the map draws those pieces dashed.
        gaps: p.shape && p.x ? gapsIn(p.x, p.a[par.from], p.a[par.to]) : undefined,
      });
      s = fromStop;
      k -= 1;
    }
    const first = rounds[0].par[s];
    if (first) {
      out.push({
        kind: first.kind === 'trike' ? 'trike' : 'walk', m: first.m,
        sec: rounds[0].arr[s], to: this.names[s], fare: first.kind === 'trike' ? null : 0,
      });
    }
    return out.reverse();
  }
}

export const PRIORITIES = {
  fair: { max: 1.0, gap: 0.8, sum: 0.2, fare: 0.15, ride: 3, venue: 2.5 },
  fast: { max: 0.5, gap: 0.2, sum: 1.0, fare: 0.1, ride: 2, venue: 2 },
  cheap: { max: 0.4, gap: 0.3, sum: 0.2, fare: 1.2, ride: 2, venue: 1.5 },
};

/**
 * @param {Engine} engine
 * @param {{lat:number, lon:number, discounted?:boolean, name:string}[]} people
 * @param {{priority?:string, category?:string, rush?:boolean}} opts
 */
// Driving, estimated without any API: road distance is about 1.35x the straight line,
// at an average speed for the time of day. The app replaces this with a live route for the top spots.
export const DRIVE = { detour: 1.35, startSec: 120, parkSec: 300, defaultKmpl: 10, defaultFuel: 65 };
export function driveSpeed(when) {
  // when: { day: 0-6 (Sun=0), hour: 0-23 } in Manila time, or null for "now" handled by the caller
  if (!when) return 22;
  const { day, hour } = when;
  const weekday = day >= 1 && day <= 5;
  if (weekday && ((hour >= 7 && hour < 10) || (hour >= 17 && hour < 20))) return 14;
  if (hour >= 22 || hour < 6) return 34;
  return 22;
}

export function driveTrip(p, v, opts = {}) {
  const park = v.pk || null;
  const to = park ? park : v;
  const km = (dist(p.lat, p.lon, to.lat, to.lon) / 1000) * DRIVE.detour;
  const kmh = opts.rush ? Math.min(14, driveSpeed(opts.when)) : driveSpeed(opts.when);
  // The first ~12 km are city streets; anything longer usually uses an expressway (NLEX, SLEX, CAVITEX, Skyway).
  const city = Math.min(km, 12), far = km - city;
  const hwy = opts.rush || kmh <= 14 ? 40 : 60;
  const driveSec = (city / kmh + far / hwy) * 3600 + DRIVE.startSec;
  const walkM = park && park.kind !== 'likely' ? dist(to.lat, to.lon, v.lat, v.lon) : 120;
  const walkSec = walkSeconds(walkM);
  const gas = (km / (p.kmpl || DRIVE.defaultKmpl)) * (opts.fuelPrice || DRIVE.defaultFuel);
  return {
    driver: true, time: driveSec + DRIVE.parkSec + walkSec, fare: gas, fareUnknown: false, rides: 0, gas,
    legs: [
      { kind: 'drive', km, sec: driveSec, estimate: true, fromLL: [p.lat, p.lon], toLL: [to.lat, to.lon],
        path: [[p.lon, p.lat], [to.lon, to.lat]], parking: park ? park.kind : null, gas },
      { kind: 'park', sec: DRIVE.parkSec, parking: park ? park.kind : null },
      { kind: 'walk', m: walkM, sec: walkSec, to: v.name, final: true },
    ],
  };
}

/** Gap ranges ([start, end] pairs in the pattern's shape) that fall in vertices i0..i1, relative to i0. */
function gapsIn(x, i0, i1) {
  const out = [];
  for (let k = 0; k < x.length; k += 2) {
    const s = Math.max(x[k], i0), e = Math.min(x[k + 1], i1);
    if (e > s) out.push([s - i0, e - i0]);
  }
  return out.length ? out : undefined;
}

export function solve(engine, people, opts = {}) {
  const w = PRIORITIES[opts.priority || 'fair'];
  const cat = opts.category || 'mall';
  const drivers = people.some(p => p.mode === 'car');
  const searches = people.map(p => (p.mode === 'car' ? null : engine.search(p, opts)));

  // Candidate prefilter: inside the group's bounding box padded by ~3 km, then the 60 with lowest max distance.
  const lats = people.map(p => p.lat), lons = people.map(p => p.lon);
  const pad = 0.03;
  const box = [Math.min(...lats) - pad, Math.max(...lats) + pad, Math.min(...lons) - pad, Math.max(...lons) + pad];
  const parkOk = v => !drivers || !opts.needsParking || !!v.pk;
  let cands = engine.venues.filter(v =>
    (cat === 'any' ? true : v.cat === cat) && parkOk(v) &&
    v.lat >= box[0] && v.lat <= box[1] && v.lon >= box[2] && v.lon <= box[3]);
  if (cands.length < 5) cands = engine.venues.filter(v => (cat === 'any' || v.cat === cat) && parkOk(v));
  cands = cands
    .map(v => ({ v, d: Math.max(...people.map(p => dist(p.lat, p.lon, v.lat, v.lon))) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 60)
    .map(x => x.v);

  const rows = [];
  const reachable = people.map(() => 0);
  for (const v of cands) {
    const trips = searches.map((s, i) => (s ? engine.reach(s, v, people[i].discounted) : driveTrip(people[i], v, opts)));
    trips.forEach((t, i) => { if (t) reachable[i]++; });
    if (trips.some(t => !t)) continue;
    rows.push({ v, trips });
  }
  // With a driver in the group, each person's spending counts against their own cheapest option,
  // so a driver's gas money doesn't drown out a commuter's fare.
  const minCost = people.map((_, i) => Math.min(...rows.map(r => r.trips[i].fare)));
  const scored = [];
  for (const { v, trips } of rows) {
    const T = trips.map(t => t.time / 60);
    const F = drivers ? trips.map((t, i) => (t.fare / Math.max(minCost[i], 20)) * 25) : trips.map(t => t.fare);
    const X = trips.map(t => Math.max(0, t.rides - 1));
    const tMax = Math.max(...T), tMin = Math.min(...T);
    const score = w.max * tMax + w.gap * (tMax - tMin) + w.sum * T.reduce((a, b) => a + b, 0)
      + w.fare * F.reduce((a, b) => a + b, 0) + w.ride * X.reduce((a, b) => a + b, 0) - w.venue * v.q;
    scored.push({ venue: strip(v), trips, score, tMax, gap: tMax - tMin, fareTotal: trips.reduce((a, t) => a + t.fare, 0) });
  }
  scored.sort((a, b) => a.score - b.score);

  // Pick + diverse alternatives (>= 1.2 km from anything already chosen).
  const chosen = [];
  for (const s of scored) {
    if (chosen.every(c => dist(c.venue.lat, c.venue.lon, s.venue.lat, s.venue.lon) >= 1200)) chosen.push(s);
    if (chosen.length >= 5) break;
  }
  // When nothing works, say who is out of reach, so the app can name them instead of a generic message.
  const stuck = chosen.length ? [] : people.map((_, i) => i).filter(i => reachable[i] === 0)
    .map(i => ({ i, why: searches[i]?.noAccess ? 'no_transit' : 'no_route' }));
  return { results: chosen, considered: scored.length, trike: searches.map(s => (s ? s.trike : false)), stuck };
}

function strip(v) {
  const { egress, ...rest } = v;
  return rest;
}

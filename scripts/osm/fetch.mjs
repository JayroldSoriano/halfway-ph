// Downloads Metro Manila public transport route relations from OpenStreetMap (Overpass API)
// and writes the routing network to public/data/network.json.
// Run by the weekly GitHub Action and on demand: `npm run data`.
import fs from 'node:fs';
import { parkingPoints, assignParking } from './parking.mjs';
import path from 'node:path';
import { buildNetwork } from './build-network.js';
import { oplToElements } from './opl.js';
import { REGION_OVERPASS } from './region.js';

const BBOX = REGION_OVERPASS; // south,west,north,east
const SEL = `rel["type"="route"]["route"~"^(bus|share_taxi|minibus|light_rail|subway|train)$"](${BBOX})`;
const CHUNK = 80; // relations per geometry request: one big request tends to time out or get cut off

const MIRRORS = [
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
let preferred = 0; // stick with the mirror that last answered

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.join(here, '..', '..');

async function query(q) {
  let lastErr;
  const order = [...MIRRORS.slice(preferred), ...MIRRORS.slice(0, preferred)];
  for (const url of order) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json', 'User-Agent': 'halfway-ph/1.0 (https://github.com/JayroldSoriano/halfway-ph)' },
          body: 'data=' + encodeURIComponent(q),
          signal: AbortSignal.timeout(240_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const text = await res.text();
        if (!text.startsWith('{')) throw new Error('server busy: ' + (text.match(/<strong[^>]*>Error<\/strong>:([^<]*)/)?.[1] || text.slice(0, 80)).trim());
        const json = JSON.parse(text);
        if (!json.elements?.length) throw new Error('empty result');
        console.log(`  ${url}: ${json.elements.length} elements`);
        preferred = MIRRORS.indexOf(url);
        return json;
      } catch (e) {
        lastErr = e;
        console.warn(`  ${url} attempt ${attempt} failed: ${e.message}`);
        await new Promise(r => setTimeout(r, 15000 * attempt)); // busy mirrors often recover within a minute
      }
    }
  }
  throw lastErr;
}

async function download() {
  if (process.env.OSM_FILE) return JSON.parse(fs.readFileSync(process.env.OSM_FILE, 'utf8'));
  if (process.env.OPL_FILE) {
    // Geofabrik extract filtered with osmium (see .github/workflows/refresh-osm.yml).
    const lines = fs.readFileSync(process.env.OPL_FILE, 'utf8').split('\n');
    return { osm3s: { timestamp_osm_base: process.env.OSM_BASE || null }, elements: oplToElements(lines) };
  }
  const idsRes = await query(`[out:json][timeout:180];${SEL};out ids;`);
  const ids = idsRes.elements.map(e => e.id);
  console.log(`${ids.length} route relations`);
  const elements = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const res = await query(`[out:json][timeout:240];rel(id:${part.join(',')});out geom;`);
    elements.push(...res.elements);
  }
  elements.push(...(await query(`[out:json][timeout:240];${SEL}->.r;way(r.r);out tags;`)).elements);
  elements.push(...(await query(`[out:json][timeout:240];${SEL}->.r;node(r.r);out body;`)).elements);
  elements.push(...(await query(`[out:json][timeout:180];nwr["shop"="mall"]["name"](${BBOX});out center tags;`)).elements);
  try {
    elements.push(...(await query(`[out:json][timeout:180];nwr["amenity"="parking"]["access"!~"private|no"](${BBOX});out center tags;`)).elements);
  } catch (e) { console.warn('parking query failed, keeping the previous parking.json:', e.message); }
  return { osm3s: idsRes.osm3s, elements };
}

const osm = await download();
const { network, stats } = buildNetwork(osm);
console.log(JSON.stringify(stats));
if (stats.routes < 300) throw new Error(`Only ${stats.routes} routes built; refusing to overwrite the network.`);
const dest = path.join(root, 'public', 'data', 'network.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(network));
console.log(`wrote ${dest} (${(fs.statSync(dest).size / 1024).toFixed(0)} KB), OSM data as of ${network.osmBase}`);

// Parking lots near each venue, for drivers.
const points = parkingPoints(osm.elements);
if (points.length > 500) {
  const pk = assignParking(network, points);
  const pdest = path.join(root, 'public', 'data', 'parking.json');
  fs.writeFileSync(pdest, JSON.stringify(pk));
  console.log(`wrote ${pdest}: ${Object.keys(pk.venues).length} venues with parking from ${points.length} lots`);
} else console.warn(`only ${points.length} parking lots found; parking.json left as is`);

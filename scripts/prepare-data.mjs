// Runs before `vite build`. The routing network (public/data/network.json) is committed to the repo and
// refreshed weekly from OpenStreetMap by .github/workflows/refresh-osm.yml. If it's missing (fresh clone
// without it, or a deploy that didn't include it), build it now from Overpass.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const here = path.dirname(new URL(import.meta.url).pathname);
const dest = path.join(here, '..', 'public', 'data', 'network.json');
if (fs.existsSync(dest) && fs.statSync(dest).size > 100_000) {
  const net = JSON.parse(fs.readFileSync(dest, 'utf8'));
  console.log(`network.json present: ${net.routes.length} routes, OSM data as of ${net.osmBase}`);
} else {
  execFileSync(process.execPath, [path.join(here, 'osm', 'fetch.mjs')], { stdio: 'inherit' });
}

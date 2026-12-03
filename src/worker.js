import { Engine, solve } from './engine/engine.js';
import { VENUES } from './data/venues.js';

let engine = null;
// Parking is optional: without it, drivers still get results, just without parking labels.
const parking = fetch('/data/parking.json').then(r => (r.ok ? r.json() : null)).catch(() => null);
const ready = fetch('/data/network.json')
  .then(r => {
    if (!r.ok) throw new Error('Could not load transit data (' + r.status + ')');
    return r.json();
  })
  .then(async net => {
    engine = new Engine(net, VENUES, await parking);
    self.postMessage({ type: 'ready', venues: engine.venues.map(({ egress, ...v }) => v), meta: { osmBase: net.osmBase, built: net.built, routes: net.routes.length } });
  })
  .catch(err => self.postMessage({ type: 'error', message: err.message }));

self.onmessage = async e => {
  const { id, people, opts } = e.data;
  await ready;
  if (!engine) return;
  try {
    const t0 = performance.now();
    const res = solve(engine, people, opts);
    self.postMessage({ type: 'result', id, res, ms: performance.now() - t0 });
  } catch (err) {
    self.postMessage({ type: 'error', id, message: err.message });
  }
};

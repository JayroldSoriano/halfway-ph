// Parses osmium's OPL text format into Overpass-style elements, so buildNetwork() can take either source.
// Produce the input with:
//   osmium tags-filter manila.osm.pbf r/type=route -o routes.osm.pbf
//   osmium cat routes.osm.pbf -f opl,add_metadata=false -o routes.opl
// (tags-filter adds every member and every node of member ways.)

const unescape = s => s.replace(/%([0-9a-fA-F]+)%/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));

function parseTags(s) {
  const tags = {};
  if (!s) return tags;
  for (const kv of s.split(',')) {
    const i = kv.indexOf('=');
    if (i < 0) continue;
    tags[unescape(kv.slice(0, i))] = unescape(kv.slice(i + 1));
  }
  return tags;
}

/** @param {Iterable<string>} lines OPL lines */
export function oplToElements(lines) {
  const nodes = new Map();
  const ways = [];
  const rels = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const type = line[0];
    const fields = line.split(' ');
    const id = Number(fields[0].slice(1));
    let tags = {}, x = null, y = null, nds = null, members = null;
    for (const f of fields.slice(1)) {
      const k = f[0], v = f.slice(1);
      if (k === 'T') tags = parseTags(v);
      else if (k === 'x') x = v ? Number(v) : null;
      else if (k === 'y') y = v ? Number(v) : null;
      else if (k === 'N') nds = v ? v.split(',').map(n => Number(n.slice(1))) : [];
      else if (k === 'M') members = v ? v.split(',').map(m => {
        const at = m.indexOf('@');
        return { type: { n: 'node', w: 'way', r: 'relation' }[m[0]], ref: Number(m.slice(1, at)), role: unescape(m.slice(at + 1)) };
      }) : [];
    }
    if (type === 'n') nodes.set(id, { type: 'node', id, lat: y, lon: x, tags });
    else if (type === 'w') ways.push({ id, tags, nds: nds || [] });
    else if (type === 'r') rels.push({ type: 'relation', id, tags, members: members || [] });
  }
  const elements = [];
  const wayById = new Map();
  for (const w of ways) {
    const geometry = w.nds.map(n => nodes.get(n)).filter(n => n && n.lat != null).map(n => ({ lat: n.lat, lon: n.lon }));
    const el = { type: 'way', id: w.id, tags: w.tags, geometry };
    wayById.set(w.id, el);
    elements.push(el);
  }
  for (const r of rels) {
    for (const m of r.members) {
      if (m.type === 'node') { const n = nodes.get(m.ref); if (n) { m.lat = n.lat; m.lon = n.lon; } }
    }
    elements.push(r);
  }
  // Only nodes that carry tags matter (stop names); untagged way nodes are already folded into geometry.
  for (const n of nodes.values()) if (Object.keys(n.tags).length) elements.push(n);
  return elements;
}

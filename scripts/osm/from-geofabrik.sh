#!/usr/bin/env bash
# Build public/data/network.json from Geofabrik's Philippines extract on your own machine.
# Needs osmium-tool (macOS: brew install osmium-tool; Ubuntu: sudo apt install osmium-tool) and Node 20+.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .osm && cd .osm
curl -fL --retry 2 -o ph.osm.pbf https://download.geofabrik.de/asia/philippines-latest.osm.pbf
osmium extract -b 120.7,14.1,121.4,15.0 ph.osm.pbf -o mm.osm.pbf --overwrite
osmium tags-filter mm.osm.pbf r/type=route nwr/shop=mall nwr/amenity=parking -o routes.osm.pbf --overwrite
osmium cat routes.osm.pbf -f opl,add_metadata=false -o routes.opl --overwrite
export OSM_BASE="$(osmium fileinfo -g header.option.osmosis_replication_timestamp ph.osm.pbf || true)"
cd ..
OPL_FILE=.osm/routes.opl node scripts/osm/fetch.mjs

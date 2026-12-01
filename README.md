# Halfway

Find a fair place to meet in Metro Manila, scored by each person's commute time and fare.

**Live:** https://halfway-ph.vercel.app

- Add 2–6 people. Halfway checks malls, train stations and landmarks between them and picks the one where
  commutes are most even (or fastest, or cheapest), with 4 alternatives.
- Each person gets step-by-step commute directions (jeepney signboard, where to board and get off, fare)
  and an "Open in Google Maps" link.
- Meetups are shared as links. Locations live only in the URL; nothing is stored on a server.

## How it works

| Part | What it uses | Cost |
| --- | --- | --- |
| Transit routes | OpenStreetMap route relations for Metro Manila: jeepneys, modern jeeps, city buses, EDSA Carousel, P2P, UV Express, free city buses, LRT-1, LRT-2, MRT-3 | Free (ODbL) |
| Data refresh | GitHub Action, weekly, via the Overpass API (`.github/workflows/refresh-osm.yml`) | Free |
| Routing | Frequency-based RAPTOR in a Web Worker, in the browser (`src/engine`) | Free |
| Map | MapLibre GL + OpenFreeMap tiles | Free |
| Place search | Photon (OpenStreetMap) | Free |
| Hosting | Vercel, static | Free tier |

Jeepneys and most buses stop where you flag them, so the network adds a hail point every 400 m along
those lines, named after the road ("Along Aurora Boulevard"). Official stops from OSM are kept as-is.
Rail and the EDSA Carousel only stop at their stations.

## Develop

    npm install
    npm run data     # fetch routes from OpenStreetMap -> public/data/network.json
    npm run dev

`npm run build` reuses the committed `public/data/network.json` and only fetches when it's missing.

## Data notes

- Route data © OpenStreetMap contributors, ODbL. Fix a missing or wrong route on openstreetmap.org and
  it shows up here after the next weekly refresh.
- Left out on purpose: PNR (Metro Manila service suspended since 2024), Metro Manila Subway (not open yet),
  provincial (interregional) buses.
- Fares: `src/engine/fares.js`, each with a source and an as-of date. UV Express, P2P and tricycle
  fares vary and aren't counted.
- Travel times are estimates from distance and typical speeds per mode. There is no live traffic or
  vehicle tracking.
- Venue coordinates in `src/data/venues.js` are approximate.

## License

Code: MIT. Route data: ODbL (OpenStreetMap).

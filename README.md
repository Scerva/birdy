# birdy
Tasteful NYC-based ferry and weather tracker. 

## NYC Harbor Live

A top-down map of New York Harbor: every ferry it can hear, ships, weather, light and wildlife.

There are two ways to use it, from the same files:

- **Public site on GitHub Pages.** Your browser reads the feeds itself. NYC Ferry's own GPS goes through a small Cloudflare relay.
- **On your computer.** No relay needed, and it also logs ferry positions so you can check coverage.

## Public site

1. **Relay.** In the Cloudflare dashboard, open Workers & Pages, create a Worker named `nyc-ferry-relay`, deploy it, choose Edit code, replace everything with `relay/worker.js`, and deploy again. Open the Worker's address: each line should say OK. The relay only answers `scerva.github.io` and localhost. Change `SITES` at the top to use another address.
2. **Address.** Put the Worker's address in `docs/config.js`.
3. **Pages.** Push this folder to a repo. In Settings, Pages, choose "Deploy from a branch", then `main` and `/docs`.

Add `?demo` to the site's address to see the simulated harbor. Feeds pause while the tab is hidden. An open tab makes about 14 relay requests a minute, and Cloudflare's free plan allows 100,000 a day.

## On your computer

You need Node 20.12 or newer (`node -v`). There is nothing to install and no key to get.

    npm run check     # tries every live source once and says what works
    npm start         # then open http://localhost:8080
    npm run lan       # same, but your phone can open it on the same Wi-Fi

`npm run lan` lets anyone on your Wi-Fi open the map. Stop it with Ctrl+C.

Copy `.env.example` to `.env` and put your email or project URL in `CONTACT`. Open Waters asks apps to identify themselves.

## Where the data comes from

| What | Source | Refresh | Key |
|---|---|---|---|
| NYC Ferry boats | NYC Ferry's own GPS feed (GTFS Realtime) | 5 s | No |
| Next stop and arrival time | NYC Ferry trip updates and timetable | 20 s | No |
| Staten Island Ferry, NY Waterway, ships, tugs | Open Waters AIS | 5 s | No |
| Weather | Open-Meteo, or The Weather Channel if you set `TWC_API_KEY` | 5 min | Only for Weather Channel |
| Weather alerts | National Weather Service | 5 min | No |
| Rain radar | NOAA NEXRAD, served by Iowa State | 5 min | No |
| Whales, dolphins, seals, sea turtles | iNaturalist, last 45 days | 30 min | No |
| Aerial photo (layers button) | USGS | | No |

How often each source publishes is up to the source. The refresh column is how often this app asks.

## What to know

- **A moving boat is carried forward along its last course for up to 15 seconds**, then stops and later fades. Tap it to see how old its last report is.
- **Operators other than NYC Ferry are worked out from ship radio.** Staten Island boats are matched by name in `docs/fleet.json`. Others are guessed from which landings they stop at, which takes a few trips, and are marked as guesses. Until then they show as "Other passenger". Add a boat to `docs/fleet.json` to settle it.
- **The vehicle position feed is not listed on NYC Ferry's developer page**, though other projects use it. It could change without notice. Ship radio is the fallback.
- **Free use of Open Waters and Open-Meteo is for non-commercial projects.** If you publish or charge for this, check their terms.
- Animal sightings are reports, not trackers. Rare species' locations are blurred by iNaturalist.
- Not for navigation.

## Is it really every ferry?

The app logs each ferry position to `data/`. After a day, run `npm run report` for each boat's gaps.

## Files

`docs/` is the site: `core.mjs` reads the feeds and merges boats, `live.mjs` runs it in the browser, `index.html` is the map, `fleet.json` names boats. `relay/` is the Cloudflare Worker. `server.mjs` runs it locally. `npm test` runs everything against stand-in feeds.

Shoreline from NYC Open Data borough boundaries and US Census ZIP code areas. Neighborhoods from the Pediacities NYC neighborhoods file. Landing positions are approximate.

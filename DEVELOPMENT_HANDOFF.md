# JNAI Personal App Factory — development handoff

Last updated 2026-12-26. Intended for the next coding assistant (Claude, Codex, or another developer). This is a public **technical** handoff; no credentials, personal events, household camera images, names of family members, or other private records belong here.

## Mission

Continue developing useful, original, device-independent family applications for the JNAI professional portfolio. Keep public demos synthetic, private integrations authenticated and secrets server-side. Favor inexpensive, modular implementations and maintainable source code instead of proprietary touchscreens. The owner wants to operate with existing subscriptions where possible.

## Repository and deployment

- Repository: https://github.com/navhutt/navhutt.github.io , branch main.
- Public portfolio: https://navhutt.github.io/
- Family Hub: https://navhutt.github.io/family-hub/
- Family Hub short address: https://navhutt.github.io/hub (forwards to the address above, which stays the registered Google redirect URI)
- TV-friendly auto theme: https://navhutt.github.io/family-hub/?theme=auto&view=tv
- Scenic art view: https://navhutt.github.io/family-hub/?theme=auto&view=art
- Home Control: https://navhutt.github.io/smart-home/
- Additional public engineering demos: https://github.com/navhutt/jnai-agent-factory and https://github.com/navhutt/enterprise-copilot-studio (do not mix real personal data into these).
- Latest atmosphere app commit: 08e4d07169311b77dc5a06e8ba5aa7065c1b3fa6. Always fetch the current branch and inspect before editing; do not assume this checkpoint is latest.

## Portfolio home and agent demo

- `index.html` with `assets/site.css` (shared look, light and dark), `assets/home.css` and `assets/home.mjs`. The small demo on the home page uses the same engine as `/agent-lab/`.
- `agent-lab/`: a browser-only multi-agent demo on invented records. `engine.mjs` holds the logic, `data.mjs` the records, `evaluations.mjs` the cases that both the page and `node --test` run. Fixed rules stand in for the language model; keep saying so on the page.
- `assets/family-hub.jpg`, `assets/home-control.jpg` and `assets/share.png` are screenshots; retake them after a visible redesign.

## Family Hub — v0.12

Files:
- `family-hub/index.html`: single-page, framework-free HTML/CSS/JS app. Weekly calendar overlays and day timeline, sample events, local event creation, chores, groceries, dinner, baby-care timestamp journal, privacy display mask and TV fullscreen mode. Browser localStorage key `jnai-family-hub-v1` stores demo preferences and manually entered records; no real calendar data is committed.
- `family-hub/themes.css`: five original visual palettes with bundled public-domain/CC0 photographic previews in `family-hub/scenes/`.
- `family-hub/weather-themes.css`: Snowy Rockies and weather display styles.
- `family-hub/atmosphere.css`: translucent cards, warm walnut Midnight theme, rain/snow CSS motion behind cards, reduced-motion support.
- `family-hub/skies.css`, `skies.js`: First flight and Northern lights, two original illustrated themes and their moving parts.
- `family-hub/polish.css`: icons, type, theme gallery, phone tab bar, Art view and TV details. Loaded last.
- `family-hub/README.md`: setup, attribution and limitations.

Implemented: Auto theme uses city-level Open-Meteo forecast data (no GPS); daylight transitions use returned sunrise/sunset. Weather is now available with manual themes, including temperature/feels-like/high/low. CSS particle effects controlled by actual conditions or manual snow/rain/off preferences; decorative animation, not a weather forecast. Art View shows clock, Bible verse and weather. Daily/hourly/off scripture uses 14 public-domain WEB verses. Smart Home navigation links to public demo or optional user-supplied private HTTPS origin (no credentials, paths or query parameters).

Google Calendar: browser OAuth web client ID entered locally, read-only Calendar API, account must have other calendars shared to it. Tokens and actual events are memory-only, and authorization expires/reload requires reconnect. No backend or persistent cross-device synchronization yet.

Preview: https://navhutt.github.io/family-hub/?theme=snow&view=tv ; https://navhutt.github.io/family-hub/?theme=dark&view=art&effects=rain ; https://navhutt.github.io/family-hub/?theme=fire&view=art&effects=snow .

iPhone (v0.7): installable from Safari through `manifest.webmanifest`, `sw.js`, `app.css` and `icons/`. The installed app signs in to Google by redirect; browsers keep the Google popup. The owner's public client ID is set as `GOOGLE_CLIENT_ID` in `index.html`. Tested only with simulated Google responses, not on a real iPhone or account. Skylight is reached only through Google Calendar (Skylight Two-Way Sync). See `family-hub/README.md`.

Date and layout (v0.8): the calendar moves to the new day at midnight, TV view is sized with `--u` in `atmosphere.css` so 1080p and 4K match, and the phone week opens on the chosen day. When a stylesheet's `?v=` number changes in `index.html`, change it in `sw.js` too.

Baby log (v0.10): one tap records a feed or a diaper change, and `renderBaby` shows the last of each and the next feed window (`FEED_FROM`, `FEED_BY`). There is no Nap button any more, but older Nap entries stay in the history and the private server still accepts them.

Speed (v0.11): the app opens from its saved copy instead of waiting for the network, which matters most when the free Azure plan has put the private server to sleep. A new release shows at the second open. **After changing any file listed in `sw.js`, run `npm run stamp` in `family-hub-server`**, or phones keep the old version; `npm test` checks this for the public app, and the private server does it by itself. Card blur is off while snow or rain falls.

Easter egg (v0.9): `pebble.js` and `pebble.css` bring in a small visitor a few times a day. It is meant to stay a surprise, so keep it out of the app's visible text and the user README. The comments in `pebble.js` say how to call it.

Verification: v0.8 was checked in desktop Chrome at 1920x1080, 3840x2160 and 390x844 with sample weather. JS syntax and simulated interactions tested (manual theme weather, temperature display, animation particle counts, settings persistence, reduced-motion CSS, weather polling pause). Actual weather reception on the TV, performance on the TV, Google authorization and device compatibility are NOT yet confirmed. Never claim them as verified.

## Home Control — v0.1

- `smart-home/index.html`: standalone synthetic demonstration on GitHub Pages; separate authenticated mode only when served by private connector. Nest climate controls and explicit WebRTC camera start/stop, no fake camera video.
- `smart-home/sdm.mjs`: Google Smart Device Management API adapter; server-only OAuth refresh token and credentials. Normalizes device traits, Fahrenheit/Celsius conversion, bounds, mode sequencing and explicit confirmation. Camera supports WEB_RTC only.
- `smart-home/server.mjs`: starter Node.js private service, loopback bind default, household Basic authentication with strong separate passwords, same-origin POST checks, throttling, no-store and limited camera sessions. Requires trusted HTTPS deployment for remote access. Not a production security certification, not yet deployed.
- `smart-home/sdm.test.mjs`: Node unit/mock-provider tests. Run `node --test smart-home/sdm.test.mjs`; use Node 22+.
- `smart-home/README.md`: Google Device Access steps, environment variables and security limits.

Verification: four Node tests passed, plus local HTTP tests for authentication, same-origin guard and content-type validation. No real thermostat/camera authorization or control; never perform real writes without explicit household approval. Google Device Access requires owner registration, documented one-time $5 fee, OAuth consent, private deployment and compatible devices. Read official docs before further integration. Never put tokens, refresh tokens, client secrets, home credentials or live camera URLs in Git/GitHub Pages/LLM prompts.

## Private Family Hub server — v1.0

`family-hub-server/` serves `family-hub/` privately for one household: shared lists, Google sign-in limited to listed addresses, TV pairing by code, and a server-side read-only calendar connection. `infra/deploy.sh` and `infra/main.bicep` set it up on Azure App Service with blob storage and a budget alert. Run `npm test` there after changing `family-hub/index.html` or `sw.js`, because the server adjusts both files as it serves them. In `index.html`, `data-demo` marks text that only suits the public demo. Deployed once on Azure's free plan. It also serves `smart-home/index.html` at `/smart-home` for signed-in members, thermostat only, using `smart-home/sdm.mjs`; Nest is tested only with simulated devices. Camera access is deliberately not exposed. See its README and NEST.md.

## Road Trip — v1.0

`road-trip/` is one app with two faces. GitHub Pages serves the demo (`data-mode="demo"`, an invented trip from `demo.mjs`). `family-hub-server/` serves the same files at `/road-trip`, without a final slash, switched to `data-mode="live"`.

- `trip.mjs` holds the data rules and the distance math. The page and the server both import it, so change it once and run `npm test` in `family-hub-server`.
- `map.mjs` draws the map and the climb from `states.mjs`, with no map service. `starters.mjs` has two routes from a stand-in town. **Never commit the household's real start, dates or positions.**
- `family-hub-server/trips.mjs` keeps trip photos apart from “Our photos”. `victron.mjs` reads the VRM portal and never writes to it.
- `sw.js` asks the network first, so it needs no stamp. When a file is added, list it there.

Verified: server tests with a pretend Victron, and the page in Chromium at phone and desktop sizes. Not verified: a real VRM account, real phones on the road, the weather and town search responses.

## Prioritized next steps

1. User review of v0.8 on the actual Frame TV, including live weather and snow performance (card blur was the main cost and is now off during snow and rain). A day with more events than fit still makes the TV page taller than the screen; decide how to shorten it. Snow is nearly invisible in the Soft daylight theme.
2. Google Calendar authorization setup: select three relevant shared calendars; validate live read-only polling across dates and time zones. Deploy the private server above, then verify it with real accounts, phones and the TV.
3. For Home Control, obtain owner approval for Google Device Access registration and payment, then deploy private backend through HTTPS; configure secrets using host secret manager. Move it behind the private Family Hub server's sign-in and roles instead of Basic authentication, then test live thermostat read and camera playback safely.
4. Add shared grocery/task/meal/baby-care workflows with permission boundaries, audit metadata, no sensitive medical information on public displays.
5. Keep portfolio descriptions accurate: distinguish mocked tests, development deployment, and actual device/user verification. Add automated browser tests, security review, accessibility and reduced-motion checks.

## Working instructions for next assistant

Start by cloning or reading the current repository. Preserve existing work, no framework rewrite unless needed. Work on small reviewed changes; avoid exposing public private data or replacing the portfolio root. Read the relevant README. Verify source and syntax/test changes, then commit the app and document the changes. Public portfolio demo should remain usable offline except authorized external services. Do not claim knowledge of the user's live account allowance: this handoff exists so another assistant can continue if the current session is interrupted.

Suggested opening instruction to Claude: “Continue JNAI Personal App Factory from this repository and handoff. Pull current main; inspect the live demo, prioritize the next task I give you, and preserve the distinction between public synthetic demo and private authenticated data. Make incremental commits, verify, and update this checkpoint.”

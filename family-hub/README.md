# JNAI Family Hub

An original browser-first family dashboard: weekly calendar overlays, TV mode, privacy display, quick baby-care events, chores, shopping and dinner. This is a public synthetic-data demo, not a copy of any existing calendar product.

## Run
Open index.html in a browser, or serve the directory using a static HTTP server. The portfolio deployment target is https://navhutt.github.io/family-hub/.

## Connect your Google calendars
1. In Google Cloud Console, create a project, enable the Google Calendar API, configure the OAuth consent screen, and create a **Web application** OAuth client ID. If the consent screen is in Testing, add your Google account as a test user.
2. Add `https://navhutt.github.io` as an authorized JavaScript origin **and** `https://navhutt.github.io/family-hub/` (with the final slash) as an authorized redirect URI. The installed iPhone app needs the redirect URI. For local testing use your actual localhost addresses. No client secret is needed or should be used in this browser app.
3. In Google Calendar, share each desired family calendar with the selected account with permission to see event details. Do not make calendars public.
4. The hosted app already has its client ID in `GOOGLE_CLIENT_ID` in `index.html` (a client ID is public, not a secret). In your own copy, replace it with yours, or empty it to get a paste field under Settings. Then choose **Sign in with Google**, allow read-only calendar access, and select the calendars.
5. Live events refresh every five minutes while signed in. Sign-in lasts about an hour; after that, or after a reload, choose **Reconnect Google**. The app does not modify Google events.

Google documentation: https://developers.google.com/identity/oauth2/web/guides/use-token-model and https://developers.google.com/workspace/calendar/api/v3/reference/events/list

## Privacy and current limits
- No real household data is bundled or committed. Google access tokens and event records remain in page memory and are cleared on disconnect/reload. No private ICS URLs or secrets belong in GitHub. The signed-in account address is kept in this browser's localStorage to make reconnecting one tap; Disconnect removes it.
- Local tasks, manually entered events, groceries, meals and baby-care timestamps are stored in this browser using localStorage. They do not synchronize between devices, are not encrypted, and should not include sensitive information. A public GitHub Pages origin does not establish a private app security boundary.
- The privacy button masks display details and is not authentication. TV mode uses browser fullscreen if supported; a streaming device or HDMI computer is an alternative for TVs lacking a capable browser.
- One selected Google sign-in overlays calendars shared to it. No Outlook/iCloud integration, unattended token refresh, backend, medical tracking or Google calendar writes are implemented.
- One tap saves the time of a feed or a diaper change. The next feed is shown as 2 to 3 hours after the last one. That is a fixed reminder window, not clinical advice.
- Next: private authenticated API with least-privilege Graph/SharePoint, multi-device shared state; secure rotating OAuth sessions and TV pairing; calendar and care audit history; meal planning; TV remote controls; automated UI/accessibility tests.

The [private server](../family-hub-server/) adds shared lists, lasting sign-in and TV pairing for one household. The limits above describe the public demo.

## Portfolio engineering notes
Plain HTML/CSS/JavaScript, no build step, third-party script loaded only on explicit Google connect. Purpose-designed interface, synthetic calendar events, read-only provider integration. No AI API calls or paid app dependencies are required for the demo.

## Visual themes

**Choose a look** opens a gallery of every theme. The photographic and plain themes are **Soft daylight**, **Midnight**, **Rocky Mountains**, **Yellowstone**, and **Cozy fire**. Theme preference is saved locally. Choose TV mode for the calendar, or Art view for a scenic photograph with a large clock and date. The art view is an ordinary browser display, not Samsung's native Art Mode. Fullscreen is requested only following a click; TV browser support varies, and a streaming device or HDMI-connected computer is a fallback.

Direct launch examples:
- https://navhutt.github.io/family-hub/?theme=rockies&view=tv
- https://navhutt.github.io/family-hub/?theme=yellowstone&view=tv
- https://navhutt.github.io/family-hub/?theme=fire&view=art
- https://navhutt.github.io/family-hub/?theme=dark&view=tv

Scenic photographs are JPEG previews in `scenes/`, with CSS color overlays and cover cropping. No third-party image service is contacted.

- [Lake Haiyaha / Hallett Peak, Rocky Mountain National Park](https://commons.wikimedia.org/wiki/File:Rocky_Mountain_National_Park_lake_reflection.jpg) — National Park Service; public domain.
- [Grand Prismatic Spring, Yellowstone](https://commons.wikimedia.org/wiki/File:National_Park_(43667620714).jpg) — Ryan Stubblebine / NPS Natural Resources; public domain.
- [Campfire Flames](https://commons.wikimedia.org/wiki/File:Campfire_Flames.jpg) — Free Nature Stock; [CC0](https://creativecommons.org/publicdomain/zero/1.0/).

The fire scene is a still photograph, not a video. The browser does not control a television's hardware brightness, sleep timer or native Art Mode.

## Scripture display

Version 0.3 includes 14 curated Bible passages from the public-domain [World English Bible Classic](https://www.ebible.org/details.php?id=eng-web). The calendar and Art View show the same quote and verse reference. In Settings, choose daily (default), hourly, or hidden. The rotation uses device-local calendar time and is bundled offline; the selected mode is saved in that browser. No external quote API is used.

## Automatic weather and daylight themes

Version 0.4 adds Auto and Snowy Rockies. [Auto TV](https://navhutt.github.io/family-hub/?theme=auto&view=tv) and [Auto Art View](https://navhutt.github.io/family-hub/?theme=auto&view=art) are bookmarkable. Select your city in Settings; the example city is Fort Collins, Colorado. The weather lookup shares city-level coordinates with Open-Meteo; no browser GPS or exact street address is requested. The city and selected theme stay in browser-local preferences. Current weather refreshes every 15 minutes whenever visible weather, Auto theme or automatic effects require it, using [Open-Meteo's weather API](https://open-meteo.com/en/docs) and [GeoNames-based geocoding](https://open-meteo.com/en/docs/geocoding-api). Free access is for personal/non-commercial use. Weather is model-derived, not a safety-critical forecast.

- Daytime snowfall or 32°F and colder: Snowy Rockies.
- Daytime rain or thunderstorms: Midnight.
- Fair skies above 32°F within 90 minutes after sunrise or before sunset: First flight.
- Daytime clear and 65°F or warmer: Yellowstone.
- Other daytime: Rocky Mountains.
- Nighttime: Cozy Fire at 45°F or below or during snow/rain; Northern lights on other clear nights; Midnight otherwise.
- Missing data: city-clock fallback with an explicit unavailable/loading status. Recent weather can be used for up to an hour. Manual themes preserve the chosen backdrop; v0.6 also allows live weather and automatic atmosphere effects in manual themes.

New photograph: [Snow at Sprague Lake, Rocky Mountain National Park](https://commons.wikimedia.org/wiki/File:Sprague_Lake_in_Rocky_Mountain_National_Park_(31630771961).jpg), NPS / M. Reed, public domain. Locally bundled JPEG preview. 

## Living atmosphere (v0.6)

Frosted-glass schedule cards, a warm walnut Midnight palette, and lightweight CSS snow and rain animations for both the dashboard and scenic Art View. Outdoor weather is independent of the selected theme and includes current temperature, feels-like temperature and today's high/low. Automatic effects reflect local weather; manually choosing Snowy Rockies also shows decorative snow. Settings allow ongoing automatic effects, snow, rain, or no motion, and hide the weather readout. CSS honors reduced-motion preferences. Weather requests stop when a manual theme, hidden weather, and a non-automatic effect are all selected. The animation is decorative, not a prediction.

Try [Snowfall TV](https://navhutt.github.io/family-hub/?theme=snow&view=tv), [Warm Midnight with rain](https://navhutt.github.io/family-hub/?theme=dark&view=tv&effects=rain), or [Cozy Fire Art View with snow](https://navhutt.github.io/family-hub/?theme=fire&view=art&effects=snow). JavaScript logic and mock-weather tests passed; live Frame TV rendering and performance remain unverified.

## iPhone app (v0.7)

Family Hub installs from the web, without the App Store: open https://navhutt.github.io/family-hub/ in Safari, tap **Share**, then **Add to Home Screen**. It opens full screen with its own icon and opens offline with the last saved version of the app. Live calendars and weather still need a connection.

- Files: `manifest.webmanifest`, `sw.js` (saved copy first, own files only), `app.css` and `icons/`.
- The app opens from its saved copy without waiting for the network. A new release downloads in the background and shows at the next open.
- After changing any file listed in `sw.js`, run `npm run stamp` in `family-hub-server`. It renames the saved copy, which is what tells phones there is a new version. When a `?v=` number changes in `index.html`, change it in `sw.js` too.
- Each person signs in on their own phone. Chores, meals, shopping and care entries stay on that phone until a private backend exists.
- **Skylight:** Family Hub does not connect to Skylight. With Skylight's Two-Way Sync on, events on a synced Google calendar can be read by Family Hub from Google. Chores, lists and meals are not covered.
- In the installed app and in Samsung and LG TV browsers, sign-in is a full-page redirect that returns a short-lived token in the address. The app checks a one-time `state` value and removes the token from the address before use. Google discourages this direct flow, so a server-side code flow should replace it, which would also remove the hourly reconnect.
- Tested in desktop Chromium with an iPhone-sized screen and simulated Google responses. **Not yet verified:** a real iPhone, a real TV, a real Google account and a real Skylight.

## New skies and a cleaner interface (v0.12)

- **First flight** is an original illustration: paramotors crossing a dawn sky above fog-filled valleys. It adds the surface wind and gusts to the weather panel. These are model numbers for the selected city, not a flight briefing, and the app never says whether it is safe to fly.
- **Northern lights** is an original illustration of a lake at night with slowly moving color.
- Files: `skies.css` and `skies.js` (themes and moving parts), `polish.css` (interface). Artwork is in `scenes/`, gallery previews in `scenes/thumbs/`.
- On phones the four screens are in a tab bar at the bottom. Today's list dims what has passed and counts down to the next event.
- A TV cannot scroll, so a busy week or long list folds into a "+3 more" line instead of running off the screen.
- In Art view the picture drifts slowly and the buttons fade after seven quiet seconds. Motion stops when the device asks for reduced motion.
- Headings use [Instrument Serif](https://github.com/Instrument/instrument-serif), bundled in `fonts/` under the SIL Open Font License.

Try [First flight Art View](https://navhutt.github.io/family-hub/?theme=flight&view=art) and [Northern lights TV](https://navhutt.github.io/family-hub/?theme=aurora&view=tv).

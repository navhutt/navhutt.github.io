# JNAI Home Control

Original browser-first companion app for Family Hub. The [public portfolio demo](https://navhutt.github.io/smart-home/) uses synthetic thermostat values and deliberately does not stream a camera or control real devices.

## What is implemented

- Google Nest thermostat discovery, ambient temperature, humidity, HVAC and current mode through the official Google Smart Device Management (SDM) API.
- Confirmation-gated HEAT, COOL and HEATCOOL changes; 55–85°F app bounds, 3°F heat/cool separation, and no OFF. Choosing a temperature in Eco leaves Eco first. SDM requests convert Fahrenheit to Celsius. Mode and setpoint commands are separate; a failed second command may leave the mode changed, so check actual device state before retrying.
- A dial that shows the set temperature large and the room's temperature small, and a scene that grows with the difference between them: from a warm desert breeze to a flood of lava while heating, and from a light breeze to a blizzard while cooling. One degree is the gentlest and nine or more the strongest. Choosing a new temperature previews its scene before it is applied. It is drawn with WebGL, pauses when the page is hidden, stays still for people who prefer reduced motion, and falls back to plain colors. Live readings refresh every 30 seconds, but never replace a change you have not applied.
- Compatible camera/doorbell receive-only WebRTC start/stop. Streams begin only after an explicit action, begin muted, are not recorded and have a time limit. No RTSP path or two-way talk.
- Household Basic authentication on the private service, same-origin POST protection, simple per-user command throttling, failed-auth throttling, per-device thermostat serialization, per-user opaque camera session IDs. Google secrets/refresh tokens stay on the server. No public CORS access or public camera embeds.
- A public Google Home web link works independently of the connector. The public app never requests a real device or credential.

## Before you connect real devices

Google requires a compatible Nest device associated with a consumer Google account, a Google Cloud project with the SDM API enabled, and a Device Access project. Registration currently has a **one-time US$5 fee**. Use the owner account and authorize only the specific thermostat and camera you want this service to manage.

1. [Google Device Access registration and getting started](https://developers.google.com/nest/device-access/get-started). Register using a consumer Google account (not a Workspace account). The owner must accept the terms and authorize the payment.
2. [Create a Google Cloud OAuth client and Device Access project](https://developers.google.com/nest/device-access/get-started). Enable SDM; configure the consent screen and test users if needed.
3. Follow [Google's Partner Connections Manager authorization instructions](https://developers.google.com/nest/device-access/authorize). Use Google's official consent flow for the selected devices. Exchange the one-time authorization code for a refresh token on a trusted machine; store the secret and token in the private host's secret manager, **never in GitHub, chat, a URL shared with family, or localStorage**. The official guide explains test-mode refresh-token lifetime; reauthorization may be necessary.
4. Host the private Node.js server (Node 22+). For a local proof of concept, use loopback. For remote use, TLS/HTTPS is required; deploy behind an authenticated HTTPS reverse proxy or managed App Service that redirects HTTP to HTTPS. Do not expose the plain HTTP Node port directly. Configure separate randomly generated high-entropy household passwords, and rotate them if needed. Prefer upgrading to identity-provider SSO/MFA before broader deployment.
5. Set these environment variables on the private host only:

```
SDM_PROJECT_ID=<Device Access project ID>
SDM_CLIENT_ID=<Google OAuth client ID>
SDM_CLIENT_SECRET=<Google OAuth secret>
SDM_REFRESH_TOKEN=<Google OAuth refresh token>
FAMILY_HOME_ACCOUNTS=<JSON object mapping unique household usernames to random passwords of at least 24 characters>
HOME_ORIGIN=https://<your-private-app-host>
HOST=127.0.0.1
PORT=8080
```

Use HOST=0.0.0.0 only inside a secure managed container/proxy network where the public HTTP listener enforces TLS. For local loopback only, HOME_ORIGIN=http://127.0.0.1:8080. Do not put credentials in the command history. Run:

```sh
node server.mjs
```

Open the configured origin and authenticate with the household account. The server serves the same interface in real-device mode. The first authorized device-list call completes SDM authorization. Never deploy server.mjs with live secrets through GitHub Pages. All accounts currently have identical authorized device access; select only household-appropriate devices in PCM. Public demo and private backend are intentionally separate. For TV use, a modern HDMI/streaming browser may be needed; browser auth and WebRTC compatibility vary. Do not leave a live camera on a display unattended.

6. In Family Hub Settings enter the private HTTPS origin under Smart Home link. The link is saved per browser and opens the authenticated service separately. The public link defaults to the synthetic demo.

## Testing

```sh
node --test sdm.test.mjs
```

Four unit/mock-provider tests cover trait normalization, mode and temperature bounds, command sequence and WebRTC command generation. Local HTTP smoke tests verified authentication, real-mode markup, cross-origin POST blocking and content-type validation. Live device OAuth, video negotiation, hosting, independent security review, TV rendering and multi-user identity provider integration are **not** verified. This is a starter private connector, not a production security certification. No cloud service is deployed or paid for.

Official documentation: [SDM API](https://developers.google.com/nest/device-access/api), [supported devices](https://developers.google.com/nest/device-access/supported-devices), [thermostat setpoint](https://developers.google.com/nest/device-access/traits/device/thermostat-temperature-setpoint), [camera live stream](https://developers.google.com/nest/device-access/traits/device/camera-live-stream).

## Roadmap

- Managed identity-provider login, roles and device-specific authorization.
- Secure Azure deployment and secret rotation, audit log (metadata only, no camera images).
- Camera stream compatibility testing and device-selectable dashboard.
- Provider adapters for Matter/Home Assistant and other authorized device ecosystems; do not assume every Google Home-connected device is exposed through Nest SDM.

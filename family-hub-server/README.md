# Family Hub private server

Runs [Family Hub](../family-hub/) for one household, at its own private address. The [public demo](https://navhutt.github.io/family-hub/) is unchanged and still uses sample data.

- **Shared lists:** chores, shopping, dinner, care entries and events added in the app reach every signed-in device in about 15 seconds. Changes made offline are sent later.
- **Family sign-in:** Google sign-in, limited to the addresses you list. Two-step verification is whatever each Google account uses.
- **TV without a password:** the TV shows a code, and someone signed in on a phone approves it. A TV can show everything and tick items off, but cannot add, remove or manage anything.
- **Calendar that stays connected:** one person connects Google Calendar once, read-only, and every device sees the chosen calendars.

- **Our photos:** members add their own pictures under Settings, and the “Our photos” look shows a new one every 15 minutes. Upright photos appear whole on a TV. Only signed-in devices can open them.
- **Bills from email (optional):** a member connects one Gmail account, read-only, under Settings. Each bill becomes a to-do, and shows on the calendar when the email gives a due date. See [Bill emails](#bill-emails).
- **Packages from email (optional):** the same Gmail connection turns shipping emails into to-dos with a tracking link. See [Package emails](#package-emails).
- **Main quote:** members can replace the Bible verse with their own quote, in Settings or by email. See [Change the quote by email](#change-the-quote-by-email).
- **Nest thermostat (optional):** members can see and change it. See [Connect a Nest thermostat](NEST.md). Cameras are not part of it yet.

It has no npm dependencies.

## Monthly cost

Prices checked 2026-12-26 for West US 3, in US dollars before tax.

| Plan | Server | Storage | Good to know |
| --- | --- | --- | --- |
| `free` | $0 | a few cents at most (estimate) | Sleeps when idle, so the first open can be slow. Limited to 60 CPU minutes and 165 MB of downloads a day, with no uptime promise. |
| `basic` | $0.017 an hour, about $12.41 for 730 hours | a few cents at most (estimate) | Always on. Billed until you delete it or change the plan. |

Start with `free`. To change plans, run the setup script again. Budget emails warn you, but **Azure does not stop spending when a budget is reached**.

## Set it up

You need an Azure subscription that you own and the Google Cloud project that Family Hub already uses. Nothing is created until you type `yes`.

1. **Let the calendar stay connected.** In [Google Cloud, Audience](https://console.cloud.google.com/auth/audience), publish the app to **In production**. In testing mode, Google ends the calendar permission after 7 days. Google will still warn that the app is unverified when you connect the calendar, because it is your own unreviewed app.
2. **Start the script.** Open [Azure Cloud Shell](https://shell.azure.com), choose Bash, and run:

   ```sh
   git clone https://github.com/navhutt/navhutt.github.io
   ./navhutt.github.io/family-hub-server/infra/deploy.sh
   ```

   On Windows, with the Azure CLI and Git installed, you can run this in PowerShell from the cloned folder instead:

   ```powershell
   az login
   powershell -ExecutionPolicy Bypass -File family-hub-server\infra\deploy.ps1 -Subscription "<name>"
   ```

3. **Create the Google client when the script asks.** It prints the redirect address to use. Paste the client ID and secret into the script only, never into chat or GitHub.
4. **Open the address it prints**, sign in, and choose **Connect Google Calendar**. Pick the account that can see all the family's calendars.
5. **On each phone**, open the address in Safari, then **Share** and **Add to Home Screen**. **On the TV**, open the address followed by `/tv`.

To update later, run `git pull` in that folder and start the script again with the same group and app name. Settings and sign-ins are kept. To remove everything, delete the resource group.

If Azure refuses the free plan for your subscription, use `basic`, or try another region.

## What is stored, and where

- One JSON document in your own Azure storage account: lists, care entries, app events, device sessions, and the Google Calendar, Gmail and Nest permissions. Calendar events and Nest readings are only held in memory, never saved.
- Up to 30 photos, resized on the phone, in the same container. The server removes location, time and camera details before saving. A removed photo stays recoverable to an administrator for about 30 days.
- The storage account has no public access and no usable keys. Only the web app's own identity can open it, plus anyone you make an Azure administrator.
- Earlier versions are kept for 30 days as a backup.
- The calendar, Gmail and Nest permissions are encrypted with `HUB_SECRET`. Session tokens are stored only as fingerprints.
- Each device keeps a copy of the lists so it works offline. Signing out, or being removed under **Settings, Devices**, clears it the next time that device connects.

## Bill emails

1. Turn on the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) in the same Google Cloud project.
2. In Family Hub, open **Settings**, **Bills from email**, and choose **Connect Gmail**. Pick the account that receives the bills. Google warns that the app is unverified, because it is your own unreviewed app.

The server then checks at most every half hour, while a phone or TV has Family Hub open. It never pays anything.

- It reads the wording of an email, not its attachments. A bill whose date is only in a PDF gets a to-do with an **Add due date** link.
- It goes by common phrases in English and US-style dates, so it can miss a bill or misread one. Check the email before you pay, also because a fake bill would be listed like a real one.
- Two members' mailboxes cannot be connected at once. Forward bills to the connected account instead.
- Google ends all of an account's permissions together. If the same account also gives the calendar, disconnecting one only deletes the server's copy of that permission.

## Package emails

Nothing extra to connect: these come from the account under **Bills and packages from email**.

- **Incoming packages:** an email with a UPS, USPS or FedEx tracking number, or an Amazon order, becomes one to-do. Later emails move its arrival day, and the delivery email ticks it off.
- **Labels from Pirate Ship:** Pirate Ship has no public API, so its receipt email adds a “Drop off package” to-do. The receipt has no tracking number, so tick it off yourself.
- **Tracking for packages you send:** in Pirate Ship, open **Settings**, **Tracking Emails**, and add the connected Gmail address under **Send copies to (BCC)**. Enter the recipient's email when you buy a label, because Pirate Ship sends nothing without one. The copy adds a “Package to …” to-do with a tracking link. Tick it off yourself: the carrier tells the recipient, not you, when it arrives.
- Status comes only from emails. The server does not ask the carriers, and a shop that sends no tracking number is left out.
- Tracking links are built from the number, never copied from the email.
- “Today” and “tomorrow” use the `HUB_TIME_ZONE` setting, `America/Chicago` unless you change it.
- A finished package leaves the list after a week. One you remove does not come back.

## Change the quote by email

Uses the Gmail account under **Bills and packages from email**. Send that account an email, also from itself, with the subject **Family quote**:

```text
Any quote you like,
on one line or several.
- Who said it
```

- A short one fits in the subject: `Family quote: Be kind. - Grandma`. Send `Family quote: off` to bring the Bible verses back.
- It shows within about two minutes while a phone or TV has Family Hub open, otherwise soon after the next open. The newest change wins.
- Only an address in `HUB_MEMBERS`, or the connected account itself, can do this, and only when Gmail confirms the sender (DMARC). Other emails are ignored.
- A quote longer than 280 characters is cut short.
- A text message sent to an email address comes from the phone company's address, so it is ignored. Real texting would need a paid phone number service.

## Security limits

Sign-in uses the authorization code flow with PKCE. Writes require this site's own origin, sign-in and pairing attempts are limited, and only the app's own scripts can run. Settings, including the Google client secret, live in App Service settings, which Azure encrypts. This has had no independent security review, and it is not meant for medical records.

Run a single instance: pairing codes, limits and cached events are kept in memory.

## Develop

```sh
npm test
npm run stamp # after changing a file in ../family-hub that sw.js lists
```

To run it locally, set `HUB_ORIGIN=http://127.0.0.1:8080`, `HUB_MEMBERS`, `HUB_SECRET` (32 or more characters), `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then `npm start`. Data goes to `.data/`, which Git ignores.

`public/live.js` replaces a few functions of `family-hub/index.html`, and `files.mjs` adjusts that page as it is served. If the page changes in a way that no longer fits, the server refuses to start and the tests fail.

## Not verified yet

Tests use a pretend Google and a pretend Azure. The server runs on a real Azure free plan, but a real Nest device, iPhone and TV have not been tried.

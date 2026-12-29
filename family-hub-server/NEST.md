# Connect a Nest thermostat

This lets household members see and change the thermostat from the private Family Hub. Google charges **US$5, once and non-refundable**, for access. Checked against Google's guides on 2026-12-26.

## Before you pay

- **Use the right account.** Do every step signed in to the Google account that owns the Nest devices in the Google Home app. It must be a personal Google account, not a Workspace one. The link between a Device Access project and its account cannot be changed later.
- **Check the thermostat.** Google [supports](https://developers.google.com/nest/device-access/supported-devices) every Nest thermostat except the 1st and 2nd generation Learning models.
- **Publish the Google app.** In [Google Cloud, Audience](https://console.cloud.google.com/auth/audience), the app must be **In production**. In testing mode, the Nest permission ends after 7 days.

## Steps

1. **Turn on the Nest service.** Open the [Smart Device Management API](https://console.cloud.google.com/apis/library/smartdevicemanagement.googleapis.com), check that the project at the top is the one Family Hub uses, and choose **Enable**.
2. **Copy the client ID.** In [Google Cloud, Clients](https://console.cloud.google.com/auth/clients), open the client made for the private server and copy its **Client ID**. Do not copy the secret.
3. **Register.** Open the [Device Access Console](https://console.nest.google.com/device-access), accept the terms, and pay the $5.
4. **Create a project there.** Choose **Create project**, name it, paste the client ID, and leave events **disabled**. Copy the **Project ID**, a long code with dashes. It is not a password.
5. **Connect.** In the private Family Hub, open **Settings, Smart home**, paste the project ID, and choose **Connect Nest**. Sign in with the account that owns the devices, and allow **only the thermostat** for now. Google warns that the app is unverified, because it is your own. Choose **Advanced**, then continue.
6. **Check it.** The thermostat page opens. Compare the temperature with the one on the wall before changing anything.

## What it can do

- Show the temperature, humidity and mode, and set heating or cooling between 55 and 85°F. Every change asks for confirmation.
- **I’m home**, on the front screen, turns Eco off and goes back to the temperature that was set before. Setting a temperature does the same with a new one. Either way, for 24 hours Family Hub sets the temperature again if Nest switches back to Eco. A change made on the wall during that time is kept instead. To end it sooner, choose **Let Nest use Eco again**. That also comes first if you want Eco on purpose.
- The check runs every 2 minutes, but on the free plan only while Family Hub is open on a phone, tablet or TV.
- It cannot turn the thermostat off, or change Nest's own Home and Away. Use Google Home for those.
- Only signed-in household members can use it. Paired TVs cannot see or change it.
- Google allows about 5 changes a minute and 100 an hour.
- Cameras and doorbells are not offered, even if you allow them on Google's page.

## Stop Nest from choosing Away while someone is home

Nest decides from its sensors and the phones it knows. In Google Home, under **Home settings, Presence sensing**, everyone who lives there turns on their own phone. To stop it altogether, turn off **Automatically switch to Eco when away** for the thermostat.

## If something goes wrong

- **"Access denied" from Google:** the app is still in testing mode and this account is not a test user.
- **"redirect_uri_mismatch":** the client ID in step 4 is not the private server's client.
- **"Google denied permission" or no thermostat:** connect again and check that the thermostat is switched on in Google's list.

To stop, choose **Disconnect Nest** in Settings. That deletes the current permission and asks Google to cancel it. You can also remove it in your [Google Account](https://myaccount.google.com/connections).

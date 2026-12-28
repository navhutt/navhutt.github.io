# Road Trip

Follow a truck and travel trailer across the country. [Open the demo](https://navhutt.github.io/road-trip/), an invented trip, and drag the truck along the route.

- **Progress:** a map, a mileage sign with the next stops, and the climb ahead. Stops are ticked off within 6 miles.
- **Journal:** photos, notes, fuel and dog stops, day by day, with miles a gallon.
- **Trailer power:** battery, solar and loads from a Victron system, read-only.
- **No signal needed:** the private version opens without a connection and sends changes and photos later.

The demo keeps nothing. The private version runs on the [Family Hub server](../family-hub-server/), with its sign-in and storage, at `/road-trip`.

## Limits

- Miles are estimates: straight lines between stops, plus 12 percent.
- A phone stops web pages when it locks or shows another app, so continuous tracking works only while the page is open. Otherwise, check in at stops.
- Directions open Google Maps, which does not account for a trailer.

## Credits

State outlines from [us-atlas](https://github.com/topojson/us-atlas) (ISC), based on U.S. Census Bureau data. [Overpass](https://github.com/RedHatOfficial/Overpass) typeface (OFL). Weather and town search by [Open-Meteo](https://open-meteo.com/) (CC BY 4.0). Sample photos are the public-domain and CC0 pictures credited in [Family Hub](../family-hub/README.md).

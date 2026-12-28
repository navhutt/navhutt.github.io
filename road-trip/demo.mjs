// The public demo: an invented family, trip and trailer, always seen partway through its third day.
import { STARTERS, fromStarter } from './starters.mjs';
import { addPoint, applyTripChanges, measure, newTrips, spotAt } from './trip.mjs';

const HOUR = 3_600_000;
const actor = { role: 'member', name: 'Sam' };

export function makeDemo(now = Date.now()) {
  const trips = newTrips();
  let count = 0;
  const change = (...changes) => applyTripChanges(trips, changes.map(item => ({ changeId: `demo-${(count += 1)}`, ...item })), actor);
  const ago = hours => new Date(now - hours * HOUR).toISOString();
  const [colorado, west] = STARTERS;
  change(
    { op: 'save', trip: { ...fromStarter(colorado, 'colorado'), rig: 'Diesel pickup and travel trailer', dogs: ['Biscuit', 'Moose'] } },
    { op: 'save', trip: { ...fromStarter(west, 'west'), rig: 'Diesel pickup and travel trailer', dogs: ['Biscuit', 'Moose'] } },
    { op: 'start', trip: 'colorado', at: ago(53) },
  );
  const reached = { start: 53, birmingham: 51, tupelo: 48.2, memphis: 45.6, 'little-rock': 30.5, 'fort-smith': 27.6, 'oklahoma-city': 23.8 };
  for (const [stop, hours] of Object.entries(reached)) change({ op: 'reach', trip: 'colorado', stop, at: ago(hours) });
  const log = (id, kind, hours, more = {}) => change({ op: 'log', trip: 'colorado', entry: { id, kind, at: ago(hours), ...more } });
  log('f1', 'fuel', 51, { gallons: 24.1, price: 3.59, odometer: 41210 });
  log('d1', 'dogs', 48.2);
  log('n1', 'note', 45, { text: 'Backed into the site on the second try. Biscuit supervised.' });
  log('f2', 'fuel', 30.5, { gallons: 34.2, price: 3.49, odometer: 41590 });
  log('d2', 'dogs', 27.6);
  log('f3', 'fuel', 23.9, { gallons: 31.6, price: 3.39, odometer: 41935 });
  log('n2', 'note', 23, { text: 'Crosswind all the way in. Held it at 60 and let everyone pass.' });
  log('d3', 'dogs', 2.2);
  const [trip] = trips.list;
  const photo = (id, file, hours, stop, text) => {
    const { lat, lon } = trip.stops.find(item => item.id === stop);
    trip.log.push({ id, kind: 'photo', at: ago(hours), by: 'Sam', shape: 1.5, text, lat, lon, src: `./photos/${file}.jpg` });
  };
  photo('p1', 'fire', 44, 'memphis', 'First night. Sample photo');
  photo('p2', 'snow', 22, 'oklahoma-city', 'Sample photo');
  photo('p3', 'rockies', 1.4, 'oklahoma-city', 'What we are driving toward. Sample photo');
  trip.log.sort((a, b) => a.at.localeCompare(b.at));
  const { marks } = measure(trip);
  const from = marks[6];
  for (let step = 1; step <= 8; step += 1) addPoint(trip, { ...spotAt(trip, marks, from + step * 24), at: ago(3.4 - step * 0.42) });
  return trips;
}

/** Puts the demo rig anywhere on the route, with the stops behind it reached. */
export function placeDemo(trip, share) {
  const { marks, total } = measure(trip);
  const at = share * total;
  const now = new Date().toISOString();
  trip.started ||= now;
  trip.ended = '';
  trip.stops.forEach((stop, index) => { stop.reached = marks[index] <= at + 0.5 ? stop.reached || now : ''; });
  trip.track = [[...['lat', 'lon'].map(key => spotAt(trip, marks, at)[key]), now]];
}

export const demoPower = () => ({ name: 'Sample trailer', soc: 82, volts: 13.3, battery: 212, solar: 405, loads: 168, shore: 0, generator: 0, gps: false, at: new Date(Date.now() - 60_000).toISOString() });

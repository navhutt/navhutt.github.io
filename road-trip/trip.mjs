// The trip itself: what it holds, the only ways to change it, and how far along the rig is.
// The page and the private server both use this file, so a change means the same thing in both places.

const LIMITS = { trips: 20, stops: 60, log: 2000, track: 4000, dogs: 8 };
const REMEMBERED_CHANGES = 1000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const KINDS = { start: 'Start', stop: 'Stop', fuel: 'Fuel', camp: 'Overnight', sight: 'Sight', end: 'Destination' };

/** Roads are longer than a straight line, so distances are estimates. Stops close together make them better. */
const ROAD = 1.12;
/** A stop counts as reached within this many miles. */
export const ARRIVE = 6;

/** A refusal whose message is safe to show. */
export class TripError extends Error {}

export const newTrips = () => ({ rev: 1, list: [], applied: [] });

/* ---- Checking what comes in ---- */

function text(value, max, label, needed = true) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((needed && !clean) || clean.length > max) throw new TripError(`${label} must be ${needed ? '1 to' : 'at most'} ${max} characters.`);
  return clean;
}

function id(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw new TripError('That item has an invalid id.');
  return value;
}

function number(value, low, high, label) {
  if (typeof value !== 'number' || !(value >= low && value <= high)) throw new TripError(`${label} must be between ${low} and ${high}.`);
  return value;
}

function moment(value) {
  const at = new Date(value ?? NaN);
  if (Number.isNaN(at.getTime())) throw new TripError('That entry has no valid time.');
  return at.toISOString();
}

const degrees = value => Math.round(value * 1e5) / 1e5;
const place = ({ lat, lon }) => ({
  lat: degrees(number(lat, -90, 90, 'Latitude')),
  lon: degrees(number(lon, -180, 180, 'Longitude')),
});
const maybePlace = item => (item.lat === undefined || item.lat === null ? {} : place(item));

function cleanStop(stop, known) {
  if (!Object.hasOwn(KINDS, stop?.kind)) throw new TripError('Unknown kind of stop.');
  return {
    id: id(stop.id),
    name: text(stop.name, 80, 'A stop name'),
    kind: stop.kind,
    ...place(stop),
    ft: Math.round(number(stop.ft ?? 0, -300, 15000, 'Elevation')),
    // Only arriving can set this, so editing the route on one phone never undoes an arrival from another.
    reached: known.get(stop.id)?.reached || '',
  };
}

function cleanTrip(trip, old) {
  const stops = trip.stops;
  if (!Array.isArray(stops) || stops.length > LIMITS.stops) throw new TripError(`A trip can have up to ${LIMITS.stops} stops.`);
  if (!Array.isArray(trip.dogs) || trip.dogs.length > LIMITS.dogs) throw new TripError(`Add up to ${LIMITS.dogs} dogs.`);
  const known = new Map((old?.stops || []).map(stop => [stop.id, stop]));
  const leave = trip.leave || '';
  if (leave && (!DATE.test(leave) || Number.isNaN(Date.parse(leave)))) throw new TripError('That is not a valid date.');
  return {
    id: id(trip.id),
    name: text(trip.name, 60, 'The trip name'),
    rig: text(trip.rig, 80, 'The rig', false),
    leave,
    dogs: trip.dogs.map(name => text(name, 30, 'A dog’s name')),
    stops: stops.map(stop => cleanStop(stop, known)),
    started: old?.started || '',
    ended: old?.ended || '',
    track: old?.track || [],
    log: old?.log || [],
  };
}

function cleanEntry(entry, by) {
  const common = { id: id(entry?.id), kind: entry.kind, at: moment(entry.at), by, ...maybePlace(entry) };
  if (entry.kind === 'dogs') return common;
  if (entry.kind === 'note') return { ...common, text: text(entry.text, 500, 'A note') };
  if (entry.kind === 'fuel') {
    return {
      ...common,
      gallons: number(entry.gallons, 0.1, 200, 'Gallons'),
      price: number(entry.price ?? 0, 0, 30, 'Price a gallon'),
      odometer: number(entry.odometer ?? 0, 0, 2_000_000, 'Odometer'),
    };
  }
  throw new TripError('Unknown kind of entry.');
}

/** Photos arrive with a file, so the server adds them itself instead of through the list of changes. */
export const photoEntry = (entry, by) => ({
  id: id(entry.id),
  kind: 'photo',
  at: moment(entry.at),
  by,
  ...maybePlace(entry),
  shape: number(entry.shape, 0.2, 5, 'The shape of a photo'),
  text: text(entry.text, 200, 'A caption', false),
});

/* ---- Changing a trip ---- */

export function addEntry(trip, entry) {
  if (trip.log.some(existing => existing.id === entry.id)) return;
  if (trip.log.length >= LIMITS.log) throw new TripError('This trip’s journal is full.');
  trip.log.push(entry);
  trip.log.sort((a, b) => a.at.localeCompare(b.at));
}

/** Adds a position to a trip that is under way, and ticks off a stop when the rig gets there. */
export function addPoint(trip, input) {
  if (!trip.started || trip.ended) return;
  const { lat, lon } = place(input);
  const at = moment(input.at);
  if (at < trip.started) return;
  trip.track.push([lat, lon, at]);
  // Phones that were offline send older positions late.
  trip.track.sort((a, b) => a[2].localeCompare(b[2]));
  if (trip.track.length > LIMITS.track) {
    const half = LIMITS.track / 2;
    trip.track = trip.track.filter((point, index) => index >= half || index % 2 === 0);
  }
  for (const stop of trip.stops) if (!stop.reached && miles(stop, { lat, lon }) <= ARRIVE) stop.reached = at;
}

function applyOne(trips, change, actor) {
  if (actor.role !== 'member') throw new TripError('Use a phone to change this.');
  if (change.op === 'save') {
    const index = trips.list.findIndex(trip => trip.id === change.trip?.id);
    if (index < 0 && trips.list.length >= LIMITS.trips) throw new TripError('Delete an old trip first.');
    const trip = cleanTrip(change.trip || {}, trips.list[index]);
    if (index < 0) trips.list.push(trip);
    else trips.list[index] = trip;
    return;
  }
  const trip = trips.list.find(entry => entry.id === change.trip);
  // Another phone may have deleted it. There is nothing left to change.
  if (!trip) return;
  const ops = {
    delete: () => (trips.list = trips.list.filter(entry => entry !== trip)),
    start: () => Object.assign(trip, { started: moment(change.at), ended: '' }),
    finish: () => (trip.ended = moment(change.at)),
    reach() {
      const stop = trip.stops.find(entry => entry.id === change.stop);
      if (stop) stop.reached = change.at ? moment(change.at) : '';
    },
    point: () => addPoint(trip, change),
    log: () => addEntry(trip, cleanEntry(change.entry, actor.name)),
    unlog: () => (trip.log = trip.log.filter(entry => entry.id !== change.entry || entry.kind === 'photo')),
  };
  if (!Object.hasOwn(ops, change.op)) throw new TripError('Unknown change.');
  ops[change.op]();
}

/** Applies a batch. A refused change does not block the rest, and repeating an applied one does nothing. */
export function applyTripChanges(trips, changes, actor) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 200) throw new TripError('Send between 1 and 200 changes.');
  const refused = [];
  const applied = new Set(trips.applied);
  for (const change of changes) {
    if (!change || typeof change !== 'object' || !ID.test(change.changeId || '')) throw new TripError('A change has no id.');
    if (applied.has(change.changeId)) continue;
    try {
      applyOne(trips, change, actor);
    } catch (error) {
      if (!(error instanceof TripError)) throw error;
      refused.push({ changeId: change.changeId, message: error.message });
      continue;
    }
    applied.add(change.changeId);
    trips.applied.push(change.changeId);
  }
  trips.applied = trips.applied.slice(-REMEMBERED_CHANGES);
  trips.rev += 1;
  return refused;
}

/* ---- Measuring ---- */

/** Straight-line miles between two places. */
export function miles(a, b) {
  const rad = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 7917.5 * Math.asin(Math.sqrt(h));
}

/** How far along a leg the rig is, from 0 to 1, and how many miles off the line between its two stops. */
function alongLeg(from, to, at) {
  const squeeze = Math.cos((at.lat * Math.PI) / 180);
  const dx = (to.lon - from.lon) * squeeze;
  const dy = to.lat - from.lat;
  const length = dx * dx + dy * dy;
  const part = length ? Math.min(1, Math.max(0, ((at.lon - from.lon) * squeeze * dx + (at.lat - from.lat) * dy) / length)) : 0;
  const spot = { lat: from.lat + dy * part, lon: from.lon + (to.lon - from.lon) * part };
  return { part, off: miles(spot, at) };
}

/** Where the trip stands. `marks` holds each stop's distance from the start, in estimated road miles. */
export function measure(trip) {
  const { stops, track } = trip;
  const marks = stops.map(() => 0);
  for (let i = 1; i < stops.length; i += 1) marks[i] = marks[i - 1] + miles(stops[i - 1], stops[i]) * ROAD;
  const total = marks.at(-1) || 0;
  let last = -1;
  stops.forEach((stop, index) => stop.reached && (last = index));
  const point = track.at(-1);
  let done = last >= 0 ? marks[last] : 0;
  let spot = last >= 0 ? stops[last] : stops[0];
  if (point && !(last >= 0 && stops[last].reached > point[2])) {
    spot = { lat: point[0], lon: point[1] };
    let best = Infinity;
    for (let i = Math.max(last, 0); i < stops.length - 1; i += 1) {
      const { part, off } = alongLeg(stops[i], stops[i + 1], spot);
      // The small margin keeps the earlier leg when two are as close, as on an out-and-back trip.
      if (off < best - 1) {
        best = off;
        done = marks[i] + part * (marks[i + 1] - marks[i]);
      }
    }
  }
  const ahead = stops.map((stop, index) => ({ stop, miles: marks[index] - done, index })).filter(item => item.index > last && !item.stop.reached && item.miles > 0.5);
  return { marks, total, done, left: total - done, last, spot: spot && { lat: spot.lat, lon: spot.lon }, seen: point?.[2] || '', ahead };
}

/** The place on the route that many road miles from the start. */
export function spotAt(trip, marks, at) {
  const { stops } = trip;
  const i = Math.max(0, Math.min(stops.length - 2, marks.findIndex((mark, index) => index > 0 && mark >= at) - 1));
  const part = (at - marks[i]) / (marks[i + 1] - marks[i] || 1);
  const mix = key => stops[i][key] + (stops[i + 1][key] - stops[i][key]) * part;
  return { lat: mix('lat'), lon: mix('lon'), ft: mix('ft') };
}

/** Miles a gallon needs two fill-ups with odometer readings. The first tank was used before them, so it is left out. */
export function fuelUse(log) {
  const fills = log.filter(entry => entry.kind === 'fuel');
  const spent = fills.reduce((sum, fill) => sum + fill.gallons * fill.price, 0);
  const gallons = fills.reduce((sum, fill) => sum + fill.gallons, 0);
  const read = fills.filter(fill => fill.odometer > 0).sort((a, b) => a.odometer - b.odometer);
  const burned = read.slice(1).reduce((sum, fill) => sum + fill.gallons, 0);
  const driven = read.length > 1 ? read.at(-1).odometer - read[0].odometer : 0;
  return { count: fills.length, gallons, spent, mpg: burned && driven ? driven / burned : 0 };
}

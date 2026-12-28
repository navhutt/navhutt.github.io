// Road trips in the household record, and their photos.
import { addEntry, newTrips, photoEntry, TripError } from '../road-trip/trip.mjs';
import { HttpError } from './errors.mjs';
import { Photos, readUpload } from './photos.mjs';
import { randomToken } from './secrets.mjs';

const MAX_PHOTOS = 300;

/** Records saved before road trips existed have no list yet. */
export const tripsOf = value => value.trips || newTrips();

/** Kept apart from “Our photos”, so a long trip never fills the household's picture frame. */
export class TripPhotos extends Photos {
  names(value) {
    return tripsOf(value).list.flatMap(trip => trip.log.filter(entry => entry.kind === 'photo').map(entry => entry.id));
  }

  has(value, id) {
    return this.names(value).includes(id);
  }

  async add(input, session) {
    const files = { full: readUpload(input.full, 'full'), small: readUpload(input.small, 'small') };
    const id = randomToken().slice(0, 22);
    const entry = { ...photoEntry({ ...input, id }, session.name), sent: String(input.sent || id).slice(0, 64) };
    // Checked before the files are saved, and again with the record in hand.
    const check = value => {
      const trip = tripsOf(value).list.find(item => item.id === input.trip);
      if (!trip) throw new HttpError(404, 'That trip was deleted.', 'no_trip');
      if (this.names(value).length >= MAX_PHOTOS) throw new HttpError(409, `There is room for ${MAX_PHOTOS} trip photos. Remove some first.`, 'photos_full');
      return trip;
    };
    // A phone that lost its signal before our answer sends the same photo again.
    const twin = trip => trip.log.find(item => item.sent === entry.sent);
    const earlier = twin(check(await this.household.read()));
    if (earlier) return { ok: true, id: earlier.id };
    for (const [size, content] of Object.entries(files)) await this.storage.write(`${id}-${size}.jpg`, content);
    try {
      const kept = await this.household.update(draft => {
        draft.trips = tripsOf(draft);
        const trip = check(draft);
        const same = twin(trip);
        if (same) return same.id;
        addEntry(trip, entry);
        draft.trips.rev += 1;
        return id;
      });
      if (kept !== id) await this.erase(id);
      return { ok: true, id: kept };
    } catch (error) {
      if (error instanceof HttpError || error instanceof TripError) await this.erase(id);
      throw error;
    }
  }

  async remove(tripId, id) {
    const found = await this.household.update(draft => {
      const trip = tripsOf(draft).list.find(item => item.id === tripId);
      const kept = trip?.log.filter(entry => entry.kind !== 'photo' || entry.id !== id);
      if (!trip || kept.length === trip.log.length) return false;
      trip.log = kept;
      draft.trips.rev += 1;
      return true;
    });
    if (found) await this.erase(id);
    return { ok: true };
  }
}

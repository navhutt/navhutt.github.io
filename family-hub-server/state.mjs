// The shared household record, and the only ways a device may change it.
import { newTrips } from '../road-trip/trip.mjs';
import { HttpError } from './errors.mjs';

const LIMITS = { tasks: 300, shopping: 300, events: 1000, logs: 3000 };
const VALUES = { meal: 100, name: 40 };
const REMEMBERED_CHANGES = 1000;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export const newHousehold = () => ({
  version: 1,
  rev: 1,
  tasks: [],
  shopping: [],
  events: [],
  logs: [],
  meal: '',
  name: '',
  sessions: [],
  calendar: null,
  mail: null,
  photos: [],
  trips: newTrips(),
  victron: null,
  applied: [],
});

const bad = message => new HttpError(400, message, 'invalid_change');

function text(value, max, label) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean || clean.length > max) throw bad(`${label} must be 1 to ${max} characters.`);
  return clean;
}

function identifier(value) {
  if (typeof value !== 'string' || !ID.test(value)) throw bad('That item has an invalid id.');
  return value;
}

function day(value) {
  if (!DATE.test(value || '') || Number.isNaN(Date.parse(value))) throw bad('That is not a valid date.');
  return value;
}

function cleanItem(list, item, by) {
  if (!item || typeof item !== 'object') throw bad('That item is empty.');
  const id = identifier(item.id);
  if (list === 'tasks' || list === 'shopping') {
    return { id, text: text(item.text, 100, 'An item'), done: item.done === true, by, ...(list === 'tasks' && item.due ? { due: day(item.due) } : {}) };
  }
  if (list === 'logs') {
    if (!['Feed', 'Diaper', 'Nap'].includes(item.kind)) throw bad('Unknown care entry.');
    const at = new Date(item.at);
    if (Number.isNaN(at.getTime())) throw bad('That care entry has no valid time.');
    return { id, kind: item.kind, at: at.toISOString(), by };
  }
  const time = item.time || '';
  if (!DATE.test(item.start || '') || (time && !TIME.test(time))) throw bad('That event has an invalid date or time.');
  return {
    id,
    local: true,
    source: text(item.source, 60, 'The calendar name'),
    title: text(item.title, 120, 'The event name'),
    start: item.start,
    end: '',
    time,
    allDay: !time,
    by,
  };
}

function applyOne(household, change, actor) {
  const { op, list } = change;
  // A paired TV sits in a shared room, so it can tick things off but not add, remove or rename.
  if (actor.role !== 'member' && op !== 'done') throw new HttpError(403, 'Use a phone to change this.', 'display_only');

  if (op === 'value') {
    if (!Object.hasOwn(VALUES, change.key)) throw bad('Unknown setting.');
    const value = typeof change.value === 'string' ? change.value.trim() : '';
    if (value.length > VALUES[change.key]) throw bad('That text is too long.');
    household[change.key] = value;
    return;
  }

  if (!Object.hasOwn(LIMITS, list)) throw bad('Unknown list.');
  const items = household[list];

  if (op === 'add') {
    const item = cleanItem(list, change.item, actor.name);
    if (items.some(existing => existing.id === item.id)) return;
    if (items.length >= LIMITS[list]) {
      if (list !== 'logs') throw new HttpError(409, 'That list is full. Remove something first.', 'list_full');
      items.shift();
    }
    items.push(item);
  } else if (op === 'remove') {
    const id = identifier(change.id);
    household[list] = items.filter(item => item.id !== id);
  } else if (op === 'done') {
    if (list !== 'tasks' && list !== 'shopping') throw bad('Only list items can be ticked off.');
    const id = identifier(change.id);
    const item = items.find(entry => entry.id === id);
    if (item) item.done = change.done === true;
  } else if (op === 'due') {
    if (list !== 'tasks') throw bad('Only tasks can have a due date.');
    const id = identifier(change.id);
    const due = change.due ? day(change.due) : '';
    const item = items.find(entry => entry.id === id);
    if (item) item.due = due;
  } else {
    throw bad('Unknown change.');
  }
}

/**
 * Applies a batch of changes. A refused change does not block the others: a phone that was offline
 * would otherwise keep resending the same batch forever. Resending an applied change does nothing.
 */
export function applyChanges(household, changes, actor) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 200) throw bad('Send between 1 and 200 changes.');
  const refused = [];
  const applied = new Set(household.applied);
  for (const change of changes) {
    if (!change || typeof change !== 'object' || !ID.test(change.changeId || '')) throw bad('A change has no id.');
    if (applied.has(change.changeId)) continue;
    try {
      applyOne(household, change, actor);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      refused.push({ changeId: change.changeId, message: error.message });
      continue;
    }
    applied.add(change.changeId);
    household.applied.push(change.changeId);
  }
  household.applied = household.applied.slice(-REMEMBERED_CHANGES);
  household.rev += 1;
  return refused;
}

export function sharedView(household) {
  const { tasks, shopping, events, logs, meal, name } = household;
  return { tasks, shopping, events, logs, meal, name };
}

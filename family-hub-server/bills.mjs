// Reads bill emails from one connected Gmail account and turns each into a to-do with its due date.
// The same account's shipping emails are read by packages.mjs.
import { createHash } from 'node:crypto';
import { HttpError } from './errors.mjs';
import { ReconnectError } from './google.mjs';
import { PACKAGE_SEARCH, readPackages, savePackages } from './packages.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const CHECK_EVERY = 30 * MINUTE;
const EMAILS_PER_CHECK = 25;
const REMEMBERED = 600;
const TASK_LIMIT = 280;
const TEXT_LIMIT = 100;

/** Broad on purpose: readBill decides. Gmail leaves spam and trash out of searches by itself. */
export const BILL_SEARCH =
  'newer_than:45d -in:sent -in:drafts -category:promotions ' +
  '{subject:invoice subject:bill subject:ebill subject:statement subject:autopay subject:"payment due" subject:"amount due" subject:"balance due" subject:"payment reminder"}';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export const MONTH = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
export const DATE_FORMS = [
  [/^(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/, ([, y, m, d]) => [y, m, d]],
  [/^(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/, ([, m, d, y]) => [y, m, d]],
  [new RegExp(`^(\\d{1,2})[ -]${MONTH}[ -](\\d{4})`, 'i'), ([, d, m, y]) => [y, m, d]],
  [new RegExp(`^${MONTH} ?(\\d{1,2})(?:st|nd|rd|th)?(?!\\d),? ?(\\d{4})?`, 'i'), ([, m, d, y]) => [y, m, d]],
  [/^(\d{1,2})\/(\d{1,2})(?![\d/])/, ([, m, d]) => [undefined, m, d]],
];
// Strongest wording first, so "Due Date" wins over a looser phrase earlier in the email.
const DUE_WORDS = [
  /\bdue date\b/gi,
  /\b(?:withdrawal|draft|autopay|auto pay|scheduled payment|payment) date\b/gi,
  /(?<!past )\bdue(?: by| on)?\b/gi,
  /\bpay(?:ment)? by\b/gi,
  /\b(?:drafted|charged|withdrawn|debited|processed) on\b/gi,
];
const MONEY = /\$ ?(\d[\d,]*\.\d{2})(?!\d)/;
const AMOUNT_WORDS = [
  /\b(?:amount|balance|payment|total|invoice)(?: now)? due\b/gi,
  /\b(?:bill|invoice|withdrawal|payment|total) amount\b/gi,
  /\b(?:account|current|statement|new) balance\b/gi,
];

const HANDLED = /\bpaid\b|receipt|refund|payment (?:has been |was |is )?(?:confirm|receiv|process|post|success|complete)|(?:for|received) your payment/i;
const NOT_A_BILL = /\b(?:miles|rewards?|points|year-end|tax|privacy|registration)\b/i;
const CLEARLY_A_BILL =
  /\binvoice\b|\bnew e?-?bill\b|\be?-?bill\b.{0,30}\b(?:ready|available|due|notification|notice|online|reminder)\b|\bpayment (?:is )?(?:due|reminder)\b/i;
const STATEMENT_READY = /\bstatement\b.{0,40}\b(?:ready|available|online)\b|\bmake a payment\b/i;

const dayOf = time => new Date(time).toISOString().slice(0, 10);

export function toDay([year, month, day], received) {
  const m = Number(month) || MONTHS.indexOf(String(month).slice(0, 3).toLowerCase()) + 1;
  const make = y => {
    const date = new Date(Date.UTC(y, m - 1, Number(day)));
    return date.getUTCMonth() === m - 1 && date.getUTCDate() === Number(day) ? date.getTime() : NaN;
  };
  let time;
  if (year) time = make(Number(year) + (year.length === 2 ? 2000 : 0));
  else {
    const near = new Date(received).getUTCFullYear();
    time = [near - 1, near, near + 1].map(make).filter(Number.isFinite)
      .sort((a, b) => Math.abs(a - received) - Math.abs(b - received))[0];
  }
  // A date far from the email's own is something else, such as a contract's end.
  return time > received - 60 * DAY && time < received + 120 * DAY ? dayOf(time) : '';
}

function findDue(text, received) {
  const plain = text.replace(/\$ ?\d[\d,]*(?:\.\d{2})?/g, ' ').replace(/ +/g, ' ');
  for (const words of DUE_WORDS) {
    for (const match of plain.matchAll(words)) {
      const after = plain.slice(match.index + match[0].length, match.index + match[0].length + 70);
      // The date must be the first number, or month name, after the wording.
      const at = after.search(new RegExp(`\\d|\\b${MONTH} ?\\d`, 'i'));
      if (at < 0 || at > 35) continue;
      for (const [form, read] of DATE_FORMS) {
        const found = after.slice(at).match(form);
        const day = found && toDay(read(found), received);
        if (day) return day;
      }
    }
  }
  if (/\bdue (?:up)?on receipt\b|\bdue today\b/i.test(plain)) return dayOf(received);
  if (/\bdue tomorrow\b/i.test(plain)) return dayOf(received + DAY);
  const days = plain.match(/\bdue in (\d{1,2}) days?\b/i);
  return days ? dayOf(received + Number(days[1]) * DAY) : '';
}

function findAmount(text) {
  // A card statement lists a minimum and a full balance. Choosing between them is up to the person.
  if (/\bminimum (?:payment|amount)\b/i.test(text)) return '';
  for (const words of AMOUNT_WORDS) {
    for (const match of text.matchAll(words)) {
      const after = text.slice(match.index + match[0].length, match.index + match[0].length + 40).match(/^[^\d$]*(\$ ?\d[\d,]*\.\d{2})(?!\d)/);
      if (after) return after[1].replace(' ', '');
    }
  }
  const all = new Set([...text.matchAll(new RegExp(MONEY, 'g'))].map(match => match[1]));
  return all.size === 1 ? `$${[...all][0]}` : '';
}

export function findSender(from, subject, text) {
  // Someone forwarded it by hand, so the company is named inside.
  const inner = /^\s*fwd?:/i.test(subject) && text.match(/\bFrom: ([^<>]{0,80}<[^<>\s]+@[^<>\s]+>)/i)?.[1];
  const [, name, address] = (inner || from).match(/^\s*"?([^"<]*?)"?\s*<([^>]*)>/) || [null, '', inner || from];
  const clean = name.replace(/[\u0000-\u001f®™©]/g, '').replace(/\s+/g, ' ').trim();
  if (clean && !clean.includes('@') && !/^(?:no.?reply|do.?not.?reply|billing|invoices?|notifications?|customer service)$/i.test(clean)) return clean.slice(0, 50);
  const domain = String(address).split('@')[1]?.toLowerCase().split('.') || [];
  const label = domain.at(-2) || 'Unknown sender';
  return label[0].toUpperCase() + label.slice(1, 50);
}

/** Returns { sender, amount, due } for a bill that still needs attention, or null. `due` is '' when the email does not say. */
export function readBill({ from = '', subject = '', text = '', received }) {
  if (HANDLED.test(subject) || NOT_A_BILL.test(subject)) return null;
  const all = `${subject} ${text}`.replace(/[*|_]/g, ' ').replace(/\s+/g, ' ');
  const due = findDue(all, received);
  const amount = findAmount(all);
  const aboutMoney = /\b(?:e?-?bill|invoice|statement|autopay|payment|balance|amount)\b/i.test(subject);
  if (!aboutMoney || !(due || CLEARLY_A_BILL.test(subject) || (/\bstatement\b/i.test(subject) && STATEMENT_READY.test(all)))) return null;
  return { sender: findSender(from, subject, text), amount, due };
}

function htmlText(html) {
  const named = { nbsp: ' ', amp: '&', dollar: '$', lt: '<', gt: '>', quot: '"', apos: "'" };
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d{1,6});/g, (whole, code) => String.fromCodePoint(Math.min(Number(code), 0x10ffff)))
    .replace(/&#x([0-9a-f]{1,5});/gi, (whole, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&(\w+);/g, (whole, name) => named[name] ?? ' ');
}

/** Turns Gmail's nested message into the few things readBill needs. */
export function openEmail(message) {
  const header = name => message.payload?.headers?.find(item => item.name.toLowerCase() === name)?.value || '';
  const bodies = { 'text/plain': '', 'text/html': '' };
  const visit = part => {
    if (part?.mimeType in bodies && part.body?.data && !part.filename) {
      bodies[part.mimeType] += Buffer.from(part.body.data, 'base64url').toString('utf8').slice(0, 300_000);
    }
    part?.parts?.forEach(visit);
  };
  visit(message.payload);
  const text = `${bodies['text/plain']} ${htmlText(bodies['text/html'])}`.replace(/[\u200b-\u200f\u034f\u00ad\ufeff]/g, '').replace(/\s+/g, ' ');
  return { from: header('from'), to: header('to'), subject: header('subject'), text, received: Number(message.internalDate) };
}

export class Bills {
  constructor({ household, sealer, google, timeZone, now = Date.now, log = console }) {
    Object.assign(this, { household, sealer, google, timeZone, now, log });
    this.checkedAt = 0;
    this.running = null;
  }

  /** Checks at most every half hour. Called while a device is open, because a free server sleeps in between. */
  checkSoon(mail) {
    if (!mail || mail.needsReconnect || this.running || this.now() - this.checkedAt < CHECK_EVERY) return;
    this.check().catch(error => this.log.error(`Bill check failed: ${error.name}: ${error.code || 'unknown'}`));
  }

  check() {
    this.running ||= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async run() {
    this.checkedAt = this.now();
    const { mail } = await this.household.read();
    if (!mail) return 0;
    try {
      const refreshToken = this.sealer.open('mail', mail.token);
      if (!refreshToken) throw new ReconnectError();
      const opened = new Map();
      const read = async (search, seen = []) => {
        const known = new Set(seen);
        const fresh = (await this.google.findEmails(refreshToken, search)).filter(id => !known.has(id)).slice(0, EMAILS_PER_CHECK);
        for (const id of fresh) if (!opened.has(id)) opened.set(id, openEmail(await this.google.readEmail(refreshToken, id)));
        return fresh.map(id => ({ id, ...opened.get(id) }));
      };
      const found = (await read(BILL_SEARCH, mail.seen)).map(email => ({ ...email, bill: readBill(email) }));
      const shipping = (await read(PACKAGE_SEARCH, mail.packagesSeen)).map(email => ({ ...email, packages: readPackages({ ...email, mailbox: mail.email }, this.timeZone) }));
      return found.length || shipping.length ? await this.save(mail.token, found, shipping) : 0;
    } catch (error) {
      if (error instanceof ReconnectError) {
        await this.household.update(draft => {
          if (draft.mail?.token !== mail.token) return;
          draft.mail.needsReconnect = true;
          draft.rev += 1;
        });
      }
      throw error;
    }
  }

  save(token, found, shipping) {
    return this.household.update(draft => {
      // Someone disconnected, or connected another account, while this check was running.
      if (draft.mail?.token !== token) return 0;
      const { mail } = draft;
      const seen = new Set(mail.seen);
      // Paid bills stay for a month, then make room.
      const old = dayOf(this.now() - 30 * DAY);
      const kept = draft.tasks.filter(task => !(task.bill && task.done && task.due && task.due < old));
      let added = 0;
      for (const { id, received, subject, bill } of found.sort((a, b) => a.received - b.received)) {
        if (bill && kept.length >= TASK_LIMIT) continue;
        seen.add(id);
        if (!bill || this.isHistory(bill, received, mail.since)) continue;
        // A reminder that repeats a bill is not added twice. Two bills that differ in any way are both kept.
        const same = bill.due ? [bill.due, bill.amount] : [subject, bill.amount, dayOf(received).slice(0, 7)];
        const name = createHash('sha256').update(JSON.stringify([bill.sender.toLowerCase(), ...same])).digest('hex').slice(0, 24);
        if (seen.has(name)) continue;
        seen.add(name);
        const verb = bill.due || bill.amount ? 'Pay' : 'Check bill from';
        const text = [verb, bill.sender, bill.amount].filter(Boolean).join(' ').slice(0, TEXT_LIMIT);
        kept.push({ id: `bill-${name}`, text, done: false, by: 'Email', due: bill.due, bill: bill.sender });
        added += 1;
      }
      draft.tasks = kept;
      mail.seen = [...seen].slice(-REMEMBERED);
      added += savePackages(draft, shipping, this.now());
      draft.rev += 1;
      return added;
    });
  }

  /** On the first check, bills from before the account was connected were probably paid already. */
  isHistory(bill, received, since) {
    if (received >= since) return false;
    return bill.due ? bill.due < dayOf(since - DAY) : received < since - 14 * DAY;
  }

  async connect(email, refreshToken) {
    await this.household.update(draft => {
      const same = draft.mail?.email === email ? draft.mail : null;
      draft.mail = { email, token: this.sealer.seal('mail', refreshToken), since: same?.since ?? this.now(), seen: same?.seen ?? [], packagesSeen: same?.packagesSeen ?? [], needsReconnect: false };
      draft.rev += 1;
    });
    // An earlier check may still be running for the account this one replaces.
    await this.running?.catch(() => {});
    try {
      return await this.check();
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      await this.forget();
      throw error;
    }
  }

  /** Bills and packages already on the list stay. */
  forget() {
    return this.household.update(draft => {
      draft.mail = null;
      draft.rev += 1;
    });
  }

  async disconnect() {
    const { mail, calendar } = await this.household.read();
    await this.forget();
    const refreshToken = mail && this.sealer.open('mail', mail.token);
    // Google ends every permission an account gave this app at once, so a shared account keeps its calendar only without this step.
    if (!refreshToken || calendar?.email === mail.email) return;
    await this.google.revoke(refreshToken).catch(() => this.log.error('Google did not confirm the bill email was disconnected'));
  }
}

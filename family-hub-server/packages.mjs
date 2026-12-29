// Reads shipping emails from the connected Gmail account and keeps one to-do per package.
// Pirate Ship has no public API, so its receipts are what tell us about labels someone bought.
import { createHash } from 'node:crypto';
import { DATE_FORMS, findSender, MONTH, toDay } from './bills.mjs';

const DAY = 24 * 60 * 60_000;
const TASK_LIMIT = 280;
const TEXT_LIMIT = 100;
const REMEMBERED = 900;
const KEEP_DONE = 7 * DAY;
const LABEL_IS_NEWS = 3 * DAY;

/** Broad on purpose: readPackages decides. */
export const PACKAGE_SEARCH =
  'newer_than:14d -in:sent -in:drafts -category:promotions ' +
  '{subject:shipped subject:shipment subject:delivered subject:delivery subject:package subject:tracking subject:"on its way" from:pirateship.com}';

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const CARRIER_ADDRESS = /@(?:[\w-]+\.)*(?:ups|usps|fedex)\.com>?\s*$/i;
const PIRATE_SHIP = /@(?:[\w-]+\.)*pirateship\.com>?\s*$/i;
const AMAZON = /@(?:[\w-]+\.)*amazon\.com>?\s*$/i;

// Links are built from the number alone. A link inside an email could lead anywhere.
const link = {
  UPS: number => `https://www.ups.com/track?tracknum=${number}`,
  USPS: number => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${number}`,
  FedEx: number => `https://www.fedex.com/fedextrack/?trknbr=${number}`,
};

export const localDay = (time, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(time);
const plusDays = (day, days) => new Date(Date.parse(day) + days * DAY).toISOString().slice(0, 10);

function findNumbers(text, from) {
  if (AMAZON.test(from)) {
    const order = text.match(/\b\d{3}-\d{7}-\d{7}\b/)?.[0];
    if (!order) return [];
    // One order can arrive in several boxes. Only the tracking link tells them apart.
    const shipment = text.match(/[?&]shipmentId=([A-Za-z0-9]{6,20})\b/)?.[1];
    const url = shipment
      ? `https://www.amazon.com/progress-tracker/package?orderId=${order}&shipmentId=${shipment}`
      : `https://www.amazon.com/gp/your-account/order-details?orderID=${order}`;
    return [{ carrier: 'Amazon', number: shipment ? `${order}/${shipment}` : order, url }];
  }
  const found = new Map();
  const add = (carrier, number) => found.set(number, { carrier, number, url: link[carrier](number) });
  for (const [number] of text.matchAll(/\b1Z[0-9A-Z]{16}\b/g)) add('UPS', number);
  for (const [number] of text.matchAll(/(?<!\d)9[1-5]\d{2}(?: ?\d{4}){4}(?: ?\d{2}| ?\d{4} ?\d{2})?(?!\d)/g)) add('USPS', number.replace(/ /g, ''));
  // FedEx numbers are plain digits, so they only count right after wording about tracking.
  if (!found.size) for (const [, number] of text.matchAll(/\btrack(?:ing)?\b[^.\d]{0,40}?(?<!\d)(\d{15}|\d{12})(?!\d)/gi)) add('FedEx', number);
  return [...found.values()];
}

function findStatus(subject, text) {
  if (/\bout for delivery\b/i.test(subject)) return 'out';
  if (/\b(?:delivered|has arrived)\b/i.test(subject) && !/\b(?:will|to|not|be|expected|scheduled|attempt\w*)\b.{0,20}\bdelivered\b/i.test(subject)) return 'delivered';
  if (/\bshipped\b|\bon (?:its|the) way\b/i.test(subject)) return 'shipped';
  // Shops also write that they will tell you when it is out for delivery.
  if (/(?<!\b(?:when|once) (?:your|the) )\b(?:item|package|order) is out for delivery\b/i.test(text)) return 'out';
  if (/\bshipped\b|\bon (?:its|the) way\b|\b(?:scheduled|expected|estimated) (?:for )?delivery\b|\bin transit\b|\bshipment\b|\barriving\b|\barrived at\b/i.test(`${subject} ${text}`)) return 'shipped';
  return '';
}

function findArrival(text, received, timeZone) {
  const today = localDay(received, timeZone);
  const words = /\b(?:arriving(?: on| by)?|(?:estimated|expected|scheduled) (?:for )?delivery(?: date)?(?: on| by)?:?|deliver your package(?: on| by)?|ETA by [A-Za-z]{2,10})\s+/gi;
  for (const match of text.matchAll(words)) {
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 60);
    if (/^today\b/i.test(after)) return today;
    if (/^tomorrow\b/i.test(after)) return plusDays(today, 1);
    const weekday = after.match(/^(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?,?\s*/i);
    const date = after.slice(weekday?.[0].length || 0);
    if (new RegExp(`^(?:\\d|${MONTH} ?\\d)`, 'i').test(date)) {
      for (const [form, read] of DATE_FORMS) {
        const found = date.match(form);
        const day = found && toDay(read(found), received);
        if (day) return day;
      }
    }
    if (weekday) {
      const ahead = (WEEKDAYS.indexOf(weekday[1].toLowerCase()) - new Date(today).getUTCDay() + 7) % 7;
      return plusDays(today, ahead || 7);
    }
  }
  return '';
}

function findShop(from, subject, text) {
  if (AMAZON.test(from)) {
    const item = subject.match(/\bitems?: (.{2,50})$/i)?.[1];
    return item ? `Amazon: ${item}` : 'Amazon';
  }
  if (!CARRIER_ADDRESS.test(from)) return findSender(from, subject, text).replace(/ (?:notifications?|orders?|shipping|tracking)$/i, '');
  // Carriers name the shop inside the email.
  const shop = text.match(/\b(?:From|[Ss]hipped from):? (.{2,40}?) (?=(?:Estimated|Expected|Scheduled|Delivered|Out for|Track|Arriv|In Transit)\b)/)?.[1];
  return shop && !shop.includes('@') ? shop.trim() : '';
}

/**
 * Returns the packages an email is about, as { key, carrier, number, url, shop, fromShop, kind, status, due }.
 * `due` is '' when the email gives no day. Order confirmations and food deliveries have no tracking number, so they give none.
 */
export function readPackages({ from = '', to = '', mailbox = '', subject = '', text = '', received }, timeZone = 'America/Chicago') {
  const all = text.replace(/[\u200e\u200f\u202a-\u202e]/g, '').replace(/[*|_]/g, ' ').replace(/\s+/g, ' ');
  const receipt = PIRATE_SHIP.test(from) && all.match(/\bPayment Receipt #(\d{6,12})\b/)?.[1];
  if (receipt) {
    const label = all.match(/\bLabel \[? ?([^:$[\]]{1,50}): (\d{1,4}) Label Batch\b/);
    if (!label) return [];
    const url = `https://ship.pirateship.com/reports/receipt?id=${receipt}`;
    return [{ key: `Pirate Ship ${receipt}`, carrier: 'Pirate Ship', number: receipt, url, shop: label[1].trim(), kind: 'label', count: Number(label[2]), status: 'label', due: '' }];
  }
  // Amazon's shipment id only appears inside a link, where underscores matter.
  const numbers = findNumbers(AMAZON.test(from) ? text.replace(/[\u200e\u200f\u202a-\u202e]/g, '') : `${subject} ${all}`, from);
  const status = numbers.length ? findStatus(subject, all) : '';
  // An email that lists several numbers does not say which one of them arrived.
  if (!status || (status === 'delivered' && numbers.length > 1)) return [];
  const due = status === 'delivered' || status === 'out' ? localDay(received, timeZone) : findArrival(`${subject} ${all}`, received, timeZone);
  // A tracking email addressed to someone else is the copy Pirate Ship sends of a package this household shipped.
  const sent = PIRATE_SHIP.test(from) && mailbox && to && !to.toLowerCase().includes(mailbox.toLowerCase());
  const kind = sent ? 'sent' : /\breturn\b/i.test(subject) ? 'return' : 'package';
  const shop = sent ? findSender(to, '', '') : findShop(from, subject, all);
  const fromShop = !CARRIER_ADDRESS.test(from);
  return numbers.map(item => ({ key: `${item.carrier} ${item.number}`, ...item, shop, fromShop, kind, status, due }));
}

function wording({ kind, shop, carrier, count }) {
  if (kind === 'label') return `Drop off ${count > 1 ? `${count} packages` : 'package'}: ${shop} (Pirate Ship)`;
  if (kind === 'sent') return `Package to ${shop} (${carrier})`;
  if (kind === 'return') return `Return to ${shop || 'shop'} (${carrier})`;
  if (!shop) return `${carrier} package`;
  return carrier === 'Amazon' ? shop : `${shop} package (${carrier})`;
}

/** Updates the household's to-dos from the emails just read. Returns how many packages are new on the list. */
export function savePackages(draft, emails, now) {
  const { mail } = draft;
  const seen = new Set(mail.packagesSeen);
  // Finished packages stay for a week, then make room.
  draft.tasks = draft.tasks.filter(task => !(task.package && task.done && task.package.at < now - KEEP_DONE));
  let added = 0;
  for (const { id, received, packages } of emails.toSorted((a, b) => b.received - a.received)) {
    // Newest first: once a package is known, an older email about it only helps to name the shop.
    if (packages.length && draft.tasks.length >= TASK_LIMIT && packages.some(item => !seen.has(item.key))) continue;
    seen.add(id);
    for (const item of packages) {
      const taskId = `pkg-${createHash('sha256').update(item.key).digest('hex').slice(0, 24)}`;
      const task = draft.tasks.find(entry => entry.id === taskId);
      const details = { carrier: item.carrier, number: item.number, url: item.url, shop: item.shop, fromShop: item.fromShop === true, kind: item.kind, status: item.status, at: received };
      if (!task) {
        // Someone removed it, or it had already arrived when we first heard of it.
        const skip = seen.has(item.key) || item.status === 'delivered' || (item.kind === 'label' && received < now - LABEL_IS_NEWS);
        seen.add(item.key);
        if (skip) continue;
        draft.tasks.push({ id: taskId, text: wording(item).slice(0, TEXT_LIMIT), done: false, by: 'Email', due: item.due, package: details });
        added += 1;
        continue;
      }
      const current = task.package;
      // The shop's own name beats the sender name a carrier prints on the label.
      const fromShop = item.fromShop && !current.fromShop;
      const shop = fromShop || !current.shop ? item.shop || current.shop : current.shop;
      if (received >= current.at) {
        Object.assign(current, { status: item.status, at: received });
        if (item.due) task.due = item.due;
        if (item.status === 'delivered') task.done = true;
      } else if (!task.due) task.due = item.due;
      Object.assign(current, { shop, fromShop: current.fromShop || item.fromShop === true });
      task.text = wording({ ...item, kind: current.kind, shop }).slice(0, TEXT_LIMIT);
    }
  }
  mail.packagesSeen = [...seen].slice(-REMEMBERED);
  return added;
}

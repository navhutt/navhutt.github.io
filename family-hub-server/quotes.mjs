// The household's own main quote. Members set it in Settings, or by emailing the connected Gmail account.
import { HttpError } from './errors.mjs';

const CHECK_EVERY = 2 * 60_000;
const EMAILS_PER_CHECK = 10;
const TEXT_LIMIT = 280;
const AUTHOR_LIMIT = 80;

/** readQuote decides what counts. Gmail leaves spam and trash out of searches by itself. */
export const QUOTE_SEARCH = 'newer_than:2d in:inbox subject:"family quote"';

const SUBJECT = /^\s*family quote\b\s*[:\-–—]?\s*(.*)$/i;
const CLEAR = /^(?:off|clear|remove|verse)[.!]?$/i;
const SIGNATURE = /^(?:-- ?|sent from my .{1,40}|get outlook for .{1,40})$/i;

const clip = (value, limit) => (value.length > limit ? `${value.slice(0, limit - 1).trimEnd()}…` : value);

/** Splits what someone typed into the quote and who said it. Empty text means "show the verse again". */
export function parseQuote(typed) {
  const lines = [];
  for (const raw of typed.replace(/[\u200b-\u200f\u00ad\ufeff]/g, '').split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, ' ').trim();
    if (SIGNATURE.test(line)) break;
    if (line) lines.push(line);
  }
  let author = '';
  if (lines.length > 1 && /^[-–—~]/.test(lines.at(-1))) author = lines.pop().replace(/^[-–—~\s]+/, '');
  else if (lines.length) {
    // On one line, the name must follow the end of a sentence, so a dash inside a quote stays in the quote.
    const found = lines.at(-1).match(/^(.*[.!?…"”'’])\s*[-–—~]+\s*([^.!?]{2,80})$/);
    if (found) [, lines[lines.length - 1], author] = found;
  }
  const text = lines.join('\n').replace(/^["“]\s*([^"“”]*?)\s*["”]$/, '$1').trim();
  if (CLEAR.test(text)) return { text: '', author: '' };
  return { text: clip(text, TEXT_LIMIT), author: text ? clip(author, AUTHOR_LIMIT) : '' };
}

function bodyText(payload) {
  const bodies = { 'text/plain': '', 'text/html': '' };
  const visit = part => {
    if (part?.mimeType in bodies && part.body?.data && !part.filename) {
      bodies[part.mimeType] += Buffer.from(part.body.data, 'base64url').toString('utf8').slice(0, 20_000);
    }
    part?.parts?.forEach(visit);
  };
  visit(payload);
  // Gmail wraps its plain copy at 78 letters, so the HTML copy is the one with the person's own line breaks.
  if (!bodies['text/html'].trim()) return bodies['text/plain'].replace(/([^\s-]) \r?\n/g, '$1 ');
  const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…' };
  return bodies['text/html']
    .replace(/<(style|script|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<(?:br|\/?(?:div|p|li|h\d|blockquote|tr))\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d{1,6});/g, (whole, code) => String.fromCodePoint(Math.min(Number(code), 0x10ffff)))
    .replace(/&#x([0-9a-f]{1,5});/gi, (whole, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&(\w+);/g, (whole, name) => named[name] ?? whole);
}

/** Anyone can type any From address, so this believes one only when Gmail itself vouches for it. */
function provenSender(message, mailbox) {
  const headers = message.payload?.headers || [];
  const values = name => headers.filter(item => item.name.toLowerCase() === name).map(item => item.value);
  const from = values('from');
  if (from.length !== 1) return '';
  const address = (from[0].match(/<([^<>]*)>\s*$/)?.[1] ?? from[0]).trim().toLowerCase();
  if (!/^[^\s@<>",]+@[^\s@<>",]+$/.test(address)) return '';
  const labels = message.labelIds || [];
  // Only the account's owner can put an email under Sent. One sent to someone else is not for the hub.
  if (labels.includes('SENT')) return labels.includes('INBOX') && address === mailbox ? address : '';
  // Gmail adds its own result on top. A lower one may have been written by the sender.
  const [server, ...results] = (values('authentication-results')[0] || '').toLowerCase().split(';').map(part => part.trim());
  const domain = address.split('@')[1];
  const passed = results.some(part => /^dmarc=pass\b/.test(part) && part.match(/\bheader\.from=([^\s;]+)/)?.[1] === domain);
  return server === 'mx.google.com' && passed ? address : '';
}

/** Returns { text, author, at } for a quote email from the family, or null. */
export function readQuote(message, { mailbox, members }) {
  const subject = message.payload?.headers?.find(item => item.name.toLowerCase() === 'subject')?.value || '';
  const match = subject.match(SUBJECT);
  const sender = match && provenSender(message, mailbox);
  if (!sender || !(members.has(sender) || sender === mailbox)) return null;
  const typed = match[1].trim() || bodyText(message.payload);
  // An empty email is a slip, not a request to remove the quote.
  return typed.trim() ? { ...parseQuote(typed), at: Number(message.internalDate) } : null;
}

export class Quotes {
  constructor({ household, sealer, google, members, now = Date.now, log = console }) {
    Object.assign(this, { household, sealer, google, members, now, log });
    this.checkedAt = 0;
    this.running = false;
    this.opened = new Set();
  }

  /** Called while a device is open, because a free server sleeps in between. */
  checkSoon(mail) {
    if (!mail || mail.needsReconnect || this.running || this.now() - this.checkedAt < CHECK_EVERY) return;
    this.running = true;
    this.checkedAt = this.now();
    this.check(mail)
      // The bill check also uses this permission, and tells people when it has to be renewed.
      .catch(error => this.log.error(`Quote check failed: ${error.name}: ${error.code || 'unknown'}`))
      .finally(() => {
        this.running = false;
      });
  }

  async check(mail) {
    const refreshToken = this.sealer.open('mail', mail.token);
    if (!refreshToken) return;
    const ids = (await this.google.findEmails(refreshToken, QUOTE_SEARCH)).slice(0, EMAILS_PER_CHECK);
    let newest = null;
    const fresh = ids.filter(id => !this.opened.has(id));
    for (const id of fresh) {
      const quote = readQuote(await this.google.readEmail(refreshToken, id), { mailbox: mail.email, members: this.members });
      if (quote && (!newest || quote.at > newest.at)) newest = quote;
    }
    if (newest) {
      await this.household.update(draft => {
        // A later change, from an email or from Settings, wins. So does disconnecting the account meanwhile.
        if (draft.mail?.token !== mail.token || newest.at <= (draft.quote?.at || 0)) return;
        draft.quote = newest;
        draft.rev += 1;
      });
    }
    this.opened = new Set(ids);
  }

  set(input) {
    const text = typeof input.text === 'string' ? input.text.trim() : '';
    const author = typeof input.author === 'string' ? input.author.replace(/\s+/g, ' ').trim() : '';
    if (text.length > TEXT_LIMIT) throw new HttpError(400, `Keep the quote to ${TEXT_LIMIT} characters.`);
    if (author.length > AUTHOR_LIMIT) throw new HttpError(400, `Keep the name to ${AUTHOR_LIMIT} characters.`);
    return this.household.update(draft => {
      draft.quote = { text, author: text ? author : '', at: this.now() };
      draft.rev += 1;
      return { ok: true };
    });
  }
}

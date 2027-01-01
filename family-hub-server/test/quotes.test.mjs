import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { parseQuote, readQuote } from '../quotes.mjs';
import { Client, startHub } from './helpers.mjs';

const PASS = 'mx.google.com; dkim=pass header.i=@example.com; dmarc=pass (p=NONE) header.from=example.com';
const encode = text => Buffer.from(text).toString('base64url');
const email = (id, { subject = 'Family quote', text = '', html = '', from = 'Alex <alex@example.com>', results = [PASS], labels = ['INBOX'], at = Date.now() } = {}) => ({
  id,
  internalDate: String(at),
  labelIds: labels,
  payload: {
    mimeType: 'multipart/alternative',
    headers: [...results.map(value => ({ name: 'Authentication-Results', value })), { name: 'From', value: from }, { name: 'Subject', value: subject }],
    parts: [
      { mimeType: 'text/plain', body: { data: encode(text) } },
      { mimeType: 'text/html', body: { data: encode(html) } },
    ],
  },
});
const family = { mailbox: 'bills@example.com', members: new Set(['alex@example.com']) };
const read = options => {
  const quote = readQuote(email('a', options), family);
  return quote && [quote.text, quote.author];
};

test('splits the quote from the name', () => {
  const split = typed => Object.values(parseQuote(typed));
  assert.deepEqual(split('“One line.\nAnother line.”\n\n- Homer, The Iliad\n\nSent from my iPhone'), ['One line.\nAnother line.', 'Homer, The Iliad']);
  assert.deepEqual(split('Be kind. - Grandma'), ['Be kind.', 'Grandma']);
  assert.deepEqual(split('"Be kind." — Grandma'), ['Be kind.', 'Grandma']);
  assert.deepEqual(split('Well-known things - like this - stay whole'), ['Well-known things - like this - stay whole', '']);
  assert.deepEqual(split('Be kind.\n-- \nAlex Example\n555-0100'), ['Be kind.', '']);
  assert.deepEqual(split('Off'), ['', '']);
  assert.equal(parseQuote('a'.repeat(400)).text.length, 280);
});

test('reads the subject, HTML and plain emails', () => {
  assert.deepEqual(read({ subject: 'family quote: Be kind. - Grandma' }), ['Be kind.', 'Grandma']);
  assert.deepEqual(read({ text: 'wrapped\ncopy', html: '<div dir="ltr">Don&#39;t stop.<div>Keep going.</div><div><br></div><div>- Mom &amp; Dad</div></div>' }), ["Don't stop.\nKeep going.", 'Mom & Dad']);
  assert.deepEqual(read({ text: 'A long line that \r\ncontinues.\r\n- Alex\r\n' }), ['A long line that continues.', 'Alex']);
  assert.equal(read({ text: '  ' }), null);
});

test('ignores anyone Gmail does not vouch for', () => {
  const text = 'Hi';
  assert.deepEqual(read({ text }), ['Hi', '']);
  assert.equal(read({ text, from: 'Eve <eve@example.com>' }), null);
  assert.equal(read({ text, from: '"alex@example.com" <eve@example.com>' }), null);
  assert.equal(read({ text, results: [] }), null);
  assert.equal(read({ text, results: ['mx.google.com; dmarc=fail header.from=example.com', PASS] }), null);
  assert.equal(read({ text, results: [PASS.replace('mx.google.com', 'mx.evil.test')] }), null);
  assert.equal(read({ text, results: [PASS.replace('from=example.com', 'from=evil.test')] }), null);
  assert.equal(read({ text, subject: 'Quote for the roof' }), null);
  assert.equal(read({ text, subject: 'Re: Family quote' }), null);
});

test('the connected account can email itself, but its email to others is not a quote', () => {
  const own = { text: 'Hi', from: 'bills@example.com', results: [] };
  assert.deepEqual(read({ ...own, labels: ['SENT', 'INBOX'] }), ['Hi', '']);
  assert.equal(read({ ...own, labels: ['SENT'] }), null);
  assert.equal(read({ ...own, labels: ['INBOX'] }), null);
});

let hub;
let clock;
beforeEach(async () => {
  clock = Date.now();
  hub = await startHub({ now: () => clock });
});
afterEach(() => hub.stop());

async function member() {
  const client = new Client(hub);
  await client.signIn({ email: 'alex@example.com', given_name: 'Alex' });
  return client;
}
const shown = async client => (await client.get('/api/state')).body.quote;
async function until(client, text) {
  for (let i = 0; i < 100; i += 1) {
    const quote = await shown(client);
    if ((quote?.text ?? null) === text) return quote;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return assert.fail(`The quote never became ${text}`);
}

test('a member sets and removes the quote, and a visitor or TV cannot', async () => {
  const alex = await member();
  assert.equal(await shown(alex), null);
  assert.equal((await alex.post('/api/quote', { text: ' Be kind. ', author: 'Grandma' })).status, 200);
  assert.deepEqual(await shown(alex), { text: 'Be kind.', author: 'Grandma' });
  assert.equal((await alex.post('/api/quote', { text: 'a'.repeat(281) })).status, 400);
  assert.equal((await new Client(hub).post('/api/quote', { text: 'No' })).status, 401);

  const tv = new Client(hub);
  const { code } = (await tv.post('/api/pair/start')).body;
  await alex.post('/api/pair/approve', { code });
  await tv.post('/api/pair/poll');
  assert.equal((await tv.post('/api/quote', { text: 'No' })).status, 403);
  assert.equal((await shown(tv)).text, 'Be kind.');

  await alex.post('/api/quote', { text: '' });
  assert.equal(await shown(alex), null);
});

test('an email changes the quote, and the newest change wins', async () => {
  const alex = await member();
  await alex.signIn({ email: 'bills@example.com' }, '/auth/google?for=bills');
  await until(alex, null);
  const mail = (id, text) => hub.fake.emails.unshift(email(id, { text, at: clock }));

  clock += 3 * 60_000;
  mail('one', 'First.\n- Alex');
  assert.deepEqual(await until(alex, 'First.'), { text: 'First.', author: 'Alex' });

  clock += 60_000;
  mail('two', 'From email');
  clock += 60_000;
  await alex.post('/api/quote', { text: 'From Settings' });
  clock += 3 * 60_000;
  await shown(alex);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await shown(alex)).text, 'From Settings');

  mail('three', 'off');
  clock += 3 * 60_000;
  await until(alex, null);
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, test } from 'node:test';
import { openEmail, readBill } from '../bills.mjs';
import { Client, startHub } from './helpers.mjs';

const RECEIVED = Date.parse('2026-12-19T03:00:00Z');
const read = (subject, text, from = 'Example Gas <no-reply@billing.example>') => readBill({ from, subject, text, received: RECEIVED });

// The wording follows real bill emails. Companies, amounts and dates are made up.
test('finds the due date and amount in the wordings companies use', () => {
  const cases = [
    ['Bill Ready Notification', '*Account Number:* 0123456789 *Bill Amount* $ 16.40 *Due Date* 01/11/2027', '2027-01-11', '$16.40'],
    ['Example Gas Invoice# UB123-12162026 Notification', '| Invoice Number: | | UB123-12162026 | | Invoice Due Date: | | 1/5/2027 | | Balance Due: | | $25.10 |', '2027-01-05', '$25.10'],
    ['Bill Notification', 'Your account balance is $ 1,256.70 Due Date 04-JAN-2027 or call 1-800-555-0100', '2027-01-04', '$1,256.70'],
    ['Your insurance Bill is Available', 'Withdrawal Date: January 01, 2027 Withdrawal Amount: $278.30', '2027-01-01', '$278.30'],
    ['Invoice 1609 due from Example Plumbing - $150.00', 'Your invoice is due on Friday, January 8.', '2027-01-08', '$150.00'],
    ['New invoice', 'Amount due: $79.95 due by Dec 28th, 2026', '2026-12-28', '$79.95'],
    ['New invoice', 'Balance due $60.00 by post. Due upon receipt', '2026-12-19', '$60.00'],
    ['Payment reminder', 'Your payment is due in 5 days.', '2026-12-24', ''],
    ['Your credit card statement is available', 'Total Minimum Payment Due $35.00 Statement Balance $3195.30 Payment Due Date 2027-01-20', '2027-01-20', ''],
  ];
  for (const [subject, text, due, amount] of cases) {
    const bill = read(subject, text);
    assert.deepEqual([bill?.due, bill?.amount], [due, amount], subject);
  }
});

test('keeps a bill without a due date, and does not guess one', () => {
  assert.equal(read('Your invoice', 'Invoice date 12/19/2026. Please see the attached PDF.').due, '');
  assert.equal(read('New invoice', 'Due date: 13/45/2026').due, '');
  assert.equal(read('New invoice', 'Contract due date 01/11/2031').due, '');
  assert.equal(read('Your card statement', 'Your statement is now available.').due, '');
  assert.equal(read('Your Monthly Statement is available online', 'Log in to see it.').due, '');
});

test('leaves out payments, points and news', () => {
  assert.equal(read('You paid an invoice! (#249)', 'Invoice due date 01/05/2027'), null);
  assert.equal(read('Invoice# UB4 Payment Confirmation', 'Due date 01/05/2027'), null);
  assert.equal(read('Thank you for your payment', 'Due date 01/05/2027'), null);
  assert.equal(read('Your December miles statement is ready', ''), null);
  assert.equal(read('Landmark Vet Bill + App', 'Congress passed the bill'), null);
  assert.equal(read('Coming Soon: Your Year-End Statement', ''), null);
});

test('names the company, also in a forwarded email', () => {
  const sender = (from, subject = 'New invoice', text = '') => read(subject, text, from).sender;
  assert.equal(sender('"Example Fiber" <no-reply@pay.example>'), 'Example Fiber');
  assert.equal(sender('billing@example-power.test'), 'Example-power');
  assert.equal(sender('Billing <billing@acme.test>'), 'Acme');
  assert.equal(sender('Alex <alex@example.com>', 'Fwd: New invoice', '---- Forwarded message ---- From: Example Water <pay@water.test> Date: today'), 'Example Water');
});

const encode = text => Buffer.from(text).toString('base64url');
const email = (id, subject, html, received = Date.now(), from = 'Example Fiber <pay@fiber.test>') => ({
  id,
  internalDate: String(received),
  payload: {
    mimeType: 'multipart/mixed',
    headers: [{ name: 'From', value: from }, { name: 'Subject', value: subject }],
    parts: [{ mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: encode(html) } }] }],
  },
});

test('reads an email that only has HTML', () => {
  const opened = openEmail(email('a', 'New bill', '<style>.due{color:red}</style><td>Due&nbsp;Date</td><td>1/5/2027</td><td>Total&#58; &#36;25.10</td>', RECEIVED));
  assert.deepEqual(readBill(opened), { sender: 'Example Fiber', amount: '$25.10', due: '2027-01-05' });
});

let hub;
let clock;
beforeEach(async () => {
  clock = Date.now();
  hub = await startHub({ now: () => clock });
});
afterEach(() => hub.stop());

const DAY = 86_400_000;
const inDays = days => new Date(clock + days * DAY).toISOString().slice(0, 10);
const bill = (id, days, age = 1) => email(id, 'New invoice', `Amount due: $79.95. Due date ${inDays(days)}`, clock - age * DAY);
const connect = client => client.signIn({ email: 'bills@example.com' }, '/auth/google?for=bills');
async function member() {
  const client = new Client(hub);
  await client.signIn({ email: 'alex@example.com', given_name: 'Alex' });
  return client;
}
const tasks = async client => (await client.get('/api/state')).body.shared.tasks;

test('connecting adds open bills once, and skips ones from before that are past', async () => {
  const alex = await member();
  hub.fake.emails = [bill('open', 10), bill('reminder', 10, 0), bill('old', -9, 30)];
  assert.equal((await connect(alex)).headers.get('location'), '/?bills=1');
  const [task, ...others] = await tasks(alex);
  assert.deepEqual(others, []);
  assert.deepEqual([task.text, task.due, task.done], ['Pay Example Fiber $79.95', inDays(10), false]);

  const { body } = await alex.get('/api/state');
  assert.deepEqual(body.bills, { email: 'bills@example.com', needsReconnect: false });
  assert.equal(body.me.email, 'alex@example.com');
  const saved = await readFile(hub.config.dataFile, 'utf8');
  assert.equal(saved.includes('refresh-secret'), false);
  assert.equal(saved.includes('Amount due'), false, 'the email itself is not kept');
});

test('a removed bill does not come back, and new ones arrive while a device is open', async () => {
  const alex = await member();
  hub.fake.emails = [bill('one', 10)];
  await connect(alex);
  const [first] = await tasks(alex);
  await alex.post('/api/changes', { changes: [{ changeId: 'r', op: 'remove', list: 'tasks', id: first.id }] });
  hub.fake.emails.unshift(bill('two', 40, 0), email('three', 'Your invoice', 'See the attached PDF', clock));
  await tasks(alex);
  assert.deepEqual(await tasks(alex), [], 'not checked again within half an hour');

  clock += 31 * 60_000;
  for (let i = 0; i < 100 && !(await tasks(alex)).length; i += 1) await new Promise(resolve => setTimeout(resolve, 10));
  const list = await tasks(alex);
  assert.deepEqual(list.map(task => task.due).sort(), ['', inDays(40)].sort());

  const undated = list.find(task => !task.due);
  await alex.post('/api/changes', { changes: [{ changeId: 'd', op: 'due', list: 'tasks', id: undated.id, due: inDays(3) }] });
  assert.equal((await tasks(alex)).find(task => task.id === undated.id).due, inDays(3));
  assert.equal((await alex.post('/api/bills/check', {})).body.added, 0);
});

test('only members can connect, check or disconnect the bill email', async () => {
  const visitor = new Client(hub);
  assert.equal((await visitor.fetch('/auth/google?for=bills')).headers.get('location'), '/');
  for (const path of ['/api/bills/check', '/api/bills/disconnect']) assert.equal((await visitor.post(path)).status, 401);
  const alex = await member();
  const tv = new Client(hub);
  const { body } = await tv.post('/api/pair/start');
  await alex.post('/api/pair/approve', { code: body.code });
  await tv.post('/api/pair/poll');
  assert.equal((await tv.fetch('/auth/google?for=bills')).headers.get('location'), '/');
  for (const path of ['/api/bills/check', '/api/bills/disconnect']) assert.equal((await tv.post(path)).status, 403);
});

test('says when the Gmail API is off, and when Google ended the permission', async () => {
  const alex = await member();
  hub.fake.refusal = { details: [{ reason: 'SERVICE_DISABLED' }] };
  const response = await connect(alex);
  assert.equal(response.status, 502);
  assert.match(await response.text(), /Gmail API is turned off/);
  assert.equal((await alex.get('/api/state')).body.bills, null);

  hub.fake.refusal = null;
  await connect(alex);
  hub.fake.revokedGrant = true;
  assert.equal((await alex.post('/api/bills/check', {})).status, 409);
  assert.equal((await alex.get('/api/state')).body.bills.needsReconnect, true);
});

test('disconnecting bills keeps a calendar that uses the same account', async () => {
  const alex = await member();
  const revoked = () => hub.fake.requests.filter(({ path }) => path === '/revoke').length;
  await alex.signIn({ email: 'bills@example.com' }, '/auth/google?for=calendar');
  await connect(alex);
  await alex.post('/api/bills/disconnect');
  assert.equal(revoked(), 0);
  const { body } = await alex.get('/api/state');
  assert.equal(body.bills, null);
  assert.equal(body.calendar.needsReconnect, false);

  await alex.post('/api/calendars/disconnect');
  assert.equal(revoked(), 1);
});

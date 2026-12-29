import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import { readConfig } from '../config.mjs';
import { readPackages, savePackages } from '../packages.mjs';
import { Client, startHub } from './helpers.mjs';

// The wording follows real shipping emails. Numbers, names and dates are made up.
const RECEIVED = Date.parse('2026-12-29T01:57:00Z'); // Still Monday the 28th in Alabama.
const UPS = '1Z999AA10123456784';
const USPS = '92001999999999999999999999';
const read = (from, subject, text = '', received = RECEIVED) => readPackages({ from, subject, text, received });
const brief = list => list.map(item => [item.carrier, item.number, item.shop, item.status, item.due]);

test('reads carrier emails, in the household’s own day', () => {
  assert.deepEqual(brief(read('UPS <mcinfo@ups.com>', 'UPS Update: Package Scheduled for Delivery Tomorrow', `Your package is arriving tomorrow. From EXAMPLE CORP Estimated Delivery Tuesday 12/29/2026 between 12:45 PM - 4:45 PM UPS Ground ${UPS}`)),
    [['UPS', UPS, 'EXAMPLE CORP', 'shipped', '2026-12-29']]);
  assert.deepEqual(brief(read('USPS <auto-reply@tracking.usps.com>', `USPS® Expected Delivery on Wednesday, December 30, 2026 arriving by 9:00pm ${USPS}`, `Tracking Number: ${USPS} Package Shipped from: EXAMPLE Expected Delivery`)),
    [['USPS', USPS, 'EXAMPLE', 'shipped', '2026-12-30']]);
  assert.equal(read('UPS <mcinfo@ups.com>', 'Your UPS Package was delivered', UPS)[0].due, '2026-12-28');
});

test('reads shop emails', () => {
  assert.deepEqual(brief(read('Example Shop Notifications <a@shop.test>', 'Your order shipped!', 'Track Your Shipment: 387316000000 Item 120302')), [['FedEx', '387316000000', 'Example Shop', 'shipped', '']]);
  const early = read('Example Depot <a@depot.test>', 'Order Shipped: Part of your order is on its way', `We'll let you know when your order is out for delivery. Estimated Delivery Wed, Dec 30 Tracking #: ${UPS}`);
  assert.deepEqual(brief(early), [['UPS', UPS, 'Example Depot', 'shipped', '2026-12-30']]);
  const [box] = read('"Amazon.com" <shipment-tracking@amazon.com>', 'Shipped 1 item: Socks', 'Arriving Thursday https://www.amazon.com/x?orderId=111-2222222-3333333&shipmentId=Abc123xyz&vt=1');
  assert.deepEqual([box.shop, box.due], ['Amazon: Socks', '2026-12-31']);
  assert.equal(box.url, 'https://www.amazon.com/progress-tracker/package?orderId=111-2222222-3333333&shipmentId=Abc123xyz');
});

test('reads a label bought from Pirate Ship', () => {
  const [label] = read('Pirate Ship <support@pirateship.com>', 'Receipt for $10.00 payment to Pirate Ship', 'Pirate Ship Payment Receipt #400000001 Tuesday, 12/29/26 9:42 AM CST Label Sam Example: 1 Label Batch -$10.00');
  assert.deepEqual([label.kind, label.shop, label.url], ['label', 'Sam Example', 'https://ship.pirateship.com/reports/receipt?id=400000001']);
  assert.deepEqual(read('Pirate Ship <support@pirateship.com>', 'USPS is raising rates', 'Ahoy'), []);
});

test('tells a package this household sent through Pirate Ship from one it receives', () => {
  const email = { from: '"Example Sender" <ship@pirateship.com>', subject: 'Your shipment is on its way!', received: RECEIVED, mailbox: 'home@example.com',
    text: `Dear Sam, your package will ship on 12/29/26 via UPS® Ground. Shipped To: 1 Example Rd Track Your Shipment: ${UPS}` };
  const one = to => readPackages({ ...email, to })[0];
  assert.deepEqual([one('Sam Example <sam@example.com>').kind, one('Sam Example <sam@example.com>').shop], ['sent', 'Sam Example']);
  assert.deepEqual([one('Home <home@example.com>').kind, one('Home <home@example.com>').shop], ['package', 'Example Sender']);
  const draft = start();
  savePackages(draft, [{ id: 's', received: RECEIVED, packages: [one('Sam Example <sam@example.com>')] }], RECEIVED);
  assert.equal(draft.tasks[0].text, 'Package to Sam Example (UPS)');
});

test('leaves out emails without a tracking number, and ones that do not say which box arrived', () => {
  assert.deepEqual(read('Food <a@food.test>', 'Details of your no-contact delivery', 'Order 387316000000'), []);
  assert.deepEqual(read('Shop <a@shop.test>', 'Great gifts delivered instantly', 'Shop now'), []);
  assert.deepEqual(read('Shop <a@shop.test>', 'Your order was delivered', `${UPS} 1Z999AA10123456785`), []);
});

const NOW = RECEIVED + 3_600_000;
const HOUR = 3_600_000;
const step = (id, age, from, subject, text) => ({ id, received: NOW - age * HOUR, packages: read(from, subject, text, NOW - age * HOUR) });
const shop = step('a', 30, 'Example Depot <a@depot.test>', 'Order Shipped', `Estimated Delivery Wed, Dec 30 Tracking #: ${UPS}`);
const carrier = step('b', 10, 'UPS <mcinfo@ups.com>', 'UPS Update: Package Scheduled for Delivery Tomorrow', `From MAKER LTD Estimated Delivery Tuesday 12/29/2026 ${UPS}`);
const arrived = step('c', 1, 'UPS <mcinfo@ups.com>', 'Your UPS Package was delivered', `From MAKER LTD Delivered ${UPS}`);
const start = () => ({ tasks: [], mail: {} });

test('several emails about one package make one to-do, whatever order they are read in', () => {
  for (const batches of [[[shop, carrier]], [[shop], [carrier]], [[carrier], [shop]]]) {
    const draft = start();
    assert.equal(batches.reduce((sum, batch) => sum + savePackages(draft, batch, NOW), 0), 1);
    assert.deepEqual(draft.tasks.map(task => [task.text, task.due, task.done]), [['Example Depot package (UPS)', '2026-12-29', false]]);
    assert.equal(savePackages(draft, [arrived], NOW), 0);
    assert.equal(draft.tasks[0].done, true);
    savePackages(draft, [], NOW + 8 * 24 * HOUR);
    assert.deepEqual(draft.tasks, []);
  }
});

test('a package that already arrived is not added, and a removed one stays away', () => {
  const late = start();
  savePackages(late, [arrived], NOW);
  savePackages(late, [shop], NOW);
  assert.deepEqual(late.tasks, []);
  const removed = start();
  savePackages(removed, [shop], NOW);
  removed.tasks = [];
  savePackages(removed, [carrier], NOW);
  assert.deepEqual(removed.tasks, []);
});

test('refuses an unknown time zone', () => {
  const env = { HUB_ORIGIN: 'http://127.0.0.1:1', HUB_MEMBERS: 'a@b.co', HUB_SECRET: 'x'.repeat(32), GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b' };
  assert.equal(readConfig(env).timeZone, 'America/Chicago');
  assert.throws(() => readConfig({ ...env, HUB_TIME_ZONE: 'Mars/Base' }), /HUB_TIME_ZONE/);
});

let hub;
beforeEach(async () => { hub = await startHub(); });
afterEach(() => hub.stop());

test('a connected mailbox puts packages on the shared list, for an already connected household too', async () => {
  const alex = new Client(hub);
  await alex.signIn({ email: 'alex@example.com', given_name: 'Alex' });
  await alex.signIn({ email: 'mail@example.com' }, '/auth/google?for=bills');
  await hub.household.update(draft => { delete draft.mail.packagesSeen; });
  hub.fake.emails = [{
    id: 'p1',
    internalDate: String(Date.now()),
    payload: {
      mimeType: 'text/html',
      headers: [{ name: 'From', value: 'Example Depot <a@depot.test>' }, { name: 'Subject', value: 'Your order shipped' }],
      body: { data: Buffer.from(`<!-- hidden <b>note</b> --><p>Arriving tomorrow</p><p>Tracking #: ${UPS}</p>`).toString('base64url') },
    },
  }];
  assert.equal((await alex.post('/api/bills/check', {})).body.added, 1);
  assert.equal((await alex.post('/api/bills/check', {})).body.added, 0);
  const [task] = (await alex.get('/api/state')).body.shared.tasks;
  assert.equal(task.text, 'Example Depot package (UPS)');
  assert.equal(task.package.url, `https://www.ups.com/track?tracknum=${UPS}`);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BlobBackend, Household } from '../store.mjs';

/** A pretend Azure blob that enforces the same save conditions. */
function fakeAzure({ missing = 'BlobNotFound' } = {}) {
  const blob = { body: null, version: 0, tokens: 0, headers: [] };
  const request = async (url, options) => {
    if (String(url).startsWith('http://identity')) {
      assert.equal(options.headers['X-IDENTITY-HEADER'], 'header');
      blob.tokens += 1;
      return Response.json({ access_token: 'azure', expires_on: String(Date.now() / 1000 + 3600) });
    }
    assert.equal(options.headers.Authorization, 'Bearer azure');
    blob.headers.push(options.headers);
    const etag = `"${blob.version}"`;
    if (options.method === 'GET') {
      if (blob.body === null) return new Response('', { status: 404, headers: { 'x-ms-error-code': missing } });
      return new Response(blob.body, { headers: { etag } });
    }
    const allowed = blob.body === null ? options.headers['If-None-Match'] === '*' : options.headers['If-Match'] === etag;
    if (!allowed) return new Response('', { status: 412 });
    blob.body = options.body;
    blob.version += 1;
    return new Response('', { status: 201, headers: { etag: `"${blob.version}"` } });
  };
  const backend = () =>
    new BlobBackend({ url: 'https://store/household.json', identityEndpoint: 'http://identity/token', identityHeader: 'header', request });
  return { blob, backend };
}

test('two servers writing to the same blob both keep their changes', async () => {
  const { blob, backend } = fakeAzure();
  const [one, two] = [new Household(backend()), new Household(backend())];
  await Promise.all([one.read(), two.read()]);
  await one.update(draft => draft.tasks.push({ id: 'one' }));
  await two.update(draft => draft.tasks.push({ id: 'two' }));
  await one.update(draft => draft.tasks.push({ id: 'three' }));
  assert.deepEqual(JSON.parse(blob.body).tasks.map(task => task.id), ['one', 'two', 'three']);
  assert.equal(blob.tokens, 2);
});

test('a missing container stops the server instead of starting an empty household', async () => {
  const { blob, backend } = fakeAzure({ missing: 'ContainerNotFound' });
  await assert.rejects(new Household(backend()).update(draft => draft.tasks.push({ id: 'x' })), /Storage read failed/);
  assert.equal(blob.body, null);
});

test('a change that fails is not saved, and later changes still work', async () => {
  const { backend } = fakeAzure();
  const household = new Household(backend());
  await assert.rejects(household.update(draft => {
    draft.meal = 'Half done';
    throw Error('stop');
  }));
  await household.update(draft => draft.tasks.push({ id: 'ok' }));
  const value = await household.read();
  assert.equal(value.meal, '');
  assert.equal(value.tasks.length, 1);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { CATALOG_PATH } = require('../scripts/catalog');
const { FULL_PATH, generateFullCatalog, writeFullCatalog } = require('../scripts/full-catalog');

const response = (data) => ({ json: async () => data });

const registryDocument = (name) => ({
  _id: name,
  name,
  'dist-tags': { latest: '1.0.0' },
  versions: { '1.0.0': { name, version: '1.0.0' } },
  time: { modified: '2026-01-01T00:00:00.000Z', '1.0.0': '2025-01-02T03:04:05.000Z' },
});

function requestFixture(overrides = {}) {
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    if (url in overrides) return overrides[url];
    const name = decodeURIComponent(url.split('/').pop());
    return response(registryDocument(name));
  };
  return { request, calls };
}

test('the full catalog is generated next to the other generated files', () => {
  assert.equal(FULL_PATH, path.join(__dirname, '..', 'generated', 'plugins.full.json'));
  assert.equal(CATALOG_PATH, path.join(__dirname, '..', 'generated', 'plugins.json'));
});

test('every plugins.json entry gains its registry document under data', async () => {
  const fixture = requestFixture();
  const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  const full = await generateFullCatalog(catalog, fixture.request);
  assert.deepEqual(Object.keys(full), Object.keys(catalog));
  for (const [name, record] of Object.entries(catalog)) {
    assert.deepEqual(full[name], { ...record, data: registryDocument(name) });
    assert.equal(typeof full[name].time, 'string');
  }
  assert.equal(fixture.calls.length, Object.keys(catalog).length);
  assert.ok(fixture.calls.every((url) => url.startsWith('https://registry.npmjs.org/ep_')));
});

test('keeps the catalog order and only fetches each plugin once', async () => {
  const fixture = requestFixture();
  const catalog = { ep_b: { name: 'ep_b' }, ep_a: { name: 'ep_a' }, ep_c: { name: 'ep_c' } };
  const full = await generateFullCatalog(catalog, fixture.request);
  assert.deepEqual(Object.keys(full), ['ep_b', 'ep_a', 'ep_c']);
  assert.deepEqual(fixture.calls.sort(), [
    'https://registry.npmjs.org/ep_a', 'https://registry.npmjs.org/ep_b', 'https://registry.npmjs.org/ep_c',
  ]);
});

test('rejects a failing request instead of publishing an incomplete file', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-full-catalog-'));
  try {
    const output = path.join(directory, 'plugins.full.json');
    const catalog = { ep_first: { name: 'ep_first' }, ep_second: { name: 'ep_second' } };
    const failing = async (url) => {
      if (url.endsWith('ep_second')) throw new Error('Request failed for ep_second');
      return response(registryDocument('ep_first'));
    };
    await assert.rejects(writeFullCatalog(catalog, failing, output), /Request failed for ep_second/);
    await assert.rejects(fs.access(output));
    assert.deepEqual(await fs.readdir(directory), []);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('rejects registry documents that do not describe the requested plugin', async () => {
  const catalog = { ep_first: { name: 'ep_first' } };
  await assert.rejects(generateFullCatalog(catalog, requestFixture({
    'https://registry.npmjs.org/ep_first': response({ ...registryDocument('ep_first'), name: 'ep_other' }),
  }).request), /Registry document name mismatch for ep_first/);
  await assert.rejects(generateFullCatalog(catalog, requestFixture({
    'https://registry.npmjs.org/ep_first': response(null),
  }).request), /Registry document name mismatch for ep_first/);
  await assert.rejects(generateFullCatalog({ ep_first: { name: 'ep_other' } }, requestFixture().request),
    /Catalog entry name mismatch: ep_first/);
  await assert.rejects(generateFullCatalog([], requestFixture().request), /Invalid catalog/);
});

test('writes the full catalog atomically as parseable JSON', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-full-catalog-'));
  try {
    const output = path.join(directory, 'plugins.full.json');
    await fs.writeFile(output, 'old');
    const full = await writeFullCatalog({ ep_first: { name: 'ep_first', version: '1.0.0' } },
      requestFixture().request, output);
    assert.deepEqual(JSON.parse(await fs.readFile(output, 'utf8')), full);
    assert.deepEqual(await fs.readdir(directory), ['plugins.full.json']);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

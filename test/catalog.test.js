'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { CATALOG_PATH, VIEWER_PATH, COMPATIBILITY_PATH, compatibilityByPlugin, generate, generateCatalogs, getJson, pluginsFromManifest, writeAtomic } = require('../scripts/catalog');
const { batches, mergeStatuses, selectPlugins, verifySelection } = require('../scripts/compatibility');

const response = (data, link = '') => ({
  json: async () => data,
  headers: { get: (name) => name === 'link' ? link : null },
});

test('committed catalog is in the generated directory and matches the manifest', async () => {
  assert.equal(CATALOG_PATH, path.join(__dirname, '..', 'generated', 'plugins.json'));
  const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  const manifest = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const versions = Object.fromEntries(Object.entries(catalog).map(([name, data]) => [name, data.version]));
  assert.deepEqual(pluginsFromManifest({ dependencies: versions }), pluginsFromManifest(manifest));
});

test('committed compatibility results are readable from the generated directory', async () => {
  assert.equal(COMPATIBILITY_PATH, path.join(__dirname, '..', 'generated', 'compatibility-tests.json'));
  const statuses = JSON.parse(await fs.readFile(COMPATIBILITY_PATH, 'utf8'));
  assert.ok(compatibilityByPlugin(statuses).size > 0);
});

test('committed viewer catalog contains the same plugins and common fields as the catalog', async () => {
  const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  const viewer = JSON.parse(await fs.readFile(VIEWER_PATH, 'utf8'));
  assert.deepEqual(Object.keys(viewer), Object.keys(catalog));
  for (const [name, record] of Object.entries(catalog)) {
    for (const [field, value] of Object.entries(record)) assert.deepEqual(viewer[name][field], value);
    for (const field of ['created', 'modified', 'license', 'keywords', 'readme', 'author']) {
      assert.ok(Object.hasOwn(viewer[name], field), `${name} is missing ${field}`);
    }
  }
});

function requestFixture(overrides = {}) {
  const calls = [];
  const request = async (url) => {
    calls.push(url);
    if (url in overrides) return response(overrides[url]);
    if (url === 'https://api.github.com/orgs/ether/repos?per_page=100') {
      return response([{ name: 'ep_first' }], '<https://api.github.com/page2>; rel="next"');
    }
    if (url === 'https://api.github.com/page2') return response([{ name: 'ep_second' }]);
    if (url.startsWith('https://api.npmjs.org/downloads/')) {
      const names = url.split('/').pop().split(',');
      const data = Object.fromEntries(names.map((name) => [name, { downloads: 123 }]));
      return response(names.length === 1 ? data[names[0]] : data);
    }
    const name = url.split('/').pop();
    return response({
      versions: { '1.0.0': { name, version: '1.0.0', description: `${name} description` } },
      time: { '1.0.0': '2025-01-02T03:04:05.000Z' },
    });
  };
  return { request, calls };
}

test('generates the required sorted catalog using only statuses for pinned versions', async () => {
  const fixture = requestFixture();
  const catalog = await generate({ dependencies: {
    ep_other: '1.0.0', ep_first: '1.0.0', ep_old: '1.0.0', ep_legacy: '1.0.0', ep_pass: '1.0.0',
  } }, [
    { plugin: 'ep_first', success: false, pluginVersion: '1.0.0' },
    { plugin: 'ep_old', success: true, pluginVersion: '0.9.0' },
    { plugin: 'ep_legacy', success: true },
    { plugin: 'ep_pass', success: true, pluginVersion: '1.0.0' },
  ], fixture.request);
  assert.deepEqual(Object.keys(catalog), ['ep_first', 'ep_legacy', 'ep_old', 'ep_other', 'ep_pass']);
  assert.deepEqual(catalog.ep_first, {
    name: 'ep_first', description: 'ep_first description', time: '2025-01-02', version: '1.0.0',
    official: true, downloads: 123, compatibility: 'failed',
  });
  assert.equal(catalog.ep_other.compatibility, 'unknown');
  assert.equal(catalog.ep_old.compatibility, 'unknown');
  assert.equal(catalog.ep_legacy.compatibility, 'unknown');
  assert.equal(catalog.ep_pass.compatibility, 'compatible');
  assert.equal(catalog.ep_other.official, false);
  assert.equal(fixture.calls.filter((url) => url.includes('downloads/point')).length, 1);
  assert.ok(fixture.calls.includes('https://api.github.com/page2'));
});

test('generates a viewer catalog from the same registry responses as the original catalog', async () => {
  const fixture = requestFixture({
    'https://registry.npmjs.org/ep_first': {
      versions: {
        '1.0.0': {
          name: 'ep_first', version: '1.0.0', description: 'Pinned release',
          license: 'Apache-2.0', keywords: ['etherpad', 'plugin'],
          author: { name: 'Example', email: 'example@example.test' },
        },
        '2.0.0': { name: 'ep_first', version: '2.0.0', license: 'MIT' },
      },
      time: {
        created: '2024-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
        '1.0.0': '2025-01-02T03:04:05.000Z',
      },
      readme: '# Current README\r\n',
    },
  });
  const { catalog, viewer } = await generateCatalogs(
    { dependencies: { ep_other: '1.0.0', ep_first: '1.0.0' } },
    [{ plugin: 'ep_first', pluginVersion: '1.0.0', success: true }],
    fixture.request,
  );
  assert.equal(VIEWER_PATH, path.join(__dirname, '..', 'generated', 'plugins.viewer.json'));
  assert.deepEqual(Object.keys(viewer), Object.keys(catalog));
  assert.deepEqual(viewer.ep_first, {
    ...catalog.ep_first,
    created: '2024-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z',
    license: 'Apache-2.0',
    keywords: ['etherpad', 'plugin'],
    readme: '# Current README\r\n',
    author: { name: 'Example', email: 'example@example.test' },
  });
  assert.deepEqual(viewer.ep_other, {
    ...catalog.ep_other, created: null, modified: null, license: null,
    keywords: [], readme: '', author: { name: null, email: null },
  });
  assert.equal(fixture.calls.filter((url) => url.startsWith('https://registry.npmjs.org/')).length, 2);
});

test('normalizes string authors and legacy licenses in viewer records', async () => {
  const fixture = requestFixture({
    'https://registry.npmjs.org/ep_first': {
      versions: { '1.0.0': {
        name: 'ep_first', version: '1.0.0', author: 'Example Person <example@example.test> (https://example.test)',
        license: { type: 'MIT' },
      } },
      time: { '1.0.0': '2025-01-02T03:04:05.000Z' },
    },
  });
  const { viewer } = await generateCatalogs({ dependencies: { ep_first: '1.0.0' } }, [], fixture.request);
  assert.deepEqual(viewer.ep_first.author, { name: 'Example Person', email: 'example@example.test' });
  assert.equal(viewer.ep_first.license, 'MIT');
});

test('rejects malformed viewer metadata instead of publishing misleading defaults', async () => {
  const manifest = { dependencies: { ep_first: '1.0.0' } };
  const release = { name: 'ep_first', version: '1.0.0' };
  const time = { '1.0.0': '2025-01-02T03:04:05.000Z' };
  for (const [metadata, message] of [
    [{ versions: { '1.0.0': release }, time: { ...time, created: 'invalid' } }, /Invalid created/],
    [{ versions: { '1.0.0': { ...release, license: {} } }, time }, /Invalid license/],
    [{ versions: { '1.0.0': { ...release, keywords: [1] } }, time }, /Invalid keywords/],
    [{ versions: { '1.0.0': { ...release, author: { name: 1 } } }, time }, /Invalid registry author/],
    [{ versions: { '1.0.0': release }, time, readme: {} }, /Invalid readme/],
  ]) {
    await assert.rejects(generateCatalogs(manifest, [], requestFixture({
      'https://registry.npmjs.org/ep_first': metadata,
    }).request), message);
  }
});

test('rejects invalid manifest, missing metadata, invalid download data and duplicate status', async () => {
  assert.throws(() => pluginsFromManifest({ dependencies: { ep_x: '^1.0.0' } }), /Invalid plugin/);
  assert.throws(() => pluginsFromManifest({ dependencies: { '../x': '1.0.0' } }), /Invalid plugin/);
  const manifest = { dependencies: { ep_first: '1.0.0' } };
  await assert.rejects(generate(manifest, [], requestFixture({
    'https://registry.npmjs.org/ep_first': { versions: {}, time: {} },
  }).request), /Missing or invalid registry metadata/);
  await assert.rejects(generate(manifest, [], requestFixture({
    'https://api.npmjs.org/downloads/point/last-month/ep_first': { error: 'unavailable' },
  }).request), /Invalid download count/);
  await assert.rejects(generate(manifest, [
    { plugin: 'ep_first', success: true }, { plugin: 'ep_first', success: false },
  ], requestFixture().request), /Duplicate/);
});

test('HTTP errors are surfaced', async () => {
  const original = global.fetch;
  global.fetch = async () => ({ ok: false, status: 404, headers: new Headers() });
  try {
    await assert.rejects(getJson('https://example.test/missing'), /HTTP 404/);
  } finally {
    global.fetch = original;
  }
});

test('rate-limited requests are retried', async () => {
  const original = global.fetch;
  let attempts = 0;
  global.fetch = async () => {
    attempts++;
    return attempts === 1
      ? { ok: false, status: 429, headers: new Headers({ 'retry-after': '1' }) }
      : { ok: true, status: 200 };
  };
  try {
    assert.equal((await getJson('https://example.test/retry')).status, 200);
    assert.equal(attempts, 2);
  } finally {
    global.fetch = original;
  }
});

test('download requests are split into batches of at most 100 plugins', async () => {
  const fixture = requestFixture();
  const dependencies = Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`ep_${i}`, '1.0.0']));
  const catalog = await generate({ dependencies }, [], fixture.request);
  assert.equal(Object.keys(catalog).length, 201);
  assert.equal(fixture.calls.filter((url) => url.includes('downloads/point')).length, 3);
});

test('atomic write replaces the destination and leaves no temporary file', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-catalog-'));
  try {
    const file = path.join(directory, 'plugins.json');
    await fs.writeFile(file, 'old');
    await writeAtomic(file, 'new');
    assert.equal(await fs.readFile(file, 'utf8'), 'new');
    assert.deepEqual(await fs.readdir(directory), ['plugins.json']);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('selects all untested versions and bounds the matrix to 200 batches', () => {
  const current = { dependencies: { ep_a: '1.0.1', ep_b: '1.0.0', ep_c: '2.0.0', ep_d: '1.0.0' } };
  const statuses = [
    { plugin: 'ep_a', pluginVersion: '1.0.0', success: true },
    { plugin: 'ep_b', pluginVersion: '1.0.0', success: false },
    { plugin: 'ep_d', success: true },
  ];
  assert.deepEqual(selectPlugins(current, statuses), [['ep_a', '1.0.1'], ['ep_c', '2.0.0'], ['ep_d', '1.0.0']]);
  assert.deepEqual(selectPlugins(current, statuses, true), pluginsFromManifest(current));
  verifySelection([['ep_a', '1.0.1']], pluginsFromManifest(current));
  assert.throws(() => verifySelection([['ep_a', '1.0.0']], pluginsFromManifest(current)), /selection snapshot/);
  assert.throws(() => verifySelection([['ep_a', '1.0.1'], ['ep_a', '1.0.1']], pluginsFromManifest(current)), /selection snapshot/);
  const entries = Array.from({ length: 1001 }, (_, i) => [`ep_${i}`, '1.0.0']);
  const groups = batches(entries);
  assert.ok(groups.length <= 200);
  assert.deepEqual(groups.flat(), entries);
  assert.deepEqual(batches([]), []);
});

test('merges complete results, preserves untested entries, and rejects stale or incomplete results', () => {
  const manifest = { dependencies: { ep_a: '1.0.1', ep_b: '1.0.0' } };
  const existing = [{ plugin: 'ep_a', success: true }, { plugin: 'ep_b', success: false }, { plugin: 'ep_removed', success: true }];
  const selected = [['ep_a', '1.0.1']];
  const result = { plugin: 'ep_a', pluginVersion: '1.0.1', success: false };
  assert.deepEqual(mergeStatuses(manifest, existing, selected, [result]), [result, existing[1]]);
  assert.throws(() => mergeStatuses(manifest, existing, selected, []), /Incomplete/);
  assert.throws(() => mergeStatuses(manifest, existing, selected, [{ ...result, pluginVersion: '1.0.0' }]), /Unexpected/);
  assert.throws(() => mergeStatuses(manifest, existing, selected, [result, result]), /duplicate/);
});

test('keeps matching results and queues changed or newly added versions after a concurrent update', () => {
  const manifest = { dependencies: { ep_a: '1.0.2', ep_b: '1.0.0', ep_new: '1.0.0' } };
  const existing = [{ plugin: 'ep_a', pluginVersion: '1.0.0', success: true }];
  const selected = [['ep_a', '1.0.1'], ['ep_b', '1.0.0'], ['ep_removed', '1.0.0']];
  const results = selected.map(([plugin, pluginVersion]) => ({ plugin, pluginVersion, success: true }));
  const merged = mergeStatuses(manifest, existing, selected, results);
  assert.deepEqual(merged, [existing[0], results[1]]);
  assert.deepEqual(selectPlugins(manifest, merged), [['ep_a', '1.0.2'], ['ep_new', '1.0.0']]);
  assert.throws(() => mergeStatuses(manifest, existing, selected, results.slice(0, 2)), /Incomplete/);
});

test('preserves newer same-version results when older artifacts are republished after another manifest change', () => {
  const manifest = { dependencies: { ep_a: '1.0.0', ep_b: '2.0.0' } };
  const selected = [['ep_a', '1.0.0'], ['ep_b', '1.0.0']];
  const older = { plugin: 'ep_a', pluginVersion: '1.0.0', success: false, testedAt: '2026-01-01T10:00:00.000Z' };
  const newer = { plugin: 'ep_a', pluginVersion: '1.0.0', success: true, testedAt: '2026-01-02T10:00:00.000Z' };
  const stale = { plugin: 'ep_b', pluginVersion: '1.0.0', success: false, testedAt: '2026-01-01T10:00:01.000Z' };
  const currentB = { plugin: 'ep_b', pluginVersion: '2.0.0', success: true, testedAt: '2026-01-02T10:00:01.000Z' };
  const merged = mergeStatuses(manifest, [newer, currentB], selected, [older, stale]);
  assert.deepEqual(merged, [newer, currentB]);
  assert.deepEqual(mergeStatuses(manifest, merged, selected, [older, stale]), merged);
  assert.deepEqual(mergeStatuses(manifest, [older, currentB], selected, [newer, stale]), [newer, currentB]);
  assert.deepEqual(mergeStatuses(manifest, [newer, currentB], selected, [{ ...older, testedAt: newer.testedAt }, stale]),
    [newer, currentB]);
});

test('handles legacy results without provenance conservatively and rejects invalid timestamps', () => {
  const manifest = { dependencies: { ep_a: '1.0.0' } };
  const selected = [['ep_a', '1.0.0']];
  const legacy = { plugin: 'ep_a', pluginVersion: '1.0.0', success: false };
  const timestamped = { ...legacy, success: true, testedAt: '2026-01-02T10:00:00.000Z' };
  assert.deepEqual(mergeStatuses(manifest, [legacy], selected, [timestamped]), [timestamped]);
  assert.deepEqual(mergeStatuses(manifest, [timestamped], selected, [legacy]), [timestamped]);
  assert.deepEqual(mergeStatuses(manifest, [legacy], selected, [{ ...legacy, success: true }]), [legacy]);
  assert.deepEqual(mergeStatuses(manifest, [{ ...legacy, pluginVersion: '0.9.0' }], selected, [legacy]), [legacy]);
  for (const testedAt of ['invalid', '2026-02-30T10:00:00.000Z', null]) {
    assert.throws(() => mergeStatuses(manifest, [], selected, [{ ...legacy, testedAt }]), /Invalid test timestamp/);
    assert.throws(() => mergeStatuses(manifest, [{ ...legacy, testedAt }], selected, [timestamped]), /Invalid test timestamp/);
  }
});

test('prepares and merges run artifacts after the manifest advances', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'compatibility-workflow-'));
  try {
    await fs.mkdir(path.join(directory, 'scripts'));
    await fs.mkdir(path.join(directory, 'generated'));
    await fs.mkdir(path.join(directory, 'artifacts', 'selection'), { recursive: true });
    await fs.mkdir(path.join(directory, 'artifacts', 'results'));
    for (const file of ['catalog.js', 'compatibility.js']) {
      await fs.copyFile(path.join(__dirname, '..', 'scripts', file), path.join(directory, 'scripts', file));
    }
    const writeJson = (file, value) => fs.writeFile(path.join(directory, file), JSON.stringify(value));
    await writeJson('package.json', { dependencies: { ep_a: '1.0.0', ep_b: '1.0.0' } });
    await writeJson('generated/compatibility-tests.json', []);
    const output = path.join(directory, 'output');
    execFileSync(process.execPath, ['scripts/compatibility.js', 'prepare'], {
      cwd: directory, env: { ...process.env, GITHUB_OUTPUT: output, FULL_TEST: 'false' },
    });
    const selection = JSON.parse(await fs.readFile(path.join(directory, 'selected-plugins.json')));
    assert.deepEqual(selection.selected, [['ep_a', '1.0.0'], ['ep_b', '1.0.0']]);
    await writeJson('artifacts/selection/selected-plugins.json', selection);
    await writeJson('artifacts/results/a.json', { plugin: 'ep_a', pluginVersion: '1.0.0', success: true });
    const olderB = { plugin: 'ep_b', pluginVersion: '1.0.0', success: false, testedAt: '2026-01-01T00:00:00.000Z' };
    const newerB = { ...olderB, success: true, testedAt: '2026-01-02T00:00:00.000Z' };
    await writeJson('artifacts/results/b.json', olderB);
    const current = { dependencies: { ep_a: '1.0.1', ep_b: '1.0.0', ep_c: '1.0.0' } };
    await writeJson('package.json', current);
    execFileSync(process.execPath, ['scripts/compatibility.js', 'merge', 'artifacts'], { cwd: directory });
    const merged = JSON.parse(await fs.readFile(path.join(directory, 'generated', 'compatibility-tests.json')));
    assert.deepEqual(merged, [olderB]);
    assert.deepEqual(selectPlugins(current, merged), [['ep_a', '1.0.1'], ['ep_c', '1.0.0']]);
    await writeJson('generated/compatibility-tests.json', [newerB]);
    execFileSync(process.execPath, ['scripts/compatibility.js', 'merge', 'artifacts'], { cwd: directory });
    const republished = JSON.parse(await fs.readFile(path.join(directory, 'generated', 'compatibility-tests.json')));
    assert.deepEqual(republished, [newerB]);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

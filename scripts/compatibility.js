'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { CATALOG_PATH, COMPATIBILITY_PATH, pluginsFromManifest, compatibilityByPlugin, writeAtomic } = require('./catalog');

function selectPlugins(current, previous) {
  const entries = pluginsFromManifest(current);
  if (!previous) return entries;
  const old = Object.fromEntries(pluginsFromManifest(previous));
  return entries.filter(([name, version]) => old[name] !== version);
}

function selectChanges(current, previous, catalog) {
  const catalogManifest = { dependencies: Object.fromEntries(
    Object.entries(catalog).map(([name, data]) => [name, data.version]),
  ) };
  const changed = [...selectPlugins(current, previous), ...selectPlugins(current, catalogManifest)];
  const names = new Set(changed.map(([name]) => name));
  return pluginsFromManifest(current).filter(([name]) => names.has(name));
}

function verifySnapshot(manifest, snapshot) {
  if (JSON.stringify(pluginsFromManifest(manifest)) !== JSON.stringify(snapshot)) {
    throw new Error('Plugin manifest changed during this workflow; rerun against the latest commit');
  }
}

function batches(entries, maximum = 200) {
  if (entries.length === 0) return [];
  const size = Math.ceil(entries.length / maximum);
  const result = [];
  for (let i = 0; i < entries.length; i += size) result.push(entries.slice(i, i + size));
  return result;
}

function mergeStatuses(currentManifest, existing, selected, results) {
  const current = Object.fromEntries(pluginsFromManifest(currentManifest));
  compatibilityByPlugin(existing);
  const expected = new Map(selected);
  if (expected.size !== selected.length) throw new Error('Duplicate selected plugins');
  const merged = new Map(existing.filter((entry) => current[entry.plugin]).map((entry) => [entry.plugin, entry]));
  const seen = new Set();
  for (const result of results) {
    if (!result || !expected.has(result.plugin) || seen.has(result.plugin) ||
        typeof result.success !== 'boolean' || result.pluginVersion !== expected.get(result.plugin) ||
        current[result.plugin] !== result.pluginVersion) {
      throw new Error(`Unexpected, duplicate, or stale compatibility result: ${result && result.plugin}`);
    }
    seen.add(result.plugin);
    merged.set(result.plugin, result);
  }
  if (seen.size !== expected.size) throw new Error(`Incomplete compatibility results: ${seen.size}/${expected.size}`);
  return [...merged.values()].sort((a, b) => a.plugin.localeCompare(b.plugin, 'en'));
}

async function prepare() {
  const manifest = JSON.parse(await fs.readFile('package.json', 'utf8'));
  let selected;
  if (process.env.BEFORE && !/^0+$/.test(process.env.BEFORE)) {
    if (!/^[a-f0-9]{40,64}$/.test(process.env.BEFORE)) throw new Error('Invalid previous commit');
    try {
      execFileSync('git', ['cat-file', '-e', `${process.env.BEFORE}^{commit}`]);
      let previous;
      try {
        execFileSync('git', ['cat-file', '-e', `${process.env.BEFORE}:package.json`], { stdio: 'ignore' });
        previous = JSON.parse(execFileSync('git', ['show', `${process.env.BEFORE}:package.json`], { encoding: 'utf8' }));
      } catch (error) {
        if (error.status !== 1 && error.status !== 128) throw error;
      }
      if (!previous) {
        selected = selectPlugins(manifest, null);
      } else {
        const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
        selected = selectChanges(manifest, previous, catalog);
      }
    } catch (error) {
      throw new Error(`Cannot select plugins at ${process.env.BEFORE}: ${error.message}`);
    }
  } else {
    selected = selectPlugins(manifest, null);
  }
  const matrix = batches(selected).map((batch, index) => ({ index, plugins: batch }));
  await fs.writeFile('selected-plugins.json', `${JSON.stringify({ selected, snapshot: pluginsFromManifest(manifest) })}\n`);
  await fs.appendFile(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\ncount=${selected.length}\n`);
}

async function merge(directory) {
  const current = JSON.parse(await fs.readFile('package.json', 'utf8'));
  const existing = JSON.parse(await fs.readFile(COMPATIBILITY_PATH, 'utf8'));
  const { selected, snapshot } = JSON.parse(await fs.readFile(path.join(directory, 'selection', 'selected-plugins.json'), 'utf8'));
  verifySnapshot(current, snapshot);
  const files = (await fs.readdir(path.join(directory, 'results'))).filter((file) => file.endsWith('.json')).sort();
  const results = await Promise.all(files.map(async (file) =>
    JSON.parse(await fs.readFile(path.join(directory, 'results', file), 'utf8'))));
  const merged = mergeStatuses(current, existing, selected, results);
  await writeAtomic(COMPATIBILITY_PATH, `${JSON.stringify(merged, null, 2)}\n`);
}

async function main() {
  if (process.argv[2] === 'prepare') return prepare();
  if (process.argv[2] === 'merge' && process.argv[3]) return merge(process.argv[3]);
  if (process.argv[2] === 'verify' && process.argv[3]) {
    const manifest = JSON.parse(await fs.readFile('package.json', 'utf8'));
    const selection = JSON.parse(await fs.readFile(path.join(process.argv[3], 'selection', 'selected-plugins.json'), 'utf8'));
    return verifySnapshot(manifest, selection.snapshot);
  }
  throw new Error('Usage: node scripts/compatibility.js prepare|merge|verify [artifact-directory]');
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { batches, mergeStatuses, selectChanges, selectPlugins, verifySnapshot };

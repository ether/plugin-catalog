'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { COMPATIBILITY_PATH, pluginsFromManifest, compatibilityByPlugin, validTestedAt, writeAtomic } = require('./catalog');

function selectPlugins(current, statuses, full = false) {
  const existing = compatibilityByPlugin(statuses);
  return pluginsFromManifest(current).filter(([name, version]) =>
    full || existing.get(name)?.pluginVersion !== version);
}

function verifySelection(selected, snapshot) {
  if (!Array.isArray(selected) || !Array.isArray(snapshot)) throw new Error('Invalid plugin selection');
  const entries = new Map(snapshot);
  if (entries.size !== snapshot.length || new Map(selected).size !== selected.length ||
      selected.some(([name, version]) => entries.get(name) !== version)) {
    throw new Error('Invalid plugin selection snapshot');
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
        typeof result.success !== 'boolean' || result.pluginVersion !== expected.get(result.plugin)) {
      throw new Error(`Unexpected or duplicate compatibility result: ${result && result.plugin}`);
    }
    if (result.testedAt !== undefined && !validTestedAt(result.testedAt)) {
      throw new Error(`Invalid test timestamp for ${result.plugin}`);
    }
    seen.add(result.plugin);
    if (current[result.plugin] === result.pluginVersion) {
      const previous = merged.get(result.plugin);
      if (!previous || previous.pluginVersion !== result.pluginVersion ||
          (result.testedAt && (!previous.testedAt || result.testedAt > previous.testedAt))) {
        merged.set(result.plugin, result);
      } else {
        console.log(`Keeping existing compatibility result for ${result.plugin}@${result.pluginVersion}`);
      }
    } else {
      console.log(`Skipping stale compatibility result: ${result.plugin}@${result.pluginVersion}`);
    }
  }
  if (seen.size !== expected.size) throw new Error(`Incomplete compatibility results: ${seen.size}/${expected.size}`);
  return [...merged.values()].sort((a, b) => a.plugin.localeCompare(b.plugin, 'en'));
}

async function prepare() {
  const manifest = JSON.parse(await fs.readFile('package.json', 'utf8'));
  const existing = JSON.parse(await fs.readFile(COMPATIBILITY_PATH, 'utf8'));
  const selected = selectPlugins(manifest, existing, process.env.FULL_TEST === 'true');
  const matrix = batches(selected).map((batch, index) => ({ index, plugins: batch }));
  await fs.writeFile('selected-plugins.json', `${JSON.stringify({ selected, snapshot: pluginsFromManifest(manifest) })}\n`);
  await fs.appendFile(process.env.GITHUB_OUTPUT, `matrix=${JSON.stringify(matrix)}\ncount=${selected.length}\n`);
}

async function merge(directory) {
  const current = JSON.parse(await fs.readFile('package.json', 'utf8'));
  const existing = JSON.parse(await fs.readFile(COMPATIBILITY_PATH, 'utf8'));
  const { selected, snapshot } = JSON.parse(await fs.readFile(path.join(directory, 'selection', 'selected-plugins.json'), 'utf8'));
  verifySelection(selected, snapshot);
  const files = (await fs.readdir(path.join(directory, 'results'))).filter((file) => file.endsWith('.json')).sort();
  const results = await Promise.all(files.map(async (file) =>
    JSON.parse(await fs.readFile(path.join(directory, 'results', file), 'utf8'))));
  const merged = mergeStatuses(current, existing, selected, results);
  await writeAtomic(COMPATIBILITY_PATH, `${JSON.stringify(merged, null, 2)}\n`);
}

async function main() {
  if (process.argv[2] === 'prepare') return prepare();
  if (process.argv[2] === 'merge' && process.argv[3]) return merge(process.argv[3]);
  throw new Error('Usage: node scripts/compatibility.js prepare|merge [artifact-directory]');
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { batches, mergeStatuses, selectPlugins, verifySelection };

'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { CATALOG_PATH, getJson, mapLimit, writeAtomic } = require('./catalog');

const ROOT = path.resolve(__dirname, '..');
const FULL_PATH = path.join(ROOT, 'generated', 'plugins.full.json');

function isObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

// Builds the legacy plugins.full.json content: every plugins.json entry plus the
// full npm registry document of that package under `data`.
async function generateFullCatalog(catalog, request = getJson) {
  if (!isObject(catalog)) throw new Error('Invalid catalog');
  const entries = Object.entries(catalog);
  for (const [name, record] of entries) {
    if (!isObject(record) || record.name !== name) {
      throw new Error(`Catalog entry name mismatch: ${name}`);
    }
  }
  const records = await mapLimit(entries, 8, async ([name, record]) => {
    const response = await request(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
    const data = await response.json();
    if (!isObject(data) || data.name !== name) {
      throw new Error(`Registry document name mismatch for ${name}`);
    }
    return [name, { ...record, data }];
  });
  return Object.fromEntries(records);
}

async function writeFullCatalog(catalog, request = getJson, output = FULL_PATH) {
  const full = await generateFullCatalog(catalog, request);
  await writeAtomic(output, `${JSON.stringify(full)}\n`);
  return full;
}

async function main() {
  const catalog = JSON.parse(await fs.readFile(CATALOG_PATH, 'utf8'));
  const full = await writeFullCatalog(catalog);
  console.log(`Generated ${Object.keys(full).length} plugins with registry documents`);
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { FULL_PATH, generateFullCatalog, writeFullCatalog };

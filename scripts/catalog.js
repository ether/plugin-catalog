'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const CATALOG_PATH = path.join(ROOT, 'generated', 'plugins.json');
const VIEWER_PATH = path.join(ROOT, 'generated', 'plugins.viewer.json');
const COMPATIBILITY_PATH = path.join(ROOT, 'generated', 'compatibility-tests.json');
const PLUGIN_NAME = /^ep_[a-z0-9._-]+$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function pluginsFromManifest(manifest) {
  const entries = Object.entries(manifest.dependencies || {});
  for (const [name, version] of entries) {
    if (!PLUGIN_NAME.test(name) || !VERSION.test(version)) {
      throw new Error(`Invalid plugin name or pinned version: ${name}@${version}`);
    }
  }
  return entries.sort(([a], [b]) => a.localeCompare(b, 'en'));
}

async function getJson(url, options = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        headers: { 'User-Agent': 'etherpad-plugin-list', ...options.headers },
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      if (attempt === 3) throw new Error(`Request failed for ${url}: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000 * (2 ** attempt)));
      continue;
    }
    if (response.ok) return response;
    if ((response.status === 429 || response.status >= 500) && attempt < 3) {
      const retryAfter = Number(response.headers.get('retry-after')) || 2 ** attempt;
      await new Promise((resolve) => setTimeout(resolve, Math.min(retryAfter, 60) * 1000));
      continue;
    }
    throw new Error(`Request failed for ${url}: HTTP ${response.status}`);
  }
}

async function mapLimit(values, limit, mapper) {
  const output = new Array(values.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) {
      const index = next++;
      output[index] = await mapper(values[index], index);
    }
  }));
  return output;
}

async function officialRepositories(request) {
  const names = new Set();
  let url = 'https://api.github.com/orgs/ether/repos?per_page=100';
  const headers = process.env.GH_TOKEN ? { Authorization: `Bearer ${process.env.GH_TOKEN}` } : {};
  while (url) {
    const response = await request(url, { headers });
    const repos = await response.json();
    if (!Array.isArray(repos)) throw new Error('Invalid GitHub repository list');
    for (const repo of repos) {
      if (typeof repo.name !== 'string') throw new Error('Invalid GitHub repository name');
      names.add(repo.name.toLowerCase());
    }
    const link = response.headers.get('link') || '';
    const next = link.match(/<([^>]+)>;\s*rel="next"/);
    url = next ? next[1] : null;
    if (url && new URL(url).origin !== 'https://api.github.com') throw new Error('Unexpected GitHub pagination URL');
  }
  return names;
}

function compatibilityByPlugin(statuses) {
  if (!Array.isArray(statuses)) throw new Error('Compatibility status must be an array');
  const result = new Map();
  for (const status of statuses) {
    if (!status || !PLUGIN_NAME.test(status.plugin) || typeof status.success !== 'boolean') {
      throw new Error('Invalid compatibility status entry');
    }
    if (status.testedAt !== undefined && !validTestedAt(status.testedAt)) {
      throw new Error(`Invalid test timestamp for ${status.plugin}`);
    }
    if (result.has(status.plugin)) throw new Error(`Duplicate compatibility status: ${status.plugin}`);
    result.set(status.plugin, status);
  }
  return result;
}

function validTestedAt(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

function viewerAuthor(author) {
  if (author == null) return { name: null, email: null };
  if (typeof author === 'string') {
    const match = author.match(/^([^<(]*?)\s*(?:<([^>]+)>)?(?:\s*\([^)]*\))?\s*$/);
    return { name: match ? match[1].trim() || null : author, email: match?.[2] || null };
  }
  if (typeof author !== 'object' || Array.isArray(author) ||
      (author.name != null && typeof author.name !== 'string') ||
      (author.email != null && typeof author.email !== 'string')) {
    throw new Error('Invalid registry author');
  }
  return {
    name: author.name ?? null,
    email: author.email ?? null,
  };
}

function viewerMetadata(metadata, release, name) {
  const { created = null, modified = null } = metadata.time;
  for (const [field, value] of Object.entries({ created, modified })) {
    if (value !== null && (typeof value !== 'string' || Number.isNaN(Date.parse(value)))) {
      throw new Error(`Invalid ${field} timestamp for ${name}`);
    }
  }
  const license = release.license == null ? null
    : typeof release.license === 'string' ? release.license : release.license.type;
  if (license != null && typeof license !== 'string') throw new Error(`Invalid license for ${name}`);
  if (release.license != null && license == null) throw new Error(`Invalid license for ${name}`);
  if (release.keywords != null &&
      (!Array.isArray(release.keywords) || release.keywords.some((keyword) => typeof keyword !== 'string'))) {
    throw new Error(`Invalid keywords for ${name}`);
  }
  if (metadata.readme != null && typeof metadata.readme !== 'string') throw new Error(`Invalid readme for ${name}`);
  return {
    created,
    modified,
    license,
    keywords: release.keywords ?? [],
    readme: metadata.readme ?? '',
    author: viewerAuthor(release.author),
  };
}

async function generateCatalogs(manifest, statuses, request = getJson) {
  const entries = pluginsFromManifest(manifest);
  const compatibility = compatibilityByPlugin(statuses);
  const official = await officialRepositories(request);
  const downloadCounts = new Map();
  for (let i = 0; i < entries.length; i += 100) {
    const names = entries.slice(i, i + 100).map(([name]) => name);
    const response = await request(`https://api.npmjs.org/downloads/point/last-month/${names.map(encodeURIComponent).join(',')}`);
    const data = await response.json();
    for (const name of names) {
      const downloads = names.length === 1 ? data : data[name];
      if (!downloads || !Number.isSafeInteger(downloads.downloads) || downloads.downloads < 0) {
        throw new Error(`Invalid download count for ${name}`);
      }
      downloadCounts.set(name, downloads.downloads);
    }
  }
  const records = await mapLimit(entries, 8, async ([name, version]) => {
    const encoded = encodeURIComponent(name);
    const status = compatibility.get(name);
    const metadataResponse = await request(`https://registry.npmjs.org/${encoded}`);
    const metadata = await metadataResponse.json();
    const release = metadata.versions && metadata.versions[version];
    const date = metadata.time && metadata.time[version];
    if (!release || release.name !== name || release.version !== version || !date || Number.isNaN(Date.parse(date))) {
      throw new Error(`Missing or invalid registry metadata for ${name}@${version}`);
    }
    if (release.description != null && typeof release.description !== 'string') {
      throw new Error(`Invalid description for ${name}@${version}`);
    }
    const catalog = {
      name,
      description: release.description || '',
      time: new Date(date).toISOString().slice(0, 10),
      version,
      official: official.has(name.toLowerCase()),
      downloads: downloadCounts.get(name),
      compatibility: status?.pluginVersion === version
        ? (status.success ? 'compatible' : 'failed')
        : 'unknown',
    };
    const viewer = {
      ...catalog,
      ...viewerMetadata(metadata, release, name),
    };
    return [name, catalog, viewer];
  });
  return {
    catalog: Object.fromEntries(records.map(([name, catalog]) => [name, catalog])),
    viewer: Object.fromEntries(records.map(([name, , viewer]) => [name, viewer])),
  };
}

async function generate(manifest, statuses, request = getJson) {
  return (await generateCatalogs(manifest, statuses, request)).catalog;
}

async function writeAtomic(file, data) {
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    await fs.writeFile(temporary, data, { flag: 'wx' });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function main() {
  const manifest = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  const statuses = JSON.parse(await fs.readFile(COMPATIBILITY_PATH, 'utf8'));
  const { catalog, viewer } = await generateCatalogs(manifest, statuses);
  await writeAtomic(CATALOG_PATH, `${JSON.stringify(catalog, null, 2)}\n`);
  await writeAtomic(VIEWER_PATH, `${JSON.stringify(viewer, null, 2)}\n`);
  console.log(`Generated ${Object.keys(catalog).length} plugins`);
}

if (require.main === module) main().catch((error) => { console.error(error); process.exitCode = 1; });
module.exports = { CATALOG_PATH, VIEWER_PATH, COMPATIBILITY_PATH, compatibilityByPlugin, generate, generateCatalogs, getJson, mapLimit, pluginsFromManifest, validTestedAt, writeAtomic };

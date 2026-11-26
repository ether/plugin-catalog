'use strict';

const { spawnSync } = require('node:child_process');
const { pluginsFromManifest } = require('./catalog');

const entries = JSON.parse(process.env.PLUGIN_BATCH);
if (!Array.isArray(entries)) throw new Error('Plugin batch must be an array');
pluginsFromManifest({ dependencies: Object.fromEntries(entries) });
for (const [name, version] of entries) {
  const result = spawnSync('bash', ['scripts/test-plugin.sh', name, version], { stdio: 'inherit', env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Test infrastructure failed for ${name}: ${result.status}`);
}

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('checker records plugin outcomes and does not report infrastructure errors as plugin failures',
  { skip: process.platform === 'win32' }, async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-checker-'));
    const bin = path.join(root, 'bin');
    const results = path.join(root, 'results');
    await fs.mkdir(bin);
    await fs.mkdir(results);
    const executable = async (name, contents) => {
      const file = path.join(bin, name);
      await fs.writeFile(file, `#!/bin/bash\nset -e\n${contents}\n`);
      await fs.chmod(file, 0o755);
    };
    try {
      await executable('git', `
dest="\${!#}"
mkdir -p "$dest/bin" "$dest/src"
printf '#!/bin/bash\\n[ "$FAIL_STAGE" != infrastructure ]\\n' > "$dest/bin/installDeps.sh"
printf '#!/bin/bash\\nsleep 100\\n' > "$dest/bin/run.sh"
chmod +x "$dest/bin/installDeps.sh" "$dest/bin/run.sh"`);
      await executable('pnpm', `
if [[ "$FAIL_STAGE" == install && "$1" == run && "$2" == plugins ]]; then exit 1; fi
if [[ "$FAIL_STAGE" == backend && "$1" == test ]]; then exit 1; fi`);
      await executable('curl', 'exit 0');
      const run = (plugin, failure = '') => spawnSync('bash', ['scripts/test-plugin.sh', plugin, '1.0.0'], {
        cwd: path.resolve(__dirname, '..'),
        encoding: 'utf8',
        timeout: 10000,
        env: {
          ...process.env, PATH: `${bin}:${process.env.PATH}`, FAIL_STAGE: failure,
          ETHERPAD_TAG: 'v3.3.22', RESULTS_DIR: results,
        },
      });
      for (const [plugin, failure, success] of [
        ['ep_success', '', true], ['ep_install', 'install', false], ['ep_backend', 'backend', false],
      ]) {
        const before = Date.now();
        const command = run(plugin, failure);
        const after = Date.now();
        assert.equal(command.status, 0, command.stderr);
        const result = JSON.parse(await fs.readFile(path.join(results, `${plugin}.json`), 'utf8'));
        assert.equal(result.success, success);
        assert.equal(result.pluginVersion, '1.0.0');
        assert.equal(new Date(result.testedAt).toISOString(), result.testedAt);
        assert.ok(Date.parse(result.testedAt) >= before && Date.parse(result.testedAt) <= after);
        if (failure === 'install') assert.equal(result.pluginInstall, 'failure');
        if (failure === 'backend') assert.equal(result.backendTests, 'failure');
      }
      const infrastructure = run('ep_infrastructure', 'infrastructure');
      assert.notEqual(infrastructure.status, 0);
      await assert.rejects(fs.access(path.join(results, 'ep_infrastructure.json')));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

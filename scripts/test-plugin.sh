#!/usr/bin/env bash
set -euo pipefail

plugin="$1"
version="$2"
workdir="$(mktemp -d)"
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill -- "-$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf -- "$workdir"
}
trap cleanup EXIT

git clone --quiet --depth 1 --branch "$ETHERPAD_TAG" https://github.com/ether/etherpad.git "$workdir/etherpad"
cd "$workdir/etherpad"
bin/installDeps.sh

install=success
startup=skipped
backend=skipped
vitest=skipped
if ! timeout --kill-after=30s "${PLUGIN_INSTALL_TIMEOUT:-15m}" pnpm run plugins i "$plugin@$version"; then
  install=failure
else
  setsid bin/run.sh &
  pid=$!
  startup=failure
  for _ in $(seq 1 60); do
    if curl --fail --silent http://localhost:9001/api >/dev/null; then startup=success; break; fi
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 1
  done
  if [[ "$startup" == success ]]; then
    if timeout --kill-after=30s "${PLUGIN_BACKEND_TEST_TIMEOUT:-30m}" pnpm test; then
      backend=success
    else
      backend=failure
    fi
    if timeout --kill-after=30s "${PLUGIN_VITEST_TIMEOUT:-20m}" bash -lc 'cd src && pnpm run test:vitest'; then
      vitest=success
    else
      vitest=failure
    fi
  fi
fi

export PLUGIN="$plugin" PLUGIN_VERSION="$version" INSTALL="$install" STARTUP="$startup" BACKEND="$backend" VITEST="$vitest"
node - "$RESULTS_DIR/$plugin.json" <<'NODE'
const fs = require('node:fs');
const env = process.env;
const success = [env.INSTALL, env.STARTUP, env.BACKEND, env.VITEST].every((v) => v === 'success');
const result = {
  plugin: env.PLUGIN,
  pluginVersion: env.PLUGIN_VERSION,
  success,
  status: success ? 'success' : 'failed',
  node: process.versions.node,
  etherpadVersion: env.ETHERPAD_TAG,
  etherpadStarted: env.STARTUP === 'success',
  pluginInstall: env.INSTALL,
  etherpadStartup: env.STARTUP,
  backendTests: env.BACKEND,
  vitest: env.VITEST,
  workflow: 'Test latest Etherpad',
};
fs.writeFileSync(process.argv[2], `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
NODE

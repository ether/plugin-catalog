# Etherpad plugin catalog

This repository tracks Etherpad plugins in `package.json` and generates
`generated/plugins.json` and the richer `generated/plugins.viewer.json`.
The viewer catalog includes npm package creation and modification timestamps,
the pinned version's license, keywords and author, and the registry's current
README (which may describe a newer version). Missing optional fields use null,
an empty array, or an empty string. Compatibility test results are stored in
`generated/compatibility-tests.json`.

`generated/plugins.full.json` is not committed: it holds every `plugins.json`
entry plus the full npm registry document of that package under `data`, which
consumers such as Etherpad core's stale plugin check still read from
`https://static.etherpad.org/plugins.full.json`. The deploy workflow generates
it at deploy time with `node scripts/full-catalog.js`; a failed or mismatched
registry fetch aborts the deployment.

## Adding a plugin

1. Add the published npm package to `dependencies` in `package.json`. Its name
   must start with `ep_` and its version must be an exact published version,
   such as `"ep_example": "1.2.3"`.
2. Open a pull request. The malware check runs against the proposed plugin list.
3. After the pull request is merged, the catalog workflow tests the new plugin
   against the latest Etherpad release and updates the generated files.

The dependencies are a tracking list; installing them in this repository is not
required. Remove a plugin by removing its entry from `package.json`.

## Updates and checks

Dependabot checks npm packages and GitHub Actions for updates daily. npm update
pull requests are automatically merged after the malware check and required
checks pass; GitHub Actions updates require manual review and merging.

The malware check runs on every pull request and daily. It queries OSV for
known `MAL-` advisories affecting the exact versions of direct plugins; it does
not check transitive dependencies or other vulnerabilities, and cannot guarantee
that a package is safe. An OSV error fails the check. Configure **Check direct
plugins for malware** as a required branch-protection check to prevent a queued
auto-merge from bypassing a later scan.

Plugins without a compatibility result for their pinned version are tested after
merging, not on pull requests. Queued runs check the latest default branch and
select all versions still needing a result, including updates from earlier runs.
All plugins are tested weekly, and a manual run also tests all plugins.

Publishing retains results that still match the current manifest and ignores
results for versions changed or removed during testing. The catalog reports
`unknown` for versions without a matching result (including older results that
do not record a plugin version). A subsequent push-triggered run tests updates
that arrived during testing; results can still refer to an older Etherpad release.
Results record when testing completed, so rerunning publication cannot overwrite
a newer result for the same plugin version. Legacy results without timestamps
are replaced by timestamped results; when neither result has a timestamp, the
existing result is retained.
If testing or catalog generation fails, the workflow does not publish incomplete
results. Compatibility status is workflow-owned; changes to generated files alone
do not trigger catalog publishing. Use a manual workflow run to refresh the results.

Catalog publishing uses the same GitHub App as Dependabot auto-merge. Configure
the `DEPENDABOT_MERGE_APP_CLIENT_ID` variable and
`DEPENDABOT_MERGE_APP_PRIVATE_KEY` secret, and allow the app to bypass the
default branch ruleset for publishing.

The release info workflow checks the latest Etherpad release daily and writes
its version to `generated/info.json`. It uses the same GitHub App credentials and
branch bypass as catalog publishing.

The generated files are deployed to GitHub Pages when they change and can also
be deployed manually. Set the Pages source to **GitHub Actions** in the
repository settings.

## Local commands

With Node.js 24 or newer:

```sh
node scripts/check-malware.js  # Check the tracked plugins against OSV
node scripts/catalog.js        # Regenerate the catalog
node scripts/full-catalog.js   # Regenerate plugins.full.json from plugins.json
node --test                    # Run the local tests
```

Catalog generation requires network access to npm and GitHub. Set `GH_TOKEN` to
use a higher GitHub API rate limit.

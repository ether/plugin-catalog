# Etherpad plugin catalog

This repository tracks Etherpad plugins in `package.json` and generates
`generated/plugins.json`. Compatibility test results are stored in
`generated/compatibility-tests.json`.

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

Changed plugins are compatibility-tested after merging, not on pull requests.
All plugins are tested weekly, and the workflow can also be started manually.
Compatibility results reflect the latest test and may refer to an older plugin
version or Etherpad release. If testing or catalog generation fails, the workflow
does not publish incomplete results. Compatibility status is workflow-owned;
changes to generated files alone do not trigger catalog publishing. Use a manual
workflow run to refresh the results.

Catalog publishing uses the same GitHub App as Dependabot auto-merge. Configure
the `DEPENDABOT_MERGE_APP_CLIENT_ID` variable and
`DEPENDABOT_MERGE_APP_PRIVATE_KEY` secret, and allow the app to bypass the
default branch ruleset for publishing.

## Local commands

With Node.js 24 or newer:

```sh
node scripts/check-malware.js  # Check the tracked plugins against OSV
node scripts/catalog.js        # Regenerate the catalog
node --test                    # Run the local tests
```

Catalog generation requires network access to npm and GitHub. Set `GH_TOKEN` to
use a higher GitHub API rate limit.

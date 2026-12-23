# Release Policy

Rabbit Relay is stable on the 1.x line. We follow semantic versioning and keep releases boring: small, explained, and easy to upgrade.

## Version rules

| Bump | Use for | Examples |
|---|---|---|
| Patch | Fixes with no public behavior change | Bug fix, docs fix, internal refactor |
| Minor | Additive public surface | New option, new helper, new lifecycle event, announced deprecation |
| Major | Breaking change | Removing an API, changing a default, changing a guarantee, raising minimum Node/RabbitMQ support |

A default value is behavior. Changing one is a breaking change, even if no export is removed.

## Supported versions

- The latest 1.x minor is supported.
- Security fixes are released on the latest 1.x line, as described in `SECURITY.md`.
- Older 1.x minors are not maintained on a fixed schedule. Upgrade is recommended.
- The package declares Node.js `>=18`. CI tests Node.js `18`, `20`, `22`, and `24` with RabbitMQ `3.13`.
- Other Node.js or RabbitMQ versions may work, but the tested matrix is what we promise.

## Release checklist

1. Work lands on `main` through a pull request with tests, docs, and a `CHANGELOG.md` entry under `[Unreleased]`.
2. The maintainer approves the semver bump. No publish happens without that approval.
3. Move the changelog entries into a version section with the release date; update `package.json` and `package-lock.json`.
4. Run the full checks:

   ```bash
   npm run build
   npm run test:unit
   npm run test:integration
   npm run test:package
   npm run test:real-usage
   npm run docs:build
   bash scripts/run-examples.sh
   npm pack --dry-run
   ```

5. Tag the commit as `vX.Y.Z`. The docs deploy workflow runs from version tags.
6. Publish to npm and create a GitHub Release using the changelog section.
7. Verify the installed package from a clean project before announcing.

## Breaking changes

A breaking change needs:

- explicit maintainer approval
- a clear reason
- migration guidance in the changelog and docs
- a deprecation period when practical
- a major version

See [deprecations.md](deprecations.md) for the removal lifecycle.

## Release notes

Use short, user-facing notes. Group changes as `Added`, `Changed`, `Fixed`, `Deprecated`, `Removed`, `Security`, or `Breaking`. Say what users must do differently, not just what the code changed.

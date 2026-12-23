# Deprecation Policy

We do not remove public things just because a date passed. We remove them when users have a clear path forward.

## Lifecycle stages

| Stage | Meaning | What users see |
|---|---|---|
| Experimental | New opt-in API or behavior; may change in a minor release | Docs say “Experimental”; changelog says `Added` |
| Stable | Public API covered by semantic versioning | Normal docs and types |
| Deprecated | Still works, but a replacement exists | `@deprecated` in types, docs note, changelog `Deprecated` |
| Removed | No longer available | Major release only, changelog `Removed`, migration guide |

## Notice window

A deprecated item stays for **at least one minor release and 90 days** before removal. Time alone is not enough: there must be a documented replacement and a major release boundary.

Security-critical removals can be faster, but only with explicit notice and an explicit migration path.

Changing a default is treated like removing the old behavior. Announce it, offer an explicit option to preserve the old behavior, then change the default only in a major release.

## Warnings

Use docs, types, and changelog notes first. Add a runtime warning only when silence could cause data loss or serious confusion. Avoid noisy warnings for harmless compatibility aliases.

## Current deprecation register

| Item | Replacement | Removal | Notes |
|---|---|---|---|
| `expectReply()` | `request()` on the broker interface | Not scheduled | Pre-existing `@deprecated` helper; exported for compatibility |
| `eventWithReply()` | `event(name, v)` plus `request()` | Not scheduled | Pre-existing `@deprecated` helper |
| `passiveQueue` | `topologyMode: "passive"` | Not scheduled | Kept for backward compatibility |
| `produceMany()` | `produce(...events)` | Not scheduled | Kept for backward compatibility |

Exact introduction versions are not recorded for the pre-existing items above. Fill them in from git history when a removal decision is actually made.

## Adding a deprecation

1. Document the replacement first.
2. Add `@deprecated` to the public type or export.
3. Add a `Deprecated` entry to `CHANGELOG.md`.
4. Add a row to the register above.
5. Add a runtime warning only if the case is risky or silent.

## Removing something

Removal requires a major release, a `Removed` changelog entry, and a migration note. For decisions about defaults, guarantees, or removal timing, write a short note in `docs/maintenance/decisions/`.

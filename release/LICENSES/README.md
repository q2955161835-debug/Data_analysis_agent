# License evidence

The root repository LICENSE is PolyForm-Noncommercial-1.0.0 and is copied into the Profile bundle,
internal npm packages and Worker build source. Core Skills retain the licenses
declared in their frontmatter and provenance ledger. This version's first-party
Skills use the same noncommercial license. Earlier Apache-2.0/MIT grants are not
revoked. NOTICE is included with the first-party packages. Third-party code and
fonts retain their original licenses; see COMMERCIAL-LICENSE.md at repository root.

`build-sbom.mjs` reads exact npm versions and integrity values from pnpm-lock.yaml,
license metadata and license files from the installed distributions, and exact
Python versions/artifact hashes from pylock.toml plus installed distribution
metadata. The resulting SBOM and THIRD_PARTY_NOTICES.md are build artifacts.
Missing or unknown license metadata fails the build. These checks preserve
license evidence; they do not assert legal compatibility or invent permission.

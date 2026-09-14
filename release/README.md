# Data Analysis Profile installation

The release contains a Profile npm bundle, Python Worker wheel, profile templates,
checksums, a CycloneDX SBOM and third party notices. The npm bundle includes all
eight application packages, 13 core Skills and the installed official Harness
runtime dependency closure. It does not need the development checkout.

Extract the profile template zip into an empty installation directory and copy
the Profile tgz next to `package.json`. Run `npm install --ignore-scripts`.
Create a Python environment and install the Worker wheel. To reproduce the
recorded Python environment use `pip install --require-hashes -r
requirements.lock.txt`, then `pip install --no-deps <worker-wheel>`.
The Python lock contains platform-specific wheel hashes; use a matching Python
version and platform from `build-manifest.json`. This is not a cross-platform
offline Python wheelhouse. The optional browser capability also requires a
separately installed browser runtime.

Set `DA_PROJECT_ROOT` to the absolute installed
`node_modules/@data-analysis-agent/profile` directory, `DA_PYTHON` to your Python
environment's interpreter, and `DA_WORKSPACE_ROOT` to an empty data workspace.
The Worker source included in the Profile matches the wheel; the Profile uses
this source root when spawning Python. Place that installation directory at
`$DSH_HOME/profiles/data-analysis`; the official launcher reads its `package.json`
profile declaration. `package.web.json` supplies the Web variant of the same
profile; copy it to `package.json` to select Web. The template also supplies an
empty user patch.

After extraction and installation, run these PowerShell commands from the
profile installation directory. This example assumes its Python environment
has been created there; the data workspace is a sibling of the Harness home.

```powershell
$env:DSH_HOME = (Resolve-Path ../..).Path
$env:DA_PROJECT_ROOT = (Resolve-Path node_modules/@data-analysis-agent/profile).Path
$env:DA_PYTHON = (Resolve-Path .venv/Scripts/python.exe).Path
$env:DA_WORKSPACE_ROOT = [IO.Path]::GetFullPath('../../../workspace')
New-Item -ItemType Directory -Force $env:DA_WORKSPACE_ROOT | Out-Null
node "$env:DA_PROJECT_ROOT/node_modules/@deepseek-ai/dsh/lib/bin.js" --profile data-analysis --dump-config
node "$env:DA_PROJECT_ROOT/node_modules/@deepseek-ai/dsh/lib/bin.js" --profile data-analysis
```

Secrets belong in the local Harness Credential Service. No credential, source
checkout, development rule or prior task is included in this release. Runtime
task templates contain their own task rules because those are part of the
product's workspace behavior.

## Rebuilding

Use the locked project Node, pnpm and Python environment. Run
`node scripts/package-release.mjs` from a clean Git tree. It builds TypeScript,
packs with pnpm, builds the wheel with the pinned local build backend, normalizes
archive timestamps and verifies every artifact. `SOURCE_DATE_EPOCH` defaults to
the current commit timestamp. `--dry-run` creates a fully verified development
candidate while allowing a dirty tree; it never represents release acceptance.
Use `--output dist/rebuild-a` and `--output dist/rebuild-b`, then run
`node scripts/verify-package.mjs dist/rebuild-a/build-manifest.json --compare
dist/rebuild-b/build-manifest.json` to compare two builds of the same commit,
epoch and toolchain. Build output is local and does not publish anything.

Bundled Skill provenance records use relative `bundled:` locations and SHA-256
content hashes; private source workstation locations are excluded. Application
code uses the repository's PolyForm-Noncommercial-1.0.0 license. Individual Skill licenses retain
their declared metadata. Third party packages retain their original license
files; unknown license metadata blocks packaging.

The Worker includes a static TrueType font for Chinese charts and embedded PDF
text. `python/da_worker/assets/fonts/provenance.json` records the pinned Noto Sans
SC source, OFL license, SHA-256 and transformation. The font remains OFL-1.1; the
application's noncommercial license does not replace it. Both archives and the SBOM must
contain the same font digest and the original copyright/license notice.

Releases package the reviewed font bytes from Git and never download fonts.
For font maintenance only, fetch the two exact URLs in `provenance.json` into
`try/tmp/`, then run `python release/prepare-font.py <source.ttf> <LICENSE>
python/da_worker/assets/fonts` using fontTools 4.63.0. The generator verifies the
pinned source hashes, fixes weight 400, renames the family and retains timestamps.
Review the new font and its generated provenance before committing changes.

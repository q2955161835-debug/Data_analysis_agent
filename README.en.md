# Data Analysis Agent

[中文](README.md) | [Capabilities](docs/public/capabilities.md) | [Workflows](docs/public/workflows.md) | [Architecture](docs/public/architecture.md) | [FAQ](docs/public/faq.md)

Data Analysis Agent is a local-first professional data analysis agent built on DeepSeek Harness. Its primary focus is academic research and empirical analysis, with an extension into governed business analytics such as KPI, cohort, and variance analysis. It connects requirement clarification, data acquisition, quality review, statistical and econometric analysis, report production, independent validation, and final delivery in one traceable adaptive workflow.

Its main strengths are bounded, resumable web and public-data acquisition, and empirical analysis that keeps data quality, statistical assumptions, econometric identification, complete results, and reproducible delivery connected.

The product requirements and delivery habits are informed by the author's stated two years of experience completing about 300 commissioned data-analysis projects. This experience shaped common research scenarios, evidence boundaries, revision patterns, and delivery expectations. It does not mean that client data was used to train model weights, or that all 300 projects are public benchmarks.

## What it is for

- Academic research: surveys, descriptive statistics, group comparisons, correlation, linear and binary logistic regression, factor diagnostics, panel models, difference-in-differences, instrumental variables, and time series.
- Research lifecycle support: from the research question and data dictionary through quality checks, method selection, interpretation, charts, and multi-format reports, with sources, parameters, hashes, and limitations retained.
- Reference-paper method distillation: extract a user-specified paper's design, estimand, assumptions, diagnostics, findings, and limitations, then test whether the current data meets the transfer conditions. Method transfer is not text copying, and a paper's findings do not become evidence for a new dataset.
- Data acquisition: define fields, sources, request limits, pagination, rate limits, and stopping conditions for public pages, tables, and endpoints; support static and optional dynamic collection with checkpoints and source snapshots.
- Business analytics: govern KPI definitions, map multiple sources, analyze cohorts, funnels, and budget/period/benchmark variance, and separate facts from interpretations and recommendations.
- Adaptive explanation and defense preparation: adjust the depth of explanations for newcomers, practitioners, and experts while preserving one factual status. It can teach method choices, interpretation, limitations, and reproducibility, but it does not guarantee a defense or publication outcome.

## How it works

The agent does not force academic, market, and operational requests into separate product modes. It compiles a request into a versioned stage plan and revises downstream work when the observed schema, source coverage, assumptions, or diagnostics invalidate the current route.

```text
request and inputs
       ↓
RequirementSpec → versioned plan → acquisition / quality
                                      ↓
                        statistics / econometrics / enterprise
                                      ↓
                    candidate → independent validation → final
```

Automation requires credentials, data, allowed paths and sources, privacy boundaries, and request/time/model budgets to be configured first. Original inputs remain read-only evidence. Deterministic calculations run through a contract-bound Python Worker. Missing data, unresolved definitions, unsupported assumptions, or failed diagnostics produce a blocked stage instead of fabricated results. Candidate artifacts only become final after independent validation and delivery authorization.

## Implemented operations

| Stage | Operations |
| --- | --- |
| Acquisition | `acquisition.crawl`, `acquisition.http_table` |
| Quality | `quality.profile`, `quality.clean` |
| Statistics | `statistics.survey.analyze`, `statistics.descriptive`, `statistics.group_compare`, `statistics.correlation`, `statistics.regression`, `statistics.frequency`, `statistics.contingency`, `statistics.logistic`, `statistics.factor_diagnostics` |
| Econometrics | `econometrics.panel`, `econometrics.did`, `econometrics.iv`, `econometrics.timeseries` |
| Enterprise | `enterprise.kpi`, `enterprise.cohort`, `enterprise.variance` |
| Delivery | `delivery.package`, `validation.verify`, `delivery.publish` |

`survey.analyze` remains as a compatibility alias. See the [capability reference](docs/public/capabilities.md) for inputs, outputs, and method boundaries.

The project includes 14 core Skills covering workspace lifecycle, requirement planning, adaptive replanning, user communication, paper distillation, quality and provenance, collection governance, web collection, statistics, econometrics, enterprise analytics, artifact production, direct evidence-calibrated report writing, and delivery validation. The runtime discovers metadata first, loads full instructions only for an approved stage, and records the activated version and content hash.


## Quick start for the development snapshot

Requirements: Node.js `>=22.19.0`, pnpm `10.23.0` through Corepack, Python `>=3.11`, a local DeepSeek Harness environment, and user-provided credentials for live model calls.

This snapshot pins DeepSeek Harness `0.1.7-rc.2` and Cordis `4.0.4`, with `deepseek-official/deepseek-flash` as its default model. The DeepSeek provider uses the Messages API. Custom `DEEPSEEK_BASE_URL` endpoints must support that protocol; leave it empty to use the official default. Existing installations also need their Profile dependencies updated when upgrading the CLI.

```powershell
corepack pnpm install --frozen-lockfile
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".\python[dev]"
corepack pnpm build
corepack pnpm typecheck
node scripts/doctor.mjs --offline
```

Copy `.env.example` to a local `.env` and configure the workspace, Harness home, and required credentials. Never commit `.env` or place secrets in task inputs and reports.

```powershell
corepack pnpm task:new -- --workspace '<absolute-workspace-path>' --date 20260914 --slug survey-study --title 'Survey study'
```

The public snapshot includes source needed for dependency installation, build, type checking, Doctor, task creation, and release builds. The complete private test suite, live API acceptance fixtures, and private datasets are not distributed. Do not treat `pnpm test` in the public repository as the complete acceptance entry point. Building a release artifact does not upload or publish it.

### Install and start the Web entry point

Continue from a clean Git checkout on a non-system Windows drive. Add `--dry-run` to the packaging command for a locally modified checkout. The installer requires a new Profile name; choose another name when an installation already exists.

```powershell
.\.venv\Scripts\python.exe -m pip install build==1.3.0 setuptools==80.9.0 wheel==0.45.1
node scripts/package-release.mjs --output dist/local

$projectRoot = (Get-Location).Path
$env:DSH_HOME = Join-Path $projectRoot 'try/tmp/local-harness'
$env:DA_WORKSPACE_ROOT = Join-Path $projectRoot 'try/tmp/local-workspace'
$env:DA_PYTHON = Join-Path $projectRoot '.venv/Scripts/python.exe'
$bundleSource = 'file:' + (Join-Path $projectRoot 'dist/local/data-analysis-profile-0.2.0.tgz').Replace('\', '/')
node scripts/profile-install.mjs --surface web --profile data-analysis-web --bundle-source $bundleSource
$profilePath = Join-Path $env:DSH_HOME 'profiles/data-analysis-web'
npm --prefix $profilePath install --ignore-scripts
$env:DA_PROJECT_ROOT = Join-Path $profilePath 'node_modules/@data-analysis-agent/profile'
New-Item -ItemType Directory -Force $env:DA_WORKSPACE_ROOT | Out-Null
.\scripts\dev.ps1 -Profile data-analysis-web
```

Configure your own model credentials in the official Web entry point. `.env` is a local configuration ledger, not automatically loaded by the launcher; these commands set the current process environment explicitly. For Headless, use `--surface headless` and a separate Profile name. See the [installation guide](release/README.md) for the package installation flow.

## Example requests

```text
Review my survey XLSX, scale items, missingness, duplicates, and coding first.
Then run reliability, descriptive, group, correlation, and regression analyses.
Report the effective sample, effect sizes, confidence intervals, and diagnostics,
and prepare Chinese DOCX, XLSX, and PDF candidates for review.
```

```text
Read the paper identified by this DOI. Separate its design, estimand,
identification assumptions, diagnostics, and limitations. Then state which
transfer conditions are met, unknown, or violated in my panel dataset.
Stop causal interpretation if the required evidence is missing.
```

## Limits

- The project cannot guarantee paper acceptance, thesis defense outcomes, or publication. It does not replace a researcher, supervisor, ethics review, or domain expert.
- Paper distillation requires a specific title, DOI, URL, or local paper. Metadata or an abstract alone cannot support invented full-text details.
- Collection remains subject to site terms, robots rules, authorization, authentication, privacy, CAPTCHA, and explicit budgets.
- Correlation and ordinary regression do not automatically establish causality. Unsupported identification assumptions require a descriptive or associational interpretation.
- Automation depends on correct user-provided data, definitions, credentials, and permissions. Missing critical evidence leads to clarification, replanning, or a blocked result.

## Architecture and license

The TypeScript packages provide the Profile, Harness adapter, workflow state, policies, tools, Skill runtime, and workspace lifecycle. `python/da_worker/` provides contract-bound computation and artifact generation. The project builds on DeepSeek Harness and Cordis; upstream runtime packages and third-party scientific, document, and font components retain their attribution and licenses. Read the [architecture guide](docs/public/architecture.md).

Source is available under the [PolyForm Noncommercial 1.0.0](LICENSE) for purposes allowed by that license. Commercial use requires a separate [commercial license](COMMERCIAL-LICENSE.md). This is a source-available project and does not claim to be OSI-approved open source.

The license expressly permits its stated noncommercial purposes and uses by qualifying educational and public research organizations. Read those grants in the license before deciding whether separate authorization is needed. Current first-party Skills use the same license; third-party components retain their own terms. Historical Apache-2.0 and MIT grants are not withdrawn by this change.

See [CITATION.cff](CITATION.cff) for citation metadata. Author and repository: [`q2955161835-debug`](https://github.com/q2955161835-debug) / [Data_analysis_agent](https://github.com/q2955161835-debug/Data_analysis_agent).

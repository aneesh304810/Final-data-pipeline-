# Data Pipeline Guardrails

An enterprise-grade VS Code extension that enforces dbt + SQL quality gates inside the editor. Built to ship in tightly-governed environments: no external API calls, no CDNs, every dependency pinned, all processing local.

## What it checks

| Layer | What it does | Output |
| --- | --- | --- |
| **Project structure** | Required dirs (`models/`, `staging/`, `intermediate/`, `marts/`, `tests/`), required files (`dbt_project.yml`), naming prefixes (`stg_`, `int_`, `fct_`, `dim_`), schema.yml presence per model folder. | Diagnostics on the offending file or `dbt_project.yml`. |
| **SQL static analysis** | 26 rules covering `SELECT *`, missing `WHERE`, Cartesian joins, function-on-column, partition pruning, unused CTEs, `DISTINCT` overuse, nested subqueries, implicit conversions, leading-wildcard `LIKE`, `ORDER BY` without `LIMIT`, `GROUP BY` by position, `UNION` vs `UNION ALL`, `NOT IN` with nulls, `COALESCE` on join keys, hardcoded dates, `SYSDATE` in `WHERE`, plus four layer-aware rules: `SELECT *` in marts (error), joins in staging, missing `is_incremental()` filter, and missing `unique_key`. | Inline squiggles + Problems panel + quick-fixes. |
| **dbt heuristics** | Jinja brace/`{% if %}`/`{% for %}` balancing, `ref()` argument validation, raw `schema.table` references that should be `{{ ref() }}` or `{{ source() }}`, direct source→mart dependencies. | Inline diagnostics. |
| **DAG validation** | Detects circular dependencies (iterative DFS) and illegal layer transitions (e.g. an intermediate model that depends on a mart). | Diagnostics on every model in the cycle/edge. |
| **dbt compile** | Optional command that shells out to `dbt compile` and parses errors back into the Problems panel. | Notification + Output panel. |
| **Test coverage** | Models with no `schema.yml`, no tests at all, or PK-shaped columns missing `not_null` / `unique`. | Diagnostics on the schema.yml. |
| **Documentation** | Models without descriptions; optional column-level enforcement. | Diagnostics on the schema.yml. |
| **Performance** | Static heuristics on the active SQL, or paste an Oracle `EXPLAIN PLAN` for full-scan / Cartesian / index-full-scan detection. | Modal report + optional regression gate vs baseline. |

## Wizard: Create dbt Model

Run **Pipeline Guardrails: Create dbt Model…** from the command palette to launch a 3-step wizard that generates a complete model:

1. **Layer** — staging, intermediate, or mart (fact/dimension)
2. **Metadata** — name, primary key, source/upstream models, foreign keys, optional incremental and partition columns
3. **Features** — generate tests (default on), generate docs (default on), incremental materialization, enforce naming

The wizard writes two files:

- `models/<layer>/.../<prefixed_name>.sql` — fully-formed dbt model with CTEs, the right materialization, and incremental logic if requested. Marts list columns explicitly; staging models use the standard `source -> renamed -> SELECT * FROM renamed` pattern.
- `models/<layer>/.../<prefixed_name>.yml` — `version: 2` schema with description placeholders, `not_null` + `unique` on the PK, `relationships` tests on foreign keys, and a commented-out `dbt_utils.recency` test for incremental columns.

All inputs are validated server-side against `/^[a-z][a-z0-9_]{0,62}$/`, and the output path is resolved with a path-traversal guard — even a corrupted webview cannot write outside the workspace root.

## Install (offline / Nexus)

This repository builds to a `.vsix` you can install without internet access.

```bash
# 1. Configure npm to use your enterprise Nexus mirror (no public registry).
npm config set registry https://nexus.your-company.com/repository/npm-proxy/

# 2. Install pinned dependencies — every version is fixed in package.json.
npm install --no-audit --no-fund

# 3. Compile and package.
npm run compile
npm run package
# → produces data-pipeline-guardrails-1.0.0.vsix

# 4. Install in VS Code.
code --install-extension data-pipeline-guardrails-1.0.0.vsix
```

Distribute the `.vsix` via your internal artifact store. Users install with the same `code --install-extension` line — no marketplace round-trip.

## Configuration

Run **Pipeline Guardrails: Generate Default Config** from the command palette to drop a `.pipeline-guardrails.yml` at your workspace root. Severities are `error`, `warning`, `info`, or `off`. See `examples/.pipeline-guardrails.yml` for the fully-annotated default.

Workspace-level VS Code settings:

- `pipelineGuardrails.configPath` — where to look for the YAML (default `.pipeline-guardrails.yml`)
- `pipelineGuardrails.runOnSave` — run checks on save (default `true`)
- `pipelineGuardrails.dbtExecutable` — path to dbt for the compile command (default `dbt`)
- `pipelineGuardrails.maxFileSizeKB` — skip files larger than this (default `512`)

## Commands

All commands are under the **Pipeline Guardrails:** prefix in the command palette.

- Create dbt Model… (wizard)
- Scan Workspace
- Scan Current File
- Run dbt Compile Check
- Analyze SQL Performance
- Open Quality Dashboard
- Generate Default Config

## Security posture

- **No external API calls.** The extension never opens an outbound socket. The only process it can spawn is the `dbt` executable you configure, and only when you invoke the compile command — via `child_process.execFile` (no shell).
- **No dynamic code execution.** No `eval`, no `Function()`, no `vm.runInThisContext`. The ESLint config bans these and CI should keep it that way.
- **Safe YAML parsing.** All YAML loads use `js-yaml` with `FAILSAFE_SCHEMA`, which rejects `!!js/function` and other code-execution tags.
- **Hardened webview.** The Quality Dashboard sets a strict CSP (`default-src 'none'`, scripts only with a per-render nonce, no remote URLs) and HTML-escapes all finding text before rendering.
- **Bounded inputs.** Files larger than `maxFileSizeKB` are skipped to bound regex work.

## Why these dependencies

The dependency surface is deliberately tiny:

- **`js-yaml@4.1.0`** — the canonical YAML parser for Node, actively maintained, no transitive deps with known high-severity advisories. We use it in `FAILSAFE_SCHEMA` mode for defense in depth.
- **`typescript@5.4.5`** (dev only) — pinned to a known-good build line.
- **`@vscode/vsce@2.24.0`** (dev only) — Microsoft's official packager.
- **`eslint@8.57.0`** + `@typescript-eslint/*` (dev only) — to enforce no-eval and other guardrails on our own code.
- **`@types/*`** — type declarations only, no runtime code.

Everything else is the Node and VS Code standard library.

Run `npm audit --audit-level=moderate` after install — the lockfile should report 0 moderate, high, or critical findings.

## Project layout

```
data-pipeline-guardrails/
├── package.json                 # pinned deps, command + setting contributions
├── tsconfig.json
├── .eslintrc.json               # bans no-eval / no-new-func
├── .vscodeignore                # trims the VSIX
├── resources/
│   └── language-configuration.json
├── examples/
│   ├── .pipeline-guardrails.yml # ready-to-copy config
│   ├── stg_customers.sql        # demo file with intentional violations
│   └── schema.yml
├── docs/
│   └── ARCHITECTURE.md
└── src/
    ├── extension.ts             # activation, commands, status bar
    ├── ai/                      # AI assistant interface (offline noop default)
    ├── rules-engine/            # orchestrator
    ├── sql-analyzer/            # 22 generic + 4 layer-aware SQL rules
    ├── dbt-checker/             # Jinja, structure, compile runner, DAG validator
    ├── docs-checker/            # tests + descriptions enforcement
    ├── config-loader/           # safe YAML loading + defaults
    ├── diagnostics/             # DiagnosticCollection + Code Actions
    ├── performance/             # static + EXPLAIN-PLAN analyzer
    ├── dashboard/               # webview panel with strict CSP
    ├── wizard/                  # Create dbt Model webview + validator
    ├── generators/              # SQL + YAML generators + safe file writer
    └── utils/                   # logger, types, layers, position math
```

## Development

```bash
git clone <internal-repo>
cd data-pipeline-guardrails
npm install
npm run compile
# Press F5 in VS Code to launch a dev host.
```

The extension dev host opens a second VS Code window with the extension loaded; open `examples/` to see diagnostics light up on `stg_customers.sql`.

## License

Apache-2.0.

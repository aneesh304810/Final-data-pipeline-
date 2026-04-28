# Architecture

This document explains *why* the extension is structured the way it is. Anyone modifying enforcement logic should read this first.

## Layering

```
                      ┌──────────────────────────────┐
                      │ extension.ts (activation)    │
                      │  - registers commands        │
                      │  - owns status bar           │
                      └──────────────┬───────────────┘
                                     │
                       ┌─────────────▼──────────────┐
                       │ RulesEngine                │
                       │  - one entry point per     │
                       │    command                 │
                       └─┬────────┬────────┬────────┘
                         │        │        │
       ┌─────────────────┘        │        └──────────────────┐
       ▼                          ▼                           ▼
┌─────────────┐         ┌──────────────────┐         ┌────────────────┐
│ SqlAnalyzer │         │ DbtChecker       │         │ DocsAndTests   │
│  - 22 rules │         │  - Jinja, refs   │         │  - schema.yml  │
└──────┬──────┘         └─────────┬────────┘         └───────┬────────┘
       │                          │                          │
       ▼                          ▼                          ▼
                   ┌────────────────────────────┐
                   │ DiagnosticsManager         │
                   │  + GuardrailsCodeActions   │
                   └────────────────────────────┘
```

Every analyzer produces a flat list of `Finding` objects. `DiagnosticsManager` is the only place that talks to the VS Code `DiagnosticCollection` API — this prevents the classic bug where two providers fight over the same file.

## Rule contract

A SQL rule is a small object:

```ts
{
  id: 'sql/no-select-star',
  description: '...',
  defaultSeverity: 'warning',
  check(input): Finding[]
}
```

Rules are pure functions over text. They never read the filesystem, never spawn processes, and never mutate shared state. This makes them easy to unit-test and impossible to corrupt one another. Adding a rule means appending to `ALL_SQL_RULES` in `src/sql-analyzer/rules/index.ts`.

## Severity precedence

For each rule we resolve severity in this order: 

1. The user's `.pipeline-guardrails.yml`
2. The rule's `defaultSeverity`

A severity of `off` skips the rule entirely. Findings created with `off` are dropped at the diagnostic-manager level, not the rule level — so a rule never has to know whether it's enabled.

## Why we mask comments

Many of the SQL rules use regex against the source text. To avoid flagging `SELECT *` inside `-- comment`, we run `maskComments(text)` first which replaces commented-out characters and string literals with spaces. Length and line breaks are preserved, so the masked offsets still line up exactly with the original text — meaning ranges reported back to VS Code are accurate without any post-translation.

## Position math

`computeLineOffsets` builds a sorted array of line-start offsets once per file. Resolving a character offset to `{line, column}` is then a single binary search. The naive alternative (`text.substring(0, offset).split('\n')`) is quadratic when run for every regex match in a 5,000-line file — fine for tests, painful in real projects.

## Why no live DB connection

A VS Code extension that holds database credentials and makes outbound queries is a security headache: the credentials end up in `secrets`, network calls have to be audited, and proxy settings differ across users. We deliberately keep the performance module pluggable so an internal team can ship a separate "Run plan against Oracle" extension that imports our analyzer — but the base extension stays offline.

## Webview hardening

The Quality Dashboard is a `WebviewPanel`. Three things keep it safe:

1. **Strict CSP**: `default-src 'none'; script-src 'nonce-<random>'; style-src 'unsafe-inline'; img-src data:`. No remote loads. The nonce is regenerated on every render.
2. **No HTML injection**: every piece of finding text is run through `esc()` (the canonical 5-character HTML escape) before reaching the DOM. Even if a malicious SQL file contains `<script>alert(1)</script>` in a comment, the dashboard renders it as text.
3. **`localResourceRoots`**: the webview can only load from `resources/` inside the extension. Even an attacker who compromised the extension folder can't pivot to reading arbitrary files via `vscode-resource:`.

## File-watching strategy

We do **not** watch every SQL file in the workspace. A 2,500-model project would mean 2,500 active watchers, which kills VS Code on Windows. Instead we rely on:

- `onDidSaveTextDocument` for incremental updates (cheap)
- An explicit "Scan Workspace" command for full sweeps
- A small watcher only on `.pipeline-guardrails.yml` to invalidate the config cache

## Adding a new SQL rule

1. Append a new `SqlRule` object to `src/sql-analyzer/rules/index.ts`. Keep it pure and bounded — defensive `if` checks are cheaper than letting a runaway regex hang the editor.
2. Add a default severity to `DEFAULT_CONFIG.rules` in `src/config-loader/index.ts` so existing users get sensible behavior on first run.
3. Document the rule in `README.md`.
4. (Optional) Provide a `fix` on the `Finding` so users get a quick action.

## Adding a new dbt-level check

If the check looks at a single file: extend `DbtChecker.check()`. If it spans the project (e.g. cross-model graph analysis), add a method to `DocsAndTestsChecker` and wire it from `RulesEngine.scanWorkspace()` so it runs only on full sweeps, not on every save.

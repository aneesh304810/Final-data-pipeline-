/**
 * Shared types used across all guardrail modules.
 * Keeping these in one place avoids circular imports and makes
 * the rule contract explicit for new contributors.
 */

import * as vscode from 'vscode';

/** Severity levels — map directly to VS Code DiagnosticSeverity. */
export type Severity = 'error' | 'warning' | 'info' | 'off';

/** A single finding produced by any analyzer (SQL, dbt, structure, docs). */
export interface Finding {
  /** Stable rule identifier, e.g. 'sql/no-select-star'. */
  ruleId: string;
  /** Human-readable message shown in the Problems panel. */
  message: string;
  /** Severity for this specific finding. */
  severity: Severity;
  /** Range in the file where the issue was detected. */
  range: vscode.Range;
  /** Optional fix suggestion shown via Code Action. */
  fix?: FixSuggestion;
  /** URI of the file the finding belongs to. */
  uri: vscode.Uri;
}

/** A code action that can repair a Finding. */
export interface FixSuggestion {
  /** Short label shown in the lightbulb menu. */
  title: string;
  /** Replacement text for the diagnostic range. */
  replacement: string;
}

/** Top-level configuration loaded from .pipeline-guardrails.yml. */
export interface GuardrailsConfig {
  rules: Record<string, Severity>;
  performance: PerformanceConfig;
  naming: NamingConfig;
  structure: StructureConfig;
  documentation: DocumentationConfig;
  tests: TestsConfig;
}

export interface PerformanceConfig {
  max_runtime_seconds: number;
  regression_threshold_pct: number;
  baseline_file: string;
}

export interface NamingConfig {
  staging_prefix: string;
  mart_prefix: string;
  dim_prefix: string;
}

export interface StructureConfig {
  required_dirs: string[];
  required_files: string[];
}

export interface DocumentationConfig {
  require_model_description: boolean;
  require_column_descriptions: boolean;
}

export interface TestsConfig {
  require_not_null_on_pk: boolean;
  require_unique_on_pk: boolean;
}

/** Contract every static rule must implement. */
export interface SqlRule {
  id: string;
  description: string;
  defaultSeverity: Severity;
  /** Pure function — no I/O, no side effects. */
  check(input: SqlRuleInput): Finding[];
}

export interface SqlRuleInput {
  uri: vscode.Uri;
  text: string;
  /** Severity resolved from config (falls back to defaultSeverity). */
  severity: Severity;
  /** Pre-computed line offsets for fast position math. */
  lineOffsets: number[];
}

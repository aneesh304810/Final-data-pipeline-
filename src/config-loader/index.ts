import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import { GuardrailsConfig, Severity } from '../utils/types';
import { Logger } from '../utils/logger';

/**
 * Defaults are deliberately permissive (warnings, not errors) so the
 * extension never blocks a developer until the team has explicitly
 * tightened the config. This matches the "warnings first" principle
 * called out in the requirements.
 */
export const DEFAULT_CONFIG: GuardrailsConfig = {
  rules: {
    'sql/no-select-star': 'warning',
    'sql/missing-where': 'warning',
    'sql/cartesian-join': 'error',
    'sql/function-on-indexed-column': 'warning',
    'sql/no-partition-pruning': 'info',
    'sql/unused-cte': 'warning',
    'sql/overuse-distinct': 'info',
    'sql/nested-subquery': 'info',
    'sql/implicit-conversion': 'warning',
    'sql/leading-wildcard-like': 'warning',
    'sql/order-by-without-limit': 'info',
    'sql/group-by-position': 'warning',
    'sql/no-table-alias': 'info',
    'sql/uppercase-keywords': 'info',
    'sql/trailing-comma': 'info',
    'sql/union-vs-union-all': 'warning',
    'sql/not-in-with-nulls': 'warning',
    'sql/coalesce-on-join-key': 'warning',
    'sql/hardcoded-date': 'warning',
    'sql/missing-semicolon': 'info',
    'sql/long-query': 'info',
    'sql/sysdate-in-where': 'info',
    'dbt/missing-ref': 'error',
    'dbt/raw-table-reference': 'warning',
    'dbt/jinja-syntax': 'error',
    'dbt/missing-tests': 'warning',
    'dbt/missing-description': 'warning',
    'dbt/missing-column-docs': 'info',
    'dbt/direct-source-to-mart': 'error',
    'sql/no-select-star-in-marts': 'error',
    'sql/no-joins-in-staging': 'warning',
    'sql/incremental-requires-filter': 'error',
    'sql/incremental-requires-unique-key': 'error',
    'dag/circular-dependency': 'error',
    'dag/invalid-layer-transition': 'warning',
    'structure/missing-required-dir': 'warning',
    'structure/missing-required-file': 'warning',
    'structure/naming-convention': 'warning',
    'structure/missing-schema-yml': 'warning'
  },
  performance: {
    max_runtime_seconds: 300,
    regression_threshold_pct: 25,
    baseline_file: '.pipeline-guardrails-baseline.json'
  },
  naming: {
    staging_prefix: 'stg_',
    mart_prefix: 'fct_',
    dim_prefix: 'dim_'
  },
  structure: {
    required_dirs: ['models', 'models/staging', 'models/intermediate', 'models/marts', 'tests'],
    required_files: ['dbt_project.yml']
  },
  documentation: {
    require_model_description: true,
    require_column_descriptions: false
  },
  tests: {
    require_not_null_on_pk: true,
    require_unique_on_pk: true
  }
};

const VALID_SEVERITIES: ReadonlySet<Severity> = new Set(['error', 'warning', 'info', 'off']);

export class ConfigLoader {
  private cached: GuardrailsConfig | undefined;
  private cachedFor: string | undefined;

  /**
   * Load and validate the YAML config. Falls back to defaults if the
   * file is missing or malformed — we never throw to the caller because
   * a busted config should not break the editor experience.
   */
  load(workspaceRoot: string): GuardrailsConfig {
    const settings = vscode.workspace.getConfiguration('pipelineGuardrails');
    const relPath = settings.get<string>('configPath') ?? '.pipeline-guardrails.yml';
    const fullPath = path.resolve(workspaceRoot, relPath);

    if (this.cached && this.cachedFor === fullPath) {
      return this.cached;
    }

    if (!fs.existsSync(fullPath)) {
      Logger.info(`No config at ${fullPath}; using defaults.`);
      this.cached = DEFAULT_CONFIG;
      this.cachedFor = fullPath;
      return DEFAULT_CONFIG;
    }

    try {
      const raw = fs.readFileSync(fullPath, 'utf8');
      // SAFE_SCHEMA blocks !!js/function and other code-execution tags.
      const parsed = yaml.load(raw, { schema: yaml.FAILSAFE_SCHEMA }) as unknown;
      const merged = this.mergeWithDefaults(parsed);
      this.cached = merged;
      this.cachedFor = fullPath;
      Logger.info(`Loaded config from ${fullPath}.`);
      return merged;
    } catch (err) {
      Logger.error(`Failed to parse ${fullPath}; using defaults.`, err);
      vscode.window.showWarningMessage(
        `Pipeline Guardrails: ${path.basename(fullPath)} is invalid; using defaults. See output for details.`
      );
      this.cached = DEFAULT_CONFIG;
      this.cachedFor = fullPath;
      return DEFAULT_CONFIG;
    }
  }

  /** Forget the cached config — call from the file watcher on changes. */
  invalidate(): void {
    this.cached = undefined;
    this.cachedFor = undefined;
  }

  /**
   * Defensive merge. Any field the user got wrong (wrong type, unknown
   * severity) is silently dropped in favour of the default — we never
   * trust raw user input verbatim.
   */
  private mergeWithDefaults(parsed: unknown): GuardrailsConfig {
    const merged: GuardrailsConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    if (!parsed || typeof parsed !== 'object') {
      return merged;
    }
    const obj = parsed as Record<string, unknown>;

    if (obj.rules && typeof obj.rules === 'object') {
      for (const [k, v] of Object.entries(obj.rules as Record<string, unknown>)) {
        const sev = String(v) as Severity;
        if (VALID_SEVERITIES.has(sev)) {
          merged.rules[k] = sev;
        } else {
          Logger.warn(`Ignoring invalid severity '${String(v)}' for rule '${k}'.`);
        }
      }
    }

    this.applyScalar(obj, 'performance', merged.performance as unknown as Record<string, unknown>, {
      max_runtime_seconds: 'number',
      regression_threshold_pct: 'number',
      baseline_file: 'string'
    });
    this.applyScalar(obj, 'naming', merged.naming as unknown as Record<string, unknown>, {
      staging_prefix: 'string',
      mart_prefix: 'string',
      dim_prefix: 'string'
    });
    this.applyScalar(obj, 'documentation', merged.documentation as unknown as Record<string, unknown>, {
      require_model_description: 'boolean',
      require_column_descriptions: 'boolean'
    });
    this.applyScalar(obj, 'tests', merged.tests as unknown as Record<string, unknown>, {
      require_not_null_on_pk: 'boolean',
      require_unique_on_pk: 'boolean'
    });

    if (obj.structure && typeof obj.structure === 'object') {
      const s = obj.structure as Record<string, unknown>;
      if (Array.isArray(s.required_dirs)) {
        merged.structure.required_dirs = s.required_dirs.filter(
          (x): x is string => typeof x === 'string'
        );
      }
      if (Array.isArray(s.required_files)) {
        merged.structure.required_files = s.required_files.filter(
          (x): x is string => typeof x === 'string'
        );
      }
    }

    return merged;
  }

  private applyScalar(
    src: Record<string, unknown>,
    key: string,
    target: Record<string, unknown>,
    schema: Record<string, 'string' | 'number' | 'boolean'>
  ): void {
    const section = src[key];
    if (!section || typeof section !== 'object') {
      return;
    }
    for (const [field, expectedType] of Object.entries(schema)) {
      const value = (section as Record<string, unknown>)[field];
      if (value !== undefined && typeof value === expectedType) {
        // YAML FAILSAFE_SCHEMA returns everything as strings — coerce.
        target[field] = this.coerce(value, expectedType);
      } else if (typeof value === 'string') {
        // Coerce stringified scalar from FAILSAFE_SCHEMA.
        const coerced = this.coerce(value, expectedType);
        if (coerced !== undefined) {
          target[field] = coerced;
        }
      }
    }
  }

  private coerce(value: unknown, type: 'string' | 'number' | 'boolean'): unknown {
    if (type === 'string') {
      return typeof value === 'string' ? value : String(value);
    }
    if (type === 'number') {
      const n = typeof value === 'number' ? value : Number(value);
      return Number.isFinite(n) ? n : undefined;
    }
    if (type === 'boolean') {
      if (typeof value === 'boolean') {
        return value;
      }
      const s = String(value).toLowerCase();
      if (s === 'true' || s === 'yes') return true;
      if (s === 'false' || s === 'no') return false;
      return undefined;
    }
    return undefined;
  }

  /** Resolve effective severity for a rule, with `off` meaning skip. */
  getSeverity(config: GuardrailsConfig, ruleId: string, fallback: Severity): Severity {
    return config.rules[ruleId] ?? fallback;
  }
}

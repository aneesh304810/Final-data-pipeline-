import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { Finding, GuardrailsConfig, Severity } from '../utils/types';
import { Logger } from '../utils/logger';

/**
 * Cross-references SQL model files against the schema.yml that should
 * document them. Surfaces:
 *   - models with no description
 *   - models with no tests at all
 *   - PK-looking columns missing not_null / unique
 *   - columns with no description (when configured)
 */

interface SchemaModel {
  name?: string;
  description?: string;
  columns?: SchemaColumn[];
}

interface SchemaColumn {
  name?: string;
  description?: string;
  tests?: unknown[];
}

interface SchemaFile {
  models?: SchemaModel[];
}

export class DocsAndTestsChecker {
  check(workspaceRoot: string, config: GuardrailsConfig): Finding[] {
    const modelsRoot = path.join(workspaceRoot, 'models');
    if (!fs.existsSync(modelsRoot)) return [];

    // First, build a map of all schema.yml metadata.
    const schemas = this.loadSchemas(modelsRoot);
    const findings: Finding[] = [];

    // Walk every .sql model and check it against the schema map.
    walkModels(modelsRoot, (sqlPath) => {
      const modelName = path.basename(sqlPath, '.sql');
      const meta = schemas.get(modelName);
      findings.push(...this.checkModel(sqlPath, modelName, meta, config));
    });

    return findings;
  }

  private loadSchemas(modelsRoot: string): Map<string, { meta: SchemaModel; ymlPath: string }> {
    const map = new Map<string, { meta: SchemaModel; ymlPath: string }>();
    walkAll(modelsRoot, (file) => {
      if (!file.endsWith('.yml') && !file.endsWith('.yaml')) return;
      try {
        const raw = fs.readFileSync(file, 'utf8');
        const parsed = yaml.load(raw, { schema: yaml.FAILSAFE_SCHEMA }) as SchemaFile | null;
        if (!parsed?.models) return;
        for (const model of parsed.models) {
          if (model && typeof model.name === 'string') {
            map.set(model.name, { meta: model, ymlPath: file });
          }
        }
      } catch (err) {
        Logger.warn(`Could not parse schema file ${file}: ${(err as Error).message}`);
      }
    });
    return map;
  }

  private checkModel(
    sqlPath: string,
    modelName: string,
    entry: { meta: SchemaModel; ymlPath: string } | undefined,
    config: GuardrailsConfig
  ): Finding[] {
    const findings: Finding[] = [];
    const sqlUri = vscode.Uri.file(sqlPath);

    if (!entry) {
      findings.push(this.makeFinding(
        sqlUri,
        'dbt/missing-tests',
        config,
        'warning',
        `Model '${modelName}' has no schema.yml entry — no tests, no docs.`
      ));
      return findings;
    }

    // Description
    if (
      config.documentation.require_model_description &&
      (!entry.meta.description || entry.meta.description.trim() === '')
    ) {
      findings.push(this.makeFinding(
        vscode.Uri.file(entry.ymlPath),
        'dbt/missing-description',
        config,
        'warning',
        `Model '${modelName}' is missing a description.`
      ));
    }

    // Test coverage
    const columns = entry.meta.columns ?? [];
    const allTests: string[] = [];
    for (const col of columns) {
      if (Array.isArray(col.tests)) {
        for (const t of col.tests) {
          if (typeof t === 'string') allTests.push(t);
          else if (t && typeof t === 'object') allTests.push(...Object.keys(t as object));
        }
      }
    }
    if (allTests.length === 0) {
      findings.push(this.makeFinding(
        vscode.Uri.file(entry.ymlPath),
        'dbt/missing-tests',
        config,
        'warning',
        `Model '${modelName}' has no tests defined in schema.yml.`
      ));
    }

    // PK heuristic: column ending in _id or named id
    if (config.tests.require_not_null_on_pk || config.tests.require_unique_on_pk) {
      for (const col of columns) {
        if (typeof col.name !== 'string') continue;
        const lower = col.name.toLowerCase();
        const looksLikePk = lower === 'id' || lower.endsWith('_id') || lower.endsWith('_pk');
        if (!looksLikePk) continue;

        const tests = Array.isArray(col.tests) ? col.tests : [];
        const testNames = tests.flatMap((t) => {
          if (typeof t === 'string') return [t];
          if (t && typeof t === 'object') return Object.keys(t as object);
          return [];
        });

        if (config.tests.require_not_null_on_pk && !testNames.includes('not_null')) {
          findings.push(this.makeFinding(
            vscode.Uri.file(entry.ymlPath),
            'dbt/missing-tests',
            config,
            'warning',
            `Column '${col.name}' on '${modelName}' looks like a key but has no not_null test.`
          ));
        }
        if (config.tests.require_unique_on_pk && !testNames.includes('unique')) {
          findings.push(this.makeFinding(
            vscode.Uri.file(entry.ymlPath),
            'dbt/missing-tests',
            config,
            'warning',
            `Column '${col.name}' on '${modelName}' looks like a key but has no unique test.`
          ));
        }
      }
    }

    // Column descriptions (optional)
    if (config.documentation.require_column_descriptions) {
      for (const col of columns) {
        if (typeof col.name !== 'string') continue;
        if (!col.description || String(col.description).trim() === '') {
          findings.push(this.makeFinding(
            vscode.Uri.file(entry.ymlPath),
            'dbt/missing-column-docs',
            config,
            'info',
            `Column '${col.name}' on '${modelName}' has no description.`
          ));
        }
      }
    }

    return findings;
  }

  private makeFinding(
    uri: vscode.Uri,
    ruleId: string,
    config: GuardrailsConfig,
    fallback: Severity,
    message: string
  ): Finding {
    return {
      ruleId,
      message,
      severity: config.rules[ruleId] ?? fallback,
      range: new vscode.Range(0, 0, 0, 1),
      uri
    };
  }
}

function walkModels(root: string, visit: (file: string) => void): void {
  walkAll(root, (file) => {
    if (file.endsWith('.sql')) visit(file);
  });
}

function walkAll(root: string, visit: (file: string) => void): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.isFile()) {
      visit(full);
    } else if (ent.isDirectory()) {
      walkAll(full, visit);
    }
  }
}

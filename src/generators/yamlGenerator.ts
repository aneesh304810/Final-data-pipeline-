import { WizardInput } from '../wizard/types';

/**
 * Hand-rolled YAML emission rather than yaml.dump. Reasons:
 *   - We want stable key ordering (dbt convention: name, description, columns).
 *   - We want to embed comments (yaml libraries strip them).
 *   - The output shape is fixed, so a templater is overkill.
 *
 * Quoting rule: we wrap string values in double quotes only when they
 * contain colons or start with a special char. Identifiers from the
 * validator are already snake_case and safe.
 */
export function generateYaml(input: WizardInput, fullModelName: string): string {
  const lines: string[] = ['version: 2', '', 'models:'];

  lines.push(`  - name: ${fullModelName}`);
  if (input.features.generateDocs) {
    lines.push(`    description: "TODO: describe ${fullModelName} — what entity/event it represents and grain."`);
  }

  // Columns
  lines.push('    columns:');

  // Primary key
  lines.push(`      - name: ${input.primaryKey}`);
  if (input.features.generateDocs) {
    lines.push(`        description: "Primary key — uniquely identifies a row."`);
  }
  if (input.features.generateTests) {
    lines.push('        tests:');
    lines.push('          - not_null');
    lines.push('          - unique');
  }

  // Foreign keys
  for (const fk of input.foreignKeys) {
    lines.push(`      - name: ${fk.column}`);
    if (input.features.generateDocs) {
      lines.push(`        description: "Foreign key to ${fk.references}.${fk.field}."`);
    }
    if (input.features.generateTests) {
      lines.push('        tests:');
      lines.push('          - not_null');
      lines.push('          - relationships:');
      lines.push(`              to: ref('${fk.references}')`);
      lines.push(`              field: ${fk.field}`);
    }
  }

  // Incremental column gets a freshness-style recency test as a comment
  // (we can't emit dbt-utils tests without verifying the package is installed,
  // so we leave a clear instruction).
  if (input.incrementalColumn) {
    lines.push(`      - name: ${input.incrementalColumn}`);
    if (input.features.generateDocs) {
      lines.push(`        description: "Timestamp used for incremental loads."`);
    }
    if (input.features.generateTests) {
      lines.push('        tests:');
      lines.push('          - not_null');
      lines.push(
        '          # Recency check — uncomment when dbt_utils is available:'
      );
      lines.push('          # - dbt_utils.recency:');
      lines.push("          #     datepart: day");
      lines.push("          #     field: " + input.incrementalColumn);
      lines.push('          #     interval: 2');
    }
  }

  lines.push(''); // trailing newline
  return lines.join('\n');
}

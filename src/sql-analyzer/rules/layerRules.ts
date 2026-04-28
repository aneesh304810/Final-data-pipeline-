import { SqlRule, Finding } from '../../utils/types';
import { layerOfPath } from '../../utils/layers';
import { maskComments, offsetsToRange } from '../../utils/positions';

/**
 * Rules whose behavior depends on which dbt layer the file lives in.
 * Kept in a dedicated file because the existing rules/index.ts is
 * already long, and these all share the same "skip if not the right
 * layer" preamble.
 */

function find(
  ruleId: string,
  message: string,
  input: { uri: import('../../utils/types').SqlRuleInput['uri']; lineOffsets: number[]; severity: import('../../utils/types').Severity },
  start: number,
  end: number,
  fix?: { title: string; replacement: string }
): Finding {
  return {
    ruleId,
    message,
    severity: input.severity,
    range: offsetsToRange(input.lineOffsets, start, end),
    uri: input.uri,
    fix
  };
}

// --- No SELECT * inside a mart model. Stricter than the general rule.

export const noSelectStarInMart: SqlRule = {
  id: 'sql/no-select-star-in-marts',
  description: 'Marts are user-facing contracts — never select everything.',
  defaultSeverity: 'error',
  check(input) {
    if (layerOfPath(input.uri.fsPath) !== 'mart') return [];
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bselect\s+(\*)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      // Allow SELECT * inside CTEs that wrap a ref() — common pattern
      // ("source AS (SELECT * FROM {{ ref(...) }})") that the dbt-labs
      // style guide explicitly recommends. We check the next ~120 chars
      // for a ref() call — if found, this is the safe pattern.
      const lookahead = masked.slice(m.index, m.index + 200);
      if (/\{\{\s*ref\s*\(/.test(lookahead)) continue;

      const star = m.index + m[0].toLowerCase().indexOf('*');
      findings.push(
        find(this.id, 'SELECT * in a mart model — list columns explicitly.', input, star, star + 1)
      );
    }
    return findings;
  }
};

// --- Staging models must not contain joins.

export const noJoinsInStaging: SqlRule = {
  id: 'sql/no-joins-in-staging',
  description: 'Staging should be 1:1 with the source — no business joins.',
  defaultSeverity: 'warning',
  check(input) {
    if (layerOfPath(input.uri.fsPath) !== 'staging') return [];
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\b(inner|left|right|full|cross)\s+join\b|\bjoin\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(this.id, 'Joins do not belong in staging models — defer to intermediate or mart.', input, m.index, m.index + m[0].length)
      );
    }
    return findings;
  }
};

// --- Incremental models must define a unique_key + an is_incremental() filter.

export const incrementalRequiresFilter: SqlRule = {
  id: 'sql/incremental-requires-filter',
  description: "Incremental models must guard the load with {% if is_incremental() %}.",
  defaultSeverity: 'error',
  check(input) {
    // Only fires on files that declare incremental materialization.
    const isIncremental = /materialized\s*=\s*'incremental'/i.test(input.text);
    if (!isIncremental) return [];

    const findings: Finding[] = [];
    const hasFilter = /\{%\s*if\s+is_incremental\s*\(\s*\)\s*%\}/.test(input.text);
    if (!hasFilter) {
      findings.push(
        find(
          this.id,
          'Incremental model has no {% if is_incremental() %} filter — every run will scan the full source.',
          input,
          0,
          Math.min(input.text.length, 80)
        )
      );
    }

    const hasUniqueKey = /\bunique_key\s*=/.test(input.text);
    if (!hasUniqueKey) {
      findings.push(
        find(
          'sql/incremental-requires-unique-key',
          'Incremental models must declare unique_key in the config block.',
          input,
          0,
          Math.min(input.text.length, 80)
        )
      );
    }
    return findings;
  }
};

// --- Direct source → mart dependency. We catch this with a textual
//     heuristic: a mart that calls source() instead of ref().

export const directSourceInMart: SqlRule = {
  id: 'dbt/direct-source-to-mart',
  description: 'Marts must read from staging/intermediate models, not directly from sources.',
  defaultSeverity: 'error',
  check(input) {
    if (layerOfPath(input.uri.fsPath) !== 'mart') return [];
    const findings: Finding[] = [];
    const re = /\{\{\s*source\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(input.text)) !== null) {
      findings.push(
        find(this.id, "Mart references a source() directly — route through a staging model.", input, m.index, m.index + m[0].length)
      );
    }
    return findings;
  }
};

export const LAYER_AWARE_RULES: SqlRule[] = [
  noSelectStarInMart,
  noJoinsInStaging,
  incrementalRequiresFilter,
  directSourceInMart
];

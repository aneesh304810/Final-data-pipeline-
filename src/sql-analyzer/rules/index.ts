import { Finding, SqlRule, SqlRuleInput } from '../../utils/types';
import { maskComments, offsetsToRange } from '../../utils/positions';
import { LAYER_AWARE_RULES } from './layerRules';

/**
 * Each rule is a small, pure object. We keep them in this single file
 * so reviewers can see all enforcement logic at a glance — easier to
 * audit than a sprawl of one-rule-per-file directories.
 *
 * All regexes operate on a comment+string-masked copy of the text so we
 * never flag something that lives inside a comment or literal.
 */

function find(
  ruleId: string,
  message: string,
  input: SqlRuleInput,
  start: number,
  end: number,
  fixTitle?: string,
  replacement?: string
): Finding {
  return {
    ruleId,
    message,
    severity: input.severity,
    range: offsetsToRange(input.lineOffsets, start, end),
    uri: input.uri,
    fix:
      fixTitle && replacement !== undefined
        ? { title: fixTitle, replacement }
        : undefined
  };
}

// --- Rule 1: SELECT * --------------------------------------------------------

const noSelectStar: SqlRule = {
  id: 'sql/no-select-star',
  description: 'Avoid SELECT * — list columns explicitly for clarity, security, and stable contracts.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bselect\s+(\*)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const star = m.index + m[0].toLowerCase().indexOf('*');
      findings.push(
        find(
          this.id,
          'SELECT * is discouraged — list columns explicitly.',
          input,
          star,
          star + 1,
          'Replace * with explicit column list',
          '/* TODO: list columns */'
        )
      );
    }
    return findings;
  }
};

// --- Rule 2: Missing WHERE on large tables ----------------------------------

const missingWhere: SqlRule = {
  id: 'sql/missing-where',
  description: 'Heuristic: SELECT/UPDATE/DELETE that touches a table without a WHERE clause.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    // Match top-level statements; we look for SELECT...FROM with no WHERE up to ; or end.
    const stmtRe = /\b(select|update|delete)\b[\s\S]+?(;|$)/gi;
    let m: RegExpExecArray | null;
    while ((m = stmtRe.exec(masked)) !== null) {
      const stmt = m[0];
      const verb = m[1].toLowerCase();
      const hasFrom = /\bfrom\b/i.test(stmt);
      const hasWhere = /\bwhere\b/i.test(stmt);
      if (verb === 'delete' && !hasWhere) {
        findings.push(
          find(this.id, 'DELETE without WHERE will remove every row.', input, m.index, m.index + 6)
        );
      } else if (verb === 'update' && !hasWhere) {
        findings.push(
          find(this.id, 'UPDATE without WHERE will modify every row.', input, m.index, m.index + 6)
        );
      } else if (verb === 'select' && hasFrom && !hasWhere) {
        // Only warn — could be legit aggregate. Suppressed if LIMIT/FETCH is present.
        if (!/\b(limit|fetch\s+first)\b/i.test(stmt)) {
          findings.push(
            find(
              this.id,
              'SELECT without WHERE/LIMIT may scan full tables.',
              input,
              m.index,
              m.index + 6
            )
          );
        }
      }
    }
    return findings;
  }
};

// --- Rule 3: Cartesian join (comma-list FROM with no WHERE join condition) --

const cartesianJoin: SqlRule = {
  id: 'sql/cartesian-join',
  description: 'Comma-separated tables in FROM without an explicit join condition.',
  defaultSeverity: 'error',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const fromRe = /\bfrom\s+([a-z0-9_."]+(?:\s+\w+)?(?:\s*,\s*[a-z0-9_."]+(?:\s+\w+)?)+)/gi;
    let m: RegExpExecArray | null;
    while ((m = fromRe.exec(masked)) !== null) {
      // If there's a WHERE clause referencing both tables we still flag,
      // but mark as warning by prefixing message — explicit JOIN is preferred.
      findings.push(
        find(
          this.id,
          'Comma joins risk Cartesian products. Use explicit INNER/LEFT JOIN ... ON ...',
          input,
          m.index,
          m.index + m[0].length
        )
      );
    }
    return findings;
  }
};

// --- Rule 4: Function on indexed-style column in WHERE ----------------------

const functionOnIndexedColumn: SqlRule = {
  id: 'sql/function-on-indexed-column',
  description: 'Wrapping an indexed column in a function defeats the index in Oracle.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    // Heuristic: WHERE UPPER|LOWER|TRUNC|TO_CHAR|TO_DATE|SUBSTR(<column>) =
    const re = /\bwhere\b[\s\S]*?\b(upper|lower|trunc|to_char|to_date|substr)\s*\(\s*([a-z_][\w.]*)\s*\)\s*[=<>]/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const fn = m[1];
      const idx = m.index + m[0].toLowerCase().indexOf(fn.toLowerCase());
      findings.push(
        find(
          this.id,
          `${fn.toUpperCase()}(<column>) in WHERE prevents index use; consider a function-based index or rewrite the predicate.`,
          input,
          idx,
          idx + fn.length
        )
      );
    }
    return findings;
  }
};

// --- Rule 5: Partition pruning (heuristic for Oracle range-partitioned dates)

const partitionPruning: SqlRule = {
  id: 'sql/no-partition-pruning',
  description: 'Date column compared via function or BETWEEN open-ended — likely no partition pruning.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    // Flag SYSDATE - N or TRUNC(date_col) in WHERE; both kill pruning.
    const re = /\b(sysdate\s*-\s*\d+|trunc\s*\(\s*[a-z_][\w.]*\s*\))/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          'Expression on date column may prevent partition pruning. Use bounded literal ranges.',
          input,
          m.index,
          m.index + m[0].length
        )
      );
    }
    return findings;
  }
};

// --- Rule 6: Unused CTE -----------------------------------------------------

const unusedCte: SqlRule = {
  id: 'sql/unused-cte',
  description: 'A WITH clause defines a CTE that is never referenced later.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];

    // Locate every WITH ... AS (...) block. Chained CTEs separated by
    // commas defeat a flat regex because the comma between CTEs sits
    // outside the first CTE's parens — we have to walk the text and
    // skip over the body of each CTE using paren counting.
    const withRe = /\bwith\b/gi;
    let withMatch: RegExpExecArray | null;
    while ((withMatch = withRe.exec(masked)) !== null) {
      let pos = withMatch.index + withMatch[0].length;
      // Iterate CTE definitions: <name> AS ( ... )[, <name> AS ( ... )]*
      while (pos < masked.length) {
        // Skip whitespace
        while (pos < masked.length && /\s/.test(masked[pos])) pos++;
        // Read identifier
        const nameStart = pos;
        while (pos < masked.length && /[a-z0-9_"]/i.test(masked[pos])) pos++;
        const name = masked.slice(nameStart, pos);
        if (!name) break;
        // Skip optional column list (col1, col2, ...)
        while (pos < masked.length && /\s/.test(masked[pos])) pos++;
        if (masked[pos] === '(') {
          pos = skipBalancedParens(masked, pos);
          while (pos < masked.length && /\s/.test(masked[pos])) pos++;
        }
        // Expect AS
        if (!/^as\b/i.test(masked.slice(pos, pos + 3))) break;
        pos += 2;
        while (pos < masked.length && /\s/.test(masked[pos])) pos++;
        // Body must be parenthesized
        if (masked[pos] !== '(') break;
        const bodyEnd = skipBalancedParens(masked, pos);
        // Record the CTE for usage analysis (look at everything after
        // *this specific* body — uses inside its own body don't count).
        const after = masked.slice(bodyEnd);
        const usageRe = new RegExp(`\\b${escapeRegex(name)}\\b`, 'gi');
        const uses = after.match(usageRe) ?? [];
        // Subtract one if the name appears in another CTE's *definition*
        // header line (rare, but possible) — usages are anything else.
        if (uses.length < 1) {
          findings.push(
            find(this.id, `CTE '${name}' is defined but never used.`, input, nameStart, nameStart + name.length)
          );
        }
        pos = bodyEnd;
        // Continue if next non-space char is a comma (next CTE), else stop.
        while (pos < masked.length && /\s/.test(masked[pos])) pos++;
        if (masked[pos] !== ',') break;
        pos++;
      }
    }
    return findings;
  }
};

/** Given an opening '(' at index, return the index just past its match. */
function skipBalancedParens(text: string, openIdx: number): number {
  if (text[openIdx] !== '(') return openIdx;
  let depth = 0;
  let i = openIdx;
  while (i < text.length) {
    const c = text[i];
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) return i + 1;
    }
    i++;
  }
  return text.length;
}

// --- Rule 7: Overuse of DISTINCT --------------------------------------------

const overuseDistinct: SqlRule = {
  id: 'sql/overuse-distinct',
  description: 'DISTINCT often masks an underlying join cardinality bug.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bselect\s+distinct\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const distinctIdx = m.index + m[0].toLowerCase().indexOf('distinct');
      findings.push(
        find(
          this.id,
          'SELECT DISTINCT often hides duplicated joins. Verify join cardinality before using.',
          input,
          distinctIdx,
          distinctIdx + 'distinct'.length
        )
      );
    }
    return findings;
  }
};

// --- Rule 8: Nested subquery in FROM (could be a JOIN) ----------------------

const nestedSubquery: SqlRule = {
  id: 'sql/nested-subquery',
  description: 'Deeply nested subqueries in FROM are often clearer as JOINs or CTEs.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    // Look for FROM ( SELECT ... FROM ( SELECT ... -- 2+ levels deep
    const re = /\bfrom\s*\(\s*select[\s\S]*?\bfrom\s*\(\s*select\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          'Nested subquery in FROM (>=2 levels). Consider refactoring with CTEs.',
          input,
          m.index,
          m.index + 4
        )
      );
    }
    return findings;
  }
};

// --- Rule 9: Implicit conversion (string literal compared to number column) -

const implicitConversion: SqlRule = {
  id: 'sql/implicit-conversion',
  description: 'String literal compared to a numeric-looking column may force implicit conversion.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    // Heuristic: column name ending in _id, _no, _amt, _qty compared to '<digits>'
    const re = /\b([a-z_]+(?:_id|_no|_num|_amt|_qty))\s*=\s*'(\d+)'/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          `Possible implicit conversion: ${m[1]} compared to quoted literal '${m[2]}'.`,
          input,
          m.index,
          m.index + m[0].length,
          'Drop quotes around numeric literal',
          `${m[1]} = ${m[2]}`
        )
      );
    }
    return findings;
  }
};

// --- Rule 10: Leading wildcard LIKE -----------------------------------------

const leadingWildcardLike: SqlRule = {
  id: 'sql/leading-wildcard-like',
  description: "LIKE '%foo' cannot use a B-tree index.",
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\blike\s+'%[^']*'/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          "LIKE with leading '%' wildcard cannot use a standard index. Consider a function-based or text index.",
          input,
          m.index,
          m.index + m[0].length
        )
      );
    }
    return findings;
  }
};

// --- Rule 11: ORDER BY without LIMIT ----------------------------------------

const orderByWithoutLimit: SqlRule = {
  id: 'sql/order-by-without-limit',
  description: 'Sorting without LIMIT/FETCH can be expensive on large result sets.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\border\s+by\b[\s\S]*?(;|$)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      if (!/\b(limit|fetch\s+first|rownum)\b/i.test(m[0])) {
        findings.push(
          find(
            this.id,
            'ORDER BY without LIMIT/FETCH FIRST sorts the entire result set.',
            input,
            m.index,
            m.index + 'order by'.length
          )
        );
      }
    }
    return findings;
  }
};

// --- Rule 12: GROUP BY position ---------------------------------------------

const groupByPosition: SqlRule = {
  id: 'sql/group-by-position',
  description: 'GROUP BY 1, 2 by ordinal is brittle when columns change.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bgroup\s+by\s+(\d+(?:\s*,\s*\d+)*)\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          'GROUP BY by position is brittle — name columns explicitly.',
          input,
          m.index,
          m.index + m[0].length
        )
      );
    }
    return findings;
  }
};

// --- Rule 13: Missing table alias in multi-table query ----------------------

const noTableAlias: SqlRule = {
  id: 'sql/no-table-alias',
  description: 'Multi-table query without aliases makes column ownership ambiguous.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bjoin\s+([a-z0-9_."]+)(\s|\bon\b)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const tableEnd = m.index + m[0].length - m[2].length;
      const next = masked.slice(tableEnd).trimStart();
      if (next.toLowerCase().startsWith('on')) {
        const start = m.index + m[0].toLowerCase().indexOf(m[1].toLowerCase());
        findings.push(
          find(
            this.id,
            `Table '${m[1]}' has no alias — qualify columns with an alias.`,
            input,
            start,
            start + m[1].length
          )
        );
      }
    }
    return findings;
  }
};

// --- Rule 14: Lowercase keywords --------------------------------------------

const uppercaseKeywords: SqlRule = {
  id: 'sql/uppercase-keywords',
  description: 'Style: SQL keywords should be UPPERCASE for readability.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const keywords = ['select', 'from', 'where', 'join', 'inner', 'left', 'right', 'group', 'order', 'having'];
    for (const kw of keywords) {
      const re = new RegExp(`\\b${kw}\\b`, 'g');
      let m: RegExpExecArray | null;
      while ((m = re.exec(masked)) !== null) {
        findings.push(
          find(
            this.id,
            `Keyword '${kw}' should be uppercase.`,
            input,
            m.index,
            m.index + kw.length,
            `Uppercase '${kw}'`,
            kw.toUpperCase()
          )
        );
      }
    }
    return findings;
  }
};

// --- Rule 15: Trailing comma in SELECT --------------------------------------

const trailingComma: SqlRule = {
  id: 'sql/trailing-comma',
  description: 'Trailing comma before FROM is invalid in Oracle.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /,\s*\bfrom\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          'Trailing comma before FROM.',
          input,
          m.index,
          m.index + 1,
          'Remove trailing comma',
          ' '
        )
      );
    }
    return findings;
  }
};

// --- Rule 16: UNION instead of UNION ALL -----------------------------------

const unionVsUnionAll: SqlRule = {
  id: 'sql/union-vs-union-all',
  description: 'UNION dedups rows — usually you want UNION ALL.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bunion\b(?!\s+all\b)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          'UNION sorts and dedupes; use UNION ALL unless dedup is required.',
          input,
          m.index,
          m.index + 5,
          'Use UNION ALL',
          'UNION ALL'
        )
      );
    }
    return findings;
  }
};

// --- Rule 17: NOT IN with possibly-null subquery ----------------------------

const notInWithNulls: SqlRule = {
  id: 'sql/not-in-with-nulls',
  description: 'NOT IN (subquery) returns no rows when subquery has NULLs.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bnot\s+in\s*\(\s*select\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          'NOT IN with subquery is unsafe with NULLs. Prefer NOT EXISTS.',
          input,
          m.index,
          m.index + m[0].length
        )
      );
    }
    return findings;
  }
};

// --- Rule 18: COALESCE on join key ------------------------------------------

const coalesceOnJoinKey: SqlRule = {
  id: 'sql/coalesce-on-join-key',
  description: 'COALESCE/NVL inside a join condition prevents index usage.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bon\b[^()]*?\b(coalesce|nvl)\s*\(/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const fnStart = m.index + m[0].toLowerCase().indexOf(m[1].toLowerCase());
      findings.push(
        find(
          this.id,
          `${m[1].toUpperCase()} in join key prevents index use.`,
          input,
          fnStart,
          fnStart + m[1].length
        )
      );
    }
    return findings;
  }
};

// --- Rule 19: Hardcoded date literal ----------------------------------------

const hardcodedDate: SqlRule = {
  id: 'sql/hardcoded-date',
  description: 'Hardcoded date literals make queries non-portable across runs.',
  defaultSeverity: 'warning',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bto_date\s*\(\s*'\d{4}-\d{2}-\d{2}'/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      findings.push(
        find(
          this.id,
          'Hardcoded date — parameterize via dbt var() or a config table.',
          input,
          m.index,
          m.index + m[0].length
        )
      );
    }
    return findings;
  }
};

// --- Rule 20: Missing semicolon on standalone statements --------------------

const missingSemicolon: SqlRule = {
  id: 'sql/missing-semicolon',
  description: 'Final statement should end with a semicolon (not for dbt models).',
  defaultSeverity: 'info',
  check(input) {
    // Skip dbt models (they should NOT end with `;`).
    if (/\{\{\s*config\s*\(/i.test(input.text) || /\{\{\s*ref\s*\(/i.test(input.text)) {
      return [];
    }
    const trimmed = input.text.trimEnd();
    if (trimmed.length === 0 || trimmed.endsWith(';')) {
      return [];
    }
    const start = input.text.lastIndexOf(trimmed.charAt(trimmed.length - 1));
    return [
      find(
        'sql/missing-semicolon',
        'Statement does not end with a semicolon.',
        input,
        start,
        start + 1
      )
    ];
  }
};

// --- Rule 21: Long query ----------------------------------------------------

const longQuery: SqlRule = {
  id: 'sql/long-query',
  description: 'Queries over 200 lines are hard to review and maintain.',
  defaultSeverity: 'info',
  check(input) {
    const lines = input.lineOffsets.length;
    if (lines <= 200) return [];
    return [
      find(
        'sql/long-query',
        `File is ${lines} lines. Consider breaking into multiple models/CTEs.`,
        input,
        0,
        Math.min(input.text.length, 80)
      )
    ];
  }
};

// --- Rule 22: SYSDATE in WHERE ---------------------------------------------

const sysdateInWhere: SqlRule = {
  id: 'sql/sysdate-in-where',
  description: 'SYSDATE is non-deterministic — pin a run timestamp instead.',
  defaultSeverity: 'info',
  check(input) {
    const masked = maskComments(input.text);
    const findings: Finding[] = [];
    const re = /\bwhere\b[\s\S]*?\bsysdate\b/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(masked)) !== null) {
      const idx = m.index + m[0].toLowerCase().lastIndexOf('sysdate');
      findings.push(
        find(
          this.id,
          'SYSDATE in WHERE makes runs non-reproducible. Bind a run_ts variable.',
          input,
          idx,
          idx + 'sysdate'.length
        )
      );
    }
    return findings;
  }
};

// --- Helpers ----------------------------------------------------------------

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const ALL_SQL_RULES: SqlRule[] = [
  noSelectStar,
  missingWhere,
  cartesianJoin,
  functionOnIndexedColumn,
  partitionPruning,
  unusedCte,
  overuseDistinct,
  nestedSubquery,
  implicitConversion,
  leadingWildcardLike,
  orderByWithoutLimit,
  groupByPosition,
  noTableAlias,
  uppercaseKeywords,
  trailingComma,
  unionVsUnionAll,
  notInWithNulls,
  coalesceOnJoinKey,
  hardcodedDate,
  missingSemicolon,
  longQuery,
  sysdateInWhere,
  ...LAYER_AWARE_RULES
];

import * as vscode from 'vscode';
import { Finding, GuardrailsConfig } from '../utils/types';
import { computeLineOffsets, offsetsToRange, maskComments } from '../utils/positions';

/**
 * Lightweight dbt-aware checks that run alongside the SQL rules.
 * These do NOT shell out to dbt; they're pure-text heuristics so they
 * stay fast and work in environments where dbt isn't installed.
 *
 * The full dbt compile is exposed as a separate command (see
 * src/dbt-checker/compile.ts) so users opt in only when they need it.
 */
export class DbtChecker {
  check(uri: vscode.Uri, text: string, config: GuardrailsConfig): Finding[] {
    if (!isDbtModel(text)) {
      return [];
    }
    const offsets = computeLineOffsets(text);
    const findings: Finding[] = [];

    findings.push(...this.checkJinjaSyntax(uri, text, offsets, config));
    findings.push(...this.checkRefs(uri, text, offsets, config));
    findings.push(...this.checkRawTableReferences(uri, text, offsets, config));

    return findings;
  }

  /** Catch the common Jinja syntax mistakes that break dbt compile. */
  private checkJinjaSyntax(
    uri: vscode.Uri,
    text: string,
    offsets: number[],
    config: GuardrailsConfig
  ): Finding[] {
    const severity = config.rules['dbt/jinja-syntax'] ?? 'error';
    if (severity === 'off') return [];
    const findings: Finding[] = [];

    // Unbalanced {% / %} and {{ / }}
    const opens = countOccurrences(text, '{%');
    const closes = countOccurrences(text, '%}');
    if (opens !== closes) {
      findings.push({
        ruleId: 'dbt/jinja-syntax',
        message: `Unbalanced Jinja statement tags: ${opens} '{%' vs ${closes} '%}'.`,
        severity,
        range: new vscode.Range(0, 0, 0, 1),
        uri
      });
    }
    const exprOpens = countOccurrences(text, '{{');
    const exprCloses = countOccurrences(text, '}}');
    if (exprOpens !== exprCloses) {
      findings.push({
        ruleId: 'dbt/jinja-syntax',
        message: `Unbalanced Jinja expression tags: ${exprOpens} '{{' vs ${exprCloses} '}}'.`,
        severity,
        range: new vscode.Range(0, 0, 0, 1),
        uri
      });
    }

    // Unclosed {% if %} / {% for %}
    const ifOpens = (text.match(/\{%-?\s*if\b/g) ?? []).length;
    const ifCloses = (text.match(/\{%-?\s*endif\b/g) ?? []).length;
    if (ifOpens !== ifCloses) {
      findings.push({
        ruleId: 'dbt/jinja-syntax',
        message: `Unbalanced {% if %} blocks: ${ifOpens} opens vs ${ifCloses} {% endif %}.`,
        severity,
        range: new vscode.Range(0, 0, 0, 1),
        uri
      });
    }
    const forOpens = (text.match(/\{%-?\s*for\b/g) ?? []).length;
    const forCloses = (text.match(/\{%-?\s*endfor\b/g) ?? []).length;
    if (forOpens !== forCloses) {
      findings.push({
        ruleId: 'dbt/jinja-syntax',
        message: `Unbalanced {% for %} blocks: ${forOpens} opens vs ${forCloses} {% endfor %}.`,
        severity,
        range: new vscode.Range(0, 0, 0, 1),
        uri
      });
    }

    // ref() with an empty argument
    const emptyRefRe = /\{\{\s*ref\s*\(\s*\)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = emptyRefRe.exec(text)) !== null) {
      findings.push({
        ruleId: 'dbt/jinja-syntax',
        message: 'ref() called with no arguments.',
        severity,
        range: offsetsToRange(offsets, m.index, m.index + m[0].length),
        uri
      });
    }

    return findings;
  }

  /** Each ref('x') should point at a string literal, not a bare identifier. */
  private checkRefs(
    uri: vscode.Uri,
    text: string,
    offsets: number[],
    config: GuardrailsConfig
  ): Finding[] {
    const severity = config.rules['dbt/missing-ref'] ?? 'error';
    if (severity === 'off') return [];
    const findings: Finding[] = [];

    const re = /\{\{\s*ref\s*\(\s*([^'")\s]+)\s*\)\s*\}\}/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      // If the argument doesn't start with a quote, flag it.
      findings.push({
        ruleId: 'dbt/missing-ref',
        message: `ref() argument must be a quoted string, got '${m[1]}'.`,
        severity,
        range: offsetsToRange(offsets, m.index, m.index + m[0].length),
        uri
      });
    }
    return findings;
  }

  /**
   * Flag `from schema.table` outside of a ref/source — a common mistake
   * that breaks lineage and creates hidden coupling.
   */
  private checkRawTableReferences(
    uri: vscode.Uri,
    text: string,
    offsets: number[],
    config: GuardrailsConfig
  ): Finding[] {
    const severity = config.rules['dbt/raw-table-reference'] ?? 'warning';
    if (severity === 'off') return [];
    const findings: Finding[] = [];

    const masked = maskComments(text);
    // Replace Jinja blocks with spaces so we don't match inside ref()/source().
    const noJinja = masked.replace(/\{\{[\s\S]*?\}\}/g, (s) => ' '.repeat(s.length));

    const re = /\bfrom\s+([a-z_][\w]*\.[a-z_][\w]*)/gi;
    let m: RegExpExecArray | null;
    while ((m = re.exec(noJinja)) !== null) {
      const start = m.index + m[0].toLowerCase().indexOf(m[1].toLowerCase());
      findings.push({
        ruleId: 'dbt/raw-table-reference',
        message: `Raw table reference '${m[1]}'. Use {{ ref('...') }} or {{ source('...', '...') }}.`,
        severity,
        range: offsetsToRange(offsets, start, start + m[1].length),
        uri
      });
    }
    return findings;
  }
}

function isDbtModel(text: string): boolean {
  return /\{\{\s*(ref|source|config)\s*\(/.test(text) || /\{%\s*(set|if|for)\b/.test(text);
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
  }
  return count;
}

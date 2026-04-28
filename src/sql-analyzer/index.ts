import * as vscode from 'vscode';
import { Finding, GuardrailsConfig, SqlRule, SqlRuleInput } from '../utils/types';
import { computeLineOffsets } from '../utils/positions';
import { Logger } from '../utils/logger';
import { ALL_SQL_RULES } from './rules';

/**
 * Runs every registered SQL rule against a file. Each rule is a pure
 * function — no shared state — so adding rules is just appending to
 * ALL_SQL_RULES in src/sql-analyzer/rules/index.ts.
 */
export class SqlAnalyzer {
  /** Defensive size cap; very large generated files are skipped. */
  private maxBytes: number;

  constructor(maxFileSizeKB: number) {
    this.maxBytes = Math.max(1, maxFileSizeKB) * 1024;
  }

  setMaxFileSizeKB(kb: number): void {
    this.maxBytes = Math.max(1, kb) * 1024;
  }

  analyze(uri: vscode.Uri, text: string, config: GuardrailsConfig): Finding[] {
    if (Buffer.byteLength(text, 'utf8') > this.maxBytes) {
      Logger.warn(`Skipping ${uri.fsPath}: exceeds max file size.`);
      return [];
    }

    const lineOffsets = computeLineOffsets(text);
    const findings: Finding[] = [];

    for (const rule of ALL_SQL_RULES) {
      const severity = config.rules[rule.id] ?? rule.defaultSeverity;
      if (severity === 'off') {
        continue;
      }
      const input: SqlRuleInput = { uri, text, severity, lineOffsets };
      try {
        findings.push(...rule.check(input));
      } catch (err) {
        // A buggy rule must never take down the whole scan.
        Logger.error(`Rule ${rule.id} threw — skipping for this file.`, err);
      }
    }

    return findings;
  }

  /** Used by the dashboard / "rules" listing. */
  getAllRuleIds(): SqlRule[] {
    return [...ALL_SQL_RULES];
  }
}

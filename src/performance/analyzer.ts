import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { Finding, GuardrailsConfig } from '../utils/types';
import { Logger } from '../utils/logger';

/**
 * Performance analysis is split in two:
 *
 *   1. Static heuristics on the SQL itself (always available).
 *   2. Optional Oracle EXPLAIN PLAN parsing — the user pastes the
 *      output of `EXPLAIN PLAN FOR ...; SELECT * FROM TABLE(...)`.
 *
 * We never connect to a live database — that would put credentials and
 * outbound network into an editor extension. The pluggable design lets
 * a downstream team add a "Run plan against Oracle" command later
 * without changing this module.
 */

export interface PerformanceReport {
  passed: boolean;
  findings: Finding[];
  estimatedRuntimeSeconds?: number;
  details: string[];
}

export class PerformanceAnalyzer {
  /** Top-level entry: heuristic-only analysis of the active SQL document. */
  analyzeStatic(_uri: vscode.Uri, sql: string): PerformanceReport {
    const findings: Finding[] = [];
    const details: string[] = [];

    // Full table scan signal: SELECT with no WHERE.
    if (!/\bwhere\b/i.test(sql) && /\bfrom\b/i.test(sql)) {
      details.push('No WHERE clause — likely full table scan.');
    }

    // Cartesian risk — multiple FROM tables comma separated.
    if (/\bfrom\s+[^()]+,\s*[^()]+\bwhere\b/i.test(sql)) {
      details.push('Multiple comma-joined tables detected — review join condition.');
    }

    // Function-on-column.
    if (/\b(upper|lower|trunc|to_char|to_date|substr)\s*\([a-z_][\w.]*\)/i.test(sql)) {
      details.push('Function applied to column — index likely bypassed.');
    }

    // Sub-query in SELECT (correlated risk).
    if (/\bselect\b[\s\S]*?\(\s*select\b/i.test(sql)) {
      details.push('Correlated subquery in SELECT list — can be very slow on large rowsets.');
    }

    // Heuristic runtime: 5s baseline + 5s per concern.
    const runtime = 5 + details.length * 5;

    return {
      passed: details.length === 0,
      findings,
      estimatedRuntimeSeconds: runtime,
      details
    };
  }

  /** Parse a pasted Oracle plan and surface the worst offenders. */
  analyzeExplainPlan(planText: string): PerformanceReport {
    const details: string[] = [];
    const findings: Finding[] = [];

    if (/TABLE ACCESS\s+FULL/i.test(planText)) {
      details.push('Plan contains TABLE ACCESS FULL — full table scan.');
    }
    if (/INDEX\s+FULL\s+SCAN/i.test(planText)) {
      details.push('Plan contains INDEX FULL SCAN — every index entry read.');
    }
    if (/MERGE\s+JOIN\s+CARTESIAN/i.test(planText)) {
      details.push('Plan contains MERGE JOIN CARTESIAN — Cartesian join detected.');
    }
    if (/NESTED LOOPS/i.test(planText) && /Rows\s*=\s*(\d+)/i.test(planText)) {
      const m = /Rows\s*=\s*(\d+)/i.exec(planText);
      if (m && Number(m[1]) > 100_000) {
        details.push(`Nested loop with ~${m[1]} rows on the driving side — consider a hash join.`);
      }
    }

    return {
      passed: details.length === 0,
      findings,
      details
    };
  }

  /**
   * Compare current estimate against a baseline (JSON file).
   * Returns a Finding when regression > threshold; otherwise pass.
   */
  performanceGate(
    workspaceRoot: string,
    modelName: string,
    estimatedRuntimeSec: number,
    config: GuardrailsConfig
  ): Finding[] {
    const baselinePath = path.resolve(workspaceRoot, config.performance.baseline_file);
    if (!fs.existsSync(baselinePath)) {
      return [];
    }
    let baseline: Record<string, number>;
    try {
      baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
    } catch (err) {
      Logger.warn(`Could not parse baseline ${baselinePath}: ${(err as Error).message}`);
      return [];
    }
    const prior = baseline[modelName];
    if (typeof prior !== 'number' || prior <= 0) {
      return [];
    }
    const pctIncrease = ((estimatedRuntimeSec - prior) / prior) * 100;
    if (pctIncrease > config.performance.regression_threshold_pct) {
      return [
        {
          ruleId: 'performance/regression',
          message: `Model '${modelName}' runtime estimate is ${pctIncrease.toFixed(1)}% slower than baseline (${prior}s -> ${estimatedRuntimeSec}s).`,
          severity: 'warning',
          range: new vscode.Range(0, 0, 0, 1),
          uri: vscode.Uri.file(workspaceRoot)
        }
      ];
    }
    return [];
  }
}

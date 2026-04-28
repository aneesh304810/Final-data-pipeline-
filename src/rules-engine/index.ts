import * as vscode from 'vscode';
import * as path from 'path';
import { GuardrailsConfig, Finding } from '../utils/types';
import { ConfigLoader } from '../config-loader';
import { SqlAnalyzer } from '../sql-analyzer';
import { DbtChecker } from '../dbt-checker';
import { StructureValidator } from '../dbt-checker/structure';
import { DocsAndTestsChecker } from '../docs-checker';
import { DagValidator } from '../dbt-checker/dag';
import { DiagnosticsManager } from '../diagnostics/manager';
import { GuardrailsCodeActions } from '../diagnostics/codeActions';
import { Logger } from '../utils/logger';

/**
 * The RulesEngine is the only object commands talk to. Everything else
 * is internal and can be refactored without touching extension.ts.
 */
export class RulesEngine {
  private readonly sqlAnalyzer: SqlAnalyzer;
  private readonly dbtChecker = new DbtChecker();
  private readonly structureValidator = new StructureValidator();
  private readonly docsChecker = new DocsAndTestsChecker();
  private readonly dagValidator = new DagValidator();

  constructor(
    private readonly configLoader: ConfigLoader,
    private readonly diagnostics: DiagnosticsManager,
    private readonly codeActions: GuardrailsCodeActions
  ) {
    const settings = vscode.workspace.getConfiguration('pipelineGuardrails');
    const maxKB = settings.get<number>('maxFileSizeKB') ?? 512;
    this.sqlAnalyzer = new SqlAnalyzer(maxKB);
  }

  /** Re-read settings after a configuration change. */
  applySettings(): void {
    const settings = vscode.workspace.getConfiguration('pipelineGuardrails');
    const maxKB = settings.get<number>('maxFileSizeKB') ?? 512;
    this.sqlAnalyzer.setMaxFileSizeKB(maxKB);
  }

  /** Scan a single document — used on save and on explicit command. */
  scanDocument(doc: vscode.TextDocument): void {
    if (!isAnalyzable(doc)) {
      return;
    }
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    if (!folder) return;
    const config = this.configLoader.load(folder.uri.fsPath);

    const findings: Finding[] = [];
    const text = doc.getText();

    findings.push(...this.sqlAnalyzer.analyze(doc.uri, text, config));
    findings.push(...this.dbtChecker.check(doc.uri, text, config));

    this.applyFindings(doc.uri, findings);
  }

  /** Full project scan — used on activation and via command. */
  async scanWorkspace(): Promise<{ errors: number; warnings: number; infos: number }> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      Logger.warn('No workspace folder.');
      return { errors: 0, warnings: 0, infos: 0 };
    }
    const root = folder.uri.fsPath;
    const config = this.configLoader.load(root);

    // Reset everything before a full rescan.
    this.diagnostics.clear();
    this.codeActions.clearFor(folder.uri);

    // 1. Per-file SQL + dbt heuristics.
    const sqlFiles = await vscode.workspace.findFiles(
      '**/*.{sql,yml,yaml}',
      '**/{node_modules,target,dbt_packages,logs,.venv}/**',
      5000
    );
    const totals = { errors: 0, warnings: 0, infos: 0 };

    for (const uri of sqlFiles) {
      try {
        const doc = await vscode.workspace.openTextDocument(uri);
        if (!isAnalyzable(doc)) continue;
        const text = doc.getText();
        const findings: Finding[] = [];
        findings.push(...this.sqlAnalyzer.analyze(uri, text, config));
        findings.push(...this.dbtChecker.check(uri, text, config));
        this.applyFindings(uri, findings);
        this.tally(totals, findings);
      } catch (err) {
        Logger.error(`Failed to scan ${uri.fsPath}.`, err);
      }
    }

    // 2. Project-level checks (structure, docs, tests, DAG).
    const structureFindings = this.structureValidator.validate(root, config);
    const docsFindings = this.docsChecker.check(root, config);
    const dagFindings = this.dagValidator.validate(root, config);
    const projectFindings = [...structureFindings, ...docsFindings, ...dagFindings];

    // Group by URI and apply.
    const byUri = new Map<string, Finding[]>();
    for (const f of projectFindings) {
      const arr = byUri.get(f.uri.toString()) ?? [];
      arr.push(f);
      byUri.set(f.uri.toString(), arr);
    }
    for (const [uriStr, group] of byUri) {
      this.diagnostics.merge(vscode.Uri.parse(uriStr), group);
    }
    this.tally(totals, projectFindings);

    Logger.info(
      `Scan complete: ${totals.errors} errors, ${totals.warnings} warnings, ${totals.infos} infos across ${sqlFiles.length} files.`
    );
    return totals;
  }

  /** Convenience: list every rule currently registered. */
  listRules(): { id: string; description: string; severity: string }[] {
    const folder = vscode.workspace.workspaceFolders?.[0];
    const config: GuardrailsConfig | undefined = folder
      ? this.configLoader.load(folder.uri.fsPath)
      : undefined;
    return this.sqlAnalyzer.getAllRuleIds().map((r) => ({
      id: r.id,
      description: r.description,
      severity: config?.rules[r.id] ?? r.defaultSeverity
    }));
  }

  private applyFindings(uri: vscode.Uri, findings: Finding[]): void {
    this.codeActions.clearFor(uri);
    this.diagnostics.set(uri, findings);
    for (const f of findings) {
      if (f.fix) {
        this.codeActions.registerFix(uri, f.range, f.ruleId, f.fix.title, f.fix.replacement);
      }
    }
  }

  private tally(
    totals: { errors: number; warnings: number; infos: number },
    findings: Finding[]
  ): void {
    for (const f of findings) {
      if (f.severity === 'error') totals.errors++;
      else if (f.severity === 'warning') totals.warnings++;
      else if (f.severity === 'info') totals.infos++;
    }
  }
}

function isAnalyzable(doc: vscode.TextDocument): boolean {
  if (doc.uri.scheme !== 'file') return false;
  // Skip dbt build output, packages, and generated artifacts.
  const p = doc.uri.fsPath;
  if (
    p.includes(`${path.sep}target${path.sep}`) ||
    p.includes(`${path.sep}dbt_packages${path.sep}`) ||
    p.includes(`${path.sep}node_modules${path.sep}`)
  ) {
    return false;
  }
  return doc.languageId === 'sql' || doc.languageId === 'jinja-sql' || doc.languageId === 'yaml';
}

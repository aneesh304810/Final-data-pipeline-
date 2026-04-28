import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ConfigLoader, DEFAULT_CONFIG } from './config-loader';
import { DiagnosticsManager } from './diagnostics/manager';
import { GuardrailsCodeActions } from './diagnostics/codeActions';
import { RulesEngine } from './rules-engine';
import { DbtCompileRunner } from './dbt-checker/compile';
import { PerformanceAnalyzer } from './performance/analyzer';
import { DashboardPanel } from './dashboard/panel';
import { WizardPanel } from './wizard/panel';
import { Logger } from './utils/logger';

let statusBar: vscode.StatusBarItem | undefined;
let engine: RulesEngine | undefined;

export function activate(context: vscode.ExtensionContext): void {
  Logger.init(context);
  Logger.info('Pipeline Guardrails activating.');

  const configLoader = new ConfigLoader();
  const diagnostics = new DiagnosticsManager(context);
  const codeActions = new GuardrailsCodeActions();
  engine = new RulesEngine(configLoader, diagnostics, codeActions);
  const compileRunner = new DbtCompileRunner();
  const perfAnalyzer = new PerformanceAnalyzer();

  // Status bar — Pass/Fail indicator.
  statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBar.command = 'pipelineGuardrails.openDashboard';
  statusBar.text = '$(shield) Guardrails';
  statusBar.tooltip = 'Open the Pipeline Guardrails dashboard';
  statusBar.show();
  context.subscriptions.push(statusBar);

  // Code Actions provider.
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      [{ language: 'sql' }, { language: 'jinja-sql' }, { language: 'yaml' }],
      codeActions,
      { providedCodeActionKinds: GuardrailsCodeActions.providedCodeActionKinds }
    )
  );

  // Commands.
  context.subscriptions.push(
    vscode.commands.registerCommand('pipelineGuardrails.scanWorkspace', async () => {
      const result = await engine!.scanWorkspace();
      updateStatusBar(result);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pipelineGuardrails.scanCurrentFile', () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) {
        vscode.window.showWarningMessage('Pipeline Guardrails: no active editor.');
        return;
      }
      engine!.scanDocument(editor.document);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pipelineGuardrails.dbtCompileCheck', async () => {
      const settings = vscode.workspace.getConfiguration('pipelineGuardrails');
      const exe = settings.get<string>('dbtExecutable') ?? 'dbt';
      await compileRunner.runAndReport(exe);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pipelineGuardrails.analyzePerformance', async () => {
      await runPerformanceAnalysis(perfAnalyzer);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pipelineGuardrails.openDashboard', () => {
      DashboardPanel.showOrCreate(context, diagnostics);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pipelineGuardrails.createDbtModel', () => {
      WizardPanel.showOrCreate(context);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('pipelineGuardrails.generateConfig', async () => {
      await generateDefaultConfig();
    })
  );

  // File-save analyzer.
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      const settings = vscode.workspace.getConfiguration('pipelineGuardrails');
      if (settings.get<boolean>('runOnSave', true)) {
        engine!.scanDocument(doc);
      }
    })
  );

  // Reload config on YAML change.
  const watcher = vscode.workspace.createFileSystemWatcher('**/.pipeline-guardrails.yml');
  watcher.onDidChange(() => configLoader.invalidate());
  watcher.onDidCreate(() => configLoader.invalidate());
  watcher.onDidDelete(() => configLoader.invalidate());
  context.subscriptions.push(watcher);

  // Apply settings changes (e.g. maxFileSizeKB).
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((evt) => {
      if (evt.affectsConfiguration('pipelineGuardrails')) {
        engine!.applySettings();
      }
    })
  );

  // First scan on activation (deferred so it doesn't block UI).
  setTimeout(async () => {
    if (vscode.workspace.workspaceFolders?.length) {
      const result = await engine!.scanWorkspace();
      updateStatusBar(result);
    }
  }, 1500);
}

export function deactivate(): void {
  Logger.info('Pipeline Guardrails deactivating.');
  statusBar?.dispose();
}

function updateStatusBar(totals: { errors: number; warnings: number; infos: number }): void {
  if (!statusBar) return;
  if (totals.errors > 0) {
    statusBar.text = `$(error) Guardrails: ${totals.errors}E ${totals.warnings}W`;
    statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    statusBar.tooltip = `${totals.errors} errors, ${totals.warnings} warnings, ${totals.infos} infos. Click for dashboard.`;
  } else if (totals.warnings > 0) {
    statusBar.text = `$(warning) Guardrails: ${totals.warnings}W`;
    statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    statusBar.tooltip = `${totals.warnings} warnings, ${totals.infos} infos. Click for dashboard.`;
  } else {
    statusBar.text = '$(pass) Guardrails: pass';
    statusBar.backgroundColor = undefined;
    statusBar.tooltip = 'No issues found. Click for dashboard.';
  }
}

async function runPerformanceAnalysis(perf: PerformanceAnalyzer): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const choice = await vscode.window.showQuickPick(
    [
      { label: 'Analyze active SQL file (static)', value: 'static' },
      { label: 'Paste an EXPLAIN PLAN', value: 'plan' }
    ],
    { placeHolder: 'How would you like to analyze performance?' }
  );
  if (!choice) return;

  if (choice.value === 'static') {
    if (!editor) {
      vscode.window.showWarningMessage('Open a SQL file first.');
      return;
    }
    const report = perf.analyzeStatic(editor.document.uri, editor.document.getText());
    showPerformanceReport(report);
  } else {
    const planText = await vscode.window.showInputBox({
      prompt: 'Paste the EXPLAIN PLAN output (one line OK).',
      ignoreFocusOut: true
    });
    if (!planText) return;
    const report = perf.analyzeExplainPlan(planText);
    showPerformanceReport(report);
  }
}

function showPerformanceReport(report: { passed: boolean; details: string[]; estimatedRuntimeSeconds?: number }): void {
  const lines = [
    `Result: ${report.passed ? 'PASS' : 'FAIL'}`,
    report.estimatedRuntimeSeconds !== undefined
      ? `Estimated runtime: ~${report.estimatedRuntimeSeconds}s`
      : '',
    '',
    ...report.details.map((d) => `• ${d}`)
  ].filter(Boolean);
  vscode.window.showInformationMessage(lines.join('\n'), { modal: true });
}

async function generateDefaultConfig(): Promise<void> {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    vscode.window.showErrorMessage('Open a workspace first.');
    return;
  }
  const target = path.join(folder.uri.fsPath, '.pipeline-guardrails.yml');
  if (fs.existsSync(target)) {
    const overwrite = await vscode.window.showWarningMessage(
      `${path.basename(target)} already exists. Overwrite?`,
      { modal: true },
      'Overwrite'
    );
    if (overwrite !== 'Overwrite') return;
  }
  const yamlText = renderDefaultConfigYaml();
  fs.writeFileSync(target, yamlText, 'utf8');
  const doc = await vscode.workspace.openTextDocument(target);
  await vscode.window.showTextDocument(doc);
  vscode.window.showInformationMessage('Default config written to .pipeline-guardrails.yml.');
}

function renderDefaultConfigYaml(): string {
  // Hand-rolled YAML rather than yaml.dump so we can include comments and
  // a stable, human-friendly ordering.
  const ruleLines = Object.entries(DEFAULT_CONFIG.rules)
    .map(([id, sev]) => `  ${id}: ${sev}`)
    .join('\n');
  return `# Data Pipeline Guardrails configuration
# Severities: error | warning | info | off
# Generated defaults — tighten over time.

rules:
${ruleLines}

performance:
  max_runtime_seconds: ${DEFAULT_CONFIG.performance.max_runtime_seconds}
  regression_threshold_pct: ${DEFAULT_CONFIG.performance.regression_threshold_pct}
  baseline_file: "${DEFAULT_CONFIG.performance.baseline_file}"

naming:
  staging_prefix: "${DEFAULT_CONFIG.naming.staging_prefix}"
  mart_prefix: "${DEFAULT_CONFIG.naming.mart_prefix}"
  dim_prefix: "${DEFAULT_CONFIG.naming.dim_prefix}"

structure:
  required_dirs:
${DEFAULT_CONFIG.structure.required_dirs.map((d) => `    - "${d}"`).join('\n')}
  required_files:
${DEFAULT_CONFIG.structure.required_files.map((f) => `    - "${f}"`).join('\n')}

documentation:
  require_model_description: ${DEFAULT_CONFIG.documentation.require_model_description}
  require_column_descriptions: ${DEFAULT_CONFIG.documentation.require_column_descriptions}

tests:
  require_not_null_on_pk: ${DEFAULT_CONFIG.tests.require_not_null_on_pk}
  require_unique_on_pk: ${DEFAULT_CONFIG.tests.require_unique_on_pk}
`;
}

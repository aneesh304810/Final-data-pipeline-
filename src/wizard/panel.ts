import * as vscode from 'vscode';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { renderWizardHtml } from './html';
import { validateWizardInput } from './validator';
import { buildFiles, writeGeneratedFiles } from '../generators/fileWriter';
import { Logger } from '../utils/logger';

/**
 * Owns the wizard webview lifecycle. Singleton — multiple "Create dbt
 * Model" invocations focus the existing panel rather than spawn copies.
 */
export class WizardPanel {
  static readonly viewType = 'pipelineGuardrails.wizard';
  private static instance: WizardPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  static showOrCreate(_context: vscode.ExtensionContext): void {
    if (WizardPanel.instance) {
      WizardPanel.instance.panel.reveal(vscode.ViewColumn.Active);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      WizardPanel.viewType,
      'Create dbt Model',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        // No localResourceRoots needed because we use no external assets.
        retainContextWhenHidden: false
      }
    );
    WizardPanel.instance = new WizardPanel(panel);
  }

  private constructor(panel: vscode.WebviewPanel) {
    this.panel = panel;
    const nonce = crypto.randomBytes(16).toString('hex');
    this.panel.webview.html = renderWizardHtml(nonce);
    this.panel.onDidDispose(() => this.dispose(), undefined, this.disposables);
    this.panel.webview.onDidReceiveMessage(
      (msg) => this.handleMessage(msg),
      undefined,
      this.disposables
    );
  }

  private async handleMessage(message: unknown): Promise<void> {
    if (!message || typeof message !== 'object') return;
    const m = message as { type?: string; payload?: unknown };

    if (m.type === 'cancel') {
      this.panel.dispose();
      return;
    }
    if (m.type !== 'generate') {
      // Ignore anything we don't recognize. Defensive.
      Logger.warn(`Wizard received unknown message type: ${String(m.type)}`);
      return;
    }

    const validation = validateWizardInput(m.payload);
    if (!validation.ok) {
      // Bounce errors back into the webview UI.
      this.panel.webview.postMessage({ type: 'validationFailed', errors: validation.errors });
      return;
    }

    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      vscode.window.showErrorMessage('Pipeline Guardrails: open a workspace before creating a model.');
      return;
    }

    let generated;
    try {
      generated = buildFiles(validation.value, folder.uri.fsPath);
    } catch (err) {
      vscode.window.showErrorMessage(
        `Pipeline Guardrails: ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }

    // Overwrite confirmation.
    let overwrite = false;
    if (fs.existsSync(generated.sqlPath) || fs.existsSync(generated.ymlPath)) {
      const choice = await vscode.window.showWarningMessage(
        `${generated.fullModelName} already exists. Overwrite both .sql and .yml?`,
        { modal: true },
        'Overwrite'
      );
      if (choice !== 'Overwrite') return;
      overwrite = true;
    }

    try {
      writeGeneratedFiles(generated, { overwrite });
    } catch (err) {
      vscode.window.showErrorMessage(
        `Pipeline Guardrails: failed to write files — ${err instanceof Error ? err.message : String(err)}`
      );
      return;
    }

    Logger.info(`Wizard generated ${generated.fullModelName} at ${generated.sqlPath}`);
    vscode.window.showInformationMessage(
      `Created ${generated.fullModelName} (.sql + .yml).`
    );

    // Open the SQL file so the user can immediately continue editing.
    const doc = await vscode.workspace.openTextDocument(generated.sqlPath);
    await vscode.window.showTextDocument(doc);

    // Wizard's job is done — close it.
    this.panel.dispose();
  }

  private dispose(): void {
    WizardPanel.instance = undefined;
    while (this.disposables.length) {
      const d = this.disposables.pop();
      d?.dispose();
    }
  }
}

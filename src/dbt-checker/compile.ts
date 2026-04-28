import * as vscode from 'vscode';
import * as path from 'path';
import { execFile, ExecFileOptions } from 'child_process';
import { Logger } from '../utils/logger';

/**
 * Wraps `dbt compile`. We use execFile (not exec) so the command path
 * and arguments are passed positionally — a malicious model file name
 * cannot inject extra shell tokens.
 *
 * The function returns parsed lines from stdout/stderr; the caller
 * decides whether to surface them as diagnostics or a notification.
 */
export interface DbtCompileResult {
  ok: boolean;
  output: string;
  errors: { file?: string; line?: number; message: string }[];
}

export class DbtCompileRunner {
  async run(workspaceRoot: string, executable: string, target?: string): Promise<DbtCompileResult> {
    const args = ['compile'];
    if (target) {
      args.push('--select', target);
    }
    const options: ExecFileOptions = {
      cwd: workspaceRoot,
      // 30s default; dbt projects of any real size exceed Node's default.
      timeout: 60_000,
      maxBuffer: 10 * 1024 * 1024,
      env: { ...process.env }
    };

    Logger.info(`Running: ${executable} ${args.join(' ')}`);
    return new Promise((resolve) => {
      execFile(executable, args, options, (err, stdout, stderr) => {
        const output = `${stdout}\n${stderr}`.trim();
        if (err) {
          Logger.warn(`dbt compile exited with error: ${err.message}`);
        }
        const errors = this.parseErrors(output, workspaceRoot);
        resolve({
          ok: !err,
          output,
          errors
        });
      });
    });
  }

  /**
   * Parse a few common dbt error patterns. We deliberately keep this
   * conservative — better to surface the raw output than fabricate the
   * wrong line number.
   */
  private parseErrors(output: string, workspaceRoot: string): DbtCompileResult['errors'] {
    const errors: DbtCompileResult['errors'] = [];
    // Patterns like: "Compilation Error in model my_model (models/staging/stg_x.sql)"
    const compErr = /Compilation Error.*?\(([^)]+\.sql)\)/g;
    let m: RegExpExecArray | null;
    while ((m = compErr.exec(output)) !== null) {
      errors.push({
        file: path.resolve(workspaceRoot, m[1]),
        message: 'dbt Compilation Error — see Output panel for details.'
      });
    }
    // "line N" hints
    const lineErr = /at line (\d+)/g;
    while ((m = lineErr.exec(output)) !== null) {
      const last = errors[errors.length - 1];
      if (last && last.line === undefined) {
        last.line = Number(m[1]);
      }
    }
    return errors;
  }

  /** Pop a notification with the result. Wired into the command. */
  async runAndReport(executable: string): Promise<void> {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (!folder) {
      vscode.window.showErrorMessage('Pipeline Guardrails: open a workspace before running dbt compile.');
      return;
    }
    const result = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: 'Running dbt compile…' },
      () => this.run(folder.uri.fsPath, executable)
    );
    if (result.ok) {
      vscode.window.showInformationMessage('dbt compile succeeded.');
    } else {
      vscode.window.showErrorMessage(
        `dbt compile failed (${result.errors.length} issue${result.errors.length === 1 ? '' : 's'}). Open the Output panel to investigate.`
      );
    }
  }
}

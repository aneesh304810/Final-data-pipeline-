import * as vscode from 'vscode';

/**
 * A thin wrapper around an OutputChannel so every module logs in
 * a consistent format. We deliberately avoid console.log so support
 * can ask users to share the "Pipeline Guardrails" output verbatim.
 */
export class Logger {
  private static channel: vscode.OutputChannel | undefined;

  static init(context: vscode.ExtensionContext): void {
    if (!this.channel) {
      this.channel = vscode.window.createOutputChannel('Pipeline Guardrails');
      context.subscriptions.push(this.channel);
    }
  }

  static info(message: string): void {
    this.write('INFO', message);
  }

  static warn(message: string): void {
    this.write('WARN', message);
  }

  static error(message: string, err?: unknown): void {
    const detail = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err ?? '');
    this.write('ERROR', `${message}${detail ? ` :: ${detail}` : ''}`);
  }

  private static write(level: string, message: string): void {
    if (!this.channel) {
      return;
    }
    const ts = new Date().toISOString();
    this.channel.appendLine(`[${ts}] [${level}] ${message}`);
  }
}

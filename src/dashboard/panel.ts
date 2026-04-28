import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { DiagnosticsManager } from '../diagnostics/manager';
import { Finding } from '../utils/types';

/**
 * Sidebar-equivalent dashboard. Shipped as a Webview panel because that's
 * the only API that gives us rich layout while keeping the content
 * sandboxed.
 *
 * Security:
 *   - Content-Security-Policy locks scripts to a one-shot nonce.
 *   - No remote URLs; only local resources.
 *   - The HTML is built server-side with HTML-escaped finding data —
 *     finding messages never reach the DOM as raw HTML.
 */
export class DashboardPanel {
  static readonly viewType = 'pipelineGuardrails.dashboard';
  private static instance: DashboardPanel | undefined;

  private readonly panel: vscode.WebviewPanel;
  private disposables: vscode.Disposable[] = [];

  static showOrCreate(context: vscode.ExtensionContext, manager: DiagnosticsManager): void {
    if (DashboardPanel.instance) {
      DashboardPanel.instance.panel.reveal(vscode.ViewColumn.Beside);
      DashboardPanel.instance.refresh(manager);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      DashboardPanel.viewType,
      'Pipeline Guardrails',
      vscode.ViewColumn.Beside,
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, 'resources')],
        retainContextWhenHidden: false
      }
    );
    DashboardPanel.instance = new DashboardPanel(panel, manager);
  }

  private constructor(panel: vscode.WebviewPanel, manager: DiagnosticsManager) {
    this.panel = panel;
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
    this.refresh(manager);
  }

  refresh(manager: DiagnosticsManager): void {
    const all = manager.getAllFindings();
    const summary = this.buildSummary(all);
    this.panel.webview.html = this.renderHtml(summary);
  }

  private buildSummary(all: ReadonlyMap<string, Finding[]>): DashboardSummary {
    let errors = 0;
    let warnings = 0;
    let infos = 0;
    const byRule = new Map<string, number>();
    const byFile = new Map<string, { errors: number; warnings: number; infos: number }>();

    for (const [uriStr, findings] of all) {
      const fileBucket = { errors: 0, warnings: 0, infos: 0 };
      for (const f of findings) {
        if (f.severity === 'error') {
          errors++;
          fileBucket.errors++;
        } else if (f.severity === 'warning') {
          warnings++;
          fileBucket.warnings++;
        } else if (f.severity === 'info') {
          infos++;
          fileBucket.infos++;
        }
        byRule.set(f.ruleId, (byRule.get(f.ruleId) ?? 0) + 1);
      }
      byFile.set(uriStr, fileBucket);
    }
    return { errors, warnings, infos, byRule, byFile };
  }

  private renderHtml(summary: DashboardSummary): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    const csp = [
      "default-src 'none'",
      `style-src 'unsafe-inline'`,
      `script-src 'nonce-${nonce}'`,
      "img-src data:"
    ].join('; ');

    const ruleRows = [...summary.byRule.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([rule, count]) => `<tr><td>${esc(rule)}</td><td class="num">${count}</td></tr>`)
      .join('');

    const fileRows = [...summary.byFile.entries()]
      .filter(([, c]) => c.errors + c.warnings + c.infos > 0)
      .sort((a, b) => b[1].errors + b[1].warnings - (a[1].errors + a[1].warnings))
      .slice(0, 50)
      .map(([uri, c]) => {
        const short = esc(uri.replace(/^file:\/\//, '').split('/').slice(-3).join('/'));
        return `<tr><td>${short}</td><td class="num err">${c.errors}</td><td class="num warn">${c.warnings}</td><td class="num info">${c.infos}</td></tr>`;
      })
      .join('');

    const passFail = summary.errors === 0 ? 'PASS' : 'FAIL';
    const passClass = summary.errors === 0 ? 'pass' : 'fail';

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <title>Pipeline Guardrails</title>
  <style>
    :root { color-scheme: light dark; }
    body { font-family: var(--vscode-font-family); padding: 1rem 1.5rem; line-height: 1.5; }
    h1 { font-size: 1.4rem; margin: 0 0 0.5rem; }
    .status { font-size: 1.2rem; font-weight: 600; padding: 0.25rem 0.75rem; border-radius: 4px; display: inline-block; }
    .status.pass { background: #1e6f3e; color: #fff; }
    .status.fail { background: #b03028; color: #fff; }
    .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; margin: 1rem 0 1.5rem; }
    .card { padding: 0.75rem 1rem; border: 1px solid var(--vscode-panel-border); border-radius: 4px; }
    .card .label { font-size: 0.85rem; opacity: 0.7; }
    .card .value { font-size: 1.6rem; font-weight: 700; }
    .err { color: #d33; }
    .warn { color: #d68a00; }
    .info { color: #2882c2; }
    table { border-collapse: collapse; width: 100%; margin-bottom: 1.5rem; }
    th, td { padding: 0.4rem 0.6rem; text-align: left; border-bottom: 1px solid var(--vscode-panel-border); }
    td.num { text-align: right; font-variant-numeric: tabular-nums; }
    h2 { font-size: 1rem; margin-top: 1.25rem; }
    button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 0.4rem 0.8rem; border-radius: 3px; cursor: pointer; }
    button:hover { background: var(--vscode-button-hoverBackground); }
  </style>
</head>
<body>
  <h1>Data Pipeline Guardrails</h1>
  <span class="status ${passClass}">${passFail}</span>
  <button id="refresh" style="margin-left: 1rem;">Refresh</button>
  <div class="grid">
    <div class="card"><div class="label">Errors</div><div class="value err">${summary.errors}</div></div>
    <div class="card"><div class="label">Warnings</div><div class="value warn">${summary.warnings}</div></div>
    <div class="card"><div class="label">Info</div><div class="value info">${summary.infos}</div></div>
  </div>

  <h2>Top files</h2>
  <table>
    <thead><tr><th>File</th><th>Err</th><th>Warn</th><th>Info</th></tr></thead>
    <tbody>${fileRows || '<tr><td colspan="4" style="opacity:0.6">No findings yet — run "Scan Workspace".</td></tr>'}</tbody>
  </table>

  <h2>By rule</h2>
  <table>
    <thead><tr><th>Rule</th><th>Count</th></tr></thead>
    <tbody>${ruleRows || '<tr><td colspan="2" style="opacity:0.6">No findings yet.</td></tr>'}</tbody>
  </table>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    document.getElementById('refresh').addEventListener('click', () => {
      vscode.postMessage({ type: 'refresh' });
    });
  </script>
</body>
</html>`;
  }

  private dispose(): void {
    DashboardPanel.instance = undefined;
    while (this.disposables.length) {
      const d = this.disposables.pop();
      d?.dispose();
    }
  }
}

interface DashboardSummary {
  errors: number;
  warnings: number;
  infos: number;
  byRule: Map<string, number>;
  byFile: Map<string, { errors: number; warnings: number; infos: number }>;
}

/** HTML-escape user-controlled text before injecting into the webview. */
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

import * as vscode from 'vscode';

/**
 * Lightbulb / quick-fix integration. We only register fixes for
 * diagnostics whose Finding had a fix attached — keeps things explicit.
 *
 * Diagnostics carry the rule id in `code`, but VS Code does not surface
 * the original Finding object. We store fixes on a side-map keyed by
 * (uri, rangeKey, ruleId) which is rebuilt every time diagnostics are
 * recomputed.
 */
export class GuardrailsCodeActions implements vscode.CodeActionProvider {
  static readonly providedCodeActionKinds = [vscode.CodeActionKind.QuickFix];

  private fixes = new Map<string, { title: string; replacement: string }>();

  registerFix(uri: vscode.Uri, range: vscode.Range, ruleId: string, title: string, replacement: string): void {
    this.fixes.set(this.key(uri, range, ruleId), { title, replacement });
  }

  clearFor(uri: vscode.Uri): void {
    const prefix = uri.toString();
    for (const k of this.fixes.keys()) {
      if (k.startsWith(prefix)) {
        this.fixes.delete(k);
      }
    }
  }

  provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range | vscode.Selection,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const diag of context.diagnostics) {
      if (diag.source !== 'pipelineGuardrails' || typeof diag.code !== 'string') {
        continue;
      }
      const fix = this.fixes.get(this.key(document.uri, diag.range, diag.code));
      if (!fix) continue;
      // Filter: only show when the cursor / selection actually overlaps.
      if (!diag.range.intersection(range)) continue;

      const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
      action.diagnostics = [diag];
      action.edit = new vscode.WorkspaceEdit();
      action.edit.replace(document.uri, diag.range, fix.replacement);
      action.isPreferred = true;
      actions.push(action);
    }
    return actions;
  }

  private key(uri: vscode.Uri, range: vscode.Range, ruleId: string): string {
    return `${uri.toString()}|${range.start.line}:${range.start.character}-${range.end.line}:${range.end.character}|${ruleId}`;
  }
}

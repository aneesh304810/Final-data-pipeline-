import * as vscode from 'vscode';
import { Finding, Severity } from '../utils/types';

/**
 * Owns the single DiagnosticCollection for the extension. Centralizing
 * this avoids the common bug where two analyzers each create their own
 * collection and overwrite each other's findings on the same file.
 */
export class DiagnosticsManager {
  private readonly collection: vscode.DiagnosticCollection;
  /** Track findings per file so we can rebuild the dashboard quickly. */
  private readonly findingsByUri = new Map<string, Finding[]>();

  constructor(context: vscode.ExtensionContext) {
    this.collection = vscode.languages.createDiagnosticCollection('pipelineGuardrails');
    context.subscriptions.push(this.collection);
  }

  /** Replace all findings for the given URI. */
  set(uri: vscode.Uri, findings: Finding[]): void {
    const visible = findings.filter((f) => f.severity !== 'off');
    this.findingsByUri.set(uri.toString(), visible);
    this.collection.set(
      uri,
      visible.map((f) => this.toDiagnostic(f))
    );
  }

  /** Merge findings from multiple analyzers into one collection per URI. */
  merge(uri: vscode.Uri, additional: Finding[]): void {
    const existing = this.findingsByUri.get(uri.toString()) ?? [];
    const next = [...existing, ...additional.filter((f) => f.severity !== 'off')];
    this.set(uri, next);
  }

  clear(uri?: vscode.Uri): void {
    if (uri) {
      this.collection.delete(uri);
      this.findingsByUri.delete(uri.toString());
    } else {
      this.collection.clear();
      this.findingsByUri.clear();
    }
  }

  /** Snapshot for the dashboard. */
  getAllFindings(): ReadonlyMap<string, Finding[]> {
    return this.findingsByUri;
  }

  private toDiagnostic(f: Finding): vscode.Diagnostic {
    const diag = new vscode.Diagnostic(f.range, f.message, this.toVscodeSeverity(f.severity));
    diag.source = 'pipelineGuardrails';
    diag.code = f.ruleId;
    return diag;
  }

  private toVscodeSeverity(s: Severity): vscode.DiagnosticSeverity {
    switch (s) {
      case 'error':
        return vscode.DiagnosticSeverity.Error;
      case 'warning':
        return vscode.DiagnosticSeverity.Warning;
      case 'info':
        return vscode.DiagnosticSeverity.Information;
      default:
        return vscode.DiagnosticSeverity.Hint;
    }
  }
}

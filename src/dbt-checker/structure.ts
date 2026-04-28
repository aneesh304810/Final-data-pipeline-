import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { Finding, GuardrailsConfig, Severity } from '../utils/types';
import { Logger } from '../utils/logger';

/**
 * Validates dbt project layout. Findings are attached to dbt_project.yml
 * (or the offending file) so the user can jump straight to the source.
 *
 * This runs as part of "Scan Workspace" — not on every keystroke —
 * because filesystem scanning is too slow for live diagnostics.
 */
export class StructureValidator {
  validate(workspaceRoot: string, config: GuardrailsConfig): Finding[] {
    const findings: Finding[] = [];
    findings.push(...this.checkRequiredDirs(workspaceRoot, config));
    findings.push(...this.checkRequiredFiles(workspaceRoot, config));
    findings.push(...this.checkNamingConventions(workspaceRoot, config));
    findings.push(...this.checkSchemaYmlPresence(workspaceRoot, config));
    return findings;
  }

  private checkRequiredDirs(workspaceRoot: string, config: GuardrailsConfig): Finding[] {
    const severity: Severity = config.rules['structure/missing-required-dir'] ?? 'warning';
    if (severity === 'off') return [];
    const findings: Finding[] = [];
    const projectFile = path.join(workspaceRoot, 'dbt_project.yml');
    const anchorUri = fs.existsSync(projectFile)
      ? vscode.Uri.file(projectFile)
      : vscode.Uri.file(workspaceRoot);

    for (const dir of config.structure.required_dirs) {
      const full = path.join(workspaceRoot, dir);
      if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) {
        findings.push({
          ruleId: 'structure/missing-required-dir',
          message: `Required directory missing: ${dir}`,
          severity,
          range: new vscode.Range(0, 0, 0, 1),
          uri: anchorUri
        });
      }
    }
    return findings;
  }

  private checkRequiredFiles(workspaceRoot: string, config: GuardrailsConfig): Finding[] {
    const severity: Severity = config.rules['structure/missing-required-file'] ?? 'warning';
    if (severity === 'off') return [];
    const findings: Finding[] = [];
    for (const file of config.structure.required_files) {
      const full = path.join(workspaceRoot, file);
      if (!fs.existsSync(full)) {
        findings.push({
          ruleId: 'structure/missing-required-file',
          message: `Required file missing: ${file}`,
          severity,
          range: new vscode.Range(0, 0, 0, 1),
          uri: vscode.Uri.file(full)
        });
      }
    }
    return findings;
  }

  private checkNamingConventions(workspaceRoot: string, config: GuardrailsConfig): Finding[] {
    const severity: Severity = config.rules['structure/naming-convention'] ?? 'warning';
    if (severity === 'off') return [];
    const findings: Finding[] = [];
    const stagingDir = path.join(workspaceRoot, 'models', 'staging');
    const martsDir = path.join(workspaceRoot, 'models', 'marts');

    if (fs.existsSync(stagingDir)) {
      this.checkPrefix(
        stagingDir,
        config.naming.staging_prefix,
        'staging',
        severity,
        findings
      );
    }
    if (fs.existsSync(martsDir)) {
      this.checkMartPrefixes(
        martsDir,
        [config.naming.mart_prefix, config.naming.dim_prefix],
        severity,
        findings
      );
    }
    return findings;
  }

  private checkPrefix(
    dir: string,
    prefix: string,
    layer: string,
    severity: Severity,
    out: Finding[]
  ): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      Logger.warn(`Could not read ${dir}: ${(err as Error).message}`);
      return;
    }
    for (const ent of entries) {
      if (ent.isFile() && ent.name.endsWith('.sql') && !ent.name.startsWith(prefix)) {
        out.push({
          ruleId: 'structure/naming-convention',
          message: `${layer} model '${ent.name}' should start with '${prefix}'.`,
          severity,
          range: new vscode.Range(0, 0, 0, 1),
          uri: vscode.Uri.file(path.join(dir, ent.name))
        });
      } else if (ent.isDirectory()) {
        this.checkPrefix(path.join(dir, ent.name), prefix, layer, severity, out);
      }
    }
  }

  private checkMartPrefixes(
    dir: string,
    allowedPrefixes: string[],
    severity: Severity,
    out: Finding[]
  ): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      Logger.warn(`Could not read ${dir}: ${(err as Error).message}`);
      return;
    }
    for (const ent of entries) {
      if (ent.isFile() && ent.name.endsWith('.sql')) {
        const ok = allowedPrefixes.some((p) => ent.name.startsWith(p));
        if (!ok) {
          out.push({
            ruleId: 'structure/naming-convention',
            message: `Mart model '${ent.name}' should start with one of: ${allowedPrefixes.join(', ')}.`,
            severity,
            range: new vscode.Range(0, 0, 0, 1),
            uri: vscode.Uri.file(path.join(dir, ent.name))
          });
        }
      } else if (ent.isDirectory()) {
        this.checkMartPrefixes(path.join(dir, ent.name), allowedPrefixes, severity, out);
      }
    }
  }

  private checkSchemaYmlPresence(workspaceRoot: string, config: GuardrailsConfig): Finding[] {
    const severity: Severity = config.rules['structure/missing-schema-yml'] ?? 'warning';
    if (severity === 'off') return [];
    const findings: Finding[] = [];
    const modelsRoot = path.join(workspaceRoot, 'models');
    if (!fs.existsSync(modelsRoot)) {
      return findings;
    }

    walkDirs(modelsRoot, (dir) => {
      const sqls = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((e) => e.isFile() && e.name.endsWith('.sql'));
      if (sqls.length === 0) return;
      const hasYml = fs
        .readdirSync(dir, { withFileTypes: true })
        .some((e) => e.isFile() && (e.name.endsWith('.yml') || e.name.endsWith('.yaml')));
      if (!hasYml) {
        findings.push({
          ruleId: 'structure/missing-schema-yml',
          message: `Folder ${path.relative(workspaceRoot, dir)} has SQL models but no schema.yml.`,
          severity,
          range: new vscode.Range(0, 0, 0, 1),
          uri: vscode.Uri.file(dir)
        });
      }
    });
    return findings;
  }
}

function walkDirs(root: string, visit: (dir: string) => void): void {
  visit(root);
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      walkDirs(path.join(root, ent.name), visit);
    }
  }
}

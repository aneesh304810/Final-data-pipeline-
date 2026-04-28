import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { Finding, GuardrailsConfig } from '../utils/types';
import { layerOfPath, DbtLayer } from '../utils/layers';
import { Logger } from '../utils/logger';

/**
 * Build and validate the dbt DAG without invoking dbt itself.
 *
 * We parse {{ ref('x') }} calls textually — this is robust because dbt
 * ref() syntax is stable and we don't need to evaluate Jinja. The
 * alternative (running `dbt parse` and reading the manifest) is much
 * more accurate but adds a dbt dependency every time we run.
 *
 * Two checks:
 *   1. Cycle detection (DFS with white/grey/black coloring).
 *   2. Layer-transition rules:
 *        staging       -> staging or intermediate or mart      (any forward layer)
 *        intermediate  -> intermediate or mart
 *        mart          -> mart
 *      Any backward edge (mart -> staging, intermediate -> staging) is flagged.
 */

interface ModelNode {
  name: string;
  filePath: string;
  layer: DbtLayer;
  refs: string[];
}

const REF_RE = /\{\{\s*ref\s*\(\s*['"]([a-z0-9_]+)['"]\s*\)\s*\}\}/gi;

export class DagValidator {
  validate(workspaceRoot: string, config: GuardrailsConfig): Finding[] {
    const modelsRoot = path.join(workspaceRoot, 'models');
    if (!fs.existsSync(modelsRoot)) return [];

    const nodes = this.buildGraph(modelsRoot);
    const findings: Finding[] = [];

    findings.push(...this.detectCycles(nodes, config));
    findings.push(...this.checkLayerTransitions(nodes, config));

    return findings;
  }

  private buildGraph(modelsRoot: string): Map<string, ModelNode> {
    const nodes = new Map<string, ModelNode>();
    walkSql(modelsRoot, (file) => {
      try {
        const text = fs.readFileSync(file, 'utf8');
        const refs = new Set<string>();
        let m: RegExpExecArray | null;
        REF_RE.lastIndex = 0;
        while ((m = REF_RE.exec(text)) !== null) {
          refs.add(m[1]);
        }
        const name = path.basename(file, '.sql');
        nodes.set(name, {
          name,
          filePath: file,
          layer: layerOfPath(file),
          refs: [...refs]
        });
      } catch (err) {
        Logger.warn(`DAG: could not read ${file}: ${(err as Error).message}`);
      }
    });
    return nodes;
  }

  /**
   * Iterative DFS with three-color marking. We deliberately do NOT use
   * recursion — projects with deep DAGs (we've seen 40+ levels at scale)
   * can blow Node's default stack on a recursive walk.
   */
  private detectCycles(nodes: Map<string, ModelNode>, config: GuardrailsConfig): Finding[] {
    const severity = config.rules['dag/circular-dependency'] ?? 'error';
    if (severity === 'off') return [];

    const WHITE = 0, GREY = 1, BLACK = 2;
    const color = new Map<string, number>();
    for (const name of nodes.keys()) color.set(name, WHITE);
    const findings: Finding[] = [];
    const reportedCycles = new Set<string>();

    for (const start of nodes.keys()) {
      if (color.get(start) !== WHITE) continue;

      // Stack holds [node, refIndex, pathSoFar]
      const stack: Array<{ name: string; refIdx: number; pathStack: string[] }> = [
        { name: start, refIdx: 0, pathStack: [start] }
      ];
      color.set(start, GREY);

      while (stack.length > 0) {
        const frame = stack[stack.length - 1];
        const node = nodes.get(frame.name);
        if (!node || frame.refIdx >= node.refs.length) {
          color.set(frame.name, BLACK);
          stack.pop();
          continue;
        }

        const childName = node.refs[frame.refIdx++];
        if (!nodes.has(childName)) continue; // unresolved ref — handled elsewhere
        const childColor = color.get(childName) ?? WHITE;
        if (childColor === BLACK) continue;
        if (childColor === GREY) {
          // Cycle. Walk back through frame.pathStack to find the cycle start.
          const cycleStart = frame.pathStack.indexOf(childName);
          const cycle = frame.pathStack.slice(cycleStart).concat(childName);
          const key = [...cycle].sort().join('|');
          if (!reportedCycles.has(key)) {
            reportedCycles.add(key);
            for (const memberName of cycle) {
              const member = nodes.get(memberName);
              if (!member) continue;
              findings.push({
                ruleId: 'dag/circular-dependency',
                message: `Circular dependency: ${cycle.join(' -> ')}`,
                severity,
                range: new vscode.Range(0, 0, 0, 1),
                uri: vscode.Uri.file(member.filePath)
              });
            }
          }
          continue;
        }

        // White child: descend.
        color.set(childName, GREY);
        stack.push({
          name: childName,
          refIdx: 0,
          pathStack: [...frame.pathStack, childName]
        });
      }
    }
    return findings;
  }

  private checkLayerTransitions(
    nodes: Map<string, ModelNode>,
    config: GuardrailsConfig
  ): Finding[] {
    const severity = config.rules['dag/invalid-layer-transition'] ?? 'warning';
    if (severity === 'off') return [];

    const layerRank: Record<DbtLayer, number> = {
      staging: 1,
      intermediate: 2,
      mart: 3,
      unknown: 0
    };
    const findings: Finding[] = [];

    for (const node of nodes.values()) {
      if (node.layer === 'unknown') continue;
      for (const refName of node.refs) {
        const ref = nodes.get(refName);
        if (!ref || ref.layer === 'unknown') continue;
        // Edge direction: node depends on ref. So ref's layer must be
        // <= node's layer in the rank ordering.
        if (layerRank[ref.layer] > layerRank[node.layer]) {
          findings.push({
            ruleId: 'dag/invalid-layer-transition',
            message:
              `${node.layer} model '${node.name}' depends on ${ref.layer} model '${ref.name}' — ` +
              `dependencies should flow staging -> intermediate -> mart, never backwards.`,
            severity,
            range: new vscode.Range(0, 0, 0, 1),
            uri: vscode.Uri.file(node.filePath)
          });
        }
      }
    }
    return findings;
  }
}

function walkSql(root: string, visit: (file: string) => void): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    if (ent.isFile() && ent.name.endsWith('.sql')) {
      visit(full);
    } else if (ent.isDirectory()) {
      walkSql(full, visit);
    }
  }
}

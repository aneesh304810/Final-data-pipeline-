import * as path from 'path';
import * as fs from 'fs';
import { WizardInput, GeneratedFiles } from '../wizard/types';
import { generateSql } from './sqlGenerator';
import { generateYaml } from './yamlGenerator';
import { suggestedFolderForLayer } from '../utils/layers';

/**
 * Builds the files for a wizard input and returns them. NO writes here —
 * the caller (the command handler) handles overwrite confirmation and
 * the actual fs.writeFileSync. Splitting it this way means we can
 * unit-test the layout decisions without ever touching the disk.
 */
export function buildFiles(input: WizardInput, workspaceRoot: string): GeneratedFiles {
  const fullModelName = prefixedModelName(input);
  const folder = suggestedFolderForLayer(input.layer, input.sourceName);
  const sqlPath = safeJoin(workspaceRoot, folder, `${fullModelName}.sql`);
  const ymlPath = safeJoin(workspaceRoot, folder, `${fullModelName}.yml`);

  return {
    sqlPath,
    sqlContent: generateSql(input),
    ymlPath,
    ymlContent: generateYaml(input, fullModelName),
    fullModelName
  };
}

/**
 * Prepend the layer-appropriate prefix.
 *
 *   staging       -> stg_<source>__<name>
 *   intermediate  -> int_<name>
 *   mart fact     -> fct_<name>
 *   mart dim      -> dim_<name>
 *
 * If the user already typed a name with the prefix, we don't double-prefix.
 */
export function prefixedModelName(input: WizardInput): string {
  const stripped = stripKnownPrefix(input.name);
  switch (input.layer) {
    case 'staging': {
      const src = input.sourceName ?? 'unknown';
      return `stg_${src}__${stripped}`;
    }
    case 'intermediate':
      return `int_${stripped}`;
    case 'mart': {
      const prefix = input.martKind === 'dimension' ? 'dim_' : 'fct_';
      return `${prefix}${stripped}`;
    }
  }
}

const KNOWN_PREFIXES = ['stg_', 'int_', 'fct_', 'dim_'];
function stripKnownPrefix(name: string): string {
  for (const p of KNOWN_PREFIXES) {
    if (name.startsWith(p)) return name.slice(p.length);
  }
  return name;
}

/**
 * Path-traversal guard. We resolve the proposed path and refuse to
 * return it if the resolved path escapes the workspace root. This
 * matters because even with our identifier validator, a malicious
 * sourceName like '..' (which the validator already rejects) is not
 * the only way to produce an out-of-tree path — defense in depth.
 */
function safeJoin(root: string, ...parts: string[]): string {
  const resolved = path.resolve(root, ...parts);
  const rootResolved = path.resolve(root);
  // path.relative returns '..' or starts with '..' when escaping.
  const rel = path.relative(rootResolved, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing to write outside workspace root: ${resolved}`);
  }
  return resolved;
}

/** Used by the command handler after the user confirms. */
export function writeGeneratedFiles(
  generated: GeneratedFiles,
  options: { overwrite: boolean }
): void {
  for (const [filePath, content] of [
    [generated.sqlPath, generated.sqlContent] as const,
    [generated.ymlPath, generated.ymlContent] as const
  ]) {
    if (fs.existsSync(filePath) && !options.overwrite) {
      throw new Error(`File exists, refusing to overwrite: ${filePath}`);
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
  }
}

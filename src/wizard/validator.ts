import { WizardInput, ForeignKey } from './types';

/**
 * Validates wizard input from the webview. The webview is sandboxed but
 * still untrusted — a corrupted extension state, a buggy dependency, or
 * a copy-pasted payload could send anything. Every field is strictly
 * checked here BEFORE we touch the filesystem.
 *
 * Returns a normalized copy on success, or a list of errors on failure.
 */

const IDENT_RE = /^[a-z][a-z0-9_]{0,62}$/;

export type ValidationResult =
  | { ok: true; value: WizardInput }
  | { ok: false; errors: string[] };

export function validateWizardInput(raw: unknown): ValidationResult {
  const errors: string[] = [];

  if (!raw || typeof raw !== 'object') {
    return { ok: false, errors: ['Payload must be an object.'] };
  }
  const r = raw as Record<string, unknown>;

  // Layer
  const layer = r.layer;
  if (layer !== 'staging' && layer !== 'intermediate' && layer !== 'mart') {
    errors.push(`layer must be one of: staging, intermediate, mart (got ${String(layer)}).`);
  }

  // Name
  const name = typeof r.name === 'string' ? r.name.trim().toLowerCase() : '';
  if (!IDENT_RE.test(name)) {
    errors.push(
      `name must be a snake_case identifier 1-63 chars, starting with a letter (got '${String(r.name)}').`
    );
  }

  // Mart kind (only relevant when layer === 'mart')
  let martKind: 'fact' | 'dimension' | undefined;
  if (layer === 'mart') {
    if (r.martKind !== 'fact' && r.martKind !== 'dimension') {
      errors.push("martKind must be 'fact' or 'dimension' for mart layer.");
    } else {
      martKind = r.martKind;
    }
  }

  // Source name (required for staging)
  let sourceName: string | undefined;
  if (typeof r.sourceName === 'string' && r.sourceName.trim() !== '') {
    const s = r.sourceName.trim().toLowerCase();
    if (!IDENT_RE.test(s)) {
      errors.push(`sourceName must be a snake_case identifier (got '${r.sourceName}').`);
    } else {
      sourceName = s;
    }
  }
  if (layer === 'staging' && !sourceName) {
    errors.push('sourceName is required for staging models.');
  }

  // Upstream
  const upstreamRaw = r.upstream;
  let upstream: string[] = [];
  if (Array.isArray(upstreamRaw)) {
    upstream = upstreamRaw.filter((x): x is string => typeof x === 'string').map((s) => s.trim().toLowerCase());
  } else if (typeof upstreamRaw === 'string') {
    upstream = upstreamRaw.split(',').map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0);
  }
  for (const u of upstream) {
    if (!IDENT_RE.test(u)) {
      errors.push(`upstream entry '${u}' is not a valid identifier.`);
    }
  }
  if (layer !== 'staging' && upstream.length === 0) {
    errors.push(`upstream model is required for ${layer} models.`);
  }
  if (layer === 'staging' && sourceName) {
    // For staging, we expect exactly one upstream entry: the table name within the source.
    if (upstream.length !== 1) {
      errors.push("staging models need exactly one upstream entry: the source table name.");
    }
  }

  // Primary key
  const primaryKey = typeof r.primaryKey === 'string' ? r.primaryKey.trim().toLowerCase() : '';
  if (!IDENT_RE.test(primaryKey)) {
    errors.push(`primaryKey must be a valid identifier (got '${String(r.primaryKey)}').`);
  }

  // Foreign keys
  const foreignKeys: ForeignKey[] = [];
  if (Array.isArray(r.foreignKeys)) {
    for (const fkRaw of r.foreignKeys) {
      if (!fkRaw || typeof fkRaw !== 'object') continue;
      const fk = fkRaw as Record<string, unknown>;
      const col = typeof fk.column === 'string' ? fk.column.trim().toLowerCase() : '';
      const ref = typeof fk.references === 'string' ? fk.references.trim().toLowerCase() : '';
      const field = typeof fk.field === 'string' ? fk.field.trim().toLowerCase() : '';
      if (!IDENT_RE.test(col) || !IDENT_RE.test(ref) || !IDENT_RE.test(field)) {
        errors.push(
          `foreignKey { column: '${col}', references: '${ref}', field: '${field}' } has an invalid identifier.`
        );
        continue;
      }
      foreignKeys.push({ column: col, references: ref, field });
    }
  }

  // Optional cols
  const incrementalColumn = optionalIdent(r.incrementalColumn, 'incrementalColumn', errors);
  const partitionColumn = optionalIdent(r.partitionColumn, 'partitionColumn', errors);

  // Features
  const featuresRaw = r.features;
  const features = {
    generateTests: pickBool(featuresRaw, 'generateTests', true),
    generateDocs: pickBool(featuresRaw, 'generateDocs', true),
    incremental: pickBool(featuresRaw, 'incremental', false),
    enforceNaming: pickBool(featuresRaw, 'enforceNaming', true)
  };

  if (features.incremental && !incrementalColumn) {
    errors.push('Incremental models require incrementalColumn.');
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      layer: layer as 'staging' | 'intermediate' | 'mart',
      name,
      martKind,
      sourceName,
      upstream,
      primaryKey,
      foreignKeys,
      incrementalColumn,
      partitionColumn,
      features
    }
  };
}

function optionalIdent(value: unknown, label: string, errors: string[]): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') {
    errors.push(`${label} must be a string.`);
    return undefined;
  }
  const v = value.trim().toLowerCase();
  if (v === '') return undefined;
  if (!IDENT_RE.test(v)) {
    errors.push(`${label} must be a valid identifier (got '${value}').`);
    return undefined;
  }
  return v;
}

function pickBool(obj: unknown, key: string, fallback: boolean): boolean {
  if (!obj || typeof obj !== 'object') return fallback;
  const v = (obj as Record<string, unknown>)[key];
  if (typeof v === 'boolean') return v;
  return fallback;
}

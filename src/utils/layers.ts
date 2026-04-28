import * as path from 'path';

/**
 * dbt layer of a model file. We infer this from the path because the
 * alternative (parsing dbt_project.yml + materialization config) is
 * fragile: most teams override per-folder anyway.
 *
 * Exported as a pure function so rules can call it without holding
 * a reference to the workspace object.
 */
export type DbtLayer = 'staging' | 'intermediate' | 'mart' | 'unknown';

/**
 * Classify a file by its path under the dbt project root.
 *
 *   models/staging/...     -> staging
 *   models/intermediate/.. -> intermediate
 *   models/marts/...       -> mart
 *   models/core/...        -> mart (common alias)
 *   models/dimensional/... -> mart (common alias)
 *
 * Anything else (including non-dbt files) returns 'unknown'. Callers
 * that need a hard answer should treat 'unknown' as "skip this rule".
 */
export function layerOfPath(filePath: string): DbtLayer {
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  // Match against the path *segment* — substring matches like
  // 'models/marts_review/...' must not pretend to be a mart.
  const segments = norm.split('/');
  const modelsIdx = segments.indexOf('models');
  if (modelsIdx === -1 || modelsIdx === segments.length - 1) {
    return 'unknown';
  }
  const layerSegment = segments[modelsIdx + 1];
  switch (layerSegment) {
    case 'staging':
    case 'stg':
      return 'staging';
    case 'intermediate':
    case 'int':
      return 'intermediate';
    case 'marts':
    case 'mart':
    case 'core':
    case 'dimensional':
      return 'mart';
    default:
      return 'unknown';
  }
}

/** Convenience for callers that already have a basename. */
export function layerOfFileBasename(layer: DbtLayer, basename: string): {
  matchesPrefix: boolean;
  expectedPrefixes: string[];
} {
  const expected: Record<DbtLayer, string[]> = {
    staging: ['stg_'],
    intermediate: ['int_'],
    mart: ['fct_', 'dim_'],
    unknown: []
  };
  const prefixes = expected[layer];
  return {
    matchesPrefix: prefixes.length === 0 || prefixes.some((p) => basename.startsWith(p)),
    expectedPrefixes: prefixes
  };
}

/** Return where a new model of the given layer should go, relative to project root. */
export function suggestedFolderForLayer(layer: DbtLayer, sourceName?: string): string {
  switch (layer) {
    case 'staging':
      return path.posix.join('models', 'staging', sourceName ? sourceName : '');
    case 'intermediate':
      return path.posix.join('models', 'intermediate');
    case 'mart':
      return path.posix.join('models', 'marts', 'core');
    default:
      return 'models';
  }
}

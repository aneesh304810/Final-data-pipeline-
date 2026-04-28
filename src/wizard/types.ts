/**
 * Strongly-typed wizard payload. The webview sends a JSON object that we
 * validate against this shape before passing to the generators —
 * callers never see raw user input from the webview.
 */

import { DbtLayer } from '../utils/layers';

export interface WizardInput {
  layer: Exclude<DbtLayer, 'unknown'>;
  /** Bare model name without prefix; the generator prepends stg_/int_/fct_/dim_. */
  name: string;
  /** Sub-type for marts. Ignored for staging/intermediate. */
  martKind?: 'fact' | 'dimension';
  /**
   * For staging: name of the dbt source (the first arg to source()).
   * For intermediate / mart: ignored.
   */
  sourceName?: string;
  /**
   * For staging: the table inside the source.
   * For intermediate / mart: name(s) of upstream models — comma-separated
   * in the webview, parsed to string[] before reaching the generator.
   */
  upstream: string[];
  primaryKey: string;
  foreignKeys: ForeignKey[];
  incrementalColumn?: string;
  partitionColumn?: string;
  features: WizardFeatures;
}

export interface ForeignKey {
  column: string;
  /** Target model name (without prefix). The generator emits a relationships test. */
  references: string;
  /** Target column on the referenced model. */
  field: string;
}

export interface WizardFeatures {
  generateTests: boolean;
  generateDocs: boolean;
  incremental: boolean;
  enforceNaming: boolean;
}

/** What the generator returns — paths are relative to workspace root. */
export interface GeneratedFiles {
  sqlPath: string;
  sqlContent: string;
  ymlPath: string;
  ymlContent: string;
  /** Full prefixed model name, e.g. 'stg_salesforce__opportunities'. */
  fullModelName: string;
}

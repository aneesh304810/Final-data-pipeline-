import { WizardInput } from '../wizard/types';

/**
 * Pure SQL generator. Given a validated WizardInput, returns the SQL
 * file body as a string. No I/O, no globals — easy to snapshot-test.
 *
 * Style choices we make on the user's behalf:
 *   - Always use CTEs ('source', 'renamed', 'final') so the model is
 *     readable and follows the dbt-labs project style guide.
 *   - Staging models do NOT join — that constraint is enforced both
 *     here (we never emit a join) and by the structure validator.
 *   - Marts do NOT use SELECT * — we list the PK and known FK columns
 *     and leave a TODO for the analytics engineer to fill in.
 *   - Incremental models always use the standard is_incremental() block
 *     against the user-provided incremental column.
 */

export function generateSql(input: WizardInput): string {
  switch (input.layer) {
    case 'staging':
      return generateStagingSql(input);
    case 'intermediate':
      return generateIntermediateSql(input);
    case 'mart':
      return generateMartSql(input);
  }
}

function generateStagingSql(input: WizardInput): string {
  // Staging convention: 1:1 with the source table. No joins, no business logic.
  const config = renderConfig(input, 'view');
  const sourceName = input.sourceName ?? 'unknown_source';
  const sourceTable = input.upstream[0] ?? 'unknown_table';

  return `${config}WITH source AS (

    SELECT *
    FROM {{ source('${sourceName}', '${sourceTable}') }}

),

renamed AS (

    SELECT
        -- Rename and lightly cast columns here. No joins or filtering
        -- belong in staging.
        ${input.primaryKey} AS ${input.primaryKey}
        -- TODO: add the rest of the columns for ${sourceTable}

    FROM source

)

SELECT * FROM renamed
`;
}

function generateIntermediateSql(input: WizardInput): string {
  const config = renderConfig(input, 'ephemeral');
  const upstreamCtes = input.upstream
    .map(
      (u, i) => `${i === 0 ? '' : '\n'}${u} AS (\n\n    SELECT *\n    FROM {{ ref('${u}') }}\n\n)`
    )
    .join(',\n');

  return `${config}WITH ${upstreamCtes},

joined AS (

    -- TODO: implement intermediate transformation across:
    -- ${input.upstream.join(', ')}
    SELECT
        ${input.primaryKey}
        -- additional columns here
    FROM ${input.upstream[0]}

)

SELECT * FROM joined
`;
}

function generateMartSql(input: WizardInput): string {
  const materialization = input.features.incremental ? 'incremental' : 'table';
  const config = renderConfig(input, materialization);

  const upstreamCtes = input.upstream
    .map(
      (u) => `${u} AS (\n\n    SELECT *\n    FROM {{ ref('${u}') }}\n\n)`
    )
    .join(',\n\n');

  // Build column list from PK + FK columns. We deliberately do NOT emit
  // SELECT * here — marts are user-facing and stable contracts matter.
  const columns = [input.primaryKey, ...input.foreignKeys.map((fk) => fk.column)];
  const dedupedColumns = Array.from(new Set(columns));
  const columnList = dedupedColumns.map((c) => `        ${c}`).join(',\n');
  const finalColumnList = dedupedColumns.join(', ');

  const incrementalFilter = input.features.incremental && input.incrementalColumn
    ? `

    {% if is_incremental() %}
        WHERE ${input.incrementalColumn} > (SELECT COALESCE(MAX(${input.incrementalColumn}), '1900-01-01'::timestamp) FROM {{ this }})
    {% endif %}`
    : '';

  return `${config}WITH ${upstreamCtes},

final AS (

    SELECT
${columnList}
        -- TODO: add measures and additional dimensions
    FROM ${input.upstream[0]}${incrementalFilter}

)

SELECT ${finalColumnList} FROM final
`;
}

/**
 * Build the {{ config(...) }} block. Kept here (not as a separate file)
 * because the only caller is generateSql and the parameters are small.
 */
function renderConfig(
  input: WizardInput,
  materialization: 'view' | 'table' | 'incremental' | 'ephemeral'
): string {
  const lines: string[] = [`materialized='${materialization}'`];

  if (materialization === 'incremental') {
    lines.push(`unique_key='${input.primaryKey}'`);
    lines.push(`on_schema_change='append_new_columns'`);
    if (input.partitionColumn) {
      // Partition strategy varies by warehouse; we emit the most common
      // shape and leave a TODO comment so users know to adapt.
      lines.push(`partition_by={'field': '${input.partitionColumn}', 'data_type': 'date'}`);
    }
  }

  return `{{
    config(
        ${lines.join(',\n        ')}
    )
}}

`;
}

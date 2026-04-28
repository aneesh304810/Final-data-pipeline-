-- Example file that intentionally violates several rules so you can
-- see the extension light up the Problems panel.

{{ config(materialized='table') }}

-- sql/no-select-star, sql/missing-where, sql/cartesian-join, dbt/raw-table-reference
SELECT *
FROM raw_schema.customers c, raw_schema.orders o
WHERE UPPER(c.email) = 'TEST@EXAMPLE.COM'
  AND TRUNC(c.created_at) = TO_DATE('2025-01-01', 'YYYY-MM-DD')
  AND c.account_id = '12345'
  AND c.name LIKE '%smith%'
ORDER BY c.created_at

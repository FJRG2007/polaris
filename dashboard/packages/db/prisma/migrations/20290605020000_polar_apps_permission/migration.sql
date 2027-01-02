-- The built-in roles that may use Polar may also manage its AI apps. Only where
-- it is missing, so a role an operator narrowed keeps what it says.
UPDATE "Role"
SET "permissions" = (("permissions"::jsonb) || '["polar.apps"]'::jsonb)::text
WHERE "isSystem" = true
  AND jsonb_typeof("permissions"::jsonb) = 'array'
  AND (("permissions"::jsonb) @> '["polar.use"]'::jsonb)
  AND NOT (("permissions"::jsonb) @> '["polar.apps"]'::jsonb);

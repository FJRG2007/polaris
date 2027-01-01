-- A saved database connection can be shared from now on. Any share of one that no
-- longer exists goes, as for every other kind of thing that is shared.
DELETE FROM "AccessGrant" g
WHERE g."subjectType" = 'data.connection'
  AND g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND NOT EXISTS (SELECT 1 FROM "DataConnection" t WHERE t."id" = CASE WHEN g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN g."subjectId"::text::uuid END);
DELETE FROM "GrantUse" g
WHERE g."subjectType" = 'data.connection'
  AND g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND NOT EXISTS (SELECT 1 FROM "DataConnection" t WHERE t."id" = CASE WHEN g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN g."subjectId"::text::uuid END);

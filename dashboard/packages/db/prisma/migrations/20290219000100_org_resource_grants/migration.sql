-- Per-resource grants know which organization owns what they hand out, so an
-- organization can list its outside collaborators: people holding a grant on one
-- of its things without being on its roster. Additive; nothing reads the column
-- to decide access. To reverse: drop the index, then the column.
ALTER TABLE "AccessGrant" ADD COLUMN IF NOT EXISTS "orgId" UUID;
CREATE INDEX IF NOT EXISTS "AccessGrant_orgId_principalType_principalId_idx"
    ON "AccessGrant"("orgId", "principalType", "principalId");

-- Every grant written before this, stamped from what owns its subject today.
UPDATE "AccessGrant" g SET "orgId" = s."orgId"
    FROM "TaskSpace" s
    WHERE g."orgId" IS NULL AND g."subjectType" = 'task.space' AND s."id" = g."subjectId";
UPDATE "AccessGrant" g SET "orgId" = s."orgId"
    FROM "TaskFolder" f JOIN "TaskSpace" s ON s."id" = f."spaceId"
    WHERE g."orgId" IS NULL AND g."subjectType" = 'task.folder' AND f."id" = g."subjectId";
UPDATE "AccessGrant" g SET "orgId" = s."orgId"
    FROM "NoteSpace" s
    WHERE g."orgId" IS NULL AND g."subjectType" = 'note.space' AND s."id" = g."subjectId";
UPDATE "AccessGrant" g SET "orgId" = s."orgId"
    FROM "ChatSpace" s
    WHERE g."orgId" IS NULL AND g."subjectType" = 'chat.space' AND s."id" = g."subjectId";
UPDATE "AccessGrant" g SET "orgId" = s."orgId"
    FROM "ChatChannel" c JOIN "ChatSpace" s ON s."id" = c."spaceId"
    WHERE g."orgId" IS NULL AND g."subjectType" = 'chat.channel' AND c."id" = g."subjectId";
UPDATE "AccessGrant" g SET "orgId" = d."orgId"
    FROM "OfficeDocument" d
    WHERE g."orgId" IS NULL AND g."subjectType" = 'office.document' AND d."id" = g."subjectId";
UPDATE "AccessGrant" g SET "orgId" = c."orgId"
    FROM "RemoteComputer" c
    WHERE g."orgId" IS NULL AND g."subjectType" = 'remote-desktops.computer' AND c."id" = g."subjectId";

-- The seeded least-privilege role is the organization's guest role. Only rows
-- still carrying the seeded words are renamed; its slug, permissions and
-- `restricted` stay exactly as they were, so nobody's access changes. To
-- reverse: set the name and description back where they still read as below.
UPDATE "OrgRole"
    SET "name" = 'Guest',
        "description" = 'Reaches only what is granted to them. Does not see the roster, the files or internal work.'
    WHERE "system" = true AND "slug" = 'restricted' AND "name" = 'Restricted';

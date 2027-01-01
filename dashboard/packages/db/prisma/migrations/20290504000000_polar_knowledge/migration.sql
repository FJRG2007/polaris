-- Polar knowledge: named collections of sources, searched and cited. Plain
-- PostgreSQL 16: full text and bit strings, no extension.
CREATE TABLE IF NOT EXISTS "PolarKnowledge" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "orgId" UUID,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "family" TEXT,
    "refreshMinutes" INTEGER NOT NULL DEFAULT 360,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PolarKnowledge_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PolarKnowledgeSource" (
    "id" UUID NOT NULL,
    "knowledgeId" UUID NOT NULL,
    "addedById" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "content" BYTEA,
    "status" TEXT NOT NULL DEFAULT 'waiting',
    "error" TEXT NOT NULL DEFAULT '',
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "passages" INTEGER NOT NULL DEFAULT 0,
    "mark" TEXT NOT NULL DEFAULT '',
    "readAt" TIMESTAMP(3),
    "nextAt" TIMESTAMP(3),
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarKnowledgeSource_pkey" PRIMARY KEY ("id")
);

-- "words" is folded to lower case without accents by translate(), and "bits"
-- is the passage's sign bits: both follow the row, so a copy of the data
-- (an instance transfer) rebuilds them by itself.
CREATE TABLE IF NOT EXISTS "PolarKnowledgeChunk" (
    "id" UUID NOT NULL,
    "knowledgeId" UUID NOT NULL,
    "sourceId" UUID NOT NULL,
    "part" TEXT NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "heading" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "embedding" BYTEA,
    "signs" BYTEA,
    "words" tsvector GENERATED ALWAYS AS (
        to_tsvector('simple'::regconfig, translate(lower("title" || ' ' || "heading" || ' ' || "text"),
            'áàâäãåéèêëíìîïóòôöõúùûüñç', 'aaaaaaeeeeiiiiooooouuuunc'))
    ) STORED,
    "bits" bit varying GENERATED ALWAYS AS (('x' || encode("signs", 'hex'))::bit varying) STORED,
    CONSTRAINT "PolarKnowledgeChunk_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "PolarKnowledgeLink" (
    "id" UUID NOT NULL,
    "knowledgeId" UUID NOT NULL,
    "agentId" UUID,
    "projectId" UUID,
    "threadId" UUID,
    CONSTRAINT "PolarKnowledgeLink_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PolarKnowledge_ownerId_name_idx" ON "PolarKnowledge"("ownerId", "name");
CREATE INDEX IF NOT EXISTS "PolarKnowledge_orgId_name_idx" ON "PolarKnowledge"("orgId", "name");
CREATE INDEX IF NOT EXISTS "PolarKnowledgeSource_knowledgeId_createdAt_idx" ON "PolarKnowledgeSource"("knowledgeId", "createdAt");
CREATE INDEX IF NOT EXISTS "PolarKnowledgeSource_nextAt_idx" ON "PolarKnowledgeSource"("nextAt");
CREATE INDEX IF NOT EXISTS "PolarKnowledgeChunk_sourceId_part_ordinal_idx" ON "PolarKnowledgeChunk"("sourceId", "part", "ordinal");
CREATE INDEX IF NOT EXISTS "PolarKnowledgeChunk_knowledgeId_idx" ON "PolarKnowledgeChunk"("knowledgeId");
CREATE INDEX IF NOT EXISTS "PolarKnowledgeChunk_words_idx" ON "PolarKnowledgeChunk" USING GIN ("words");
CREATE UNIQUE INDEX IF NOT EXISTS "PolarKnowledgeLink_agentId_knowledgeId_key" ON "PolarKnowledgeLink"("agentId", "knowledgeId");
CREATE UNIQUE INDEX IF NOT EXISTS "PolarKnowledgeLink_projectId_knowledgeId_key" ON "PolarKnowledgeLink"("projectId", "knowledgeId");
CREATE UNIQUE INDEX IF NOT EXISTS "PolarKnowledgeLink_threadId_knowledgeId_key" ON "PolarKnowledgeLink"("threadId", "knowledgeId");
CREATE INDEX IF NOT EXISTS "PolarKnowledgeLink_knowledgeId_idx" ON "PolarKnowledgeLink"("knowledgeId");

DO $$ BEGIN
    ALTER TABLE "PolarKnowledge" ADD CONSTRAINT "PolarKnowledge_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarKnowledgeSource" ADD CONSTRAINT "PolarKnowledgeSource_knowledgeId_fkey" FOREIGN KEY ("knowledgeId") REFERENCES "PolarKnowledge"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarKnowledgeChunk" ADD CONSTRAINT "PolarKnowledgeChunk_knowledgeId_fkey" FOREIGN KEY ("knowledgeId") REFERENCES "PolarKnowledge"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarKnowledgeChunk" ADD CONSTRAINT "PolarKnowledgeChunk_sourceId_fkey" FOREIGN KEY ("sourceId") REFERENCES "PolarKnowledgeSource"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarKnowledgeLink" ADD CONSTRAINT "PolarKnowledgeLink_knowledgeId_fkey" FOREIGN KEY ("knowledgeId") REFERENCES "PolarKnowledge"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarKnowledgeLink" ADD CONSTRAINT "PolarKnowledgeLink_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "PolarAgent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarKnowledgeLink" ADD CONSTRAINT "PolarKnowledgeLink_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "PolarProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarKnowledgeLink" ADD CONSTRAINT "PolarKnowledgeLink_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "PolarThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Grants on a collection, or a shared database connection, whose row is gone
-- (an account deleted takes its rows with it, not what was shared of them).
DELETE FROM "AccessGrant" g
    WHERE g."subjectType" = 'polar.knowledge' AND NOT EXISTS (SELECT 1 FROM "PolarKnowledge" t WHERE t."id"::text = g."subjectId");
DELETE FROM "GrantUse" g
    WHERE g."subjectType" = 'polar.knowledge' AND NOT EXISTS (SELECT 1 FROM "PolarKnowledge" t WHERE t."id"::text = g."subjectId");
DELETE FROM "AccessGrant" g
    WHERE g."subjectType" = 'data.connection' AND NOT EXISTS (SELECT 1 FROM "DataConnection" t WHERE t."id"::text = g."subjectId");
DELETE FROM "GrantUse" g
    WHERE g."subjectType" = 'data.connection' AND NOT EXISTS (SELECT 1 FROM "DataConnection" t WHERE t."id"::text = g."subjectId");

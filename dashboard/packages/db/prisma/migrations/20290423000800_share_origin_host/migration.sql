-- A shared port may belong to a virtual machine one of the servers runs.
ALTER TABLE "PortShare" ADD COLUMN IF NOT EXISTS "originHost" TEXT;

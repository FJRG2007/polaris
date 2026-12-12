-- Who a sealed (end-to-end encrypted) message names, said beside the seal by
-- the sending device: account ids and the room mention, never any words. Empty
-- on every existing row, which named nobody the server could read.
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "e2eeMentions" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
ALTER TABLE "ChatMessage" ADD COLUMN IF NOT EXISTS "e2eeRoomMention" TEXT;

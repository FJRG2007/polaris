-- Organisation (quorum) recovery of sealed chats is removed: nobody but a
-- conversation's participants may ever be able to read it. Every escrowed copy
-- is deleted - the account-key shares held for custodians, the organisation
-- recovery keys and their shares, every open request or opening, and every
-- history key sealed to an organisation recovery key (recipient `ork:<id>`).
-- The members' own envelopes and the account keys are untouched: each device
-- still holds its key, and each person saves a personal recovery kit instead.
--
-- Additive for the schema (no table or column is dropped, so a rollback to an
-- older image still boots) and safe to run twice: a second run deletes nothing.

DELETE FROM "ChatRecoveryApproval";
DELETE FROM "ChatRecoveryRequest";
DELETE FROM "ChatRecoveryShare";
DELETE FROM "ChatRecoveryKeyRelease";
DELETE FROM "ChatRecoveryKeyOpening";
DELETE FROM "ChatRecoveryKeyShare";
DELETE FROM "ChatRecoveryKey";
DELETE FROM "ChatHistoryKey" WHERE "recipient" LIKE 'ork:%';

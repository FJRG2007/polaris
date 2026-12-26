-- A mailbox can sign with pasted HTML instead of the editor's text. Every existing
-- mailbox keeps signing with the text it has.
ALTER TABLE "MailAccount" ADD COLUMN IF NOT EXISTS "signatureFormat" TEXT NOT NULL DEFAULT 'text';
ALTER TABLE "MailAccount" ADD COLUMN IF NOT EXISTS "signatureHtml" TEXT NOT NULL DEFAULT '';

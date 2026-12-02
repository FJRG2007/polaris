-- Receipt printers a till device sends to itself (USB, serial, Bluetooth, the
-- print dialog, a printer installed on the computer), Star's command set, and
-- printers with a tear bar instead of a cutter (lib/receipt-print).
--
-- Additive: four columns with defaults that keep every existing printer a
-- network ESC/POS printer with a cutter, as it was. Dropping them reverses it.

ALTER TABLE "ReceiptPrinter" ADD COLUMN IF NOT EXISTS "commandSet" TEXT NOT NULL DEFAULT 'escpos';
ALTER TABLE "ReceiptPrinter" ADD COLUMN IF NOT EXISTS "cutter" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ReceiptPrinter" ADD COLUMN IF NOT EXISTS "holder" TEXT;
ALTER TABLE "ReceiptPrinter" ADD COLUMN IF NOT EXISTS "deviceLabel" TEXT;
CREATE INDEX IF NOT EXISTS "ReceiptPrinter_holder_idx" ON "ReceiptPrinter"("holder");

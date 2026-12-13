-- One index per column the catalog table sorts by, with the id that breaks
-- ties, so a sorted page reads in order instead of sorting every match.
-- Additive and rerunnable.
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_name_id_idx" ON "ModelMarketEntry"("name", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_contextTokens_id_idx" ON "ModelMarketEntry"("contextTokens", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_maxOutputTokens_id_idx" ON "ModelMarketEntry"("maxOutputTokens", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_maxInputTokens_id_idx" ON "ModelMarketEntry"("maxInputTokens", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_priceIn_id_idx" ON "ModelMarketEntry"("priceIn", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_priceCachedIn_id_idx" ON "ModelMarketEntry"("priceCachedIn", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_priceOut_id_idx" ON "ModelMarketEntry"("priceOut", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_tokensPerSec_id_idx" ON "ModelMarketEntry"("tokensPerSec", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_license_id_idx" ON "ModelMarketEntry"("license", "id");
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_score_id_idx" ON "ModelMarketEntry"("score", "id");

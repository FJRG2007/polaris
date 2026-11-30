/**
 * Seeds the database the Polar Code browser test runs against, through the
 * product's own functions so every row is written the way the screens write it:
 *
 *   - one administrator, made the way setup makes one (`provisionUser`);
 *   - the second-factor requirement off, recorded the way the admin screen
 *     records it, so the account reaches Polar instead of the enrollment screen;
 *   - an instance model key whose endpoint is the stub model (stub/model-stub.mjs),
 *     shared with the instance, the way an administrator adds a gateway;
 *   - an API key with agents.manage for `plr run`.
 *
 * Run as a test file (it needs the `@/` alias and the app's modules), before
 * the scenarios: `vitest run --config .../vitest.config.ts seed.setup`.
 * Fixture data only; writes the ids and the CLI token to E2E_SEED_FILE.
 */

import { it } from "vitest";
import { prisma } from "@polaris/db";
import { createApiKeySchema } from "@polaris/core";
import { writeFileSync } from "node:fs";
import * as modelKeys from "@/lib/agents/model-keys";
import { GATEWAY_SLUG } from "@/lib/agents/agent-providers";
import { assignRole, createApiKey, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

it("seeds the Polar Code scenarios", { timeout: 120_000 }, async () => {
    const password = process.env.E2E_PASSWORD ?? "";
    const seedFile = process.env.E2E_SEED_FILE ?? "";
    const stubUrl = process.env.E2E_STUB_URL ?? "";
    if (password.length < 10) throw new Error("E2E_PASSWORD must be set to at least 10 characters");
    if (!seedFile) throw new Error("E2E_SEED_FILE must be set");
    if (!stubUrl) throw new Error("E2E_STUB_URL must be set");

    const auth = createAuth();
    await seedDefaultRoles();
    const { id: userId } = await provisionUser(auth, {
        email: "coder@example.com",
        name: "Coder",
        username: "coder",
        password
    });
    await setUserAdmin(userId);
    await assignRole(userId, "admin");

    const settings: Record<string, string> = {
        "security.second-factor": JSON.stringify({
            requireSecondFactor: false,
            acceptedFactors: ["totp", "email"],
            challengeConnectionSignIn: false,
            requireLoginApproval: false,
            requirePhishingResistant: "off",
            requirePhone: false,
            secondFactorRiskAccepted: { by: "polar-code e2e seed", at: new Date().toISOString() }
        })
    };
    for (const [key, value] of Object.entries(settings)) {
        await prisma.setting.upsert({ where: { key }, create: { key, value, scope: "global" }, update: { value } });
    }

    // The deployment's own key, which an administrator may point at the local
    // network (an account's own key may not: `endpointRefusal`).
    await modelKeys.setInstanceKeysShared(true);
    const key = await modelKeys.createModelKey(modelKeys.INSTANCE, {
        provider: GATEWAY_SLUG,
        name: "E2E stub model",
        secret: "e2e-stub-key-not-a-secret",
        config: { baseUrl: `${stubUrl}/v1`, model: "e2e-model" }
    });

    const cli = await createApiKey(
        userId,
        createApiKeySchema.parse({ name: "plr e2e", scopes: ["agents.read", "agents.manage"] })
    );

    writeFileSync(seedFile, `${JSON.stringify({ userId, modelKeyId: key.id, cliToken: cli.secret }, null, 4)}\n`);
    await prisma.$disconnect();
});

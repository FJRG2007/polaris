/**
 * Seeds the database the Polar Code browser test runs against, through the
 * product's own functions so every row is written the way the screens write it:
 *
 *   - one administrator, made the way setup makes one (`provisionUser`);
 *   - the second-factor requirement off, recorded the way the admin screen
 *     records it, so the account reaches Polar instead of the enrollment screen;
 *   - an instance Anthropic key, shared with the instance, the way an
 *     administrator adds one (the session image sends it to the stub model,
 *     stub/model-stub.mjs);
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
import { assignRole, createApiKey, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

it("seeds the Polar Code scenarios", { timeout: 120_000 }, async () => {
    const password = process.env.E2E_PASSWORD ?? "";
    const seedFile = process.env.E2E_SEED_FILE ?? "";
    if (password.length < 10) throw new Error("E2E_PASSWORD must be set to at least 10 characters");
    if (!seedFile) throw new Error("E2E_SEED_FILE must be set");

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
        // Seasons follow the runner's clock and can cover what is pressed.
        "seasonal.enabled": "off",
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

    // The deployment's Anthropic key, shared with the instance, the way an
    // administrator adds one. Claude Code gets it as ANTHROPIC_API_KEY; the
    // session image this run builds points it at the stub
    // (.github/workflows/polar-code-e2e.yml), since Polaris hands Claude Code no
    // endpoint of its own.
    await modelKeys.setInstanceKeysShared(true);
    const key = await modelKeys.createModelKey(modelKeys.INSTANCE, {
        provider: "anthropic",
        name: "E2E stub model",
        secret: "sk-ant-e2e-stub-key-not-a-secret",
        config: {}
    });

    // Codex's key, and the deployment's own model endpoint the native agent
    // reaches through Polaris's gateway: both end at the stub. The OpenAI key is
    // sent to the stub by the session image (`OPENAI_BASE_URL`, the workflow);
    // the endpoint's address is Polaris's own call to it, so it is set here.
    const stub = process.env.E2E_STUB_URL ?? "";
    if (!stub) throw new Error("E2E_STUB_URL must be set");
    await modelKeys.createModelKey(modelKeys.INSTANCE, {
        provider: "openai",
        name: "E2E stub OpenAI key",
        secret: "sk-e2e-stub-openai-key-not-a-secret",
        config: {}
    });
    await modelKeys.createModelKey(modelKeys.INSTANCE, {
        provider: "enigma",
        name: "E2E stub endpoint",
        secret: "e2e-stub-endpoint-not-a-secret",
        config: { baseUrl: `${stub}/v1`, model: "e2e-model", context: 100_000, maxOutput: 8_000 }
    });

    const cli = await createApiKey(
        userId,
        createApiKeySchema.parse({ name: "plr e2e", scopes: ["agents.read", "agents.manage"] })
    );

    writeFileSync(seedFile, `${JSON.stringify({ userId, modelKeyId: key.id, cliToken: cli.secret }, null, 4)}\n`);
    await prisma.$disconnect();
});

/**
 * Seeds the database the Polar screen tour runs against, through the product's
 * own functions: two administrators (one reading English, one Spanish), the
 * instance keys that end at the scripted model, an API key each to start Code
 * sessions with, and one knowledge collection each so that screen is not empty.
 *
 * Fixture data only. `vitest run --config .../vitest.config.ts seed.setup`.
 */

import { it } from "vitest";
import { prisma } from "@polaris/db";
import { writeFileSync } from "node:fs";
import { createApiKeySchema } from "@polaris/core";
import * as modelKeys from "@/lib/agents/model-keys";
import * as knowledge from "@/lib/polar/knowledge/service";
import { readPolarPolicy, savePolarPolicy } from "@/lib/polar/access";
import { assignRole, createApiKey, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

const PEOPLE = [
    { username: "tour", name: "Tour Guide", locale: "en-US", collection: "Office handbook" },
    { username: "gira", name: "Guia de Gira", locale: "es-ES", collection: "Manual de la oficina" }
] as const;

it("seeds the Polar tour", { timeout: 120_000 }, async () => {
    const password = process.env.E2E_PASSWORD ?? "";
    const seedFile = process.env.E2E_SEED_FILE ?? "";
    const stub = process.env.E2E_STUB_LOCAL_URL ?? "";
    if (password.length < 10) throw new Error("E2E_PASSWORD must be set to at least 10 characters");
    if (!seedFile || !stub) throw new Error("E2E_SEED_FILE and E2E_STUB_LOCAL_URL must be set");

    const auth = createAuth();
    await seedDefaultRoles();
    const factor = JSON.stringify({
        requireSecondFactor: false,
        acceptedFactors: ["totp", "email"],
        challengeConnectionSignIn: false,
        requireLoginApproval: false,
        requirePhishingResistant: "off",
        requirePhone: false,
        secondFactorRiskAccepted: { by: "polar tour seed", at: new Date().toISOString() }
    });
    await prisma.setting.upsert({
        where: { key: "security.second-factor" },
        create: { key: "security.second-factor", value: factor, scope: "global" },
        update: { value: factor }
    });

    const ids: Record<string, string> = {};
    for (const person of PEOPLE) {
        const { id } = await provisionUser(auth, {
            email: `${person.username}@example.com`,
            name: person.name,
            username: person.username,
            password
        });
        await setUserAdmin(id);
        await assignRole(id, "admin");
        await prisma.user.update({ where: { id }, data: { locale: person.locale } });
        const collection = await knowledge.createKnowledge(id, null, {
            name: person.collection,
            description: "Fixture collection"
        });
        await knowledge.addSource(id, collection, {
            kind: "text",
            title: "Opening hours",
            text: "The office opens at nine and closes at five, Monday to Friday."
        });
        ids[person.username] = id;
    }

    // The tour's own connector answers on this machine (`POST /mcp` of the stub).
    const policy = await readPolarPolicy();
    await savePolarPolicy({
        ...policy,
        connectors: { ...policy.connectors, privateNetwork: true }
    });
    await modelKeys.setInstanceKeysShared(true);
    // Claude Code in a session and the second model of the chat: the dashboard
    // and the session image point Anthropic's address at the scripted model.
    await modelKeys.createModelKey(modelKeys.INSTANCE, {
        provider: "anthropic",
        name: "Tour model B",
        secret: "sk-ant-tour-not-a-secret",
        config: {}
    });
    // Something to hear with, so voice mode can be opened. It is never called:
    // the tour's browser refuses the microphone.
    await modelKeys.createModelKey(modelKeys.INSTANCE, {
        provider: "deepgram",
        name: "Tour speech",
        secret: "tour-speech-not-a-secret",
        config: {}
    });
    // Two keys of one endpoint, so a refusal has somewhere to rotate to.
    for (const name of ["one", "two"]) {
        await modelKeys.createModelKey(modelKeys.INSTANCE, {
            provider: "enigma",
            name: `Tour endpoint ${name}`,
            secret: `tour-endpoint-key-${name}-not-a-secret`,
            config: { baseUrl: `${stub}/v1`, model: "e2e-model", context: 100_000, maxOutput: 8_000 }
        });
    }

    const sessionKey = (person: string) =>
        createApiKey(ids[person]!, createApiKeySchema.parse({ name: person, scopes: ["agents.read", "agents.manage"] }));
    const [cli, spanish] = [await sessionKey("tour"), await sessionKey("gira")];
    const seed = { userId: ids.tour, cliToken: cli.secret, userIdEs: ids.gira, cliTokenEs: spanish.secret };
    writeFileSync(seedFile, `${JSON.stringify(seed, null, 4)}\n`);
    await prisma.$disconnect();
});

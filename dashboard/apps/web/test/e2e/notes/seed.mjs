/**
 * Seeds the database the notes browser test runs against: one account, made
 * the way the setup and invite flows make one (`provisionUser`), and the two
 * notes the move and link scenarios start from.
 *
 * Fixture data only. Reads POLARIS_* from the environment and E2E_PASSWORD for
 * the account; writes the ids to E2E_SEED_FILE.
 *
 *   node apps/web/test/e2e/notes/seed.mjs
 */

import { prisma } from "@polaris/db";
import { writeFileSync } from "node:fs";
import { assignRole, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

const password = process.env.E2E_PASSWORD ?? "";
const seedFile = process.env.E2E_SEED_FILE ?? "";
if (password.length < 10) throw new Error("E2E_PASSWORD must be set to at least 10 characters");
if (!seedFile) throw new Error("E2E_SEED_FILE must be set");

const auth = createAuth();
await seedDefaultRoles();

const { id: writer } = await provisionUser(auth, {
    email: "writer@example.com",
    name: "Writer",
    username: "writer",
    password
});
await setUserAdmin(writer);
await assignRole(writer, "admin");

const parent = await prisma.note.create({
    data: { userId: writer, title: "Parent page", body: "The page others go under." },
    select: { id: true }
});
const child = await prisma.note.create({
    data: { userId: writer, title: "Child page", body: "Starts at the top level." },
    select: { id: true }
});

// A fresh instance asks every account to arm a second factor first
// (INSTANCE_SECURITY_DEFAULTS); that screen is not what this test measures, so
// the requirement is off, recorded the way the admin screen records it.
const settings = {
    // Seasons follow the runner's clock and can cover what is pressed.
    "seasonal.enabled": "off",
    "security.second-factor": JSON.stringify({
        requireSecondFactor: false,
        acceptedFactors: ["totp", "email"],
        challengeConnectionSignIn: false,
        requireLoginApproval: false,
        requirePhishingResistant: "off",
        requirePhone: false,
        secondFactorRiskAccepted: { by: "notes e2e seed", at: new Date().toISOString() }
    })
};
for (const [key, value] of Object.entries(settings)) {
    await prisma.setting.upsert({ where: { key }, create: { key, value, scope: "global" }, update: { value } });
}

writeFileSync(seedFile, `${JSON.stringify({ writer, notes: { parent: parent.id, child: child.id } }, null, 4)}\n`);
await prisma.$disconnect();
console.log("Seeded one account and two notes.");

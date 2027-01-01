/**
 * Seeds the database the sealed chat browser test runs against: the accounts,
 * the conversations, and the end-to-end encryption pilot turned on for the
 * conversations that are meant to be sealed.
 *
 * Accounts are made the way the setup and invite flows make them
 * (`provisionUser`), so the password the browser types is checked by the same
 * hasher a real sign-in uses. Conversations are written the way
 * `chat-service.ts` writes a direct message and a group.
 *
 *   javier  admin, the sender in every scenario
 *   demo    has keys: signs in before the timing and reload scenarios
 *   nova    never opens chat until Javier has already written to them
 *   iris    the same, for the read receipt scenario
 *   ada/ben   late-device.e2e.ts: Ada seals before her account has a key; their
 *             phones, signed in before either key existed, open it later
 *   cleo/dax  late-device.e2e.ts: Dax's phone session predates his key
 *   eli/fay   late-device.e2e.ts: two of Fay's devices open the chat at once
 *   gus/hana  device-trust.e2e.ts: Gus's phone gets his key from his computer (convenient)
 *   ivo/june  device-trust.e2e.ts: Ivo approves his phone from his computer (strict)
 *   kim/leo   device-trust.e2e.ts: Kim's phone waits for her closed computer (convenient)
 *   kai/lea   receipts.e2e.ts: Kai watches the ticks while Lea reads on her phone
 *   mia/noa   lifecycle.e2e.ts: a timer, clearing and deleting a sealed one-to-one
 *   oli/pia/rex  lifecycle.e2e.ts: three accounts in one sealed group
 *   una/vic   edge-cases.e2e.ts: the network cut mid-send and mid-upload
 *   wes/xia   edge-cases.e2e.ts: Wes loses his only device, restores from his kit, rotates his key
 *   yan/zoe/ari  edge-cases.e2e.ts: Ari is removed from a sealed group; Zoe's laptop is away meanwhile
 *   cal/dan   calls.e2e.ts: an encrypted call between two devices, joined mid-call and switched
 *   eva/hal   edge-cases.e2e.ts: Eva edits one sealed message from two devices at once
 *   tom       drive-large.e2e.ts: Tom uploads a multi-GB file to his encrypted Drive and downloads it
 *   uma/ted   desktop.e2e.ts: Uma in the desktop app, Ted on a computer's browser and his phone
 *   abe/bea   native-app.e2e.ts: Abe in the Android app on an emulator, Bea in a browser
 *   gia/huw/quin  call-join.e2e.ts: a one-to-one call answered, and a third joining a group call
 *
 * Fixture data only. Reads POLARIS_* from the environment and E2E_PASSWORD for
 * every account; writes the ids to E2E_SEED_FILE.
 *
 *   node apps/web/test/e2e/chat-e2ee/seed.mjs
 */

import { prisma } from "@polaris/db";
import { writeFileSync } from "node:fs";
import { dmKeyFor } from "@polaris/core";
import { assignRole, createAuth, provisionUser, seedDefaultRoles, setUserAdmin } from "@polaris/auth";

const password = process.env.E2E_PASSWORD ?? "";
const seedFile = process.env.E2E_SEED_FILE ?? "";
if (password.length < 10) throw new Error("E2E_PASSWORD must be set to at least 10 characters");
if (!seedFile) throw new Error("E2E_SEED_FILE must be set");

const PEOPLE = [
    { key: "javier", name: "Javier", admin: true },
    { key: "demo", name: "Demo", admin: false },
    { key: "nova", name: "Nova", admin: false },
    { key: "iris", name: "Iris", admin: false },
    { key: "ada", name: "Ada", admin: false },
    { key: "ben", name: "Ben", admin: false },
    { key: "cleo", name: "Cleo", admin: false },
    { key: "dax", name: "Dax", admin: false },
    { key: "eli", name: "Eli", admin: false },
    { key: "fay", name: "Fay", admin: false },
    { key: "gus", name: "Gus", admin: false },
    { key: "hana", name: "Hana", admin: false },
    { key: "ivo", name: "Ivo", admin: false },
    { key: "june", name: "June", admin: false },
    { key: "kim", name: "Kim", admin: false },
    { key: "leo", name: "Leo", admin: false },
    { key: "kai", name: "Kai", admin: false },
    { key: "lea", name: "Lea", admin: false },
    { key: "mia", name: "Mia", admin: false },
    { key: "noa", name: "Noa", admin: false },
    { key: "oli", name: "Oli", admin: false },
    { key: "pia", name: "Pia", admin: false },
    { key: "rex", name: "Rex", admin: false },
    { key: "una", name: "Una", admin: false },
    { key: "vic", name: "Vic", admin: false },
    { key: "wes", name: "Wes", admin: false },
    { key: "xia", name: "Xia", admin: false },
    { key: "yan", name: "Yan", admin: false },
    { key: "zoe", name: "Zoe", admin: false },
    { key: "ari", name: "Ari", admin: false },
    { key: "cal", name: "Cal", admin: false },
    { key: "dan", name: "Dan", admin: false },
    { key: "eva", name: "Eva", admin: false },
    { key: "hal", name: "Hal", admin: false },
    { key: "tom", name: "Tom", admin: false },
    { key: "uma", name: "Uma", admin: false },
    { key: "ted", name: "Ted", admin: false },
    { key: "abe", name: "Abe", admin: false },
    { key: "bea", name: "Bea", admin: false },
    { key: "gia", name: "Gia", admin: false },
    { key: "huw", name: "Huw", admin: false },
    { key: "quin", name: "Quin", admin: false }
];

const auth = createAuth();
await seedDefaultRoles();

/** @type {Record<string, string>} */
const ids = {};
for (const person of PEOPLE) {
    const { id } = await provisionUser(auth, {
        email: `${person.key}@example.com`,
        name: person.name,
        username: person.key,
        password
    });
    if (person.admin) {
        await setUserAdmin(id);
        await assignRole(id, "admin");
    } else {
        await assignRole(id, "member");
    }
    ids[person.key] = id;
}

/** A one-to-one, as `chat-service.ts` opens one. */
async function directMessage(a, b) {
    const channel = await prisma.chatChannel.create({
        data: {
            kind: "dm",
            name: "",
            private: true,
            dmKey: dmKeyFor([a, b]),
            lastMessageAt: new Date(),
            createdById: a,
            members: { createMany: { data: [{ userId: a }, { userId: b }] } }
        },
        select: { id: true }
    });
    return channel.id;
}

/** A private group, as `createGroup` makes one. */
async function group(name, owner, others) {
    const channel = await prisma.chatChannel.create({
        data: {
            kind: "group",
            name,
            private: true,
            lastMessageAt: new Date(),
            createdById: owner,
            ownerId: owner,
            members: { createMany: { data: [owner, ...others].map((userId) => ({ userId })) } }
        },
        select: { id: true }
    });
    return channel.id;
}

const channels = {
    // Sealed from the start: in the pilot list below.
    sealed: await directMessage(ids.javier, ids.demo),
    late: await directMessage(ids.javier, ids.nova),
    receipts: await directMessage(ids.javier, ids.iris),
    // Never in the pilot: the plain baseline the sealed timing is measured against.
    plain: await group("Plain baseline", ids.javier, [ids.demo]),
    // Put into the pilot by the test itself, through the switch on its details.
    switched: await group("Switch test", ids.javier, [ids.demo]),
    // Sealed from the start, with a third member: what a sealed group carries.
    sealedGroup: await group("Sealed group", ids.javier, [ids.demo, ids.iris]),
    // Sealed from the start, each with accounts of its own (late-device.e2e.ts, BUG-0232).
    keyLater: await directMessage(ids.ada, ids.ben),
    oldSession: await directMessage(ids.cleo, ids.dax),
    together: await directMessage(ids.eli, ids.fay),
    // device-trust.e2e.ts: a new device of an account reaching its key.
    convenient: await directMessage(ids.gus, ids.hana),
    strict: await directMessage(ids.ivo, ids.june),
    offline: await directMessage(ids.kim, ids.leo),
    // receipts.e2e.ts: the ticks of a sealed one-to-one, against a plain conversation of the same two.
    receiptsSealed: await directMessage(ids.kai, ids.lea),
    receiptsPlain: await group("Receipts baseline", ids.kai, [ids.lea]),
    // lifecycle.e2e.ts: what happens to a sealed one-to-one over time, and a group of three accounts.
    lifecycle: await directMessage(ids.mia, ids.noa),
    trio: await group("Sealed trio", ids.oli, [ids.pia, ids.rex]),
    cut: await directMessage(ids.una, ids.vic),
    lost: await directMessage(ids.wes, ids.xia),
    edgeGroup: await group("Sealed edge group", ids.yan, [ids.zoe, ids.ari]),
    call: await directMessage(ids.cal, ids.dan),
    edits: await directMessage(ids.eva, ids.hal),
    desktop: await directMessage(ids.uma, ids.ted),
    native: await directMessage(ids.abe, ids.bea),
    // call-join.e2e.ts: a one-to-one call answered, and a group call joined.
    joinDirect: await directMessage(ids.gia, ids.huw),
    joinGroup: await group("Join group", ids.gia, [ids.huw, ids.quin])
};

// Cal and Dan are friends: a one-to-one call rings only someone whose "who can
// call me" lets the caller in, and friends is what it allows when never changed.
await prisma.friendship.create({ data: { requesterId: ids.cal, addresseeId: ids.dan, status: "accepted", respondedAt: new Date() } });

// The rollout in "Test in chosen chats", and the chats chosen (pilot.ts, flag.ts).
const settings = {
    // The season follows the runner's clock, and New Year takes the screen over
    // what these scenarios press: off, the way the admin screen turns it off.
    "seasonal.enabled": "off",
    "chat.e2ee.rollout": "pilot",
    "chat.e2ee.pilotChannels": JSON.stringify([
        channels.sealed,
        channels.late,
        channels.receipts,
        channels.sealedGroup,
        channels.keyLater,
        channels.oldSession,
        channels.together,
        channels.convenient,
        channels.strict,
        channels.offline,
        channels.receiptsSealed,
        channels.lifecycle,
        channels.trio,
        channels.cut,
        channels.lost,
        channels.edgeGroup,
        channels.call,
        channels.edits,
        channels.desktop,
        channels.native
    ]),
    // A fresh instance asks every account to arm a second factor before it can
    // use Polaris (INSTANCE_SECURITY_DEFAULTS), so a seeded account would stop at
    // that enrollment screen and never reach Chat. The second step is not what
    // these scenarios measure; switch the requirement off, recorded the way the
    // admin screen records it (packages/core/src/schemas/instance-security.ts).
    "security.second-factor": JSON.stringify({
        requireSecondFactor: false,
        acceptedFactors: ["totp", "email"],
        challengeConnectionSignIn: false,
        requireLoginApproval: false,
        requirePhishingResistant: "off",
        requirePhone: false,
        secondFactorRiskAccepted: { by: "chat-e2ee seed", at: new Date().toISOString() }
    })
};
// call-join.e2e.ts rings Huw from Gia, who are not friends: ringing starts at
// friends by default, so Huw lets anybody call him.
for (const userId of [ids.huw, ids.quin]) {
    await prisma.userPrivacy.upsert({ where: { userId }, create: { userId, calls: "everyone" }, update: { calls: "everyone" } });
}

for (const [key, value] of Object.entries(settings)) {
    await prisma.setting.upsert({ where: { key }, create: { key, value, scope: "global" }, update: { value } });
}

writeFileSync(seedFile, `${JSON.stringify({ users: ids, channels }, null, 4)}\n`);
await prisma.$disconnect();
console.log(`Seeded ${PEOPLE.length} accounts and ${Object.keys(channels).length} conversations.`);

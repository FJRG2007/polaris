import { describe, expect, it } from "vitest";
import * as keys from "../src/drive-keys";
import { accountPublicKeys, generateAccountKey } from "../src/account-key";

const fail = (promise: Promise<unknown>) => expect(promise).rejects.toBeInstanceOf(keys.DriveKeyError);

describe("the Drive key", () => {
    it("is sealed under the account key, bound to the account and both versions", async () => {
        const ak = generateAccountKey();
        const dk = keys.generateDriveKey();
        const binding = { userId: "u1", dkVersion: 1, akVersion: 3 };
        const envelope = await keys.sealDriveKey(ak, dk, binding);
        expect(await keys.openDriveKey(ak, envelope, binding)).toEqual(dk);
        await fail(keys.openDriveKey(generateAccountKey(), envelope, binding));
        await fail(keys.openDriveKey(ak, envelope, { ...binding, userId: "u2" }));
        await fail(keys.openDriveKey(ak, envelope, { ...binding, dkVersion: 2 }));
        await fail(keys.openDriveKey(ak, envelope, { ...binding, akVersion: 4 }));
    });

    it("derives pairs of its own, unlike the account key's even from the same bytes", async () => {
        const secret = keys.generateDriveKey();
        const drive = await keys.drivePublicKeys(secret);
        const account = await accountPublicKeys(secret);
        expect(drive.signPublicKey).not.toEqual(account.signPublicKey);
        expect(drive.hpkePublicKey).not.toEqual(account.hpkePublicKey);
        expect(await keys.drivePublicKeys(secret)).toEqual(drive);
    });
});

describe("folder, content and share keys", () => {
    it("wraps a child folder's key under its parent's, bound to node, parent and version", async () => {
        const parent = keys.generateFolderKey();
        const child = keys.generateFolderKey();
        const binding = { nodeId: "n1", parentId: "p1", keyVersion: 1 };
        const wrapped = await keys.wrapFolderKey(parent, child, binding);
        expect(await keys.unwrapFolderKey(parent, wrapped, binding)).toEqual(child);
        await fail(keys.unwrapFolderKey(keys.generateFolderKey(), wrapped, binding));
        await fail(keys.unwrapFolderKey(parent, wrapped, { ...binding, parentId: "p2" }));
        await fail(keys.unwrapFolderKey(parent, wrapped, { ...binding, nodeId: "n2" }));
        await fail(keys.unwrapFolderKey(parent, wrapped, { ...binding, keyVersion: 2 }));
    });

    it("never lets a content key wrap be read as a folder key wrap", async () => {
        const folder = keys.generateFolderKey();
        const wrapped = await keys.wrapContentKey(folder, keys.generateFolderKey(), { nodeId: "n1", versionId: "1", keyVersion: 1 });
        expect((await keys.unwrapContentKey(folder, wrapped, { nodeId: "n1", versionId: "1", keyVersion: 1 })).length).toBe(32);
        await fail(keys.unwrapFolderKey(folder, wrapped, { nodeId: "n1", parentId: "1", keyVersion: 1 }));
    });

    it("seals a share to the recipient's Drive key, and only for that recipient and node", async () => {
        const recipient = keys.generateDriveKey();
        const { hpkePublicKey } = await keys.drivePublicKeys(recipient);
        const { privateKey } = await keys.driveHpkeKeyPair(recipient);
        const folderKey = keys.generateFolderKey();
        const binding = { nodeId: "n1", recipientId: "bob", keyVersion: 2 };
        const envelope = await keys.sealFolderKeyTo(hpkePublicKey, folderKey, "share", binding);
        expect(await keys.openFolderKeyFrom(privateKey, envelope, "share", binding)).toEqual(folderKey);
        await fail(keys.openFolderKeyFrom(privateKey, envelope, "share", { ...binding, recipientId: "eve" }));
        await fail(keys.openFolderKeyFrom(privateKey, envelope, "root", binding));
        const other = await keys.driveHpkeKeyPair(keys.generateDriveKey());
        await fail(keys.openFolderKeyFrom(other.privateKey, envelope, "share", binding));
    });
});

describe("a wiped key", () => {
    it("is never sealed under nor sealed, so a key zeroed mid-write cannot publish what it guards", async () => {
        const wiped = new Uint8Array(32);
        const binding = { nodeId: "n1", parentId: "root", keyVersion: 1 };
        await expect(keys.wrapFolderKey(wiped, keys.generateFolderKey(), binding)).rejects.toThrow(RangeError);
        await expect(keys.wrapFolderKey(keys.generateFolderKey(), wiped, binding)).rejects.toThrow(RangeError);
        await expect(keys.wrapContentKey(wiped, keys.generateFolderKey(), { nodeId: "n1", versionId: "v1", keyVersion: 1 })).rejects.toThrow(RangeError);
        await expect(keys.sealMetadata(wiped, "n1", { name: "secret.pdf" })).rejects.toThrow(RangeError);
        await expect(keys.nameTag(wiped, "secret.pdf")).rejects.toThrow(RangeError);
    });
});

describe("names and metadata", () => {
    it("seals a name with its metadata, padded so close lengths look alike", async () => {
        const folder = keys.generateFolderKey();
        const meta = { name: "Quarterly report.pdf", size: 12345, mimeType: "application/pdf", modifiedAt: 1_700_000_000_000 };
        const sealed = await keys.sealMetadata(folder, "n1", meta);
        expect(await keys.openMetadata(folder, "n1", sealed)).toEqual(meta);
        expect((await keys.sealMetadata(folder, "n1", { name: "a" })).length).toBe((await keys.sealMetadata(folder, "n1", { name: "abcd" })).length);
        await fail(keys.openMetadata(folder, "n2", sealed));
        await fail(keys.openMetadata(keys.generateFolderKey(), "n1", sealed));
        const flipped = sealed.slice();
        flipped[20]! ^= 1;
        await fail(keys.openMetadata(folder, "n1", flipped));
    });

    it("tags names so the server sees only that two names in one folder are equal", async () => {
        const folder = keys.generateFolderKey();
        expect(await keys.nameTag(folder, "Report.PDF")).toEqual(await keys.nameTag(folder, "report.pdf"));
        expect(await keys.nameTag(folder, "Café")).toEqual(await keys.nameTag(folder, "Café"));
        expect(await keys.nameTag(folder, "a")).not.toEqual(await keys.nameTag(folder, "b"));
        expect(await keys.nameTag(keys.generateFolderKey(), "a")).not.toEqual(await keys.nameTag(folder, "a"));
    });

    it("gives each index epoch its own key", async () => {
        const folder = keys.generateFolderKey();
        expect(await keys.indexKey(folder, 1)).not.toEqual(await keys.indexKey(folder, 2));
    });
});

describe("signed records", () => {
    it("verifies the writer's signature and refuses any change to the record or the signer", async () => {
        const dk = keys.generateDriveKey();
        const { privateKey, publicKey } = await keys.driveSigningKeyPair(dk);
        const fields = ["n1", "v1", 1000, new Uint8Array(32)];
        const signature = await keys.signDriveRecord(privateKey, "version", fields);
        expect(await keys.verifyDriveRecord(publicKey, signature, "version", fields)).toBe(true);
        expect(await keys.verifyDriveRecord(publicKey, signature, "folder", fields)).toBe(false);
        expect(await keys.verifyDriveRecord(publicKey, signature, "version", ["n1", "v1", 1001, new Uint8Array(32)])).toBe(false);
        const other = await keys.driveSigningKeyPair(keys.generateDriveKey());
        expect(await keys.verifyDriveRecord(other.publicKey, signature, "version", fields)).toBe(false);
    });
});

describe("the root envelope signature", () => {
    it("verifies only for the account, Drive key version and envelope it was made over, and only under DK's key", async () => {
        const dk = keys.generateDriveKey();
        const published = await keys.drivePublicKeys(dk);
        const { privateKey } = await keys.driveSigningKeyPair(dk);
        const envelope = await keys.sealFolderKeyTo(published.hpkePublicKey, keys.generateFolderKey(), "root", { nodeId: "root", recipientId: "u1", keyVersion: 1 });
        const binding = { userId: "u1", dkVersion: 1 };
        const signature = await keys.signRootEnvelope(privateKey, binding, envelope);
        expect(await keys.verifyRootEnvelope(published.signPublicKey, signature, binding, envelope)).toBe(true);
        expect(await keys.verifyRootEnvelope(published.signPublicKey, signature, { ...binding, userId: "u2" }, envelope)).toBe(false);
        expect(await keys.verifyRootEnvelope(published.signPublicKey, signature, { ...binding, dkVersion: 2 }, envelope)).toBe(false);
        const other = await keys.sealFolderKeyTo(published.hpkePublicKey, keys.generateFolderKey(), "root", { nodeId: "root", recipientId: "u1", keyVersion: 1 });
        expect(await keys.verifyRootEnvelope(published.signPublicKey, signature, binding, other)).toBe(false);
        const stranger = await keys.drivePublicKeys(keys.generateDriveKey());
        expect(await keys.verifyRootEnvelope(stranger.signPublicKey, signature, binding, envelope)).toBe(false);
        // A folder record's signature is not a root signature, even over the same bytes.
        const asFolder = await keys.signDriveRecord(privateKey, "folder", ["u1", 1, envelope]);
        expect(await keys.verifyRootEnvelope(published.signPublicKey, asFolder, binding, envelope)).toBe(false);
    });
});

describe("agent grants", () => {
    it("opens the sealed key only with the grant's private key, for that grant and item", async () => {
        const pair = await keys.generateGrantKeyPair();
        const key = keys.generateFolderKey();
        const binding = { grantId: "g1", nodeId: "n1" };
        const envelope = await keys.sealKeyToGrant(pair.publicKey, key, binding);
        expect(await keys.openKeyFromGrant(pair.privateKey, envelope, binding)).toEqual(key);
        await fail(keys.openKeyFromGrant(pair.privateKey, envelope, { ...binding, nodeId: "n2" }));
        await fail(keys.openKeyFromGrant(pair.privateKey, envelope, { ...binding, grantId: "g2" }));
        const other = await keys.generateGrantKeyPair();
        await fail(keys.openKeyFromGrant(other.privateKey, envelope, binding));
    });
});

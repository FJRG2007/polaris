import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { SmbDriver, type SmbSession } from "../../src/drivers/smb.js";

/** An SMB session that records what `createReadStream` was asked to open with. */
function sessionRecording(
    calls: Array<{ path: string; options?: { start?: number; end?: number } }>
) {
    const session: Pick<SmbSession, "createReadStream"> = {
        async createReadStream(path, options) {
            calls.push({ path, options });
            return Readable.from(Buffer.from("data"));
        }
    };
    return session as SmbSession;
}

function driverOn(session: SmbSession): SmbDriver {
    const driver = new SmbDriver({ id: "test", session: async () => session });
    (driver as unknown as { client: SmbSession }).client = session;
    return driver;
}

describe("smb driver reading a range", () => {
    it("declares it can read at an offset", () => {
        const driver = driverOn(sessionRecording([]));
        expect(driver.capabilities.randomRead).toBe(true);
    });

    it("passes a seek's start and end through to the client's read", async () => {
        const calls: Array<{ path: string; options?: { start?: number; end?: number } }> = [];
        const driver = driverOn(sessionRecording(calls));
        await driver.readStream("clip.mp4", { start: 100, end: 199 });
        expect(calls).toEqual([{ path: "clip.mp4", options: { start: 100, end: 199 } }]);
    });

    it("opens the whole file with no options when asked for no range", async () => {
        const calls: Array<{ path: string; options?: { start?: number; end?: number } }> = [];
        const driver = driverOn(sessionRecording(calls));
        await driver.readStream("clip.mp4");
        expect(calls).toEqual([{ path: "clip.mp4", options: undefined }]);
    });
});

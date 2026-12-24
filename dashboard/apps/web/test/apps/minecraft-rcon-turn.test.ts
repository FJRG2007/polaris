/**
 * The game answers every RCON connection out of one shared buffer, so two commands
 * in flight at once can each read the other's answer. Every command Polaris sends
 * to one server therefore waits for the one before it - and a failed command must
 * not stop the ones behind it.
 */

import { describe, expect, it } from "vitest";
import { inBackground, inRconTurn } from "@polaris-app/game-servers/src/lib/minecraft/rcon-turn";

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("one RCON exchange at a time", () => {
    it("runs a server's commands one after the other, in the order they were sent", async () => {
        const seen: string[] = [];
        let open = 0;
        let most = 0;
        const command = (name: string, ms: number) =>
            inRconTurn("server-a", async () => {
                open += 1;
                most = Math.max(most, open);
                seen.push(`${name} start`);
                await later(ms);
                seen.push(`${name} end`);
                open -= 1;
                return name;
            });
        const answers = await Promise.all([command("one", 20), command("two", 1), command("three", 5)]);
        expect(answers).toEqual(["one", "two", "three"]);
        expect(most).toBe(1);
        expect(seen).toEqual(["one start", "one end", "two start", "two end", "three start", "three end"]);
    });

    it("keeps going after a command that failed, and hands that failure to its own caller", async () => {
        const failed = inRconTurn("server-b", async () => {
            throw new Error("The server did not answer in time");
        });
        const next = inRconTurn("server-b", async () => "answered");
        await expect(failed).rejects.toThrow("did not answer");
        await expect(next).resolves.toBe("answered");
    });

    it("does not make two different servers wait for each other", async () => {
        let other = false;
        const slow = inRconTurn("server-c", async () => {
            await later(30);
            return other;
        });
        await inRconTurn("server-d", async () => {
            other = true;
        });
        expect(await slow).toBe(true);
    });
});

/**
 * A bag read opened while a scheduled pass was sending hundreds of probes waited
 * for the whole pass, timed out, and fell back to a copy (BUG-0355). What a person
 * asks for goes ahead of queued background turns, without ever cutting one.
 */
describe("interactive turns go first", () => {
    it("runs a person's turn before background turns that were queued earlier", async () => {
        const seen: string[] = [];
        const slice = (name: string) =>
            inBackground(() =>
                inRconTurn("server-e", async () => {
                    seen.push(`${name} start`);
                    await later(5);
                    seen.push(`${name} end`);
                })
            );
        const pass = [slice("bg1"), slice("bg2"), slice("bg3")];
        await later(1);
        const read = inRconTurn("server-e", async () => {
            seen.push("read");
        });
        await Promise.all([...pass, read]);
        expect(seen).toEqual(["bg1 start", "bg1 end", "read", "bg2 start", "bg2 end", "bg3 start", "bg3 end"]);
    });

    it("never starves background work behind a stream of interactive turns", async () => {
        const seen: string[] = [];
        const turn = (name: string) =>
            inRconTurn("server-f", async () => {
                seen.push(name);
                await later(1);
            });
        const first = turn("i0");
        const background = inBackground(() => inRconTurn("server-f", async () => void seen.push("bg")));
        const rest = Array.from({ length: 8 }, (_, index) => turn(`i${index + 1}`));
        await Promise.all([first, background, ...rest]);
        expect(seen.indexOf("bg")).toBeGreaterThan(0);
        expect(seen.indexOf("bg")).toBeLessThanOrEqual(5);
    });

    it("keeps the priority of the caller for turns its work starts later", async () => {
        const seen: string[] = [];
        const hold = inRconTurn("server-g", () => later(10).then(() => void seen.push("hold")));
        const background = inBackground(async () => {
            await later(1);
            return inRconTurn("server-g", async () => void seen.push("bg"));
        });
        await later(3);
        const read = inRconTurn("server-g", async () => void seen.push("read"));
        await Promise.all([hold, background, read]);
        expect(seen).toEqual(["hold", "read", "bg"]);
    });

    it("does not hand a background turn's priority to the interactive turn that runs after it", async () => {
        const seen: string[] = [];
        const slice = (name: string) =>
            inBackground(() =>
                inRconTurn("server-h", async () => {
                    seen.push(name);
                    await later(5);
                })
            );
        const first = slice("bg1");
        let followUp: Promise<void> | undefined;
        const read = inRconTurn("server-h", async () => {
            seen.push("read");
            setTimeout(() => (followUp = inRconTurn("server-h", async () => void seen.push("follow-up"))), 0);
            await later(5);
        });
        const rest = [slice("bg2"), slice("bg3")];
        await Promise.all([first, read, ...rest]);
        await followUp;
        expect(seen).toEqual(["bg1", "read", "follow-up", "bg2", "bg3"]);
    });
});

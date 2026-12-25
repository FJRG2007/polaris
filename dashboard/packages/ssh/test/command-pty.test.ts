import type { Client } from "ssh2";
import { describe, expect, it, vi } from "vitest";
import { openCommandPty, quoteWord } from "../src/exec";

function fakeClient() {
    const exec = vi.fn((_line: string, _options: unknown, cb: (error: Error | undefined, channel: unknown) => void) =>
        cb(undefined, { channel: 1 })
    );
    return { client: { exec } as unknown as Client, exec };
}

describe("quoteWord", () => {
    it("keeps every character literal, a single quote included", () => {
        expect(quoteWord("plain")).toBe("'plain'");
        expect(quoteWord("it's")).toBe(`'it'"'"'s'`);
        expect(quoteWord("$(reboot); `id`")).toBe("'$(reboot); `id`'");
    });
});

describe("openCommandPty", () => {
    it("runs the quoted words in a PTY", async () => {
        const { client, exec } = fakeClient();
        await openCommandPty(client, ["incus", "console", "web-1"], { cols: 120, rows: 40 });
        expect(exec.mock.calls[0]?.[0]).toBe("'incus' 'console' 'web-1'");
        expect(exec.mock.calls[0]?.[1]).toEqual({ pty: { term: "xterm-256color", cols: 120, rows: 40 } });
    });

    it("goes through sudo that never prompts when asked to run as root", async () => {
        const { client, exec } = fakeClient();
        await openCommandPty(client, ["incus", "console", "a;b"], { root: true });
        expect(exec.mock.calls[0]?.[0]).toBe("'sudo' '-n' '--' 'incus' 'console' 'a;b'");
    });

    it("refuses an empty command", async () => {
        const { client } = fakeClient();
        await expect(openCommandPty(client, [])).rejects.toThrow();
    });
});

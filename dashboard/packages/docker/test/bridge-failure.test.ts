import { Duplex } from "node:stream";
import { describe, expect, it } from "vitest";
import { bridgeFailure, httpOverStream, withRemoteError } from "../src/http.js";

/** A bridge that never started: no HTTP on stdout, only what its stderr said. */
class SilentBridge extends Duplex {
    public override _read(): void {}
    public override _write(_chunk: Buffer, _enc: string, cb: () => void): void {
        this.push(null);
        cb();
    }
}

describe("a Docker bridge that answers no HTTP", () => {
    it("says why, from what the server printed, instead of 'Malformed HTTP response'", async () => {
        const said =
            "permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock";
        const stream = withRemoteError(new SilentBridge(), () => said);
        await expect(httpOverStream(stream, { method: "GET", path: "/_ping" })).rejects.toThrow(/docker group/);
    });

    it("keeps the old message when the server said nothing", async () => {
        const stream = withRemoteError(new SilentBridge(), () => "");
        await expect(httpOverStream(stream, { method: "GET", path: "/_ping" })).rejects.toThrow(
            "Malformed HTTP response from Docker"
        );
    });

    it("names each common cause", () => {
        expect(bridgeFailure("bash: line 1: docker: command not found")).toMatch(/not installed/);
        expect(bridgeFailure("Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?")).toMatch(
            /not running/
        );
        expect(bridgeFailure("docker: 'system' is not a docker command.")).toMatch(/cannot bridge/);
        expect(bridgeFailure("something else\nentirely")).toBe("Docker on this server answered: something else entirely");
    });
});

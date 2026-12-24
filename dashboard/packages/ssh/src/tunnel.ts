/**
 * One TCP connection to `host:port` as seen from an SSH server: the jump host
 * pattern (`ssh -J`, OpenSSH's ProxyJump), a `direct-tcpip` channel over an
 * authenticated client. The channel is a Duplex that stands in for the socket a
 * direct dial would have opened, and closing it closes the client behind it.
 *
 * A failure says where it happened, so a screen can tell "the jump host turned
 * the login away" from "the jump host could not reach the computer":
 * `stage: "jump"` with the `classifySshFailure` kind, or `stage: "forward"`
 * with `prohibited` (the server does not allow forwarding, RFC 4254 reason 1)
 * or the refusal the server reported.
 */

import type { ClientChannel } from "ssh2";
import { forwardOut } from "./exec.js";
import { classifySshFailure, openSshClient, type SshConnectOptions } from "./client.js";

export type TunnelFailure =
    | { readonly stage: "jump"; readonly code: "unreachable" | "identity" | "login" | "other" }
    | { readonly stage: "forward"; readonly code: "prohibited" | "refused" | "failed" };

/** The error an `openTunnel` rejects with: an Error carrying where and why. */
export class TunnelError extends Error {
    constructor(readonly failure: TunnelFailure, cause?: unknown) {
        super(`ssh tunnel ${failure.stage}: ${failure.code}`, cause === undefined ? undefined : { cause });
    }
}

/** Sort a channel-open failure: ssh2 puts the RFC 4254 reason on `reason`. */
export function forwardFailure(error: unknown): "prohibited" | "refused" | "failed" {
    const reason = (error as { reason?: unknown } | null)?.reason;
    const message = error instanceof Error ? error.message : String(error ?? "");
    if (reason === 1 || /prohibited/i.test(message)) return "prohibited";
    if (reason === 2 || /refused|connect failed/i.test(message)) return "refused";
    return "failed";
}

export async function openTunnel(options: SshConnectOptions, host: string, port: number): Promise<ClientChannel> {
    let client: Awaited<ReturnType<typeof openSshClient>>;
    try {
        client = await openSshClient(options);
    } catch (error) {
        throw new TunnelError({ stage: "jump", code: classifySshFailure(error) }, error);
    }
    try {
        const channel = await forwardOut(client, host, port);
        const close = () => client.end();
        channel.once("close", close);
        channel.once("error", close);
        client.once("close", () => channel.destroy());
        return channel;
    } catch (error) {
        client.end();
        throw new TunnelError({ stage: "forward", code: forwardFailure(error) }, error);
    }
}

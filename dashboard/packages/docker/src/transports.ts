/**
 * Transports open a fresh byte stream to a Docker Engine API endpoint. Each
 * transport returns a duplex per request (the HTTP client sends Connection:
 * close), so there is no shared HTTP state to manage. The SSH transport keeps one
 * ssh2 connection and opens an exec channel per request; the host's forced
 * command bridges that channel to the docker socket via `docker system
 * dial-stdio`. Host keys are pinned - an unpinned or mismatched host is refused,
 * never trusted on first sight.
 */

import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { Duplex } from "node:stream";
import { openSshClient, type SshAuth } from "@polaris/ssh";
import type { Client } from "ssh2";
import { withRemoteError } from "./http";

export interface DockerTransportConn {
    /** Open a fresh HTTP-capable stream to the Docker API. */
    stream(): Promise<Duplex>;
    close(): Promise<void>;
}

export function socketTransport(socketPath: string): DockerTransportConn {
    return {
        stream: async () => netConnect(socketPath),
        close: async () => undefined
    };
}

export interface TcpTransportOptions {
    readonly host: string;
    readonly port: number;
    readonly tls: boolean;
    readonly ca?: string;
    readonly cert?: string;
    readonly key?: string;
}

export function tcpTransport(options: TcpTransportOptions): DockerTransportConn {
    return {
        stream: async () =>
            options.tls
                ? tlsConnect({
                      host: options.host,
                      port: options.port,
                      ca: options.ca,
                      cert: options.cert,
                      key: options.key
                  })
                : netConnect(options.port, options.host),
        close: async () => undefined
    };
}

/** A connection somebody else owns, lent for the life of this transport. */
export interface SshTransportLease {
    readonly client: Client;
    release(): void;
}

export interface SshTransportOptions {
    readonly host: string;
    readonly port: number;
    readonly username: string;
    readonly auth: SshAuth;
    /** Pinned server public key(s), base64. SSH is refused without at least one. */
    readonly pinnedHostKey?: string | string[];
    /**
     * Injected by a caller that pools connections. A Docker call is one channel on
     * a connection whose handshake costs more than the call, and a screen full of
     * containers makes several - so `close` gives the connection back instead of
     * ending it, and the next call finds it open.
     */
    readonly borrow?: () => Promise<SshTransportLease>;
}

export function sshTransport(options: SshTransportOptions): DockerTransportConn {
    let client: Client | undefined;
    let lease: SshTransportLease | undefined;

    async function ensureClient(): Promise<Client> {
        if (client) return client;
        const pins = options.pinnedHostKey;
        if (!pins || (Array.isArray(pins) && pins.length === 0)) {
            throw new Error("Refusing SSH: no pinned host key");
        }
        if (options.borrow) {
            lease = await options.borrow();
            client = lease.client;
            return client;
        }
        client = await openSshClient({
            host: options.host,
            port: options.port,
            username: options.username,
            auth: options.auth,
            pinnedHostKey: options.pinnedHostKey
        });
        return client;
    }

    return {
        stream: async () => {
            const conn = await ensureClient();
            return new Promise<Duplex>((resolve, reject) => {
                // Ignored when the install key is locked to a forced command; the
                // correct command for an unlocked remote host or a global Host.
                conn.exec("docker system dial-stdio", (error, channel) => {
                    if (error) return reject(error);
                    // What the far side said on stderr, kept short: when the bridge
                    // cannot start it is the only account of why.
                    let said = "";
                    channel.stderr.on("data", (chunk: Buffer) => {
                        if (said.length < 2048) said += chunk.toString("utf8");
                    });
                    resolve(withRemoteError(channel, () => said));
                });
            });
        },
        close: async () => {
            if (lease) lease.release();
            else client?.end();
            lease = undefined;
            client = undefined;
        }
    };
}

/**
 * @polaris/ssh - the shared SSH primitive. A single authenticated ssh2 client
 * with host-key pinning, used by both @polaris/docker (docker-over-ssh) and
 * @polaris/storage (SFTP), so SSH auth and pinning live in exactly one place.
 */

export {
    openSshClient,
    testAndCaptureHostKey,
    hostKeyAccepted,
    classifySshFailure,
    type SshFailureKind,
    type SshAuth,
    type SshConnectOptions
} from "./client.js";
export {
    execCommand,
    openShell,
    openRootShell,
    openCommandPty,
    quoteWord,
    openSftp,
    openRootSftp,
    ROOT_SFTP_COMMAND,
    forwardOut,
    clampDim,
    type ExecResult,
    type ExecOptions,
    type ShellOptions
} from "./exec.js";
export { openTunnel, forwardFailure, TunnelError, type TunnelFailure } from "./tunnel.js";
export { listenForward, type ForwardOptions, type LocalForward } from "./forward.js";
export { LeasePool, SshPool, type Lease, type SshLease } from "./pool.js";
export { generateSshKeyPair, publicKeyBlob, type SshKeyPair } from "./keygen.js";
/** What these hand back. Re-exported so holding one is not a reason to depend
 *  on ssh2 - this package is where that dependency lives. */
export type { Client, ClientChannel, SFTPWrapper, ParsedKey } from "ssh2";
export { parseKey } from "./keys.js";

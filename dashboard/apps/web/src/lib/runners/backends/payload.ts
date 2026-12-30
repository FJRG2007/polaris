/**
 * The start script of a runner booted at a CI provider, and how it travels.
 *
 * The provider's own configuration is a fixed stub: decrypt what Polaris sent and
 * run it. Everything else - which runner build, the guard, the registration - is
 * rendered here per job, so it changes with Polaris rather than with a file at
 * the provider.
 *
 * The registration is a credential, and neither CircleCI's pipeline parameters
 * nor Buildkite's build environment is secret. So the script is encrypted to a
 * key the provider holds as a masked secret (OpenSSL's `enc` format, AES-256-CBC
 * with PBKDF2), and only ciphertext ever goes through the provider's API.
 */

import { gzipSync } from "node:zlib";
import { createCipheriv, pbkdf2Sync, randomBytes } from "node:crypto";

export const PAYLOAD_KEY_VARIABLE = "POLARIS_RUNNER_KEY";

/** The decrypt half, run by the provider with the ciphertext on stdin. */
export const PAYLOAD_DECRYPT = `openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -md sha256 -a -A -pass env:${PAYLOAD_KEY_VARIABLE} | gunzip | bash`;

export interface BootstrapInput {
    readonly jitConfig: string;
    readonly guard: string;
    readonly release: { readonly downloadUrl: string; readonly sha256: string };
}

export function renderBootstrap(input: BootstrapInput): string {
    // Each value lands inside single quotes, so each is held to a shape that
    // cannot close them.
    if (!/^[A-Za-z0-9+/=_-]+$/.test(input.jitConfig)) throw new Error("Unexpected runner configuration");
    if (!/^https:\/\/github\.com\/[A-Za-z0-9._/-]+$/.test(input.release.downloadUrl))
        throw new Error("Unexpected runner download address");
    if (!/^[0-9a-f]{64}$/.test(input.release.sha256)) throw new Error("Unexpected runner checksum");
    const guard = Buffer.from(input.guard, "utf8").toString("base64");
    return `set -eu
unset ${PAYLOAD_KEY_VARIABLE} POLARIS_PAYLOAD
umask 022
dir=$(mktemp -d)
cd "$dir"
curl -fsSL --retry 3 -o runner.tar.gz '${input.release.downloadUrl}'
printf '%s  runner.tar.gz\\n' '${input.release.sha256}' | sha256sum -c - >/dev/null
tar xzf runner.tar.gz
rm runner.tar.gz
sudo -n ./bin/installdependencies.sh >/dev/null 2>&1 || true
printf '%s' '${guard}' | base64 -d > polaris-guard.sh
chmod 700 polaris-guard.sh
export ACTIONS_RUNNER_HOOK_JOB_STARTED="$dir/polaris-guard.sh"
export RUNNER_ALLOW_RUNASROOT=1
export ACTIONS_RUNNER_INPUT_JITCONFIG='${input.jitConfig}'
exec ./run.sh </dev/null
`;
}

/** Compress and encrypt a script to `key`, as base64 `openssl enc` reads. */
export function sealPayload(script: string, key: string): string {
    const salt = randomBytes(8);
    const derived = pbkdf2Sync(key, salt, 100_000, 48, "sha256");
    const cipher = createCipheriv("aes-256-cbc", derived.subarray(0, 32), derived.subarray(32));
    const body = Buffer.concat([cipher.update(gzipSync(script)), cipher.final()]);
    return Buffer.concat([Buffer.from("Salted__"), salt, body]).toString("base64");
}

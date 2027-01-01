/**
 * The second factor as one plugin: its endpoints, and the hook that challenges
 * a sign-in. Built beside the library and not wired in: the deployment adds
 * `endpoints` to the router and `gate` to its after hooks, with its own hooks
 * (send throttle, remembered-device limits and descriptions, the held-session
 * gate, sign-in recording) around them.
 */

import type { Hook } from "../../router.js";
import { secondFactorGate } from "./gate.js";
import { verifyTotpEndpoint } from "./totp.js";
import { sentCodeEndpoints } from "./sent-code.js";
import type { TwoFactorOptions } from "./shared.js";
import type { ContextInput, Endpoint } from "../../endpoint.js";
import { disableEndpoint, enableEndpoint, totpUriEndpoint } from "./setup.js";
import { generateBackupCodesEndpoint, verifyBackupCodeEndpoint } from "./backup-codes.js";

export { viewBackupCodes } from "./backup-codes.js";
export type { SentCodeOptions, TwoFactorOptions } from "./shared.js";

export function twoFactorPlugin(
    options: TwoFactorOptions,
    alsoChallenged?: (context: ContextInput) => boolean
): { endpoints: Endpoint[]; gate: Hook } {
    return {
        endpoints: [
            verifyTotpEndpoint,
            totpUriEndpoint(options),
            ...sentCodeEndpoints(options),
            verifyBackupCodeEndpoint,
            generateBackupCodesEndpoint,
            enableEndpoint(options),
            disableEndpoint
        ],
        gate: secondFactorGate(options, alsoChallenged)
    };
}

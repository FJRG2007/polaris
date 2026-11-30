/**
 * A session's environment turned into what its container is started with: the
 * variables and secrets, the setup script, and the egress policy. Pure, so the
 * composition is asserted on its own (`test/polar/environments/apply.test.ts`).
 *
 * Every value goes through the boot environment, which `guardEnv` checks
 * before the daemon sees it. A value that is a single line goes in as itself;
 * one with a line break or a tab cannot (the daemon refuses any control
 * character), so it travels base64-encoded in `POLARIS_ENV_FILES` and the boot
 * exports it back (`ENVIRONMENT_EXPORT` in `session-commands.ts`) - the same
 * rule every file-shaped value in a session's boot follows.
 */

import type { BootEnvironment } from "./store";
import { egressPolicy, type EgressPolicy } from "./network";

export interface EnvironmentBoot {
    /** Single-line variables and secrets, set as they are. */
    readonly plain: Record<string, string>;
    /** `NAME=<base64>` pairs, space-separated, for the rest. */
    readonly files: string;
    /** The environment's setup script, base64, or empty for none. */
    readonly setup: string;
    /** The environment's name, said by the boot as it runs the script. */
    readonly name: string;
    /** What the egress proxy enforces; null when the session reaches anything. */
    readonly policy: EgressPolicy | null;
}

const NEEDS_FILE = /[\n\t]/;

/** The variables first, then the secrets, which win a name both use (the
 *  store refuses that, so this only matters for rows written by hand). */
export function environmentValues(environment: Pick<BootEnvironment, "variables" | "secrets">): {
    plain: Record<string, string>;
    files: string;
} {
    const plain: Record<string, string> = {};
    const files: string[] = [];
    const all = { ...environment.variables, ...environment.secrets };
    for (const [name, value] of Object.entries(all)) {
        if (NEEDS_FILE.test(value)) files.push(`${name}=${Buffer.from(value, "utf8").toString("base64")}`);
        else plain[name] = value;
    }
    return { plain, files: files.join(" ") };
}

export function environmentBoot(
    environment: BootEnvironment | null,
    context: {
        readonly baseUrl: string;
        readonly cli: string;
        readonly install: string | null;
        readonly agentEnv: Readonly<Record<string, string>>;
    }
): EnvironmentBoot | null {
    if (!environment) return null;
    const values = environmentValues(environment);
    return {
        ...values,
        setup: environment.setupScript.trim() ? Buffer.from(environment.setupScript, "utf8").toString("base64") : "",
        name: environment.name,
        policy: egressPolicy({
            access: environment.networkAccess,
            allowedHosts: environment.allowedHosts,
            allowPackageManagers: environment.allowPackageManagers,
            allowMcpServers: environment.allowMcpServers,
            mcpUrls: environment.mcpUrls,
            baseUrl: context.baseUrl,
            cli: context.cli,
            install: context.install,
            agentEnv: context.agentEnv
        })
    };
}

/**
 * The environment's own names in a session's boot environment. Before every
 * name of Polaris's, which the schema keeps them from using anyway, so the
 * session's own credentials and the proxy settings always win.
 */
export function environmentEnv(boot: EnvironmentBoot | null): Record<string, string> {
    if (!boot) return { POLARIS_ENV_FILES: "", POLARIS_ENV_SETUP: "", POLARIS_ENV_NAME: "" };
    return {
        ...boot.plain,
        POLARIS_ENV_FILES: boot.files,
        POLARIS_ENV_SETUP: boot.setup,
        // eslint-disable-next-line no-control-regex
        POLARIS_ENV_NAME: boot.name.replace(/[\u0000-\u001f\u007f]/g, "")
    };
}

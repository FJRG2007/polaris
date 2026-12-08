/**
 * The launch variables a Polaris native session (`polaris-agent`, engine
 * `polaris-native`) starts with: what `lib/polar/native/launch.ts`
 * (`launchEnvSchema`) reads, beside the ones every session's boot already
 * sets under the same names (`POLARIS_WORKDIR`, `POLARIS_STATE_DIR`,
 * `POLARIS_BRANCH`, `POLARIS_WORKFLOW_SIZE`, `POLARIS_MAX_AGENTS`).
 *
 * The session's reporting token is also its model token: the compatible API
 * takes it only while the session runs on the native engine and is not over
 * (`nativeSessionForToken`), it is stored only as a hash, and it is cleared
 * when the session ends. No provider key enters the machine.
 *
 * `POLARIS_TRANSCRIPT` is left unset on purpose: the agent then writes one
 * file per conversation under its home's `.polaris-agent/sessions`, which is
 * the shape the history readers accept (`readableTranscriptPath`) and what its
 * own `/resume` lists. One fixed path would put every conversation of the
 * session in one file.
 *
 * Pure, so the composition is asserted against the agent's own schema.
 */

import * as core from "@polaris/core";
import { modelAliases } from "@polaris/agent-runtime/shared";
import { NATIVE_BUNDLE_ROUTE } from "@/lib/polar/native/bundle";

/** The routing alias the compatible API reads as Polar's Automatic. */
export const NATIVE_AUTOMATIC_MODEL = "auto";

/**
 * The model as the compatible API names it: `provider/model` for a picked
 * one (`compat/route-model.ts`, a direct route), Automatic for none. A model
 * id that already names its provider is kept as it is.
 */
export function nativeModelId(choice: { readonly provider: string; readonly model: string } | null): string {
    const model = choice?.model.trim() ?? "";
    if (!model || model === "default") return NATIVE_AUTOMATIC_MODEL;
    const provider = choice?.provider.trim() ?? "";
    if (!provider || model.startsWith(`${provider}/`)) return model;
    return `${provider}/${model}`;
}

/**
 * The cheaper sibling the model catalogue names for the session's model, as a
 * resolvable id, or null when it names none (or the model is unknown). Read from
 * the catalogue, never guessed.
 */
export function cheaperSiblingOf(choice: { readonly provider: string; readonly model: string } | null): string | null {
    const wanted = nativeModelId(choice);
    const source = modelAliases.find((alias) => alias.slug === wanted || alias.resolve === wanted);
    if (!source?.subagentModel) return null;
    return modelAliases.find((alias) => alias.slug === source.subagentModel)?.resolve ?? null;
}

export interface NativeLaunchInput {
    /** The "Subagent models" setting; the code default (by task) when absent. */
    readonly subagentModels?: core.SubagentModels;
    /** This Polaris's own address, as the session's hooks already use it. */
    readonly baseUrl: string;
    readonly sessionId: string;
    /** The session's reporting token, which is also its model token. */
    readonly token: string;
    readonly modelChoice: { readonly provider: string; readonly model: string } | null;
    readonly effort: string | null;
    readonly place: core.AgentSessionPlace;
    /** `owner/name`, or empty for a workspace. */
    readonly repoFullName: string;
}

/** The variables, every value a plain token (`guardEnv` holds them to it). */
export function nativeLaunchEnv(input: NativeLaunchInput): Record<string, string> {
    const base = input.baseUrl.replace(/\/+$/, "");
    const roles = core.nativeRoleModels(input.subagentModels ?? core.DEFAULT_SUBAGENT_MODELS, cheaperSiblingOf(input.modelChoice));
    return {
        POLARIS_URL: base,
        POLARIS_SESSION_ID: input.sessionId,
        POLARIS_SESSION_TOKEN: input.token,
        POLARIS_MODEL: nativeModelId(input.modelChoice),
        // A container Polaris made or an enrolled server: both are a machine
        // Polaris boots, never the person's own computer.
        POLARIS_PLACE: input.place === "computer" ? "computer" : "container",
        POLARIS_REPOSITORY: input.repoFullName,
        // Only a level the agent takes; empty is the model's own default.
        POLARIS_EFFORT: core.isAgentEffortLevel(input.effort) ? input.effort : "",
        // The model each kind of sub-task runs on; empty keeps the session's own.
        POLARIS_SUBAGENT_MODELS: Object.keys(roles).length > 0 ? JSON.stringify(roles) : "",
        // Where the boot fetches the agent from (`INSTALL_NATIVE`).
        POLARIS_NATIVE_BUNDLE: `${base}${NATIVE_BUNDLE_ROUTE}`
    };
}

/**
 * What a runner on a person's computer is sent to start the agent
 * (`session.start.native`, runner feature `native-agent`): the bundle's path on
 * this Polaris with the digest it must have, and the launch variables above
 * that are not the runner's own to set. The runner fetches the path from the
 * address it already dials, so `POLARIS_NATIVE_BUNDLE` (an address) and
 * `POLARIS_PLACE` (always `computer` there) are left to it.
 */
export function nativeRunnerLaunch(
    input: Omit<NativeLaunchInput, "place">,
    bundle: { readonly sha256: string; readonly bytes: number }
): core.RunnerNativeLaunch {
    const env = nativeLaunchEnv({ ...input, place: "computer" });
    return {
        bundle: { path: NATIVE_BUNDLE_ROUTE, sha256: bundle.sha256, bytes: bundle.bytes },
        env: {
            POLARIS_URL: env.POLARIS_URL!,
            POLARIS_SESSION_ID: env.POLARIS_SESSION_ID!,
            POLARIS_SESSION_TOKEN: env.POLARIS_SESSION_TOKEN!,
            POLARIS_MODEL: env.POLARIS_MODEL!,
            POLARIS_REPOSITORY: env.POLARIS_REPOSITORY!,
            POLARIS_EFFORT: env.POLARIS_EFFORT!
        }
    };
}

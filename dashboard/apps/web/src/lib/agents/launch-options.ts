/**
 * A person's own launch options for one coding tool: extra arguments on its
 * command line and environment variables in its sessions. What may be typed is
 * decided here, on the screen and again on the server. Pure.
 */

import { z } from "zod";
import { variableNameProblem, VARIABLE_VALUE_MAX, hasBadControl } from "./environments/schema";

export const LAUNCH_ARGS_MAX = 500;
export const LAUNCH_VARIABLES_MOST = 30;

/** One argument: nothing a shell would split, expand or run. */
const ARGUMENT = /^[A-Za-z0-9._:/@=,+%-]+$/;

/** Flags Polaris decides for a session: what it may do without asking, which
 *  settings and tools it loads, and which conversation it continues. */
const OWNED_FLAGS = [
    "--dangerously-skip-permissions",
    "--allow-dangerously-skip-permissions",
    "--dangerously-bypass-approvals-and-sandbox",
    "--permission-mode",
    "--permission-prompt-tool",
    "--ask-for-approval",
    "--approval-mode",
    "--sandbox",
    "--full-auto",
    "--yolo",
    "--auto-approve",
    "--settings",
    "--mcp-config",
    "--config",
    "--resume",
    "--continue",
    "--fork-session",
    "-a",
    "-c",
    "-r",
    "-s",
    "-y"
];

export function splitArguments(text: string): string[] {
    return text.split(/\s+/).filter(Boolean);
}

export type ArgumentsProblem =
    | { readonly kind: "shape"; readonly argument: string }
    | { readonly kind: "owned"; readonly argument: string };

/** Why a line of arguments cannot be used, or null. */
export function argumentsProblem(text: string): ArgumentsProblem | null {
    for (const argument of splitArguments(text)) {
        if (!ARGUMENT.test(argument)) return { kind: "shape", argument };
        const flag = argument.split("=")[0]!.toLowerCase();
        // Short flags also take their value attached (`-ahttps`).
        const short = /^-[a-z]/i.test(flag) && !flag.startsWith("--") ? flag.slice(0, 2) : flag;
        if (OWNED_FLAGS.includes(flag) || OWNED_FLAGS.includes(short))
            return { kind: "owned", argument };
    }
    return null;
}

export const launchVariableSchema = z
    .object({
        name: z
            .string()
            .trim()
            .refine((name) => variableNameProblem(name) === null),
        /** Null keeps the saved value of a secret. */
        value: z
            .string()
            .max(VARIABLE_VALUE_MAX)
            .refine((value) => !hasBadControl(value) && !/[\r\n\t]/.test(value))
            .nullable(),
        secret: z.boolean()
    })
    .strict();

export const launchOptionsSchema = z
    .object({
        cli: z.string().trim().min(1).max(64),
        args: z
            .string()
            .trim()
            .max(LAUNCH_ARGS_MAX)
            .refine((args) => argumentsProblem(args) === null),
        variables: z
            .array(launchVariableSchema)
            .max(LAUNCH_VARIABLES_MOST)
            .refine((list) => new Set(list.map((one) => one.name)).size === list.length)
    })
    .strict();

export type LaunchOptionsInput = z.infer<typeof launchOptionsSchema>;

/** What a screen is given: a secret's value never comes back. */
export interface LaunchOptionsView {
    readonly cli: string;
    readonly args: string;
    readonly variables: ReadonlyArray<{
        readonly name: string;
        readonly value: string | null;
        readonly secret: boolean;
    }>;
}

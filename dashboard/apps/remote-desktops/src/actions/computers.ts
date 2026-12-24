"use server";

/**
 * What the Remote desktops screens ask the server. Every action validates its
 * input before any work and answers for the caller: the list and connecting
 * need `remote-desktops.use` (and, for one computer, a share or the manage
 * permission); everything else needs `remote-desktops.manage`.
 */

import { z } from "zod";
import * as networks from "../lib/networks";
import * as computers from "../lib/computers";
import type { ReachState, SessionReason } from "../model/reach";
import * as nets from "../model/networks";
import { remoteDesktopsT } from "../lib/i18n";
import { RDP_IMPORT_MAX_FILES } from "../model/rdp-file";
import type { RemoteDesktopsKey } from "../../messages";
import { outcome, RemoteRefusal, type Outcome } from "../lib/outcome";
import { currentShelf } from "../lib/access";
import {
    computerSchema,
    computerQuerySchema,
    normalizeComputer,
    savedLoginSchema,
    type ComputerCard,
    type ComputerPage,
    type ComputerDraft,
    type ComputerInput,
    type ComputerSettings,
    type SessionRow,
    type SessionStart
} from "../model/computers";

const idInput = z.object({ id: z.string().uuid() });
/** What the browser saw end a session; each is read as the log's reason below. */
const failedInput = z.object({
    id: z.string().uuid(),
    failure: z
        .enum([
            "unreachable",
            "closed",
            "notFound",
            "refused",
            "tls",
            "securityLayer",
            "stalled",
            "lost",
            "expired"
        ])
        .default("lost")
});
const routeInput = z.object({
    computerId: z.string().uuid(),
    pathId: z.string().uuid().nullable()
});

const SEEN_REASON: Record<z.infer<typeof failedInput>["failure"], SessionReason> = {
    unreachable: "noAnswer",
    closed: "noAnswer",
    notFound: "noAnswer",
    refused: "credentials",
    tls: "tls",
    securityLayer: "tls",
    stalled: "tls",
    lost: "lost",
    expired: "expired"
};
const cursorInput = z.object({ cursor: z.string().uuid().nullable().default(null) });
/** An import: each item is checked on its own below, against the single add's schema. */
const importInput = z.object({ computers: z.array(z.unknown()).min(1).max(RDP_IMPORT_MAX_FILES) });
const addressesInput = z.object({
    computers: z
        .array(
            z.object({
                host: z.string().max(253),
                port: z.number().int().min(0).max(65535),
                username: z.string().max(120)
            })
        )
        .max(RDP_IMPORT_MAX_FILES)
});

/** The message key of a draft's first problem, as the form would show it. */
const PROBLEM_KEYS = new Set([
    "nameRequired",
    "hostRequired",
    "hostInvalid",
    "hostLocal",
    "portInvalid",
    "serverRequired"
]);

/** The schema's output, defaults filled in; its input may leave them out. */
function parse<S extends z.ZodTypeAny>(schema: S, raw: unknown): z.output<S> {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) throw new RemoteRefusal("errors.checkInput");
    return parsed.data;
}

export async function listComputersAction(raw: unknown = {}): Promise<Outcome<ComputerPage>> {
    return outcome("remote-desktops.use", (user) =>
        computers.listComputers(user, parse(computerQuerySchema, raw))
    );
}

export async function computerSettingsAction(
    raw: unknown
): Promise<Outcome<{ computer: ComputerSettings }>> {
    return outcome("remote-desktops.manage", async (user) => ({
        computer: await computers.computerSettings(user, parse(idInput, raw).id)
    }));
}

export async function saveComputerAction(
    raw: unknown
): Promise<Outcome<{ computer: ComputerCard }>> {
    return outcome("remote-desktops.manage", async (user) => {
        if (!raw || typeof raw !== "object") throw new RemoteRefusal("errors.checkInput");
        const input = parse(computerSchema, normalizeComputer(raw as ComputerDraft));
        return { computer: await computers.saveComputer(user, input) };
    });
}

/** Which of these addresses are computers already here, so an import can leave them unticked. */
export async function existingComputersAction(raw: unknown): Promise<Outcome<{ keys: string[] }>> {
    return outcome("remote-desktops.manage", async (user) => {
        const shelf = await currentShelf(user);
        return {
            keys: [
                ...(await computers.existingKeys(shelf.orgId, parse(addressesInput, raw).computers))
            ]
        };
    });
}

/**
 * Add the computers read from Windows Remote Desktop files. The browser's
 * reading is a preview only: every item is normalized and checked here like a
 * single add, a duplicate is skipped, and each refusal comes back by position.
 */
export async function importComputersAction(raw: unknown): Promise<
    Outcome<{
        created: ComputerCard[];
        duplicates: number[];
        failures: { index: number; error: string }[];
    }>
> {
    return outcome("remote-desktops.manage", async (user) => {
        const t = await remoteDesktopsT();
        const items = parse(importInput, raw).computers;
        const valid: { index: number; input: ComputerInput }[] = [];
        const failures: { index: number; error: string }[] = [];
        for (const [index, item] of items.entries()) {
            const parsed =
                item && typeof item === "object"
                    ? computerSchema.safeParse(normalizeComputer(item as ComputerDraft))
                    : null;
            if (parsed?.success) {
                valid.push({ index, input: { ...parsed.data, id: null } });
                continue;
            }
            const message = parsed?.error.issues[0]?.message ?? "";
            failures.push({
                index,
                error: t(
                    `errors.${PROBLEM_KEYS.has(message) ? message : "checkInput"}` as RemoteDesktopsKey
                )
            });
        }
        const done = await computers.importComputers(
            user,
            valid.map((one) => one.input)
        );
        for (const position of done.failed)
            failures.push({ index: valid[position]!.index, error: t("errors.generic") });
        return {
            created: done.created,
            duplicates: done.duplicates.map((position) => valid[position]!.index),
            failures: failures.sort((a, b) => a.index - b.index)
        };
    });
}

export async function removeComputerAction(raw: unknown): Promise<Outcome<{ removed: true }>> {
    return outcome("remote-desktops.manage", async (user) => {
        await computers.removeComputer(user, parse(idInput, raw).id);
        return { removed: true as const };
    });
}

/** `ask`: the person wants to type a sign-in this time, so their saved one is left closed. */
const connectInput = idInput.extend({ ask: z.boolean().default(false) });

export async function connectAction(raw: unknown): Promise<Outcome<{ session: SessionStart }>> {
    return outcome("remote-desktops.use", async (user) => {
        const input = parse(connectInput, raw);
        return { session: await computers.startSession(user, input.id, { ask: input.ask }) };
    });
}

/** Remember the caller's own sign-in for a computer they may open ("Remember for this computer"). */
export async function saveLoginAction(raw: unknown): Promise<Outcome<{ username: string }>> {
    return outcome("remote-desktops.use", async (user) =>
        computers.saveLogin(user, parse(savedLoginSchema, raw))
    );
}

/** Forget the caller's own saved sign-in for a computer; nobody else's. */
export async function forgetLoginAction(raw: unknown): Promise<Outcome<{ forgotten: true }>> {
    return outcome("remote-desktops.use", async (user) => {
        await computers.forgetLogin(user, parse(idInput, raw).id);
        return { forgotten: true as const };
    });
}

/**
 * The browser saw a session end without a desktop: the log is settled and the
 * screen gets what it needs to say why and offer the fix.
 */
export async function sessionFailedAction(
    raw: unknown
): Promise<Outcome<{ reason: SessionReason; ownPathId: string | null; manager: boolean }>> {
    return outcome("remote-desktops.use", async (user) => {
        const input = parse(failedInput, raw);
        const reason = await computers.settleSession(user, input.id, SEEN_REASON[input.failure]);
        return { reason, ...(await computers.failureContext(user, input.id)) };
    });
}

/** Whether this Polaris reaches a computer now, the way the caller's sessions travel. */
export async function checkReachAction(
    raw: unknown
): Promise<Outcome<{ reach: ReachState | null; checkedAt: string }>> {
    return outcome("remote-desktops.use", async (user) =>
        computers.checkReach(user, parse(idInput, raw).id)
    );
}

/** The network paths the caller may travel, the organizations they belong to, and where they may add one. */
export async function listPathsAction(): Promise<
    Outcome<{
        paths: nets.PathView[];
        orgs: nets.PathOrg[];
        scopes: nets.PathScope[];
        tailnet: nets.TailnetSupport;
    }>
> {
    return outcome("remote-desktops.use", (user) => networks.listPaths(user));
}

export async function savePathAction(raw: unknown): Promise<Outcome<{ path: nets.PathView }>> {
    return outcome("remote-desktops.use", async (user) => {
        if (!raw || typeof raw !== "object") throw new RemoteRefusal("errors.checkInput");
        const input = parse(nets.pathSchema, nets.normalizePath(raw as nets.PathDraft));
        return { path: await networks.savePath(user, input) };
    });
}

export async function removePathAction(raw: unknown): Promise<Outcome<{ removed: true }>> {
    return outcome("remote-desktops.use", async (user) => {
        await networks.removePath(user, parse(idInput, raw).id);
        return { removed: true as const };
    });
}

/** Where a tailnet path's connector stands; its login link only for whoever manages the path. */
export async function pathStatusAction(
    raw: unknown
): Promise<Outcome<{ status: nets.ConnectorView }>> {
    return outcome("remote-desktops.use", async (user) => ({
        status: await networks.pathStatus(user, parse(idInput, raw).id)
    }));
}

/** Start a tailnet path's connector again. */
export async function startPathAction(raw: unknown): Promise<Outcome<{ started: true }>> {
    return outcome("remote-desktops.use", async (user) => {
        await networks.startPath(user, parse(idInput, raw).id);
        return { started: true as const };
    });
}

/** The caller's own way to a computer they may open; null goes back to the computer's. */
export async function setRouteAction(
    raw: unknown
): Promise<Outcome<{ reach: ReachState | null; checkedAt: string }>> {
    return outcome("remote-desktops.use", async (user) => {
        const input = parse(routeInput, raw);
        if (!(await computers.mayConnect(user, input.computerId)))
            throw new RemoteRefusal("errors.notFound");
        await networks.setRoute(user, input.computerId, input.pathId);
        return computers.checkReach(user, input.computerId);
    });
}

export async function listSessionsAction(
    raw: unknown
): Promise<Outcome<{ rows: SessionRow[]; next: string | null }>> {
    return outcome("remote-desktops.manage", async (user) =>
        computers.listSessions(user, parse(cursorInput, raw ?? {}).cursor)
    );
}

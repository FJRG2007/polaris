/**
 * Agent sessions for a caller holding a key: the public session API
 * (`/api/v1/sessions`) and the MCP session tools both start, prompt and read
 * sessions through here, so neither can let through what the other refuses.
 *
 * Every refusal is a `SessionRefusal`, whose sentence is safe to hand back;
 * anything else is the caller's to log and replace.
 *
 * Server-only.
 */

import { afterResponse } from "@/lib/after-response";
import { prisma } from "@polaris/db";
import * as core from "@polaris/core";
import { environmentForStart } from "@/lib/agents/environments/store";
import type * as sdk from "@polaris/sdk";
import type { FinishMode } from "@/lib/polar/finish";
import * as queue from "@/lib/agents/session-queue";
import * as runtime from "@/lib/agents/session-runtime";
import * as sessions from "@/lib/agents/session-service";
import { promptTitle } from "@/lib/agents/session-title-text";
import { planProviderFor } from "@/lib/polar/chatgpt-plan/accounts";
import { MODEL_GROUP_PROVIDER } from "@/lib/polar/groups/shared";

export interface KeyCaller {
    readonly userId: string;
    /** The session the call comes from, for a key a session holds. */
    readonly sessionId?: string | null;
}

/** A session as the API answers it: what a caller acts on, nothing internal. */
export function publicSession(view: sessions.SessionView): sdk.Session {
    return {
        id: view.id,
        title: view.title,
        state: view.state,
        repo: view.repoFullName,
        branch: view.branch,
        agent: view.cli,
        detail: view.detail,
        error: view.error,
        pullRequest: view.pullRequest,
        createdAt: view.createdAt,
        finishedAt: view.finishedAt
    };
}

/**
 * Where a started session works.
 *
 * A named repository is looked up as before. With none, a session started BY a
 * session lands beside it - its repository (on a branch of its own), or the same
 * workspace directory on the same machine - which is what "start an agent on
 * the backend" means from inside a project. With neither, a workspace on the
 * person's own machine. Never the shared machine (see below).
 */
export async function startPlace(
    repoName: string,
    caller: KeyCaller
): Promise<{ repoId: string | null; place: core.AgentSessionPlace; hostId: string | null }> {
    if (repoName.length > 0 && !caller.sessionId) {
        // The person's own key: whatever their GitHub reaches, as the pickers list it.
        const { connectPickedRepo } = await import("@/lib/agents/pick-repo");
        const repo = await connectPickedRepo(caller.userId, repoName);
        if ("error" in repo) throw new sessions.SessionRefusal(repo.error);
        return { repoId: repo.id, place: "local", hostId: null };
    }
    if (repoName.length > 0) {
        const repo = await prisma.agentRepo.findFirst({
            where: { ownerId: caller.userId, repoFullName: repoName, enabled: true },
            select: { id: true }
        });
        if (!repo)
            throw new sessions.SessionRefusal(
                `${repoName} is not a repository the Agents app reaches for this key.`
            );
        return { repoId: repo.id, place: "local", hostId: null };
    }
    const parent = caller.sessionId
        ? await sessions.getSession(caller.sessionId, caller.userId)
        : null;
    if (!parent) return { repoId: null, place: "local", hostId: null };
    // Somebody's own computer is theirs to put work on, never a model's: a
    // session on one hands off to the Polaris box.
    if (parent.place === "computer") return { repoId: parent.repoId, place: "local", hostId: null };
    return {
        repoId: parent.repoId,
        place: parent.place,
        hostId: parent.place === "host" ? parent.hostId : null
    };
}

export interface StartRequest {
    readonly repo: string;
    readonly title: string;
    readonly prompt: string;
    readonly agent: string;
    readonly baseRef: string;
    /** "provider/model", or empty (or absent) for the agent's own default. */
    readonly model?: string;
    /** A Code environment by id or name, "none", or empty (or absent) for
     *  whichever applies (`environments/store.ts`). */
    readonly environment?: string;
    /** What it does with its work when nobody is there (`session-finish.ts`). */
    readonly finish?: FinishMode;
}

/**
 * Whether this caller may leave a session to end its work this way. A session
 * starting another never widens what its own person asked for: only one that
 * was itself left to merge may start one that merges.
 */
async function checkFinish(caller: KeyCaller, repoId: string | null, finish: FinishMode): Promise<void> {
    if (!repoId)
        throw new sessions.SessionRefusal("Finishing on its own needs a repository: that is where the work goes.");
    if (finish !== "merge" || !caller.sessionId) return;
    const { sessionGoal } = await import("@/lib/agents/session-goal");
    const parent = await sessionGoal(caller.sessionId);
    if (parent?.finish?.mode !== "merge")
        throw new sessions.SessionRefusal(
            "This session was not asked to merge, so one it starts cannot either. Ask for a pull request instead."
        );
}

/** A model asked for by name, split; null when it is not "provider/model". */
export function readModelSpec(spec: string): { provider: string; model: string } | null {
    const slash = spec.indexOf("/");
    if (slash < 1) return null;
    const provider = spec.slice(0, slash);
    const model = spec.slice(slash + 1);
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider) || !core.SAFE_MODEL_ID.test(model)) return null;
    return { provider, model };
}

/**
 * The model a session started with a key runs on, chosen the way Code's
 * composer chooses it and held to the same lists: for a tool that runs on
 * Polar's keys (OpenCode), a model Polar offers this person, on the key Polar's
 * rule lets them spend; for a tool that takes its model by name, one of the
 * models its sources offer, signing in the way it would without one. Null for
 * the agent's own default.
 */
export async function startModel(
    userId: string,
    cli: string,
    spec: string
): Promise<core.SessionModelChoice | null> {
    if (!spec) return null;
    const asked = readModelSpec(spec);
    if (!asked) throw new sessions.SessionRefusal(`Name the model as provider/model, not ${spec}.`);
    // Loaded only when a model is asked for: Polar's model lists reach its
    // provider registry, which a plain start has no use for.
    const [models, access, readiness, defaults, shared, composer] = await Promise.all([
        import("@/lib/polar/models"),
        import("@/lib/polar/access"),
        import("@/lib/agents/agent-readiness"),
        import("@/lib/polar/agents/defaults"),
        import("@/lib/polar/agents/shared"),
        import("@/lib/polar/agents/composer-agents")
    ]);
    const unavailable = () =>
        new sessions.SessionRefusal(`${spec} is not a model this account can start ${cli} on.`);
    if (core.MODEL_CHOICE_AGENT_CLIS.includes(cli)) {
        const [providers, saved] = await Promise.all([
            // Plans, computers and servers too: the gateway the session calls
            // routes them like any key (`compat/run.ts`).
            models.polarCatalogue(userId),
            defaults.agentDefaultsFor(userId).catch(() => null)
        ]);
        // A ChatGPT plan model named without its account is the first account that lists it.
        const wantedProvider = planProviderFor(providers, asked.provider, asked.model);
        const policy = saved?.get(shared.POLAR_ENGINE);
        const listed = providers
            .find((option) => option.provider === wantedProvider)
            ?.models.some((option) => option.model === asked.model);
        // Polar's own list, where its settings say to keep to it.
        const kept =
            policy?.modelPolicy !== "required" ||
            policy.models.length === 0 ||
            policy.models.some((entry) => entry.provider === wantedProvider && entry.model === asked.model);
        if (!listed || !kept) throw unavailable();
        // A plan, computer, server or model group answers with no key to pin.
        if (models.onComputer(wantedProvider) || wantedProvider === MODEL_GROUP_PROVIDER) {
            return { provider: wantedProvider, model: asked.model, payer: "own" };
        }
        const credential = await access.polarCredentialFor(userId, wantedProvider, null);
        if (!credential) throw unavailable();
        // Pinned to the key Polar resolved, so the session spends that one.
        return { provider: wantedProvider, model: asked.model, payer: credential.source };
    }
    const own = core.agentCliById(cli)?.model?.provider;
    if (!own) throw new sessions.SessionRefusal(`${cli} does not take a model from Polaris.`);
    if (asked.provider !== own) throw unavailable();
    const offered = (
        await composer.codeComposerFor(userId, await readiness.agentOptionsFor(userId))
    ).sources.some(
        (source) =>
            source.engines[0] === cli && source.models.some((entry) => entry.model === asked.model)
    );
    if (!offered) throw unavailable();
    return { provider: own, model: asked.model, payer: null };
}

/** The prompt's first line that reads as words (`promptTitle`), as a title when none was given. */
export function titleOf(request: Pick<StartRequest, "title" | "prompt">): string {
    if (request.title) return request.title;
    return promptTitle(request.prompt) || "Session";
}

/**
 * Start a session for a key, through the same admission as the screen, so a
 * key cannot start past the ceilings a person is held to: over one, the
 * session queues. The prompt is delivered once the machine is up, after the
 * answer.
 */
export async function startAgentSession(
    caller: KeyCaller,
    request: StartRequest
): Promise<{ session: sessions.SessionView; queuedAt: number | null }> {
    const agent = core.agentCliIdSchema.safeParse(request.agent);
    if (!agent.success) throw new sessions.SessionRefusal(`${request.agent} is not an agent Polaris runs.`);
    const [where, modelChoice] = await Promise.all([
        startPlace(request.repo, caller),
        startModel(caller.userId, agent.data, request.model ?? "")
    ]);
    if (request.finish) await checkFinish(caller, where.repoId, request.finish);
    const environmentId = await startEnvironment(caller, where, request.environment ?? "", request.repo);
    const admission = await queue.admitSession(
        {
            repoId: where.repoId,
            startedById: caller.userId,
            title: titleOf(request),
            cli: agent.data,
            command: null,
            // Not the key's to choose. A session started with a key runs in a
            // container, where the default already applies; letting a call ask
            // for more would be a credential widening its own permissions.
            unattended: null,
            // Whichever resolves. Choosing between somebody's subscriptions is
            // a choice a person makes on the form.
            accountId: null,
            // Whichever stored credential resolves. Asking the machine to answer
            // for itself is a choice a person makes about a machine they signed in.
            useMachineLogin: false,
            // Checked against what this person can start the agent on, above.
            modelChoice,
            // The Polaris box, or the server the calling session already runs
            // on - which its person chose. A key never picks a server itself.
            place: where.place,
            // Never the shared machine, which holds everybody's logins.
            sharedHome: false,
            hostId: where.hostId,
            baseRef: request.baseRef,
            taskId: null,
            enigma: null,
            environmentId,
            // Called from a session: it is that session's child, listed and
            // steered from the parent's details.
            spawnedById: caller.sessionId ?? null
        },
        request.prompt
    );
    const { session } = admission;
    if (admission.startError)
        throw new sessions.SessionRefusal(
            sessions.readableFailure(admission.startError, `starting ${session.id}`)
        );
    if (request.finish) {
        const { startFinish } = await import("@/lib/agents/session-finish");
        await startFinish(session.id, request.finish, request.prompt);
    }
    // After the answer, not before it: the container is still cloning and
    // installing. The delivery waits for the agent's terminal and records what
    // happened on the session either way. A queued one gets it when it starts.
    if (admission.queuedAt === null) afterResponse(() => runtime.deliverFirstPrompt(session.id, request.prompt));
    return { session, queuedAt: admission.queuedAt };
}

/**
 * The environment a session started by a key or a tool runs in: the one it
 * names (an id or a name), none for "none", else whichever applies. Only a
 * container takes one; naming one for a session that runs elsewhere is refused.
 *
 * A session started from inside another runs in that one's environment, and
 * may name no other: otherwise an agent kept off the network could start a
 * helper that is not, and send out through it what it was kept from sending.
 */
export async function startEnvironment(
    caller: KeyCaller,
    where: { place: core.AgentSessionPlace },
    asked: string,
    repo: string
): Promise<string | null> {
    const name = asked.trim();
    if (caller.sessionId) {
        const parent = await prisma.agentSession.findFirst({
            where: { id: caller.sessionId, startedById: caller.userId },
            select: { environmentId: true }
        });
        const inherited = parent?.environmentId ?? null;
        if (name && name !== inherited) {
            throw new sessions.SessionRefusal(
                "A session started from another one runs in that one's environment. Leave the environment out."
            );
        }
        if (inherited && where.place !== "local") {
            throw new sessions.SessionRefusal("This session's environment applies only to sessions in Polaris's own containers.");
        }
        return inherited;
    }
    if (name.toLowerCase() === "none") return null;
    if (where.place !== "local") {
        if (name) throw new sessions.SessionRefusal("Environments apply only to sessions in Polaris's own containers.");
        return null;
    }
    const picked = await environmentForStart(caller.userId, { explicit: name || null, repository: repo.trim() || null });
    if ("problem" in picked) throw new sessions.SessionRefusal(`No environment called ${name.slice(0, 80)} that this key can use.`);
    return picked.id;
}

/** Why a prompt cannot be sent to this session now, or null when it can. */
export function promptRefusal(session: sessions.SessionView): string | null {
    if (core.isSessionOver(session.state)) return "That session has ended.";
    if (core.isSessionQueued(session.state))
        return "That session is still waiting for a free slot. It gets its first prompt when it starts.";
    return null;
}

/** Say the next thing to a session, as typed. */
export async function promptAgentSession(
    caller: KeyCaller,
    session: sessions.SessionView,
    text: string
): Promise<void> {
    const refused = promptRefusal(session);
    if (refused) throw new sessions.SessionRefusal(refused);
    await sessions.addSessionMessage(session.id, "user", text, caller.userId);
    await runtime.promptSession(session.id, text);
}

type Part = sdk.StreamCursor["event"];

function afterPart(part: Part) {
    if (!part) return {};
    const at = new Date(part.at);
    return { OR: [{ createdAt: { gt: at } }, { createdAt: at, id: { gt: part.id } }] };
}

/** How many rows of each kind one read of a stream takes. */
export const STREAM_PAGE = 100;

type FrameData<T extends sdk.StreamFrame["type"]> = Extract<sdk.StreamFrame, { type: T }>["data"];

export type StreamItem =
    | { readonly type: "event"; readonly data: FrameData<"event"> }
    | { readonly type: "message"; readonly data: FrameData<"message"> };

/**
 * What a session's stream has after `cursor`, oldest first, each with the
 * cursor a reader is at once it has it. `more` says a page filled, so the
 * reader asks again before waiting. Ordered by time then id - the index both
 * tables have - so a row written in the same millisecond is never skipped.
 */
export async function streamAfter(
    sessionId: string,
    cursor: sdk.StreamCursor
): Promise<{ items: { item: StreamItem; cursor: sdk.StreamCursor }[]; more: boolean }> {
    const [events, messages] = await Promise.all([
        prisma.agentSessionEvent.findMany({
            // The main agent's own, as the session's event list shows them.
            where: { sessionId, agentId: null, ...afterPart(cursor.event) },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: STREAM_PAGE,
            select: { id: true, kind: true, detail: true, subject: true, createdAt: true }
        }),
        prisma.agentSessionMessage.findMany({
            where: { sessionId, kind: { not: "thinking" }, ...afterPart(cursor.message) },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
            take: STREAM_PAGE,
            select: { id: true, role: true, kind: true, subject: true, ref: true, body: true, createdAt: true }
        })
    ]);
    // A full page of one kind ends where it ends: the other kind is only
    // interleaved up to that time, and the rest waits for the next read.
    const limit = (rows: { createdAt: Date }[]) =>
        rows.length === STREAM_PAGE ? rows[rows.length - 1]!.createdAt.getTime() : Infinity;
    const until = Math.min(limit(events), limit(messages));
    const merged = [
        ...events.map((row) => ({ at: row.createdAt.getTime(), id: row.id, item: {
            type: "event" as const,
            data: { id: row.id, kind: row.kind, detail: row.detail, subject: row.subject, at: row.createdAt.toISOString() }
        } })),
        ...messages.map((row) => ({ at: row.createdAt.getTime(), id: row.id, item: {
            type: "message" as const,
            data: {
                id: row.id,
                role: (["user", "agent", "system"] as const).find((role) => role === row.role) ?? "system",
                kind: row.kind,
                subject: row.subject,
                ref: row.ref,
                body: row.body,
                at: row.createdAt.toISOString()
            }
        } }))
    ]
        .filter((row) => row.at <= until)
        .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let at: sdk.StreamCursor = cursor;
    const items = merged.map((row) => {
        const part = { at: row.at, id: row.id };
        at = row.item.type === "event" ? { ...at, event: part } : { ...at, message: part };
        return { item: row.item as StreamItem, cursor: at };
    });
    return { items, more: until !== Infinity };
}

/** Where a session's stream ends right now: reading after it sends only what is new. */
export async function streamTail(sessionId: string): Promise<sdk.StreamCursor> {
    const [event, message] = await Promise.all([
        prisma.agentSessionEvent.findFirst({
            where: { sessionId, agentId: null },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, createdAt: true }
        }),
        prisma.agentSessionMessage.findFirst({
            where: { sessionId, kind: { not: "thinking" } },
            orderBy: [{ createdAt: "desc" }, { id: "desc" }],
            select: { id: true, createdAt: true }
        })
    ]);
    const part = (row: { id: string; createdAt: Date } | null) =>
        row ? { at: row.createdAt.getTime(), id: row.id } : null;
    return { event: part(event), message: part(message) };
}

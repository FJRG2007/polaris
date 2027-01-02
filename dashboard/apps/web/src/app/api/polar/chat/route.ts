/**
 * POST /api/polar/chat - one turn with Polar, streamed.
 *
 * A route rather than a server action: an action is bound to the build that
 * served the page, and dies across an update in the middle of a conversation.
 *
 * Session-authenticated, body validated before anything is believed. The model
 * is one the person can spend a key on; the tools are Polaris's own MCP tools
 * run as the person, and any that can change something waits for an approval
 * in the chat (`toolApproval`). The page context arrives fenced as data, on
 * the question it was asked with (`withScreenNotes`), never in the system
 * prompt: the prompt and the tools stay byte-identical across screens, so the
 * provider's prompt cache keeps hitting. The tools are Polaris's own MCP
 * server reached in-process (`tools.ts`) and the person's connectors; the
 * model is sent their discovery tools, not their catalogs
 * (`tool-relevance.ts`), and what discovery loads from the next step on. A chat with a `/goal` has each finished
 * turn judged against it inside this same stream (`goal-service.ts`); the
 * screen sends the next turn only on a not-met verdict, and this route admits
 * it only while the goal has turns and time left.
 *
 * A plain question a widget answers - a translation, the weather, a sum, a
 * conversion, the time somewhere (`lib/polar/intents/`) - returns before the
 * model is ever asked, with no tools and no web search; the person's own
 * hooks still hear it first and may refuse it. A Code task, an active goal
 * turn, a custom agent, a refine, a message with files, or a question the
 * widgets cannot take apart falls through to the model as usual.
 */

import { UNRESTRICTED, siteBlocked, allowsFeature } from "@/lib/polar/company/rules";
import { withRuleApproval } from "@/lib/polar/rules/approval";
import { enterRuleScope } from "@/lib/polar/rules/scope";
import { ruleStopOf } from "@/lib/polar/rules/errors";
import { polarCustomTools } from "@/lib/polar/custom-tools/runtime";
import { dispatchPluginEvent } from "@/lib/polar/custom-tools/plugins";
import { chatHooks, withChatHooks } from "@/lib/polar/user-hooks/chat";
import { NO_OUTCOME, type HookOutcome } from "@/lib/polar/user-hooks/outcome";
import { resolveDisplayPreferencesFor } from "@/lib/display-prefs-service";
import { isTimeZone } from "@/lib/polar/zones";
import {
    ACTING_TOOLS,
    asksForAutomation,
    AUTOMATION_TOOLS,
    SEARCH_TOOLS
} from "@/lib/polar/automation-request";
import { polarUiTools, RENDER_UI_ENTRY } from "@/lib/polar/ui-tool";
import { RENDER_UI_TOOL, wantsLayout } from "@/lib/polar/ui-tree";
import {
    intentAnswerFor,
    intentTurnResponse,
    mightBeWidget,
    plainQuestion
} from "@/lib/polar/intents/turn";
import { z } from "zod";
import { NextResponse } from "next/server";
import {
    convertToModelMessages,
    createUIMessageStream,
    createUIMessageStreamResponse,
    generateId,
    isStepCount,
    safeValidateUIMessages,
    streamText,
    type SystemModelMessage,
    type ToolSet,
    type UIMessage,
    type UIMessageChunk
} from "ai";
import { polarAccessFor, polarCaller } from "@/lib/polar/access";
import { polarShelfOrg } from "@/lib/polar/shelf";
import { polarTools } from "@/lib/polar/tools";
import { polarLockdownOn } from "@polaris/auth";
import { withheldUnderLockdown } from "@/lib/polar/lockdown";
import { polarAskTools } from "@/lib/polar/ask-tools";
import { agentOwnTools, notesPrompt } from "@/lib/polar/always-on/memory";
import { settleUnansweredAsks } from "@/lib/polar/ask";
import { checkFormReply } from "@/lib/polar/forms";
import {
    connectorStandIns,
    connectorsPrompt,
    polarConnectorTools
} from "@/lib/polar/connectors/tools";
import { offWithServers } from "@/lib/polar/tool-servers";
import {
    FIND_TOOLS,
    READ_CURRENT_VIEW,
    activeToolNames,
    boundedLoad,
    currentViewTool,
    findToolsTool,
    foundInSteps,
    nextStep,
    toolEntries,
    usedInMessages
} from "@/lib/polar/tool-relevance";
import { trimEarlierResults, withCachedHistory } from "@/lib/polar/history-trim";
import { isComputerTool } from "@/lib/polar/computer-steps";
import { runComputerStep } from "@/lib/computers/computer-workspace";
import { recordAudit } from "@/lib/audit-service";
import { computerSettingsOf } from "@/lib/polar/computer-settings-store";
import { controllableComputers, keepLastShots, polarComputerTools } from "@/lib/polar/computer-tools";
import { namedApps } from "@/lib/mcp/search-intent";
import { POLAR_REFINES, polarSystemPrompt, refineLine, timeZoneLine } from "@/lib/polar/prompt";
import { agentSkills, enabledSkills } from "@/lib/polar/skills/store";
import { GROUP_MEMBERS_MAX } from "@/lib/polar/agents/group";
import { groupTurn, setGroup } from "@/lib/polar/agents/group-service";
import { listAgents, polarThreadAgent } from "@/lib/polar/agents/store";
import { agentAllows, agentApproval, withAgentRules } from "@/lib/polar/agents/chat-permissions";
import type { DomainRule } from "@/lib/polar/permission-mode";
import { permissionState, saveDomainRule } from "@/lib/polar/permission-store";
import {
    domainGrantsIn,
    gateApproval,
    gateApproves,
    withGate,
    type GateTool
} from "@/lib/polar/permission-gate";
import * as subagentTasks from "@/lib/polar/subagents/task-tool";
import { turnBudget, withBudgetPart } from "@/lib/polar/subagents/turn-budget";
import { budgetPromptLine } from "@/lib/polar/subagents/sizing";
import { subagentTypes } from "@/lib/polar/subagents/types";
import { takeFinishedBackground } from "@/lib/polar/subagents/store";
import { TASK_TOOL } from "@/lib/polar/subagents/shared";
import { agentPrompt, agentTurnChoices } from "@/lib/polar/agents/shared";
import { trialSkillSchema } from "@/lib/polar/skills/shared";
import { ownEnigma } from "@/lib/agents/agent-defaults-service";
import { enigmaCatalogue } from "@/lib/polar/skills/enigma-catalogue";
import { effectiveUpstreamSkills } from "@/lib/polar/skills/override-store";
import { chatCommandSkills } from "@/lib/polar/skills/enigma-commands";
import {
    USE_SKILL,
    chatSkills,
    enigmaPrompt,
    polarSkillTools,
    readTrialSkill,
    skillsPrompt
} from "@/lib/polar/skills/tools";
import { POLAR_CARD_TOOL, wantsCard } from "@/lib/polar/visual-extras";
import {
    POLAR_CARD_ENTRY,
    polarCardTools,
    polarDrawTools,
    polarVisualTools
} from "@/lib/polar/visual-tool";
import { polarWeatherTools } from "@/lib/polar/weather";
import { polarRepoTools } from "@/lib/polar/code-host-tools";
import { BROWSER_TOOL, isBrowserTool } from "@/lib/polar/browser-steps";
import { blockedSitesFor } from "@/lib/polar/company/load";
import { browserApprovalFor, polarBrowserTools } from "@/lib/polar/browser-tools";
import { signInOffered } from "@/lib/polar/sign-in-switch";
import { CHAT_ASKER, polarSignInTools, SIGN_IN_TOOL } from "@/lib/polar/sign-in-tool";
import { aboutRepository } from "@/lib/polar/code-host";
import { codeTaskPrompt, polarCodeTaskSchema } from "@/lib/polar/code-task";
import {
    NATIVE_SEARCH_STAND_INS,
    WEB_APPROVAL,
    polarWebTools,
    withoutPastProviderSearches
} from "@/lib/polar/web";
import { readCappedBody } from "@/lib/request-body";
import { mediaPickSchema, POLAR_IMAGE_TOOL, POLAR_VIDEO_TOOL } from "@/lib/polar/media/shared";
import { offeredMediaTools, polarMediaTools } from "@/lib/polar/media/tool";
import { rateLimit } from "@/lib/rate-limit-service";
import { chatMentions, withMentionNotes } from "@/lib/polar/menu/chat";
import { refusalSentence } from "@/lib/polar/menu/refusal";
import { inlinePolarFiles, type UnreadableFile } from "@/lib/polar/attachments";
import {
    MEMORY_APPROVAL,
    polarMemoryEnabled,
    polarMemoryPrompt,
    polarMemoryTools
} from "@/lib/polar/memory";
import { startPolarTitle } from "@/lib/polar/titles";
import { polarPreferences } from "@/lib/polar/preferences";
import { startPolarSuggestion } from "@/lib/polar/suggestions";
import {
    helperReasoning,
    helperMaySpend,
    polarHelperModel,
    recordHelperUsage,
    type PolarHelper
} from "@/lib/polar/helper-model";
import { fenceSummary, splitAtCompaction } from "@/lib/polar/compaction";
import {
    noteNoFinalAnswer,
    noteToolMarkup,
    toolMarkupIn,
    turnSignals
} from "@/lib/polar/automatic";
import { withCallFrame } from "@/lib/polar/call-frame";
import { withAppNotes } from "@/lib/polar/connectors/app-notes";
import { appNotesSchema } from "@/lib/polar/connectors/app-shared";
import { compressForChat } from "@/lib/polar/quality/summarizer";
import {
    answerUsage,
    stepContext,
    polarLimitReached,
    recordPolarUsage,
    answerTiming,
    recordPolarToolUse,
    routeRecord
} from "@/lib/polar/usage";
import { attachedKnowledge, attachedNote } from "@/lib/polar/knowledge/service";
import { ensurePolarThread, polarThreadInstructions, savePolarMessages } from "@/lib/polar/threads";
import {
    answeredBy,
    passedOverProviders,
    failedTurn,
    reasoningFor,
    rememberRefusal,
    resolvePolarModel
} from "@/lib/polar/models";
import { planPolarTurn } from "@/lib/polar/turn-plan";
import { threadConversation } from "@/lib/polar/router/sticky";
import { isToolFailure, toolFailureText, withTaggedToolErrors } from "@/lib/polar/tool-failure";
import { POLAR_RUNS_MAX, beginPolarRun } from "@/lib/polar/runs";
import { estimatedUsage } from "@/lib/polar/stopped-usage";
import { GOAL_CONDITION_MAX, goalHasRoom, goalTurnOf } from "@/lib/polar/goals";
import { goalCheckStream } from "@/lib/polar/goal-service";
import { polarGoal, savePolarGoal, setPolarGoal } from "@/lib/polar/goal-store";
import { noticePolarRunEnd } from "@/lib/polar/run-notices";
import { polarOutputTokens } from "@/lib/polar/credit";
import { withoutEarlierReasoning } from "@/lib/polar/reasoning-replay";
import { streamTiming } from "@/lib/polar/stream-timing";
import { streamlessReason } from "@/lib/polar/bedrock-stream";
import type { BedrockStreamRefusal } from "@/lib/polar/provider-failure";
import {
    FINAL_ANSWER_NUDGE,
    failureIntoAnswer,
    finalAnswer,
    noAnswerReason
} from "@/lib/polar/unanswered";
import {
    FAILURE_PART,
    classifyProviderFailure,
    encodePolarFailure,
    providerSaid,
    failureLogLine,
    withoutFailures,
    type StoredFailure
} from "@/lib/polar/provider-failure";
import {
    modelChoiceSchema,
    pageContextSchema,
    POLAR_SEND_MOST,
    storedScreen,
    withScreenNotes
} from "@/lib/polar/shared";

import { localFailureOf, subscriptionFailureOf } from "@/lib/polar/claude-subscription/model";
import { serverBindingSchema } from "@/lib/polar/server-command";
import { sessionCan } from "@/lib/session";
import { WEATHER_TOOL } from "@/lib/polar/weather";
import { POLAR_VISUAL_TOOL } from "@/lib/polar/visuals";
import { withPairedToolCalls } from "@/lib/polar/tool-pairing";
import { polarServerTools, serverCommandApprovalFor } from "@/lib/polar/server-command-tools";

export const dynamic = "force-dynamic";

/** Said to the model on a turn under lockdown mode, so it tells the person why
 *  rather than claiming it has no web access at all. */
const LOCKDOWN_PROMPT =
    "Lockdown mode is on for this account (Account > Security). Web search, reading pages, connectors, commands on servers, the person's own scripts and every tool that sends, shares, deploys or starts an agent session are switched off. If the person asks for any of them, say lockdown mode is on and that they can turn it off under Account > Security.";

/** Biggest request accepted: a conversation plus a few pictures. */
const BODY_MAX = 12 * 1024 * 1024;
/** Most tool steps one turn may take before it has to answer. */
const STEP_MAX = 12;

const bodySchema = z.object({
    threadId: z.string().uuid(),
    messages: z.array(z.unknown()).min(1).max(POLAR_SEND_MOST),
    choice: modelChoiceSchema,
    context: pageContextSchema.nullable().default(null),
    /** The message the newest one follows: its parent, for edit versions. */
    parentId: z.string().max(64).nullable().default(null),
    /** The project a new thread is filed under; ignored for an existing one. */
    projectId: z.string().uuid().nullable().default(null),
    /** The custom agent a new chat starts with; a stored chat keeps its own. */
    agentId: z.string().uuid().nullable().default(null),
    /** Agents added before the first message; a stored chat keeps its own. */
    members: z.array(z.string().uuid()).max(GROUP_MEMBERS_MAX).default([]),
    /** A new thread made temporary: not listed, no memory, deleted on leave. */
    temporary: z.boolean().default(false),
    /** False for a turn sent on a command's own model: the thread keeps the
     *  model it was on, so the next message goes back to it. */
    remember: z.boolean().default(true),
    /** Whether the person left web search on for this turn. */
    web: z.boolean().default(true),
    /** Polar's tools the person switched off in its settings: not offered. */
    off: z.array(z.string().max(200)).max(2000).default([]),
    /** The MCP servers the person switched off as a whole (`tool-servers.ts`):
     *  none of their tools is offered, whatever each one's own switch says. */
    serversOff: z.array(z.string().max(300)).max(100).default([]),
    /** An answer asked again from its row with more detail or fewer words. */
    refine: z.enum(POLAR_REFINES).nullable().default(null),
    /** The person's own instructions for one column of a comparison. */
    columnPrompt: z.string().trim().max(4000).nullable().default(null),
    /** Whether the person left their connectors on for this turn. */
    connectors: z.boolean().default(true),
    /** What the connector views open in the chat show now, for the model. */
    views: appNotesSchema,
    /** A skill being tried before it is added: honored in a temporary chat only. */
    trialSkill: trialSkillSchema.nullable().default(null),
    /** A Code task answered by Polar itself: the repository it is about. */
    code: polarCodeTaskSchema.nullable().default(null),
    /** The server the chat was asked from (its terminal's Ask Polar): what
     *  server_run_command targets when the model names none. */
    server: serverBindingSchema.nullable().default(null),
    /** What a voice call's camera or shared screen showed as this message was
     *  said: the model reads it, the chat does not keep it. */
    frame: z
        .string()
        .max(512 * 1024)
        .regex(/^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/)
        .nullable()
        .default(null),
    /** "Create an image" or "Create a video" picked in the composer for this
     *  message: the model is made to call that tool, on that model. */
    make: mediaPickSchema.nullable().default(null),
    /** The browser's own time zone, for a person whose preference is the
     *  automatic one: the server cannot see their clock. An unknown name is
     *  dropped rather than refusing the turn. */
    timeZone: z.string().trim().max(64).refine(isTimeZone).nullable().default(null).catch(null)
});

/** Whether a message carries an image file. */
function sendsImageFiles(message: UIMessage | undefined): boolean {
    return !!message?.parts.some(
        (part) =>
            part.type === "file" &&
            typeof part.mediaType === "string" &&
            part.mediaType.startsWith("image/")
    );
}

function refuse(code: string, status: number): NextResponse {
    return NextResponse.json({ error: code }, { status });
}

/**
 * A turn the model was never asked, answered as a message with why, so the
 * conversation keeps the question and the reason it went unanswered.
 */
function refusedTurn(
    messages: UIMessage[],
    failure: StoredFailure,
    save: (finished: UIMessage[]) => Promise<void>
): Response {
    return createUIMessageStreamResponse({
        stream: createUIMessageStream({
            originalMessages: messages,
            generateId,
            execute: ({ writer }) => {
                writer.write({ type: "start" });
                writer.write({ type: FAILURE_PART, data: failure });
                writer.write({ type: "finish" });
            },
            onFinish: ({ messages: finished }) => save(finished)
        })
    });
}

/** The first text of a user message, for a new thread's title. */
function firstText(message: UIMessage | undefined): string {
    const part = message?.parts.find((entry) => entry.type === "text");
    return part && "text" in part ? part.text : "";
}

export async function POST(request: Request): Promise<Response> {
    const user = await polarCaller();
    if (user instanceof NextResponse) return user;
    // The open workspace's agents and skills: the same shelf the settings list.
    const org = await polarShelfOrg(user);
    // An administrator looking through somebody else's eyes is not that person,
    // and Polar does things in its user's name.
    if (user.viewingAs) return refuse("view_as", 403);

    const limited = await rateLimit(`polar-chat:${user.id}`, 30, 60_000);
    if (!limited.ok) return refuse("rate_limited", 429);

    const bytes = await readCappedBody(request, BODY_MAX);
    if (!bytes) return refuse("too_large", 413);
    let raw: unknown;
    try {
        raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
        return refuse("invalid", 400);
    }
    const body = bodySchema.safeParse(raw);
    if (!body.success) return refuse("invalid", 400);

    const access = await polarAccessFor(user.id);
    const policy = access.company ?? UNRESTRICTED;
    if (!allowsFeature(policy, body.data.code ? "code" : "chat")) return refuse("feature_off", 403);
    // The person's plugins hear the message; they never hold the turn up.
    void dispatchPluginEvent(user.id, "message.sent", { threadId: body.data.threadId }).catch(
        () => undefined
    );
    // The chat's custom agent (`lib/polar/agents`): the one it was started with,
    // read again on every turn so an edit to the agent reaches it at once.
    const lead = await polarThreadAgent(user.id, body.data.threadId, body.data.agentId, org);
    // In a chat with more than one agent, the one named answers; else the lead.
    const group = lead
        ? await groupTurn(
              user.id,
              body.data.threadId,
              lead,
              firstText(body.data.messages.at(-1) as UIMessage | undefined),
              body.data.members
          )
        : null;
    const agent = group?.agent ?? null;
    // Lockdown mode keeps the web, connectors and the person's own scripts out
    // of the turn, so a page or file with hidden instructions has nowhere to
    // send what it read.
    const lockedDown = await polarLockdownOn(user.id);
    // The model answering this turn, once it is planned below: a coding session
    // a tool starts from here runs on it (`McpCaller.chatModel`).
    const turnModel: { current: { provider: string; model: string } | null } = { current: null };
    const [toolset, connectorSet, customSet] = await Promise.all([
        polarTools(
            user,
            body.data.code,
            {
                tools: body.data.off,
                servers: body.data.serversOff,
                lockdown: lockedDown
            },
            () => turnModel.current
        ),
        polarConnectorTools(
            user,
            access,
            agent && agent.connectorIds.length > 0 ? new Set(agent.connectorIds) : null
        ),
        // The person's own scripts, run in their own session sandbox.
        polarCustomTools(user.id).catch((error: unknown) => {
            console.error("polar: could not read the custom tools", error);
            return { tools: {}, approval: {}, described: {} };
        })
    ]);
    // Tools the person switched off in Polar's settings: never offered, and
    // never turned up by find_tools either.
    const off = offWithServers(body.data.off, body.data.serversOff, {
        ...Object.fromEntries(Object.keys(toolset.tools).map((name) => [name, {}])),
        ...connectorSet.described
    });
    if (lockedDown) {
        for (const [name, described] of Object.entries(toolset.described)) {
            if (withheldUnderLockdown({ name, readOnly: !described.writes })) off.add(name);
        }
    }
    const web = access.web && body.data.web && (agent?.web ?? true) && !lockedDown;
    const visualTools = { ...polarVisualTools(), ...polarDrawTools() };
    const cardTools = polarCardTools();
    // Pictures and videos, only the kinds this person has a model for.
    const mediaTools = await offeredMediaTools({
        userId: user.id,
        access,
        threadId: body.data.threadId,
        pick: body.data.make
    }).catch((error: unknown) => {
        console.error("polar: could not read the media models", error);
        return {} as ToolSet;
    });
    const made = body.data.make
        ? body.data.make.kind === "image"
            ? POLAR_IMAGE_TOOL
            : POLAR_VIDEO_TOOL
        : null;
    const weatherTools = polarWeatherTools();
    // What discovery searches and loads from: Polaris's tools, the cards a turn
    // may start without, and the connectors' while they are on for this turn.
    const catalog = [
        ...toolset.catalog,
        RENDER_UI_ENTRY,
        POLAR_CARD_ENTRY,
        ...toolEntries({ ...visualTools, ...(web ? weatherTools : {}) }),
        ...(body.data.connectors && !lockedDown ? connectorSet.catalog : [])
    ].filter((entry) => !off.has(entry.name));
    // The connector tools this turn offers, for the system prompt's naming.
    const offeredConnectors =
        body.data.connectors && !lockedDown
            ? Object.keys(connectorSet.tools).filter((name) => !off.has(name))
            : [];
    // Known to the check even while memory is off, so an older turn that used
    // them still reads as valid.
    const memoryTools = polarMemoryTools(user.id, body.data.threadId);
    const screenTools = {
        ...currentViewTool(body.data.context, async (name, input) =>
            off.has(name) ? null : toolset.call(name, input)
        ),
        ...findToolsTool(catalog)
    };
    const uiTools = polarUiTools();
    const repoTools = polarRepoTools(user.id);
    const browserTools = polarBrowserTools(user.id);
    // A company rule that cannot be read offers no browser at all.
    const orgBlocked = await blockedSitesFor(user.id).catch(() => ["*."]);
    // Put to the person in the chat; offered to this turn only, never to a subagent.
    const askTools = polarAskTools();
    // Commands on a server: registered always so an older turn validates,
    // offered only where this person may open a terminal at all. Kept from
    // subagents, which would run them out of the person's sight. Never under
    // lockdown mode: a command on a server reaches any host it likes.
    const mayRunCommands =
        !lockedDown && (await sessionCan(user, "deploy.manage").catch(() => false));
    const serverTools = await polarServerTools(user, body.data.server);
    const checked = await safeValidateUIMessages({
        messages: body.data.messages,
        tools: {
            ...toolset.tools,
            ...screenTools,
            ...memoryTools,
            ...agentOwnTools({ agentId: "", userId: user.id, owner: false, limits: {} }),
            ...visualTools,
            ...cardTools,
            // Every turn knows their names, so an older answer still validates.
            ...polarMediaTools({
                userId: user.id,
                access,
                threadId: body.data.threadId,
                pick: null
            }),
            ...uiTools,
            ...weatherTools,
            ...repoTools,
            ...browserTools,
            ...polarComputerTools([], { taskId: user.id, images: false }).tools,
            ...polarSignInTools(user.id, { asker: CHAT_ASKER, blocked: [] }),
            ...askTools,
            ...serverTools,
            ...NATIVE_SEARCH_STAND_INS,
            ...polarWebTools("", ""),
            ...connectorSet.tools,
            ...connectorStandIns(body.data.messages, connectorSet.tools),
            ...customSet.tools,
            ...polarSkillTools([]),
            ...subagentTasks.taskToolStandIn()
        } as never
    });
    if (!checked.success) return refuse("invalid", 400);
    // A form's answer is checked against the form the model drew, and its text
    // written from the checked values (`forms.ts`).
    const replied = checkFormReply(checked.data as UIMessage[]);
    if (!replied) return refuse("invalid", 400);
    // A question the person moved past without answering is settled as such
    // (`ask.ts`), so no call reaches the model without a result.
    // What the newest question points at with "@", read as this person now.
    const pointed = await chatMentions(user, body.data.threadId, replied);
    if (!pointed.ok) {
        return NextResponse.json(
            {
                error: "mention_refused",
                message: await refusalSentence(pointed.code, pointed.label)
            },
            { status: 409 }
        );
    }
    const messages = settleUnansweredAsks(pointed.messages).map((message, index, list) =>
        // The newest question carries the screen it was asked on, stored with
        // it; older ones keep what they were saved with.
        index === list.length - 1 && message.role === "user"
            ? {
                  ...message,
                  metadata: {
                      ...((message.metadata as object | undefined) ?? {}),
                      screen: storedScreen(body.data.context)
                  }
              }
            : message
    );

    // A thread whose model has since been retired by its provider falls back to
    // the first model this person can use, and the answer says so.
    // An agent answers on its own models, the first that can be used
    // (`agentTurnChoices`); one that keeps to its list goes no further.
    // Every chat turn is offered Polaris's tools, so it never goes to a model
    // too small to call them (`automaticCandidates`).
    const building = asksForAutomation(
        firstText([...messages].reverse().find((message) => message.role === "user"))
    );
    // A follow-up in an automation's chat ("and the lights you did not do") is
    // still about that automation, whatever its own words are.
    const automationChat =
        building ||
        body.data.context?.record?.kind === "automation" ||
        !!body.data.context?.route.startsWith("/automations") ||
        messages.some((m) => m.role === "user" && asksForAutomation(firstText(m)));
    const signals = { ...turnSignals(messages), agentic: true, ...(building && { builds: true }) };
    // The thread stays on the model that answered it (`router/sticky.ts`), and
    // an image sent goes only to a model that reads images.
    // Rules that name this agent follow it into every call of the turn.
    enterRuleScope({ agentId: agent?.id ?? null });
    const planned = await planPolarTurn(user.id, body.data.choice, signals, access, agent, {
        conversation: threadConversation(body.data.threadId),
        needs: {
            tools: false,
            vision: body.data.frame !== null || sendsImageFiles(messages.at(-1))
        },
        surface: "chat"
    });
    if (typeof planned === "string") return refuse(planned, 409);
    let { resolved } = planned;
    // This chat can show a rule's question and send again.
    if (resolved.routed) resolved.routed.context.canAsk = true;
    const { choice, fellBackFrom, fellBackWhy, keptToPick } = planned;
    turnModel.current = { provider: resolved.option.provider, model: resolved.option.model };

    const owned = await ensurePolarThread(
        user.id,
        body.data.threadId,
        firstText(messages[0]),
        body.data.remember ? choice : null,
        body.data.projectId,
        body.data.temporary,
        body.data.code ?? null,
        // The one it was started with, whoever was named in this message.
        lead?.id ?? null,
        org,
        // A history with an answer in it belongs to a chat that was saved: one
        // deleted since is not brought back by the next turn sent from it.
        messages.some((message) => message.role === "assistant")
    );
    if (!owned) return refuse("not_found", 404);
    if (owned.created && lead && body.data.members.length > 0) {
        await setGroup(user.id, body.data.threadId, body.data.members);
    }
    // The stored kind decides, whatever this request said.
    const temporary = owned.temporary;
    // An agent keeps notes of its own, apart from the person's memory. A
    // temporary or locked down chat neither reads nor writes them.
    const agentNotes =
        agent && !temporary && !lockedDown
            ? {
                  tools: agentOwnTools({
                      agentId: agent.id,
                      userId: user.id,
                      owner: false,
                      limits: {}
                  }),
                  prompt: await notesPrompt(agent.id, user.id).catch(() => "")
              }
            : { tools: {}, prompt: "" };
    // The chat's /goal (`goals.ts`): the message that sets it names it, and a
    // turn the goal sends itself is admitted only while it has room left.
    const goalTurn = goalTurnOf(messages.at(-1));
    let goal = await polarGoal(user.id, body.data.threadId);
    const condition = goalTurn === "set" ? firstText(messages.at(-1)).trim() : null;
    if (condition !== null) {
        if (!condition || condition.length > GOAL_CONDITION_MAX) return refuse("invalid", 400);
    } else if (goalTurn && (!goal || !goalHasRoom(goal, Date.now()))) {
        return refuse("goal_ended", 409);
    } else if (goal?.status === "active" && goal.idle > 0 && messages.at(-1)?.role === "user") {
        // A goal paused for want of tool use is judged again from the next
        // message the person sends, as Claude Code resumes it.
        if (goalTurn !== "continue") {
            goal = { ...goal, idle: 0 };
            await savePolarGoal(user.id, body.data.threadId, goal);
        }
    }
    const parentFor = (index: number, list: readonly UIMessage[]): string | null =>
        index === list.length - 1 && list[index]?.role === "user"
            ? body.data.parentId
            : (list[index - 1]?.id ?? null);
    const save = async (finished: UIMessage[]): Promise<void> => {
        try {
            await savePolarMessages(user.id, body.data.threadId, finished, (index) =>
                parentFor(index, finished)
            );
        } catch (error) {
            console.error("polar: could not save the turn", error);
        }
    };

    // A question a widget answers - a translation, the weather, a sum, a
    // conversion, the time somewhere - is answered without the model
    // (`lib/polar/intents`): no tokens, no tools, no web search. A Code task,
    // a custom agent, a goal, a refine or a message with files always goes to
    // the model.
    const question =
        !goalTurn && goal?.status !== "active" && !body.data.code && !agent && !body.data.refine
            ? plainQuestion(messages)
            : null;
    // Read once: the widget answer and the system prompt both need the zone.
    const displayRead = resolveDisplayPreferencesFor(user.id).catch(() => null);
    const zoneRead = displayRead.then((display) =>
        display?.timeZone && display.timeZone !== "auto"
            ? display.timeZone
            : (body.data.timeZone ?? "UTC")
    );
    let early: HookOutcome | null = null;
    if (question && !off.has(POLAR_VISUAL_TOOL) && mightBeWidget(question)) {
        // The person's own hooks still hear the question, and may refuse it.
        const hooks = await chatHooks(user.id, body.data.threadId, resolved.model).catch(
            () => null
        );
        early = hooks
            ? await hooks
                  .run("UserPromptSubmit", { prompt: firstText(messages.at(-1)) }, request.signal)
                  .catch(() => NO_OUTCOME)
            : null;
        if (early && early.blocked !== null) {
            return refusedTurn(
                messages,
                { code: "hook_blocked", reason: early.blocked.slice(0, 2_000) },
                save
            );
        }
        const display = await displayRead;
        const zone = await zoneRead;
        const found = await intentAnswerFor(
            question,
            {
                userId: user.id,
                locale: display?.language ?? "en-US",
                timeZone: zone,
                now: Date.now(),
                web: access.web && body.data.web,
                weather: !off.has(WEATHER_TOOL),
                translateEngines: await sessionCan(user, "translate.use").catch(() => false),
                units: display?.temperature === "f" ? "imperial" : "metric"
            },
            body.data.threadId
        ).catch((error: unknown) => {
            console.error("polar: the widget answer failed, the model answers instead", error);
            return null;
        });
        if (found) {
            return intentTurnResponse({
                messages,
                found,
                userId: user.id,
                threadId: body.data.threadId,
                save
            });
        }
    }

    const pickedSkills = Boolean(agent && agent.skills.length > 0);
    const [instructions, remembers, savedSkills, enigma, builtinSkills] = await Promise.all([
        polarThreadInstructions(user.id, body.data.threadId),
        temporary ? Promise.resolve(false) : polarMemoryEnabled(user.id),
        // A chat still answers when the skills cannot be read; it just lists none.
        (pickedSkills && agent
            ? agentSkills(user.id, agent.skills)
            : enabledSkills(user.id, org)
        ).catch((error: unknown) => {
            console.error("polar: could not read the skills", error);
            return [];
        }),
        // Enigma's skills, for a person who has it on: names in the prompt,
        // bodies through the same tool. Unreadable is simply none.
        ownEnigma(user.id)
            .then(async ({ resolved }) => {
                if (!resolved.enabled) return null;
                const off = new Set(resolved.skillsOff);
                const { skills, commands } = await enigmaCatalogue();
                // With the person's and the instance's edits applied; when the
                // edits cannot be read, Enigma's own copies still load.
                const switchedOn = skills.filter((skill) => !off.has(skill.name));
                const own = await effectiveUpstreamSkills(user.id, switchedOn)
                    .then((found) => found.enigma)
                    .catch((error: unknown) => {
                        console.error("polar: could not read the skill edits", error);
                        return switchedOn;
                    });
                // Its "/" commands a chat can run load like skills; a skill of
                // the same name keeps it.
                return [
                    ...own,
                    ...chatCommandSkills(commands).filter(
                        (command) => !skills.some((skill) => skill.name === command.name)
                    )
                ];
            })
            .catch((error: unknown) => {
                console.error("polar: could not read the Enigma settings", error);
                return null;
            }),
        // The built-ins the person switched on, edits applied. An agent that
        // names its skills gets those alone.
        pickedSkills
            ? Promise.resolve([])
            : effectiveUpstreamSkills(user.id, [])
                  .then((found) => found.builtins)
                  .catch((error: unknown) => {
                      console.error("polar: could not read the built-in skills", error);
                      return [];
                  })
    ]);
    // The person's enabled skills, and the one a temporary chat is trying -
    // read again from the request on every turn, never stored.
    // A person's own skill keeps its name; a built-in of the same name steps aside.
    const skills = chatSkills(
        [
            ...savedSkills,
            ...builtinSkills.filter((skill) => !savedSkills.some((own) => own.name === skill.name))
        ],
        temporary ? readTrialSkill(body.data.trialSkill) : null
    );
    // A person's own skill keeps its name; Enigma's of the same name steps aside.
    const enigmaSkills = (enigma ?? []).filter(
        (skill) => !skills.some((own) => own.name === skill.name)
    );
    const allSkills = [...skills, ...enigmaSkills];
    const skillTools = allSkills.length > 0 ? polarSkillTools(allSkills) : {};
    // The memory index: pinned notes and the ones most relevant to what the
    // person just asked, from every chat's notes and this chat's project's.
    const memories = remembers
        ? await polarMemoryPrompt(user.id, {
              projectId: owned.projectId ?? null,
              query: firstText([...messages].reverse().find((message) => message.role === "user"))
          })
        : "";
    // The web is the administrator's to allow and the person's to switch off
    // for a turn; either one off and the tools are simply not offered.
    // Lockdown mode (Account > Security) is the person's own standing "no":
    // nothing that reaches outside Polaris is offered while it is on.
    const webTools = web ? polarWebTools(resolved.credential.provider, resolved.option.model) : {};
    // Reading a repository is reading the web, under the same switch. Always
    // registered; sent while the page shared or the conversation names one.
    const repoOffered =
        web &&
        (Boolean(body.data.code?.repo) || aboutRepository(body.data.context?.site?.url, messages));
    // The person's own browser, under the same switch: one tool, in every
    // turn, so Polar never answers that it has no way to scroll a page. With
    // no extension connected it answers with the step that connects one.
    const browserOffered = web;
    // The agent's allow / ask / deny rules (`lib/polar/agents/chat-permissions`):
    // a tool it denies whole is not offered, a denied call is refused.
    const agentRules = agent?.permission ?? [];
    // The person's permission mode, auto-approved kinds and site rules, held
    // under the administrator's cap on the server (`permission-store.ts`);
    // nothing in the request can raise them.
    const permissions = await permissionState(user.id);
    const gateRules: DomainRule[] = [...permissions.rules];
    const gate = { ...permissions, rules: gateRules };
    // Signing in with the vault, unless switched off for this mode. The
    // extension asks the person in its own window whatever the mode says.
    const signInOn =
        browserOffered &&
        !siteBlocked(orgBlocked, "") &&
        (await signInOffered(user.id, permissions.mode));
    const signInTools = signInOn
        ? polarSignInTools(user.id, {
              asker: agent ? { kind: "agent", id: agent.id, name: agent.name } : CHAT_ASKER,
              blocked: [
                  ...gateRules.filter((rule) => rule.effect === "deny").map((rule) => rule.pattern),
                  ...orgBlocked.map((site) => `*.${site}`)
              ]
          })
        : {};
    // The person's paired computers, while one has this switched on. Never
    // under lockdown mode: a window on it can say anything and reach anywhere.
    const computers = lockedDown
        ? []
        : await controllableComputers(user.id).catch((error: unknown) => {
              console.error("polar: could not read the computers", error);
              return [];
          });
    const computerPrefs = computers.length > 0 ? await computerSettingsOf(user.id).catch(() => null) : null;
    const computerUse = polarComputerTools(computers, {
        ...(computerPrefs ? { pointer: computerPrefs.pointer, restoreFocus: computerPrefs.restoreFocus } : {}),
        owner: user.id,
        record: (computerId, app, kind) =>
            void recordAudit({
                actorId: user.id,
                action: "polar.computer.step",
                targetType: "agent-runner",
                targetId: computerId,
                metadata: { app, kind }
            }),
        taskId: body.data.threadId ?? user.id,
        images:
            resolved.option.inputs.includes("image") ||
            (resolved.option.inputs.length === 0 && resolved.option.attachment)
    });
    const computerTools = computers.length > 0 && !automationChat ? computerUse.tools : {};
    // Something new said while Polar was using the computer: what it had not
    // done yet is dropped there.
    if (messages.at(-1)?.role === "user" && body.data.threadId) {
        const threadId = body.data.threadId;
        void Promise.all(computers.map((computer) => runComputerStep(computer.id, threadId, { kind: "redirect" }))).catch(() => undefined);
    }
    const tools = withAgentRules(
        {
            ...computerTools,
            ...screenTools,
            ...Object.fromEntries(Object.entries(toolset.tools).filter(([name]) => !off.has(name))),
            ...(remembers ? memoryTools : {}),
            ...agentNotes.tools,
            ...visualTools,
            ...cardTools,
            ...uiTools,
            ...webTools,
            // The forecast is fetched from outside the instance: the web switch.
            ...(web ? weatherTools : {}),
            ...(web ? repoTools : {}),
            ...(web
                ? polarBrowserTools(
                      user.id,
                      (input, sent) =>
                          gateApproves(gate, BROWSER_TOOL, input, sent) ||
                          agentAllows(BROWSER_TOOL, input, agentRules),
                      orgBlocked
                  )
                : {}),
            ...signInTools,
            ...Object.fromEntries(
                offeredConnectors.map((name) => [name, connectorSet.tools[name]!])
            ),
            ...(lockedDown
                ? {}
                : Object.fromEntries(
                      Object.entries(customSet.tools).filter(([name]) => !off.has(name))
                  )),
            ...skillTools
        },
        agentRules
    );
    // Subagents (`lib/polar/subagents`): a child run of this loop with a subset
    // of `tools` above. Foreground ones stop with this turn; `parentStop` is
    // tied to the run's own stop switch once the run exists.
    const parentStop = new AbortController();
    const gateTools: Record<string, GateTool | undefined> = {
        ...toolset.described,
        ...connectorSet.described
    };
    const toolRules = agentApproval(
        gateApproval(
            {
                ...toolset.approval,
                ...customSet.approval,
                ...(body.data.connectors ? connectorSet.approval : {}),
                ...(remembers ? MEMORY_APPROVAL : {}),
                ...(web ? WEB_APPROVAL : {}),
                ...(web ? browserApprovalFor(user.id) : {}),
                ...computerUse.approval,
                ...(mayRunCommands ? serverCommandApprovalFor(body.data.server) : {})
            },
            [...Object.keys(tools), ...(mayRunCommands ? Object.keys(serverTools) : [])],
            gate,
            gateTools
        ),
        [...Object.keys(tools), ...(mayRunCommands ? Object.keys(serverTools) : [])],
        agentRules,
        new Set(
            Object.entries(toolset.described)
                .filter(([, described]) => described.grantable === false)
                .map(([name]) => name)
        )
    );
    const approvalRules = withRuleApproval(
        toolRules,
        [...Object.keys(tools), ...(mayRunCommands ? Object.keys(serverTools) : [])],
        () => ({
            userId: user.id,
            surface: "chat",
            canAsk: true,
            provider: resolved.option.provider,
            model: resolved.option.model,
            costInput: resolved.option.costInput
        })
    );
    const ownAgents = await listAgents(user.id, org).catch((error: unknown) => {
        console.error("polar: could not read the agents for subagents", error);
        return [];
    });
    // What this prompt allows (`sizing.ts`): a ceiling typed in it is held in
    // code, the size guideline is advice the system prompt carries.
    const agentBudget = await turnBudget(user.id, body.data.threadId, messages);
    const taskTools = subagentTasks.polarTaskTools({
        userId: user.id,
        threadId: body.data.threadId,
        // A subagent works out of sight: never the person's screen.
        tools: Object.fromEntries(Object.entries(tools).filter(([name]) => !isComputerTool(name))),
        approval: approvalRules as never,
        webNames: new Set([
            ...Object.keys(webTools),
            ...Object.keys(weatherTools),
            ...Object.keys(repoTools),
            ...Object.keys(browserTools),
            SIGN_IN_TOOL
        ]),
        active: (found) => activeFor(found),
        resolve: async (type) => {
            if (!type.agent) return resolved;
            for (const next of agentTurnChoices(type.agent, choice)) {
                const attempt = await resolvePolarModel(user.id, next, signals, access);
                if (typeof attempt !== "string") return attempt;
            }
            const keeps = type.agent.modelPolicy === "required" && type.agent.models.length > 0;
            return keeps ? null : resolved;
        },
        signal: parentStop.signal,
        depth: 0,
        types: subagentTypes([
            // One asked for by "@" is offered whatever its own settings say
            // about being picked by name.
            ...ownAgents.filter((own) => !pointed.agents.some((one) => one.id === own.id)),
            ...pointed.agents.map((one) => ({
                ...one,
                mode: "all" as const,
                description: one.description || one.name
            }))
        ]),
        spent: async (child, usage) => {
            const answered = answeredBy(child);
            await recordPolarUsage({
                userId: user.id,
                threadId: body.data.threadId,
                messageId: null,
                provider: answered.option.provider,
                model: answered.option.model,
                payer: answered.credential.source === "instance" ? "instance" : "own",
                usage: answerUsage(usage, answered.option),
                ...routeRecord(child)
            });
        },
        started: { count: 0 },
        budget: agentBudget.budget,
        budgetSince: agentBudget.since,
        maxAgents: agentBudget.maxAgents
    });
    // What the model is sent: the discovery tools, and any tool this
    // conversation already reached for or loaded. Every one stays registered, so an
    // approval or an older turn naming one still resolves.
    const always = [
        READ_CURRENT_VIEW,
        FIND_TOOLS,
        // Drawing a chart or a forecast is no part of editing an automation,
        // and their schemas are thousands of tokens a step: find_tools loads
        // them when the conversation moves on.
        ...(automationChat ? [] : Object.keys(visualTools)),
        ...(automationChat ? [] : Object.keys(mediaTools).filter((name) => !off.has(name))),
        // The layout tool only for a question a layout helps; any other finds it.
        ...(wantsLayout(firstText(messages.at(-1))) ? [RENDER_UI_TOOL] : []),
        ...(!automationChat && wantsCard(firstText(messages.at(-1))) ? [POLAR_CARD_TOOL] : []),
        ...Object.keys(remembers ? memoryTools : {}),
        ...Object.keys(agentNotes.tools),
        ...Object.keys(webTools),
        ...Object.keys(web && !automationChat ? weatherTools : {}),
        ...(repoOffered ? Object.keys(repoTools) : []),
        ...(browserOffered ? [BROWSER_TOOL] : []),
        ...Object.keys(computerTools),
        ...(SIGN_IN_TOOL in tools ? [SIGN_IN_TOOL] : []),
        // Skills are listed in the system prompt, so the tool that reads them goes with it.
        ...(USE_SKILL in skillTools ? [USE_SKILL] : []),
        ...(TASK_TOOL in taskTools ? [TASK_TOOL] : []),
        ...Object.keys(askTools),
        // Sent while the chat is bound to a server; reached for by name after.
        ...(mayRunCommands && body.data.server ? Object.keys(serverTools) : [])
    ];
    // The six browser_* tools `browser` replaced stay registered for old turns
    // but are never sent again.
    const used = new Set(
        [...usedInMessages(messages as never)].filter(
            (name) => !isBrowserTool(name) || name === BROWSER_TOOL
        )
    );
    // A turn that builds an automation starts with the tools that write one and
    // without the ones that operate the house now (`automation-request.ts`).
    const latest = firstText([...messages].reverse().find((m) => m.role === "user"));
    // Searching across apps only when the question names one.
    let noSearch = building;
    if (automationChat && !building) {
        const { mcpSearchProviders } = await import("@/lib/mcp/catalog");
        noSearch = namedApps(latest, await mcpSearchProviders()).size === 0;
    }
    const activeFor = (found: ReadonlySet<string>) => {
        const loaded = boundedLoad(found, used);
        // A tool the person asked for is in reach from the first step.
        for (const name of pointed.tools) if (!off.has(name)) loaded.add(name);
        if (automationChat) for (const name of AUTOMATION_TOOLS) loaded.add(name);
        return activeToolNames(catalog, always, loaded).filter(
            (name) => !(building && ACTING_TOOLS.has(name)) && !(noSearch && SEARCH_TOOLS.has(name))
        ) as (keyof typeof tools & string)[];
    };
    // A tool that throws is told apart from the provider failing (`tool-failure.ts`).
    // The person's own hooks (`user-hooks/chat.ts`): the account's and the
    // chat's project's. Unreadable is none; a hook never stops a turn by failing.
    const hooks = await chatHooks(user.id, body.data.threadId, resolved.model).catch(
        (error: unknown) => {
            console.error("polar: could not read the hooks", error);
            return null;
        }
    );
    const turnTools = withTaggedToolErrors(
        withChatHooks(
            withGate(
                {
                    ...tools,
                    ...taskTools,
                    ...askTools,
                    // Not in `tools`: a subagent's picture would be seen by nobody.
                    ...withAgentRules(
                        Object.fromEntries(
                            Object.entries(mediaTools).filter(([name]) => !off.has(name))
                        ),
                        agentRules
                    ),
                    ...(mayRunCommands ? withAgentRules(serverTools, agentRules) : {})
                },
                gate,
                gateTools
            ),
            hooks
        )
    );

    // The administrator's token ceilings bound the key this Polaris shares; a
    // person's own key is theirs to spend.
    if (resolved.credential.source === "instance") {
        const hit = await polarLimitReached(user.id);
        if (hit) return refusedTurn(messages, { code: "usage_limit", ...hit }, save);
    }
    // UserPromptSubmit: a hook may refuse the message, or add context to it.
    const asked = messages.at(-1)?.role === "user" ? firstText(messages.at(-1)) : null;
    const submitted =
        early ??
        (hooks && asked !== null
            ? await hooks
                  .run("UserPromptSubmit", { prompt: asked }, request.signal)
                  .catch(() => NO_OUTCOME)
            : NO_OUTCOME);
    if (submitted.blocked !== null) {
        return refusedTurn(
            messages,
            { code: "hook_blocked", reason: submitted.blocked.slice(0, 2_000) },
            save
        );
    }

    // A file the model cannot read is sent as its text; one with no text to
    // take out stops the turn with its name instead of being dropped unseen.
    const unreadable: UnreadableFile[] = [];
    // After a compaction marker the model reads its summary and what follows
    // it, never the history it replaced (`compaction.ts`).
    const compacted = splitAtCompaction(messages);
    const sendable = await inlinePolarFiles(
        user.id,
        withoutPastProviderSearches(compacted.messages),
        resolved.option,
        unreadable
    );
    if (unreadable[0] !== undefined) {
        const [first] = unreadable;
        return refusedTurn(
            messages,
            { code: "file_unreadable", name: first.name, reason: first.reason },
            save
        );
    }

    // The answer runs on its own, not on this request: leaving the chat leaves
    // it answering, and only its stop (`chat/[id]/stream`) ends it.
    // An earlier answer's reasoning is never sent back (`reasoning-replay.ts`).
    // A tool call stored without its result (a turn stopped mid-tool) is
    // answered as interrupted: the SDK and every provider refuse it otherwise,
    // on this turn and every later one (`tool-pairing.ts`).
    // Compressed first when the person turned that on (`quality/summarizer.ts`).
    const compressed = await compressForChat(
        user.id,
        trimEarlierResults(
            withPairedToolCalls(
                await convertToModelMessages(
                    withScreenNotes(
                        withMentionNotes(withoutEarlierReasoning(withoutFailures(sendable)))
                    ),
                    // Polaris's tools say how their results read to a model.
                    {
                        tools: {
                            ...toolset.tools,
                            ...connectorSet.tools,
                            ...connectorStandIns(body.data.messages, connectorSet.tools),
                            ...subagentTasks.taskToolStandIn()
                        }
                    }
                )
            )
        ),
        resolved,
        request.signal
    );
    const modelMessages = withCallFrame(
        withAppNotes(compressed, body.data.connectors && !lockedDown ? body.data.views : []),
        body.data.frame
    );
    // "Always for this site" answered on a card in this turn: stored for the
    // person now, from the call's own address, and honored from this step on.
    for (const grant of domainGrantsIn(modelMessages as never)) {
        const saved = await saveDomainRule(user.id, grant.pattern, grant.effect).catch(
            (error: unknown) => {
                console.error("polar: could not store a trusted site", error);
                return null;
            }
        );
        if (saved && typeof saved === "object") gateRules.push(saved);
        else if (saved) console.warn(`polar: a trusted site was not stored (${saved})`);
    }
    const run = beginPolarRun(
        user.id,
        body.data.threadId,
        (end) => void noticePolarRunEnd(end, resolved.option.name)
    );
    if (run === "busy") return refuse("running", 409);
    if (run === "too_many") {
        return refusedTurn(messages, { code: "too_many_runs", max: POLAR_RUNS_MAX }, save);
    }
    run.watch(request.signal);
    if (run.signal.aborted) parentStop.abort();
    else run.signal.addEventListener("abort", () => parentStop.abort(), { once: true });
    // Background subagents that ended since the last turn: their reports.
    const finishedBackground = await takeFinishedBackground(user.id, body.data.threadId).catch(
        (error: unknown) => {
            console.error("polar: could not read the finished subagents", error);
            return [];
        }
    );
    if (condition) {
        goal = await setPolarGoal(user.id, body.data.threadId, condition).catch((error) => {
            console.error("polar: could not set the goal", error);
            return null;
        });
    }
    // A new question is kept now, so the chat opened again mid-answer shows it;
    // a turn that continues an answer is already stored.
    if (messages.at(-1)?.role === "user") await save(messages);

    const startedAt = Date.now();
    // When the model wrote its first token, text or thinking: time to first
    // token, the latency the provider consoles report beside the total.
    let firstTokenAt: number | undefined;
    // How the answer arrived, for the turn's stream log line (`stream-timing.ts`).
    const arrival = streamTiming(startedAt);
    // Why the answer was not streamed (`bedrock-stream.ts`), when it was not.
    let streamless: BedrockStreamRefusal | null = null;
    let spent: ReturnType<typeof answerUsage> | undefined;
    // The newest step's own counts: what the conversation measures now, for
    // the context bar. `totalUsage` sums every step and overstates it.
    let lastStep: { inputTokens: number | undefined; outputTokens: number | undefined } | undefined;
    // One breakpoint after the tools and the system prompt: Anthropic caches
    // that prefix (docs.anthropic.com prompt caching); OpenAI and Gemini
    // cache a byte-identical prefix on their own.
    const agentKnowledge = agent
        ? await attachedKnowledge(user.id, [{ agentId: agent.id }])
              .then(attachedNote)
              .catch(() => "")
        : "";
    const system: SystemModelMessage = {
        role: "system",
        content: [
            polarSystemPrompt(user.name, instructions, memories, web),
            timeZoneLine(await zoneRead),
            agent ? agentPrompt(agent) : "",
            agentNotes.prompt,
            group?.brief ?? "",
            agentKnowledge,
            connectorsPrompt(connectorSet, offeredConnectors),
            lockedDown ? LOCKDOWN_PROMPT : "",
            codeTaskPrompt(body.data.code),
            skillsPrompt(skills),
            enigma ? enigmaPrompt(enigmaSkills) : "",
            fenceSummary(compacted.summary),
            subagentTasks.finishedBackgroundPrompt(finishedBackground),
            TASK_TOOL in taskTools ? budgetPromptLine(agentBudget.budget) : "",
            // Only on a turn asked again from an answer's row: that turn's
            // prefix is not cached, every other one is.
            refineLine(body.data.refine),
            body.data.columnPrompt
                ? `The person's instructions for this answer:\n${body.data.columnPrompt}`
                : "",
            computerPrefs?.instructions && "computer_act" in computerTools
                ? `How the person wants their computer used:\n${computerPrefs.instructions}`
                : "",
            submitted.context.length > 0
                ? `<user-prompt-submit-hook>\n${submitted.context.join("\n")}\n</user-prompt-submit-hook>`
                : ""
        ]
            .filter(Boolean)
            .join("\n\n"),
        providerOptions: { anthropic: { cacheControl: { type: "ephemeral" } } }
    };
    const reasoning = reasoningFor(
        resolved.automatic === "fast" ? "fast" : choice.intelligence,
        resolved.option
    );
    const result = streamText({
        // The router retries and walks keys and fallbacks itself
        // (`router/chain.ts`); the SDK's own retries would walk it all again.
        maxRetries: 0,
        model: resolved.model,
        system,
        messages: modelMessages,
        tools: turnTools,
        activeTools: activeFor(new Set()),
        // A tool find_tools turned up is sent from the next step on, and the
        // last step has to answer.
        prepareStep: ({ stepNumber, steps, messages: sent }) => ({
            ...nextStep(stepNumber, STEP_MAX, steps as never, activeFor),
            // Asked for in the composer: the first step makes it.
            ...(stepNumber === 0 && made && made in turnTools
                ? { toolChoice: { type: "tool" as const, toolName: made }, activeTools: [made] }
                : {}),
            messages: withCachedHistory(keepLastShots(sent))
        }),
        toolApproval: approvalRules,
        // Without a length the provider reserves the model's whole output
        // window, which an account with little credit cannot cover (`credit.ts`).
        maxOutputTokens: polarOutputTokens(resolved.option),
        stopWhen: isStepCount(STEP_MAX),
        onChunk: ({ chunk }) => {
            if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") {
                arrival.note(chunk.type === "text-delta" ? "text" : "reasoning");
                firstTokenAt ??= Date.now();
            }
        },
        // Automatic sends a quick question at the lowest effort.
        reasoning,
        abortSignal: run.signal
    });

    const standInMeta = () => {
        const answered = answeredBy(resolved);
        const passedOver = passedOverProviders(resolved);
        // How many steps were refused before the answer, for "answered by X
        // after N fallbacks" under it (`router/headers.ts` on the API).
        const fallbackAttempts = resolved.routed?.passedOver().length ?? 0;
        const trail =
            fallbackAttempts > 0 ? { fallbackAttempts, routedVia: answered.option.name } : {};
        return answered.option === resolved.option
            ? trail
            : {
                  ...trail,
                  model: answered.option.name,
                  provider: answered.option.providerName,
                  standInFor: resolved.option.name,
                  // Which model it was, for the composer to move to (`choiceAfterAnswer`).
                  // Not for a model kept to itself that was only busy: it
                  // stays the person's pick for the next message.
                  ...(keptToPick
                      ? {}
                      : {
                            answeredWith: {
                                provider: answered.option.provider,
                                model: answered.option.model
                            }
                        }),
                  ...(passedOver.length > 0 ? { passedOver } : {})
              };
    };

    // The provider's refusal is classified and named, never forwarded: its
    // body is the provider's own words about the account it belongs to.
    const onError = (error: unknown): string => {
        // The SDK sends a tool call's own failure through here too: it is
        // the tool's, said as such, and never held against the provider.
        if (isToolFailure(error)) {
            console.warn("polar: a tool call failed", error);
            return toolFailureText(error);
        }
        // The person's own Claude subscription said why, in its own words
        // (`claude-subscription/model.ts`); no provider is held to it.
        const stop = ruleStopOf(error);
        if (stop) {
            return JSON.stringify({
                code: "rule",
                reason:
                    stop.code === "rule_ask"
                        ? "ask"
                        : stop.code === "rule_blocked"
                          ? "blocked"
                          : "unavailable",
                rule: stop.rule?.name ?? "",
                message: stop.rule?.message ?? "",
                ...(stop.ask ? { ask: stop.ask } : {})
            });
        }
        const subscription = subscriptionFailureOf(error);
        if (subscription) return JSON.stringify({ code: "subscription", reason: subscription });
        // A model on the person's own computer, in words about that server.
        const local = localFailureOf(error);
        if (local)
            return JSON.stringify({ code: "local", reason: local.reason, server: local.server });
        // Named for what happened: the model that last answered, else the
        // last one refused, with every refusal listed when the turn asked
        // more than one. Automatic tries that provider last for a few
        // minutes, and one out of credit only for its free models.
        const { option, credential, tried } = failedTurn(resolved);
        const failure = classifyProviderFailure(error);
        rememberRefusal(user.id, option.provider, failure.kind);
        console.warn(
            failureLogLine("a turn", `${option.providerName} (${option.model})`, failure, error)
        );
        // The provider's own sentence, on the reader's own key only.
        const said = credential.source === "own" ? providerSaid(error) : null;
        return encodePolarFailure({
            code: "provider",
            kind: failure.kind,
            provider: option.providerName,
            slug: option.provider,
            payer: credential.source,
            model: option.name.slice(0, 160),
            ...(failure.detail ? { detail: failure.detail } : {}),
            ...(said ? { said } : {}),
            ...(tried.length > 0 ? { tried } : {}),
            ...(keptToPick ? { keptToPick: true as const } : {})
        });
    };

    const answer = result.toUIMessageStream({
        sendReasoning: true,
        // A provider's own search reports what it read as sources.
        sendSources: true,
        messageMetadata: ({ part }) => {
            if (part.type === "finish-step") {
                lastStep = part.usage;
                streamless = streamlessReason(part.providerMetadata) ?? streamless;
            }
            return part.type === "start"
                ? {
                      model: resolved.option.name,
                      ...(group?.speaker ? { speaker: group.speaker } : {}),
                      provider: resolved.option.providerName,
                      payer: resolved.credential.source,
                      automatic: !!resolved.automatic,
                      fellBackFrom,
                      fellBackWhy
                  }
                : part.type === "finish"
                  ? // How long the turn worked, for the line its steps fold
                    // into, and what it spent, for the line under the answer.
                    // A model Automatic picked may have handed the turn to its
                    // stand-in (`models.ts`), which the answer then names.
                    {
                        workedMs: Date.now() - startedAt,
                        usage: (spent = {
                            ...answerUsage(part.totalUsage, answeredBy(resolved).option),
                            ...stepContext(lastStep)
                        }),
                        ...(streamless ? { streamless } : {}),
                        ...standInMeta()
                    }
                  : undefined;
        },
        onError
    });

    // A model can end on its tool steps with nothing said - it stopped, or
    // ignored the last step's "answer now". It is asked once more with no
    // tools offered and what they returned in front of it, and Automatic
    // keeps it off turns with tools for a while, like one that writes its
    // tool calls as text.
    let finalStep: ReturnType<typeof streamText> | null = null;
    const finalAnswerStep = async () => {
        if (run.signal.aborted) return null;
        const answered = answeredBy(resolved);
        noteNoFinalAnswer(user.id, answered.option.provider, answered.option.model);
        const { messages: stepMessages } = await result.response;
        finalStep = streamText({
            maxRetries: 0,
            model: resolved.model,
            system,
            messages: [
                ...withPairedToolCalls([...modelMessages, ...stepMessages]),
                { role: "user", content: FINAL_ANSWER_NUDGE }
            ],
            tools: turnTools,
            // Every registered schema would be sent otherwise, to call none.
            activeTools: activeFor(foundInSteps((await result.steps) as never)),
            toolChoice: "none",
            maxOutputTokens: polarOutputTokens(resolved.option),
            reasoning,
            abortSignal: run.signal
        });
        return finalStep.toUIMessageStream({
            sendReasoning: true,
            sendSources: true,
            sendStart: false,
            sendFinish: false,
            onError
        });
    };
    // What the answer's finish says, counting the step after it.
    const countFinalStep = async (held: UIMessageChunk): Promise<UIMessageChunk> => {
        if (held.type !== "finish" || !finalStep || !spent) return held;
        const extra = answerUsage(await finalStep.totalUsage, answeredBy(resolved).option);
        spent = {
            ...spent,
            inputTokens: spent.inputTokens + extra.inputTokens,
            outputTokens: spent.outputTokens + extra.outputTokens,
            costUsd:
                spent.costUsd === null || extra.costUsd === null
                    ? spent.costUsd
                    : spent.costUsd + extra.costUsd
        };
        const metadata = (held.messageMetadata ?? {}) as Record<string, unknown>;
        return { ...held, messageMetadata: { ...metadata, usage: spent } };
    };

    const activeGoal = goal?.status === "active" ? goal : null;
    const stream = createUIMessageStream({
        originalMessages: messages,
        // The answer's id is decided here and sent with its first chunk, so the
        // screen and the stored row share it. Without it the row is saved under
        // an empty id, which every later answer collides with and is dropped.
        // A turn that continues an answer keeps that answer's id.
        generateId,
        execute: ({ writer }) => {
            const answered = answer
                .pipeThrough(
                    finalAnswer(finalAnswerStep, countFinalStep, async () =>
                        noAnswerReason(await (finalStep ?? result).finishReason)
                    )
                )
                .pipeThrough(failureIntoAnswer());
            // The counter over the composer reads the prompt's budget from here.
            const told =
                TASK_TOOL in taskTools
                    ? answered.pipeThrough(withBudgetPart(agentBudget))
                    : answered;
            writer.merge(
                activeGoal
                    ? told.pipeThrough(
                          goalCheckStream({
                              userId: user.id,
                              threadId: body.data.threadId,
                              goal: activeGoal,
                              messages,
                              helper: () =>
                                  polarPreferences(user.id)
                                      .catch(() => null)
                                      .then((settings) =>
                                          polarHelperModel(
                                              user.id,
                                              resolved,
                                              settings?.helperModel ?? null,
                                              access
                                          )
                                      )
                          })
                      )
                    : told
            );
        },
        onFinish: async ({ messages: finished, responseMessage }) => {
            const endedAt = Date.now();
            await save(finished);
            // A task waiting on a card keeps the computer; a finished one gives it up.
            const waiting = (responseMessage?.parts ?? []).some(
                (part) => "state" in part && part.state === "approval-requested"
            );
            if (!waiting) void computerUse.end();
            // A model that wrote its tool calls out as text cannot drive this
            // turn's tools: Automatic keeps it off such turns for a while.
            const said = (responseMessage?.parts ?? [])
                .map((part) => (part.type === "text" ? part.text : ""))
                .join(" ");
            if (toolMarkupIn(said)) {
                const answered = answeredBy(resolved);
                noteToolMarkup(user.id, answered.option.provider, answered.option.model);
            }
            // A stopped answer gets no count from the provider, and was not free.
            if (!spent && run.signal.aborted) {
                const written = (responseMessage?.parts ?? []).reduce(
                    (total, part) =>
                        part.type === "text" || part.type === "reasoning"
                            ? total + part.text.length
                            : total,
                    0
                );
                spent = answerUsage(
                    estimatedUsage(modelMessages, written, system.content) as never,
                    answeredBy(resolved).option
                );
            }
            if (spent) {
                // Whether the stable prefix is being served from the cache.
                const answered = answeredBy(resolved);
                console.info(arrival.line(answered.option.provider));
                console.info(
                    `polar: turn input ${spent.inputTokens} tokens, ${spent.cachedTokens ?? "unreported"} cached (${answered.option.provider})`
                );
                try {
                    await recordPolarUsage({
                        userId: user.id,
                        threadId: body.data.threadId,
                        messageId: responseMessage?.id ?? null,
                        provider: answered.option.provider,
                        model: answered.option.model,
                        payer: answered.credential.source === "instance" ? "instance" : "own",
                        usage: spent,
                        ...routeRecord(resolved),
                        timing: answerTiming(startedAt, firstTokenAt, endedAt)
                    });
                } catch (error) {
                    console.error("polar: could not record the turn's usage", error);
                }
            }
            if (responseMessage)
                await recordPolarToolUse({
                    userId: user.id,
                    threadId: body.data.threadId,
                    parts: responseMessage.parts
                }).catch((error: unknown) =>
                    console.error("polar: could not record the turn's tools", error)
                );
            // The small jobs run behind the reply on the helper model the
            // person picked (`helper-model.ts`): a new thread's title once the
            // first answer is in, and the suggested next message after every
            // answer unless it is switched off. The screen asks for each when
            // it is ready; nothing here holds the stream open.
            const preferences = polarPreferences(user.id).catch(() => null);
            const helper: Promise<PolarHelper | null> = preferences
                .then((settings) =>
                    polarHelperModel(user.id, resolved, settings?.helperModel ?? null, access)
                )
                .catch(() => null);
            // A temporary chat is private: nothing more is sent about it.
            if (temporary) return;
            // Switched off, the suggestion's model is none and no call is made.
            startPolarSuggestion(
                user.id,
                body.data.threadId,
                finished,
                preferences.then((settings) => (settings?.suggestions === false ? null : helper))
            );
            startPolarTitle(
                user.id,
                body.data.threadId,
                helper.then(async (side) => {
                    const job: PolarHelper =
                        side && (await helperMaySpend(user.id, side))
                            ? side
                            : { resolved, source: "chat" };
                    return {
                        model: job.resolved.model,
                        reasoning: helperReasoning(job),
                        spent: (usage) => recordHelperUsage(user.id, body.data.threadId, job, usage)
                    };
                }),
                finished
            );
        }
    });
    return createUIMessageStreamResponse({ stream, consumeSseStream: run.consume });
}

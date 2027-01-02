/**
 * The tools of an agent's run, assembled the way a chat turn assembles them:
 * the person's own Polaris tools and connectors, the web when the agent reads
 * it, the agent's rules, the person's permissions and hooks and the AI rules.
 * Never the owner's when somebody else is running it. Server-only.
 */

import type { ToolSet } from "ai";
import type { AgentRecord } from "./db";
import { polarSkillTools } from "@/lib/polar/skills/tools";
import { agentSkills } from "@/lib/polar/skills/store";
import { agentOwnTools } from "./memory";
import { polarTools } from "@/lib/polar/tools";
import { polarLockdownOn } from "@polaris/auth";
import type { SessionUser } from "@/lib/session";
import type { PolarAccess } from "@/lib/polar/access";
import type { ResolvedModel } from "@/lib/polar/models";
import { withRuleApproval } from "@/lib/polar/rules/approval";
import { polarWebTools, WEB_APPROVAL } from "@/lib/polar/web";
import { permissionState } from "@/lib/polar/permission-store";
import { BROWSER_TOOL } from "@/lib/polar/browser-steps";
import { signInOffered } from "@/lib/polar/sign-in-switch";
import { siteBlocked } from "@/lib/polar/company/rules";
import { blockedSitesFor } from "@/lib/polar/company/load";
import { browserApprovalFor, polarBrowserTools } from "@/lib/polar/browser-tools";
import { polarSignInTools } from "@/lib/polar/sign-in-tool";
import type { SearchEntry } from "@/lib/polar/tool-relevance";
import { polarConnectorTools } from "@/lib/polar/connectors/tools";
import { gateApproval, gateApproves, withGate } from "@/lib/polar/permission-gate";
import { withChatHooks, chatHooks } from "@/lib/polar/user-hooks/chat";
import { rulesOf, type PermissionRule } from "@/lib/polar/agents/permissions";
import { agentAllows, agentApproval, withAgentRules } from "@/lib/polar/agents/chat-permissions";

export interface AgentToolkit {
    tools: ToolSet;
    /** What a chat would ask about, by tool name. */
    approval: Record<string, unknown>;
    catalog: SearchEntry[];
    /** Sent on every step: the tools that are not found by searching. */
    always: string[];
    /** Name of a tool as a person reads it. */
    title: (name: string) => string;
}

export async function agentToolkit(input: {
    agent: AgentRecord;
    user: SessionUser;
    access: PolarAccess;
    resolved: ResolvedModel;
    threadId: string;
}): Promise<AgentToolkit> {
    const { agent, user, access, resolved, threadId } = input;
    const owner = agent.ownerId === user.id;
    const rules: PermissionRule[] = rulesOf(agent.permission);
    const lockdown = await polarLockdownOn(user.id);
    const only = owner && agent.connectorIds.length > 0 ? new Set(agent.connectorIds) : null;
    const [own, connectors, permissions, hooks] = await Promise.all([
        polarTools(user, null, { tools: [], servers: [], lockdown }),
        polarConnectorTools(user, access, only),
        permissionState(user.id),
        chatHooks(user.id, threadId, resolved.model).catch(() => null)
    ]);
    const web =
        agent.web && !lockdown
            ? polarWebTools(resolved.credential.provider, resolved.option.model)
            : {};
    const mine = agentOwnTools({ agentId: agent.id, userId: user.id, owner, limits: agent.limits });
    const listed = owner ? await agentSkills(user.id, agent.skills) : [];
    const skills = listed.length > 0 ? polarSkillTools(listed) : {};
    const described = { ...own.described, ...connectors.described };
    const browserOn = agent.web && !lockdown;
    const orgBlocked = browserOn ? await blockedSitesFor(user.id).catch(() => ["*."]) : [];
    // Signing in with the vault in the browser of whoever the run is for; with
    // none connected it says so. The agent's own rules can switch it off.
    const signIn =
        browserOn &&
        !siteBlocked(orgBlocked, "") &&
        (await signInOffered(user.id, permissions.mode))
            ? polarSignInTools(user.id, {
                  asker: { kind: "agent", id: agent.id, name: agent.name },
                  blocked: [
                      ...permissions.rules
                          .filter((rule) => rule.effect === "deny")
                          .map((rule) => rule.pattern),
                      ...orgBlocked.map((site) => `*.${site}`)
                  ]
              })
            : {};
    // The browser of whoever the run is for, as a chat uses it: the same tool,
    // the same per-site permission, and a held call where a chat shows a card.
    const gate = { ...permissions, rules: [...permissions.rules] };
    const browser: ToolSet = browserOn
        ? {
              [BROWSER_TOOL]: polarBrowserTools(
                  user.id,
                  (input, sent) =>
                      gateApproves(gate, BROWSER_TOOL, input, sent) ||
                      agentAllows(BROWSER_TOOL, input, rules),
                  orgBlocked
              )[BROWSER_TOOL]!
          }
        : {};
    const tools: ToolSet = {
        ...browser,
        ...own.tools,
        ...(lockdown ? {} : connectors.tools),
        ...web,
        ...signIn,
        ...skills,
        ...mine
    };
    const names = Object.keys(tools);
    const chatApproval = withRuleApproval(
        agentApproval(
            gateApproval(
                {
                    ...own.approval,
                    ...connectors.approval,
                    ...(agent.web ? WEB_APPROVAL : {}),
                    ...(browserOn ? browserApprovalFor(user.id) : {})
                },
                names,
                gate,
                described
            ),
            names,
            rules,
            new Set(
                Object.entries(own.described)
                    .filter(([, entry]) => entry.grantable === false)
                    .map(([name]) => name)
            )
        ),
        names,
        () => ({
            userId: user.id,
            surface: "chat",
            canAsk: true,
            provider: resolved.option.provider,
            model: resolved.option.model,
            costInput: resolved.option.costInput
        })
    ) as Record<string, unknown>;
    // The agent's notes and check-back are its own; nothing asks about them
    // unless a rule of the agent's names them.
    const guarded = withChatHooks(withGate(withAgentRules(tools, rules), gate, described), hooks);
    return {
        tools: guarded,
        approval: chatApproval,
        catalog: [...own.catalog, ...(lockdown ? [] : connectors.catalog)],
        always: [
            ...Object.keys(web),
            ...Object.keys(browser),
            ...Object.keys(signIn),
            ...Object.keys(skills),
            ...Object.keys(mine)
        ].filter((name) => name in guarded),
        title: (name) => described[name]?.title ?? name
    };
}

/**
 * Code environments, as tools: read the ones a person may use, and create or
 * change their own (or the organization's, with `agents.environments` on the
 * key). Secrets go in by name and value and only their names ever come back.
 *
 * Never from inside a session: an agent whose environment keeps it off the
 * network must not be able to widen that environment, or another, for itself.
 * A session's own token is refused every change here.
 */

import { z } from "zod";
import { McpRefusal, type McpCaller, type McpTool } from "../protocol";
import * as store from "@/lib/agents/environments/store";
import * as schema from "@/lib/agents/environments/schema";
import { actorForScopes, mayWrite, publicEnvironment, refusalAnswer } from "@/lib/agents/environments/service";

function actorOf(caller: McpCaller) {
    return actorForScopes(caller.userId, caller.scopes);
}

async function mayChange(caller: McpCaller): Promise<void> {
    if (caller.sessionId) throw new McpRefusal("An agent session may not change environments. A person changes them in Polar settings.");
    if (!(await mayWrite(caller.userId))) throw new McpRefusal("Too many changes to environments. Try again in a minute.");
}

function refuse(refusal: Parameters<typeof refusalAnswer>[0]): never {
    throw new McpRefusal(refusalAnswer(refusal).message);
}

function line(view: store.EnvironmentView): string {
    const network = view.networkAccess === "limited" ? `limited, ${view.allowedHosts.length} host(s)` : view.networkAccess;
    return `${view.id}  ${view.name}  [${view.scope}, network ${network}${view.isDefault ? ", default" : ""}]`;
}

const listInput = z.object({});

const listTool: McpTool<z.infer<typeof listInput>> = {
    name: "agent_environments_list",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "List Code environments",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "The Code environments this person may start sessions in: their own and the organization's, with each one's network access. Secrets are named, never shown.",
    input: listInput,
    category: "development",
    scope: "agents.read",
    readOnly: true,
    async run(_input, caller) {
        const views = await store.listEnvironments(actorOf(caller));
        return {
            text: views.length === 0 ? "No environments." : views.map(line).join("\n"),
            structured: { environments: views.map(publicEnvironment) }
        };
    }
};

const getInput = z.object({ environmentId: z.string().uuid() });

const getTool: McpTool<z.infer<typeof getInput>> = {
    name: "agent_environment_get",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Read a Code environment",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "One environment: its network access and allowed hosts, variables, the names of its secrets, setup script and repositories.",
    input: getInput,
    category: "development",
    scope: "agents.read",
    readOnly: true,
    async run(input, caller) {
        const view = await store.getEnvironment(actorOf(caller), input.environmentId);
        if (!view) refuse({ problem: "notFound" });
        return { text: line(view), structured: { environment: publicEnvironment(view) } };
    }
};

const describedInput = schema.environmentInputSchema;

const createTool: McpTool<z.infer<typeof describedInput>> = {
    name: "agent_environment_create",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Create a Code environment",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Create an environment sessions can start in. networkAccess is none, limited (allowedHosts, exact host names, plus package registries when allowPackageManagers) or unrestricted. variables is .env text; secrets.set holds secret values by name, which the agent can read. networkSecrets.set holds { name, host, header (default Authorization), prefix (default Bearer, empty for none), value }: the session's proxy adds the header to HTTPS requests to that host and the agent never sees the value. scope organization needs agents.environments.",
    input: describedInput,
    category: "development",
    scope: "agents.manage",
    readOnly: false,
    destructive: false,
    async run(input, caller) {
        await mayChange(caller);
        const created = await store.createEnvironment(actorOf(caller), input);
        if ("problem" in created) refuse(created);
        return { text: `Created ${line(created.view)}`, structured: { environment: publicEnvironment(created.view) } };
    }
};

const updateInput = z.object({ environmentId: z.string().uuid(), environment: schema.environmentInputSchema });

const updateTool: McpTool<z.infer<typeof updateInput>> = {
    name: "agent_environment_update",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Change a Code environment",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Replace an environment's settings with the ones given (read it first and send it back changed). Secrets are changes: secrets.set to add or replace, secrets.remove to drop; networkSecrets the same, by name, a value left out keeping the stored one. Sessions take it the next time they start.",
    input: updateInput,
    category: "development",
    scope: "agents.manage",
    readOnly: false,
    destructive: true,
    async run(input, caller) {
        await mayChange(caller);
        const updated = await store.updateEnvironment(actorOf(caller), input.environmentId, input.environment);
        if ("problem" in updated) refuse(updated);
        return { text: `Saved ${line(updated.view)}`, structured: { environment: publicEnvironment(updated.view) } };
    }
};

export const ENVIRONMENT_TOOLS = [listTool, getTool, createTool, updateTool] as unknown as McpTool<never>[];

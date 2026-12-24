import { AGENT_CLIS } from "@polaris/core";
import type { ConnectionOption } from "@/components/model-keys/connection-hub";
import { agentSignins, type AgentSignin } from "@/lib/agents/agent-signins";

/**
 * The agent accounts and agent sign-ins Add connection lists, each with the
 * vendor of the agent it signs in, so a Claude subscription is offered beside
 * the Anthropic key rather than on a card of its own.
 */
export function connectOptions(assisted: readonly AgentSignin[]): ConnectionOption[] {
    const vendorOf = (id: string | undefined) => AGENT_CLIS.find((cli) => cli.id === id)?.vendor ?? "";
    const home = new Set(assisted.filter((signin) => signin.home).map((signin) => signin.slug));
    const accounts = agentSignins()
        .filter((signin) => !home.has(signin.slug))
        .map<ConnectionOption>((signin) => ({
            method: "account",
            slug: signin.slug,
            name: signin.label,
            vendor: vendorOf(signin.serves[0]?.id),
            aliases: signin.serves.map((tool) => tool.label),
            ...(signin.serves[0] ? { logo: signin.serves[0].id } : {})
        }));
    const homes = assisted
        .filter((signin) => signin.home)
        .map<ConnectionOption>((signin) => ({
            method: "home",
            slug: signin.slug,
            name: signin.serves[0]?.label ?? signin.label,
            vendor: vendorOf(signin.serves[0]?.id),
            aliases: [signin.label],
            ...(signin.serves[0] ? { logo: signin.serves[0].id } : {}),
            ...(signin.single ? { single: true } : {})
        }));
    return [...accounts, ...homes];
}

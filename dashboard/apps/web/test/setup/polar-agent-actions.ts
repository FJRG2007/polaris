// Polar's panel names the agent a chat answers as through a server action, and
// loading the real one loads the session and the environment it validates. Every
// screen that renders the panel reaches it, so it answers empty here; a test that
// needs agents mocks it itself.
import { vi } from "vitest";

vi.mock("@/app/(app)/polar/settings/agents-actions", () => ({
    listAgentsAction: async () => ({ ok: true, value: [] }),
    agentNameAction: async () => null,
    saveAgentAction: async () => ({ ok: false, error: "invalid" }),
    deleteAgentAction: async () => ({ ok: true, value: null })
}));

// The usage popover in its header imports its actions the same way.
vi.mock("@/app/(app)/polar/settings/usage/plan-actions", () => ({
    loadPlanUsageAction: async () => ({ accounts: [] }),
    redeemCodexResetAction: async () => ({ ok: false })
}));

// So do the knowledge a chat reads and the external checks of its rules.
vi.mock("@/app/(app)/polar/settings/knowledge-actions", () => {
    const refused = async () => ({ ok: false, error: "invalid" });
    return {
        listKnowledgeAction: async () => ({ ok: true, value: [] }),
        attachedKnowledgeAction: async () => ({ ok: true, value: { attached: [], choices: [] } }),
        createKnowledgeAction: refused,
        knowledgeDetailAction: refused,
        updateKnowledgeAction: refused,
        deleteKnowledgeAction: refused,
        listSourcesAction: refused,
        addSourceAction: refused,
        removeSourceAction: refused,
        refreshSourceAction: refused,
        searchKnowledgeAction: refused,
        passageAction: refused,
        driveFolderAction: refused,
        noteChoicesAction: refused,
        databaseChoicesAction: refused,
        tableChoicesAction: refused
    };
});
vi.mock("@/app/(app)/polar/settings/checks-actions", () => {
    const refused = async () => ({ ok: false, error: "invalid" });
    return {
        checksPageAction: refused,
        saveCheckAction: refused,
        deleteCheckAction: refused,
        rotateCheckSecretAction: refused,
        testCheckAction: refused,
        checkEventsAction: refused
    };
});

// And a session's shared ports, whose link is sent to somebody from the server.
vi.mock("@/components/polar/machine/shared-ports", () => ({ SharedPorts: () => null }));
vi.mock("@/components/polar/sites/site-dialog", () => ({ SiteDialog: () => null }));

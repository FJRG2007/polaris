// Polar Code's context offers the computers dialog, whose server actions load the
// session and the environment it validates. Every screen inside Polar reaches it,
// so the actions answer empty here; a test of the actions themselves unmocks them.
import { vi } from "vitest";

vi.mock("@/components/polar/computers/computer-actions", () => ({
    listComputersAction: async () => [],
    autoPairAction: async () => null,
    adoptComputerAction: async () => undefined,
    renameComputerAction: async () => ({}),
    setComputerOffAction: async () => ({}),
    revokeComputerAction: async () => ({}),
    setLanHostsAction: async () => ({}),
    modelCatalogueAction: async () => ({}),
    localInstallAction: async () => ({})
}));

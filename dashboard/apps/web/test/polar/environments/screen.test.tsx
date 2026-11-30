// @vitest-environment jsdom
/**
 * The Environments screen and the Code picker: the list shows each
 * environment's network and its secrets by name only; the editor checks as it
 * is typed (a wildcard host is refused before anything is sent) and sends
 * secrets as changes, never filled from the server; a person who may not keep
 * the organization's is not offered its scope; Automatic in the start picker
 * names what the server will land on. In both locales.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ToastProvider } from "@polaris/ui";
import type { ReactNode } from "react";
import { withMessages } from "../../setup/i18n";
import type { EnvironmentView } from "@/lib/agents/environments/store";

const sent: { id: unknown; input: unknown }[] = [];
vi.mock("@/app/(app)/polar/settings/environments-actions", () => ({
    saveEnvironment: async (id: unknown, input: unknown) => {
        sent.push({ id, input });
        return { ok: true, value: { ...VIEW, id: "00000000-0000-4000-8000-0000000f0009", name: (input as { name: string }).name } };
    },
    duplicateEnvironment: async () => ({ ok: false, error: "no" }),
    deleteEnvironment: async () => ({ ok: true, value: null }),
    setDefaultEnvironment: async () => ({ ok: true, value: null })
}));
vi.mock("@/components/json-view", () => ({
    CodeEditor: ({ id, value, onChange }: { id?: string; value: string; onChange: (next: string) => void }) => (
        <textarea id={id} data-testid={id} value={value} onChange={(event) => onChange(event.target.value)} />
    )
}));

const VIEW: EnvironmentView = {
    id: "00000000-0000-4000-8000-0000000f0001",
    name: "Backend",
    description: "",
    scope: "personal",
    networkAccess: "limited",
    allowedHosts: ["api.example.com"],
    allowPackageManagers: true,
    allowMcpServers: true,
    variables: "NODE_ENV=development",
    secretNames: ["API_TOKEN"],
    networkSecrets: [],
    setupScript: "echo hi",
    repositories: ["acme/app"],
    isDefault: true,
    canEdit: true,
    updatedAt: new Date(0).toISOString()
};

const { PolarEnvironments } = await import("@/app/(app)/polar/settings/polar-environments");
const { automaticEnvironment, environmentField } = await import("@/components/polar/code-environment");

function wrap(node: ReactNode, locale: "en-US" | "es-ES" = "en-US") {
    return withMessages(<ToastProvider>{node}</ToastProvider>, locale);
}

beforeEach(() => {
    sent.length = 0;
});
afterEach(cleanup);

describe("the Environments screen", () => {
    it("lists each environment with its network, secrets by name only", () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        expect(screen.getByText("Backend")).toBeTruthy();
        expect(screen.getByText("Default")).toBeTruthy();
        expect(document.body.textContent).toContain("Limited network, 1 host");
        expect(document.body.textContent).toContain("1 secret");
    });

    it("reads in Spanish too", () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />, "es-ES"));
        expect(screen.getByText("Nuevo entorno")).toBeTruthy();
        expect(document.body.textContent).toContain("Red limitada, 1 host");
    });

    it("offers nothing to change when read only", () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly />));
        expect(screen.queryByText("New environment")).toBeNull();
        expect(screen.queryByLabelText("Edit")).toBeNull();
    });

    it("checks the editor as it is typed and refuses to send what is wrong", async () => {
        render(wrap(<PolarEnvironments initial={[]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByText("New environment"));
        // A person who may not keep the organization's is not offered it.
        expect(screen.queryByText("Organization")).toBeNull();
        fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Web" } });
        const hosts = screen.getByLabelText("Allowed hosts");
        fireEvent.change(hosts, { target: { value: "*.evil.com" } });
        fireEvent.keyDown(hosts, { key: "Enter" });
        expect(document.body.textContent).toContain("No wildcards. List each host.");
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect(sent).toEqual([]);
    });

    it("sends secrets as changes, and never shows a value", async () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        expect(screen.getByText("API_TOKEN")).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Name of the secret"), { target: { value: "DB_PASSWORD" } });
        fireEvent.change(screen.getByLabelText("Value"), { target: { value: "hunter2-secret" } });
        fireEvent.click(screen.getByText("Add"));
        fireEvent.click(screen.getByLabelText("Remove API_TOKEN"));
        expect(document.body.textContent).not.toContain("hunter2-secret");
        expect(screen.getByText("DB_PASSWORD")).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect(sent).toHaveLength(1);
        expect(sent[0]!.id).toBe(VIEW.id);
        expect((sent[0]!.input as { secrets: unknown }).secrets).toEqual({
            set: { DB_PASSWORD: "hunter2-secret" },
            remove: ["API_TOKEN"]
        });
    });
});

describe("network secrets on the Environments screen", () => {
    const WITH_NETWORK: EnvironmentView = {
        ...VIEW,
        networkSecrets: [{ name: "Stripe", host: "api.example.com", header: "Authorization", prefix: "Bearer" }]
    };

    it("are listed by name, host and header, never a value, and counted in the summary", () => {
        render(wrap(<PolarEnvironments initial={[WITH_NETWORK]} manageOrganization={false} readOnly={false} />));
        expect(document.body.textContent).toContain("1 network secret");
        fireEvent.click(screen.getByLabelText("Edit"));
        expect(screen.getByText("Stripe")).toBeTruthy();
        expect(screen.getByText("api.example.com - Authorization: Bearer")).toBeTruthy();
        expect(screen.getByText("Network secrets")).toBeTruthy();
        expect(screen.getByText("Secret variables")).toBeTruthy();
    });

    it("send a new one with its value, a changed one without, and a removed one by name", async () => {
        render(wrap(<PolarEnvironments initial={[WITH_NETWORK]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        // Changing the saved one: its value left empty is kept by the server.
        fireEvent.click(screen.getByLabelText("Edit Stripe"));
        fireEvent.change(screen.getByLabelText("Header"), { target: { value: "X-Api-Key" } });
        fireEvent.click(screen.getByText("Apply"));
        // A new one, value and all.
        fireEvent.change(screen.getByLabelText("Name of the network secret"), { target: { value: "GitHub" } });
        fireEvent.change(screen.getByLabelText("Host"), { target: { value: "api.github.com" } });
        fireEvent.change(screen.getByLabelText("Secret value"), { target: { value: "ghp_never_shown" } });
        fireEvent.click(screen.getByText("Add network secret"));
        expect(document.body.textContent).not.toContain("ghp_never_shown");
        expect(screen.getByText("GitHub")).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect(sent).toHaveLength(1);
        expect((sent[0]!.input as { networkSecrets: unknown }).networkSecrets).toEqual({
            set: [
                { name: "Stripe", host: "api.example.com", header: "X-Api-Key", prefix: "Bearer" },
                { name: "GitHub", host: "api.github.com", header: "Authorization", prefix: "Bearer", value: "ghp_never_shown" }
            ],
            remove: []
        });
    });

    it("remove a saved one by name", async () => {
        render(wrap(<PolarEnvironments initial={[WITH_NETWORK]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        fireEvent.click(screen.getByLabelText("Remove Stripe"));
        expect(screen.queryByText("Stripe")).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect((sent[0]!.input as { networkSecrets: unknown }).networkSecrets).toEqual({ set: [], remove: ["Stripe"] });
    });

    it("refuse to save one bound to a host the environment no longer reaches", async () => {
        render(wrap(<PolarEnvironments initial={[WITH_NETWORK]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        fireEvent.click(screen.getByLabelText("Remove api.example.com"));
        expect(document.body.textContent).toContain("never lets the session reach this host");
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect(sent).toEqual([]);
    });

    it("say what is wrong with a typed header", () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        fireEvent.change(screen.getByLabelText("Name of the network secret"), { target: { value: "Bad" } });
        fireEvent.change(screen.getByLabelText("Header"), { target: { value: "Host" } });
        expect(document.body.textContent).toContain("This header belongs to the connection");
    });

    it("read in Spanish too", () => {
        render(wrap(<PolarEnvironments initial={[WITH_NETWORK]} manageOrganization={false} readOnly={false} />, "es-ES"));
        expect(document.body.textContent).toContain("1 secreto de red");
        fireEvent.click(screen.getByLabelText("Editar"));
        expect(screen.getByText("Secretos de red")).toBeTruthy();
        expect(screen.getByText("Añadir secreto de red")).toBeTruthy();
    });
});

describe("the Code start picker", () => {
    const choice = (over: Partial<{ id: string; name: string; scope: "personal" | "organization"; repositories: string[]; isDefault: boolean }>) => ({
        id: "x",
        name: "x",
        scope: "personal" as const,
        networkAccess: "limited" as const,
        repositories: [] as string[],
        isDefault: false,
        ...over
    });

    it("names on Automatic the one the server lands on", () => {
        const list = [
            choice({ id: "org", name: "Org", scope: "organization", repositories: ["acme/app"] }),
            choice({ id: "own", name: "Own", repositories: ["acme/app"] }),
            choice({ id: "def", name: "Def", isDefault: true })
        ];
        expect(automaticEnvironment(list, "Acme/App")?.id).toBe("own");
        expect(automaticEnvironment([list[0]!, list[2]!], "acme/app")?.id).toBe("org");
        expect(automaticEnvironment(list, "acme/other")?.id).toBe("def");
        expect(automaticEnvironment([], null)).toBeNull();
        expect(environmentField("auto")).toBeNull();
        expect(environmentField("none")).toBe("none");
        expect(environmentField("abc")).toBe("abc");
    });
});

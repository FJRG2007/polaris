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
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

/** The environment's own name box: "Name" is also every new variable's. */
const nameBox = () => document.getElementById("environment-name") as HTMLInputElement;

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
        fireEvent.change(nameBox(), { target: { value: "Web" } });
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

describe("the editor's required fields", () => {
    it("opens a new environment with nothing called wrong, the name marked required and Save held", async () => {
        render(wrap(<PolarEnvironments initial={[]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByText("New environment"));
        expect(document.body.textContent).not.toContain("Required.");
        expect(screen.queryByRole("alert")).toBeNull();
        const name = nameBox();
        expect(name.getAttribute("aria-invalid")).toBe("false");
        expect(name.getAttribute("aria-required")).toBe("true");
        expect(document.querySelector("label[for='environment-name']")?.textContent).toBe("Name *");
        const save = screen.getByText("Save").closest("button")!;
        expect(save.getAttribute("aria-disabled")).toBe("true");
        // Trying to save is what says why it cannot.
        await act(async () => {
            fireEvent.click(save);
        });
        expect(sent).toEqual([]);
        expect(document.body.textContent).toContain("Required.");
    });

    it("says Required once the name was typed in, emptied and left - not while it is being typed", () => {
        render(wrap(<PolarEnvironments initial={[]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByText("New environment"));
        const name = nameBox();
        fireEvent.change(name, { target: { value: "W" } });
        fireEvent.change(name, { target: { value: "" } });
        expect(document.body.textContent).not.toContain("Required.");
        fireEvent.blur(name);
        expect(document.body.textContent).toContain("Required.");
        expect(name.getAttribute("aria-invalid")).toBe("true");
        fireEvent.change(name, { target: { value: "Web" } });
        expect(document.body.textContent).not.toContain("Required.");
    });

    it("leaves a field that was only passed through alone", () => {
        render(wrap(<PolarEnvironments initial={[]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByText("New environment"));
        fireEvent.focus(nameBox());
        fireEvent.blur(nameBox());
        expect(document.body.textContent).not.toContain("Required.");
    });

    it("opens without an error in Spanish too", () => {
        render(wrap(<PolarEnvironments initial={[]} manageOrganization={false} readOnly={false} />, "es-ES"));
        fireEvent.click(screen.getByText("Nuevo entorno"));
        expect(document.body.textContent).not.toContain("Obligatorio.");
        expect(document.querySelector("label[for='environment-name']")?.textContent).toBe("Nombre *");
    });
});

describe("variables on the Environments screen, in Deploy's editor", () => {
    const user = () => userEvent.setup();

    it("lists each one masked, shows and copies it on request", async () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        const row = (await screen.findByText("NODE_ENV")).closest("li")!;
        expect(row.textContent).not.toContain("development");
        await user().click(within(row).getByRole("button", { name: "Show the value of NODE_ENV" }));
        expect(row.textContent).toContain("development");
        expect(screen.getByRole("button", { name: /Raw editor/ })).toBeTruthy();
        // No secrets switch: an environment's secrets are their own list.
        expect(within(row).queryByRole("switch")).toBeNull();
    });

    it("adds one and saves the whole set as a .env, with the environment", async () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        await screen.findByText("NODE_ENV");
        const u = user();
        await u.click(screen.getByRole("button", { name: /New variable/ }));
        // A row just added has no name yet: that is unfinished, not wrong.
        expect(document.body.textContent).not.toContain("Give it a name");
        await u.type(screen.getByPlaceholderText("KEY"), "LOG_LEVEL");
        await u.type(screen.getByRole("textbox", { name: "Value of LOG_LEVEL" }), "debug level");
        expect(screen.queryByText(/unsaved change/)).toBeNull();
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect(sent).toHaveLength(1);
        expect((sent[0]!.input as { variables: string }).variables).toBe('NODE_ENV=development\nLOG_LEVEL="debug level"');
    });

    it("holds the save while a new one has no name, and says so once a save is tried", async () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        await screen.findByText("NODE_ENV");
        const u = user();
        await u.click(screen.getByRole("button", { name: /New variable/ }));
        await u.type(screen.getByRole("textbox", { name: "Value of the new variable" }), "orphan");
        expect(screen.getByText("Save").closest("button")!.getAttribute("aria-disabled")).toBe("true");
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect(sent).toEqual([]);
    });

    it("refuses a duplicate and a reserved name in the row and under the list", async () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        await screen.findByText("NODE_ENV");
        const u = user();
        await u.click(screen.getByRole("button", { name: /New variable/ }));
        await u.type(screen.getByPlaceholderText("KEY"), "NODE_ENV");
        expect(document.body.textContent).toContain("NODE_ENV is already set - change it in its row");
        await u.clear(screen.getByPlaceholderText("KEY"));
        await u.type(screen.getByPlaceholderText("KEY"), "PATH");
        expect(document.body.textContent).toContain("PATH:");
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect(sent).toEqual([]);
    });

    it("takes a pasted .env from the raw editor as the whole new set", async () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        await screen.findByText("NODE_ENV");
        const u = user();
        await u.click(screen.getByRole("button", { name: /Raw editor/ }));
        const text = await screen.findByRole("textbox", { name: "Variables as text" });
        await waitFor(() => expect((text as HTMLTextAreaElement).value).toContain("NODE_ENV"));
        fireEvent.change(text, { target: { value: "API_URL=https://api.example.com\nexport WORKERS='4'\n" } });
        // A new one cannot be made secret here: secrets are their own list.
        expect(screen.queryByRole("checkbox")).toBeNull();
        await u.click(screen.getByRole("button", { name: "Update variables" }));
        expect(screen.getByDisplayValue("API_URL")).toBeTruthy();
        expect(screen.getByDisplayValue("WORKERS")).toBeTruthy();
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect((sent[0]!.input as { variables: string }).variables).toBe("API_URL=https://api.example.com\nWORKERS=4");
    });

    it("keeps the saved text as it was, comments and all, when the variables were not touched", async () => {
        const commented = { ...VIEW, variables: "# the stage\nNODE_ENV=development" };
        render(wrap(<PolarEnvironments initial={[commented]} manageOrganization={false} readOnly={false} />));
        fireEvent.click(screen.getByLabelText("Edit"));
        await screen.findByText("NODE_ENV");
        fireEvent.change(nameBox(), { target: { value: "Backend 2" } });
        await act(async () => {
            fireEvent.click(screen.getByText("Save"));
        });
        expect((sent[0]!.input as { variables: string }).variables).toBe("# the stage\nNODE_ENV=development");
    });

    it("reads in Spanish too", async () => {
        render(wrap(<PolarEnvironments initial={[VIEW]} manageOrganization={false} readOnly={false} />, "es-ES"));
        fireEvent.click(screen.getByLabelText("Editar"));
        await screen.findByText("NODE_ENV");
        expect(screen.getByRole("button", { name: /Nueva variable/ })).toBeTruthy();
        expect(screen.getByRole("button", { name: /Editor de texto/ })).toBeTruthy();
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

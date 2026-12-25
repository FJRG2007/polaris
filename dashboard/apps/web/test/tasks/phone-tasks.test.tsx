// @vitest-environment jsdom
/**
 * The Tasks app at a phone's width: compact rows that complete with a tap, a
 * long press that opens the actions as a sheet, and a tab bar of its own.
 */

import { withMessages } from "../setup/i18n";
import { act, type ReactElement } from "react";
import type { TaskRow } from "@/lib/tasks/facts";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskCommands } from "@/app/(app)/tasks/views/task-actions";

const push = vi.fn();
vi.mock("next/navigation", () => ({
    usePathname: () => "/tasks",
    useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams()
}));

const { PhoneTaskList } = await import("@/app/(app)/tasks/phone/phone-list");
const { TasksPhoneShell } = await import("@/app/(app)/tasks/phone/phone-shell");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const task = {
    id: "t1",
    reference: "FJRG-1",
    name: "Add backup codes",
    spaceId: "s1",
    spaceName: "Space",
    listId: "l1",
    listName: "List",
    folderName: null,
    statusId: "open",
    statusName: "Open",
    statusColor: "#64748b",
    statusType: "open",
    priority: "none",
    assignees: [],
    dueDate: null,
    timed: false
} as unknown as TaskRow;

const onEdit = vi.fn();
const onOpen = vi.fn();
const commands = {
    task,
    canEdit: true,
    context: {
        statuses: [
            { id: "open", name: "Open", type: "open", color: "#64748b" },
            { id: "done", name: "Done", type: "done", color: "#22c55e" }
        ]
    },
    onEdit,
    onOpen,
    onDelete: vi.fn()
} as unknown as TaskCommands;

let root: Root;
let container: HTMLDivElement;

async function show(element: ReactElement): Promise<void> {
    await act(async () => root.render(withMessages(element)));
}

const list = (
    <PhoneTaskList
        groups={[{ key: "open", label: "Open", tasks: [task] }]}
        commandsFor={() => commands}
    />
);

function button(name: string): HTMLButtonElement {
    const found = [...document.body.querySelectorAll("button")].find(
        (node) => node.getAttribute("aria-label") === name || node.textContent === name
    );
    if (!found) throw new Error(`no button: ${name}`);
    return found;
}

const click = (node: HTMLElement) => act(async () => node.click());

beforeEach(() => {
    vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query.includes("max-width"),
        addEventListener: () => undefined,
        removeEventListener: () => undefined
    }));
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
});

afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

describe("Tasks on a phone", () => {
    it("completes a task from its circle and opens it from its name", async () => {
        await show(list);
        await click(button("Complete Add backup codes"));
        expect(onEdit).toHaveBeenCalledWith({ statusId: "done" });
        expect(onOpen).not.toHaveBeenCalled();
        await click(container.querySelector<HTMLElement>("li span.line-clamp-2")!);
        expect(onOpen).toHaveBeenCalledOnce();
    });

    it("folds a group under its header", async () => {
        await show(list);
        const header = container.querySelector<HTMLButtonElement>("h2 button")!;
        await click(header);
        expect(header.getAttribute("aria-expanded")).toBe("false");
        expect(container.querySelector("li")).toBeNull();
    });

    it("opens the actions on a long press and picks a status in the same sheet", async () => {
        vi.useFakeTimers();
        await show(list);
        const name = container.querySelector<HTMLElement>("li span.line-clamp-2")!;
        await act(async () => {
            name.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
            vi.advanceTimersByTime(500);
        });
        await click(button("Status"));
        expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
        await click(button("Done"));
        expect(onEdit).toHaveBeenCalledWith({ statusId: "done" });
        expect(document.querySelector('[role="dialog"]')).toBeNull();
    });

    it("draws its own tab bar, and Search goes to the search box", async () => {
        await show(<TasksPhoneShell>content</TasksPhoneShell>);
        const bar = document.querySelector('nav[aria-label="Tasks sections"]')!;
        expect([...bar.querySelectorAll("button")].map((node) => node.textContent)).toEqual([
            "My tasks",
            "Inbox",
            "Search",
            "Spaces"
        ]);
        await click(bar.querySelectorAll("button")[2]!);
        expect(push).toHaveBeenCalledWith("/tasks/everything?find=1");
    });

    it("draws no tab bar on a wider screen", async () => {
        vi.stubGlobal("matchMedia", () => ({
            matches: false,
            addEventListener: () => undefined,
            removeEventListener: () => undefined
        }));
        await show(<TasksPhoneShell>content</TasksPhoneShell>);
        expect(document.querySelector("nav")).toBeNull();
    });
});

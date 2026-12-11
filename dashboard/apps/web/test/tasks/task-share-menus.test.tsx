// @vitest-environment jsdom

/** A task is shared from its row and from its own "..." menu, through the one share dialog. */

import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TaskPanel } from "@/app/(app)/tasks/task-panel";
import { TaskMenu } from "@/app/(app)/tasks/views/task-actions";
import type { TaskCommands } from "@/app/(app)/tasks/views/task-actions";
import type { PersonRef, SpaceContext, TaskRow } from "@/lib/tasks/facts";
import { MessagesWrapper } from "../setup/i18n";

const ANA: PersonRef = { id: "u1", name: "Example Person", image: null };

function taskRow(overrides: Partial<TaskRow> = {}): TaskRow {
    return {
        id: "t1",
        reference: "TASK-1",
        name: "Add backup codes",
        description: "",
        spaceId: "s1",
        spaceName: "Space",
        listId: "l1",
        listName: "List",
        folderName: null,
        parentId: null,
        statusId: "st1",
        statusName: "Open",
        statusColor: "#64748b",
        statusType: "open",
        priority: "none",
        assignees: [],
        tags: [],
        createdById: null,
        startDate: null,
        dueDate: null,
        timed: false,
        timeEstimate: null,
        points: null,
        milestone: false,
        archived: false,
        order: 1,
        sprintId: null,
        completedAt: null,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        subtaskCount: 0,
        commentCount: 0,
        trackedSeconds: 0,
        blocked: false,
        blockedUntil: null,
        blockedNote: "",
        recurring: false,
        customValues: {},
        ...overrides
    };
}

function commandsFor(task: TaskRow, canEdit = true): TaskCommands {
    const context: SpaceContext = {
        spaceId: "s1",
        statuses: [],
        tags: [],
        fields: [],
        people: [ANA],
        canEdit,
        canModerate: canEdit,
        currentUserId: "u1",
        siblings: []
    };
    return {
        task,
        targets: [task],
        context,
        lists: [],
        canEdit,
        onOpen: () => {},
        onEdit: () => {},
        onApply: () => {},
        onDuplicate: () => {},
        onDelete: () => {}
    };
}

function detailOf(task: TaskRow) {
    return {
        task,
        subtasks: [],
        watchers: [],
        checklists: [],
        comments: [],
        dependencies: [],
        activity: [],
        timeEntries: [],
        attachments: [],
        commits: [],
        recurrence: null,
        parent: null
    };
}

const PANEL_TASKS: Record<string, TaskRow> = {
    t1: taskRow(),
    t2: taskRow({ id: "t2", reference: "TASK-2", name: "Rotate the signing key" })
};

vi.mock(
    "@/app/(app)/tasks/actions",
    () =>
        new Proxy(
            { taskShareConnectorsAction: async () => ({ connectors: [] }) },
            {
                get: (target, key) => {
                    if (key === "then" || typeof key !== "string") return undefined;
                    if (key in target) return target[key as keyof typeof target];
                    if (key === "getTaskDetailAction")
                        return async (id: string) => ({ detail: detailOf(PANEL_TASKS[id]) });
                    return async () => ({});
                }
            }
        )
);
vi.mock("@/app/(app)/chat/actions", () => ({
    listChannelsAction: async () => ({ channels: [] }),
    openDirectAction: async () => ({}),
    searchDirectPeopleAction: async () => ({ results: [] }),
    sendAction: async () => ({})
}));
vi.mock("@/app/(app)/tasks/tasks-polls", () => ({
    handoffChoices: async () => null,
    taskDetail: async (id: string) => ({ detail: detailOf(PANEL_TASKS[id]) }),
    taskShare: async () => null,
    createContext: async () => null,
    trackerTargets: async () => null
}));
vi.mock("@/components/rich-text/rich-text-editor", () => ({
    RichTextEditor: ({ value }: { value: string }) => (
        <textarea aria-label="Description" defaultValue={value} />
    )
}));
vi.mock("@/app/(app)/tasks/task-conversation", () => ({
    ActivityStream: () => <aside />,
    TimeSection: () => <section />,
    Composer: () => <div />,
    TimerControl: () => <div />
}));

afterEach(cleanup);

describe("sharing a task from its row", () => {
    it("offers Share in the row's menu and opens the share dialog", async () => {
        render(
            <TaskMenu commands={commandsFor(taskRow())}>
                <div>row</div>
            </TaskMenu>,
            { wrapper: MessagesWrapper }
        );
        fireEvent.contextMenu(screen.getByText("row"));
        fireEvent.click(await screen.findByRole("menuitem", { name: "Share" }));
        expect(await screen.findByRole("dialog", { name: "Share this task" })).toBeTruthy();
    });

    it("offers no single-task Share over a selection of several", async () => {
        const task = taskRow();
        const commands = { ...commandsFor(task), targets: [task, taskRow({ id: "t2" })] };
        render(
            <TaskMenu commands={commands}>
                <div>row</div>
            </TaskMenu>,
            { wrapper: MessagesWrapper }
        );
        fireEvent.contextMenu(screen.getByText("row"));
        await screen.findAllByRole("menuitem");
        expect(screen.queryByRole("menuitem", { name: "Share" })).toBeNull();
    });
});

describe('sharing a task from its own "..." menu', () => {
    const context = commandsFor(taskRow()).context;

    it("opens the share dialog, and another task opened in the panel starts with it closed", async () => {
        const user = userEvent.setup();
        const { rerender } = render(
            <TaskPanel taskId="t1" context={context} onClose={() => {}} onChanged={() => {}} />,
            { wrapper: MessagesWrapper }
        );
        await screen.findByDisplayValue("Add backup codes");

        await user.click(screen.getByRole("button", { name: "More actions" }));
        await user.click(await screen.findByRole("menuitem", { name: "Share" }));
        expect(await screen.findByRole("dialog", { name: "Share this task" })).toBeTruthy();

        rerender(
            <TaskPanel taskId="t2" context={context} onClose={() => {}} onChanged={() => {}} />
        );
        await screen.findByDisplayValue("Rotate the signing key");
        expect(screen.queryByRole("dialog", { name: "Share this task" })).toBeNull();
    });
});

// @vitest-environment jsdom

/** A task is shared from its row and from its own "..." menu, through the one share dialog. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

vi.mock("@/app/(app)/tasks/actions", () => new Proxy({}, { get: (_, key) => (key === "then" || typeof key !== "string" ? undefined : async () => ({})) }));
vi.mock("@/app/(app)/tasks/tasks-polls", () => new Proxy({}, { get: (_, key) => (key === "then" || typeof key !== "string" ? undefined : async () => null) }));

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
        expect(await screen.findByRole("dialog")).toBeTruthy();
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

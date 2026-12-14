// @vitest-environment jsdom
/**
 * The shared action rows: a group is one button that says what it did, with
 * aria-expanded, opening to what each step did - a command's exit code and
 * errors apart, an edit's diff with its additions and removals marked, a
 * search's hits, a subagent's live line, a to-do checklist. A running group
 * moves and counts its time from one shared ticker; a finished one says its
 * total. Long outputs and long groups are cut with a way to see more, tool
 * output is text and never markup, and what was opened is remembered.
 */

import { MessagesWrapper, withMessages } from "../../setup/i18n";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import * as display from "@/lib/polar/action-display";
import {
    ActionGroupView,
    ActionStepItem,
    ActionTimeline,
    GROUPS_PAGE,
    STEPS_PAGE,
    forgetOpened
} from "@/components/polar/actions/action-group";
import { tickerListeners } from "@/components/polar/actions/action-clock";

let next = 0;
function step(
    name: string,
    input: unknown,
    extra: Partial<display.RawAction> = {}
): display.ActionStep {
    return display.actionOf({ id: `t${next++}`, name, input, output: "", state: "done", ...extra });
}
function group(...steps: display.ActionStep[]): display.ActionGroup {
    return { id: steps[0]!.id, family: steps[0]!.family, steps };
}
function view(node: ReactNode) {
    return render(<MessagesWrapper>{node}</MessagesWrapper>);
}

beforeEach(() => {
    forgetOpened();
    try {
        window.sessionStorage.clear();
    } catch {
        // No storage here.
    }
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe("a group's line", () => {
    it("is a button that opens and closes with aria-expanded", () => {
        view(
            <ActionGroupView
                group={group(step("Bash", { command: "a" }), step("Bash", { command: "b" }))}
                defaultOpen={false}
            />
        );
        const button = screen.getByRole("button", { name: /Ran 2 commands/ });
        expect(button.getAttribute("aria-expanded")).toBe("false");
        fireEvent.click(button);
        expect(button.getAttribute("aria-expanded")).toBe("true");
        expect(document.getElementById(button.getAttribute("aria-controls")!)).toBeTruthy();
        expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(2);
        fireEvent.click(button);
        expect(button.getAttribute("aria-expanded")).toBe("false");
    });

    it("opens a fold of described commands to rows with the command, exit code and time", () => {
        view(
            <ActionGroupView
                group={group(
                    step(
                        "Bash",
                        { command: "npm test", description: "Run the tests" },
                        { output: { stdout: "ok", exitCode: 0 }, ms: 1200 }
                    ),
                    step(
                        "Bash",
                        { command: "npm run lint", description: "Lint" },
                        { output: { stdout: "bad", exitCode: 2 }, ms: 300 }
                    )
                )}
                defaultOpen
            />
        );
        expect(screen.getByRole("button", { name: /Ran 2 commands/ })).toBeTruthy();
        const rows = screen.getAllByRole("listitem");
        const first = rows.find((row) => row.textContent?.includes("Run the tests"))!;
        expect(first.textContent).toContain("npm test");
        expect(first.textContent).toContain("exit 0");
        expect(first.textContent).toContain("1.2 s");
        const second = rows.find((row) => row.textContent?.includes("Lint"))!;
        expect(within(second).getByText("exit 2").className).toContain("text-danger-ink");
    });

    it("opens on the keyboard like any button", () => {
        view(<ActionGroupView group={group(step("Bash", { command: "a" }))} defaultOpen={false} />);
        const button = screen.getByRole("button");
        expect(button.tagName).toBe("BUTTON");
        button.focus();
        expect(document.activeElement).toBe(button);
    });

    it("moves and counts its time while it runs, from one shared ticker", () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-11-30T10:03:09Z"));
        const started = Date.parse("2026-11-30T10:00:00Z");
        const live = group(
            step("Task", { description: "a" }, { state: "running", startedAt: started }),
            step("Task", { description: "b" }, { state: "running", startedAt: started })
        );
        const page = view(
            <>
                <ActionGroupView group={live} defaultOpen={false} />
                <ActionGroupView
                    group={group(
                        step("Bash", { command: "x" }, { state: "running", startedAt: started })
                    )}
                    defaultOpen={false}
                />
            </>
        );
        expect(tickerListeners()).toBe(2);
        const line = screen.getAllByRole("button")[0]!;
        expect(line.textContent).toContain("Running 2 subagents");
        expect(line.querySelector("[data-running-dots]")).toBeTruthy();
        act(() => {
            vi.advanceTimersByTime(1_000);
        });
        expect(line.textContent).toContain("3m 10s");
        page.unmount();
        expect(tickerListeners()).toBe(0);
    });

    it("turns into its done form with its total time", () => {
        const done = group(
            step("Task", { description: "a" }, { startedAt: 0, ms: 4_000 }),
            step("Task", { description: "b" }, { startedAt: 1_000, ms: 4_000 })
        );
        view(<ActionGroupView group={done} defaultOpen={false} />);
        const line = screen.getByRole("button");
        expect(line.textContent).toContain("Ran 2 subagents");
        expect(line.textContent).toContain("5s");
        expect(line.querySelector("[data-running-dots]")).toBeNull();
        expect(tickerListeners()).toBe(0);
    });

    it("says how many steps failed", () => {
        view(
            <ActionGroupView
                group={group(
                    step("Bash", { command: "a" }),
                    step("Bash", { command: "b" }, { state: "failed", error: "boom" })
                )}
                defaultOpen={false}
            />
        );
        expect(screen.getByRole("button").textContent).toContain("1 failed");
    });

    it("says when it waits on the person", () => {
        view(
            <ActionGroupView
                group={group(step("Bash", { command: "rm -rf build" }, { state: "waiting" }))}
                defaultOpen={false}
            />
        );
        expect(screen.getByRole("button").textContent).toContain("Waiting for your answer");
    });

    it("remembers what was opened for the tab", () => {
        const one = group(
            step("Bash", { command: "a" }, { id: "kept" }),
            step("Bash", { command: "b" })
        );
        const first = view(<ActionGroupView group={one} defaultOpen={false} />);
        fireEvent.click(screen.getByRole("button", { name: /Ran 2 commands/ }));
        first.unmount();
        view(<ActionGroupView group={one} defaultOpen={false} />);
        expect(
            screen.getByRole("button", { name: /Ran 2 commands/ }).getAttribute("aria-expanded")
        ).toBe("true");
    });
});

describe("what a step did", () => {
    it("shows a command, its exit code, its output and its errors apart", () => {
        const run = step(
            "Bash",
            { command: "npm test", description: "Run the tests" },
            { state: "failed", output: { stdout: "1 failing", stderr: "Error: boom", exitCode: 1 } }
        );
        const page = view(<ActionGroupView group={group(run)} defaultOpen />);
        expect(screen.getAllByRole("button")[0]!.textContent).toContain("Run the tests");
        expect(page.container.textContent).toContain("npm test");
        expect(screen.getByText("Exit code 1").className).toContain("text-danger-ink");
        expect(screen.getByLabelText("Errors").textContent).toBe("Error: boom");
        expect(screen.getByLabelText("Errors").className).toContain("bg-danger-soft");
    });

    it("draws an edit as a diff with its additions and removals colored", () => {
        const edit = step("Edit", {
            file_path: "src/a.ts",
            old_string: "const a = 1;\nkeep",
            new_string: "const a = 2;\nkeep"
        });
        const page = view(<ActionGroupView group={group(edit)} defaultOpen />);
        expect(screen.getByRole("button").textContent).toContain("Edited");
        const diff = screen.getByRole("group", { name: "Changes to a.ts" });
        const added = within(diff).getByText("const a = 2;");
        const removed = within(diff).getByText("const a = 1;");
        expect(added.parentElement!.className).toContain("bg-success-soft");
        expect(removed.parentElement!.className).toContain("bg-danger-soft");
        expect(page.container.textContent).toContain("1 line added");
        expect(page.container.textContent).toContain("1 line removed");
    });

    it("folds a long diff until asked", () => {
        const before = Array.from({ length: 100 }, (_, i) => `old ${i}`).join("\n");
        const after = Array.from({ length: 100 }, (_, i) => `new ${i}`).join("\n");
        view(
            <ActionGroupView
                group={group(
                    step("Edit", { file_path: "big.ts", old_string: before, new_string: after })
                )}
                defaultOpen
            />
        );
        const diff = screen.getByRole("group", { name: "Changes to big.ts" });
        expect(diff.children.length).toBe(40);
        fireEvent.click(screen.getByRole("button", { name: "Show the whole diff" }));
        expect(diff.children.length).toBe(201);
    });

    it("computes the diff only once the step is opened", () => {
        const edit = step("Edit", { file_path: "a.ts", old_string: "x", new_string: "y" });
        view(
            <ActionGroupView
                group={group(edit, step("Edit", { file_path: "b.ts" }))}
                defaultOpen={false}
            />
        );
        expect(screen.queryByRole("group")).toBeNull();
        fireEvent.click(screen.getByRole("button", { name: /Edited 2 files/ }));
        expect(screen.queryByRole("group")).toBeNull();
        fireEvent.click(screen.getAllByRole("button", { expanded: false })[0]!);
        expect(screen.getByRole("group", { name: "Changes to a.ts" })).toBeTruthy();
    });

    it("shows a read's file and its lines", () => {
        const page = view(
            <ActionGroupView
                group={group(
                    step("Read", { file_path: "/repo/src/plan.ts", offset: 5, limit: 10 })
                )}
                defaultOpen
            />
        );
        expect(page.container.textContent).toContain("/repo/src/plan.ts");
        expect(page.container.textContent).toContain("Lines 5-14");
    });

    it("shows a search's pattern, its count and its first hits", () => {
        const hits = Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`).join("\n");
        const page = view(
            <ActionGroupView
                group={group(
                    step("Grep", { pattern: "useSteps" }, { output: `Found 30 files\n${hits}` })
                )}
                defaultOpen
            />
        );
        expect(page.container.textContent).toContain("useSteps");
        expect(page.container.textContent).toContain("30 matches");
        expect(screen.getAllByRole("listitem")).toHaveLength(display.HITS_SHOWN);
        expect(page.container.textContent).toContain("and 10 more");
    });

    it("lists a web step's sources as links that leave safely", () => {
        view(
            <ActionGroupView
                group={group(
                    step(
                        "WebSearch",
                        { query: "polaris" },
                        { output: "see https://www.nasa.gov/polaris" }
                    )
                )}
                defaultOpen
            />
        );
        const link = screen.getByRole("link", { name: "nasa.gov/polaris" });
        expect(link.getAttribute("href")).toBe("https://www.nasa.gov/polaris");
        expect(link.getAttribute("rel")).toContain("noopener");
    });

    it("shows an MCP tool's server, tool and arguments", () => {
        const page = view(
            <ActionGroupView
                group={group(
                    step(
                        "mcp__github__create_issue",
                        { title: "Broken" },
                        { output: "Created #12" }
                    )
                )}
                defaultOpen
            />
        );
        expect(screen.getAllByRole("button")[0]!.textContent).toContain("Create issue on Github");
        expect(page.container.textContent).toContain("create_issue");
        expect(within(screen.getByLabelText("Arguments")).getByText("Broken")).toBeTruthy();
        expect(page.container.textContent).toContain("Created #12");
    });

    it("draws a to-do list as a checklist", () => {
        view(
            <ActionGroupView
                group={group(
                    step("TodoWrite", {
                        todos: [
                            { content: "Write tests", status: "completed" },
                            { content: "Ship", status: "in_progress" }
                        ]
                    })
                )}
                defaultOpen
            />
        );
        const list = screen.getByRole("list", { name: "To-do list" });
        expect(within(list).getAllByRole("listitem")).toHaveLength(2);
        expect(within(list).getByText("Write tests").className).toContain("line-through");
    });

    it("shows a subagent's task, status and live line", () => {
        const task = step("Task", { description: "Audit routes" }, { state: "running" });
        const page = view(
            <ActionGroupView
                group={group(task)}
                defaultOpen
                progressOf={() => ({
                    status: "Working",
                    line: "Reading routes.ts",
                    startedAt: Date.now() - 5_000,
                    endedAt: null
                })}
            />
        );
        expect(page.container.textContent).toContain("Working");
        expect(page.container.textContent).toContain("Now: Reading routes.ts");
    });

    it("keeps tool output as text, never markup", () => {
        const evil = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
        const page = view(
            <ActionGroupView
                group={group(step("Bash", { command: "cat x" }, { output: evil }))}
                defaultOpen
            />
        );
        expect(page.container.querySelector("img")).toBeNull();
        expect(page.container.querySelector("script")).toBeNull();
        expect(page.container.textContent).toContain(evil);
    });
});

describe("large work", () => {
    it("cuts a huge output to its first lines, with a way to see more", () => {
        const body = Array.from({ length: 50_000 }, (_, i) => `line ${i}`).join("\n");
        view(
            <ActionGroupView
                group={group(step("Bash", { command: "yes" }, { output: body }))}
                defaultOpen
            />
        );
        const log = screen.getByLabelText("Output");
        expect(log.textContent!.split("\n")).toHaveLength(display.OUTPUT_LINES_CLOSED);
        fireEvent.click(screen.getByRole("button", { name: "Show all 50000 lines" }));
        expect(log.textContent!.split("\n")).toHaveLength(display.OUTPUT_LINES_OPEN);
        expect(screen.getByText(/49,000 more lines not shown/)).toBeTruthy();
    });

    it("lists a long group's steps a page at a time", () => {
        const many = Array.from({ length: STEPS_PAGE * 2 + 5 }, (_, i) =>
            step("Bash", { command: `c${i}` })
        );
        view(<ActionGroupView group={group(...many)} defaultOpen />);
        expect(screen.getAllByRole("listitem")).toHaveLength(STEPS_PAGE + 1);
        fireEvent.click(screen.getByRole("button", { name: `Show ${STEPS_PAGE} more steps` }));
        expect(screen.getAllByRole("listitem")).toHaveLength(STEPS_PAGE * 2 + 1);
    });

    it("draws a timeline's latest groups and offers the earlier ones", () => {
        const items = Array.from({ length: GROUPS_PAGE + 20 }, (_, i) => {
            const one = group(
                step(
                    i % 2 ? "Bash" : "Read",
                    i % 2 ? { command: `c${i}` } : { file_path: `f${i}.ts` }
                )
            );
            return {
                key: one.id,
                steps: 1,
                render: () => <ActionGroupView group={one} defaultOpen={false} />
            };
        });
        const started = performance.now();
        view(<ActionTimeline items={items} />);
        expect(performance.now() - started).toBeLessThan(3_000);
        expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(GROUPS_PAGE);
        fireEvent.click(screen.getByRole("button", { name: "Show 20 earlier steps" }));
        expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(GROUPS_PAGE + 20);
    });

    it("does not draw a group again when nothing it shows changed", () => {
        const one = group(step("Bash", { command: "a" }, { id: "same" }));
        const page = view(<ActionGroupView group={one} defaultOpen={false} />);
        const before = screen.getByRole("button");
        page.rerender(
            <MessagesWrapper>
                <ActionGroupView group={{ ...one, steps: [...one.steps] }} defaultOpen={false} />
            </MessagesWrapper>
        );
        expect(screen.getByRole("button")).toBe(before);
    });
});

describe("one step", () => {
    it("says its command on its line while closed and only in its body once open", () => {
        const page = view(
            <ul>
                <ActionStepItem step={step("Bash", { command: "ls /opt" })} defaultOpen={false} />
            </ul>
        );
        const button = screen.getByRole("button");
        expect(button.textContent).toContain("ls /opt");
        fireEvent.click(button);
        expect(button.textContent).not.toContain("ls /opt");
        expect(page.container.textContent!.split("ls /opt")).toHaveLength(2);
    });
});

describe("in Spanish", () => {
    it("says a group in the reader's language", () => {
        render(
            <MessagesWrapperEs>
                <ActionGroupView
                    group={group(step("Bash", { command: "a" }), step("Bash", { command: "b" }))}
                    defaultOpen={false}
                />
            </MessagesWrapperEs>
        );
        expect(screen.getByRole("button").textContent).toContain("Ejecutó 2 comandos");
    });
});

function MessagesWrapperEs({ children }: { children: ReactNode }) {
    return withMessages(children, "es-ES");
}

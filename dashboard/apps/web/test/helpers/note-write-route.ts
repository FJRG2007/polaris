/**
 * `/api/notes/write` for a test that mocks the note actions: the browser half
 * (`offline-writes.ts`) sends every note write through that route, and this
 * hands each one to the action the route would call, as the route does.
 *
 *     vi.mock("@/lib/poll-fetch", () => ({ sendAction: noteWriteRoute }));
 */

export async function noteWriteRoute(path: string, body: { op: string; input: unknown }): Promise<unknown> {
    if (path !== "/api/notes/write") throw new Error(`no route mocked for ${path}`);
    const actions = (await import("@/app/(app)/notes/actions")) as unknown as Record<
        string,
        (input: unknown) => Promise<unknown>
    >;
    const call = {
        create: () => actions.createNoteAction!(body.input),
        update: () => actions.updateNoteAction!(body.input),
        move: () => actions.moveNoteAction!(body.input),
        text: () => actions.saveNoteTextAction!(body.input),
        delete: () => actions.deleteNoteAction!((body.input as { noteId: string }).noteId)
    }[body.op];
    if (!call) throw new Error(`unknown note write ${body.op}`);
    return call();
}

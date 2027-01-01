/** Selected code as it is pasted somewhere else: where it is from, then the
 *  lines in a fence no run of backticks inside them can close. Pure. */
export function withContext(
    path: string,
    selection: { readonly from: number; readonly to: number; readonly text: string }
): string {
    const { from, to, text } = selection;
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    const lines = from === to ? `${from}` : `${from}-${to}`;
    return `${path}:${lines}\n${fence}\n${text.replace(/\n$/, "")}\n${fence}\n`;
}

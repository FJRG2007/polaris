/** Pages that changed address. A link stored before the move (a remembered
 *  search, a notice on the bell) is read as the new one, so it never opens a page
 *  that is gone. */

const MOVED: ReadonlyArray<readonly [RegExp, string]> = [
    [
        /^\/polar\/settings\/code-review\/([0-9a-f-]{36})(?=$|[/?#])/i,
        "/polar/code-review/repositories/$1"
    ],
    [/^\/polar\/settings\/code-review(?=\?repo=)/, "/polar/code-review/repositories"],
    [/^\/polar\/settings\/code-review(?=$|[/?#])/, "/polar/code-review"],
    [
        /^\/automations\/code-review(?=\/(?:runs|orchestration|settings|setup)(?:$|[/?#]))/,
        "/polar/code-review"
    ]
];

export function movedHref(href: string): string {
    const moved = MOVED.find(([old]) => old.test(href));
    return moved ? href.replace(moved[0], moved[1]) : href;
}

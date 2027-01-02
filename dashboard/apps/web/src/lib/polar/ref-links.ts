/**
 * `#123` in an agent's answer links to that issue or pull request of the
 * session's repository. Markdown in, Markdown out: code, existing links and
 * addresses are left exactly as written. Pure and client-safe.
 */

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** What is copied as it is: fenced code, inline code, links and bare addresses. */
const VERBATIM = /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|!?\[(?:[^\][]|\[[^\]]*\])*\]\([^)\s]*\)|<[^>\n]*>|https?:\/\/[^\s)]+)/;
const REF = /(^|[\s(,;:])#([1-9]\d{0,5})(?=$|[\s),.;:!?])/g;

export function linkRefs(markdown: string, repo: string | null | undefined): string {
    if (!repo || !REPO.test(repo) || !markdown.includes("#")) return markdown;
    return markdown
        .split(VERBATIM)
        .map((part, index) =>
            // Split with one capture group: odd places are the verbatim ones.
            index % 2
                ? part
                : part.replace(
                      REF,
                      // GitHub forwards an issue address to the pull request of that number.
                      (_, before: string, number: string) =>
                          `${before}[#${number}](https://github.com/${repo}/issues/${number})`
                  )
        )
        .join("");
}

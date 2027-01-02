/** The owner and name in a github.com repository address, or null. Pure. */
export function parseGithubRepo(url: string): { owner: string; repo: string } | null {
    const match = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
    if (!match || match[1] === ".." || match[2] === ".." || match[1] === "." || match[2] === ".") return null;
    return { owner: match[1]!, repo: match[2]! };
}

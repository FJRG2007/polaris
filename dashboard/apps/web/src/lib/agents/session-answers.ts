/**
 * First-run questions whose answer depends on the session: which credential it
 * carries and which folder it works in. The fixed answers are the catalog's
 * (`AgentCli.firstRun`); these are computed at each start of the agent, after
 * the session's credentials are read, and only in a home Polaris made.
 *
 * - Claude Code asks "Do you want to use this API key?" for an
 *   ANTHROPIC_API_KEY it has not seen, defaulting to No. It records the answer
 *   as the key's last 20 characters in `customApiKeyResponses`
 *   (https://github.com/anthropics/claude-code/issues/9699).
 * - Gemini CLI opens its sign-in dialog until `security.auth.selectedType` is
 *   set, even with GEMINI_API_KEY (`packages/cli/src/ui/auth/useAuth.ts`).
 * - Copilot CLI asks to trust a folder not listed in `trustedFolders`
 *   (https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/configure-copilot-cli).
 * - Codex asks to trust a folder without `projects."<path>".trust_level`
 *   (https://learn.chatgpt.com/docs/config-file/config-reference).
 *
 * A file that does not parse is left as it is: it may hold a sign-in.
 */
export const SESSION_ANSWERS_FILE = "session-answers.cjs";

export const SESSION_ANSWERS_PROGRAM = [
    'const fs = require("node:fs");',
    'const path = require("node:path");',
    "const env = process.env;",
    "const home = env.HOME;",
    "if (!home) process.exit(0);",
    'const binary = env.POLARIS_AGENT_BINARY || "";',
    'const workdir = env.POLARIS_WORKDIR || "";',
    "function read(file) {",
    '    try { return fs.readFileSync(file, "utf8"); } catch (error) { return error.code === "ENOENT" ? "" : null; }',
    "}",
    "function write(file, text) {",
    "    try {",
    "        fs.mkdirSync(path.dirname(file), { recursive: true });",
    "        fs.writeFileSync(file, text);",
    "    } catch (error) {",
    '        console.log("polaris: could not write " + file + " (" + error.message + ")");',
    "    }",
    "}",
    // Copilot keeps `//` comment lines above its JSON; they are put back.
    "function edit(rel, change) {",
    "    const file = path.join(home, rel);",
    "    const text = read(file);",
    "    if (text === null) return;",
    '    const head = (text.match(/^(?:[ \\t]*\\/\\/.*\\r?\\n)*/) || [""])[0];',
    '    const body = text.slice(head.length).trim() || "{}";',
    "    let current;",
    "    try { current = JSON.parse(body); } catch { return; }",
    '    if (!current || typeof current !== "object" || Array.isArray(current)) return;',
    '    if (change(current)) write(file, head + JSON.stringify(current, null, 2) + "\\n");',
    "}",
    'if (binary === "claude" && env.ANTHROPIC_API_KEY) {',
    "    const tail = env.ANTHROPIC_API_KEY.slice(-20);",
    '    for (const rel of [".claude.json", ".claude/.claude.json"]) {',
    "        edit(rel, (config) => {",
    "            const seen = config.customApiKeyResponses || {};",
    "            const approved = Array.isArray(seen.approved) ? seen.approved : [];",
    "            const rejected = Array.isArray(seen.rejected) ? seen.rejected : [];",
    "            if (approved.includes(tail) && !rejected.includes(tail)) return false;",
    "            config.customApiKeyResponses = {",
    "                ...seen,",
    "                approved: approved.includes(tail) ? approved : [...approved, tail],",
    "                rejected: rejected.filter((entry) => entry !== tail)",
    "            };",
    "            return true;",
    "        });",
    "    }",
    "}",
    'if (binary === "gemini") {',
    '    const type = env.GEMINI_API_KEY ? "gemini-api-key" : fs.existsSync(path.join(home, ".gemini/oauth_creds.json")) ? "oauth-personal" : "";',
    "    if (type) {",
    '        edit(".gemini/settings.json", (config) => {',
    "            const security = config.security || {};",
    "            const auth = security.auth || {};",
    "            if (auth.selectedType) return false;",
    "            config.security = { ...security, auth: { ...auth, selectedType: type } };",
    "            return true;",
    "        });",
    "    }",
    "}",
    'if (binary === "copilot" && workdir) {',
    '    edit(".copilot/config.json", (config) => {',
    '        const key = Array.isArray(config.trusted_folders) ? "trusted_folders" : "trustedFolders";',
    "        const list = Array.isArray(config[key]) ? config[key] : [];",
    "        if (list.includes(workdir)) return false;",
    "        config[key] = [...list, workdir];",
    "        return true;",
    "    });",
    "}",
    'if (binary === "codex" && workdir) {',
    '    const file = path.join(home, ".codex/config.toml");',
    "    const text = read(file);",
    "    const quoted = JSON.stringify(workdir);",
    '    if (text !== null && !text.includes("[projects." + quoted + "]") && !text.includes("[projects.\'" + workdir + "\']")) {',
    '        const gap = text && !text.endsWith("\\n") ? "\\n" : "";',
    '        write(file, text + gap + "\\n[projects." + quoted + "]\\ntrust_level = \\"trusted\\"\\n");',
    "    }",
    "}"
].join("\n");

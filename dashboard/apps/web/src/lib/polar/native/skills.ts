/**
 * The `Skill` tool for the native engine (https://code.claude.com/docs/en/skills).
 *
 * The session's skills are already on its machine before the engine starts:
 * the boot writes the person's Polar skills under the home
 * (`SESSION_SKILL_DIRS`, `lib/agents/session-skills.ts`), and a repository
 * may carry its own in `.claude/skills`. Each is a folder with a `SKILL.md`
 * whose frontmatter names and describes it. The tool's description lists them
 * so the model knows what it may load; a call answers the skill's
 * instructions with `$ARGUMENTS` filled in, and the folder it lives in so the
 * files it mentions can be read. A skill marked `disable-model-invocation`
 * is left out of the list, as Claude Code leaves it out.
 *
 * Imports only types from `tools.ts`. Server-free.
 */

import { z } from "zod";
import * as path from "node:path";
import type { Workspace } from "@/lib/polar/native/workspace";
import type { NativeTool, ToolOutput } from "@/lib/polar/native/tools";

/** The folders under the home a session's skills are written to; the same
 *  list as `SESSION_SKILL_DIRS`, which lives in server code. */
export const HOME_SKILL_DIRS = [".claude/skills", ".agents/skills", ".config/opencode/skills", ".kimi-code/skills"] as const;
const SKILLS_MOST = 200;
const SKILL_MAX_BYTES = 256 * 1024;
const DESCRIPTION_MAX_CHARS = 250;

export interface NativeSkill {
    readonly name: string;
    readonly description: string;
    readonly dir: string;
    readonly file: string;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,99}$/;

/** The frontmatter fields a skill is listed by, and its body. Pure. */
export function readSkillFile(text: string): { fields: Record<string, string>; body: string } {
    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
    if (!match) return { fields: {}, body: text };
    const fields: Record<string, string> = {};
    for (const line of match[1]!.split(/\r?\n/)) {
        const field = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
        if (field) fields[field[1]!.toLowerCase()] = field[2]!.trim().replace(/^(["'])(.*)\1$/, "$2");
    }
    return { fields, body: text.slice(match[0].length) };
}

/** Every skill in `dirs`, the first of a name winning. Never throws. */
export async function discoverSkills(ws: Workspace, dirs: readonly string[]): Promise<NativeSkill[]> {
    const found = new Map<string, NativeSkill>();
    for (const dir of dirs) {
        let entries: Awaited<ReturnType<Workspace["list"]>>;
        try {
            entries = await ws.list(dir);
        } catch {
            continue;
        }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            if (found.size >= SKILLS_MOST) return [...found.values()];
            if (entry.kind !== "directory") continue;
            const file = path.join(dir, entry.name, "SKILL.md");
            const info = await ws.stat(file).catch(() => null);
            if (info?.kind !== "file" || info.size > SKILL_MAX_BYTES) continue;
            const { fields } = readSkillFile((await ws.readFile(file).catch(() => Buffer.alloc(0))).toString("utf8"));
            if (fields["disable-model-invocation"] === "true") continue;
            const name = fields.name && NAME.test(fields.name) ? fields.name : entry.name;
            if (!NAME.test(name) || found.has(name)) continue;
            const description = (fields.description ?? "").slice(0, DESCRIPTION_MAX_CHARS);
            found.set(name, { name, description, dir: path.join(dir, entry.name), file });
        }
    }
    return [...found.values()];
}

/** Where a session's skills are: the person's under the home, then the
 *  repository's own. */
export function skillDirs(home: string, workdir: string): string[] {
    return [...HOME_SKILL_DIRS.map((dir) => path.join(home, dir)), path.join(workdir, ".claude", "skills")];
}

const skillInput = z.object({
    skill: z.string().trim().min(1).max(100).describe('The skill\'s name, such as "pdf" or "review".'),
    args: z.string().max(10_000).optional().describe("Arguments for the skill, as the user would type them after its name.")
});

/** The tool over `skills`, or null when there are none to load. */
export function skillTool(skills: readonly NativeSkill[]): NativeTool<never> | null {
    if (skills.length === 0) return null;
    const byName = new Map(skills.map((skill) => [skill.name, skill]));
    const listed = skills.map((skill) => `- ${skill.name}${skill.description ? `: ${skill.description}` : ""}`).join("\n");
    const tool: NativeTool<z.infer<typeof skillInput>> = {
        name: "Skill",
        description: [
            "Load a skill: instructions for a kind of task, written by the user or the repository. When a task matches a skill below, load it first and follow it.",
            "Loading one returns its instructions; files it mentions are in its folder.",
            "",
            "Available skills:",
            listed
        ].join("\n"),
        schema: skillInput,
        gate: "none",
        writes: false,
        async run(input, { ws }): Promise<ToolOutput> {
            const skill = byName.get(input.skill.replace(/^\//, ""));
            if (!skill) return { text: `No skill named ${input.skill}. The available ones are: ${[...byName.keys()].join(", ")}.`, isError: true };
            const text = (await ws.readFile(skill.file).catch(() => null))?.toString("utf8");
            if (text === undefined) return { text: `The skill ${skill.name} could not be read.`, isError: true };
            const args = input.args?.trim() ?? "";
            let body = readSkillFile(text).body.replaceAll("${CLAUDE_SKILL_DIR}", skill.dir);
            if (body.includes("$ARGUMENTS")) body = body.replaceAll("$ARGUMENTS", args);
            else if (args) body = `${body.trimEnd()}\n\nARGUMENTS: ${args}`;
            return { text: `Base directory for this skill: ${skill.dir}\n\n${body.trim()}` };
        }
    };
    return tool as unknown as NativeTool<never>;
}

/**
 * What an agent is told about drawing a review board: when to, how to build
 * one, and every block's fields. Handed out by the `review_instructions` tool,
 * so a connected agent needs no file installed to know.
 *
 * Adapted from Whiteboard's agent instructions (MIT), see
 * THIRD_PARTY_NOTICES.md. Read by a model, never shown to a person.
 */

export const GUIDE_TOPICS = ["review", "blocks", "diagrams", "animation", "stacks"] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

const REVIEW = `# Review boards

A review board explains a change to the person who has to approve it. Draw one when asked to review a branch, worktree or pull request, to plan work, or to explain how code works. Do not draw one for a question a sentence answers.

1. review_board_create with the change: a pull request, a branch, or (inside a Polaris session) nothing at all, which reads the session's checkout. For a checkout Polaris cannot see, create it empty and send the changed files with review_board_files (base and head text of each).
2. review_board_edit, one insert per block, so the reader watches it being written. Lead with what changed and why it matters, then how it works (a diagram), then the risky parts with their code.
3. Every claim about behavior links to code (a source anchor) or says it is unverified. Use an evidence block for claims you checked.
4. review_board_lenses to group a large change by concern.
5. review_board_decisions: the requirements the person set, and the decisions you took on your own with the reason.

Source anchors: head/path#L10-L24 (after the change), base/path#L7 (before), diff/path#L84-R90 (from a base line to a head line). Paths are repository-relative and line numbers must be real: read the file first. In Markdown, link code as [label](whiteboard:source/head/path#L10).`;

const BLOCKS = `# Blocks

Every block is {type, ...fields}. Fields marked ? are optional.
- markdown {markdown}: Markdown with $math$ and \`\`\`math fences.
- section {title, children: block[], defaultCollapsed?}
- divider {}
- callout {children: block[], title?, tone?: info|warning|danger|success}
- definition {term, meaning, source?: anchor}
- evidence {claim, verdict?: verified|unverified|failed, links: {label, source?: anchor, url?: https}[]}
- image {assetId (a file a session delivered), alt, caption?}
- code {text, language?, caption?}: code that is not in the change.
- code_peek {source: anchor, caption?}: an excerpt of the change, with its diff.
- trace_quote {traceId, eventId, text}: words from a session's trace; traceId is the session id and eventId the transcript item.
- software_map {title, modules: {key, label, parent?, paths?: (file or folder/)[]}[], links?: {from, to, label?}[], focus?}: line counts per module come from the board's files.`;

const DIAGRAMS = `# Diagrams

- sequence {title, actors: {key: label}, steps: step[]}; step {from, to, label, style?: call|return|async, and exactly one of source (anchor, or up to 4), explanation, or code: {text, language?}}. A step's source is the call site, not the callee's body.
- flow_diagram {title, description?, direction?: right|down, nodes: {key, label?, description?, kind?: process|decision|terminal, attachments?: {label, sources: anchor[]}[]}[], edges: {from, to, label?, style?: solid|dashed}[]}
- diagram {title, mermaid, caption?}: entity relationships, state machines, classes.
- call_stack_diff {title, base: frame[], head: frame[]}; frame {source: anchor, key?, parentKey?, label?, callSite?, contextSources?, via?: {kind: call|queue|callback|rpc, reason}}. The same key on both sides is the same function.
- database_lens {title, actors: {key: {label}}, stores: {key: {label, storage: relational|document, collections: {key: {label, fields: {key: {label, dataType, nullable?, primaryKey?, references?: {store, collection, field}, fields?, example?}}, source?}}}}, useCases: {label, summary?, operations: {kind: read|write, actor, store, collection, field?, label?, detail?, source}[]}[]}

Add to a drawn diagram one unit at a time with {op: "draw", id, step | node | edge}.`;

const ANIMATION = `# Animations and clips

Use an animation when the reader compares discrete states, a clip when the timing itself is the point.

animation {title, html, frames: {key, title, label?, caption?, duration?, data?, code?: [names]}[], scenarios?: {key, label, frames: [keys]}[], code?: {name: anchor | {source, label}}, height?}
clip {title, html, markers: {key, title, caption?, code?}[], scenarios?: {key, label}[], code?, height?}

The html is body markup with <style> and <script>, run in a sandbox with no network. Theme colors: var(--wb-ink), --wb-ink-muted, --wb-accent, --wb-surface, --wb-rule, --wb-added, --wb-removed.
- data-wb-frames="a b" shows an element only in those frames; data-wb-open="name" opens that code.
- whiteboard.on(key, (frame) => {...}) runs when a frame or marker is reached; whiteboard.frames is every frame; frame.data is its data. <html data-frame="key"> names the current one.
- Clips: const clip = whiteboard.clip(scenarioKey?); clip.add(selector, {opacity: [0, 1], translate: ["0px", "40px"]}, {duration: 500}).set(selector, {textContent}).marker("key").`;

const STACKS = `# Stacks

A plan lives in one board (kind: plan) with a child board per pull request in dependency order: review_board_create with parent set to the plan's id, in order. To review an existing stack of GitHub pull requests, call review_board_stack with one of them: it creates the overview and one child per pull request; then write each.`;

const TOPICS: Record<GuideTopic, string> = {
    review: REVIEW,
    blocks: BLOCKS,
    diagrams: DIAGRAMS,
    animation: ANIMATION,
    stacks: STACKS
};

export function guideFor(topic?: GuideTopic): string {
    return topic ? TOPICS[topic] : [REVIEW, BLOCKS, DIAGRAMS, ANIMATION, STACKS].join("\n\n");
}

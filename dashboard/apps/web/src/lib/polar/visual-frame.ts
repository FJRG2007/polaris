/**
 * The frame a picture the model drew runs in (`visual-extras.ts`, `canvas`).
 *
 * The model's HTML is not trusted: it can carry whatever a page it read told
 * it to write. So it runs in a sandboxed frame with an origin of its own and a
 * policy that allows no address at all - nothing is loaded and nothing can be
 * sent anywhere. What it may do is measure itself, follow a link the person
 * presses, and ask for a question to be put to Polar, which the chat takes
 * only right after a press inside the page.
 *
 * The page is a fixed shell; the drawing is handed to it as a message, so one
 * still being written grows in place and its scripts run once, when it is
 * whole. It is drawn in the person's own theme: the shell carries Polaris's
 * colors as variables and follows a change of theme.
 */

import { z } from "zod";

const POLICY =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'";

/** The variables the drawing is written with. */
export interface FrameTheme {
    readonly scheme: string;
    readonly vars: Readonly<Record<string, string>>;
}

const frameMessage = z.discriminatedUnion("polar", [
    z.object({ polar: z.literal("ready") }),
    z.object({ polar: z.literal("size"), height: z.number().finite().min(0) }),
    z.object({ polar: z.literal("failed") }),
    z.object({ polar: z.literal("ask"), text: z.string().trim().min(1).max(500) })
]);
export type FrameMessage = z.infer<typeof frameMessage>;

export function readFrameMessage(data: unknown): FrameMessage | null {
    const parsed = frameMessage.safeParse(data);
    return parsed.success ? parsed.data : null;
}

const BASE_CSS = `
*{box-sizing:border-box}
html,body{margin:0;background:transparent}
body{color:var(--text);font:14px/1.5 var(--font);overflow-x:auto;overflow-y:hidden}
#polar-root{display:flow-root;min-width:0}
svg,img,canvas,video{max-width:100%}
svg text{fill:currentColor;font-family:var(--font)}
a{color:var(--accent)}
h1,h2,h3{font-size:1rem;line-height:1.3;margin:0 0 .5rem;font-weight:600}
p{margin:0 0 .5rem}
button,select,input:not([type=range]):not([type=checkbox]):not([type=radio]){font:inherit;color:inherit;background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:.3rem .6rem}
button{cursor:pointer}
input[type=range],input[type=checkbox],input[type=radio],progress{accent-color:var(--accent)}
table{border-collapse:collapse}
th,td{border-bottom:1px solid var(--border);padding:.35rem .6rem;text-align:start}
@media(prefers-reduced-motion:reduce){*{animation-duration:.01ms!important;transition-duration:.01ms!important}}
`;

// Listeners for the page's own load are called after the drawing is in: by
// then the shell loaded long ago and nothing would ever fire them.
const SHELL = `(function(){
var root=document.getElementById("polar-root"),done=false;
function send(m){parent.postMessage(m,"*")}
function size(){send({polar:"size",height:Math.ceil(Math.max(root.scrollHeight,root.getBoundingClientRect().height))})}
window.polar={ask:function(text){send({polar:"ask",text:String(text)})}};
addEventListener("error",function(){send({polar:"failed"})});
addEventListener("message",function(e){
if(e.source!==parent||!e.data)return;
var d=e.data;
if(d.polar==="theme"){var s=document.documentElement.style;s.colorScheme=d.scheme;for(var k in d.vars)s.setProperty(k,d.vars[k]);return}
if(d.polar!=="draw"||done)return;
if(d.done){done=true;root.textContent="";root.appendChild(document.createRange().createContextualFragment(d.html));
document.dispatchEvent(new Event("DOMContentLoaded",{bubbles:true}));dispatchEvent(new Event("load"));}
else{var t=document.createElement("template");t.innerHTML=d.html;t.content.querySelectorAll("script").forEach(function(n){n.remove()});root.replaceChildren(t.content)}
size();
});
new ResizeObserver(size).observe(root);
send({polar:"ready"});
})();`;

const attribute = (value: string) =>
    value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/** The shell's document in this theme. Pure. */
export function frameDocument(theme: FrameTheme, language: string): string {
    const style = [
        `color-scheme:${theme.scheme}`,
        ...Object.entries(theme.vars).map(([key, value]) => `${key}:${value}`)
    ].join(";");
    return `<!doctype html><html lang="${attribute(language)}" style="${attribute(style)}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>${BASE_CSS}</style></head><body><div id="polar-root"></div><script>${SHELL}</script></body></html>`;
}

/** The drawing as a page of its own, to keep: no shell, same colors and policy. */
export function framePage(
    html: string,
    title: string,
    theme: FrameTheme,
    language: string
): string {
    const shell = frameDocument(theme, language);
    const at = shell.indexOf('<div id="polar-root">');
    return `${shell.slice(0, at).replace("<style>", `<meta name="viewport" content="width=device-width"><title>${attribute(title)}</title><style>html{background:var(--background)}body{padding:1.5rem;overflow-y:auto}`)}<div id="polar-root">${html}</div></body></html>`;
}

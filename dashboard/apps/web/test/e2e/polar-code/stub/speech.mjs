/**
 * The speech side of the scripted Groq. What was "heard" is the next line of a
 * script, since the recordings are tones; what is said back is a tone long
 * enough to be talked over.
 */

const HEARD = ["Tell me about boats.", "Stop there. What time is it?"];
let turns = 0;

/** Seconds one spoken sentence lasts. */
const SECONDS = 20;
const RATE = 8000;

function tone() {
    const samples = SECONDS * RATE;
    const out = Buffer.alloc(44 + samples * 2);
    out.write("RIFF", 0, "latin1");
    out.writeUInt32LE(36 + samples * 2, 4);
    out.write("WAVEfmt ", 8, "latin1");
    out.writeUInt32LE(16, 16);
    out.writeUInt16LE(1, 20);
    out.writeUInt16LE(1, 22);
    out.writeUInt32LE(RATE, 24);
    out.writeUInt32LE(RATE * 2, 28);
    out.writeUInt16LE(2, 32);
    out.writeUInt16LE(16, 34);
    out.write("data", 36, "latin1");
    out.writeUInt32LE(samples * 2, 40);
    for (let at = 0; at < samples; at += 1)
        out.writeInt16LE(Math.round(Math.sin((at / RATE) * 2 * Math.PI * 220) * 8000), 44 + at * 2);
    return out;
}

/** What the speech endpoints answer (`json` or `audio`), or null for a path
 *  that is not theirs. `refuse` throws what a bad request is answered with. */
export async function speechAnswer(path, contentType, raw, refuse) {
    if (path === "/openai/v1/audio/speech") {
        const body = JSON.parse(raw.toString("utf8"));
        if (!body.model || !body.voice || !body.input) refuse("model, voice and input are required");
        if (body.response_format !== "wav") refuse("response_format must be one of [wav]");
        return { audio: tone() };
    }
    if (path !== "/openai/v1/audio/transcriptions") return null;
    const form = await new Response(raw, { headers: { "content-type": contentType } }).formData();
    const file = form.get("file");
    if (!form.get("model") || !file || file.size === 0) refuse("model and file are required");
    const text = HEARD[Math.min(turns, HEARD.length - 1)];
    turns += 1;
    return { json: { text, x_groq: { id: `req_e2e_${turns}` } } };
}

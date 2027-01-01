/**
 * The image side of the scripted OpenAI: a blue picture for every one asked
 * for, a red one for every edit, and a record of what each edit was sent
 * (`/_e2e/edits`), so the test can look at the mask itself.
 */

import { crc32, deflateSync } from "node:zlib";

/** Wider than tall, so a mark placed on the wrong axis shows. */
const WIDTH = 320;
const HEIGHT = 200;

export const edits = [];

function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
}

/** A picture of one color. */
function picture(red, green, blue) {
    const head = Buffer.alloc(13);
    head.writeUInt32BE(WIDTH, 0);
    head.writeUInt32BE(HEIGHT, 4);
    head.set([8, 2, 0, 0, 0], 8);
    const row = Buffer.alloc(1 + WIDTH * 3);
    for (let x = 0; x < WIDTH; x += 1) row.set([red, green, blue], 1 + x * 3);
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk("IHDR", head),
        chunk("IDAT", deflateSync(Buffer.concat(Array(HEIGHT).fill(row)))),
        chunk("IEND", Buffer.alloc(0))
    ]);
}

const answer = (bytes) => ({
    created: 1,
    data: [{ b64_json: bytes.toString("base64") }],
    usage: {
        input_tokens: 20,
        output_tokens: 1000,
        total_tokens: 1020,
        input_tokens_details: { image_tokens: 0, text_tokens: 20 }
    }
});

const encoded = async (file) => Buffer.from(await file.arrayBuffer()).toString("base64");

/** What the image endpoints answer, or null for a path that is not theirs.
 *  `refuse` throws what the strict stub answers a bad request with. */
export async function imageAnswer(path, contentType, raw, refuse) {
    if (path === "/v1/images/generations") {
        const body = JSON.parse(raw.toString("utf8"));
        if (!body.model || !body.prompt) refuse("model and prompt are required");
        return answer(picture(0, 0, 255));
    }
    if (path !== "/v1/images/edits") return null;
    const form = await new Response(raw, { headers: { "content-type": contentType } }).formData();
    const sent = form.getAll("image[]");
    if (!form.get("model") || !form.get("prompt") || sent.length === 0)
        refuse("model, prompt and an image are required");
    const mask = form.get("mask");
    edits.push({
        prompt: form.get("prompt"),
        images: await Promise.all(sent.map(encoded)),
        mask: mask ? await encoded(mask) : null
    });
    return answer(picture(255, 0, 0));
}

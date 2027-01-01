// Runs in an empty project holding only the packed files: one call through each
// package against a stub gateway, so a missing file or export fails here.
import assert from "node:assert/strict";
import { createServer } from "node:http";

const server = createServer((request, response) => {
    request.resume().on("end", () => {
        response.writeHead(200, { "content-type": "application/json" });
        const me = request.url.endsWith("/me");
        response.end(
            JSON.stringify(
                me
                    ? { user: { id: "u" } }
                    : { choices: [{ message: { role: "assistant", content: "packed" }, finish_reason: "stop" }] }
            )
        );
    });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const options = { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: "plk_test_placeholder" };

const { Polar } = await import("@onpolaris/polar");
assert.equal(await new Polar(options).text("hi"), "packed");

const { Polaris } = await import("@onpolaris/sdk");
assert.deepEqual(await new Polaris(options).account.me(), { user: { id: "u" } });

const { createPolarHandler } = await import("@onpolaris/react/server");
assert.equal(typeof createPolarHandler({ ...options, authorize: () => true }), "function");
const { PolarChat } = await import("@onpolaris/react");
assert.equal(typeof PolarChat, "function");

if (Number(process.versions.node.split(".")[0]) >= 22) {
    const { createPolar } = await import("@onpolaris/ai-sdk");
    const { generateText } = await import("ai");
    const answer = await generateText({ model: createPolar(options)(), prompt: "hi" });
    assert.equal(answer.text, "packed");
}

server.close();
console.log("The packed libraries work.");

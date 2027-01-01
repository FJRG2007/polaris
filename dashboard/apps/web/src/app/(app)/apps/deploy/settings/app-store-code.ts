/**
 * The lines that keep a value and a file from an app, ready to paste. The address
 * and the key are already in the variables every service is deployed with.
 */

const NODE = `const store = process.env.POLARIS_STORE_URL;
const headers = { authorization: \`Bearer \${process.env.POLARIS_STORE_KEY}\` };

async function values(operation) {
    const response = await fetch(\`\${store}/values\`, {
        method: "POST",
        headers,
        body: JSON.stringify(operation)
    });
    if (!response.ok) throw new Error((await response.json()).error);
    return response.json();
}

await values({ op: "set", key: "session/42", value: { user: "ada" }, ttlSeconds: 3600 });
const { value } = await values({ op: "get", key: "session/42" });
const visits = await values({ op: "increment", key: "visits" });

const path = encodeURIComponent("reports/june.pdf");
await fetch(\`\${store}/files/content?path=\${path}\`, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/pdf" },
    body: pdf
});
const file = await fetch(\`\${store}/files/content?path=\${path}\`, { headers });
`;

const PYTHON = `import json, os, urllib.parse, urllib.request

STORE = os.environ["POLARIS_STORE_URL"]

def call(method, path, body=None, kind="application/json"):
    request = urllib.request.Request(STORE + path, data=body, method=method)
    request.add_header("Authorization", "Bearer " + os.environ["POLARIS_STORE_KEY"])
    request.add_header("Content-Type", kind)
    with urllib.request.urlopen(request) as response:
        return response.read()

def values(operation):
    return json.loads(call("POST", "/values", json.dumps(operation).encode()))

values({"op": "set", "key": "session/42", "value": {"user": "ada"}, "ttlSeconds": 3600})
value = values({"op": "get", "key": "session/42"})["value"]
visits = values({"op": "increment", "key": "visits"})["value"]

path = "/files/content?path=" + urllib.parse.quote("reports/june.pdf", safe="")
call("PUT", path, pdf, "application/pdf")
file = call("GET", path)
`;

const SHELL = `curl "$POLARIS_STORE_URL/values" \\
  -H "Authorization: Bearer $POLARIS_STORE_KEY" \\
  -d '{"op":"set","key":"session/42","value":{"user":"ada"},"ttlSeconds":3600}'

curl -T june.pdf "$POLARIS_STORE_URL/files/content?path=reports%2Fjune.pdf" \\
  -H "Authorization: Bearer $POLARIS_STORE_KEY" \\
  -H "Content-Type: application/pdf"

curl "$POLARIS_STORE_URL/files" -H "Authorization: Bearer $POLARIS_STORE_KEY"
`;

export function storeCode(language: "node" | "python" | "shell"): string {
    return { node: NODE, python: PYTHON, shell: SHELL }[language];
}

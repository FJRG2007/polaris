// Has the build say how long each of its stages takes and how much memory it leaves held.
import { readFileSync, writeFileSync } from "node:fs";

const file = "dashboard/apps/web/next.config.mjs";
const start = "webpack: (config, { dev, isServer, webpack }) => {";
const text = readFileSync(file, "utf8");
if (!text.includes(start)) throw new Error("the build settings changed");
const told = `${start}
        const stage = { key: "", since: Date.now(), held: 0 };
        const side = \`\${isServer ? "server" : "browser"}-\${process.pid}\`;
        config.plugins.push(
            new webpack.ProgressPlugin((share, message = "", ...rest) => {
                const key = message === "building" ? message : \`\${message} \${rest[0] ?? ""}\`;
                if (key === stage.key) return;
                const now = Date.now();
                const held = Math.round(process.memoryUsage().heapUsed / 1048576);
                if (now - stage.since > 1500 || Math.abs(held - stage.held) > 300)
                    console.error("[stage]", side, stage.key, now - stage.since, "ms", stage.held, "->", held, "MB");
                Object.assign(stage, { key, since: now, held });
                process.getBuiltinModule("node:fs").writeFileSync(
                    \`\${process.env.RUNNER_TEMP}/stage-\${side}\`,
                    \`\${side} \${key} \${held} MB \${new Date().toISOString()}\\n\`
                );
            })
        );`;
writeFileSync(file, text.replace(start, told));

#!/usr/bin/env node
/**
 * Refreshes the model list the local models screen grades against
 * (`src/lib/polar/local-models/canirun/models.json`) from CanIRun.ai's public
 * API, the same data its site shows. CanIRun.ai is by Miguel Angel Duran
 * (midudev), MIT licensed: https://github.com/midudev/canirun.ai
 *
 * Run from `dashboard/apps/web`: `node scripts/refresh-canirun-models.mjs`.
 * Every entry is checked before it is written; one that does not read as a
 * model is left out and named, so a change on their side cannot ship a
 * broken file.
 */

import { fileURLToPath } from "node:url";
import { writeFile } from "node:fs/promises";

const API = "https://canirun.ai/api/models";
const OUT = fileURLToPath(new URL("../src/lib/polar/local-models/canirun/models.json", import.meta.url));
const PARALLEL = 2;

async function json(url) {
    // Their API answers 429 when asked too fast: wait and try again a few times.
    for (let attempt = 0; ; attempt++) {
        const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
        if (response.ok) return response.json();
        if (attempt >= 5 || (response.status !== 429 && response.status < 500)) throw new Error(`${url} answered ${response.status}`);
        await new Promise((resolve) => setTimeout(resolve, 2_000 * (attempt + 1)));
    }
}

const text = (value, max = 200) => (typeof value === "string" && value.length <= max ? value : null);
const positive = (value) => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

function readModel(raw) {
    const id = text(raw?.id, 80);
    const name = text(raw?.name);
    const paramsBillions = positive(raw?.paramsBillions);
    if (!id || !name || !paramsBillions || !Array.isArray(raw.quants)) return null;
    const quants = raw.quants.flatMap((quant) => {
        const quantName = text(quant?.name, 20);
        const vramGB = positive(quant?.vramGB);
        const diskGB = positive(quant?.diskGB);
        const bits = positive(quant?.bits);
        return quantName && vramGB && diskGB && bits ? [{ name: quantName, bits, vramGB, diskGB, quality: text(quant.quality, 20) ?? "good" }] : [];
    });
    if (!quants.length) return null;
    const useCase = Array.isArray(raw.useCase) ? raw.useCase.filter((use) => text(use, 30)).slice(0, 8) : [];
    return {
        id,
        name,
        provider: text(raw.provider, 80) ?? "",
        params: text(raw.params, 20) ?? `${paramsBillions}B`,
        paramsBillions,
        activeParams: text(raw.activeParams, 40),
        architecture: raw.architecture === "moe" ? "moe" : "dense",
        releaseDate: text(raw.releaseDate, 10),
        contextLength: positive(raw.contextLength) ?? 0,
        useCase,
        url: text(raw.url, 300),
        license: text(raw.license, 80),
        ollamaId: text(raw.ollamaId, 120),
        quants
    };
}

const list = await json(API);
const ids = (Array.isArray(list?.models) ? list.models : []).map((model) => model?.id).filter((id) => typeof id === "string");
const models = [];
const skipped = [];
for (let at = 0; at < ids.length; at += PARALLEL) {
    const batch = await Promise.all(ids.slice(at, at + PARALLEL).map((id) => json(`${API}/${encodeURIComponent(id)}`).catch(() => null)));
    batch.forEach((raw, index) => {
        const model = readModel(raw);
        if (model) models.push(model);
        else skipped.push(ids[at + index]);
    });
}
if (models.length < 20) throw new Error(`only ${models.length} models read; the file was left as it was`);
const body = { source: "https://canirun.ai", license: "MIT, (c) Miguel Angel Duran (midudev)", fetchedAt: new Date().toISOString().slice(0, 10), models };
await writeFile(OUT, `${JSON.stringify(body)}\n`);
console.log(`${models.length} models written${skipped.length ? `; left out: ${skipped.join(", ")}` : ""}`);

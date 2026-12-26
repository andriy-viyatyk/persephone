import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "../../../lib/context.mjs";
import { HTTP_FIXTURE_URL } from "../../../lib/config.mjs";

const releaseUrl = `${HTTP_FIXTURE_URL}/update-release`;
const setMode = async (mode) => { await fetch(`${releaseUrl}/control?mode=${mode}`); };
const requestCount = async () => (await (await fetch(`${releaseUrl}/stats`)).json()).requests;

export default [
    test("a failed update check is repeated at the next start", async (ctx) => {
        const configPath = path.join((await ctx.app.main.runtime.paths).userData, "data", "appState.json");
        const readConfig = () => JSON.parse(readFileSync(configPath, "utf8"));
        try {
            await setMode("fail");
            await ctx.restartApp(() => {
                const config = readConfig();
                delete config["version-check-lastTime"];
                delete config["version-check-lastNotified"];
                writeFileSync(configPath, JSON.stringify(config));
            });
            await ctx.waitFor(requestCount, (count) => count === 1, { timeout: 30000 });
            // The answer comes from loopback; this is time for the app to handle it.
            await new Promise((resolve) => setTimeout(resolve, 1500));

            await setMode("ok");
            await ctx.restartApp();
            await ctx.waitFor(requestCount, (count) => count === 1, { timeout: 30000 });
            await ctx.waitFor(
                () => readConfig()["version-check-lastNotified"],
                (version) => version === "999.0.0",
            );
        } finally {
            await setMode("fail");
        }
    }, { requires: ["launch"] }),
];

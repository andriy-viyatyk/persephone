// Persephone Boards — Demo board (loaded via board:///app.js).
//
// Drives the full `persephone` bridge, demonstrates the `--p-*` theme/token
// contract, and documents how boards work. Content is split into tabs:
// Overview / Theming / Capabilities / Build Guide.
//
// The execute() probes spawn `node`, so Node must be on PATH; the executeNode()
// probes run on Persephone's own bundled runtime, so they always work.

(() => {
    const P = window.persephone;
    const dec = new TextDecoder();
    const out = document.getElementById("out");

    const openTerminalButton = document.querySelector('[data-test="openTerminal"]');
    if (openTerminalButton && typeof P.openTerminal !== "function") openTerminalButton.hidden = true;

    // ── persephone.view — this same file also serves the "Shared State" secondary panel ──
    // A board can declare secondary (sidebar) views; each is its own board:// frame over the
    // SAME board. All frames share one Persephone-owned state object, so persephone.state.*
    // keeps the main view, this "Shared State" panel, and the "Notes" panel (detail.html) in
    // sync. `persephone.view` is "main" for the main view or the view's id for a secondary
    // frame — known synchronously at load, so one HTML file can serve every view. In a
    // secondary frame, hide the main chrome and render only the compact shared-state UI.
    const viewRole = (P && P.view) || "main";
    if (viewRole !== "main") {
        document.body.classList.add("secondary-frame");
        renderSharedStateFrame(viewRole);
        return;
    }

    // ── Capability handler: demo.greet ───────────────────────────────────────
    // onRequest() delivers an already-active intent immediately. Keep the explicit get() path
    // below as a self-documenting example for a page opened FOR a request, and guard by request id
    // so the two paths cannot settle the same request twice.
    // Host-rendered footer items belong to the live main frame and must be
    // declared again whenever this board is loaded.
    P.statusBar.set([
        { id: "demo-status", type: "text", text: "Demo ready", tone: "muted", title: "Status-bar text item" },
        { id: "demo-retry", type: "button", text: "Retry", tone: "accent", title: "Update the demo status" },
        { id: "demo-network", type: "text", text: "Demo board", align: "end" },
    ]);
    P.statusBar.onAction(({ id }) => {
        if (id === "demo-retry") {
            P.statusBar.update("demo-status", { text: "Action received", tone: "normal" });
        }
    });

    const handledIntentIds = new Set();
    function handleGreeting(request) {
        if (!request || handledIntentIds.has(request.requestId)) return;
        handledIntentIds.add(request.requestId);
        const payload = request.payload && typeof request.payload === "object"
            && !Array.isArray(request.payload) ? request.payload : {};
        const url = typeof payload.url === "string" ? payload.url : undefined;
        const name = typeof payload.name === "string" && payload.name.trim()
            ? payload.name.trim()
            : "board friend";
        request.resolve({
            greeting: url ? `Received untrusted link text: ${url}` : `Hello, ${name}!`,
            requestId: request.requestId,
            received: { name, url: url ?? null },
        });
    }
    P.intent.onRequest(handleGreeting);
    const initialIntent = P.intent.get();
    if (initialIntent) handleGreeting(initialIntent);

    // ── Tabs ────────────────────────────────────────────────────────────
    const tabs = document.querySelectorAll(".tab");
    const panels = document.querySelectorAll(".panel");
    // The shared console is only meaningful on the interactive tabs.
    const consoleTabs = new Set(["theming", "capabilities", "service", "streams"]);

    function activate(name) {
        tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === name));
        panels.forEach((p) => p.classList.toggle("active", p.dataset.panel === name));
        out.style.display = consoleTabs.has(name) ? "" : "none";
        P.toolbar.update([
            { id: "demo-view", value: name },
            { id: "demo-path", value: name === "capabilities" ? "Capabilities" : "" },
        ]);
    }
    // Host-rendered toolbar controls belong to the live main frame and must be
    // declared again whenever this board is loaded.
    P.toolbar.set([
        {
            id: "demo-view",
            type: "segmented",
            label: "Demo view",
            value: "overview",
            options: [
                { value: "overview", label: "Overview" },
                { value: "capabilities", label: "Capabilities" },
            ],
        },
        { id: "demo-path", type: "breadcrumb", rootLabel: "Demo", value: "" },
    ]);
    P.toolbar.onAction(({ id, value, type }) => {
        if (id === "demo-path" && type === "breadcrumb") {
            activate(value === "Capabilities" ? "capabilities" : "overview");
            header(`persephone.toolbar.onAction → breadcrumb ${value || "Demo"}`);
            print(`Selected breadcrumb value: ${value || ""}`);
            return;
        }
        if (id !== "demo-view" || typeof value !== "string") return;
        activate(value);
        header(`persephone.toolbar.onAction → ${value}`);
        print(`Selected toolbar value: ${value}`);
    });
    tabs.forEach((t) => t.addEventListener("click", () => activate(t.dataset.tab)));
    activate("overview");

    const voiceTypingSetting = document.getElementById("voice-typing-setting");
    if (voiceTypingSetting) {
        if (P.voiceTyping && typeof P.voiceTyping.onAutoStopSilenceChange === "function") {
            P.voiceTyping.onAutoStopSilenceChange((milliseconds) => {
                voiceTypingSetting.textContent = milliseconds === 0
                    ? "Voice Typing auto-stop is off (0 ms)."
                    : `Voice Typing auto-stop after ${milliseconds} ms of silence.`;
            });
        } else {
            voiceTypingSetting.textContent = "This app version does not expose persephone.voiceTyping (bridge 1.44.0+).";
        }
    }

    const languageHints = document.getElementById("demo-language-hints");
    if (languageHints) {
        const renderLanguageHints = (value) => {
            languageHints.textContent = `Selected language hints: ${value || "none"}`;
        };
        P.settings.get("demo-language-hints").then(renderLanguageHints).catch((error) => {
            languageHints.textContent = `Could not read setting: ${error?.message ?? error}`;
        });
        P.settings.onChange(({ id, value }) => {
            if (id === "demo-language-hints") renderLanguageHints(value);
        });
    }

    // ── Shared console ──────────────────────────────────────────────────
    function clear() { out.textContent = ""; }
    function print(line) { out.textContent += (out.textContent ? "\n" : "") + line; }
    function header(name) { clear(); print("▶ " + name); }

    // node -e helper — keeps the inline JS readable.
    const nodeEval = (js) => `node -e "${js.replace(/"/g, '\\"')}"`;

    const serviceStatusElement = document.getElementById("service-status");
    const serviceReadoutElement = document.getElementById("service-readout");
    const serviceStorageKey = "demo-service-value";

    function serviceErrorText(error) {
        return typeof error === "string"
            ? error
            : error?.message ?? "unknown lifecycle error";
    }

    function printServiceError(prefix, error) {
        print(`${prefix}: ${serviceErrorText(error)}`);
    }

    async function refreshServiceStatus() {
        const listings = await P.call("boards.list");
        const boardRoot = await P.call("page.editor.boardRoot");
        const listing = listings.find((entry) => entry.root === boardRoot) ?? null;
        const status = listing?.service ?? null;
        serviceStatusElement.textContent = status
            ? `service ${status.state} · reason=${status.reason ?? "—"} · pid=${status.pid ?? "—"} · startedAt=${status.startedAt ?? "—"} · restartCount=${status.restartCount}`
            : "No service status is registered for this board.";
        serviceReadoutElement.textContent = JSON.stringify(status, null, 2);
        return status;
    }

    // ── Demo actions (wired to [data-test] buttons) ─────────────────────
    const tests = {
        async setPageTitle() {
            header("persephone.setPageTitle");
            await P.setPageTitle("Demo — Local");
            print("Set the plain-board page title to Demo — Local.");
        },
        async clearPageTitle() {
            header("persephone.setPageTitle(null)");
            await P.setPageTitle(null);
            print("Restored the manifest or folder title.");
        },

        // --- opaque page-scoped UI state -----------------------------------
        async pageStateSave() {
            header("persephone.pageState.set");
            const value = JSON.stringify({ savedAt: new Date().toISOString(), sample: "response cache" });
            await P.pageState.set("demo-cache", value);
            print("Saved string: " + value);
        },
        async pageStateRead() {
            header("persephone.pageState.get");
            const value = await P.pageState.get("demo-cache");
            print(value === undefined ? "No sample saved." : JSON.stringify(JSON.parse(value), null, 2));
        },
        async pageStateRemove() {
            header("persephone.pageState.remove");
            await P.pageState.remove("demo-cache");
            print("Removed demo-cache (safe when already absent).");
        },

        // --- capabilities ---------------------------------------------------
        async capabilityInvoke() {
            header("persephone.capabilities.invoke → demo.greet");
            const reply = await P.capabilities.invoke("demo.greet", { name: "Demo board" });
            print(JSON.stringify(reply, null, 2));
            print("The reply includes the handler pageId and its structured result.");
        },
        async openDemoLink() {
            header("openRawLink → demo:hello");
            await P.openRawLink("demo:hello");
            print("The demo.greet intent receives the URL as untrusted text.");
        },

        // --- navigation returns -------------------------------------------
        async navigationReturn() {
            header("persephone.navigation.createReturnUrl");
            const returnUrl = await P.navigation.createReturnUrl();
            let stop;
            stop = P.navigation.onReturn((event) => {
                print(JSON.stringify(event, null, 2));
                stop();
            });
            print("Minted: " + returnUrl);
            print("A third-party site must open this URL in a new tab/window to return here.");
            print("The listener is active; query/hash values will appear when the site returns.");
        },

        // --- external terminal --------------------------------------------
        async openTerminal() {
            header("persephone.openTerminal");
            const cwd = await P.call("page.editor.boardRoot");
            await P.openTerminal({ cwd });
            print(`Requested a plain configured terminal at ${cwd}.`);
        },

        // --- execute() ------------------------------------------------------
        async getText() {
            header("execute → getText");
            const text = await P.execute(nodeEval("console.log('hello from execute')")).getText();
            print("stdout: " + JSON.stringify(text));
        },
        async getJson() {
            header("execute → getJson");
            const data = await P.execute(
                nodeEval("console.log(JSON.stringify({ ok: true, pid: process.pid }))"),
            ).getJson();
            print("parsed: " + JSON.stringify(data, null, 2));
        },
        async getJsonReject() {
            header("execute → getJson rejects on non-zero exit");
            try {
                await P.execute(
                    nodeEval("process.stderr.write('boom from stderr'); process.exit(3)"),
                ).getJson();
                print("❌ unexpectedly resolved");
            } catch (e) {
                print("✅ rejected: " + e.message);
                print("exitCode: " + e.exitCode);
                print("stderr: " + JSON.stringify(e.stderr));
            }
        },
        async stream() {
            header("execute → streaming (3 ticks, then exit)");
            const h = P.execute(
                nodeEval(
                    "let i=0;const t=setInterval(()=>{console.log('tick '+(++i));if(i>=3){clearInterval(t)}},300)",
                ),
            );
            const decoder = new TextDecoder();
            h.on("stdout", (chunk) => print("live: " + decoder.decode(chunk, { stream: true }).trim()));
            h.on("exit", (info) => print("exit code=" + info.code + " signal=" + info.signal));
        },
        async stdin() {
            header("execute → stdin round-trip (echo)");
            const h = P.execute(nodeEval("process.stdin.pipe(process.stdout)"));
            h.write("ping-");
            h.write("pong");
            h.endStdin();
            print("echoed: " + JSON.stringify(await h.getText()));
        },
        async kill() {
            header("execute → kill a long-runner");
            const h = P.execute(nodeEval("setInterval(()=>{},1000)"));
            h.on("exit", (info) => print("✅ exited after kill — signal=" + info.signal + " code=" + info.code));
            print("spawned; killing in 600ms…");
            setTimeout(() => h.kill(), 600);
        },
        async cwd() {
            header("execute → default cwd is the board folder");
            const def = await P.execute(nodeEval("process.stdout.write(process.cwd())")).getText();
            print("default cwd: " + def);
            const override = await P.execute(nodeEval("process.stdout.write(process.cwd())"), {
                cwd: "C:\\",
            }).getText();
            print("explicit cwd 'C:\\': " + override);
        },

        // --- executeNode() — bundled runtime, no Node install --------------
        async nodeInfo() {
            header("executeNode → bundled runtime + node:sqlite");
            const r = await P.executeNode("scripts/node-probe.mjs", ["demo"]).getJson(/@@RESULT@@(.*)/);
            print("Node " + r.nodeVersion + " (Persephone's own binary — no install needed)");
            print("execPath: " + r.execPath);
            print("args round-trip: " + JSON.stringify(r.args));
            print("node:sqlite → " + JSON.stringify(r.sqlite));
        },
        async nodeServer() {
            header("executeNode → resident server (spawn once, JSON lines over stdin)");
            const srv = P.executeNode("scripts/node-server.mjs", [], { name: "demo-server" });
            const decoder = new TextDecoder();
            srv.on("stdout", (chunk) => {
                for (const line of decoder.decode(chunk, { stream: true }).split("\n")) {
                    if (line.trim()) print("← " + line.trim());
                }
            });
            const wait = (ms) => new Promise((r) => setTimeout(r, ms));
            await wait(300);
            for (const [id, value] of [[1, "hello"], [2, "resident"], [3, "server"]]) {
                print("→ " + JSON.stringify({ id, value }));
                srv.write(JSON.stringify({ id, value }) + "\n");
            }
            await wait(300);
            srv.kill();
            print("killed the server (a real board keeps it alive with setBoardBusy).");
        },

        // --- declared module service ---------------------------------------
        async serviceRequest() {
            header("service request → echo");
            try {
                const result = await P.service.request({ op: "echo", value: "demo-request" });
                print(JSON.stringify(result, null, 2));
                await refreshServiceStatus();
            } catch (error) {
                printServiceError("expected service request error", error);
                await refreshServiceStatus().catch((statusError) => printServiceError("status error", statusError));
            }
        },
        async serviceChannelRoundTrip() {
            header("persephone.service.openChannel → service.onChannel");
            let stopMessages;
            let stopClose;
            let channel;
            try {
                channel = await P.service.openChannel({ op: "demo-stream" });
                const firstMessage = new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error("Timed out waiting for service channel reply.")), 5_000);
                    stopMessages = channel.onMessage((message) => {
                        print(JSON.stringify(message));
                        if (message?.type === "reply") {
                            clearTimeout(timer);
                            resolve(message);
                        }
                    });
                    stopClose = channel.onClose(({ code, message }) => {
                        clearTimeout(timer);
                        reject(Object.assign(new Error(message), { code }));
                    });
                });
                channel.send({ op: "ping", value: "hello service" });
                await firstMessage;
            } catch (error) {
                printServiceError("service channel failed", error);
            } finally {
                stopMessages?.();
                stopClose?.();
                channel?.close();
            }
        },
        async serviceStorageRoundTrip() {
            header("service/storage round-trip");
            try {
                const frameValue = { source: "frame", value: "before-service-write" };
                await P.storage.set(serviceStorageKey, frameValue);
                const serviceRead = await P.service.request({ op: "storage-get", key: serviceStorageKey });
                const serviceValue = { source: "service", value: "after-service-write" };
                const serviceWrite = await P.service.request({
                    op: "storage-set",
                    key: serviceStorageKey,
                    value: serviceValue,
                });
                const frameRead = await P.storage.get(serviceStorageKey);
                const serviceKeys = await P.service.request({ op: "storage-keys" });
                print(JSON.stringify({ frameValue, serviceRead, serviceWrite, frameRead, serviceKeys }, null, 2));
                await refreshServiceStatus();
            } catch (error) {
                printServiceError("expected storage lifecycle error", error);
                await refreshServiceStatus().catch((statusError) => printServiceError("status error", statusError));
            }
        },
        async serviceStorageDelete() {
            header("service storage-delete");
            try {
                const result = await P.service.request({ op: "storage-delete", key: serviceStorageKey });
                print(JSON.stringify(result, null, 2));
                await refreshServiceStatus();
            } catch (error) {
                printServiceError("expected storage lifecycle error", error);
                await refreshServiceStatus().catch((statusError) => printServiceError("status error", statusError));
            }
        },
        async serviceStatus() {
            header("boards.list → service status");
            try {
                print(JSON.stringify(await refreshServiceStatus(), null, 2));
            } catch (error) {
                printServiceError("expected status error", error);
            }
        },
        async serviceDelay() {
            header("service request → delay (leave pending for untrust)");
            try {
                const result = await P.service.request({ op: "delay", ms: 8_000 });
                print("delay resolved: " + JSON.stringify(result));
            } catch (error) {
                printServiceError("expected delay lifecycle rejection", error);
            }
            await refreshServiceStatus().catch((statusError) => printServiceError("status error", statusError));
        },
        async serviceCrash() {
            header("service request → crash");
            try {
                await P.service.request({ op: "crash" });
                print("✗ unexpectedly resolved");
            } catch (error) {
                printServiceError("expected crash rejection", error);
            }
            await refreshServiceStatus().catch((statusError) => printServiceError("status error", statusError));
        },
        async serviceHangHandshake() {
            header("service request → arm one-shot handshake hang");
            try {
                const result = await P.service.request({ op: "arm-handshake-hang" });
                print("armed and acknowledged: " + JSON.stringify(result));
                print("The next service import consumes the flag, skips ready, and is killed at the handshake deadline.");
            } catch (error) {
                printServiceError("expected handshake-arm lifecycle error", error);
            }
            await refreshServiceStatus().catch((statusError) => printServiceError("status error", statusError));
        },

        async openStreamHost() {
            header("open stream-host fixture");
            const boardRoot = await P.call("page.editor.boardRoot");
            if (typeof boardRoot !== "string" || !boardRoot) {
                throw new Error("The demo board root is unavailable.");
            }
            P.openRawLink(`${boardRoot}/stream-fixture.stream-demo`);
            print("opened stream-fixture.stream-demo; run the Range probe on the new page.");
        },
        async probeStream() {
            header("persephone.host.streamUrl → Range");
            const url = await P.host.streamUrl();
            const response = await fetch(url, { headers: { Range: "bytes=0-31" } });
            const bytes = new Uint8Array(await response.arrayBuffer());
            const contentRange = response.headers.get("Content-Range") ?? "(missing)";
            const result = {
                url,
                status: response.status,
                contentRange,
                bytes: bytes.byteLength,
                text: dec.decode(bytes),
            };
            document.getElementById("stream-status").textContent =
                `${response.status} · ${contentRange} · ${bytes.byteLength} bytes`;
            document.getElementById("stream-readout").textContent = JSON.stringify(result, null, 2);
            print(JSON.stringify(result, null, 2));
        },
        async openContent() {
            header("persephone.content.open → Range");
            const resource = await P.content.open("mem://demo");
            const response = await fetch(resource.url, { headers: { Range: "bytes=0-7" } });
            const bytes = new Uint8Array(await response.arrayBuffer());
            const result = {
                url: resource.url,
                size: resource.size,
                contentType: resource.contentType,
                status: response.status,
                contentRange: response.headers.get("Content-Range") ?? "(missing)",
                text: dec.decode(bytes),
            };
            document.getElementById("stream-status").textContent =
                `${response.status} · ${result.contentRange} · content.open()`;
            document.getElementById("stream-readout").textContent = JSON.stringify(result, null, 2);
            print(JSON.stringify(result, null, 2));
        },
        async openTree() {
            header("persephone.openTree → demo/mem");
            await P.openTree({ type: "demo/mem", config: {}, rootPath: "/", title: "Demo service tree" });
            print("opened the demo/mem provider in Explorer");
        },
        async refreshTree() {
            header("persephone.refreshTree → demo/mem");
            const refreshed = await P.refreshTree({ type: "demo/mem", config: {}, rootPath: "/" });
            print(`refresh attempted for ${refreshed} matching Explorer page(s)`);
        },

        // --- integration tier ----------------------------------------------
        async notify() {
            header("notify");
            P.notify("Hello from the Demo board 👋", "success");
            print("sent a 'success' toast — check the app's alert bar.");
        },
        async openRawLink() {
            header("openRawLink");
            try {
                await P.openRawLink("https://github.com/andriy-viyatyk/persephone");
                print("Persephone opened the GitHub repo.");
            } catch (error) {
                print("openRawLink failed: " + error.message);
            }
        },
        async openFileDialog() {
            header("openFileDialog");
            const paths = await P.openFileDialog({ title: "Pick a file (board demo)" });
            print("selected: " + JSON.stringify(paths));
        },
        async saveFileDialog() {
            header("saveFileDialog");
            const path = await P.saveFileDialog({ title: "Save as (board demo)", defaultPath: "board-demo.txt" });
            print("save path: " + JSON.stringify(path));
        },
        async openFolderDialog() {
            header("openFolderDialog");
            const paths = await P.openFolderDialog({ title: "Pick a folder (board demo)" });
            print("selected: " + JSON.stringify(paths));
        },

        // --- page-scoped AiVision ------------------------------------------
        async callHostPage() {
            header("persephone.call → hosting page");
            const title = await P.call("page.title");
            const editor = await P.call("page.editor");
            print(JSON.stringify({
                title,
                editor: editor && typeof editor === "object"
                    ? { id: editor.id ?? null, name: editor.name ?? null }
                    : null,
            }, null, 2));
            print("main.* and windows[i].* are MCP-only paths.");
        },
        async describeHostPage() {
            header("persephone.call → $describe");
            const descriptor = await P.call("page.editor.$describe");
            print(JSON.stringify({
                path: descriptor.path,
                kind: descriptor.kind,
                summary: descriptor.summary,
                members: descriptor.members,
                children: descriptor.children,
            }, null, 2));
            print("$describe returns structured descriptor data; $help returns prose.");
        },

        // --- theme (introspection) -----------------------------------------
        showTheme() {
            header("persephone.theme");
            print(JSON.stringify(P.theme, null, 2));
        },
        showTokens() {
            header("persephone.tokens");
            print(JSON.stringify(P.tokens, null, 2));
        },
        readCss() {
            header("read --p-* live from the DOM (getComputedStyle)");
            const cs = getComputedStyle(document.documentElement);
            for (const name of ["--p-bg", "--p-text", "--p-accent", "--p-border", "--p-space-md", "--p-radius-md", "--p-font-base"]) {
                print(`${name} = ${cs.getPropertyValue(name).trim()}`);
            }
        },
    };

    document.querySelectorAll("button[data-test]").forEach((btn) => {
        btn.addEventListener("click", async () => {
            const name = btn.getAttribute("data-test");
            try {
                await tests[name]();
            } catch (e) {
                print("❌ error: " + serviceErrorText(e));
            }
        });
    });

    // External links must open in Persephone, not navigate the board iframe away.
    document.querySelectorAll("[data-link]").forEach((a) => {
        a.addEventListener("click", (e) => {
            e.preventDefault();
            P.openRawLink(a.getAttribute("data-link"));
        });
    });

    // ── Overview: runtime environment checks ───────────────────────────
    function runChecks() {
        const host = document.getElementById("checks");
        const add = (label, ok, detail) => {
            const li = document.createElement("li");
            li.textContent = `${ok ? "✅" : "❌"} ${label}${detail ? " — " + detail : ""}`;
            host.appendChild(li);
        };
        add("external app.js + style.css loaded over board://", true);
        add("inline <script> ran (CSP unsafe-inline)", !!window.__inlineRan);
        add("persephone bridge injected", !!(P && P.version), "version=" + (P && P.version));
        add("isolation: window.require is undefined", typeof window.require === "undefined");
        add("isolation: window.process is undefined", typeof window.process === "undefined");
        add("isolation: window.ipcRenderer is undefined", typeof window.ipcRenderer === "undefined");
        const pbg = getComputedStyle(document.documentElement).getPropertyValue("--p-bg").trim();
        add("theme applied (--p-bg present)", !!pbg, "--p-bg=" + pbg);
        // Remote fetch must be refused by CSP (connect-src 'self').
        fetch("https://example.com")
            .then(() => add("remote fetch blocked by CSP", false, "fetch SUCCEEDED (unexpected!)"))
            .catch((err) => add("remote fetch blocked by CSP", true, String(err)));
    }

    // ── Theming: swatches + metric ladders + live onThemeChange ─────────
    function buildSwatches() {
        const host = document.getElementById("swatches");
        host.innerHTML = "";
        // Drive the list from the contract itself, so it tracks the real palette.
        for (const name of Object.keys(P.theme.vars)) {
            const sw = document.createElement("div");
            sw.className = "swatch";
            // The box background is `var(--p-name)` → it restyles LIVE on theme switch
            // with no JS; only the printed value label needs refreshing.
            sw.innerHTML =
                `<div class="sw-box" style="background: var(${name})"></div>` +
                `<div class="sw-label">${name}<br><span class="sw-val" data-var="${name}"></span></div>`;
            host.appendChild(sw);
        }
    }

    function buildMetrics() {
        const host = document.getElementById("metrics");
        const radii = ["--p-radius-xs", "--p-radius-sm", "--p-radius-md", "--p-radius-lg", "--p-radius-xl", "--p-radius-full"];
        const fonts = ["--p-font-xs", "--p-font-sm", "--p-font-md", "--p-font-base", "--p-font-lg", "--p-font-xl", "--p-font-xxl"];
        const spaces = ["--p-space-sm", "--p-space-md", "--p-space-lg", "--p-space-xl", "--p-space-xxl", "--p-space-xxxl"];

        const radiusChips = radii
            .map((r) => `<div class="chip" style="border-radius: var(${r})">${r.replace("--p-radius-", "")}</div>`)
            .join("");
        const fontLadder = fonts
            .map((f) => `<div style="font-size: var(${f})">${f.replace("--p-font-", "font ")} — The quick brown fox</div>`)
            .join("");
        // Each row: a label (token name + its static value from persephone.tokens)
        // and a bar indented from the left by that spacing token — so the staircase
        // of bar starts visualizes the scale, now legibly labeled.
        const spaceRows = spaces
            .map((s) => {
                const label = s.replace("--p-space-", "space ");
                const value = P.tokens[s] || "";
                return (
                    `<div class="space-row">` +
                        `<span class="metric-label">${label} — ${value}</span>` +
                        `<div class="space-track" style="padding-left: var(${s})"><div class="bar"></div></div>` +
                    `</div>`
                );
            })
            .join("");

        host.innerHTML =
            `<div class="chips">${radiusChips}</div>` +
            `<div style="margin-top: var(--p-space-lg, 12px)">${fontLadder}</div>` +
            `<div style="margin-top: var(--p-space-lg, 12px)">${spaceRows}</div>`;
    }

    function refreshSwatchValues() {
        const cs = getComputedStyle(document.documentElement);
        document.querySelectorAll(".sw-val[data-var]").forEach((el) => {
            el.textContent = cs.getPropertyValue(el.getAttribute("data-var")).trim();
        });
    }

    // Build the structure synchronously (driven by persephone.theme.vars, the JS
    // mirror, which is populated at preload time).
    buildSwatches();
    buildMetrics();

    // ── Secondary views & shared state (persephone.state.*) ─────────────
    // Main-view wiring: declare the shared state (authoritative init, from the main view),
    // then drive it from the "Secondary Views" tab controls. onChange is the source of truth —
    // a write round-trips through Persephone back to every frame, so render from it.
    function wireSharedState() {
        // Opt-in persistence: only `counter` + `message` are saved to the page and restored
        // on app restart / board Reload. init is fill-missing (restored values win).
        P.state.init({ counter: 0, message: "" }, { restorableKeys: ["counter", "message"] });

        const inc = document.getElementById("ss-inc");
        const msg = document.getElementById("ss-message");
        const readout = document.getElementById("ss-readout");

        inc.addEventListener("click", async () => {
            const s = await P.state.get();
            P.state.merge({ counter: (s.counter || 0) + 1 });
        });
        msg.addEventListener("input", () => P.state.merge({ message: msg.value }));

        P.state.onChange((s) => {
            readout.textContent = "shared state: " + JSON.stringify(s);
            // Reflect an external change without stealing the caret while the user types here.
            if (document.activeElement !== msg && typeof s.message === "string") msg.value = s.message;
        });
    }

    // Secondary-frame renderer: builds a compact shared-state UI into #secondary-root when this
    // file is loaded as the "shared-state" sidebar view. Shares state with the main view + the
    // "Notes" panel; does NOT call state.init (the main view owns the authoritative defaults).
    function renderSharedStateFrame(role) {
        const root = document.getElementById("secondary-root");
        root.innerHTML =
            `<div class="ss-frame">` +
            `<h3>Shared State</h3>` +
            `<p class="muted">The <code>${role}</code> secondary view — served from ` +
            `<code>index.html</code>, told apart by <code>persephone.view</code>. It shares ` +
            `state with the main view and the Notes panel.</p>` +
            `<button class="p-btn primary" id="ss-frame-inc">counter ＋</button>` +
            `<pre id="ss-frame-readout" class="ss-readout">shared state: …</pre>` +
            `</div>`;
        const readout = document.getElementById("ss-frame-readout");
        document.getElementById("ss-frame-inc").addEventListener("click", async () => {
            const s = await P.state.get();
            P.state.merge({ counter: (s.counter || 0) + 1 });
        });
        P.state.onChange((s) => { readout.textContent = "shared state: " + JSON.stringify(s); });
    }

    let fireCount = 0;
    function start() {
        wireSharedState();
        // runChecks() and the onThemeChange initial fire read the LIVE computed
        // --p-* values off <html>. This script runs mid-parse, but the preload
        // applies those vars on DOMContentLoaded — so read only once the DOM is
        // ready, or the check races ahead of the theme and reports a false miss.
        runChecks();
        // onThemeChange fires once immediately with the current palette, then on every switch.
        P.onThemeChange((theme) => {
            fireCount += 1;
            const status = document.getElementById("theme-status");
            status.textContent =
                `onThemeChange fired ${fireCount}× — current: id="${theme.id}", isDark=${theme.isDark}, ` +
                `${Object.keys(theme.vars).length} color vars`;
            // CSS vars are applied by now; refresh the printed value labels.
            refreshSwatchValues();
        });
    }

    if (document.readyState === "loading") {
        window.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
        start();
    }
})();

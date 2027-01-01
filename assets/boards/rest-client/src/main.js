import { RestClientModel } from "./rest-client-model.js";
import { RequestTreeModel } from "./request-tree-model.js";
import { createErrorPage } from "./views/error-page.js";
import { createRequestPane } from "./views/request-pane.js";
import { createResponseViewer } from "./views/response-viewer.js";
import { createRequestTree } from "./views/request-tree.js";
import { createPaneSplitter } from "./components/pane-splitter.js";
import { createAiVisionModel, elements } from "./ai-vision-model.js";
import { element } from "./dom.js";
import { t, translateKit } from "./i18n.js";
import { startClearButtons, startTooltips } from "../lib/ui-kit/core.js";

translateKit();
startTooltips();
startClearButtons();

/** Of the height of the page. */
const RESPONSE_SIZE = "44%";

const root = document.querySelector("#app");
const isMain = persephone.view === "main";
// The main frame owns the document; the Requests view draws what it is given and sends commands.
const model = isMain ? new RestClientModel(persephone) : new RequestTreeModel(persephone);
const processedIntentIds = new Set();
let disposed = false;

const send = async id => {
    try { await model.sendRequest(() => disposed, id); }
    catch (error) { persephone.notify(error?.message || t("errors.send"), "warning"); }
};

/** The request above the response. Built once; `update` shows the model's current state. */
function createMainViews() {
    root.classList.add("pk-page");
    const failure = createErrorPage({ details: true });
    const board = element("div", "board");
    const request = createRequestPane(model, { onSend: send, onCancel: () => model.cancelRequest() });
    const response = createResponseViewer(model);
    const splitter = createPaneSplitter({
        name: "rest-detail-splitter", label: t("accessibility.resizeRequestResponse"), resizes: "after",
        size: RESPONSE_SIZE, min: 84, minOther: 250,
        onChange: responseSize => model.saveViewState({ responseSize }),
    });
    board.append(request.element, splitter.element, response.element);
    board.hidden = true;
    root.append(failure.element, board);
    for (const header of [request.header, response.header]) splitter.toggleBy(header);
    let restored = false;
    return {
        update() {
            if (!restored) {
                splitter.restore(model.viewState.responseSize);
                request.restore(model.viewState);
                restored = true;
            }
            failure.update(model.error);
            board.hidden = Boolean(model.error); // hidden, not destroyed
            if (model.error) return;
            request.update();
            response.update();
        },
        dispose() {
            request.dispose();
            response.dispose();
            splitter.dispose();
        },
    };
}

/** The request tree of the Requests view. */
function createPanelViews() {
    const failure = createErrorPage({ details: false });
    const tree = createRequestTree(model);
    tree.element.hidden = true;
    root.append(failure.element, tree.element);
    return {
        update() {
            failure.update(model.error);
            tree.element.hidden = Boolean(model.error) || !model.loaded;
            if (!tree.element.hidden) tree.update();
        },
        dispose: tree.dispose,
    };
}

const views = isMain ? createMainViews() : createPanelViews();
model.subscribe(() => views.update());
window.addEventListener("pagehide", () => {
    disposed = true;
    if (isMain) model.cancelRequest();
    views.dispose();
    if (isMain) model.dispose();
}, { once: true });

await model.load();
if (isMain) persephone.aiVision.expose(createAiVisionModel(model));
// Each frame answers `elements`/`highlight` for its own view from its own registry; only main exposes the model.
else persephone.aiVision.createElements(elements);

if (isMain) {
    const handleIntent = async (intent) => {
        if (!intent || processedIntentIds.has(intent.requestId)) return;
        processedIntentIds.add(intent.requestId);
        try {
            await model.openRequestIntent(intent);
            intent.resolve();
        } catch (error) {
            intent.reject(error);
        }
    };

    const unsubscribeIntent = persephone.intent.onRequest((intent) => {
        void handleIntent(intent);
    });
    const initialIntent = persephone.intent.get();
    if (initialIntent) void handleIntent(initialIntent);
    window.addEventListener("pagehide", unsubscribeIntent, { once: true });
}

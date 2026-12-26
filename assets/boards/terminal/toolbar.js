import { P, report, run, state, t } from "./board-context.js";
import { fontSizeControl, setToolbarFontSize } from "./settings.js";

// The board has no chrome of its own: its controls and binding label live in Persephone's page toolbar.
let restartShown = false;

function controls() {
  return [
    ...(restartShown ? [{ id: "restart", type: "button", label: t("action.restart") }] : []),
    { id: "search", type: "button", title: t("action.search"), icon: { name: "search" } },
    fontSizeControl(),
  ];
}

function declare() {
  try {
    P.toolbar.set(controls());
    state.toolbarReady = true;
  } catch (error) {
    report(t("error.toolbarUpdate", { detail: error.message }), "error");
  }
}

export function declareToolbar() {
  declare();
  P.toolbar.onAction(({ id, value }) => {
    if (id === "font-size") void setToolbarFontSize(value);
    else if (id === "search") run("openSearch");
    else if (id === "restart") run("restartSelected");
  });
}

/** Restart is offered only while the visible tab has ended; `set()` is the only way to add or drop a control. */
export function showRestart(visible) {
  if (visible === restartShown) return;
  restartShown = visible;
  if (state.toolbarReady) declare();
}

/** The toolbar's middle slot names the page's target: "Local", or "<connection> · <provider>". */
export function setBindingText(text) {
  try {
    P.toolbar.setText(text);
  } catch (error) {
    report(t("error.toolbarUpdate", { detail: error.message }), "error");
  }
}

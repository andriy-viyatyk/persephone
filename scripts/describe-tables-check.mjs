// Describe-table drift check (run by `npm run lint`, also `npm run describe-tables:check`).
// AST-only (no ts.Program): compares the AiVision describe tables with the facade classes, the namespace
// interfaces in the `.d.ts` files, the call-policy table, and the browser member tiers (US-2356). The shared
// automation members are not class members of BrowserEditorFacade/BoardEditorFacade (applyAutomationMethods adds them)
// nor members of IWindowScreen (it extends Omit<IAutomationMethods, ...>): both are read from their one declaration
// (US-2365). The page nodes are compared the same way, `elements` / `highlight` come from a base class on both sides, and a
// name that only `provide` serves needs a reason here (US-2627). Every visible row is also in the class's `.d.ts` interface. A method
// with an options parameter has an entry in the option-name table of the `call` warning (US-2660). Over every member table of
// src/: a type name of a signature is explained, and every option name is printed (US-2670, lib/describe-row-text.mjs).
// See doc/standards/ai-vision-descriptors.md.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { createRowTextRules } from "./lib/describe-row-text.mjs";

const ROOT = process.cwd();
const API_WRAPPER = "src/renderer/scripting/api-wrapper";
const NAMESPACES = "src/renderer/scripting/ai-vision/namespaces";
const TYPES = "src/renderer/api/types";

// The shared automation member list and its `.d.ts` base (US-2365).
const AUTOMATION_METHODS_FILE = "src/renderer/automation/automation-methods.ts";
const AUTOMATION_TYPES = `${TYPES}/automation.d.ts`;
const AUTOMATION_INTERFACE = "IAutomationMethods";
const AUTOMATION_NAMES_CONST = "AUTOMATION_METHOD_NAMES";
const AUTOMATION_DESCRIPTOR_FILE = "src/renderer/scripting/ai-vision/browser-automation-members.ts";
const AUTOMATION_DESCRIPTOR_CONST = "BROWSER_AUTOMATION_MEMBERS";

// The facade list is read from these files: every `new XFacade(...)` with a relative import is a registered facade.
const REGISTRY_FILES = [`${API_WRAPPER}/register-editor-facades.ts`, `${API_WRAPPER}/editor-facade-registry.ts`];
const MIN_REGISTERED_FACADES = 20;

// Script halves of the browser sub-facades: every class with an `aiVision` getter in this folder is checked.
const SUB_FACADE_DIR = `${API_WRAPPER}/browser`;
const MIN_SUB_FACADES = 3;

// A class that extends one of these gets its public members, and the two element rows its descriptor adds.
const ELEMENT_BASES = {
    ElementEditorFacade: `${API_WRAPPER}/ElementEditorFacade.ts`,
    PageElementNode: "src/renderer/scripting/ai-vision/element-highlights.ts",
};
const ELEMENT_ROWS = [["elements", "property"], ["highlight", "method"]];

// Page nodes (not editor facades): the class, and the member tables that describe it. `base` is a class whose public
// members it inherits.
const AI_VISION = "src/renderer/scripting/ai-vision";
const PANELS = `${AI_VISION}/panels`;
const PANEL_NODE = { className: "PagePanelNode", file: `${PANELS}/page-panel-node.ts` };
const PANEL_COMMON = [PANEL_NODE.file, "PANEL_COMMON_MEMBERS"];
const panelClass = (className, name, table) => ({ className, file: `${PANELS}/${name}-panel-node.ts`, base: PANEL_NODE, tables: [PANEL_COMMON, [`${PANELS}/${name}-panel-node.ts`, table]] });
const PAGE_NODE_CLASSES = [
    { className: "PageWrapper", file: `${API_WRAPPER}/PageWrapper.ts`, declared: { interface: "IPage", types: `${TYPES}/page.d.ts` }, tables: [[`${API_WRAPPER}/PageWrapper.ts`, "PAGE_MEMBERS"]] },
    { className: "PageCollectionWrapper", file: `${API_WRAPPER}/PageCollectionWrapper.ts`, declared: { interface: "IPageCollection", types: `${TYPES}/pages.d.ts` }, tables: [[`${API_WRAPPER}/PageCollectionWrapper.ts`, "PAGES_MEMBERS"]] },
    { className: "PageTabNode", file: `${AI_VISION}/page-tab.ts`, tables: [[`${AI_VISION}/page-tab.ts`, "TAB_MEMBERS"]] },
    { className: "CompareModeNode", file: `${AI_VISION}/page-compare.ts`, tables: [[`${AI_VISION}/page-compare.ts`, "COMPARE_MEMBERS"]] },
    { className: "PageEditorSwitchesNode", file: `${AI_VISION}/page-editor-switches.ts`, tables: [[`${AI_VISION}/page-editor-switches.ts`, "SWITCH_MEMBERS"]] },
    { className: "PageHistoryNode", file: `${AI_VISION}/page-history.ts`, tables: [[`${AI_VISION}/page-history.ts`, "HISTORY_MEMBERS"]] },
    { className: "PagePanelsNode", file: `${AI_VISION}/page-panels.ts`, tables: [[`${AI_VISION}/page-panels.ts`, "PAGE_PANELS_MEMBERS"], [`${AI_VISION}/page-panels.ts`, "PANEL_NODE_MEMBERS"]] },
    { ...PANEL_NODE, tables: [PANEL_COMMON] },
    panelClass("ExplorerPanelNode", "explorer", "EXPLORER_PANEL_MEMBERS"),
    panelClass("SearchPanelNode", "search", "SEARCH_PANEL_MEMBERS"),
    panelClass("BoardsPanelNode", "boards", "BOARDS_PANEL_MEMBERS"),
    panelClass("GitPanelNode", "git", "GIT_PANEL_MEMBERS"),
];

// Folders whose `provide` blocks are checked; dialogs and menus describe the agent's own surfaces.
const PROVIDE_DIRS = [API_WRAPPER, AI_VISION];
const PROVIDE_SKIPPED = [`${AI_VISION}/dialogs/`, `${AI_VISION}/menus/`];

// Classes whose hidden rows are served by an alias provider function instead of class methods.
const ALIAS_PROVIDERS = [
    { file: "src/renderer/scripting/ai-vision/browser-playwright-aliases.ts", fn: "provideBrowserPlaywrightAlias", host: "BrowserEditorFacade",
        reason: "hidden Playwright names for agents; scripts use the documented names" },
];

// Namespace descriptor <-> `.d.ts` interface pairs. To cover another namespace, add one line here together with
// its descriptor (`{ const: "NAME" }` for a member array constant, `{ fn: "describeX" }` for the first `members:`
// inside an exported function). `host` marks the pair as a call-policy host, `path` is where the call tree has it.
const NAMESPACE_PAIRS = [
    { interface: "IBoards", path: "boards", types: `${TYPES}/boards.d.ts`, file: `${NAMESPACES}/boards.ts`, members: { const: "BOARDS_MEMBERS" } },
    { interface: "IFileSystem", path: "fs", types: `${TYPES}/fs.d.ts`, file: `${NAMESPACES}/fs.ts`, members: { const: "FILE_SYSTEM_MEMBERS" } },
    { interface: "IShell", path: "shell", types: `${TYPES}/shell.d.ts`, file: `${NAMESPACES}/shell.ts`, members: { const: "SHELL_MEMBERS" } },
    { interface: "IVersionService", path: "shell.version", types: `${TYPES}/shell.d.ts`, file: `${NAMESPACES}/shell.ts`, members: { const: "VERSION_SERVICE_MEMBERS" } },
    { interface: "IEncryptionService", path: "shell.encryption", types: `${TYPES}/shell.d.ts`, file: `${NAMESPACES}/shell.ts`, members: { const: "ENCRYPTION_SERVICE_MEMBERS" } },
    { interface: "IWindow", path: "window", types: `${TYPES}/window.d.ts`, file: `${NAMESPACES}/window.ts`, members: { const: "WINDOW_MEMBERS" } },
    { interface: "IWindowScreen", path: "window.screen", types: `${TYPES}/window.d.ts`, file: `${NAMESPACES}/window-screen.ts`, members: { fn: "describeWindowScreen" }, host: "screen" },
    { interface: "IWindowRecording", path: "window.screen.recording", types: `${TYPES}/window.d.ts`, file: `${NAMESPACES}/window-screen.ts`, members: { fn: "describeWindowRecording" } },
    { interface: "IMenuBar", path: "window.menuBar", types: `${TYPES}/window.d.ts`, file: `${NAMESPACES}/menu-bar.ts`, members: { fn: "describeMenuBar" } },
    { interface: "IMenuFolders", path: "menuFolders", types: `${TYPES}/menu-folders.d.ts`, file: `${NAMESPACES}/menu-folders.ts`, members: { fn: "describeMenuFolders" } },
    { interface: "IBoardVars", path: "boardVars", types: `${TYPES}/board-vars.d.ts`, file: `${NAMESPACES}/board-vars.ts`, members: { fn: "describeBoardVars" } },
    { interface: "IDownloads", path: "downloads", types: `${TYPES}/downloads.d.ts`, file: `${NAMESPACES}/downloads.ts`, members: { fn: "describeDownloads" } },
    { interface: "IEditorRegistry", path: "editors", types: `${TYPES}/editors.d.ts`, file: `${NAMESPACES}/editors.ts`, members: { fn: "describeEditorRegistry" } },
    { interface: "ILanguages", path: "languages", types: `${TYPES}/languages.d.ts`, file: `${NAMESPACES}/languages.ts`, members: { fn: "describeLanguages" } },
    { interface: "IRecentFiles", path: "recent", types: `${TYPES}/recent.d.ts`, file: `${NAMESPACES}/recent.ts`, members: { fn: "describeRecentFiles" } },
    { interface: "IThemes", path: "themes", types: `${TYPES}/themes.d.ts`, file: `${NAMESPACES}/themes.ts`, members: { fn: "describeThemes" } },
    { interface: "ISiteExtensions", path: "siteExtensions", types: `${TYPES}/site-extensions.d.ts`, file: `${NAMESPACES}/site-extensions.ts`, members: { fn: "describeSiteExtensions" } },
    { interface: "IProc", path: "proc", types: `${TYPES}/proc.d.ts`, file: `${NAMESPACES}/proc.ts`, members: { fn: "describeProcess" } },
    { interface: "IUserInterface", path: "ui", types: `${TYPES}/ui.d.ts`, file: `${NAMESPACES}/ui.ts`, members: { fn: "describeUserInterface" } },
    { interface: "IAlerts", path: "ui.alerts", types: `${TYPES}/ui.d.ts`, file: `${NAMESPACES}/ui-alerts.ts`, members: { const: "ALERTS_MEMBERS" } },
    { interface: "ISettings", path: "settings", types: `${TYPES}/settings.d.ts`, file: `${NAMESPACES}/settings.ts`, members: { const: "SETTINGS_MEMBERS" } },
    { interface: "ICapabilities", path: "capabilities", types: `${TYPES}/capabilities.d.ts`, file: `${NAMESPACES}/capabilities.ts`, members: { const: "CAPABILITIES_MEMBERS" } },
    { interface: "ITools", path: "tools", types: `${TYPES}/tools.d.ts`, file: `${NAMESPACES}/tools.ts`, members: { const: "TOOLS_MEMBERS" } },
    { interface: "IToolsets", path: "tools.toolsets", types: `${TYPES}/tools.d.ts`, file: `${NAMESPACES}/tools.ts`, members: { const: "TOOLSETS_MEMBERS" } },
];

// Files in the namespaces folder that no pair names, each with its reason (US-2409). Every other file must be named by
// a pair, so a new namespace is either checked or decided here; a stale entry fails.
const NAMESPACE_FILES_WITHOUT_INTERFACE = {
    "index.ts": "registration only (registerAiVision / registerAiVisionFor); no descriptor rows",
    "events.ts": "agent-only event log (recent / since / count / wait); the script's app.events channels are a different surface",
    "clipboard.ts": "agent-only clipboard history node; no script API, so no .d.ts interface",
    "ui-elements.ts": "element declarations for ui.elements; ai-vision generates their members",
    "ui-guide.ts": "agent-only walkthrough node behind ui.guide (see the IUserInterface.guide allow-list entry)",
    "catalog.ts": "shared child descriptor registered for OnDemandCatalog; its typed properties are checked on the tools and siteExtensions roots",
};

// Call-policy table (US-2325 / US-2326): every key must be carried by a descriptor row on its host(s), and every
// row takes `wait` / `sensitive` only through the helper call with the table key.
const CALL_POLICY_MODULE = "src/shared/ai-vision-call-policy.ts";
const CALL_POLICY_TABLE = "CALL_MEMBER_POLICY";
const POLICY_HELPERS = { wait: "callWaitPolicy", sensitive: "callSensitivePolicy" };
// Host name in the table -> owner whose collected rows carry the member.
const POLICY_HOST_OWNERS = { browser: "BrowserEditorFacade", board: "BoardEditorFacade", screen: "IWindowScreen" };
// `<sub>.<member>` keys: the sub-facade class whose rows must carry `<member>` (reached through the browser host).
const SUBHOST_CLASSES = { storage: "BrowserStorageFacade", clipboard: "BrowserClipboardFacade" };

// Option-name table (US-2660): the `call` warning for an unknown option name. Table constant -> the paths its keys are under.
const CALL_OPTIONS_MODULE = `${AI_VISION}/call-options.ts`;
const OPTION_TABLES = { AUTOMATION_OPTIONS: ["editor.", "window.screen."], EDITOR_OPTIONS: ["editor."], SCREEN_OPTIONS: ["window.screen."], ROOT_OPTIONS: [""] };
const ALIAS_OPTIONS_CONST = "ALIAS_OPTIONS";
// A parameter carries options when it has one of these names, or its type is an object literal or an `…Options` / `…Filter`.
const OPTION_PARAMETER_NAMES = /^(options|opts|filter|timing)$/;
const OPTION_TYPE_NAMES = /(Options|Filter)$/;
// Object parameters that are not options, as `"<call path>.<parameter>": "reason"`. A stale entry fails.
const NOT_OPTION_PARAMETERS = {
    "editor.clickAt.position": "required coordinates; a wrong key is the method's own error",
    "window.screen.clickAt.position": "required coordinates; a wrong key is the method's own error",
    "editor.dragTo.points": "required coordinates; a wrong key is the method's own error",
    "window.screen.dragTo.points": "required coordinates; a wrong key is the method's own error",
};
// Entries with no `.d.ts` method, so their names are typed by hand.
const HAND_TYPED_OPTIONS = {
    "script.result": "ScriptNode (ai-vision/root.ts) is not on the script API",
    "ui.guide.step": "GuideNode is agent-only",
};
// Rows of members whose descriptor no facade, page node or namespace pair above collects.
const OPTION_ROW_TABLES = [
    { path: "tools.catalog.", file: `${NAMESPACES}/catalog.ts`, const: "TOOLSET_CATALOG_MEMBERS" },
    { path: "siteExtensions.catalog.", file: `${NAMESPACES}/catalog.ts`, const: "SITE_EXTENSION_CATALOG_MEMBERS" },
    { path: "script.", file: `${AI_VISION}/root.ts`, const: "SCRIPT_MEMBERS" },
    { path: "ui.guide.", file: `${NAMESPACES}/ui-guide.ts`, const: "GUIDE_MEMBERS" },
];
const PAGE_NODE_PATHS = {
    PageWrapper: "page.", PageCollectionWrapper: "pages.", PageTabNode: "page.tab.", CompareModeNode: "pages.compare.",
    PageEditorSwitchesNode: "page.editorSwitches.", PageHistoryNode: "page.history.", PagePanelsNode: "page.panels.",
    PagePanelNode: "page.panels.", ExplorerPanelNode: "page.panels.explorer.", SearchPanelNode: "page.panels.search.",
    BoardsPanelNode: "page.panels.boards.", GitPanelNode: "page.panels.git.",
};

const MEMBER_ALLOWLIST = {
    // Add intentional omissions as `"Owner.member": "one-line reason"` entries. A stale entry fails the check.
    "PageWrapper.listAddress": "host fact for listings (host and path of a readable browser page)",
    "PageWrapper.toJSON": "how a page prints as a script result",
    "BrowserClipboardFacade.clearClipboardForTestRun": "reached only through the hidden BrowserEditorFacade.clearClipboardForTestRun row; not an agent member of clipboard",
    "BrowserEditorFacade.releaseFromTestRun": "tier open, ungated on purpose: runner cleanup must always work; nothing to undo on a user-opened private page",
    "IBoards.assetsBaseUrl": "descriptor-provided constant (provide in namespaces/boards.ts); not on the runtime IBoards object",
    "IBoards.manifestUrl": "descriptor-provided constant (provide in namespaces/boards.ts); not on the runtime IBoards object",
    "IDownloads.init": "internal bootstrap method (app.ts starts the service); typed in downloads.d.ts but not an agent member",
    "IUserInterface.guide": "agent-only walkthrough node (provide in namespaces/ui.ts returns ui-guide.ts); not on the script IUserInterface",
    "ICapabilities.get": "script lookup; an agent reaches a capability as capabilities[\"<id>\"] (index children)",
    "ICapabilities.providers": "script lookup; an agent pins one with capabilities[\"<id>\"].providers",
    "ICapabilities.invoke": "script call; an agent calls capabilities[\"<id>\"].<method>(...)",
    "ISettings.browserProfiles": "agent-only row (provide in namespaces/settings.ts reads browser-profiles); not on the script ISettings",
    "ISettings.defaultBrowserProfile": "agent-only row (provide in namespaces/settings.ts reads browser-default-profile); not on the script ISettings",
    "ISettings.sections": "agent-only row (provide in namespaces/settings.ts serves the Settings page catalog); not on the script ISettings",
    "ISettings.set": "guarded override of a real method: an agent cannot turn off its own connection",
    "IUserInterface.alerts": "also a real member; provide hands the agent its describable node",
    "IUserInterface.elements": "agent-only element rows (createElements in namespaces/ui.ts); scripts have app.ui.highlightElement",
    "IUserInterface.highlight": "agent-only element rows (createElements in namespaces/ui.ts); scripts have app.ui.highlightElement",
    "ISettings.elements": "agent-only element rows (createElements in namespaces/settings.ts); not on the script ISettings",
    "ISettings.highlight": "agent-only element rows (createElements in namespaces/settings.ts); not on the script ISettings",
    "PagePanelNode.close": "every panel object has it; a generic panel's rows leave it out, the four kinds describe it",
    "IMenuBar.elements": "agent-only element rows (createElements in namespaces/menu-bar.ts); not on the script IMenuBar",
    "IMenuBar.highlight": "agent-only element rows (createElements in namespaces/menu-bar.ts); not on the script IMenuBar",
    "IWindowScreen.recording": "also a real member; provide hands the agent its describable node",
    "BoardEditorFacade.app": "agent only: a remote model of the board's frame, not a typed JavaScript object",
    "BrowserEditorFacade.app": "agent only: a remote model of the web page, not a typed JavaScript object",
    "PageWrapper.sessionRefused": "host fact for listings (title and editor of a session-only page stay hidden)",
    "PageWrapper.hasEditor": "host fact for listings",
    "PageWrapper.ready": "script-only promise: the page finished restoring",
    "PageCollectionWrapper.sourceRequest": "host fact: what this caller's opens ask for",
    "PageCollectionWrapper.withCallContext": "host plumbing of the call tree",
    "PagePanelsNode.children": "descriptor listing, not a member",
    "PagePanelsNode.index": "descriptor lookup: panels[\"<id>\"]",
    "PagePanelsNode.clipboard": "script getter of panels[\"clipboard\"]; an agent reads it by index, as the help says",
    "PagePanelsNode.link-category": "script getter of panels[\"link-category\"]; an agent reads it by index, as the help says",
    "PagePanelsNode.link-tags": "script getter of panels[\"link-tags\"]; an agent reads it by index, as the help says",
    "PagePanelsNode.link-hostnames": "script getter of panels[\"link-hostnames\"]; an agent reads it by index, as the help says",
    "PagePanelsNode.mneme-tree": "script getter of panels[\"mneme-tree\"]; an agent reads it by index, as the help says",
};

const diagnostics = [];
const usedAllowEntries = new Set();
const sourceCache = new Map();
const rowsByOwner = new Map();
const validatedPolicyRows = new Map();

function normalize(file) {
    return file.split(sep).join("/");
}

function source(file) {
    const key = normalize(file);
    if (!sourceCache.has(key)) {
        const text = readFileSync(resolve(ROOT, key), "utf8");
        sourceCache.set(key, ts.createSourceFile(key, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS));
    }
    return sourceCache.get(key);
}

function propertyName(node) {
    if (!node) return undefined;
    if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text;
    return undefined;
}

function property(node, name) {
    if (!node || !ts.isObjectLiteralExpression(node)) return undefined;
    return node.properties.find((item) => propertyName(item.name) === name);
}

function unwrap(expression) {
    while (expression && (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression))) {
        expression = expression.expression;
    }
    return expression;
}

function declarationsByName(file) {
    const map = new Map();
    for (const statement of source(file).statements) {
        if (ts.isVariableStatement(statement)) {
            for (const declaration of statement.declarationList.declarations) {
                if (ts.isIdentifier(declaration.name)) map.set(declaration.name.text, declaration.initializer);
            }
        }
    }
    return map;
}

/** `Map<localName, { specifier, importedName }>` over the relative named imports of a file. */
function relativeImports(file) {
    const map = new Map();
    for (const statement of source(file).statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const specifier = statement.moduleSpecifier.text;
        const bindings = statement.importClause?.namedBindings;
        if (!specifier.startsWith(".") || !bindings || !ts.isNamedImports(bindings)) continue;
        for (const element of bindings.elements) {
            map.set(element.name.text, { specifier, importedName: (element.propertyName ?? element.name).text });
        }
    }
    return map;
}

function resolveModule(fromFile, specifier) {
    const base = resolve(ROOT, dirname(fromFile), specifier);
    for (const candidate of [`${base}.ts`, resolve(base, "index.ts")]) {
        if (existsSync(candidate)) return normalize(relative(ROOT, candidate));
    }
    return undefined;
}

function resolveImport(file, localName) {
    const imported = relativeImports(file).get(localName);
    if (!imported) return undefined;
    const resolved = resolveModule(file, imported.specifier);
    return resolved ? { file: resolved, importedName: imported.importedName } : undefined;
}

function addRow(output, row, label) {
    if (output.has(row.name)) {
        diagnostics.push(`${row.file}: ${label}: duplicate descriptor row "${row.name}"`);
        return;
    }
    output.set(row.name, row);
}

function rowFromObject(element, file, label, output) {
    const name = propertyName(property(element, "name")?.initializer);
    const kind = propertyName(property(element, "kind")?.initializer);
    if (!name || (kind !== "method" && kind !== "property")) {
        diagnostics.push(`${file}: ${label}: dynamic member entry ${element.getText().slice(0, 80)}`);
        return;
    }
    addRow(output, {
        name, kind, file, node: element,
        hidden: property(element, "hidden")?.initializer?.kind === ts.SyntaxKind.TrueKeyword,
        policy: { wait: property(element, "wait"), sensitive: property(element, "sensitive") },
    }, label);
}

/**
 * `<x>.members` where `<x>` is a `createElements(...)` result (a function-local `elements`, or a top-level constant
 * initialized by the call): ai-vision generates those element rows (highlight, elements), so they are not compared.
 */
function isElementMembers(expression, file) {
    if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== "members" || !ts.isIdentifier(expression.expression)) return false;
    const name = expression.expression.text;
    if (name === "elements" || name === "set") return true;
    const initializer = unwrap(declarationsByName(file).get(name));
    return !!initializer && ts.isCallExpression(initializer) && ts.isIdentifier(initializer.expression)
        && initializer.expression.text === "createElements";
}

/** Collects the statically readable rows of a member-table expression into `output` (name -> row record). */
function collectMembers(expression, file, label, output, active = new Set()) {
    if (!expression) {
        diagnostics.push(`${file}: ${label}: missing static member array`);
        return;
    }
    if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) {
        collectMembers(expression.expression, file, label, output, active);
        return;
    }
    if (isElementMembers(expression, file)) return;
    // `[...].map(member => ({ ...member, group }))` and `.map(toAgentMember)` keep each entry's name and kind.
    if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)
        && expression.expression.name.text === "map") {
        collectMembers(expression.expression.expression, file, label, output, active);
        return;
    }
    if (ts.isObjectLiteralExpression(expression)) {
        rowFromObject(expression, file, label, output);
        return;
    }
    if (ts.isArrayLiteralExpression(expression)) {
        for (const element of expression.elements) {
            if (ts.isSpreadElement(element)) {
                const spread = element.expression;
                if (isElementMembers(spread, file)) continue;
                collectMembers(spread, file, label, output, active);
            } else if (ts.isObjectLiteralExpression(element)) {
                rowFromObject(element, file, label, output);
            } else if (ts.isCallExpression(element) && ts.isIdentifier(element.expression)
                && (element.expression.text === "method" || element.expression.text === "property")
                && element.arguments[0] && ts.isStringLiteral(element.arguments[0])) {
                addRow(output, { name: element.arguments[0].text, kind: element.expression.text, file, node: element, hidden: false, policy: {} }, label);
            } else if (ts.isConditionalExpression(element)) {
                collectMembers(element.whenTrue, file, label, output, active);
                collectMembers(element.whenFalse, file, label, output, active);
            } else if (ts.isIdentifier(element) && element.text === "APP_MEMBER") {
                continue;
            } else if (ts.isIdentifier(element)) {
                collectMembers(element, file, label, output, active);
            } else {
                diagnostics.push(`${file}: ${label}: dynamic member entry ${element.getText().slice(0, 80)}`);
            }
        }
        return;
    }
    if (ts.isConditionalExpression(expression)) {
        collectMembers(expression.whenTrue, file, label, output, active);
        collectMembers(expression.whenFalse, file, label, output, active);
        return;
    }
    if (ts.isIdentifier(expression)) {
        if (expression.text === "APP_MEMBER") return;
        const key = `${file}:${expression.text}`;
        if (active.has(key)) {
            diagnostics.push(`${file}: ${label}: cyclic member definition ${expression.text}`);
            return;
        }
        active.add(key);
        const locals = declarationsByName(file);
        if (locals.has(expression.text)) {
            collectMembers(locals.get(expression.text), file, label, output, active);
        } else {
            const imported = resolveImport(file, expression.text);
            const declaration = imported && declarationsByName(imported.file).get(imported.importedName);
            if (declaration) collectMembers(declaration, imported.file, label, output, active);
            else diagnostics.push(`${file}: ${label}: dynamic member array ${expression.text}`);
        }
        active.delete(key);
        return;
    }
    diagnostics.push(`${file}: ${label}: dynamic member entry ${expression.getText().slice(0, 80)}`);
}

/** The `members` expression of the class's `get aiVision()` (property or shorthand). */
function findDescriptorMembers(classDeclaration, file) {
    for (const member of classDeclaration.members) {
        if (!ts.isGetAccessorDeclaration(member) || propertyName(member.name) !== "aiVision" || !member.body) continue;
        let memberExpression;
        function visit(node) {
            if (ts.isPropertyAssignment(node) && propertyName(node.name) === "members") memberExpression = node.initializer;
            else if (ts.isShorthandPropertyAssignment(node) && node.name.text === "members") memberExpression = node.name;
            ts.forEachChild(node, visit);
        }
        visit(member.body);
        return memberExpression;
    }
    return undefined;
}

/** Own public methods (-> method) and getters (-> property) of a class, minus `aiVision`. */
function classSurface(classDeclaration) {
    const surface = new Map();
    for (const member of classDeclaration.members) {
        const isMethod = ts.isMethodDeclaration(member);
        const isGetter = ts.isGetAccessorDeclaration(member);
        if ((!isMethod && !isGetter) || !member.name || member.modifiers?.some((modifier) =>
            modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword || modifier.kind === ts.SyntaxKind.StaticKeyword,
        )) continue;
        const name = propertyName(member.name);
        if (name && name !== "aiVision") surface.set(name, isMethod ? "method" : "property");
    }
    return surface;
}

/** The names in `AUTOMATION_METHOD_NAMES` (a static array of string literals), or undefined with a diagnostic. */
let automationNamesCache;
function automationMethodNames() {
    if (automationNamesCache) return automationNamesCache;
    const literal = unwrap(declarationsByName(AUTOMATION_METHODS_FILE).get(AUTOMATION_NAMES_CONST));
    if (!literal || !ts.isArrayLiteralExpression(literal) || !literal.elements.every(ts.isStringLiteral)) {
        diagnostics.push(`${AUTOMATION_METHODS_FILE}: ${AUTOMATION_NAMES_CONST}: dynamic automation method list`);
        automationNamesCache = [];
    } else {
        automationNamesCache = literal.elements.map((item) => item.text);
    }
    return automationNamesCache;
}

/**
 * Names a class gets from `applyAutomationMethods(<className>)` (a top-level statement in the class's file); empty when it
 * does not call it. The class must hold the surface in an `automation` field.
 */
function inheritedSurface(classDeclaration, file, className) {
    const applied = source(file).statements.some((statement) => ts.isExpressionStatement(statement)
        && ts.isCallExpression(statement.expression) && ts.isIdentifier(statement.expression.expression)
        && statement.expression.expression.text === "applyAutomationMethods"
        && statement.expression.arguments[0] && ts.isIdentifier(statement.expression.arguments[0])
        && statement.expression.arguments[0].text === className);
    if (!applied) return [];
    const hasField = classDeclaration.members.some((member) => ts.isPropertyDeclaration(member) && propertyName(member.name) === "automation");
    if (!hasField) diagnostics.push(`${file}: ${className}: applyAutomationMethods needs an "automation" field`);
    return automationMethodNames();
}

function baseClassName(classDeclaration) {
    const clause = classDeclaration.heritageClauses?.find((item) => item.token === ts.SyntaxKind.ExtendsKeyword);
    const expression = clause?.types[0]?.expression;
    return expression && ts.isIdentifier(expression) ? expression.text : undefined;
}

/** Adds what an element base gives a class: its public members to `surface`, the two element rows to `rows`. */
function addElementBase(classDeclaration, file, surface, rows, label) {
    const baseName = baseClassName(classDeclaration);
    const baseFile = ELEMENT_BASES[baseName];
    if (!baseFile) return;
    const base = findClass(baseFile, baseName);
    if (!base) {
        diagnostics.push(`${baseFile}: ${baseName}: class not found`);
        return;
    }
    for (const [name, kind] of classSurface(base)) surface.set(name, kind);
    for (const [name, kind] of ELEMENT_ROWS) addRow(rows, { name, kind, file, node: classDeclaration, hidden: false, policy: {} }, label);
}

/** A page node: its tables against its own members and those of its bases, both directions. */
function checkPageNode({ className, file, base, tables }) {
    const classDeclaration = findClass(file, className);
    if (!classDeclaration) {
        diagnostics.push(`${file}: ${className}: class not found`);
        return;
    }
    const rows = new Map();
    for (const [tableFile, name] of tables) {
        const table = declarationsByName(tableFile).get(name);
        if (table) collectMembers(table, tableFile, className, rows);
        else diagnostics.push(`${tableFile}: ${className}: member table ${name} not found`);
    }
    const surface = classSurface(classDeclaration);
    if (base) {
        const parent = findClass(base.file, base.className);
        if (!parent) diagnostics.push(`${base.file}: ${base.className}: class not found`);
        else {
            for (const [name, kind] of classSurface(parent)) if (!surface.has(name)) surface.set(name, kind);
            addElementBase(parent, base.file, surface, rows, className);
        }
    } else {
        addElementBase(classDeclaration, file, surface, rows, className);
    }
    rowsByOwner.set(className, rows);
    compareSurface(className, file, surface, rows, new Set());
}

/** Both directions between a class's members and its rows, kinds included. `aliases` are served by a provider function. */
function compareSurface(className, file, surface, rows, aliases) {
    for (const [name, surfaceKind] of surface) {
        const row = rows.get(name);
        if (!row) {
            if (!allowed(`${className}.${name}`)) {
                diagnostics.push(`${file}: ${className}.${name}: public ${surfaceKind === "method" ? "method" : "getter"} missing from AiVision describe table`);
            }
        } else if (row.kind !== surfaceKind) {
            diagnostics.push(`${row.file}: ${className}.${name}: kind mismatch (row is ${row.kind}, class has a ${surfaceKind === "method" ? "method" : "getter"})`);
        }
    }
    for (const [name, row] of rows) {
        if (surface.has(name) || name === "id" || name === "name") continue;
        if (row.hidden && aliases.has(name)) continue;
        if (allowed(`${className}.${name}`)) continue;
        diagnostics.push(`${row.file}: ${className}.${name}: descriptor row for a member the class does not implement`);
    }
}

function filesUnder(dir) {
    return readdirSync(resolve(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) return filesUnder(path);
        return path.endsWith(".ts") && !path.endsWith(".d.ts") ? [path] : [];
    });
}

/**
 * A script reads the object, never `provide`. So each name a `provide` block compares needs a reason, and the
 * `elements` / `highlight` of `createElements` may come through `provide` only in the namespaces (agent-only).
 */
function checkProvide() {
    for (const file of PROVIDE_DIRS.flatMap(filesUnder)) {
        if (PROVIDE_SKIPPED.some((dir) => file.startsWith(dir))) continue;
        const namespace = file.startsWith(`${NAMESPACES}/`);
        const interfaces = NAMESPACE_PAIRS.filter((pair) => pair.file === file).map((pair) => pair.interface);
        (function visit(node, className) {
            const owner = ts.isClassDeclaration(node) && node.name ? node.name.text : className;
            const body = (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) && propertyName(node.name) === "provide"
                ? (ts.isPropertyAssignment(node) ? node.initializer : node.body) : undefined;
            if (body) checkProvideBody(body, file, namespace, namespace ? interfaces : [owner]);
            else ts.forEachChild(node, (child) => visit(child, owner));
        })(source(file), undefined);
    }
}

function checkProvideBody(body, file, namespace, owners) {
    const literals = new Set();
    (function visit(node) {
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
            const [left, right] = [node.left, node.right];
            if (ts.isIdentifier(left) && left.text === "name" && ts.isStringLiteral(right)) literals.add(right.text);
            if (ts.isIdentifier(right) && right.text === "name" && ts.isStringLiteral(left)) literals.add(left.text);
        }
        if (ts.isCaseClause(node) && ts.isStringLiteral(node.expression)) literals.add(node.expression.text);
        if (ts.isPropertyAccessExpression(node) && node.name.text === "provide"
            && node.expression.kind !== ts.SyntaxKind.ThisKeyword && node.expression.getText() !== "description") {
            // `<createElements result>.provide`: the two element names, agent only.
            if (namespace) for (const [name] of ELEMENT_ROWS) literals.add(name);
            else diagnostics.push(`${file}: ${node.getText()}: provide passes values a script does not get; make the members real (ElementEditorFacade, PageElementNode)`);
        }
        ts.forEachChild(node, visit);
    })(body);
    for (const literal of literals) {
        const key = owners.map((owner) => `${owner}.${literal}`).find((item) => MEMBER_ALLOWLIST[item]);
        if (key) usedAllowEntries.add(key);
        else diagnostics.push(`${file}: ${owners.join(" / ")}.${literal}: served by provide only, so a script does not have it; make it a member or add a reason to MEMBER_ALLOWLIST`);
    }
}

function findClass(file, className) {
    return source(file).statements.find((statement) => ts.isClassDeclaration(statement) && statement.name?.text === className);
}

function allowed(key) {
    if (!MEMBER_ALLOWLIST[key]) return false;
    usedAllowEntries.add(key);
    return true;
}

function aliasKeys(provider) {
    const keys = new Set();
    const fn = source(provider.file).statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === provider.fn);
    if (!fn) {
        diagnostics.push(`${provider.file}: ${provider.fn}: alias provider function not found`);
        return undefined;
    }
    let literal;
    (function visit(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "aliases") literal = unwrap(node.initializer);
        ts.forEachChild(node, visit);
    })(fn);
    if (!literal || !ts.isObjectLiteralExpression(literal)) {
        diagnostics.push(`${provider.file}: ${provider.fn}: no static "aliases" object literal`);
        return undefined;
    }
    for (const item of literal.properties) {
        const name = propertyName(item.name) ?? (ts.isShorthandPropertyAssignment(item) ? item.name.text : undefined);
        if (name) keys.add(name);
        else diagnostics.push(`${provider.file}: ${provider.fn}: dynamic alias key ${item.getText().slice(0, 60)}`);
    }
    return keys;
}

/** Compares a class's own surface and its describe rows, both directions, kinds included. */
function checkClass({ className, file, kind }) {
    const classDeclaration = findClass(file, className);
    if (!classDeclaration) {
        diagnostics.push(`${file}: ${className}: class not found`);
        return;
    }
    const expression = findDescriptorMembers(classDeclaration, file);
    if (!expression) {
        diagnostics.push(`${file}: ${className}: no describe members expression`);
        return;
    }
    const rows = new Map();
    collectMembers(expression, file, className, rows);
    rowsByOwner.set(className, rows);
    const surface = classSurface(classDeclaration);
    // Shared automation members come from applyAutomationMethods; an own definition stays authoritative.
    for (const name of inheritedSurface(classDeclaration, file, className)) {
        if (!surface.has(name)) surface.set(name, "method");
    }
    addElementBase(classDeclaration, file, surface, rows, className);
    const providers = ALIAS_PROVIDERS.filter((provider) => provider.host === className);
    const keys = new Set();
    for (const provider of providers) for (const key of aliasKeys(provider) ?? []) keys.add(key);

    compareSurface(className, file, surface, rows, keys);
    for (const key of keys) {
        const row = rows.get(key);
        if (!row?.hidden) diagnostics.push(`${providers[0].file}: ${className}.${key}: alias key has no hidden descriptor row`);
    }
    return kind;
}

function registeredFacades() {
    const found = new Map();
    for (const registry of REGISTRY_FILES) {
        (function visit(node) {
            if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && /Facade$/.test(node.expression.text)) {
                const className = node.expression.text;
                const imported = resolveImport(registry, className);
                if (!imported) {
                    diagnostics.push(`${registry}: ${className}: registered facade has no relative import (registry shape changed; update the check)`);
                } else if (!found.has(className)) {
                    found.set(className, { className: imported.importedName, file: imported.file });
                }
            }
            ts.forEachChild(node, visit);
        })(source(registry));
    }
    if (found.size < MIN_REGISTERED_FACADES) {
        diagnostics.push(`${REGISTRY_FILES[0]}: found ${found.size} registered facades, expected at least ${MIN_REGISTERED_FACADES} (registry shape changed; update the check)`);
    }
    return [...found.values()];
}

function findInterface(file, name) {
    let found;
    (function visit(node) {
        if (ts.isInterfaceDeclaration(node) && node.name.text === name && !found) found = node;
        if (!found) ts.forEachChild(node, visit);
    })(source(file));
    return found;
}

function exportedFunctionMembers(file, fnName) {
    const fn = source(file).statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === fnName);
    let expression;
    (function visit(node) {
        if (!expression && ts.isPropertyAssignment(node) && propertyName(node.name) === "members") expression = node.initializer;
        if (!expression) ts.forEachChild(node, visit);
    })(fn ?? source(file));
    return fn ? expression : undefined;
}

/** Members of IAutomationMethods (name -> kind) from its `.d.ts` declaration. */
function automationInterfaceMembers() {
    const iface = findInterface(AUTOMATION_TYPES, AUTOMATION_INTERFACE);
    const members = new Map();
    if (!iface) {
        diagnostics.push(`${AUTOMATION_TYPES}: ${AUTOMATION_INTERFACE}: interface not found`);
        return members;
    }
    for (const member of iface.members) {
        const name = propertyName(member.name);
        if (!name) continue;
        if (ts.isMethodSignature(member)) members.set(name, "method");
        else if (ts.isPropertySignature(member)) members.set(name, "property");
    }
    return members;
}

/**
 * Follows `extends IAutomationMethods` and `extends Omit<IAutomationMethods, "a" | "b">`; any other base still fails, so the
 * check never skips an unknown heritage silently.
 */
function interfaceHeritageMembers(pair, iface) {
    const inherited = new Map();
    for (const clause of iface.heritageClauses ?? []) {
        for (const type of clause.types) {
            const base = ts.isIdentifier(type.expression) ? type.expression.text : undefined;
            const args = type.typeArguments ?? [];
            let omitted;
            if (base === AUTOMATION_INTERFACE && args.length === 0) omitted = new Set();
            else if (base === "Omit" && args.length === 2 && ts.isTypeReferenceNode(args[0]) && args[0].typeName.getText() === AUTOMATION_INTERFACE) {
                const keys = ts.isUnionTypeNode(args[1]) ? args[1].types : [args[1]];
                if (keys.every((key) => ts.isLiteralTypeNode(key) && ts.isStringLiteral(key.literal))) omitted = new Set(keys.map((key) => key.literal.text));
            }
            if (!omitted) {
                diagnostics.push(`${pair.types}: ${pair.interface}: interface extends ${type.getText()}; the check follows only ${AUTOMATION_INTERFACE} and Omit<${AUTOMATION_INTERFACE}, ...>`);
                continue;
            }
            for (const [name, kind] of automationInterfaceMembers()) if (!omitted.has(name)) inherited.set(name, kind);
        }
    }
    return inherited;
}

/** The shared member list, the descriptor table and the `.d.ts` base must name the same members. */
function checkAutomationNames() {
    const names = new Set(automationMethodNames());
    const rows = new Map();
    collectMembers(declarationsByName(AUTOMATION_DESCRIPTOR_FILE).get(AUTOMATION_DESCRIPTOR_CONST), AUTOMATION_DESCRIPTOR_FILE, AUTOMATION_DESCRIPTOR_CONST, rows);
    const declared = automationInterfaceMembers();
    for (const name of names) {
        if (!rows.has(name)) diagnostics.push(`${AUTOMATION_METHODS_FILE}: ${AUTOMATION_NAMES_CONST}.${name}: no row in ${AUTOMATION_DESCRIPTOR_CONST}`);
        if (!declared.has(name)) diagnostics.push(`${AUTOMATION_METHODS_FILE}: ${AUTOMATION_NAMES_CONST}.${name}: not a member of ${AUTOMATION_INTERFACE}`);
    }
    for (const name of rows.keys()) {
        if (!names.has(name)) diagnostics.push(`${AUTOMATION_DESCRIPTOR_FILE}: ${name}: row is not in ${AUTOMATION_NAMES_CONST}`);
    }
    for (const name of declared.keys()) {
        if (!names.has(name)) diagnostics.push(`${AUTOMATION_TYPES}: ${AUTOMATION_INTERFACE}.${name}: not in ${AUTOMATION_NAMES_CONST}`);
    }
}

function checkNamespacePair(pair) {
    const iface = findInterface(pair.types, pair.interface);
    if (!iface) {
        diagnostics.push(`${pair.types}: ${pair.interface}: interface not found`);
        return;
    }
    const inherited = interfaceHeritageMembers(pair, iface);
    const expression = pair.members.const
        ? declarationsByName(pair.file).get(pair.members.const)
        : exportedFunctionMembers(pair.file, pair.members.fn);
    if (!expression) {
        diagnostics.push(`${pair.file}: ${pair.interface}: descriptor members not found (${pair.members.const ?? pair.members.fn})`);
        return;
    }
    const rows = new Map();
    collectMembers(expression, pair.file, pair.interface, rows);
    rowsByOwner.set(pair.interface, rows);
    const members = new Map();
    for (const member of iface.members) {
        const name = propertyName(member.name);
        if (!name) continue;
        if (ts.isMethodSignature(member)) members.set(name, "method");
        else if (ts.isPropertySignature(member)) members.set(name, "property");
    }
    for (const [name, kind] of inherited) if (!members.has(name)) members.set(name, kind);
    for (const [name, kind] of members) {
        const row = rows.get(name);
        if (!row) {
            if (!allowed(`${pair.interface}.${name}`)) diagnostics.push(`${pair.file}: ${pair.interface}.${name}: ${kind} missing from the descriptor`);
        } else if (row.kind !== kind) diagnostics.push(`${row.file}: ${pair.interface}.${name}: kind mismatch (row is ${row.kind}, interface has a ${kind})`);
    }
    for (const [name, row] of rows) {
        if (members.has(name) || row.hidden || allowed(`${pair.interface}.${name}`)) continue;
        diagnostics.push(`${row.file}: ${pair.interface}.${name}: descriptor row not in the ${pair.interface} interface`);
    }
}

// ---- Declared for scripts ----

/** The `.d.ts` (or `.ts`) file a relative import of `fromFile` names. */
function typeModule(fromFile, localName) {
    const imported = relativeImports(fromFile).get(localName);
    if (!imported) return undefined;
    const base = resolve(ROOT, dirname(fromFile), imported.specifier);
    const found = [`${base}.d.ts`, `${base}.ts`].find((candidate) => existsSync(candidate));
    return found ? { file: normalize(relative(ROOT, found)), name: imported.importedName } : undefined;
}

/**
 * The member names of the interface `type` refers to in `file`, with everything it extends; `Omit<I, "a" | "b">` is
 * followed. Undefined for a base the check cannot read, so it never skips one silently.
 */
function declaredMembers(type, file) {
    const expression = type.expression;
    if (!ts.isIdentifier(expression)) return undefined;
    const args = type.typeArguments ?? [];
    if (expression.text === "Omit" && args.length === 2 && ts.isTypeReferenceNode(args[0]) && ts.isIdentifier(args[0].typeName)) {
        const keys = ts.isUnionTypeNode(args[1]) ? args[1].types : [args[1]];
        if (!keys.every((key) => ts.isLiteralTypeNode(key) && ts.isStringLiteral(key.literal))) return undefined;
        const members = declaredMembers({ expression: args[0].typeName }, file);
        for (const key of keys) members?.delete(key.literal.text);
        return members;
    }
    const target = findInterface(file, expression.text)
        ? { file, name: expression.text }
        : typeModule(file, expression.text);
    const declaration = target && findInterface(target.file, target.name);
    if (!declaration) return undefined;
    const members = new Set();
    for (const clause of declaration.heritageClauses ?? []) {
        for (const base of clause.types) {
            const inherited = declaredMembers(base, target.file);
            if (!inherited) return undefined;
            for (const name of inherited) members.add(name);
        }
    }
    for (const member of declaration.members) {
        const name = propertyName(member.name);
        if (name) members.add(name);
    }
    return members;
}

/** The `implements` entries of a class, or of a base class in the same list, that name a script interface. */
function scriptInterfaces(classDeclaration) {
    return (classDeclaration.heritageClauses ?? [])
        .filter((clause) => clause.token === ts.SyntaxKind.ImplementsKeyword)
        .flatMap((clause) => [...clause.types])
        .filter((type) => type.expression.getText() !== "IAiVisible");
}

/**
 * The third direction: every visible row is in the `.d.ts`, or a script author never learns of it. `declared` names the
 * interface of a class that has no `implements` clause.
 */
function checkDeclared({ className, file, declared }, { identity = false } = {}) {
    const classDeclaration = findClass(file, className);
    const rows = rowsByOwner.get(className);
    if (!classDeclaration || !rows) return;
    const types = declared
        ? [{ type: { expression: ts.factory.createIdentifier(declared.interface) }, from: declared.types }]
        : scriptInterfaces(classDeclaration).map((type) => ({ type, from: file }));
    if (types.length === 0) {
        diagnostics.push(`${file}: ${className}: no "implements I…" to compare its rows with the .d.ts`);
        return;
    }
    const members = new Set();
    for (const { type, from } of types) {
        const found = declaredMembers(type, from);
        if (!found) {
            diagnostics.push(`${file}: ${className}: cannot read the interface ${declared?.interface ?? type.getText()}`);
            return;
        }
        for (const name of found) members.add(name);
    }
    const visible = [...rows.values()].filter((row) => !row.hidden).map((row) => row.name);
    for (const name of new Set([...(identity ? ["id", "name"] : []), ...visible])) {
        if (!members.has(name) && !allowed(`${className}.${name}`)) {
            diagnostics.push(`${file}: ${className}.${name}: descriptor row not in its .d.ts interface; a script author never learns of it`);
        }
    }
}

// ---- Call policy ----

function readPolicyTable() {
    if (!existsSync(resolve(ROOT, CALL_POLICY_MODULE))) return undefined;
    const literal = unwrap(declarationsByName(CALL_POLICY_MODULE).get(CALL_POLICY_TABLE));
    if (!literal || !ts.isObjectLiteralExpression(literal)) return undefined;
    const table = new Map();
    for (const entry of literal.properties) {
        const key = ts.isPropertyAssignment(entry) ? propertyName(entry.name) : undefined;
        const value = ts.isPropertyAssignment(entry) ? unwrap(entry.initializer) : undefined;
        if (!key || !value || !ts.isObjectLiteralExpression(value)) {
            diagnostics.push(`${CALL_POLICY_MODULE}: ${CALL_POLICY_TABLE}: dynamic policy entry ${entry.getText().slice(0, 60)}`);
            continue;
        }
        const hostsNode = unwrap(property(value, "hosts")?.initializer);
        const hosts = hostsNode && ts.isArrayLiteralExpression(hostsNode) && hostsNode.elements.every(ts.isStringLiteral)
            ? hostsNode.elements.map((item) => item.text) : undefined;
        if (!hosts?.length) diagnostics.push(`${CALL_POLICY_MODULE}: ${key}: hosts must be a non-empty array of string literals`);
        table.set(key, { hosts: hosts ?? [], wait: !!property(value, "wait"), sensitive: !!property(value, "sensitive") });
    }
    return table;
}

/** The table key a row's `wait` / `sensitive` initializer names, or undefined (diagnosed) for any other form. */
function policyKeyOfRow(row, field, table) {
    const assignment = row.policy[field];
    const helper = POLICY_HELPERS[field];
    const call = ts.isPropertyAssignment(assignment) ? assignment.initializer : undefined;
    const imported = call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) ? resolveImport(row.file, call.expression.text) : undefined;
    const argument = call && ts.isCallExpression(call) ? call.arguments[0] : undefined;
    if (!call || !ts.isCallExpression(call) || !imported || imported.file !== CALL_POLICY_MODULE || imported.importedName !== helper
        || !argument || !ts.isStringLiteral(argument)) {
        diagnostics.push(`${row.file}: ${row.name}: row policy must be ${helper}("<key>")`);
        return undefined;
    }
    const key = argument.text;
    const entry = table.get(key);
    if (!entry?.[field]) {
        diagnostics.push(`${row.file}: ${row.name}: ${helper}("${key}") names no ${field} entry in ${CALL_POLICY_TABLE}`);
        return undefined;
    }
    if (key.split(".").pop() !== row.name) {
        diagnostics.push(`${row.file}: ${row.name}: ${helper}("${key}") names a different member`);
        return undefined;
    }
    return key;
}

function rowPolicyKeys(row, table) {
    if (!validatedPolicyRows.has(row.node)) {
        const keys = {};
        for (const field of Object.keys(POLICY_HELPERS)) {
            if (row.policy[field]) keys[field] = policyKeyOfRow(row, field, table);
        }
        validatedPolicyRows.set(row.node, keys);
    }
    return validatedPolicyRows.get(row.node);
}

function checkCallPolicy() {
    const table = readPolicyTable();
    if (!table) {
        diagnostics.push(`${CALL_POLICY_MODULE}: call policy table not found (${CALL_POLICY_TABLE})`);
        return 0;
    }
    // Every row that carries a policy field: valid helper call; host consistency per owner that collects it.
    const ownerHosts = [
        ...Object.entries(POLICY_HOST_OWNERS).map(([host, owner]) => [owner, host]),
        ...Object.values(SUBHOST_CLASSES).map((owner) => [owner, "browser"]),
    ];
    for (const [owner, host] of ownerHosts) {
        for (const row of rowsByOwner.get(owner)?.values() ?? []) {
            const keys = rowPolicyKeys(row, table);
            for (const key of new Set(Object.values(keys))) {
                if (key && !table.get(key).hosts.includes(host)) {
                    diagnostics.push(`${row.file}: ${owner}.${row.name}: policy key "${key}" does not list host "${host}"`);
                }
            }
        }
    }
    for (const owner of rowsByOwner.keys()) {
        if (ownerHosts.some(([name]) => name === owner)) continue;
        for (const row of rowsByOwner.get(owner).values()) rowPolicyKeys(row, table);
    }
    // Every key is carried by the row on each host it lists.
    for (const [key, entry] of table) {
        const [first, ...rest] = key.split(".");
        const member = rest.length ? rest.join(".") : first;
        const targets = [];
        if (rest.length) {
            const owner = SUBHOST_CLASSES[first];
            if (!owner || rest.length > 1 || entry.hosts.some((host) => host !== "browser")) {
                diagnostics.push(`${CALL_POLICY_MODULE}: ${key}: unknown policy host path (add the sub-facade to SUBHOST_CLASSES)`);
                continue;
            }
            targets.push(owner);
        } else {
            for (const host of entry.hosts) {
                if (POLICY_HOST_OWNERS[host]) targets.push(POLICY_HOST_OWNERS[host]);
                else diagnostics.push(`${CALL_POLICY_MODULE}: ${key}: unknown policy host "${host}"`);
            }
        }
        for (const owner of targets) {
            const row = rowsByOwner.get(owner)?.get(member);
            if (!row) {
                diagnostics.push(`${CALL_POLICY_MODULE}: ${key}: no descriptor row "${member}" on ${owner}`);
                continue;
            }
            const keys = rowPolicyKeys(row, table);
            for (const field of Object.keys(POLICY_HELPERS)) {
                if (!entry[field]) continue;
                if (!row.policy[field]) diagnostics.push(`${row.file}: ${owner}.${member}: row is missing ${field}: ${POLICY_HELPERS[field]}("${key}")`);
                else if (keys[field] !== undefined && keys[field] !== key) {
                    diagnostics.push(`${row.file}: ${owner}.${member}: ${field} names "${keys[field]}", expected "${key}"`);
                }
            }
        }
    }
    return table.size;
}

// ---- Browser tiers (US-2356) ----

const BROWSER_TIER_VALUES = ["open", "page", "test"];
const BROWSER_TIER_DIR = `${API_WRAPPER}/browser/`;

/**
 * Every browser-only row (BrowserEditorFacade and the sub-facades; rows from ai-vision/ are shared and exempt) declares
 * `tier: "open" | "page" | "test"`. A "page" or "test" member calls `requireTier("<name>")`. An "open" member either calls
 * `requireTier("<name>")` too, or delegates through `this.automation.` (AutomationSurface.run() calls the access hook), or
 * is named in MEMBER_ALLOWLIST with a reason: an agent caller needs page access even on an "open" member.
 */
function checkBrowserTiers(facades) {
    const owners = facades.filter((facade) => facade.className === "BrowserEditorFacade" || facade.file.startsWith(BROWSER_TIER_DIR));
    for (const { className, file } of owners) {
        const classDeclaration = findClass(file, className);
        const rows = rowsByOwner.get(className);
        if (!classDeclaration || !rows) continue;
        for (const row of rows.values()) {
            if (!row.file.startsWith(BROWSER_TIER_DIR)) continue;
            const tierNode = property(row.node, "tier")?.initializer;
            const tier = tierNode && ts.isStringLiteral(tierNode) && BROWSER_TIER_VALUES.includes(tierNode.text) ? tierNode.text : undefined;
            if (!tier) {
                diagnostics.push(`${row.file}: ${className}.${row.name}: browser row needs tier: "open" | "page" | "test"`);
                continue;
            }
            const member = classDeclaration.members.find((item) => (ts.isMethodDeclaration(item) || ts.isGetAccessorDeclaration(item)) && propertyName(item.name) === row.name);
            if (!member) continue;
            const text = member.getText();
            const gated = text.includes(`requireTier("${row.name}")`);
            if (tier === "open") {
                const viaSurface = text.includes("this.automation.");
                if (!gated && !viaSurface && !allowed(`${className}.${row.name}`)) {
                    diagnostics.push(`${file}: ${className}.${row.name}: tier "open" member must call requireTier("${row.name}") or go through this.automation (agent callers need page access)`);
                }
            } else if (!gated) {
                diagnostics.push(`${file}: ${className}.${row.name}: tier "${tier}" but no requireTier("${row.name}") call`);
            }
        }
    }
}

function describedSubFacades() {
    const found = [];
    for (const name of readdirSync(resolve(ROOT, SUB_FACADE_DIR)).filter((entry) => entry.endsWith(".ts")).sort()) {
        const file = `${SUB_FACADE_DIR}/${name}`;
        for (const statement of source(file).statements) {
            const hasGetter = ts.isClassDeclaration(statement) && statement.name
                && statement.members.some((member) => ts.isGetAccessorDeclaration(member) && propertyName(member.name) === "aiVision");
            if (hasGetter) found.push({ className: statement.name.text, file });
        }
    }
    if (found.length < MIN_SUB_FACADES) {
        diagnostics.push(`${SUB_FACADE_DIR}: found ${found.length} described sub-facades, expected at least ${MIN_SUB_FACADES} (folder layout changed; update the check)`);
    }
    return found;
}

/** Every namespaces/*.ts file is named by a pair or listed in NAMESPACE_FILES_WITHOUT_INTERFACE (US-2409). */
function checkNamespaceCoverage() {
    const paired = new Set(NAMESPACE_PAIRS.map((pair) => pair.file));
    const files = readdirSync(resolve(ROOT, NAMESPACES)).filter((entry) => entry.endsWith(".ts")).sort();
    for (const name of files) {
        const listed = Object.hasOwn(NAMESPACE_FILES_WITHOUT_INTERFACE, name);
        if (paired.has(`${NAMESPACES}/${name}`)) {
            if (listed) diagnostics.push(`scripts/describe-tables-check.mjs: ${name}: listed without an interface but a pair names it`);
        } else if (!listed) {
            diagnostics.push(`${NAMESPACES}/${name}: no namespace pair; add one to NAMESPACE_PAIRS or a reason to NAMESPACE_FILES_WITHOUT_INTERFACE`);
        }
    }
    for (const name of Object.keys(NAMESPACE_FILES_WITHOUT_INTERFACE)) {
        if (!files.includes(name)) diagnostics.push(`scripts/describe-tables-check.mjs: ${name}: stale NAMESPACE_FILES_WITHOUT_INTERFACE entry`);
    }
}

// ---- Option names (US-2660) ----

/**
 * The methods of an interface with everything it extends, `Omit` followed: name -> { declaring, overloads }. A method of
 * a property typed by an object literal is `<property>.<method>`. A nearer declaration replaces an inherited one.
 */
function declaredSignatures(file, name) {
    const methods = new Map();
    const iface = findInterface(file, name);
    if (!iface) return methods;
    for (const clause of iface.heritageClauses ?? []) {
        for (const base of clause.types) {
            let reference = base.expression;
            let omitted = [];
            const args = base.typeArguments ?? [];
            if (ts.isIdentifier(reference) && reference.text === "Omit" && args.length === 2 && ts.isTypeReferenceNode(args[0])) {
                reference = args[0].typeName;
                const keys = ts.isUnionTypeNode(args[1]) ? args[1].types : [args[1]];
                omitted = keys.filter((key) => ts.isLiteralTypeNode(key) && ts.isStringLiteral(key.literal)).map((key) => key.literal.text);
            }
            const target = findInterface(file, reference.text) ? { file, name: reference.text } : typeModule(file, reference.text);
            if (!target) continue;   // checkDeclared reports a base it cannot read
            const inherited = declaredSignatures(target.file, target.name);
            for (const key of omitted) inherited.delete(key);
            for (const [key, value] of inherited) methods.set(key, value);
        }
    }
    const own = new Map();
    const add = (key, parameters) => {
        if (!own.has(key)) own.set(key, { declaring: name, overloads: [] });
        own.get(key).overloads.push(parameters);
    };
    for (const member of iface.members) {
        const key = propertyName(member.name);
        if (!key) continue;
        if (ts.isMethodSignature(member)) add(key, member.parameters);
        else if (ts.isPropertySignature(member) && member.type && ts.isTypeLiteralNode(member.type)) {
            for (const nested of member.type.members) {
                const nestedKey = propertyName(nested.name);
                if (nestedKey && ts.isMethodSignature(nested)) add(`${key}.${nestedKey}`, nested.parameters);
            }
        }
    }
    for (const [key, value] of own) methods.set(key, value);
    return methods;
}

function isOptionType(type) {
    if (!type) return false;
    if (ts.isTypeLiteralNode(type)) return true;
    if (ts.isIntersectionTypeNode(type)) return type.types.some(isOptionType);
    return ts.isTypeReferenceNode(type) && OPTION_TYPE_NAMES.test(type.typeName.getText());
}

/** Every owner of described methods: its call path, its visible rows and the signatures of its interfaces. */
function optionOwners(facades) {
    const owners = [];
    const fromClass = ({ className, file }, declared, path) => {
        const classDeclaration = findClass(file, className);
        const rows = rowsByOwner.get(className);
        if (!classDeclaration || !rows) return;
        const targets = declared
            ? [{ file: declared.types, name: declared.interface }]
            : scriptInterfaces(classDeclaration).map((type) => typeModule(file, type.expression.getText())).filter(Boolean);
        const signatures = new Map(targets.flatMap((target) => [...declaredSignatures(target.file, target.name)]));
        owners.push({ path, rows, signatures, file });
    };
    const subFacades = new Set(describedSubFacades().map((facade) => facade.className));
    for (const facade of facades) {
        if (!subFacades.has(facade.className)) {
            fromClass(facade, undefined, "editor.");
            continue;
        }
        const base = facade.className.replace(/Facade$/, "");
        const sub = base.replace(/^Browser/, "");
        const declared = { interface: `I${base}`, types: `${TYPES}/browser-editor.d.ts` };
        fromClass(facade, declared, `editor.${sub[0].toLowerCase()}${sub.slice(1)}.`);
    }
    for (const node of PAGE_NODE_CLASSES) {
        const path = PAGE_NODE_PATHS[node.className];
        if (path) fromClass(node, node.declared, path);
        else diagnostics.push(`scripts/describe-tables-check.mjs: ${node.className}: no PAGE_NODE_PATHS entry`);
    }
    for (const pair of NAMESPACE_PAIRS) {
        const rows = rowsByOwner.get(pair.interface);
        if (!pair.path) diagnostics.push(`scripts/describe-tables-check.mjs: ${pair.interface}: namespace pair has no path`);
        else if (rows) owners.push({ path: `${pair.path}.`, rows, signatures: declaredSignatures(pair.types, pair.interface), file: pair.file });
    }
    return owners;
}

/** `I["member"]` (or `I["property"]["member"]`) references inside a type: the interface and the member. */
function memberReferences(type) {
    const found = [];
    (function visit(node) {
        if (ts.isIndexedAccessTypeNode(node)) {
            const names = [];
            let current = node;
            while (ts.isIndexedAccessTypeNode(current)) {
                const index = current.indexType;
                if (!ts.isLiteralTypeNode(index) || !ts.isStringLiteral(index.literal)) return;
                names.unshift(index.literal.text);
                current = current.objectType;
            }
            if (ts.isTypeReferenceNode(current)) found.push({ interface: current.typeName.getText(), member: names.join(".") });
            return;
        }
        ts.forEachChild(node, visit);
    })(type);
    return found;
}

/** One table constant of call-options.ts: key -> { at, names, references, each, empty }. */
function readOptionTable(constant) {
    const literal = unwrap(declarationsByName(CALL_OPTIONS_MODULE).get(constant));
    const entries = new Map();
    if (!literal || !ts.isObjectLiteralExpression(literal)) {
        diagnostics.push(`${CALL_OPTIONS_MODULE}: ${constant}: not a static object literal`);
        return entries;
    }
    for (const item of literal.properties) {
        const key = ts.isPropertyAssignment(item) ? propertyName(item.name) : undefined;
        const value = ts.isPropertyAssignment(item) ? item.initializer : undefined;
        const at = property(value, "at")?.initializer;
        let names = property(value, "names")?.initializer;
        if (!key || !at || !ts.isNumericLiteral(at) || !names) {
            diagnostics.push(`${CALL_OPTIONS_MODULE}: ${constant}: dynamic option entry ${item.getText().slice(0, 60)}`);
            continue;
        }
        let references = [];
        let position;
        if (ts.isSatisfiesExpression(names)) {
            references = memberReferences(names.type);
            if (ts.isTypeReferenceNode(names.type) && names.type.typeName.getText() === "OptionNames") {
                const argument = names.type.typeArguments?.[1];
                position = argument && ts.isLiteralTypeNode(argument) ? Number(argument.literal.getText()) : undefined;
            }
            names = names.expression;
        }
        entries.set(key, {
            at: Number(at.text), position, references, each: !!property(value, "each"),
            names: ts.isObjectLiteralExpression(names) ? names.properties.map((item) => propertyName(item.name)) : [],
            empty: ts.isObjectLiteralExpression(names) && names.properties.length === 0,
        });
    }
    return entries;
}

/** Alias name -> { to, at } from the provider: the member it calls, and where its own `options` parameter is. */
function aliasOptionCalls(provider) {
    const calls = new Map();
    const fn = source(provider.file).statements.find((statement) => ts.isFunctionDeclaration(statement) && statement.name?.text === provider.fn);
    if (!fn) return calls;   // aliasKeys reports it
    (function visit(node) {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === "aliases") {
            const literal = unwrap(node.initializer);
            for (const item of literal && ts.isObjectLiteralExpression(literal) ? literal.properties : []) {
                if (!ts.isPropertyAssignment(item) || !ts.isArrowFunction(item.initializer)) continue;
                const at = item.initializer.parameters.findIndex((parameter) => parameter.name.getText() === "options");
                let to;
                (function find(child) {
                    if (!to && ts.isPropertyAccessExpression(child) && child.expression.getText() === "host") to = child.name.text;
                    ts.forEachChild(child, find);
                })(item.initializer.body);
                if (at >= 0 && to) calls.set(propertyName(item.name), { to, at });
            }
        }
        ts.forEachChild(node, visit);
    })(fn);
    return calls;
}

function readAliasOptions() {
    const literal = unwrap(declarationsByName(CALL_OPTIONS_MODULE).get(ALIAS_OPTIONS_CONST));
    const aliases = new Map();
    for (const item of literal && ts.isObjectLiteralExpression(literal) ? literal.properties : []) {
        const value = ts.isPropertyAssignment(item) ? item.initializer : undefined;
        const to = property(value, "to")?.initializer;
        const at = property(value, "at")?.initializer;
        if (to && ts.isStringLiteral(to) && at && ts.isNumericLiteral(at)) aliases.set(propertyName(item.name), { to: to.text, at: Number(at.text) });
        else diagnostics.push(`${CALL_OPTIONS_MODULE}: ${ALIAS_OPTIONS_CONST}: dynamic alias entry ${item.getText().slice(0, 60)}`);
    }
    return aliases;
}

/** Every visible method with options has an entry at its position, and every entry still has its row. */
function checkCallOptions(facades, rowText) {
    // Composed as call-options.ts composes it: a later table replaces an earlier one for the same path.
    const entries = new Map();
    for (const [constant, prefixes] of Object.entries(OPTION_TABLES)) {
        for (const [key, entry] of readOptionTable(constant)) for (const prefix of prefixes) entries.set(prefix + key, entry);
    }
    const owners = optionOwners(facades);
    const rowKeys = new Set(owners.flatMap((owner) => [...owner.rows.keys()].map((name) => owner.path + name)));
    // Row node -> the option names that its row text must print; a row shared by two paths takes both.
    const optionRows = new Map();
    const needsNames = (row, key) => {
        const entry = entries.get(key);
        if (!row || !entry) return;
        if (!optionRows.has(row.node)) optionRows.set(row.node, { row, names: new Set() });
        for (const name of entry.names) optionRows.get(row.node).names.add(name);
    };
    for (const table of OPTION_ROW_TABLES) {
        const rows = new Map();
        const members = declarationsByName(table.file).get(table.const);
        if (members) collectMembers(members, table.file, table.const, rows);
        else diagnostics.push(`${table.file}: ${table.const}: member table not found`);
        for (const [name, row] of rows) {
            rowKeys.add(table.path + name);
            needsNames(row, table.path + name);
        }
    }

    const withOptions = new Set();
    const usedExceptions = new Set();
    const imports = (name) => typeModule(CALL_OPTIONS_MODULE, name);
    for (const owner of owners) {
        for (const [name, { declaring, overloads }] of owner.signatures) {
            const row = owner.rows.get(name);
            const key = owner.path + name;
            // A hidden member needs no entry; one that has it (unlisted, still called by scripts) is checked like the rest.
            // A nested method (`catalog.install`) has its row in another table; the stale check below needs that row.
            if (row ? (row.hidden && !entries.has(key)) || row.kind !== "method" : !name.includes(".")) continue;
            const positions = new Set();
            for (const parameters of overloads) {
                parameters.forEach((parameter, position) => {
                    const parameterName = parameter.name.getText();
                    if (!OPTION_PARAMETER_NAMES.test(parameterName) && !isOptionType(parameter.type)) return;
                    const exception = `${key}.${parameterName}`;
                    if (NOT_OPTION_PARAMETERS[exception]) usedExceptions.add(exception);
                    else positions.add(position);
                });
            }
            if (positions.size === 0) continue;
            withOptions.add(key);
            needsNames(row, key);
            const entry = entries.get(key);
            const [position] = positions;
            if (!entry) {
                diagnostics.push(`${owner.file}: ${declaring}.${name}: takes options (argument ${position}) and has no entry for "${key}" in ${CALL_OPTIONS_MODULE}`);
                continue;
            }
            if (positions.size > 1 || entry.at !== position) {
                diagnostics.push(`${CALL_OPTIONS_MODULE}: ${key}: entry is at argument ${entry.at}, ${declaring} takes options at ${[...positions].join(", ")}`);
            }
            const covered = HAND_TYPED_OPTIONS[key] || entry.each || entry.references.some((reference) => {
                const target = imports(reference.interface);
                return target && declaredSignatures(target.file, target.name).get(reference.member)?.declaring === declaring;
            });
            if (!covered) diagnostics.push(`${CALL_OPTIONS_MODULE}: ${key}: names are not typed from ${declaring}["${name}"]`);
        }
    }

    for (const [key, entry] of entries) {
        if (!rowKeys.has(key)) diagnostics.push(`${CALL_OPTIONS_MODULE}: ${key}: stale entry, no descriptor row`);
        if (entry.position !== undefined && entry.position !== entry.at) {
            diagnostics.push(`${CALL_OPTIONS_MODULE}: ${key}: OptionNames reads argument ${entry.position}, the entry is at ${entry.at}`);
        }
        for (const reference of entry.references) {
            if (key.split(".").pop() !== reference.member.split(".").pop()) {
                diagnostics.push(`${CALL_OPTIONS_MODULE}: ${key}: names are typed from ${reference.interface}["${reference.member}"], a different member`);
            }
        }
        if (!withOptions.has(key) && !HAND_TYPED_OPTIONS[key] && !entry.each && !entry.empty) {
            diagnostics.push(`${CALL_OPTIONS_MODULE}: ${key}: stale entry, the member takes no options`);
        }
    }
    for (const key of Object.keys(HAND_TYPED_OPTIONS)) {
        if (!entries.has(key) || withOptions.has(key)) diagnostics.push(`scripts/describe-tables-check.mjs: ${key}: stale HAND_TYPED_OPTIONS entry`);
    }
    for (const key of Object.keys(NOT_OPTION_PARAMETERS)) {
        if (!usedExceptions.has(key)) diagnostics.push(`scripts/describe-tables-check.mjs: ${key}: stale NOT_OPTION_PARAMETERS entry`);
    }

    const aliases = readAliasOptions();
    const calls = new Map(ALIAS_PROVIDERS.flatMap((provider) => [...aliasOptionCalls(provider)]));
    for (const [alias, call] of calls) {
        if (!entries.has(`editor.${call.to}`)) continue;
        const listed = aliases.get(alias);
        if (!listed || listed.to !== call.to || listed.at !== call.at) {
            diagnostics.push(`${CALL_OPTIONS_MODULE}: ${ALIAS_OPTIONS_CONST}.${alias}: must be { to: "${call.to}", at: ${call.at} }`);
        }
    }
    for (const alias of aliases.keys()) {
        if (!calls.has(alias)) diagnostics.push(`${CALL_OPTIONS_MODULE}: ${ALIAS_OPTIONS_CONST}.${alias}: stale entry, no alias takes options under this name`);
    }
    rowText.checkOptionNames(optionRows, diagnostics);
    return entries.size;
}

// ---- Run ----

const facades = [...registeredFacades(), ...describedSubFacades()];
checkAutomationNames();
for (const facade of facades) checkClass(facade);
for (const node of PAGE_NODE_CLASSES) checkPageNode(node);
for (const facade of registeredFacades()) checkDeclared(facade, { identity: true });
// A browser sub-facade has no `implements`: BrowserXFacade is IBrowserX.
for (const facade of describedSubFacades()) {
    const declared = { interface: `I${facade.className.replace(/Facade$/, "")}`, types: `${TYPES}/browser-editor.d.ts` };
    checkDeclared({ ...facade, declared });
}
for (const node of PAGE_NODE_CLASSES) checkDeclared(node);
checkProvide();
for (const pair of NAMESPACE_PAIRS) checkNamespacePair(pair);
checkNamespaceCoverage();
const policyKeys = checkCallPolicy();
checkBrowserTiers(facades);
const rowText = createRowTextRules({ ts, files: filesUnder("src"), source, declarationsByName, resolveImport });
const memberRows = rowText.checkTypeNames(diagnostics);
const optionKeys = checkCallOptions(facades, rowText);
for (const key of Object.keys(MEMBER_ALLOWLIST)) {
    if (!usedAllowEntries.has(key)) diagnostics.push(`scripts/describe-tables-check.mjs: ${key}: stale allow-list entry`);
}

if (diagnostics.length > 0) {
    for (const diagnostic of diagnostics) console.error(diagnostic);
    process.exitCode = 1;
} else {
    console.log(`Describe tables match: ${facades.length} facades, ${PAGE_NODE_CLASSES.length} page nodes, ${NAMESPACE_PAIRS.length} namespace pairs, ${policyKeys} call-policy keys, ${optionKeys} option-name keys, ${memberRows} member rows.`);
}

/**
 * Names the option names each member knows, and words the `warning` of an agent's `call` that passes another one (US-2660).
 *
 * It is a table by member path because a member row can only be reached by walking the tree, and a second walk runs
 * getters again. Names come from the `.d.ts` method through `satisfies OptionNames<…>` (`npm run typecheck` fails on a
 * missing or extra name); `describe-tables-check.mjs` fails on a method with options and no entry.
 *
 * Only the path and the arguments are read. A value of an option is never printed, and a member without an entry never
 * warns.
 */
import type { PathSegment } from "ai-vision";

import { parseCallTarget } from "../../../shared/ai-vision-call-policy";
import type { IAutomationMethods } from "../../api/types/automation";
import type { IBoardEditor } from "../../api/types/board-editor";
import type { IBoardInfoEditor } from "../../api/types/board-info-editor";
import type { IBoards } from "../../api/types/boards";
import type { IBrowserClock, IBrowserEditor, IBrowserStorage } from "../../api/types/browser-editor";
import type { ICapabilities } from "../../api/types/capabilities";
import type { IFileSystem } from "../../api/types/fs";
import type { IImageEditor } from "../../api/types/image-editor";
import type { ILanguages } from "../../api/types/languages";
import type { ILinkEditor } from "../../api/types/link-editor";
import type { IMenuFolders } from "../../api/types/menu-folders";
import type { IPageCollection } from "../../api/types/pages";
import type { IProc } from "../../api/types/proc";
import type { ISiteExtensions } from "../../api/types/site-extensions";
import type { ITools } from "../../api/types/tools";
import type { IUserInterface } from "../../api/types/ui";
import type { IWindow, IWindowRecording, IWindowScreen } from "../../api/types/window";

/** The object form of a parameter; its string, array and function forms carry no names. */
type OptionObject<V> = Exclude<NonNullable<V>, string | number | boolean | readonly unknown[] | ((...args: never[]) => unknown)>;
type ArgumentAt<F, P extends number> = F extends (...args: infer A) => unknown ? OptionObject<A[P]> : never;
type KeysOfUnion<T> = T extends unknown ? keyof T : never;
/** Exactly the option names of parameter `P` of the method `F` (a union of methods gives the union of names). */
type OptionNames<F, P extends number> = [KeysOfUnion<ArgumentAt<F, P>>] extends [never]
    ? Record<string, never>
    : Record<KeysOfUnion<ArgumentAt<F, P>> & string, true>;

interface IOptionEntry {
    /** Position of the argument that carries the names. */
    readonly at: number;
    readonly names: Readonly<Record<string, true | never>>;
    /** The argument is a list: `names` are the keys of each item, `each` those of the item's `options`. */
    readonly each?: Readonly<Record<string, true>>;
    /** Check only an object that has this key: another editor has a member of the same name with free-form data. */
    readonly marker?: string;
}

type FormField = Parameters<IAutomationMethods["fillForm"]>[0][number];
type FormFieldKey = KeysOfUnion<FormField>;
type FormFieldOption = KeysOfUnion<FormField extends infer F ? F extends { options?: infer O } ? NonNullable<O> : never : never>;

/** `editor.*` members shared by browser and board pages; `window.screen` has them too, unless `SCREEN_OPTIONS` differs. */
const AUTOMATION_OPTIONS: Readonly<Record<string, IOptionEntry>> = {
    focus: { at: 1, names: { tabId: true, nth: true, timeout: true, force: true } satisfies OptionNames<IAutomationMethods["focus"], 1> },
    check: { at: 1, names: { tabId: true, nth: true, timeout: true, force: true, position: true, modifiers: true, hoverFirst: true, synthetic: true } satisfies OptionNames<IAutomationMethods["check"], 1> },
    uncheck: { at: 1, names: { tabId: true, nth: true, timeout: true, force: true, position: true, modifiers: true, hoverFirst: true, synthetic: true } satisfies OptionNames<IAutomationMethods["uncheck"], 1> },
    click: { at: 1, names: { tabId: true, button: true, clickCount: true, nativeMenu: true, modifiers: true, position: true, force: true, hoverFirst: true, checkClick: true, synthetic: true, nth: true, timeout: true } satisfies OptionNames<IAutomationMethods["click"] | IBoardEditor["click"], 1> },
    hover: { at: 1, names: { tabId: true, position: true, modifiers: true, force: true, synthetic: true, nth: true, timeout: true } satisfies OptionNames<IAutomationMethods["hover"], 1> },
    type: { at: 2, names: { tabId: true, slowly: true, submit: true, synthetic: true, nth: true, timeout: true, force: true } satisfies OptionNames<IAutomationMethods["type"], 2> },
    clear: { at: 1, names: { tabId: true, slowly: true, submit: true, synthetic: true, nth: true, timeout: true, force: true } satisfies OptionNames<IAutomationMethods["clear"], 1> },
    select: { at: 2, names: { tabId: true, nth: true, timeout: true, force: true } satisfies OptionNames<IAutomationMethods["select"], 2> },
    pressKey: { at: 1, names: { tabId: true, target: true, nth: true, timeout: true, synthetic: true, focus: true } satisfies OptionNames<IAutomationMethods["pressKey"], 1> },
    keyDown: { at: 1, names: { tabId: true, target: true, nth: true, timeout: true, synthetic: true, focus: true } satisfies OptionNames<IAutomationMethods["keyDown"], 1> },
    keyUp: { at: 1, names: { tabId: true, target: true, nth: true, timeout: true, synthetic: true, focus: true } satisfies OptionNames<IAutomationMethods["keyUp"], 1> },
    count: { at: 1, names: { nth: true, tabId: true } satisfies OptionNames<IAutomationMethods["count"], 1> },
    isVisible: { at: 1, names: { nth: true, tabId: true } satisfies OptionNames<IAutomationMethods["isVisible"], 1> },
    isEnabled: { at: 1, names: { nth: true, tabId: true } satisfies OptionNames<IAutomationMethods["isEnabled"], 1> },
    isChecked: { at: 1, names: { nth: true, tabId: true } satisfies OptionNames<IAutomationMethods["isChecked"], 1> },
    innerText: { at: 1, names: { nth: true, tabId: true } satisfies OptionNames<IAutomationMethods["innerText"], 1> },
    allInnerTexts: { at: 1, names: { nth: true, tabId: true } satisfies OptionNames<IAutomationMethods["allInnerTexts"], 1> },
    boundingBox: { at: 1, names: { nth: true, tabId: true } satisfies OptionNames<IAutomationMethods["boundingBox"], 1> },
    query: { at: 1, names: { nth: true, tabId: true, fields: true } satisfies OptionNames<IAutomationMethods["query"], 1> },
    waitForFunction: { at: 1, names: { args: true, timeout: true, polling: true, tabId: true } satisfies OptionNames<IAutomationMethods["waitForFunction"], 1> },
    evaluate: { at: 1, names: { tabId: true, args: true } satisfies OptionNames<IAutomationMethods["evaluate"], 1> },
    waitFor: { at: 0, names: { selector: true, state: true, text: true, textGone: true, time: true, timeout: true, tabId: true } satisfies OptionNames<IAutomationMethods["waitFor"], 0> },
    snapshot: { at: 0, names: { tabId: true, root: true, interactive: true, maxNodes: true, maxChars: true, values: true } satisfies OptionNames<IAutomationMethods["snapshot"], 0> },
    clickAt: { at: 1, names: { tabId: true, button: true, clickCount: true, nativeMenu: true } satisfies OptionNames<IAutomationMethods["clickAt"] | IBoardEditor["clickAt"], 1> },
    dragTo: { at: 1, names: { tabId: true, button: true, clickCount: true, nativeMenu: true, steps: true, holdMs: true } satisfies OptionNames<IAutomationMethods["dragTo"] | IBoardEditor["dragTo"], 1> },
    mouseDown: { at: 1, names: { tabId: true, nth: true, timeout: true, force: true, position: true, modifiers: true, button: true, nativeMenu: true } satisfies OptionNames<IAutomationMethods["mouseDown"], 1> },
    mouseUp: { at: 1, names: { tabId: true, nth: true, timeout: true, force: true, position: true, modifiers: true, button: true, nativeMenu: true } satisfies OptionNames<IAutomationMethods["mouseUp"], 1> },
    mouseMove: { at: 1, names: { tabId: true, nth: true, timeout: true, force: true, position: true, modifiers: true, button: true, nativeMenu: true, steps: true } satisfies OptionNames<IAutomationMethods["mouseMove"], 1> },
    wheel: { at: 2, names: { tabId: true, nth: true, timeout: true, force: true, modifiers: true, position: true } satisfies OptionNames<IAutomationMethods["wheel"], 2> },
    drag: { at: 2, names: { tabId: true, position: true, targetPosition: true, modifiers: true, force: true, nth: true, timeout: true, steps: true, holdMs: true } satisfies OptionNames<IAutomationMethods["drag"], 2> },
    setInputFiles: { at: 2, names: { tabId: true } satisfies OptionNames<IAutomationMethods["setInputFiles"], 2> },
    screenshot: { at: 0, names: { tabId: true, target: true, fullPage: true, format: true, quality: true, nth: true, timeout: true } satisfies OptionNames<IAutomationMethods["screenshot"], 0> },
    networkRequests: { at: 0, names: { tabId: true, includeBodies: true, maxBodyBytes: true } satisfies OptionNames<IAutomationMethods["networkRequests"] | IBoardEditor["networkRequests"], 0> },
    waitForResponse: { at: 1, names: { timeout: true, tabId: true, includeBody: true, maxBodyBytes: true } satisfies OptionNames<IAutomationMethods["waitForResponse"] | IBoardEditor["waitForResponse"], 1> },
    consoleMessages: { at: 0, names: { tabId: true, since: true, level: true } satisfies OptionNames<IAutomationMethods["consoleMessages"] | IBoardEditor["consoleMessages"], 0> },
    pageErrors: { at: 0, names: { tabId: true } satisfies OptionNames<IAutomationMethods["pageErrors"] | IBoardEditor["pageErrors"], 0> },
    fillForm: {
        at: 0,
        names: { name: true, locator: true, action: true, value: true, options: true } satisfies Record<FormFieldKey, true>,
        each: { tabId: true, slowly: true, submit: true, synthetic: true, nth: true, timeout: true, force: true, position: true, modifiers: true, hoverFirst: true } satisfies Record<FormFieldOption, true>,
    },
};

/** `editor.*` members of one kind of editor, or shared by browser and board pages. */
const EDITOR_OPTIONS: Readonly<Record<string, IOptionEntry>> = {
    navigateAndWait: { at: 1, names: { waitUntil: true, timeout: true, tabId: true } satisfies OptionNames<IBrowserEditor["navigateAndWait"], 1> },
    back: { at: 0, names: { waitUntil: true, timeout: true, tabId: true } satisfies OptionNames<IBrowserEditor["back"], 0> },
    forward: { at: 0, names: { waitUntil: true, timeout: true, tabId: true } satisfies OptionNames<IBrowserEditor["forward"], 0> },
    reload: { at: 0, names: { waitUntil: true, timeout: true, tabId: true } satisfies OptionNames<IBrowserEditor["reload"] | IBoardEditor["reload"], 0> },
    waitForNavigation: { at: 0, names: { waitUntil: true, timeout: true, tabId: true } satisfies OptionNames<IBrowserEditor["waitForNavigation"], 0> },
    waitForURL: { at: 1, names: { waitUntil: true, timeout: true, tabId: true } satisfies OptionNames<IBrowserEditor["waitForURL"], 1> },
    waitForSelector: { at: 1, names: { state: true, timeout: true, tabId: true } satisfies OptionNames<IBrowserEditor["waitForSelector"], 1> },
    getText: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["getText"], 1> },
    getValue: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["getValue"], 1> },
    getHtml: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["getHtml"], 1> },
    exists: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["exists"], 1> },
    getAttribute: { at: 2, names: { tabId: true } satisfies OptionNames<IBrowserEditor["getAttribute"], 2> },
    fullscreen: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["fullscreen"], 1> },
    addInitScript: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["addInitScript"], 1> },
    removeInitScript: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["removeInitScript"], 1> },
    unroute: { at: 1, names: { tabId: true } satisfies OptionNames<IBrowserEditor["unroute"], 1> },
    handleDialog: { at: 2, names: { tabId: true } satisfies OptionNames<IBrowserEditor["handleDialog"] | IBoardEditor["handleDialog"], 2> },
    exitFullscreen: { at: 0, names: { tabId: true } satisfies OptionNames<IBrowserEditor["exitFullscreen"], 0> },
    unrouteAll: { at: 0, names: { tabId: true } satisfies OptionNames<IBrowserEditor["unrouteAll"], 0> },
    storageState: { at: 0, names: { tabId: true } satisfies OptionNames<IBrowserEditor["storageState"], 0> },
    clearInitScripts: { at: 0, names: { tabId: true } satisfies OptionNames<IBrowserEditor["clearInitScripts"], 0> },
    clearViewport: { at: 0, names: { tabId: true } satisfies OptionNames<IBrowserEditor["clearViewport"], 0> },
    dialogs: { at: 0, names: { tabId: true, policy: true } satisfies OptionNames<IBrowserEditor["dialogs"] | IBoardEditor["dialogs"], 0> },
    route: { at: 2, names: { times: true, method: true, resourceTypes: true, tabId: true } satisfies OptionNames<IBrowserEditor["route"], 2> },
    waitForDownload: { at: 0, names: { timeout: true } satisfies OptionNames<IBrowserEditor["waitForDownload"], 0> },
    setViewport: { at: 0, names: { tabId: true, width: true, height: true, deviceScaleFactor: true } satisfies OptionNames<IBrowserEditor["setViewport"], 0> },
    attachTestExtension: { at: 0, names: { host: true, name: true, scriptPath: true, source: true, params: true } satisfies OptionNames<IBrowserEditor["attachTestExtension"], 0> },
    "clock.install": { at: 0, names: { now: true } satisfies OptionNames<IBrowserClock["install"], 0> },
    "storage.clear": { at: 0, names: { prefix: true, area: true } satisfies OptionNames<IBrowserStorage["clear"], 0> },
    "storage.set": { at: 2, names: { area: true } satisfies OptionNames<IBrowserStorage["set"], 2> },
    read: { at: 0, names: { maxDimension: true } satisfies OptionNames<IImageEditor["read"], 0> },
    publish: { at: 0, names: { sourceKey: true, include: true, pullRequest: true } satisfies OptionNames<IBoardInfoEditor["publish"], 0> },
    // The Log View's push(entry) takes a free-form object, so only an object with `include` is Board Info's.
    push: { at: 0, marker: "include", names: { include: true, message: true, pullRequest: true } satisfies OptionNames<IBoardInfoEditor["push"], 0> },
    release: { at: 0, names: { include: true, version: true, notes: true, pullRequest: true } satisfies OptionNames<IBoardInfoEditor["release"], 0> },
    updateLink: { at: 1, names: { title: true, category: true, url: true } satisfies OptionNames<ILinkEditor["updateLink"], 1> },
};

/** Where `window.screen` declares its own signature. */
const SCREEN_OPTIONS: Readonly<Record<string, IOptionEntry>> = {
    snapshot: { at: 0, names: { tabId: true, root: true, interactive: true, maxNodes: true, maxChars: true, values: true } satisfies OptionNames<IWindowScreen["snapshot"], 0> },
    click: { at: 1, names: { tabId: true, button: true, clickCount: true, nativeMenu: true, modifiers: true, position: true, force: true, hoverFirst: true, synthetic: true, nth: true, timeout: true } satisfies OptionNames<IWindowScreen["click"], 1> },
    clickAt: { at: 1, names: {} satisfies OptionNames<IWindowScreen["clickAt"], 1> },
    dragTo: { at: 1, names: { steps: true, holdMs: true } satisfies OptionNames<IWindowScreen["dragTo"], 1> },
    mouseDown: { at: 1, names: { nth: true, timeout: true, force: true, position: true, modifiers: true, button: true, nativeMenu: true } satisfies OptionNames<IWindowScreen["mouseDown"], 1> },
    mouseUp: { at: 1, names: { nth: true, timeout: true, force: true, position: true, modifiers: true, button: true, nativeMenu: true } satisfies OptionNames<IWindowScreen["mouseUp"], 1> },
    mouseMove: { at: 1, names: { nth: true, timeout: true, force: true, position: true, modifiers: true, button: true, nativeMenu: true, steps: true } satisfies OptionNames<IWindowScreen["mouseMove"], 1> },
    wheel: { at: 2, names: { nth: true, timeout: true, force: true, modifiers: true, position: true } satisfies OptionNames<IWindowScreen["wheel"], 2> },
    drag: { at: 2, names: { tabId: true, position: true, targetPosition: true, modifiers: true, force: true, nth: true, timeout: true, steps: true, holdMs: true } satisfies OptionNames<IWindowScreen["drag"], 2> },
    evaluate: { at: 1, names: { tabId: true, args: true } satisfies OptionNames<IWindowScreen["evaluate"], 1> },
    screenshot: { at: 0, names: { tabId: true, target: true, fullPage: true, format: true, quality: true, nth: true, timeout: true } satisfies OptionNames<IWindowScreen["screenshot"], 0> },
    networkRequests: { at: 0, names: { tabId: true } satisfies OptionNames<IWindowScreen["networkRequests"], 0> },
    waitForResponse: { at: 1, names: { timeout: true, tabId: true, includeBody: true, maxBodyBytes: true } satisfies OptionNames<IWindowScreen["waitForResponse"], 1> },
    consoleMessages: { at: 0, names: { tabId: true, since: true, level: true } satisfies OptionNames<IWindowScreen["consoleMessages"], 0> },
    pageErrors: { at: 0, names: { tabId: true } satisfies OptionNames<IWindowScreen["pageErrors"], 0> },
};

/** Every other member, by its full path. */
const ROOT_OPTIONS: Readonly<Record<string, IOptionEntry>> = {
    "pages.navigatePageTo": { at: 2, names: { revealLine: true, highlightText: true, forceTextEditor: true } satisfies OptionNames<IPageCollection["navigatePageTo"], 2> },
    "pages.openDiff": { at: 0, names: { firstPath: true, secondPath: true } satisfies OptionNames<IPageCollection["openDiff"], 0> },
    "pages.showMcpInspectorPage": { at: 0, names: { url: true, name: true, autoConnect: true } satisfies OptionNames<IPageCollection["showMcpInspectorPage"], 0> },
    "pages.showToolsHubPage": { at: 0, names: { tab: true } satisfies OptionNames<IPageCollection["showToolsHubPage"], 0> },
    "pages.showBrowserPage": { at: 0, names: { profileName: true, incognito: true, tor: true, url: true } satisfies OptionNames<IPageCollection["showBrowserPage"], 0> },
    "pages.openUrlInBrowserTab": { at: 1, names: { incognito: true, profileName: true, external: true } satisfies OptionNames<IPageCollection["openUrlInBrowserTab"], 1> },
    "pages.openUrl": { at: 1, names: { editor: true } satisfies OptionNames<IPageCollection["openUrl"], 1> },
    "fs.watch": { at: 2, names: { recursive: true, debounceMs: true } satisfies OptionNames<IFileSystem["watch"], 2> },
    "fs.showOpenDialog": { at: 0, names: { title: true, defaultPath: true, filters: true, multiSelect: true } satisfies OptionNames<IFileSystem["showOpenDialog"], 0> },
    "fs.showSaveDialog": { at: 0, names: { title: true, defaultPath: true, filters: true } satisfies OptionNames<IFileSystem["showSaveDialog"], 0> },
    "fs.showFolderDialog": { at: 0, names: { title: true, defaultPath: true } satisfies OptionNames<IFileSystem["showFolderDialog"], 0> },
    "proc.execute": { at: 1, names: { cwd: true, env: true, shell: true, name: true } satisfies OptionNames<IProc["execute"], 1> },
    "ui.confirm": { at: 1, names: { title: true, buttons: true, defaultButton: true } satisfies OptionNames<IUserInterface["confirm"], 1> },
    "ui.input": { at: 1, names: { title: true, value: true, buttons: true, selectAll: true } satisfies OptionNames<IUserInterface["input"], 1> },
    "ui.password": { at: 0, names: { mode: true, message: true } satisfies OptionNames<IUserInterface["password"], 0> },
    "ui.notify": { at: 2, names: { persistent: true } satisfies OptionNames<IUserInterface["notify"], 2> },
    "ui.textDialog": { at: 0, names: { title: true, text: true, buttons: true, readOnly: true, options: true, width: true, height: true } satisfies OptionNames<IUserInterface["textDialog"], 0> },
    "ui.highlightElement": { at: 2, names: { text: true, title: true, all: true, scroll: true, id: true } satisfies OptionNames<IUserInterface["highlightElement"], 2> },
    "ui.guide.step": { at: 2, names: { buttons: true, timeoutMs: true } },
    "window.moveToDisplay": { at: 1, names: { maximize: true, fullscreen: true } satisfies OptionNames<IWindow["moveToDisplay"], 1> },
    "window.screen.recording.start": { at: 0, names: { region: true, openPlayer: true, hideStatusChrome: true } satisfies OptionNames<IWindowRecording["start"], 0> },
    "boards.copyUiKit": { at: 1, names: { packages: true, update: true } satisfies OptionNames<IBoards["copyUiKit"], 1> },
    "boards.createShortcut": { at: 1, names: { linkPath: true, overwrite: true } satisfies OptionNames<IBoards["createShortcut"], 1> },
    "boards.downloadPublished": { at: 1, names: { dir: true, version: true, sourceKey: true } satisfies OptionNames<IBoards["downloadPublished"], 1> },
    "boards.installPublished": { at: 1, names: { dir: true, version: true, sourceKey: true } satisfies OptionNames<IBoards["installPublished"], 1> },
    "capabilities.handlers": { at: 1, names: { mime: true, representation: true } satisfies OptionNames<ICapabilities["handlers"], 1> },
    "languages.get": { at: 2, names: { offset: true, limit: true } satisfies OptionNames<ILanguages["get"], 2> },
    "languages.english": { at: 1, names: { offset: true, limit: true } satisfies OptionNames<ILanguages["english"], 1> },
    "languages.save": { at: 1, names: { merge: true } satisfies OptionNames<ILanguages["save"], 1> },
    "menuFolders.add": { at: 0, names: { name: true, path: true, files: true } satisfies OptionNames<IMenuFolders["add"], 0> },
    "siteExtensions.create": { at: 1, names: { name: true, hosts: true, fetchHosts: true, requestRules: true, description: true } satisfies OptionNames<ISiteExtensions["create"], 1> },
    "siteExtensions.catalog.install": { at: 1, names: { sourceKey: true, version: true } satisfies OptionNames<ISiteExtensions["catalog"]["install"], 1> },
    "tools.catalog.install": { at: 1, names: { sourceKey: true, version: true } satisfies OptionNames<ITools["catalog"]["install"], 1> },
    "script.result": { at: 1, names: { timeoutMs: true } },
};

/** The hidden Playwright names of a browser page that pass options on: the member they call, and where they take them. */
const ALIAS_OPTIONS: Readonly<Record<string, { readonly to: string; readonly at: number }>> = {
    dblclick: { to: "click", at: 1 },
    fill: { to: "type", at: 2 },
    press: { to: "pressKey", at: 1 },
    goto: { to: "navigateAndWait", at: 1 },
    selectOption: { to: "select", at: 2 },
    setChecked: { to: "check", at: 2 },
    textContent: { to: "getText", at: 1 },
    inputValue: { to: "getValue", at: 1 },
    goBack: { to: "back", at: 0 },
    goForward: { to: "forward", at: 0 },
};

const EDITOR_PREFIX = "editor.";
const SCREEN_PREFIX = "window.screen.";

/** Call path key to entry. A later line replaces an earlier one for the same key. */
const OPTIONS: ReadonlyMap<string, IOptionEntry> = (() => {
    const table = new Map<string, IOptionEntry>();
    const add = (prefix: string, entries: Readonly<Record<string, IOptionEntry>>): void => {
        for (const [name, entry] of Object.entries(entries)) table.set(prefix + name, entry);
    };
    add(EDITOR_PREFIX, AUTOMATION_OPTIONS);
    add(SCREEN_PREFIX, AUTOMATION_OPTIONS);
    add(EDITOR_PREFIX, EDITOR_OPTIONS);
    add(SCREEN_PREFIX, SCREEN_OPTIONS);
    add("", ROOT_OPTIONS);
    for (const [alias, { to, at }] of Object.entries(ALIAS_OPTIONS)) {
        const entry = table.get(EDITOR_PREFIX + to);
        if (entry) table.set(EDITOR_PREFIX + alias, { ...entry, at });
    }
    return table;
})();

const MAX_NAMES_PER_OBJECT = 5;
const MAX_NAME_LENGTH = 40;

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (!value || typeof value !== "object") return false;
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === null || Object.getPrototypeOf(prototype) === null;
}

function editDistance(left: string, right: string): number {
    let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
    for (let i = 1; i <= left.length; i++) {
        const current = [i];
        for (let j = 1; j <= right.length; j++) {
            current.push(Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1)));
        }
        previous = current;
    }
    return previous[right.length];
}

/**
 * The library's rule for a mistyped member name, which it does not export: the same name in another case, else one
 * edit, or two for a name of 5 characters or more. All equally good names, at most 3.
 */
function nearNames(name: string, names: readonly string[]): string[] {
    const sameButCase = names.filter((candidate) => candidate.toLowerCase() === name.toLowerCase());
    if (sameButCase.length) return sameButCase;
    const limit = name.length >= 5 ? 2 : 1;
    const scored = names
        .filter((candidate) => Math.abs(candidate.length - name.length) <= limit)
        .map((candidate) => ({ candidate, distance: editDistance(name, candidate) }))
        .filter(({ distance }) => distance <= limit);
    const best = Math.min(...scored.map(({ distance }) => distance));
    return scored.filter(({ distance }) => distance === best).slice(0, 3).map(({ candidate }) => candidate);
}

/** A name of the caller, safe to print: no invisible format characters, bounded, quoted. */
function quoted(name: string): string {
    const characters = Array.from(name.replace(/\p{Cf}/gu, ""));
    return JSON.stringify(characters.length > MAX_NAME_LENGTH ? `${characters.slice(0, MAX_NAME_LENGTH).join("")}…` : characters.join(""));
}

/** The sentences about the keys of one object that `known` does not hold. `subject` names the member or field. */
function unknownKeyLines(value: Record<string, unknown>, known: IOptionEntry["names"], subject: string): string[] {
    const unknown = Object.keys(value).filter((key) => !Object.prototype.hasOwnProperty.call(known, key));
    if (unknown.length === 0) return [];
    const names = Object.keys(known);
    const lines: string[] = [];
    const rest: string[] = [];
    for (const key of unknown.slice(0, MAX_NAMES_PER_OBJECT)) {
        const near = nearNames(key, names);
        if (near.length === 0) rest.push(quoted(key));
        else lines.push(`Unknown option ${quoted(key)} for ${subject}. Did you mean ${near.map((name) => `"${name}"`).join(" or ")}?`);
    }
    const more = unknown.length - MAX_NAMES_PER_OBJECT;
    const andMore = more > 0 ? ` and ${more} more` : "";
    if (rest.length) {
        const list = names.length ? `. Its options: ${names.join(", ")}.` : ", which takes no options.";
        lines.push(`Unknown option${rest.length > 1 || more > 0 ? "s" : ""} ${rest.join(", ")}${andMore} for ${subject}${list}`);
    } else if (more > 0) {
        lines.push(`${more} more unknown options for ${subject}.`);
    }
    return lines;
}

/** The sentences for one call: `method` is the name the caller used. */
function callLines(entry: IOptionEntry, method: string, args: readonly unknown[]): string[] {
    const value = args[entry.at];
    if (entry.each) {
        if (!Array.isArray(value)) return [];
        const each = entry.each;
        return value.flatMap((item, index) => {
            if (!isPlainObject(item)) return [];
            const subject = `${method} field ${index + 1}`;
            return [
                ...unknownKeyLines(item, entry.names, subject),
                ...(isPlainObject(item.options) ? unknownKeyLines(item.options, each, subject) : []),
            ];
        });
    }
    if (!isPlainObject(value)) return [];
    if (entry.marker && !Object.prototype.hasOwnProperty.call(value, entry.marker)) return [];
    return unknownKeyLines(value, entry.names, method);
}

/**
 * The warning for option names that a call on `path` passes and its members do not know, or undefined. Every call
 * on the path is checked: inline literals, and `args` for the last segment.
 */
export function unknownOptionsWarning(path: string, args?: readonly unknown[]): string | undefined {
    const target = parseCallTarget(path);
    if (!target) return undefined;
    const { segments, rootName, afterHost } = target;
    const prefix = !afterHost ? "" : rootName === "window" ? SCREEN_PREFIX : EDITOR_PREFIX;
    const tail: readonly PathSegment[] = afterHost ?? segments;
    const names: string[] = [];
    const lines: string[] = [];
    for (let index = 0; index < tail.length; index++) {
        const segment = tail[index];
        // No key holds an index, and `editor.app` is a model of the board's or the web page's own.
        if (segment.type !== "member" && segment.type !== "call") break;
        if (index === 0 && prefix === EDITOR_PREFIX && segment.name === "app") break;
        names.push(segment.name);
        const callArgs = index === tail.length - 1 && Array.isArray(args)
            ? args
            : segment.type === "call" ? segment.args : undefined;
        const entry = callArgs && OPTIONS.get(prefix + names.join("."));
        if (entry) lines.push(...callLines(entry, segment.name, callArgs));
    }
    return lines.length ? lines.join("\n") : undefined;
}

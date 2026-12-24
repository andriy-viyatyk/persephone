import type { BoardBootContext, BoardThemePalette } from "../ipc/board-bridge/boot";
import type { MainPortChannel } from "./main-port-channel";
import { Listeners } from "./primitives";
import { cloneBoardJson } from "../shared/board/board-theme-json";
import type { BoardThemeMethod } from "../shared/board/board-call-route";
import type { ThemeDefinition, ThemeDraft, ContrastReport, CustomThemeFile, CustomThemeBase } from "../renderer/api/types/themes";

type BoardThemes = {
    list(): Promise<ThemeDefinition[]>;
    get(id: string): Promise<ThemeDefinition | null>;
    current(): Promise<ThemeDefinition>;
    derive(base: CustomThemeBase, isDark?: boolean | null): Promise<ThemeDefinition>;
    contrast(input: ThemeDefinition | CustomThemeFile | ThemeDraft): Promise<ContrastReport>;
    fork(id: string): Promise<ThemeDraft>;
    file(id: string): Promise<CustomThemeFile | null>;
    save(draft: ThemeDraft): Promise<CustomThemeFile>;
    rename(id: string, name: string): Promise<CustomThemeFile>;
    delete(id: string): Promise<void>;
    apply(id: string): Promise<void>;
    preview(draft: ThemeDraft): Promise<ThemeDefinition>;
    endPreview(): Promise<void>;
};

/** Type only: fails to compile when `BoardThemes` and the host's list of theme methods differ. */
type Assert<T extends never> = T;
export type BoardThemesDrift = Assert<Exclude<keyof BoardThemes, BoardThemeMethod> | Exclude<BoardThemeMethod, keyof BoardThemes>>;

export function createThemesApi(deps: { mainPort: MainPortChannel; boot: BoardBootContext; invalidateIcons: () => void }) {
    const { mainPort, boot, invalidateIcons } = deps;
    const prefix = "--p-graph-";
    const withGraphPalette = (palette: BoardThemePalette): BoardThemePalette => {
        const graph: Record<string, string> = {};
        for (const [name, value] of Object.entries(palette.vars || {})) {
            if (!name.startsWith(prefix)) continue;
            graph[name.slice(prefix.length).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())] = value;
        }
        return { ...palette, graph };
    };
    let currentTheme = withGraphPalette(boot.theme);
    const tokens: Record<string, string> = boot.tokens;
    const themeListeners = new Listeners<[BoardThemePalette]>("persephone.onThemeChange callback error:", { replay: () => [currentTheme] });
    function boardThemeCall<T>(method: string, args: unknown[] = []): Promise<T> {
        let safeArgs: unknown[];
        try { safeArgs = cloneBoardJson(args); }
        catch (error: unknown) { return Promise.reject(error); }
        return mainPort.call(`themes.${method}`, { args: safeArgs }).then((result) => cloneBoardJson(result) as T);
    }
    const themes: BoardThemes = {
        list: () => boardThemeCall("list"),
        get: (id) => boardThemeCall("get", [id]),
        current: () => boardThemeCall("current"),
        derive: (base, isDark) => boardThemeCall("derive", isDark === undefined ? [base] : [base, isDark]),
        contrast: (input) => boardThemeCall<ContrastReport>("contrast", [input]),
        fork: (id) => boardThemeCall("fork", [id]),
        file: (id) => boardThemeCall("file", [id]),
        save: (draft) => boardThemeCall("save", [draft]),
        rename: (id, name) => boardThemeCall("rename", [id, name]),
        delete: (id) => boardThemeCall("delete", [id]),
        apply: (id) => boardThemeCall("apply", [id]),
        preview: (draft) => boardThemeCall("preview", [draft]),
        endPreview: () => boardThemeCall("endPreview"),
    };
    const applyVars = (vars: Record<string, string>): void => {
        const root = document?.documentElement;
        if (!root) return;
        for (const [name, value] of Object.entries(vars)) root.style.setProperty(name, value);
    };
    mainPort.on("theme", (payload) => {
        invalidateIcons();
        currentTheme = withGraphPalette(payload.palette);
        applyVars(currentTheme.vars);
        themeListeners.emit(currentTheme);
    });
    return {
        api: {
            themes,
            get theme(): BoardThemePalette { return currentTheme; },
            getTheme(): BoardThemePalette { return currentTheme; },
            tokens: Object.freeze({ ...tokens }),
            getTokens(): Record<string, string> { return tokens; },
            onThemeChange(callback: (theme: BoardThemePalette) => void): () => void { return themeListeners.add(callback); },
        },
    };
}

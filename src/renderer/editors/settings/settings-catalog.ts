import type { MessageKey } from "../../../shared/i18n/en";
import type { AppSettingsKey } from "../../api/settings-schema";
import type { IOwnedView } from "../../uikit/shared/vanilla-view";
import { isLinux } from "../../../shared/platform";
import { getPlatformFeature } from "../../../shared/platform-features";

const computerCancellationFeature = getPlatformFeature("audio.computerCancellation");
const computerCancellationDescription = computerCancellationFeature.available
    ? "Computer-audio cancellation is available on this platform."
    : "reason" in computerCancellationFeature ? computerCancellationFeature.reason : "";

export interface SettingsCatalogRow {
    readonly key: AppSettingsKey | "site-extensions" | "board-catalogs";
    readonly label: string;
    readonly purpose: string;
    readonly where?: string;
}

export interface SettingsCatalogSection {
    readonly groupId: string;
    readonly groupTitleKey: MessageKey;
    readonly id: string;
    readonly titleKey: MessageKey;
    readonly description: string;
    readonly elementName: string;
    readonly panelName: string;
    readonly where: string;
    readonly rows: readonly SettingsCatalogRow[];
}

export interface SettingsSectionDescriptor {
    readonly catalog: SettingsCatalogSection;
    readonly create: () => IOwnedView;
    readonly titleKey: MessageKey;
    readonly helpKey?: MessageKey;
    readonly headerPlacement: "section" | "wrapper";
}

interface SettingsSectionHeaderMetadata {
    readonly titleKey: MessageKey;
    readonly helpKey?: MessageKey;
    readonly headerPlacement: "section" | "wrapper";
}

export const SETTINGS_SECTION_HEADER_METADATA: Readonly<Record<string, SettingsSectionHeaderMetadata>> = {
    theme: { titleKey: "settings.groupTitleTheme", headerPlacement: "section" },
    language: { titleKey: "settings.groupTitleLanguage", helpKey: "settings.languageDescription", headerPlacement: "section" },
    "window-behavior": { titleKey: "settings.groupTitleWindowBehavior", helpKey: "settings.windowBehaviorDescription", headerPlacement: "section" },
    "voice-typing": { titleKey: "settings.voiceTypingSettingTitle", helpKey: "settings.voiceTypingSettingDescription", headerPlacement: "section" },
    "microphone-audio": { titleKey: "settings.microphoneTitle", helpKey: "settings.microphoneDescription", headerPlacement: "section" },
    clipboard: { titleKey: "settings.groupTitleClipboard", helpKey: "settings.clipboardDescription", headerPlacement: "section" },
    terminal: { titleKey: "settings.groupTitleTerminal", helpKey: isLinux ? "settings.terminalLinuxDescription" : "settings.terminalDescription", headerPlacement: "section" },
    "file-search": { titleKey: "settings.groupTitleFileSearch", headerPlacement: "section" },
    "editor-behavior": { titleKey: "settings.groupTitleEditorBehavior", helpKey: "settings.editorBehaviorDescription", headerPlacement: "section" },
    "script-library": { titleKey: "settings.groupTitleScriptLibrary", helpKey: "settings.scriptLibraryDescription", headerPlacement: "section" },
    "video-player": { titleKey: "settings.groupTitleVideoPlayer", helpKey: "settings.videoPlayerDescription", headerPlacement: "section" },
    "site-extensions": { titleKey: "settings.groupTitleSiteExtensions", helpKey: "settings.siteExtensionsAgentDescription", headerPlacement: "section" },
    "browser-profiles": { titleKey: "settings.groupTitleBrowserProfiles", helpKey: "settings.browserProfilesDescription", headerPlacement: "section" },
    "default-browser": { titleKey: "settings.groupTitleDefaultBrowser", helpKey: isLinux ? "settings.defaultBrowserLinuxDescription" : "settings.defaultBrowserDescription", headerPlacement: "wrapper" },
    "link-behavior": { titleKey: "settings.groupTitleLinks", helpKey: "settings.linksIntroduction", headerPlacement: "wrapper" },
    mcp: { titleKey: "settings.mcpTitle", helpKey: "settings.mcpDescription", headerPlacement: "section" },
    "git-integration": { titleKey: "settings.groupTitleGitIntegration", helpKey: "settings.gitHelp", headerPlacement: "section" },
    "board-catalogs": { titleKey: "settings.groupTitleBoardCatalogs", helpKey: "settings.boardCatalogsDescription", headerPlacement: "section" },
    "board-vars": { titleKey: "settings.groupTitleBoardVars", helpKey: "settings.boardVarsDescription", headerPlacement: "section" },
};

export function createSettingsSectionDescriptors(
    factories: Readonly<Record<string, () => IOwnedView>>,
): SettingsSectionDescriptor[] {
    return getAvailableSettingsCatalog().map((catalog) => {
        const metadata = SETTINGS_SECTION_HEADER_METADATA[catalog.id];
        const create = factories[catalog.id];
        if (!metadata) throw new Error(`No Settings section header registered for ${catalog.id}.`);
        if (!create) throw new Error(`No Settings section view registered for ${catalog.id}.`);
        return { catalog, create, ...metadata };
    });
}

export function getAvailableSettingsCatalog(): readonly SettingsCatalogSection[] {
    return SETTINGS_CATALOG.filter((catalog) => {
        if (catalog.id === "default-browser") return getPlatformFeature("desktop.defaultBrowser").available;
        if (catalog.id === "clipboard") return getPlatformFeature("clipboard.history").available;
        return true;
    });
}

export const SETTINGS_CATALOG: readonly SettingsCatalogSection[] = [
    {
        groupId: "general",
        groupTitleKey: "settings.groupGeneral",
        id: "theme",
        titleKey: "settings.groupTitleTheme",
        description: "Application appearance and color theme.",
        elementName: "settings-section-theme",
        panelName: "settings-panel-theme",
        where: "Settings > General > Theme",
        rows: [
            { key: "theme", label: "Theme", purpose: "Application color theme; the available dark and light themes are selected here." },
            { key: "theme.default-dark", label: "Default dark theme", purpose: "Theme id behind the header Dark quick-switch button. Mark a theme via its tile context menu in the Theme section; a missing id falls back to persephone automatically without being rewritten." },
            { key: "theme.default-light", label: "Default light theme", purpose: "Theme id behind the header Light quick-switch button. Mark a theme via its tile context menu in the Theme section; a missing id falls back to persephone-light automatically without being rewritten." },
        ],
    },
    {
        groupId: "general",
        groupTitleKey: "settings.groupGeneral",
        id: "language",
        titleKey: "settings.groupTitleLanguage",
        description: "Choose the language used by Persephone.",
        elementName: "settings-section-language",
        panelName: "settings-panel-language",
        where: "Settings > General > Language",
        rows: [
            { key: "language", label: "Language", purpose: "Application language; use auto to follow system preferences or a BCP-47 language code. Changes apply after reloading windows." },
        ],
    },
    {
        groupId: "general",
        groupTitleKey: "settings.groupGeneral",
        id: "window-behavior",
        titleKey: "settings.groupTitleWindowBehavior",
        description: "Controls what happens when the last Persephone window closes.",
        elementName: "settings-section-window-behavior",
        panelName: "settings-panel-window-behavior",
        where: "Settings > General > Window Behavior",
        rows: [
            { key: "window.close-to-tray", label: "Close to tray", purpose: "Whether closing the last window hides Persephone in the tray or quits it." },
        ],
    },
    {
        groupId: "general",
        groupTitleKey: "settings.groupGeneral",
        id: "voice-typing",
        titleKey: "settings.voiceTypingSettingTitle",
        description: "Configure the shortcut used for speech transcription into the focused input.",
        elementName: "settings-section-voice-typing",
        panelName: "settings-panel-voice-typing",
        where: "Settings > General > Voice Typing",
        rows: [
            { key: "voice-typing.shortcut", label: "Voice typing shortcut", purpose: "Shortcut used to start and stop speech transcription." },
            { key: "voice-typing.translate-shortcut", label: "Translate to English shortcut", purpose: "Shortcut used to start and stop speech transcription with English output." },
            { key: "voice-typing.auto-stop-silence-ms", label: "Stop voice typing and dictation boards after silence", purpose: "Milliseconds of microphone silence before voice typing and dictation-taking boards stop." },
            { key: "voice-typing.auto-stop-inactivity-ms", label: "Stop voice typing when nothing is being transcribed", purpose: "Milliseconds without new text from the speech provider before voice typing stops. Watches transcription output rather than microphone level, so it also ends a session in a noisy room or one in which nothing was said." },
        ],
    },
    {
        groupId: "general", groupTitleKey: "settings.groupGeneral", id: "microphone-audio",
        titleKey: "settings.microphoneTitle", description: `Microphone cleaning and device resonance settings. ${computerCancellationDescription}`,
        elementName: "settings-section-microphone-audio", panelName: "settings-panel-microphone-audio",
        where: "Settings > General > Microphone Audio",
        rows: [
            { key: "microphone.clean", label: "Clean microphone audio", purpose: `Enable DTLN noise suppression. Computer sound cancellation also runs DTLN when cleaning is off. ${computerCancellationDescription}` },
            { key: "microphone.attenuation-db", label: "Attenuation limit", purpose: "Limit frame-RMS suppression in dB; zero is unlimited." },
            { key: "microphone.notches", label: "Microphone resonance", purpose: "Per-device resonance reduction frequency, Q and cut. Frequencies must be between 20 and 7999 Hz inclusive; invalid device profiles are discarded." },
        ],
    },
    {
        groupId: "general",
        groupTitleKey: "settings.groupGeneral",
        id: "clipboard",
        titleKey: "settings.groupTitleClipboard",
        description: "Configure opt-in clipboard history and its item limit.",
        elementName: "settings-section-clipboard",
        panelName: "settings-panel-clipboard",
        where: "Settings > General > Clipboard",
        rows: [
            { key: "clipboard.enabled", label: "Clipboard history", purpose: "Whether copied clipboard content is recorded for the history feature; disabled by default." },
            { key: "clipboard.max-items", label: "Maximum clipboard items", purpose: "The number of clipboard history items to retain, from 1 through 1000; invalid stored values fall back to 100." },
        ],
    },
    {
        groupId: "general",
        groupTitleKey: "settings.groupGeneral",
        id: "terminal",
        titleKey: "settings.groupTitleTerminal",
        description: isLinux ? "Choose the executable used by Open Terminal here." : "Choose the command used by Open Terminal here.",
        elementName: "settings-section-terminal",
        panelName: "settings-panel-terminal",
        where: "Settings > General > Terminal",
        rows: [
            { key: "terminal.command", label: "Terminal command", purpose: isLinux ? "Executable name or absolute path used by Open Terminal here; empty detects the first installed terminal." : "The command used by Open Terminal here; empty auto-detects pwsh, powershell, or cmd." },
        ],
    },
    {
        groupId: "general",
        groupTitleKey: "settings.groupGeneral",
        id: "file-search",
        titleKey: "settings.groupTitleFileSearch",
        description: "Choose which files content search includes and skips.",
        elementName: "settings-section-file-search",
        panelName: "settings-panel-file-search",
        where: "Settings > General > File Search",
        rows: [
            { key: "search-extensions", label: "Search extensions", purpose: "Comma-separated file extensions included in content search." },
            { key: "search-exclude", label: "Search exclusions", purpose: "Folders and globs skipped by content search." },
        ],
    },
    {
        groupId: "editors",
        groupTitleKey: "settings.groupEditors",
        id: "editor-behavior",
        titleKey: "settings.groupTitleEditorBehavior",
        description: "Choose the default word-wrapping behavior for newly shown Text Editor pages.",
        elementName: "settings-section-editor",
        panelName: "settings-panel-editor",
        where: "Settings > Editors > Editor Behavior",
        rows: [
            { key: "editor.word-wrap", label: "Text Editor word wrap", purpose: "Whether newly shown Text Editor pages start with word wrapping; existing pages keep their own persisted choice." },
        ],
    },
    {
        groupId: "editors",
        groupTitleKey: "settings.groupEditors",
        id: "script-library",
        titleKey: "settings.groupTitleScriptLibrary",
        description: "Choose the folder for saved scripts and reusable modules.",
        elementName: "settings-section-script-library",
        panelName: "settings-panel-script-library",
        where: "Settings > Editors > Script Library",
        rows: [
            { key: "script-library.path", label: "Script library path", purpose: "The folder for saved scripts and reusable modules; empty means no library is linked." },
        ],
    },
    {
        groupId: "editors",
        groupTitleKey: "settings.groupEditors",
        id: "video-player",
        titleKey: "settings.groupTitleVideoPlayer",
        description: "Configure external video decoding and the local video stream.",
        elementName: "settings-section-video-player",
        panelName: "settings-panel-video-player",
        where: "Settings > Editors > Video Player",
        rows: [
            { key: "vlc-path", label: "VLC path", purpose: isLinux ? "The VLC executable path for formats Chromium cannot decode; empty searches PATH for vlc." : "The vlc.exe path used for formats Chromium cannot decode; empty enables auto-detection." },
            { key: "video-stream.port", label: "Video stream port", purpose: "The local port used by the video streaming server." },
        ],
    },
    {
        groupId: "browser",
        groupTitleKey: "settings.groupBrowser",
        id: "site-extensions",
        titleKey: "settings.groupTitleSiteExtensions",
        description: "Review and manage site extensions that can run in browser tabs.",
        elementName: "settings-section-site-extensions",
        panelName: "settings-panel-site-extensions",
        where: "Settings > Browser > Site Extensions",
        rows: [
            { key: "site-extensions.path", label: "Site extensions folder", purpose: "Folder that holds the site extensions; empty uses the default data folder." },
            { key: "site-extensions", label: "Site extensions", purpose: "Installed and trusted counts, with a button that opens the Site extensions tab in Tools & Editors." },
        ],
    },
    {
        groupId: "browser",
        groupTitleKey: "settings.groupBrowser",
        id: "browser-profiles",
        titleKey: "settings.groupTitleBrowserProfiles",
        description: "Manage isolated browser sessions, defaults, bookmarks, and Tor.",
        elementName: "settings-section-browser-profiles",
        panelName: "settings-panel-browser-profiles",
        where: "Settings > Browser > Browser Profiles",
        rows: [
            { key: "browser-profiles", label: "Browser profiles", purpose: "Isolated browser profiles with their own cookies, storage, and cache." },
            { key: "browser-default-profile", label: "Default browser profile", purpose: "The profile used when opening a new browser tab; empty selects the built-in default." },
            { key: "browser-translate-target", label: "Translate pages into", purpose: "Target language for browser page translation; app language follows the active application language." },
            { key: "browser-default-bookmarks-file", label: "Default profile bookmarks", purpose: "The .link.json file holding bookmarks for the default browser profile." },
            { key: "browser-incognito-bookmarks-file", label: "Incognito bookmarks", purpose: "The separate .link.json bookmarks file used in incognito mode." },
            ...(getPlatformFeature("browser.windowsSso").available
                ? [{ key: "browser-windows-sso", label: "Windows single sign-on", purpose: "Send this device's Windows sign-in to Microsoft sign-in pages from browser profiles (not Incognito or Tor); off by default." } satisfies SettingsCatalogRow]
                : []),
            { key: "tor.exe-path", label: "Tor executable", purpose: isLinux ? "The Tor executable for Browser (Tor) mode; empty searches PATH for tor." : "The tor.exe path required for Browser (Tor) mode; empty disables it." },
            { key: "tor.socks-port", label: "Tor SOCKS port", purpose: "The SOCKS proxy port used by Tor." },
            { key: "tor.bookmarks-file", label: "Tor bookmarks", purpose: "The .link.json bookmarks file used for Browser (Tor) mode." },
        ],
    },
    {
        groupId: "browser",
        groupTitleKey: "settings.groupBrowser",
        id: "default-browser",
        titleKey: "settings.groupTitleDefaultBrowser",
        description: isLinux
            ? "Set Persephone as the Linux default browser for HTTP, HTTPS and HTML, inspect current selection, or remove its handler."
            : "Register Persephone as a Windows default browser and inspect registration status.",
        elementName: "settings-section-default-browser",
        panelName: "settings-panel-default-browser",
        where: "Settings > Browser > Default Browser",
        rows: [],
    },
    {
        groupId: "browser",
        groupTitleKey: "settings.groupBrowser",
        id: "link-behavior",
        titleKey: "settings.groupTitleLinks",
        description: "Choose where links opened from editors go.",
        elementName: "settings-section-link-behavior",
        panelName: "settings-panel-link-behavior",
        where: "Settings > Browser > Links",
        rows: [
            { key: "link-open-behavior", label: "Link opening behavior", purpose: "Whether external links open in the default OS browser or the nearest internal Browser tab." },
        ],
    },
    {
        groupId: "integrations",
        groupTitleKey: "settings.groupIntegrations",
        id: "mcp",
        titleKey: "settings.groupTitleMcp",
        description: "Configure MCP, main-process scripting, and Mneme services.",
        elementName: "settings-section-mcp",
        panelName: "settings-panel-mcp",
        where: "Settings > Integrations > MCP Server / Mneme",
        rows: [
            { key: "agent-tips.enabled", label: "Agent tips", purpose: "Offer optional suggestions to MCP agents after repeated site automation." },
            { key: "mcp.enabled", label: "MCP server", purpose: "Whether the MCP HTTP server is enabled for AI agents to drive Persephone." },
            { key: "mcp.port", label: "MCP port", purpose: "The loopback port used by the MCP HTTP server." },
            { key: "main.scripting.enabled", label: "Main-process scripting", purpose: "Whether call → main.script.execute may run code in Persephone's main process." },
            { key: "mneme.enabled", label: "Mneme", purpose: "Whether the local Mneme markdown knowledge base is enabled." },
            { key: "mneme.port", label: "Mneme port", purpose: "The loopback port used by Mneme's HTTP/MCP server." },
        ],
    },
    {
        groupId: "integrations",
        groupTitleKey: "settings.groupIntegrations",
        id: "git-integration",
        titleKey: "settings.groupTitleGitIntegration",
        description: "Enable the Git Tree and Git Diff editors.",
        elementName: "settings-section-git-integration",
        panelName: "settings-panel-git-integration",
        where: "Settings > Integrations > Git Integration",
        rows: [
            { key: "git.enabled", label: "Git integration", purpose: "Git Tree and Git Diff are enabled by default; Persephone ships Git, and disabling integration stops Git activity." },
            { key: "git.binary", label: "Working-copy Git", purpose: "Select automatic system-first Git with bundled fallback, system Git only (minimum 2.23.0), or bundled Git only." },
        ],
    },
    {
        groupId: "integrations",
        groupTitleKey: "settings.groupIntegrations",
        id: "board-catalogs",
        titleKey: "settings.groupTitleBoardCatalogs",
        description: "Manage Git board catalog sources and their refresh status.",
        elementName: "settings-section-board-catalogs",
        panelName: "settings-panel-board-catalogs",
        where: "Settings > Integrations > Board Catalogs",
        rows: [
            { key: "board-catalogs", label: "Board catalogs", purpose: "Locates the Board catalogs management UI; this is not a setting containing the catalog source list." },
        ],
    },
    {
        groupId: "integrations",
        groupTitleKey: "settings.groupIntegrations",
        id: "board-vars",
        titleKey: "settings.groupTitleBoardVars",
        description: "Choose the external file holding per-board variables and secrets.",
        elementName: "settings-section-board-vars",
        panelName: "settings-panel-board-vars",
        where: "Settings > Integrations > Board Environment Variables",
        rows: [
            { key: "board-vars.file", label: "Board environment variables file", purpose: "The external .env.json file holding per-board variables and secrets." },
        ],
    },
];

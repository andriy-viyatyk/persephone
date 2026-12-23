import JSON5 from "json5";
import { errMessage } from "../../../shared/utils";
import { uiPreferences } from "../ui-preferences";
import { AppSettingsKey, AppSettingsState, SETTINGS_MIGRATIONS, defaultSettings, SETTINGS_SCHEMA, settingsComments } from "./settings-schema";
import type { DataParse } from "../watched-data-file";

export type SettingsValues = AppSettingsState["settings"];

/**
 * Header prepended to the saved settings file.
 *
 * The audience for this file's comments is an AI agent as much as a human: an agent helping a
 * new user configure Persephone reaches this file with its ordinary filesystem tools, often
 * before Persephone's MCP server is even on. The header therefore says what the file is, that
 * edits apply live, and where to read more — the three things you cannot infer from a key list.
 */
const settingsFileHeader = [
    "// Persephone settings. JSON5 — comments and trailing commas are allowed.",
    "//",
    "// Edits made here apply immediately: Persephone watches this file and reloads it, so there",
    "// is no need to restart the app. Persephone rewrites the file (and these comments) whenever",
    "// a setting changes in the UI, so any comment you add here will be replaced.",
    "//",
    "// Deleting a key restores its default. Deleting the whole file is safe — it is recreated.",
    "//",
    "// To let an AI agent drive Persephone, set \"mcp.enabled\": true below, then point the agent",
    "// at http://127.0.0.1:7865/mcp (see \"mcp.port\"). Once connected, the agent can call",
    "// Start with a bare call for the overview.",
    "//",
    "// Docs: https://github.com/andriy-viyatyk/persephone",
].join("\n");

/** The settings a file text means: migrated, merged with the defaults and normalized. Unknown keys are kept. */
export function parseSettingsFile(text: string): DataParse<SettingsValues> {
    let content: Record<string, unknown>;
    try {
        const parsed: unknown = JSON5.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { ok: false, problem: { error: "The file must contain an object." } };
        }
        content = parsed as Record<string, unknown>;
    } catch (error) {
        const { lineNumber, columnNumber } = error as { lineNumber?: number; columnNumber?: number };
        return { ok: false, problem: { error: errMessage(error), line: lineNumber, column: columnNumber } };
    }

    let migrationChanged = false;
    const migrationContext = { uiPreferences, legacyPinnedEditors: undefined as unknown };
    for (const migrate of SETTINGS_MIGRATIONS) {
        migrationChanged = migrate(content, migrationContext) || migrationChanged;
    }
    const newSettings = {
        ...defaultSettings,
        ...content,
    };
    const normalizedSettings = newSettings as Record<string, unknown>;
    const entries = Object.entries(SETTINGS_SCHEMA) as [AppSettingsKey, (typeof SETTINGS_SCHEMA)[AppSettingsKey]][];
    for (const [key, entry] of entries) {
        if (key === "editor-categories" || !("normalize" in entry) || !entry.normalize) continue;
        normalizedSettings[key] = entry.normalize(normalizedSettings[key]);
    }
    const categoriesAbsent = !Object.prototype.hasOwnProperty.call(content, "editor-categories");
    const rawCategories = content["editor-categories"];
    const categories = SETTINGS_SCHEMA["editor-categories"].normalize(rawCategories, migrationContext.legacyPinnedEditors);
    newSettings["editor-categories"] = categories;

    return {
        ok: true,
        value: newSettings as SettingsValues,
        rewrite: migrationChanged || categoriesAbsent || JSON.stringify(categories) !== JSON.stringify(rawCategories),
    };
}

/** The file text: the header, then the values with a comment above each known key. */
export function serializeSettings(value: SettingsValues): string {
    const content = JSON.stringify(value, null, 4);
    const lines = content.split("\n");

    // Loop backward through lines to insert comments
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        const trimmedLine = line.trimStart();

        for (const key of Object.keys(
            settingsComments
        ) as AppSettingsKey[]) {
            if (trimmedLine.startsWith(`"${key}":`)) {
                const comment = settingsComments[key];
                if (!comment) break;
                const indent = line.substring(
                    0,
                    line.length - trimmedLine.length
                );

                const commentLines = comment.split("\n");
                for (let j = commentLines.length - 1; j >= 0; j--) {
                    lines.splice(i, 0, `${indent}// ${commentLines[j]}`);
                }

                break;
            }
        }
    }

    return `${settingsFileHeader}\n${lines.join("\n")}`;
}

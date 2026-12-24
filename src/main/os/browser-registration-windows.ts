import { execFileSync, execSync } from "node:child_process";
import { getLauncherPath } from "../app/launcher-path";
import { windowsSystemExecutable } from "../../shared/windows-executable-lookup";
import { errMessage } from "../../shared/utils";
import type { BrowserRegistrationBackend } from "./browser-registration";

const REG = windowsSystemExecutable("reg.exe");

/**
 * Manages Windows browser registration in HKCU (no admin required).
 *
 * Registry keys mirror those written by the NSIS installer (build/installer.nsh, section 5).
 * Uses reg.exe for simplicity — no npm packages needed.
 */

function regAdd(keyPath: string, valueName: string | null, data: string, type = "REG_SZ"): void {
    const args = ["add", `HKCU\\${keyPath}`, "/f"];
    if (valueName === null) {
        args.push("/ve"); // default value
    } else {
        args.push("/v", valueName);
    }
    args.push("/t", type, "/d", data);
    execFileSync(REG, args, { windowsHide: true, stdio: "ignore" });
}

function regDelete(keyPath: string, tree = true): void {
    try {
        if (tree) {
            execFileSync(REG, ["delete", `HKCU\\${keyPath}`, "/f"], { windowsHide: true, stdio: "ignore" });
        }
    } catch {
        // Key doesn't exist — fine
    }
}

function regDeleteValue(keyPath: string, valueName: string): void {
    try {
        execFileSync(REG, ["delete", `HKCU\\${keyPath}`, "/v", valueName, "/f"], { windowsHide: true, stdio: "ignore" });
    } catch {
        // Value doesn't exist — fine
    }
}

function regQuery(keyPath: string, valueName?: string): string | null {
    try {
        const args = ["query", `HKCU\\${keyPath}`];
        if (valueName === undefined) {
            args.push("/ve"); // default value
        } else {
            args.push("/v", valueName);
        }
        const output = execFileSync(REG, args, { windowsHide: true, encoding: "utf-8" });
        return output;
    } catch {
        return null;
    }
}

/** SHCNE_ASSOCCHANGED with SHCNF_IDLIST: the file and protocol associations changed. */
const SHCNE_ASSOCCHANGED = 0x08000000;
const SHCNF_IDLIST = 0;

function shellNotify(): void {
    try {
        const koffi = require("koffi") as typeof import("koffi");
        const notify = koffi.load("shell32.dll")
            .func("void __stdcall SHChangeNotify(int32_t wEventId, uint32_t uFlags, void *dwItem1, void *dwItem2)");
        notify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, null, null);
    } catch (error: unknown) {
        // Explorer picks the change up later.
        console.warn("Could not tell Windows about the browser registration: " + errMessage(error));
    }
}

export function createWindowsBrowserRegistration(): BrowserRegistrationBackend {
    return {
        async register() {
            const launcher = getLauncherPath();
            const prefix = "SOFTWARE\\Clients\\StartMenuInternet\\persephone";

            // --- Internet client registration ---
            regAdd(prefix, null, "Persephone");
            regAdd(`${prefix}\\Capabilities`, "ApplicationName", "Persephone");
            regAdd(`${prefix}\\Capabilities`, "ApplicationDescription", "Persephone");
            regAdd(`${prefix}\\Capabilities\\URLAssociations`, "http", "PersephoneURL");
            regAdd(`${prefix}\\Capabilities\\URLAssociations`, "https", "PersephoneURL");
            regAdd(`${prefix}\\Capabilities\\FileAssociations`, ".htm", "PersephoneHTM");
            regAdd(`${prefix}\\Capabilities\\FileAssociations`, ".html", "PersephoneHTM");
            regAdd(`${prefix}\\DefaultIcon`, null, `${launcher},0`);
            regAdd(`${prefix}\\shell\\open\\command`, null, `"${launcher}"`);

            // --- URL protocol handler ---
            regAdd("SOFTWARE\\Classes\\PersephoneURL", null, "Persephone URL");
            regAdd("SOFTWARE\\Classes\\PersephoneURL", "URL Protocol", "");
            regAdd("SOFTWARE\\Classes\\PersephoneURL\\DefaultIcon", null, `${launcher},0`);
            regAdd("SOFTWARE\\Classes\\PersephoneURL\\shell\\open\\command", null, `"${launcher}" "%1"`);

            // --- HTML file handler ---
            regAdd("SOFTWARE\\Classes\\PersephoneHTM", null, "Persephone HTML Document");
            regAdd("SOFTWARE\\Classes\\PersephoneHTM\\DefaultIcon", null, `${launcher},0`);
            regAdd("SOFTWARE\\Classes\\PersephoneHTM\\shell\\open\\command", null, `"${launcher}" "%1"`);

            // --- Registered application (makes it appear in Default Apps) ---
            regAdd("SOFTWARE\\RegisteredApplications", "persephone",
                "SOFTWARE\\Clients\\StartMenuInternet\\persephone\\Capabilities");

            // --- Record in our install registry that browser registration is active ---
            regAdd("SOFTWARE\\persephone\\Install", "Browser", "1", "REG_DWORD");

            shellNotify();
        },
        async unregister() {
            regDelete("SOFTWARE\\Clients\\StartMenuInternet\\persephone");
            regDelete("SOFTWARE\\Classes\\PersephoneURL");
            regDelete("SOFTWARE\\Classes\\PersephoneHTM");
            regDeleteValue("SOFTWARE\\RegisteredApplications", "persephone");
            regAdd("SOFTWARE\\persephone\\Install", "Browser", "0", "REG_DWORD");

            shellNotify();
        },
        async isRegistered() {
            return regQuery("SOFTWARE\\Clients\\StartMenuInternet\\persephone") !== null;
        },
        openDefaultAppsSettings() {
            try {
                execSync("start ms-settings:defaultapps?registeredAppUser=persephone", { windowsHide: true, stdio: "ignore" });
            } catch {
                // Ignore
            }
        },
    };
}

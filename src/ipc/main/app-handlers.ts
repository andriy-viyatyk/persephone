import { BrowserWindow, nativeTheme, type IpcMainEvent } from "electron";
import { getAssetPath, getAppRootPath, getDataFolder } from "../../main/core/utils";
import { getUiPreferences, setUiPreference } from "../../main/storage/ui-preferences";
import { openWindows } from "../../main/windows/open-windows";
import * as versionService from "../../main/app/version-service";
import * as browserRegistration from "../../main/os/browser-registration";
import { setMainLocale } from "../../main/app/i18n-locale";
import { getSiteExtensionRuntime } from "../../main/site-extensions/site-extension-runtime";
import { isTestInstance } from "../../main/test-mode/instance-options";
import { isRunnerWindow } from "../../main/test-mode/runner-windows";
import type { AppApi } from "../contracts/app";
import { bindDomain } from "./endpoint-registry";

export function initAppHandlers(): void {
    bindDomain<AppApi>({
        getAppRootPath: async () => getAppRootPath(),
        getAssetsPath: async (_event: IpcMainEvent, fileName: string) => `${getAssetPath()}/${fileName}`,
        getDataFolder: async () => getDataFolder(),
        setActiveLocale: async (_event: IpcMainEvent, code: string) => setMainLocale(code),
        reloadAllWindows: async () => openWindows.send("eReloadForLanguage", undefined),
        getUiPreferences: async () => getUiPreferences(),
        setUiPreference: async (_event: IpcMainEvent, key: string, value: string | number | boolean) =>
            setUiPreference(key, value),
        inspectElement: async (event: IpcMainEvent, x: number, y: number) =>
            BrowserWindow.fromWebContents(event.sender)?.webContents.inspectElement(x, y),
        openDevTools: async (event: IpcMainEvent) =>
            BrowserWindow.fromWebContents(event.sender)?.webContents.openDevTools(),
        getSiteExtensionRuntime: async () => getSiteExtensionRuntime(),
        checkForUpdates: async (_event: IpcMainEvent, force?: boolean) => versionService.checkForUpdates(force),
        getAppVersion: async () => versionService.getAppVersion(),
        getRuntimeVersions: async () => versionService.getRuntimeVersions(),
        setNativeTheme: async (_event: IpcMainEvent, mode: "light" | "dark") => { nativeTheme.themeSource = mode; },
        registerAsDefaultBrowser: async () => browserRegistration.registerAsDefaultBrowser(),
        unregisterAsDefaultBrowser: async () => browserRegistration.unregisterAsDefaultBrowser(),
        isRegisteredAsDefaultBrowser: async () => browserRegistration.isRegisteredAsDefaultBrowser(),
        openDefaultAppsSettings: async () => browserRegistration.openDefaultAppsSettings(),
        // A throwaway test instance and a runner-created window are the run's own; any other window is the user's.
        getTestAdoptionPolicy: async (event: IpcMainEvent) => ({
            consentRequired: !isTestInstance() && !isRunnerWindow(BrowserWindow.fromWebContents(event.sender)),
        }),
    });
}


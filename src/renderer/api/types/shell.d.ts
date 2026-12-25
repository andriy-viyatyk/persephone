export interface IRuntimeVersions {
    electron: string;
    node: string;
    chrome: string;
}

export interface IUpdateInfo {
    currentVersion: string;
    latestVersion: string | null;
    updateAvailable: boolean;
    /** URL of the GitHub release page, retained for script callers. */
    releaseUrl: string | null;
    /** URL of the matching installer, or null when the release has no supported asset. */
    downloadUrl: string | null;
    releaseVersion: string | null;
    publishedAt: string | null;
    releaseNotes: string | null;
    error?: string;
}

export interface IVersionService {
    /** Runtime version info (Electron, Node, Chrome). */
    runtimeVersions(): Promise<IRuntimeVersions>;

    /** Check for updates. Returns update info. */
    checkForUpdates(force?: boolean): Promise<IUpdateInfo>;
}

export interface IEncryptionService {
    /** Encrypt text with a password. Returns an `ENC-v002:` string; salt and IV are new every time. */
    encrypt(text: string, password: string): Promise<string>;

    /** Decrypt an `ENC-v001:` or `ENC-v002:` string. Rejects for a wrong password or changed text, for damaged text, and
     *  for a format of a newer Persephone. */
    decrypt(encryptedText: string, password: string): Promise<string>;

    /** Whether text starts with an `ENC-v…:` prefix, of any version. */
    isEncrypted(text: string): boolean;
}

export interface IShell {
    /** Open URL in the OS default browser. */
    openExternal(url: string): Promise<void>;

    /** Run the native screen-snip tool and return the captured PNG as a data URL,
     *  or null if the user cancelled or a snip is already open; rejects when the capture
     *  program fails. When `hideWindows` is true,
     *  Persephone's windows are hidden for the duration of the capture; when false,
     *  they stay visible (so the user can snip Persephone's own content). */
    startScreenSnip(hideWindows: boolean): Promise<string | null>;

    /** Version and update information. */
    readonly version: IVersionService;

    /** Content encryption/decryption (AES-GCM). */
    readonly encryption: IEncryptionService;
}

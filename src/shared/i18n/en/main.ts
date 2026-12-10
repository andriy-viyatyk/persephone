import type { EnglishCatalogEntry } from "./common";

export const mainCatalog = {
    profileErrorTitle: { message: "Invalid application profile" },
    profileError: { message: "Specify one profile name of 1–32 letters, numbers or hyphens; default is reserved." },
    trayShowApp: { message: "Show App" },
    trayQuit: { message: "Quit" },
    unsavedChangesTitle: { message: "Unsaved changes" },
    unsavedChangesMessage: { message: "You have unsaved changes. Leave the page and discard them?" },
    unsavedChangesLeave: { message: "Leave" },
    unsavedChangesCancel: { message: "Cancel" },
    preventMoreDialogs: { message: "Prevent this page from creating additional dialogs" },
    downloadsBlocked: { message: "This page tried to download several files automatically. The extra downloads were blocked; click a download link to download a file." },
    downloadPrivateOwnerUnknown: { message: "This private page's download could not be attributed to the page and was cancelled. Try again once the page has loaded." },
} satisfies Record<string, EnglishCatalogEntry>;

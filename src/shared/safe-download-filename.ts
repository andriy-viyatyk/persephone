function isReservedWindowsFilename(filename: string): boolean {
    const firstPart = filename.split(".", 1)[0].replace(/[. ]+$/g, "");
    return /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(firstPart);
}

/** A download's suggested filename reduced to a safe single path segment (last segment, no illegal or control
 *  characters, no reserved Windows device name, at most 180 characters). */
export function safeDownloadFilename(value: string): string {
    const basename = value.replaceAll("\\", "/").split("/").at(-1) ?? "";
    let filename = [...basename].map((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127 || '<>:"|?*'.includes(character) ? "_" : character;
    }).join("").replace(/[. ]+$/g, "");
    if (!filename || filename === "." || filename === "..") filename = "download";
    if (isReservedWindowsFilename(filename)) filename = `_${filename}`;
    return filename.slice(0, 180) || "download";
}

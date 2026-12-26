export type Shell = "bash" | "cmd" | "powershell";

export const isCurlCommand = (text: string) => /^curl(\.exe)?\s/i.test(text.trimStart());

export function looksLikeHttpCommand(text: string): boolean {
    // A copied fetch with a file starts with a comment line.
    const source = text.trimStart().replace(/^(?:\/\/[^\n]*\n\s*)+/, "");
    return isCurlCommand(source)
        || /^(?:(?:const|let|var)\s+[\w$]+\s*=\s*)?(?:await\s+)?fetch\s*\(/.test(source)
        || /^const\s+[\w$]+\s*=\s*new\s+FormData\s*\(/.test(source)
        || /^const\s*\{\s*openAsBlob\s*\}/.test(source);
}

/** First rule that applies. `text` has LF line ends and is trimmed. `certain`: something in the text names the shell. */
export function detectShell(text: string): { shell: Shell; certain: boolean } {
    const found = (shell: Shell) => ({ shell, certain: true });
    // 1. How the first line continues. Both browsers and our writers break after the URL at the latest.
    const firstLine = text.split("\n", 1)[0].trimEnd();
    if (/\s\\$/.test(firstLine)) return found("bash");
    if (/\s\^$/.test(firstLine)) return found("cmd");
    if (/\s`$/.test(firstLine)) return found("powershell");
    // 2. The first quote that opens a word. curl.exe is what PowerShell users type.
    const exe = /^curl\.exe\s/i.test(text);
    const first = /(?:^|\s)(\^"|\$'|'|")/.exec(text)?.[1];
    if (first === '^"') return found("cmd");
    if (first === "$'") return found("bash");
    if (first === "'") return found(exe ? "powershell" : "bash");
    // 3. Double quotes or none.
    if (/`["$`\n]/.test(text)) return found("powershell");
    const outside = text.replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""');
    if (/(?:^|\s)\$'/.test(outside)) return found("bash");
    if (/(?:^|\s)'/.test(outside)) return found(exe ? "powershell" : "bash");
    if (!text.includes("^") && /"[^"\n]*\n/.test(text)) return found("bash");   // cmd cannot break a line inside quotes
    // The app is mostly used on Windows; the shells read a plain command in the same way.
    return { shell: "cmd", certain: false };
}

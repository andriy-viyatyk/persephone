// A double quote counts only where it opens an argument or follows its first `=`, and closes it. So JSON
// (`{"a":1}`) and apostrophes pass as typed, and backslashes are always literal (Windows paths).
const ARGUMENT = /([^\s"=]*=)?"([^"]*)"(?!\S)|\S+/g;

/** The stdio arguments line as the process receives it. */
export function splitArguments(line: string): string[] {
    return Array.from(line.matchAll(ARGUMENT), (match) =>
        match[2] === undefined ? match[0] : (match[1] ?? "") + match[2]);
}

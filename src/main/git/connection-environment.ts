/**
 * The user's SSH and password programs, which working-copy Git keeps from Persephone's environment. A value that
 * would run a file of the repository is not kept, and no value is quoted back in an error.
 */
import path from "node:path";
import { environmentNamesAreCaseInsensitive, pathsAreCaseInsensitive, pathsNeedDrive } from "../../shared/platform";
import { isFullyQualifiedWindowsPath } from "../../shared/windows-executable-lookup";

const CONNECTION_VARIABLES = ["GIT_SSH", "GIT_SSH_COMMAND", "GIT_SSH_VARIANT", "GIT_ASKPASS", "SSH_ASKPASS"] as const;
type ConnectionVariable = (typeof CONNECTION_VARIABLES)[number];

interface UnsafePermissions {
    allowUnsafeSshCommand?: true;
    allowUnsafeAskPass?: true;
}

/** What simple-git asks for before it starts a program that a variable names. */
const PERMISSIONS: Record<ConnectionVariable, UnsafePermissions> = {
    GIT_SSH: { allowUnsafeSshCommand: true },
    GIT_SSH_COMMAND: { allowUnsafeSshCommand: true },
    GIT_SSH_VARIANT: {},
    GIT_ASKPASS: { allowUnsafeAskPass: true },
    SSH_ASKPASS: { allowUnsafeAskPass: true },
};

/** Operators, expansions and patterns: the shell may turn each into a command or a file of the current folder. */
const REFUSED_SHELL_CHARACTERS = /[;&|<>()`$*?[\r\n]/;
/** ssh reads a configuration (-F) or loads a library (-I), also inside a group of its options without argument. */
const SSH_FILE_OPTION = /^-[46AaCfGgKkMNnqsTtVvXxYy]*[FI]/;
const MINIMUM_REDACTED_LENGTH = 4;

interface Word {
    text: string;
    /** Starts with an unquoted `~/`, the only form that the shell expands. */
    home: boolean;
}

/**
 * Words of a shell line: space and tab separate, quotes group and are removed. As written, a backslash only joins a
 * space or tab; as the shell reads it, an unquoted backslash is removed. Undefined for an unclosed quote.
 */
function splitWords(line: string, asShell: boolean): Word[] | undefined {
    const words: Word[] = [];
    let text: string | undefined;
    let home = false;
    let quote = "";
    for (let index = 0; index < line.length; index++) {
        const char = line[index];
        const next = line[index + 1] ?? "";
        if (!quote && (char === " " || char === "\t")) {
            if (text !== undefined) words.push({ text, home });
            text = undefined;
            continue;
        }
        if (text === undefined) {
            text = "";
            home = line.startsWith("~/", index);
        }
        if (char === quote) {
            quote = "";
        } else if (!quote && (char === "'" || char === "\"")) {
            quote = char;
        } else if (char === "\\" && quote !== "'" && (quote
            ? asShell && (next === "\"" || next === "\\")
            : asShell || next === " " || next === "\t")) {
            text += next;
            index++;
        } else {
            text += char;
        }
    }
    if (quote) return undefined;
    if (text !== undefined) words.push({ text, home });
    return words;
}

function isFullyQualified(file: string): boolean {
    return pathsNeedDrive ? isFullyQualifiedWindowsPath(file) : path.posix.isAbsolute(file);
}

/** A path in a shell line that does not depend on the current folder. */
function isAcceptedShellPath(file: string, homeExpands: boolean): boolean {
    return isFullyQualified(file) || file.startsWith("/") || (homeExpands && file.startsWith("~/"));
}

function isBareName(name: string): boolean {
    return name !== "" && !/[\\/:]/.test(name);
}

function namesNoRepositoryFile(words: Word[]): boolean {
    const [program, ...rest] = words;
    if (!program) return false;
    if (!(isBareName(program.text) && !program.text.includes("=")) && !isAcceptedShellPath(program.text, program.home)) {
        return false;
    }
    for (let index = 0; index < rest.length; index++) {
        const { text } = rest[index];
        const option = SSH_FILE_OPTION.exec(text)?.[0];
        if (option) {
            const attached = text.slice(option.length);
            const value = attached || rest[++index]?.text;
            // The shell does not expand a `~` that is attached to the option.
            const home = !attached && !!rest[index]?.home;
            if (value === undefined || (value !== "none" && !isAcceptedShellPath(value, home))) return false;
            continue;
        }
        if (!/[\\/]/.test(text)) continue;
        const equals = text.indexOf("=");
        // Here the program that gets the word expands `~` itself.
        if (!isAcceptedShellPath(equals < 0 ? text : text.slice(equals + 1), true)) return false;
    }
    return true;
}

/** Whether a connection variable can be used without running or loading a file of the repository. */
export function runsNoRepositoryFile(name: string, value: string): boolean {
    const variable = name.toUpperCase();
    if (!value || variable === "GIT_SSH_VARIANT") return true;
    if (variable !== "GIT_SSH_COMMAND") return isBareName(value) || isFullyQualified(value);
    if (REFUSED_SHELL_CHARACTERS.test(value)) return false;
    return [false, true].every((asShell) => {
        const words = splitWords(value, asShell);
        return !!words && namesNoRepositoryFile(words);
    });
}

function connectionVariable(key: string): ConnectionVariable | undefined {
    const name = environmentNamesAreCaseInsensitive ? key.toUpperCase() : key;
    return CONNECTION_VARIABLES.find((variable) => variable === name);
}

const reported = new Set<ConnectionVariable>();

/** What working-copy Git keeps from Persephone's environment, and what simple-git must be told. */
export function connectionEnvironment(source: NodeJS.ProcessEnv = process.env): {
    variables: NodeJS.ProcessEnv;
    allowEnvironment: string[];
    unsafe: UnsafePermissions;
} {
    const variables: NodeJS.ProcessEnv = {};
    const unsafe: UnsafePermissions = {};
    for (const [key, value] of Object.entries(source)) {
        const variable = connectionVariable(key);
        if (!variable || value === undefined) continue;
        if (!runsNoRepositoryFile(variable, value)) {
            if (!reported.has(variable)) console.warn(`Git: ${variable} is not used: what it starts could depend on the current folder.`);
            reported.add(variable);
            continue;
        }
        variables[key] = value;
        Object.assign(unsafe, PERMISSIONS[variable]);
    }
    return { variables, allowEnvironment: Object.keys(variables), unsafe };
}

/** The parts of one value that could tell something private: paths and lines with arguments. */
function privateParts(value: string): string[] {
    const words = [false, true].flatMap((asShell) => splitWords(value, asShell) ?? []).map((word) => word.text);
    const assigned = words.filter((word) => word.includes("=")).map((word) => word.slice(word.indexOf("=") + 1));
    return [value, ...words, ...assigned]
        .filter((part) => part.length >= MINIMUM_REDACTED_LENGTH && /[\s\\/]/.test(part));
}

/** Replaces values of the connection variables in Git's output by "$NAME". */
export function redactConnectionValues(text: string): string {
    const parts = Object.entries(process.env).flatMap(([key, value]) => {
        const variable = connectionVariable(key);
        return variable && value ? privateParts(value).map((part) => ({ part, variable })) : [];
    });
    return parts
        .sort((a, b) => b.part.length - a.part.length)
        .reduce((result, { part, variable }) => {
            const pattern = part.split(/[\\/]/)
                .map((segment) => segment.replace(/[.*+?^${}()|[\]]/g, "\\$&"))
                .join("[\\\\/]");
            return result.replace(new RegExp(pattern, pathsAreCaseInsensitive ? "gi" : "g"), () => `$${variable}`);
        }, text);
}

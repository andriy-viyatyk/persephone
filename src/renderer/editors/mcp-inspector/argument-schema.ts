// How the Inspector reads a tool argument's JSON schema and turns the form's text into a value.
// A server's schema is untrusted: reading it never throws and always ends.
import { tryParseJson } from "../../core/utils/parse-utils";

export type ArgumentKind = "string" | "number" | "integer" | "boolean" | "object" | "array" | "enum" | "null";
export type EnumValue = string | number | boolean | null;
export interface ArgumentType { kind: ArgumentKind; nullable: boolean; label: string; values?: readonly EnumValue[] }

/** A node that was understood; `names` are the type names without "null". */
interface ReadType { kind: ArgumentKind; nullable: boolean; names: string[]; values?: EnumValue[] }

/** `refs` holds the `$ref`s on the current path; `budget` bounds the nodes visited in all. */
interface Walk { root: unknown; refs: Set<string>; budget: number }

const MAX_DEPTH = 16;
const MAX_NODES = 200;
const TYPE_NAMES: readonly string[] = ["string", "number", "integer", "boolean", "object", "array", "null"];

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function typeNames(type: unknown): unknown[] {
    return type === undefined ? [] : Array.isArray(type) ? type : [type];
}

/** The one kind that covers all of `types`, if there is one. */
function commonKind(types: ReadType[]): ArgumentKind | undefined {
    const kinds = new Set(types.map((type) => type.kind));
    if (kinds.size === 2 && kinds.has("integer") && kinds.has("number")) return "number";
    return kinds.size === 1 ? types[0].kind : undefined;
}

function allNames(types: ReadType[]): string[] {
    return [...new Set(types.flatMap((type) => type.names))];
}

function readEnum(values: unknown[], type: unknown): ReadType | null {
    const primitive = (value: unknown) => value === null || ["string", "number", "boolean"].includes(typeof value);
    if (values.length === 0 || !values.every(primitive)) return null;
    const unique = [...new Set(values as EnumValue[])];
    const nullable = unique.includes(null);
    if (unique.every((value) => value === null)) return { kind: "null", nullable, names: [] };
    const declared = typeNames(type).filter((name): name is string => typeof name === "string" && name !== "null");
    return { kind: "enum", nullable, names: declared.length ? declared : ["enum"], values: unique };
}

function readTypeNames(declared: unknown[]): ReadType | null {
    if (!declared.every((name): name is string => typeof name === "string" && TYPE_NAMES.includes(name))) return null;
    const nullable = declared.includes("null");
    const names = [...new Set(declared.filter((name) => name !== "null"))] as ArgumentKind[];
    if (names.length === 0) return nullable ? { kind: "null", nullable, names } : null;
    const kind = commonKind(names.map((name) => ({ kind: name, nullable, names: [] as string[] }))) ?? "string";
    return { kind, nullable, names };
}

function readRef(ref: unknown, walk: Walk, depth: number): ReadType | null {
    if (typeof ref !== "string" || !ref.startsWith("#/") || walk.refs.has(ref)) return null;
    let target: unknown = walk.root;
    for (const part of ref.slice(2).split("/")) {
        const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
        if (!target || typeof target !== "object" || !Object.hasOwn(target, key)) return null;
        target = (target as Record<string, unknown>)[key];
    }
    walk.refs.add(ref);
    const read = readNode(target, walk, depth + 1);
    walk.refs.delete(ref);
    return read;
}

function readUnion(branches: unknown[], walk: Walk, depth: number): ReadType | null {
    let nullable = false;
    const types: ReadType[] = [];
    for (const branch of branches) {
        const read = readNode(branch, walk, depth + 1);
        if (!read) return null;
        nullable ||= read.nullable;
        if (read.kind !== "null") types.push(read);
    }
    if (types.length === 0) return nullable ? { kind: "null", nullable, names: [] } : null;
    const names = allNames(types);
    if (types.every((type) => type.kind === "enum")) {
        return { kind: "enum", nullable, names, values: [...new Set(types.flatMap((type) => type.values ?? []))] };
    }
    return { kind: commonKind(types) ?? "string", nullable, names };
}

function readIntersection(branches: unknown[], walk: Walk, depth: number): ReadType | null {
    const types = branches.map((branch) => readNode(branch, walk, depth + 1)).filter((type) => type !== null);
    const kind = types.length ? commonKind(types) : undefined;
    if (!kind) return null;
    return { kind, nullable: types.every((type) => type.nullable), names: allNames(types), values: types[0].values };
}

/** `null`: unknown. */
function readNode(node: unknown, walk: Walk, depth: number): ReadType | null {
    if (depth > MAX_DEPTH || --walk.budget < 0 || !isPlainObject(node)) return null;
    if (Array.isArray(node.enum)) return readEnum(node.enum, node.type);
    if (node.const !== undefined) return readEnum([node.const], node.type);
    if (node.type !== undefined) return readTypeNames(typeNames(node.type));
    if (node.$ref !== undefined) return readRef(node.$ref, walk, depth);
    const union = node.anyOf ?? node.oneOf;
    if (Array.isArray(union)) return readUnion(union, walk, depth);
    if (Array.isArray(node.allOf)) return readIntersection(node.allOf, walk, depth);
    return null;
}

/** `root` is the whole input schema, where `$ref` pointers start. */
export function readArgumentType(schema: unknown, root: unknown): ArgumentType {
    const read = readNode(schema, { root, refs: new Set(), budget: MAX_NODES }, 0)
        ?? { kind: "string", nullable: false, names: ["string"] };
    const names = read.nullable ? [...read.names, "null"] : read.names;
    return {
        kind: read.kind,
        nullable: read.nullable,
        label: names.join(" | "),
        ...(read.values ? { values: read.values } : {}),
    };
}

/** The stored text of an enum choice: it keeps `1`, `"1"` and `null` apart. */
export function enumText(value: EnumValue): string {
    return JSON.stringify(value);
}

/** The value to send for a non-empty field. Text that does not fit the type is sent as typed. */
export function argumentValue(type: ArgumentType, text: string): unknown {
    switch (type.kind) {
        case "number":
        case "integer": {
            if (type.nullable && text === "null") return null;
            const trimmed = text.trim();
            const value = Number(trimmed);
            // A long integer literal would lose digits as a number.
            const rounded = /^[+-]?\d+$/.test(trimmed) && !Number.isSafeInteger(value);
            return trimmed && Number.isFinite(value) && !rounded ? value : text;
        }
        case "boolean":
            return text === "true" ? true : text === "false" ? false : text;
        case "object":
        case "array":
            return tryParseJson<unknown>(text, text);
        case "enum": {
            const match = type.values?.find((value) => enumText(value) === text);
            return match === undefined ? text : match;
        }
        case "null":
            return text === "null" ? null : text;
        default:
            return text;
    }
}

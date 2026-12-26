/**
 * The `torrc` of the Tor daemon: generated once, then the user's to customize. Only the port of the last SocksPort
 * line is kept equal to the setting, so the app and Tor agree on where Tor listens.
 */
import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "../../shared/node/durable-file";
import { toForwardSlashPath } from "../../shared/platform";
import { errMessage } from "../../shared/utils";

/** `SocksPort` line as [whole, everything before the value, value, the rest]. Read as latin1: BOM is three bytes. */
const SOCKS_PORT_LINE = /^((?:\xEF\xBB\xBF)?[ \t]*\+?SocksPort[ \t]+"?)([^ \t"#]+)(.*)$/i;
/** A value `[address:]port`. */
const ADDRESS_PORT = /^((?:.*:)?)(\d+|auto)$/i;

interface SocksPortLine {
    index: number;
    before: string;
    after: string;
    /** With its trailing colon; empty when the line names none. */
    address: string;
    /** Undefined for a `unix:` socket or a value without a port. */
    port: string | undefined;
}

function parseLine(line: string, index: number): SocksPortLine | undefined {
    const found = SOCKS_PORT_LINE.exec(line);
    if (!found) return undefined;
    const [, before, value, after] = found;
    const parts = value.toLowerCase().startsWith("unix:") ? null : ADDRESS_PORT.exec(value);
    return { index, before, after, address: parts?.[1] ?? "", port: parts?.[2] };
}

function sameAddress(left: string, right: string): boolean {
    const host = (address: string) => address.slice(0, -1).toLowerCase().replace(/^(?:localhost)?$/, "127.0.0.1");
    return host(left) === host(right) || host(left) === "0.0.0.0" || host(right) === "0.0.0.0";
}

/** The content with its last SocksPort line set to `socksPort`, or undefined when Tor listens there already. */
function withSocksPort(content: string, socksPort: number): string | undefined {
    // Lines at even positions, their separators at odd ones.
    const parts = content.split(/(\r\n|\n)/);
    const lines = parts.flatMap((part, index): SocksPortLine | [] => (index % 2 ? [] : parseLine(part, index) ?? []));
    const last = lines[lines.length - 1];
    const replaced = last?.port !== undefined ? last : undefined;
    if (replaced && Number(replaced.port) === socksPort) return undefined;

    const address = replaced?.address ?? "";
    // Tor listens on every SocksPort line, so another one can already serve the app ("" is the loopback address it
    // connects to), and binding one port twice would stop Tor.
    if (lines.some((line) => Number(line.port) === socksPort
        && (sameAddress(line.address, "") || sameAddress(line.address, address)))) return undefined;

    if (replaced) {
        parts[replaced.index] = `${replaced.before}${replaced.address}${socksPort}${replaced.after}`;
        return parts.join("");
    }
    const added = `SocksPort ${socksPort}`;
    const eol = parts[1] ?? "\n";
    if (!content) return added;
    return content.endsWith("\n") ? `${content}${added}${eol}` : `${content}${eol}${added}`;
}

/** Returns the path of the `torrc` to start Tor with, or throws an `Error` for the user. */
export function prepareTorrc(torDir: string, socksPort: number): string {
    const torrcPath = path.join(torDir, "torrc");
    const dataDir = path.join(torDir, "data");
    fs.mkdirSync(dataDir, { recursive: true });

    let content: string;
    try {
        // latin1 keeps every byte outside the replaced port as it was.
        content = fs.readFileSync(torrcPath, "latin1");
    } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            throw new Error(`Could not read ${torrcPath}: ${errMessage(error)}`, { cause: error });
        }
        writeFileAtomicSync(torrcPath, [
            `SocksPort ${socksPort}`,
            `DataDirectory ${toForwardSlashPath(dataDir)}`,
        ].join("\n"));
        return torrcPath;
    }

    const updated = withSocksPort(content, socksPort);
    if (updated !== undefined) {
        try {
            writeFileAtomicSync(torrcPath, Buffer.from(updated, "latin1"));
        } catch (error: unknown) {
            throw new Error(`Could not update SocksPort in ${torrcPath}: ${errMessage(error)}`, { cause: error });
        }
    }
    return torrcPath;
}

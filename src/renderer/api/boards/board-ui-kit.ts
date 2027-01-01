import { api } from "../../../ipc/renderer/api";
import { fs } from "../fs";
import { fpIsAbsolute, fpJoin, fpResolve } from "../../core/utils/file-path";
import { isBoardFolder } from "./board-manifest-io";
import { boardRegistry } from "./board-registry";
import type { BoardUiKit, BoardUiKitCopyOptions, BoardUiKitCopyResult, BoardUiKitInfo } from "../types/boards";

/**
 * persephone-ui-kit for boards. A board has its own copy of the kit's files, so that no version of
 * Persephone can change a board that works. The files in `assets/ui-kit/` are made from the submodule by
 * `scripts/lib/ui-kit-assets.mjs`; a copy changes only when somebody calls `copyUiKit`.
 */

/** Where the copy lies in a board. The documentation of the kit writes its imports for this folder. */
const BOARD_KIT_DIR = "lib/ui-kit";
const VERSION_FILE = "VERSION.txt";
/** What every board needs; the other packages come by name. */
const BASE_PACKAGE = "core";
const KIT_GUIDE = `guides.agents["ui-kit"].core.index`;

/** `packages.json` of the kit's board build. */
interface KitPackages {
    readonly version: string;
    readonly commit: string;
    readonly date: string;
    readonly repository: string;
    readonly always: readonly string[];
    readonly packages: readonly {
        readonly name: string;
        readonly purpose: string;
        readonly files: readonly string[];
        readonly needs: readonly string[];
    }[];
}

async function kitDir(): Promise<string> {
    return fpJoin(await api.getAppRootPath(), "assets", "ui-kit");
}

async function readKit(): Promise<KitPackages> {
    return JSON.parse(await fs.read(fpJoin(await kitDir(), "packages.json"))) as KitPackages;
}

/** Git may have changed the line ends of a board's copy, which makes it no other file. */
async function readText(path: string): Promise<string> {
    return (await fs.read(path)).replace(/\r\n/g, "\n");
}

/** The version and commit of a copy, as its `VERSION.txt` says them. */
function parseVersion(text: string): { version: string; commit: string; date: string } {
    const find = (pattern: RegExp) => pattern.exec(text)?.[1] ?? "unknown";
    return { version: find(/^Persephone UI kit (\S+)/m), commit: find(/^Commit: ([0-9a-f]+)/m), date: find(/^Date: (\S+)/m) };
}

/** The copy that a board has, compared with the files of the app; undefined when it has none. */
async function readBoardKit(boardRoot: string, kit: KitPackages): Promise<BoardUiKit | undefined> {
    const folder = fpJoin(boardRoot, BOARD_KIT_DIR);
    const entries = (await fs.exists(folder)) ? (await fs.listDirWithTypes(folder)).map((entry) => entry.name) : [];
    const packages = kit.packages.filter(({ files }) => files.some((file) => entries.includes(file)));
    if (packages.length === 0) return undefined;

    const source = await kitDir();
    const hasVersion = entries.includes(VERSION_FILE);
    const versionText = hasVersion ? await readText(fpJoin(folder, VERSION_FILE)) : "";
    const known = [...kit.packages.flatMap(({ files }) => files), ...kit.always];
    const expected = [...packages.flatMap(({ files }) => files), ...kit.always];
    const changedFiles: string[] = [];
    // Without VERSION.txt the copy broke off: it is of this version when none of its files differs.
    const mayBeSame = !hasVersion || versionText === await readText(fpJoin(source, VERSION_FILE));
    if (mayBeSame) {
        for (const file of expected.filter((name) => entries.includes(name))) {
            if (await readText(fpJoin(folder, file)) !== await readText(fpJoin(source, file))) changedFiles.push(file);
        }
    }
    return {
        ...parseVersion(versionText),
        isSame: mayBeSame && (hasVersion || changedFiles.length === 0),
        packages: packages.map(({ name }) => name),
        missingFiles: expected.filter((file) => !entries.includes(file)),
        changedFiles,
        otherFiles: entries.filter((name) => !known.includes(name)),
    };
}

/** The named packages with `core` and everything that they need, in the order of their stylesheets. */
function withNeeds(kit: KitPackages, names: readonly string[]): KitPackages["packages"] {
    const unknown = names.filter((name) => !kit.packages.some((item) => item.name === name));
    if (unknown.length > 0) {
        throw new Error(`No such package of the UI kit: ${unknown.join(", ")}. There are: ${kit.packages.map(({ name }) => name).join(", ")}.`);
    }
    const wanted = new Set([BASE_PACKAGE, ...names]);
    for (const { name, needs } of kit.packages) if (wanted.has(name)) needs.forEach((need) => wanted.add(need));
    return kit.packages.filter(({ name }) => wanted.has(name));
}

async function boardFolder(boardRoot: string): Promise<string> {
    if (!fpIsAbsolute(boardRoot)) throw new Error("boardRoot must be absolute.");
    const root = fpResolve(boardRoot);
    if (!(await isBoardFolder(root))) throw new Error(`Not a board: "${root}" is missing or has no board-manifest.json.`);
    return root;
}

export async function getUiKit(boardRoot?: string): Promise<BoardUiKitInfo> {
    const kit = await readKit();
    const { version, commit, date } = kit;
    const board = boardRoot === undefined ? undefined : await readBoardKit(await boardFolder(boardRoot), kit);
    return {
        version, commit, date,
        guide: KIT_GUIDE,
        packages: kit.packages.map(({ name, purpose, needs }) => ({ name, purpose, needs: [...needs] })),
        ...(boardRoot === undefined ? {} : { board: board ?? "no copy" as const }),
    };
}

export async function copyUiKit(boardRoot: string, options: BoardUiKitCopyOptions = {}): Promise<BoardUiKitCopyResult> {
    const root = await boardFolder(boardRoot);
    if (boardRegistry.isBundled(root)) throw new Error("This board is part of Persephone; its files can't be changed.");
    return copyUiKitInto(root, options);
}

/** Without the checks of the folder, for a board that is being made. */
export async function copyUiKitInto(root: string, options: BoardUiKitCopyOptions = {}): Promise<BoardUiKitCopyResult> {
    const kit = await readKit();
    const before = await readBoardKit(root, kit);
    if (before && !before.isSame && options.update !== true) {
        const replaceAll = "call copyUiKit with { update: true } to replace all its files.";
        if (before.missingFiles.includes(VERSION_FILE)) {
            throw new Error(`The board's copy of the UI kit has no ${VERSION_FILE} and other files than Persephone's: ${before.changedFiles.join(", ")}. When they may go, ${replaceAll}`);
        }
        throw new Error(
            `The board has another version of the UI kit: ${before.version} of ${before.date}, commit ${before.commit}; Persephone has ${kit.version} of ${kit.date}, commit ${kit.commit}. `
            + `Versions can't be mixed. Read what has changed, ${kit.repository}/blob/main/CHANGELOG.md, then ${replaceAll}`,
        );
    }

    const source = await kitDir();
    const folder = fpJoin(root, BOARD_KIT_DIR);
    const packages = withNeeds(kit, [...(before?.packages ?? []), ...(options.packages ?? [])]);
    const written: string[] = [];
    // VERSION.txt last: after a copy that broke off it still says the old version or is missing, so the next call goes on.
    const files = [...packages.flatMap((item) => item.files), ...kit.always.filter((file) => file !== VERSION_FILE), VERSION_FILE];
    for (const file of files) {
        const target = fpJoin(folder, file);
        if (options.update !== true && await fs.exists(target)) continue;
        await fs.copyFile(fpJoin(source, file), target);
        written.push(file);
    }

    return {
        folder,
        version: kit.version, commit: kit.commit, date: kit.date,
        packages: packages.map(({ name }) => name),
        written,
        stylesheets: packages.flatMap((item) => item.files)
            .filter((file) => file.endsWith(".css"))
            .map((file) => `<link rel="stylesheet" href="./${BOARD_KIT_DIR}/${file}">`),
        guide: KIT_GUIDE,
        ...(before && !before.isSame
            ? { previous: { version: before.version, commit: before.commit, date: before.date }, changelog: `${kit.repository}/blob/main/CHANGELOG.md` }
            : {}),
        ...(before?.otherFiles.length ? { otherFiles: before.otherFiles } : {}),
    };
}

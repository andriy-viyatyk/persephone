// Delete .cache/dugite-git to repair a manually damaged cache.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

const RELEASE = "v2.56.1";
const CONFIG_REVISION = 1;
const TARGETS = {
    "win32-x64": {
        sha256: "e9fa2c78952aa2c2154c26dbd4999f93269896e9fc902fa9fe840412d4ffdb04",
        archive: "dugite-native-v2.56.1-238326e-windows-x64.tar.gz",
        executable: ["ucrt64", "bin", "git.exe"],
    },
    "linux-x64": {
        sha256: "e5bc3e8e80b57a5bcd8da18d59b23f5b39533d19019ac1d50b0bd34f051d111d",
        archive: "dugite-native-v2.56.1-238326e-ubuntu-x64.tar.gz",
        executable: ["bin", "git"],
    },
};

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const repositoryRoot = path.resolve(scriptDirectory, "..");
const cacheRoot = path.join(repositoryRoot, ".cache", "dugite-git");
const requestedTarget = process.argv[2];
const hostTarget = process.platform === "win32" ? "win32-x64"
    : process.platform === "linux" ? "linux-x64"
        : null;
const target = requestedTarget ?? hostTarget;

if (!target || !Object.hasOwn(TARGETS, target)) {
    throw new Error(`Unsupported Git bundle target '${target ?? process.platform}'. Use win32-x64 or linux-x64.`);
}
if (target === "linux-x64" && process.platform === "win32") {
    throw new Error("Cannot fetch linux-x64 on Windows: Windows extraction cannot preserve Linux symlinks and executable modes. Fetch it on Linux.");
}

const targetConfig = TARGETS[target];
const targetDirectory = path.join(cacheRoot, target);
const executablePath = path.join(targetDirectory, ...targetConfig.executable);
const markerPath = path.join(targetDirectory, ".dugite-git.json");
const markerContents = { release: RELEASE, sha256: targetConfig.sha256, configRevision: CONFIG_REVISION };
const uniqueSuffix = `${process.pid}-${Date.now()}`;
const archivePath = path.join(cacheRoot, `.${target}-${uniqueSuffix}.tar.gz`);

await mkdir(cacheRoot, { recursive: true });

let cacheIsValid = false;
try {
    const marker = JSON.parse(await readFile(markerPath, "utf8"));
    if (marker.release === RELEASE && marker.sha256 === targetConfig.sha256
        && marker.configRevision === CONFIG_REVISION) {
        await stat(executablePath);
        cacheIsValid = true;
    }
} catch {
    // Missing, unreadable, stale or malformed cache metadata requires a fresh fetch.
}

if (cacheIsValid) {
    console.log(`Using verified ${target} Git cache at ${targetDirectory}`);
} else {
    let completed = true;
    try {
        const archiveUrl = `https://github.com/desktop/dugite-native/releases/download/${RELEASE}/${targetConfig.archive}`;
        console.log(`Downloading ${target} Git bundle from ${archiveUrl}`);
        const response = await fetch(archiveUrl, { redirect: "follow" });
        if (!response.ok || !response.body) {
            throw new Error(`Git bundle download failed: HTTP ${response.status} ${response.statusText}`);
        }
        await pipeline(Readable.fromWeb(response.body), createWriteStream(archivePath, { flags: "wx" }));

        const hash = createHash("sha256");
        for await (const chunk of createReadStream(archivePath)) {
            hash.update(chunk);
        }
        const actualSha256 = hash.digest("hex");
        if (actualSha256 !== targetConfig.sha256) {
            throw new Error(`Git bundle SHA-256 mismatch: expected ${targetConfig.sha256}, received ${actualSha256}`);
        }

        // Extract straight into the target folder and write the marker last: a run that stops midway leaves no
        // marker, so the next run rebuilds. (Renaming a staging folder into place fails with EPERM on Windows
        // while a file watcher, such as the dev server's, holds handles inside the repository.)
        await rm(targetDirectory, { recursive: true, force: true });
        await mkdir(targetDirectory);
        completed = false;
        await runTar(archivePath, targetDirectory);

        if (target === "linux-x64") {
            const gitConfigPath = path.join(targetDirectory, "etc", "gitconfig");
            const existingConfig = await readFile(gitConfigPath, "utf8");
            const appendedConfig = [
                "",
                "[credential]",
                "    helper = manager",
                "    credentialStore = secretservice",
                "[http]",
                "    sslCAInfo = /etc/ssl/certs/ca-certificates.crt",
                "",
            ].join("\n");
            await writeFile(gitConfigPath, `${existingConfig.replace(/\r?\n?$/, "\n")}${appendedConfig}`, "utf8");
        }

        await stat(executablePath);
        await writeFile(markerPath, `${JSON.stringify(markerContents, null, 2)}\n`, "utf8");
        completed = true;
        console.log(`Installed verified ${target} Git bundle at ${targetDirectory}`);
    } finally {
        await rm(archivePath, { force: true });
        if (!completed) await rm(targetDirectory, { recursive: true, force: true });
    }
}

function runTar(archive, destination) {
    return new Promise((resolve, reject) => {
        // Relative paths from the cache folder: GNU tar (Git Bash on Windows) reads "C:\..." as a remote host.
        const tar = spawn("tar", ["-xzf", path.basename(archive), "-C", path.relative(cacheRoot, destination)], {
            cwd: cacheRoot,
            stdio: "inherit",
        });
        tar.once("error", reject);
        tar.once("close", (code) => {
            if (code === 0) resolve();
            else reject(new Error(`tar extraction failed with exit code ${code}`));
        });
    });
}

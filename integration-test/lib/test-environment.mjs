import { execFileSync } from "node:child_process";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isLinux } from "../../src/shared/platform.ts";
import { httpFixtureUrl, WORKER_ENV } from "./config.mjs";
import { fixtureCertificateFingerprint } from "./http-fixtures.mjs";

// The one owner of what a test instance reads: two files in its profile and the test variables of its
// environment. Owned runs and `--open` use the same functions.

const TEST_GIT_CONFIG_GLOBAL_ENV = "PERSEPHONE_TEST_GIT_CONFIG_GLOBAL";
/** `DEFAULT_CATALOG_SOURCE` of `src/shared/catalog/catalog-source.ts`. */
const DEFAULT_CATALOG_URL = "https://github.com/andriy-viyatyk/persephone-boards";

async function writeTestAudioCaptureWav(profilePath) {
    const sampleRate = 48000;
    const durationSeconds = 4;
    const sampleCount = sampleRate * durationSeconds;
    const dataSize = sampleCount * 2;
    const wav = Buffer.alloc(44 + dataSize);

    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + dataSize, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(dataSize, 40);

    const startFrequency = 180;
    const frequencyRange = 1200 - startFrequency;
    const frequencyRate = frequencyRange / durationSeconds;
    for (let index = 0; index < sampleCount; index += 1) {
        const time = index / sampleRate;
        const phase = 2 * Math.PI * (startFrequency * time + 0.5 * frequencyRate * time * time);
        const envelope = 0.6 * (0.75 + 0.25 * Math.sin(2 * Math.PI * 3 * time));
        wav.writeInt16LE(Math.round(Math.sin(phase) * envelope * 32767), 44 + index * 2);
    }

    const filePath = path.join(profilePath, "test-audio-capture.wav");
    await writeFile(filePath, wav);
    return filePath;
}

/** A bare repository that offers no boards and, like the real one, has no toolset and site extension catalog. */
async function writeDefaultCatalog(profilePath) {
    const bare = path.join(profilePath, "test-default-catalog.git");
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
    const git = (args, input) => execFileSync("git", args, { env, input, stdio: ["pipe", "ignore", "ignore"] });
    git(["init", "--bare", "--template=", "--initial-branch=main", bare]);
    await appendFile(path.join(bare, "config"), "[uploadpack]\n\tallowFilter = true\n\tallowAnySHA1InWant = true\n", "utf8");
    const data = (text) => `data ${Buffer.byteLength(text)}\n${text}\n`;
    git(["--git-dir", bare, "fast-import", "--quiet"], "commit refs/heads/main\n"
        + `committer Persephone UI Test <uitest@example.invalid> 1700000000 +0000\n${data("default catalog")}`
        + `M 100644 inline catalog.json\n${data(JSON.stringify({ schemaVersion: 1, boards: [] }))}`);
    return bare;
}

async function prepareTestGitConfig(profilePath) {
    const configPath = path.join(profilePath, "test-gitconfig");
    const fixtureDirectory = path.resolve(profilePath, "git-catalogs");
    await mkdir(fixtureDirectory, { recursive: true });
    await writeFile(configPath, "", "utf8");
    const noHooksDirectory = path.join(profilePath, "test-git-no-hooks");
    await mkdir(noHooksDirectory, { recursive: true });
    const fixtureUrl = pathToFileURL(`${fixtureDirectory}${path.sep}`).href;
    const setUrl = (key, value) => execFileSync("git", ["config", "--file", configPath, "--add", key, value], { stdio: "ignore" });
    setUrl(`url.${fixtureUrl}.insteadOf`, "https://catalog.test/");
    // The app reads its default repository on every catalog load: a local stand-in, not GitHub.
    setUrl(`url.${pathToFileURL(await writeDefaultCatalog(profilePath)).href}.insteadOf`, DEFAULT_CATALOG_URL);
    // Safety net (2026-12-12): a test once published boards to the real default catalog on GitHub with the user's
    // stored credentials. A test app may push only to the local fixtures: pushInsteadOf takes the longest matching
    // prefix, so catalog.test pushes keep the fixture route and every other remote push goes to a path that does not
    // exist and fails before any network access or credential lookup.
    const blockedPush = pathToFileURL(path.join(profilePath, "push-blocked-outside-test-fixtures")).href;
    setUrl(`url.${fixtureUrl}.pushInsteadOf`, "https://catalog.test/");
    for (const prefix of ["https://", "http://", "ssh://", "git@"]) setUrl(`url.${blockedPush}.pushInsteadOf`, prefix);
    // The system configuration still applies to the app under test. A global value wins over it and a repository's
    // own value wins over this one. The empty credential helper clears the list, so no stored login is used.
    setUrl("commit.gpgsign", "false");
    setUrl("tag.gpgSign", "false");
    setUrl("core.hooksPath", noHooksDirectory.replaceAll("\\", "/"));
    setUrl("credential.helper", "");
    return configPath;
}

/** Write the files that a test instance reads from its profile. */
export async function writeTestProfileFiles(profilePath) {
    return {
        audioCaptureFile: await writeTestAudioCaptureWav(profilePath),
        gitConfigFile: await prepareTestGitConfig(profilePath),
    };
}

/** The environment of a test instance (owned run or --open) of one worker, and of its product runner. */
export function testInstanceEnvironment(worker, { audioCaptureFile, gitConfigFile }) {
    const env = {
        ...process.env,
        [WORKER_ENV]: String(worker.index),
        // A test instance accepts the HTTPS fixture's test certificate, and only that one.
        PERSEPHONE_TEST_TRUSTED_CERTIFICATES: fixtureCertificateFingerprint(),
        PERSEPHONE_TEST_BOARDS_CATALOG_URL: `${httpFixtureUrl(worker)}/boards-catalog`,
        PERSEPHONE_TEST_UPDATE_URL: `${httpFixtureUrl(worker)}/update-release/latest`,
        PERSEPHONE_TEST_AUDIO_CAPTURE_FILE: audioCaptureFile,
        // A download that receives nothing ends after this limit instead of the product's 180 s.
        PERSEPHONE_TEST_GIT_SILENCE_MS: "10000",
        [TEST_GIT_CONFIG_GLOBAL_ENV]: gitConfigFile,
    };
    // Linux: an app that inherits CHROME_DESKTOP dies at start (TestLauncher.appEnvironment).
    if (isLinux) delete env.CHROME_DESKTOP;
    return env;
}

/** The environment of a product runner that attaches: the app already has its own. */
export function attachedRunnerEnvironment(worker) {
    const env = { ...process.env, [WORKER_ENV]: String(worker.index), PERSEPHONE_TEST_TRUSTED_CERTIFICATES: fixtureCertificateFingerprint() };
    delete env.PERSEPHONE_TEST_AUDIO_CAPTURE_FILE;
    delete env.PERSEPHONE_TEST_UPDATE_URL;
    delete env.PERSEPHONE_TEST_GIT_SILENCE_MS;
    delete env[TEST_GIT_CONFIG_GLOBAL_ENV];
    return env;
}

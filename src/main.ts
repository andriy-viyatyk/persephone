import { app, dialog } from "electron";
import fs from "node:fs";
import path from "node:path";
import { t } from "./shared/i18n/t";
import { parseApplicationProfile } from "./main/app/application-profile";
// Static import on purpose: setupMainProcess registers `app.on("ready")`, which a dynamic import
// could miss. No module in its graph reads userData at load time (data paths resolve lazily), so
// the profile's setPath below still takes effect for everything.
import { setupMainProcess } from "./main/app/main-setup";
import { singleInstanceData } from "./main/app/launch-inputs";
import { hasTestControllerArguments, parseInitSuiteArguments, parseTestControllerArguments } from "./main/test-mode/arguments";
import { startTestController } from "./main/test-mode/controller";
import { initializeTestSuite } from "./main/test-mode/init-suite";
import { errMessage } from "./shared/utils";
import { guardStandardStreams } from "./main/app/stdio-guard";
import { isWindows } from "./shared/platform";

guardStandardStreams();

function startWithProfile(profile: ReturnType<typeof parseApplicationProfile>): void {
    const { name, directory: profileDirectory } = profile;
    if (name) {
        // A named profile gets its own data root; Chromium's single-instance lock is keyed on the
        // userData directory, so setting it before requestSingleInstanceLock separates the lock too.
        const directory = profileDirectory ?? path.join(app.getPath("appData"), "persephone-profiles", name);
        fs.mkdirSync(directory, { recursive: true });
        app.setPath("userData", directory);
        if (app.getPath("sessionData") !== directory) app.setPath("sessionData", directory);
        // Separate taskbar group for the profile's normal windows (board windows set their own ids).
        if (isWindows) app.setAppUserModelId(`com.viyatyk.persephone.profile.${name}`);
    }
    if (!app.requestSingleInstanceLock(singleInstanceData())) app.quit();
    else setupMainProcess();
}

let profile: ReturnType<typeof parseApplicationProfile> | undefined;
const startupArguments = process.argv.slice(process.defaultApp ? 2 : 1);
try {
    profile = parseApplicationProfile(startupArguments);
    const initArgumentsPresent = profile.remainingArgs.some((argument) => argument === "--init" || argument.startsWith("--init="));
    const initArguments = initArgumentsPresent ? parseInitSuiteArguments(profile.remainingArgs, process.cwd()) : undefined;
    if (initArguments) {
        void initializeTestSuite(initArguments.destination).then((exitCode) => app.exit(exitCode));
    } else {
        const testArguments = parseTestControllerArguments(profile.remainingArgs);
        if (testArguments) {
            void startTestController(profile, testArguments);
        } else startWithProfile(profile);
    }
} catch (error) {
    const initArgumentsPresent = process.argv.some((argument) => argument === "--init" || argument.startsWith("--init="));
    if (initArgumentsPresent) {
        console.error(`Test suite init arguments: ${errMessage(error)}`);
        app.exit(1);
    } else if (hasTestControllerArguments(startupArguments)) {
        // Any controller flag, not only --test: "--log x.txt" alone is a test-runner mistake to report on
        // the console and exit, not a reason for a modal dialog the command line would wait on (US-2405).
        console.error(`Test runner arguments: ${errMessage(error)}`);
        app.exit(1);
    } else {
        dialog.showErrorBox(t("main.profileErrorTitle"), t("main.profileError"));
        app.quit();
    }
}

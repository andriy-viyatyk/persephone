// Profile actions of the Settings page, shared by the profile test files.
const SECTION = '[data-name="settings-section-browser-profiles"]';

/** Script text: the row root of the profile `name` in the Browser Profiles section, as `row`. */
function profileRow(name) {
    return `const label = Array.from(document.querySelectorAll('${SECTION} span'))
        .find((node) => node.textContent === ${JSON.stringify(name)});
    const row = label?.parentElement?.parentElement?.parentElement;`;
}

/** Open Settings, press a button of the profile's row and confirm the question with `answer`. */
async function askProfile(ctx, name, find, answer) {
    await ctx.app.pages.showSettingsPage();
    await ctx.waitFor(
        (active) => active.app.window.screen.evaluate(`() => { ${profileRow(name)} return Boolean(row); }`),
        Boolean,
    );
    // The reply may arrive with the confirmation already open.
    await ctx.call("window.screen.evaluate", [`() => { ${profileRow(name)}
        const buttons = Array.from(row.firstElementChild.querySelectorAll("button"));
        (${find})(buttons).click(); }`], { dialog: true });
    await ctx.waitFor(
        (active) => active.call("dialogs[0].buttons", undefined, { dialog: true }).catch(() => []),
        (buttons) => buttons.includes(answer),
        { dialog: true },
    );
    await ctx.call("dialogs[0].click", [answer], { dialog: true });
}

/** "Remove profile", the last button of the row's header; returns when the profile is out of the list. */
export async function deleteProfile(ctx, name) {
    await askProfile(ctx, name, "(buttons) => buttons.at(-1)", "Delete");
    await ctx.waitFor((active) => active.app.settings.get("browser-profiles"),
        (profiles) => !profiles.some((profile) => profile.name === name), { timeout: 15000 });
}

export function clearProfileData(ctx, name) {
    return askProfile(ctx, name, `(buttons) => buttons.find((button) => button.textContent === "clear data")`, "Clear");
}

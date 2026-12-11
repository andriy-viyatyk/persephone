import type { IAutomationMethods } from "../api/types/automation";
import { AutomationSurface, type AutomationSurfaceOptions } from "./AutomationSurface";

/** The one list of shared automation members. Keep equal to BROWSER_AUTOMATION_MEMBERS (describe-tables-check enforces it). */
export const AUTOMATION_METHOD_NAMES = [
    "snapshot", "click", "focus", "hover", "type", "select", "check", "uncheck", "clear",
    "pressKey", "keyDown", "keyUp", "drag", "fillForm", "setInputFiles", "evaluate", "count",
    "isVisible", "isEnabled", "isChecked", "innerText", "allInnerTexts", "boundingBox", "query",
    "waitForFunction", "waitFor", "screenshot", "networkRequests", "waitForResponse",
    "consoleMessages", "pageErrors", "clickAt", "mouseDown", "mouseMove", "mouseUp", "wheel", "dragTo",
] as const;

// Compile-time: every IAutomationMethods key is listed (extra names fail at the surface lookup below).
type ListedName = typeof AUTOMATION_METHOD_NAMES[number];
const everyMemberListed: [Exclude<keyof IAutomationMethods, ListedName>] extends [never] ? true : never = true;
void everyMemberListed;

type Delegate = (...args: unknown[]) => unknown;

/**
 * Adds a one-line delegation `this.automation.<name>(...args)` to the prototype for every shared member the class
 * does not define itself. The class must hold its `AutomationSurface` in `this.automation`.
 */
export function applyAutomationMethods(host: { prototype: object }): void {
    for (const name of AUTOMATION_METHOD_NAMES) {
        if (Object.prototype.hasOwnProperty.call(host.prototype, name)) continue; // host override
        Object.defineProperty(host.prototype, name, {
            configurable: true, writable: true, enumerable: false,
            value(this: { automation: AutomationSurface }, ...args: unknown[]) {
                return (this.automation[name] as unknown as Delegate).apply(this.automation, args);
            },
        });
    }
}

/** Base for hosts that are not editor facades (`WindowScreen`). */
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export class AutomationMethods {
    protected readonly automation: AutomationSurface;
    constructor(options: AutomationSurfaceOptions) { this.automation = new AutomationSurface(options); }
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging -- members come from applyAutomationMethods
export interface AutomationMethods extends IAutomationMethods {}
applyAutomationMethods(AutomationMethods);

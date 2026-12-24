// @ts-check
// Flat ESLint config (ESLint 10). Replaces the legacy .eslintrc.json.
// Scope is deliberately ts/tsx-only, matching the old `--ext .ts,.tsx` behavior —
// js/mjs/cjs (build scripts, this config) stay unlinted, exactly as before.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
// eslint-plugin-import-x replaces eslint-plugin-import, which does not support ESLint 10 (US-2016).
import { importX, createNodeResolver } from "eslint-plugin-import-x";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import globals from "globals";
import { dirname, resolve } from "node:path";

const vanillaViewPlugin = {
    rules: {
        "no-constructor-listeners": createConstructorCallRule(
            (node) => isMemberCall(node, "addEventListener")
                || isMemberCall(node, "subscribe")
                || isThisCall(node, "listen")
                || isThisCall(node, "bind"),
            "VanillaView constructors must not install listeners or subscriptions.",
        ),
        "no-constructor-timers": createConstructorCallRule(
            (node) => isNamedCall(node, new Set([
                "setTimeout",
                "setInterval",
                "requestAnimationFrame",
                "queueMicrotask",
            ])) || isMemberCallInSet(node, new Set([
                "setTimeout",
                "setInterval",
                "requestAnimationFrame",
                "queueMicrotask",
            ])),
            "VanillaView constructors must not start timers or scheduled work.",
        ),
        "no-constructor-measurement": createConstructorCallRule(
            (node) => isMemberCall(node, "getBoundingClientRect")
                || isConstructorCall(node, "ResizeObserver")
                || isConstructorCall(node, "IntersectionObserver")
                || isLayoutMeasurement(node),
            "VanillaView constructors must not measure layout.",
        ),
        "no-constructor-uncreated-field": {
            meta: {
                type: "problem",
                schema: [],
                messages: {
                    uncreated: "Constructor reads this.{{field}} before the field is created; create it in the constructor or use it from onMount() onward.",
                },
            },
            create(context) {
                return classVisitors((classNode, constructor) => {
                    const lifecycleFields = findLifecycleFields(classNode);
                    if (lifecycleFields.size === 0 || !constructor) return;

                    const createdBeforeConstructor = findInitializedFields(classNode);
                    const constructorAssignments = new Set();
                    traverse(constructor.value.body, (node) => {
                        const field = assignmentField(node);
                        if (field) constructorAssignments.add(field);
                    });

                    traverse(constructor.value.body, (node) => {
                        if (node.type !== "MemberExpression") return;
                        const field = thisField(node);
                        if (!field || !lifecycleFields.has(field)) return;
                        if (field === "props" || field === "root") return;
                        if (isAssignmentTarget(node) || constructorAssignments.has(field)
                            || createdBeforeConstructor.has(field)) return;

                        context.report({ node, messageId: "uncreated", data: { field } });
                    });
                });
            },
        },
        "no-child-claim-twice": {
            meta: {
                type: "problem",
                schema: [],
                messages: {
                    duplicate: "VanillaView field this.{{field}} is claimed by child() more than once without releasing the previous child.",
                },
            },
            create(context) {
                return classVisitors((classNode) => {
                    const events = findClaimEvents(classNode);
                    const activeClaims = new Map();

                    for (const event of events) {
                        if (event.kind === "release") {
                            activeClaims.delete(event.field);
                            continue;
                        }
                        const previous = activeClaims.get(event.field);
                        if (previous && !areMutuallyExclusive(previous.node, event.node)) {
                            context.report({ node: event.node, messageId: "duplicate", data: { field: event.field } });
                        }
                        activeClaims.set(event.field, event);
                    }
                });
            },
        },
        // ESLint has no type information here: recognize same-file direct VanillaView subclasses
        // and the codebase's View/ViewImpl base-name convention as likely view classes. Limit
        // reports to named declarations; anonymous class expressions are used as constructor
        // adapters (for example Browser's PageSlot factory), not declared view hierarchy types.
        "no-indirect-view-subclass": {
            meta: {
                type: "problem",
                schema: [],
                messages: {
                    indirect: "{{className}} extends {{baseName}}; VanillaView subclasses must extend VanillaView directly.",
                },
            },
            create(context) {
                return {
                    "Program:exit"(program) {
                        const classes = [];
                        visitAllNodes(program, (node) => {
                            if (isClassNode(node)) classes.push(node);
                        });

                        const directViewBases = new Set();
                        for (const node of classes) {
                            if (node.superClass?.type !== "Identifier" || node.superClass.name !== "VanillaView") continue;
                            const name = node.id?.name
                                ?? (node.parent?.type === "VariableDeclarator" && node.parent.id.type === "Identifier"
                                    ? node.parent.id.name
                                    : undefined);
                            if (name) directViewBases.add(name);
                        }

                        for (const node of classes) {
                            if (node.type !== "ClassDeclaration" || !node.id) continue;
                            const baseName = node.superClass?.type === "Identifier" ? node.superClass.name : undefined;
                            if (!baseName || baseName === "VanillaView") continue;
                            if (!directViewBases.has(baseName) && !/(?:View|ViewImpl)$/.test(baseName)) continue;

                            const className = node.id?.name
                                ?? (node.parent?.type === "VariableDeclarator" && node.parent.id.type === "Identifier"
                                    ? node.parent.id.name
                                    : "Anonymous class");
                            context.report({
                                node: node.superClass,
                                messageId: "indirect",
                                data: { className, baseName },
                            });
                        }
                    },
                };
            },
        },
        "bind-handle-outside-mount": {
            meta: {
                type: "problem",
                schema: [],
                messages: {
                    discarded: "Retain this bind() handle and release it before rebinding in a repeatable method.",
                },
            },
            create(context) {
                return classVisitors((classNode) => {
                    for (const member of classNode.body.body) {
                        const methodName = memberNameFromDefinition(member);
                        if (!methodName || methodName === "constructor" || methodName === "onMount") continue;
                        const body = functionBody(member);
                        if (!body) continue;

                        traverseAll(body, (node) => {
                            if (!isThisCall(node, "bind")) return;
                            if (node.parent?.type === "ExpressionStatement" && node.parent.expression === node) {
                                context.report({ node, messageId: "discarded" });
                            }
                        });
                    }
                });
            },
        },
        "no-hardcoded-ui-strings": {
            meta: {
                type: "problem",
                schema: [],
                messages: {
                    hardcoded: "Hardcoded UI text; add it to the English i18n catalog and call t().",
                },
            },
            create(context) {
                const filename = context.filename.replace(/\\/g, "/");
                if (isExcludedI18nFile(filename)) return {};

                const settingsNativeTextBindings = new Set();
                const textElementBindings = new Set(["createTextElement"]);
                const literalHasLetters = (node) => {
                    if (node.type === "Literal") {
                        return typeof node.value === "string" && /\p{L}/u.test(node.value);
                    }
                    return node.type === "TemplateLiteral"
                        && node.quasis.some((quasi) => /\p{L}/u.test(quasi.value.cooked ?? quasi.value.raw));
                };
                const report = (node) => {
                    if (literalHasLetters(node)) context.report({ node, messageId: "hardcoded" });
                };
                const isInternalUiServiceCall = (callee, methodName) => callee.type === "MemberExpression"
                    && memberName(callee) === methodName
                    && (callee.object.type === "Identifier" && callee.object.name === "ui"
                        || callee.object.type === "MemberExpression"
                            && memberName(callee.object) === "ui"
                            && callee.object.object.type === "Identifier"
                            && ["app", "services"].includes(callee.object.object.name));
                const propertyKey = (node) => node.key.type === "Identifier"
                    ? node.key.name
                    : node.key.type === "Literal" && typeof node.key.value === "string"
                        ? node.key.value
                        : undefined;

                return {
                    ImportDeclaration(node) {
                        if (typeof node.source.value !== "string") return;
                        const source = resolve(dirname(filename), node.source.value).replace(/\\/g, "/");
                        if (source.endsWith("/src/renderer/editors/settings/sections/settings-native")
                            || source.endsWith("/src/renderer/editors/settings/sections/settings-native.ts")) {
                            for (const specifier of node.specifiers) {
                                if (specifier.type !== "ImportSpecifier") continue;
                                const imported = specifier.imported.name ?? specifier.imported.value;
                                if (imported === "text" || imported === "settingsFieldLabel") settingsNativeTextBindings.add(specifier.local.name);
                            }
                        }
                        for (const specifier of node.specifiers) {
                            if (specifier.type !== "ImportSpecifier") continue;
                            const imported = specifier.imported.name ?? specifier.imported.value;
                            if (imported === "createTextElement") textElementBindings.add(specifier.local.name);
                        }
                    },
                    Property(node) {
                        const key = propertyKey(node);
                        const isEditorRegistryName = filename.endsWith("/src/renderer/editors/register-editors.ts")
                            && key === "name";
                        if (["label", "title", "placeholder", "tooltip", "children", "emptyText", "emptyMessage", "ariaLabel", "aria-label"].includes(key)
                            || isEditorRegistryName) {
                            report(node.value);
                        }
                    },
                    AssignmentExpression(node) {
                        if (node.left.type !== "MemberExpression" || memberName(node.left) === undefined) return;
                        if (["textContent", "title", "placeholder"].includes(memberName(node.left))) report(node.right);
                    },
                    CallExpression(node) {
                        const argument = node.arguments[0];
                        if (!argument || argument.type === "SpreadElement") return;
                        const callee = node.callee;
                        const name = callee.type === "Identifier" ? callee.name : undefined;
                        const memberCalleeName = callee.type === "MemberExpression" ? memberName(callee) : undefined;
                        const isInternalUiTextCall = ["notify", "confirm", "input"].some((method) => isInternalUiServiceCall(callee, method));
                        if ((name && textElementBindings.has(name))
                            || (name && settingsNativeTextBindings.has(name))
                            || isInternalUiTextCall) report(argument);

                        if (/^show\w*Dialog$/.test(name ?? memberCalleeName ?? "") && argument.type === "ObjectExpression") {
                            for (const property of argument.properties) {
                                if (property.type === "Property" && propertyKey(property) === "message") report(property.value);
                            }
                        }

                        if (memberCalleeName === "setAttribute"
                            && argument.type === "Literal"
                            && ["aria-label", "title", "placeholder"].includes(argument.value)
                            && node.arguments[1]
                            && node.arguments[1].type !== "SpreadElement") {
                            report(node.arguments[1]);
                        }
                    },
                };
            },
        },
    },
};

// Platform checks outside platform modules and backends (guardrail 12). Platform branches live in backends
// (src/shared/platform-backend.ts) or the feature table. Each entry is a stated exception: `max` counts
// process.platform / os.platform() reads plus isLinux / isWindows / isMac references in that file, and `reason` says why
// the file branches on the platform. Lower `max` as uses go away; a budget larger than the real count fails lint.
const platformChecks = {
    // Path separators, case and name semantics (Windows paths are different strings, not a different feature).
    "src/main/os/path-watch-paths.ts": { max: 3, reason: "Separator class in the archive-boundary regex, trailing-separator trimming and device-prefix refusal differ between Windows (both slashes) and POSIX (forward slash only)." },
    "src/main/os/path-watch-service.ts": { max: 1, reason: "The trailing-separator folder test differs between Windows (both slashes) and POSIX (forward slash only)." },
    "src/renderer/core/utils/file-path.ts": { max: 2, reason: "Archive inner paths: Windows uses path.basename / path.extname (both separators), POSIX uses path.posix (a backslash is a name character)." },
    "src/renderer/content/tree-providers/local-entry-name.ts": { max: 1, reason: "Windows reserved device names, forbidden characters and trailing dot or space in new file names." },
    "src/renderer/content/link-utils.ts": { max: 2, reason: "file:///C:/... strips 8 characters on Windows and 7 on POSIX (leading slash kept); a leading slash is a plausible local path only off Windows." },
    "src/renderer/api/boards/board-file-masks.ts": { max: 1, reason: "A backslash separates path parts only on Windows." },
    "src/renderer/components/icons/language-icon-resolver.ts": { max: 1, reason: "A backslash separates path parts only on Windows; same rule as board-file-masks, for icon lookup by file name." },
    "src/renderer/components/tree-provider/tree-drop-os-source.ts": { max: 1, reason: "OS drop root: Windows drive or UNC share, a single slash on POSIX." },
    "src/renderer/core/utils/text-encoding.ts": { max: 1, reason: "Last-resort codec: windows-1251 on Windows, locale-derived elsewhere." },

    // Windows-only native API (nothing to branch to on Linux; a backend would hold one real and one empty method).
    "src/main.ts": { max: 1, reason: "app.setAppUserModelId (taskbar grouping) exists on Windows only." },
    "src/main/windows/open-window.ts": { max: 2, reason: "BrowserWindow.setAppDetails (taskbar relaunch command and name for board windows) is a Windows-only Electron API." },
    "src/main/downloads/download-service.ts": { max: 1, reason: "Mark-of-the-Web (Zone.Identifier stream) is an NTFS feature." },
    "src/main/windows/virtual-desktop-manager.ts": { max: 2, reason: "Windows virtual-desktop COM API; the class throws elsewhere." },
    "src/main/windows/native-dialog-tracker.ts": { max: 3, reason: "Dialog title and cancellation go through the Windows helper process and HWND; other platforms report the dialog kind only." },
    "src/main/mcp/ai-vision/main-root.ts": { max: 3, reason: "Member descriptions for the native-dialog API state what works on this platform (Windows-only title and cancel)." },
    "src/main/module-service/record.ts": { max: 1, reason: "taskkill /T for the child tree is needed on Windows only; POSIX kills the process group." },
    "src/main/board/board-file-access.ts": { max: 1, reason: "normalizeWindowsComponents (trailing dots and spaces, 8.3 names) runs before realpath; POSIX uses path.normalize." },
    "src/main/processes/command-runner.ts": { max: 3, reason: "taskkill tree kill and detached spawn mode on Windows vs POSIX process groups; Linux direct-command parsing when shell is false." },

    // Process, IPC and session model (different OS mechanism for the same job inside one small file, or a pick between existing modules).
    "src/main/app/pipe-server.ts": { max: 3, reason: "Named pipe on Windows, Unix socket with stale-file cleanup on Linux." },
    "src/main/os/os-drag-service.ts": { max: 3, reason: "Windows drags through Electron files; Linux delegates to os-drag-service-linux.ts; other platforms do nothing." },
    "src/main/windows/desktop-awareness.ts": { max: 1, reason: "Electron powerMonitor lock events are not delivered on Linux; the Linux watcher (desktop-awareness-linux.ts) is started instead." },
    "src/main/module-service/process-environment.ts": { max: 1, reason: "Selects the Linux or Windows environment-key table, both already in -linux.ts / -windows.ts files." },
    "src/main/test-mode/board-process-sandbox.ts": { max: 2, reason: "Selects board-process-sandbox-windows.ts or board-process-sandbox-linux.ts." },
    "src/main/board/board-process-environment.ts": { max: 1, reason: "Board data root is under LOCALAPPDATA on Windows (existing installs) and userData/board-data on Linux." },
    "src/main/windows/window-platform-policy.ts": { max: 3, reason: "The policy table itself: Linux compositors restrict window positioning and ready-to-show." },
    "src/main/app/main-setup.ts": { max: 1, reason: "window-all-closed quits except on macOS (Electron convention)." },
    "src/main/git/git-binary.ts": { max: 11, reason: "One owner of the bundled Git layout: cmd/git.exe plus MSYS ucrt64 PATH on Windows, bin/git plus GIT_CONFIG_SYSTEM / GIT_TEMPLATE_DIR on Linux, x64 win32 or linux bundles only." },
    "src/renderer/api/settings/external-executable-settings.ts": { max: 1, reason: "The renderer's platform-keyed text table for the Tor, VLC and terminal settings (platformKey): the one ternary for them (US-2385)." },
    "src/renderer/editors/board/board-shortcut.ts": { max: 1, reason: "Linux uses a custom save dialog (linux-board-shortcut-options.ts) because .desktop files need a name and location choice; Windows uses the native save dialog." },
    "src/renderer/editors/browser/BrowserEditor.ts": { max: 1, reason: "Windows needs a configured tor.exe (existence check); Linux resolves Tor from PATH." },

    // Presentation and key labels.
    "src/renderer/theme/p-vars.ts": { max: 4, reason: "Font stacks per OS (Consolas / Segoe UI vs Ubuntu Mono / DejaVu). theme/ may import only shared/platform.ts, so no backend." },
    "src/shared/keymap.ts": { max: 1, reason: "primaryModifier label: Cmd on macOS, Ctrl elsewhere." },

    // Separate processes (cannot load main-process backends).
    "src/terminal-host/session-kill.ts": { max: 2, reason: "Windows pty.kill() vs Linux process-group signals." },
    "src/terminal-host/session-launch.ts": { max: 2, reason: "Absolute-path test (path.win32 vs path) and the POSIX executable-bit check for the selected shell." },
    "src/terminal-host/shells.ts": { max: 1, reason: "The Windows shell list." },
    "src/test-host/launcher.ts": { max: 2, reason: "taskkill tree kill on Windows; Linux removes CHROME_DESKTOP from the app environment (US-2203)." },
    "src/test-host/file-hooks.ts": { max: 1, reason: "Windows-only test requirements are skipped off Windows (automaticRequirementReason)." },
};
for (const [file, entry] of Object.entries(platformChecks)) {
    if (!entry.reason?.trim() || !(entry.max > 0)) throw new Error(`platformChecks["${file}"] needs max > 0 and a reason`);
}

const platformIdentityNames = new Set(["isLinux", "isWindows", "isMac"]);
const platformModuleSource = /(^|[/])platform([.]js)?$/;
const platformExemptFiles = new Set([
    "src/shared/platform.ts", "src/shared/platform-features.ts", "src/shared/platform-backend.ts",
]);

// Backends (`*-linux.ts`, `*-windows.ts`) and older platform modules (`linux-*.ts`, `windows-*.ts`). `open-windows.ts` is
// the window registry, not a backend.
function isPlatformModule(filePath) {
    if (platformExemptFiles.has(filePath)) return true;
    if (filePath === "src/main/windows/open-windows.ts") return false;
    const name = filePath.slice(filePath.lastIndexOf("/") + 1);
    return /-(linux|windows)[.]ts$/.test(name) || /^(linux|windows)-.+[.]ts$/.test(name);
}
for (const file of Object.keys(platformChecks)) {
    if (isPlatformModule(file)) throw new Error(`platformChecks["${file}"] is an exempt platform module; remove the entry`);
}


const platformCheckPlugin = {
    rules: {
        "no-scattered-platform-checks": {
            meta: {
                type: "problem",
                schema: [],
                messages: {
                    scattered: "Platform branches live in backends (src/shared/platform-backend.ts) or the feature table; a remaining check needs an allowlist entry with a reason (platformChecks in eslint.config.mjs).",
                    unused: "platformChecks allows {{max}} platform checks in this file but {{count}} remain; lower the entry (or delete it) in eslint.config.mjs.",
                },
            },
            create(context) {
                const normalizedFilename = context.filename.replace(/\\/g, "/");
                const srcIndex = normalizedFilename.lastIndexOf("/src/");
                const filePath = srcIndex >= 0 ? normalizedFilename.slice(srcIndex + 1) : normalizedFilename;
                if (!filePath.startsWith("src/")) return {};
                if (isPlatformModule(filePath)) return {};
                const maximum = platformChecks[filePath]?.max ?? 0;
                let occurrenceCount = 0;
                const countOccurrence = (node) => {
                    occurrenceCount += 1;
                    if (occurrenceCount > maximum) context.report({ node, messageId: "scattered" });
                };
                const importedName = (specifier) => specifier.imported?.name ?? specifier.imported?.value;
                return {
                    ImportDeclaration(node) {
                        if (!platformModuleSource.test(node.source.value)) return;
                        for (const specifier of node.specifiers) {
                            if (specifier.type === "ImportSpecifier" && platformIdentityNames.has(importedName(specifier))) {
                                for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
                                    for (const reference of variable.references) countOccurrence(reference.identifier);
                                }
                            } else if (specifier.type === "ImportNamespaceSpecifier") {
                                for (const variable of context.sourceCode.getDeclaredVariables(specifier)) {
                                    for (const reference of variable.references) {
                                        const parent = reference.identifier.parent;
                                        if (parent?.type === "MemberExpression" && !parent.computed
                                            && platformIdentityNames.has(parent.property.name)) countOccurrence(parent);
                                    }
                                }
                            }
                        }
                    },
                    ExportNamedDeclaration(node) {
                        if (!node.source || !platformModuleSource.test(node.source.value)) return;
                        for (const specifier of node.specifiers) {
                            if (platformIdentityNames.has(specifier.local.name)) countOccurrence(specifier);
                        }
                    },
                    "Program:exit"() {
                        const entry = platformChecks[filePath];
                        if (entry && occurrenceCount < entry.max) {
                            context.report({ loc: { line: 1, column: 0 }, messageId: "unused", data: { max: entry.max, count: occurrenceCount } });
                        }
                    },
                    MemberExpression(node) {
                        if (node.computed || node.property.type !== "Identifier" || node.property.name !== "platform") return;
                        const object = node.object;
                        const isProcess = object.type === "Identifier" && object.name === "process";
                        const isGlobalProcess = object.type === "MemberExpression" && !object.computed
                            && object.object.type === "Identifier" && object.object.name === "globalThis"
                            && object.property.type === "Identifier" && object.property.name === "process";
                        if (isProcess || isGlobalProcess) countOccurrence(node);
                    },
                    CallExpression(node) {
                        const callee = node.callee;
                        if (callee.type === "MemberExpression" && !callee.computed
                            && callee.object.type === "Identifier" && callee.object.name === "os"
                            && callee.property.type === "Identifier" && callee.property.name === "platform") {
                            countOccurrence(node);
                        }
                    },
                };
            },
        },
    },
};

function isExcludedI18nFile(filename) {
    return filename.includes("/src/shared/i18n/")
        || filename.includes("/src/renderer/automation/")
        || filename.includes("/src/renderer/scripting/ai-vision/")
        || filename.includes("/src/renderer/scripting/api-wrapper/")
        || (filename.includes("/src/main/mcp/") && !filename.endsWith("/mcp-http-server.ts"))
        || filename.includes("/src/renderer/api/mcp/")
        || filename.includes("/src/renderer/api/types/")
        // The shim keeps English boot fallbacks and runtime errors; visible menu text is host-resolved.
        || filename.endsWith("/src/board-shim.ts")
        || filename.includes("/src/board-shim/")
        // Settings catalog: descriptions, row labels, purposes and paths are agent-only (ai-vision).
        || filename.endsWith("/src/renderer/editors/settings/settings-catalog.ts")
        || /\/(?:test|tests|__tests__|stories)\//.test(filename)
        || /(?:^|\/)[^/]*(?:\.test|\.spec|\.story)\.[jt]sx?$/.test(filename);
}

function createConstructorCallRule(matcher, message) {
    return {
        meta: { type: "problem", schema: [], messages: { violation: message } },
        create(context) {
            return classVisitors((_classNode, constructor) => {
                if (!constructor) return;
                traverse(constructor.value.body, (node) => {
                    if (matcher(node)) {
                        context.report({ node, messageId: "violation" });
                    }
                });
            });
        },
    };
}

function classVisitors(inspect) {
    return {
        ClassDeclaration(node) {
            inspectVanillaClass(node, inspect);
        },
        ClassExpression(node) {
            inspectVanillaClass(node, inspect);
        },
    };
}

function inspectVanillaClass(node, inspect) {
    if (node.superClass?.type !== "Identifier" || node.superClass.name !== "VanillaView") return;
    const constructor = node.body.body.find((member) =>
        member.type === "MethodDefinition"
        && member.kind === "constructor",
    );
    inspect(node, constructor);
}

function traverse(node, visit) {
    if (isClassNode(node)) return;
    visit(node);
    if (isFunctionNode(node)) return;

    for (const [key, value] of Object.entries(node)) {
        if (key === "parent" || key === "tokens" || key === "comments" || key === "range" || key === "loc") {
            continue;
        }
        if (Array.isArray(value)) {
            value.forEach((child) => {
                if (child && typeof child.type === "string") traverse(child, visit);
            });
        } else if (value && typeof value.type === "string") {
            traverse(value, visit);
        }
    }
}

function traverseAll(node, visit) {
    if (isClassNode(node)) return;
    visit(node);
    for (const [key, value] of Object.entries(node)) {
        if (key === "parent" || key === "tokens" || key === "comments" || key === "range" || key === "loc") {
            continue;
        }
        if (Array.isArray(value)) {
            value.forEach((child) => {
                if (child && typeof child.type === "string") traverseAll(child, visit);
            });
        } else if (value && typeof value.type === "string") {
            traverseAll(value, visit);
        }
    }
}

function visitAllNodes(node, visit) {
    if (!node || typeof node.type !== "string") return;
    visit(node);
    for (const [key, value] of Object.entries(node)) {
        if (key === "parent" || key === "tokens" || key === "comments" || key === "range" || key === "loc") continue;
        if (Array.isArray(value)) {
            value.forEach((child) => visitAllNodes(child, visit));
        } else if (value && typeof value.type === "string") {
            visitAllNodes(value, visit);
        }
    }
}

function isFunctionNode(node) {
    return node?.type === "FunctionExpression"
        || node?.type === "ArrowFunctionExpression"
        || node?.type === "FunctionDeclaration";
}

function isClassNode(node) {
    return node?.type === "ClassDeclaration" || node?.type === "ClassExpression";
}

function thisField(node) {
    if (node.type !== "MemberExpression" || node.object.type !== "ThisExpression") return undefined;
    if (!node.computed && node.property.type === "Identifier") return node.property.name;
    if (node.computed && node.property.type === "Literal" && typeof node.property.value === "string") {
        return node.property.value;
    }
    return undefined;
}

function assignmentField(node) {
    if (node.type !== "AssignmentExpression") return undefined;
    return thisField(node.left);
}

function isAssignmentTarget(node) {
    const parent = node.parent;
    return (parent?.type === "AssignmentExpression" && parent.left === node)
        || (parent?.type === "UpdateExpression" && parent.argument === node);
}

function memberName(node) {
    if (node.type !== "MemberExpression") return undefined;
    if (!node.computed && node.property.type === "Identifier") return node.property.name;
    if (node.computed && node.property.type === "Literal" && typeof node.property.value === "string") {
        return node.property.value;
    }
    return undefined;
}

function isMemberCall(node, name) {
    return node.type === "CallExpression"
        && node.callee.type === "MemberExpression"
        && memberName(node.callee) === name;
}

function isMemberCallInSet(node, names) {
    return node.type === "CallExpression"
        && node.callee.type === "MemberExpression"
        && names.has(memberName(node.callee));
}

function isThisCall(node, name) {
    return isMemberCall(node, name) && node.callee.object.type === "ThisExpression";
}

function isNamedCall(node, names) {
    return node.type === "CallExpression"
        && node.callee.type === "Identifier"
        && names.has(node.callee.name);
}

function isConstructorCall(node, name) {
    return node.type === "NewExpression"
        && node.callee.type === "Identifier"
        && node.callee.name === name;
}

function isLayoutMeasurement(node) {
    if (node.type !== "MemberExpression") return false;
    const name = memberName(node);
    return name !== undefined && /^(?:offset|client)/.test(name);
}

function findInitializedFields(classNode) {
    const fields = new Set(["root", "props"]);
    for (const member of classNode.body.body) {
        if (member.type === "PropertyDefinition" && member.value) {
            const name = memberNameFromDefinition(member);
            if (name) fields.add(name);
        }
    }
    return fields;
}

function memberNameFromDefinition(member) {
    if (!member.computed && member.key.type === "Identifier") return member.key.name;
    if (member.computed && member.key.type === "Literal" && typeof member.key.value === "string") {
        return member.key.value;
    }
    return undefined;
}

function findLifecycleFields(classNode) {
    const writes = new Map();
    for (const member of classNode.body.body) {
        const body = functionBody(member);
        const memberName = memberNameFromDefinition(member);
        if (member.type === "PropertyDefinition" && member.value && memberName) {
            writes.set(memberName, new Set(["field-initializer"]));
            continue;
        }
        if (!body) continue;
        const owner = memberName ?? "method";
        traverse(body, (node) => {
            const field = assignmentField(node);
            if (!field) return;
            const owners = writes.get(field) ?? new Set();
            owners.add(owner);
            writes.set(field, owners);
        });
    }
    const fields = new Set();
    writes.forEach((owners, field) => {
        if ([...owners].every((owner) => owner === "onMount" || owner === "onUpdate")) {
            fields.add(field);
        }
    });
    return fields;
}

function findClaimEvents(classNode) {
    const aliases = new Map();
    const helperReleases = new Map();
    const events = [];
    const members = classNode.body.body;

    for (const member of members) {
        const body = functionBody(member);
        if (!body) continue;
        traverseAll(body, (node) => {
            if (node.type !== "VariableDeclarator" || node.id.type !== "Identifier") return;
            const field = node.init && thisField(node.init);
            if (field) aliases.set(node.id.name, field);
        });
    }

    for (const member of members) {
        const body = functionBody(member);
        if (!body) continue;
        const helperName = memberNameFromDefinition(member);
        const releases = new Set();
        traverseAll(body, (node) => {
            const release = releaseField(node, aliases);
            if (release) releases.add(release);
        });
        if (helperName && releases.size > 0) helperReleases.set(helperName, releases);
    }

    for (const member of members) {
        const body = functionBody(member);
        if (!body) continue;
        traverseAll(body, (node) => {
            if (node.type === "CallExpression" && isThisCall(node, "child")) {
                const assignment = node.parent;
                const field = assignment?.type === "AssignmentExpression"
                    && assignment.right === node
                    ? thisField(assignment.left)
                    : undefined;
                if (field) events.push({ kind: "claim", field, node: assignment });
            }

            if (node.type !== "CallExpression") return;
            const release = releaseField(node, aliases);
            if (release) events.push({ kind: "release", field: release, node });

            if (isThisCall(node, memberName(node.callee)) && node.arguments.length === 0) {
                const helper = helperReleases.get(memberName(node.callee));
                helper?.forEach((field) => events.push({ kind: "release", field, node }));
            }
        });
    }

    return events.sort((left, right) => left.node.range[0] - right.node.range[0]);
}

function functionBody(member) {
    if (member.type === "MethodDefinition") return member.value.body;
    if (member.type === "PropertyDefinition" && isFunctionNode(member.value)) return member.value.body;
    return undefined;
}

function releaseField(node, aliases) {
    if (!isThisCall(node, "releaseChild") || node.arguments.length !== 1) return undefined;
    const argument = node.arguments[0];
    return thisField(argument) ?? (argument.type === "Identifier" ? aliases.get(argument.name) : undefined);
}

function areMutuallyExclusive(first, second) {
    let ancestor = first.parent;
    while (ancestor) {
        if (ancestor.type === "IfStatement"
            && isWithin(first, ancestor.consequent)
            && isWithin(second, ancestor.alternate)) return true;
        ancestor = ancestor.parent;
    }
    ancestor = second.parent;
    while (ancestor) {
        if (ancestor.type === "IfStatement"
            && isWithin(second, ancestor.consequent)
            && isWithin(first, ancestor.alternate)) return true;
        ancestor = ancestor.parent;
    }
    return false;
}

function isWithin(node, ancestor) {
    if (!ancestor) return false;
    let current = node;
    while (current) {
        if (current === ancestor) return true;
        current = current.parent;
    }
    return false;
}

const uiImportZone = {
    target: [
        "./src/renderer/api", "./src/renderer/audio", "./src/renderer/automation",
        "./src/renderer/components", "./src/renderer/content", "./src/renderer/core",
        "./src/renderer/editors", "./src/renderer/guides", "./src/renderer/i18n",
        "./src/renderer/scripting", "./src/renderer/theme", "./src/renderer/types",
        "./src/renderer/uikit",
    ],
    from: "./src/renderer/ui",
    message: "Nothing outside ui/ imports ui/ (EPIC-176): ui/ holds shell views only. Put models and services in api/, editor-owned views in their editor folder.",
};

const coreBoundary = (extra = []) => ({
    target: "./src/renderer/core", from: ".",
    except: ["node_modules", "src/renderer/core", "src/shared", ...extra],
    message: "core/ may depend only on core/, shared/ and external packages.",
});
const sharedBoundary = (extra = []) => ({
    target: "./src/shared", from: ".",
    except: ["node_modules", "src/shared", "src/ipc", ...extra],
    message: "shared/ may depend only on shared/, ipc/ and external packages.",
});

const contentZones = [
    { target: "./src/renderer/content", from: ["./src/renderer/components", "./src/renderer/scripting"],
        message: "content/ must not import components/ or scripting/." },
    { target: "./src/renderer/content", from: "./src/renderer/editors",
        except: ["base/editor-catalog.ts", "base/editorRegistry.ts", "browser/BrowserEditor.ts"],
        message: "content/ may use only the documented editor catalog, registry, and browser action seams." },
];
const componentsZone = { target: "./src/renderer/components", from: "./src/renderer/editors",
    except: ["base/editor-catalog.ts"],
    message: "components/ may import only the generic editor catalog from editors/." };
const componentsScriptingZone = { target: "./src/renderer/components", from: "./src/renderer/scripting",
    message: "components/ must not import scripting/." };
const uikitZone = { target: "./src/renderer/uikit", from: "./src",
    // shared/disposable-store.ts: the one dependency-free cleanup primitive that VanillaView and three models own (moved from
    // core/utils so main can use it, US-2372). shared/shortcut-keys.ts: the shortcut letter rule, no imports (US-2533).
    // Copying the two files is all a standalone uikit package needs.
    except: ["renderer/uikit", "renderer/core", "renderer/theme", "shared/disposable-store.ts",
        "shared/shortcut-keys.ts"],
    message: "Rule 6: uikit/ imports only core/, theme/, itself, shared/disposable-store.ts and shared/shortcut-keys.ts." };
const themeZones = [
    { target: "./src/renderer/theme", from: ["./src/renderer/api", "./src/renderer/audio",
        "./src/renderer/automation", "./src/renderer/components", "./src/renderer/content",
        "./src/renderer/editors", "./src/renderer/guides", "./src/renderer/i18n",
        "./src/renderer/scripting", "./src/renderer/types", "./src/renderer/uikit", "./src/main"],
        message: "theme/ must not import application layers or uikit/." },
    { target: "./src/renderer/theme", from: "./src/shared", except: ["platform.ts"],
        message: "theme/ may import only shared/platform.ts for platform-specific theme values." },
    { target: "./src/renderer/theme", from: "./src/ipc", except: ["renderer/api.ts"],
        message: "theme/ uses IPC only for native theme synchronization." },
];
const apiBoardZone = { target: "./src/renderer/api", from: "./src/renderer/editors/board",
    message: "api/ must not import editors/board/ (US-1824)." };
const capabilitiesBoardZone = { target: "./src/renderer/api/capabilities", from: "./src/renderer/editors/board",
    message: "capabilities/ must not import editors/board/ (EPIC-145)." };
const audioZone = { target: "./src/renderer/audio", from: ["./src/renderer/api", "./src/renderer/automation",
    "./src/renderer/components", "./src/renderer/content", "./src/renderer/core", "./src/renderer/editors",
    "./src/renderer/guides", "./src/renderer/i18n", "./src/renderer/scripting", "./src/renderer/theme",
    "./src/renderer/types", "./src/renderer/uikit"], message: "audio/ must not import other renderer layers." };
const guidesZone = { target: "./src/renderer/guides", from: ["./src/renderer/audio", "./src/renderer/automation",
    "./src/renderer/components", "./src/renderer/content", "./src/renderer/editors", "./src/renderer/i18n",
    "./src/renderer/scripting", "./src/renderer/theme", "./src/renderer/types", "./src/renderer/uikit"],
    message: "guides/ must not import upper renderer layers." };
const i18nZone = { target: "./src/renderer/i18n", from: ["./src/renderer/api", "./src/renderer/audio", "./src/renderer/automation",
    "./src/renderer/components", "./src/renderer/content", "./src/renderer/editors", "./src/renderer/guides",
    "./src/renderer/scripting", "./src/renderer/theme", "./src/renderer/types"],
    message: "i18n/ must not import upper application layers." };
const automationZone = { target: "./src/renderer/automation", from: ["./src/renderer/audio", "./src/renderer/components",
    "./src/renderer/content", "./src/renderer/editors", "./src/renderer/guides", "./src/renderer/i18n",
    "./src/renderer/scripting", "./src/renderer/theme", "./src/renderer/types", "./src/renderer/uikit"],
    message: "automation/ imports only api/, core/, IPC, and shared contracts." };
// EPIC-235: the generic Git plumbing never depends on board rules; board code builds on it.
const mainGitZone = { target: "./src/main/git",
    from: ["./src/main/board-catalog", "./src/shared/board", "./src/main/catalog", "./src/shared/catalog"],
    message: "main/git/ is generic Git plumbing; catalog and board rules build on it (EPIC-235)." };
// EPIC-268: git, then catalog, then boards. main/catalog/ serves every catalog kind.
const mainCatalogZone = { target: "./src/main/catalog",
    from: ["./src/main/board-catalog", "./src/main/board", "./src/shared/board"],
    message: "main/catalog/ is neutral for every catalog kind; board catalog code in main/board-catalog/ builds on it (EPIC-268)." };

export default tseslint.config(
    // Global ignores (flat-config replacement for ignorePatterns). The *.{js,jsx,mjs,cjs}
    // globs re-create the old `--ext .ts,.tsx` scope: only TypeScript is linted, so build
    // scripts, this config file, and vite/forge JS never enter the run.
    {
        ignores: [
            "scratches/**",
            ".cache/dugite-git/**",
            ".persephone/**",
            "assets/editor-types/**",
            "out/**",
            ".vite/**",
            "dist/**",
            "release/**",
            "**/*.js",
            "**/*.jsx",
            "**/*.mjs",
            "**/*.cjs",
        ],
    },

    // The legacy .eslintrc did not report unused eslint-disable directives (eslintrc default
    // is "off"); ESLint 9 flat config defaults this to "warn". Keep the old behavior — the
    // codebase carries directives for rules that were renamed across the plugin upgrades, and
    // cleaning them up is a separate concern, not part of this toolchain migration.
    {
        linterOptions: {
            reportUnusedDisableDirectives: "off",
        },
    },

    // Main config — ts/tsx only.
    {
        files: ["**/*.ts", "**/*.tsx"],
        extends: [
            js.configs.recommended,
            // Array; bundles eslint-recommended (core-rule disables) + recommended TS rules.
            ...tseslint.configs.recommended,
            importX.flatConfigs.recommended,
            importX.flatConfigs.electron,
            importX.flatConfigs.typescript,
        ],
        plugins: {
            "vanilla-view": vanillaViewPlugin,
            "platform-check": platformCheckPlugin,
        },
        languageOptions: {
            parser: tseslint.parser,
            globals: {
                ...globals.browser,
                ...globals.node,
                ...globals.es2021,
            },
        },
        settings: {
            "import-x/resolver-next": [
                createTypeScriptImportResolver({ alwaysTryTypes: true }),
                createNodeResolver(),
            ],
        },
        rules: {
            // ---- carried over verbatim from .eslintrc.json ----
            "no-useless-escape": "off",
            "@typescript-eslint/no-empty-function": "off",
            "import-x/no-named-as-default-member": "off",
            "@typescript-eslint/no-unused-vars": [
                "warn",
                {
                    argsIgnorePattern: "^_",
                    varsIgnorePattern: "^_",
                    // v8 changed the `caughtErrors` default from "none" to "all"; restore the
                    // pre-upgrade behavior of not flagging unused catch bindings.
                    caughtErrors: "none",
                    caughtErrorsIgnorePattern: "^_",
                    destructuredArrayIgnorePattern: "^_",
                    ignoreRestSiblings: true,
                },
            ],

            // ---- migrated to v8 successor rule names (same intent as the old off-switches) ----
            // old: @typescript-eslint/no-empty-interface (removed in v8, merged into this rule)
            "@typescript-eslint/no-empty-object-type": "off",
            // old: @typescript-eslint/no-var-requires (renamed in v8). The codebase intentionally
            // uses require(...) in documented spots (file-path.ts, fs.ts, etc.).
            "@typescript-eslint/no-require-imports": "off",

            // ---- newly-added v8 `recommended` rules disabled to preserve the pre-upgrade
            //      behavior (US-825 is a toolchain migration, not a code-cleanup task) ----
            // The script-API type surface uses `declare namespace` heavily.
            "@typescript-eslint/no-namespace": "off",
            // Intentional short-circuit / expression statements (e.g. `cond && doThing()`).
            "@typescript-eslint/no-unused-expressions": "off",

            // The @modelcontextprotocol/sdk 1.29 `exports` map uses a `./*` wildcard whose
            // `types` condition (`./dist/esm/*.d.ts`) can't satisfy the `.js`-suffixed deep
            // imports the SDK requires at runtime/bundle time — the TS resolver reports them
            // unresolved even though they build and run. Exempt just that package.
            "import-x/no-unresolved": ["error", { ignore: ["^@modelcontextprotocol/sdk/"] }],

            "vanilla-view/no-constructor-listeners": "error",
            "vanilla-view/no-constructor-timers": "error",
            "vanilla-view/no-constructor-measurement": "error",
            "vanilla-view/no-constructor-uncreated-field": "error",
            "vanilla-view/no-child-claim-twice": "error",
            "vanilla-view/no-indirect-view-subclass": "error",
            "vanilla-view/bind-handle-outside-mount": "error",
            "vanilla-view/no-hardcoded-ui-strings": "error",
        },
    },

    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        rules: {
            "platform-check/no-scattered-platform-checks": "error",
        },
    },

    // Electron's Node follows junctions in a recursive rmSync and deletes what they point to (US-2538).
    // This is the one `no-restricted-syntax` entry for src/: add further selectors to this array.
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        rules: {
            "no-restricted-syntax": ["error",
                {
                    selector: "CallExpression[callee.name='rmSync']:has(Property[key.name='recursive'])",
                    message: "Recursive rmSync follows junctions in Electron. Use fs.removeDir or fs.promises.rm.",
                },
                {
                    selector: "CallExpression[callee.property.name='rmSync']:has(Property[key.name='recursive'])",
                    message: "Recursive rmSync follows junctions in Electron. Use fs.removeDir or fs.promises.rm.",
                },
                {
                    selector: "CallExpression[callee.name='require'][arguments.0.value='original-fs']",
                    message: "The production build cannot resolve original-fs. Import originalFs from core/utils/original-fs.",
                },
            ],
        },
    },

    // Declaration files.
    {
        files: ["**/*.d.ts"],
        rules: {
            "no-var": "off",
            "@typescript-eslint/no-explicit-any": "off",
        },
    },

    // Areas that intentionally use `any`.
    {
        files: [
            // av-grid's own generics default the row type to `any` (`AVGrid<R = any>`), so the
            // shim's props, instance type and prop-forwarding maps carry it through.
            "src/renderer/uikit/DataGrid/**/*.ts",
            "src/renderer/uikit/DataGrid/**/*.tsx",
            "src/renderer/editors/grid/**/*.ts",
            "src/renderer/editors/grid/**/*.tsx",
            "**/*.story.ts",
            "**/*.story.tsx",
            "assets/script-library/**/*.ts",
            "assets/script-library/**/*.tsx",
        ],
        rules: {
            "@typescript-eslint/no-explicit-any": "off",
        },
    },

    // EPIC-175: lower layers consume dialog models from api/dialogs, not shell views.
    // Every renderer layer now rejects imports from ui/, including dialog views.
    {
        files: ["src/renderer/**/*.{ts,tsx}"],
        rules: {
            "import-x/no-restricted-paths": ["error", { zones: [uiImportZone] }],
        },
    },
    {
        files: ["src/renderer/core/**/*.{ts,tsx}"],
        ignores: [
            "src/renderer/core/traits/fileLinkTraits.ts",
            "src/renderer/core/traits/linkTraits.ts",
            "src/renderer/core/utils/html-resources.ts",
            "src/renderer/core/utils/guard.ts",
        ],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, coreBoundary()] }] },
    },
    {
        files: [
            "src/renderer/core/traits/fileLinkTraits.ts",
            "src/renderer/core/traits/linkTraits.ts",
            "src/renderer/core/utils/html-resources.ts",
        ],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone,
            coreBoundary(["src/renderer/api/types/io.tree.d.ts"]),
        ] }] },
    },
    {
        files: ["src/renderer/core/utils/guard.ts"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone,
            coreBoundary(["src/renderer/api/types/ui.d.ts"]),
        ] }] },
    },
    {
        files: ["src/shared/**/*.{ts,tsx}"],
        ignores: ["src/shared/link-data.ts", "src/shared/types.ts"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [sharedBoundary()] }] },
    },
    {
        files: ["src/shared/link-data.ts"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [sharedBoundary([
            "src/renderer/api/types/io.link-data.d.ts", "src/renderer/api/types/io.tree.d.ts",
        ])] }] },
    },
    {
        files: ["src/shared/types.ts"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [sharedBoundary([
            "src/renderer/api/types/common.d.ts", "src/renderer/api/types/io.link-data.d.ts",
        ])] }] },
    },

    {
        files: ["src/renderer/content/**/*.{ts,tsx}"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, ...contentZones] }] },
    },
    {
        files: ["src/renderer/components/**/*.{ts,tsx}"],
        ignores: ["src/renderer/components/**/*.story.ts", "src/renderer/components/**/*.story.tsx"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, componentsZone, componentsScriptingZone] }] },
    },
    // Rule 6: UIKit must not reach into application-layer modules. Stories are harnesses and
    // are intentionally excluded from Rule 6; the ui/ lock still applies to them. Resolved paths
    // distinguish uikit/shared from src/shared.
    {
        files: ["src/renderer/uikit/**/*.{ts,tsx}"],
        ignores: ["src/renderer/uikit/**/*.story.ts", "src/renderer/uikit/**/*.story.tsx"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, uikitZone] }] },
    },
    {
        files: ["src/renderer/theme/**/*.{ts,tsx}"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, ...themeZones] }] },
    },
    {
        files: ["src/renderer/audio/**/*.{ts,tsx}"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, audioZone] }] },
    },
    {
        files: ["src/renderer/guides/**/*.{ts,tsx}"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, guidesZone] }] },
    },
    {
        files: ["src/renderer/i18n/**/*.{ts,tsx}"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, i18nZone] }] },
    },
    {
        files: ["src/renderer/automation/**/*.{ts,tsx}"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, automationZone] }] },
    },
    {
        files: ["src/main/git/**/*.ts"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [mainGitZone] }] },
    },
    {
        files: ["src/main/catalog/**/*.ts"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [mainCatalogZone] }] },
    },
    // US-1824: api/ may construct board editors only at its three documented exception sites.
    {
        files: ["src/renderer/api/**/*.ts"],
        ignores: [
            // Exceptions E1-E3 are documented in doc/tasks/US-1824-api-boards-move/README.md.
            "src/renderer/api/pages/PagesPersistenceModel.ts",
            "src/renderer/api/boards.ts",
        ],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, apiBoardZone] }] },
    },
    {
        files: ["src/renderer/api/capabilities/**/*.ts"],
        rules: { "import-x/no-restricted-paths": ["error", { zones: [uiImportZone, apiBoardZone, capabilitiesBoardZone] }] },
    },

    {
        files: ["src/renderer/editors/base/**/*.ts"],
        rules: {
            "import-x/no-restricted-paths": ["error", {
                zones: [uiImportZone, {
                    target: "./src/renderer/editors/base",
                    from: [
                        "./src/renderer/editors/board",
                        "./src/renderer/editors/board-info",
                        "./src/renderer/api/boards",
                        "./src/renderer/api/catalog",
                        "./src/shared/board-source-context.ts",
                        "./src/shared/catalog",
                    ],
                    message: "editors/base must not depend on board implementation/domain modules; use its generic catalog and traits.",
                }, {
                    target: "./src/renderer/editors/base",
                    from: "./src/shared/board",
                    except: ["board-editor-id.ts"],
                    message: "editors/base may import only the pure board-editor-id helper from shared/board.",
                }],
            }],
        },
    },

    // C4-1: av-grid is reached only through uikit/DataGrid, so a later decision to vendor the
    // library's source changes one folder instead of every consumer.
    {
        files: ["src/**/*.ts", "src/**/*.tsx"],
        ignores: ["src/renderer/uikit/DataGrid/**"],
        rules: {
            "no-restricted-imports": ["error", {
                paths: [{
                    name: "av-grid",
                    message: "EPIC-057 C4-1: import from uikit/DataGrid, not from av-grid directly.",
                }, {
                    name: "react",
                    message: "EPIC-110 D4: React is not part of the Persephone renderer source. Nothing in src/ may import React.",
                }, {
                    name: "react-dom",
                    message: "EPIC-110 D4: React is not part of the Persephone renderer source. Nothing in src/ may import React.",
                }],
                patterns: ["av-grid/*", "react-dom/*"],
            }],
        },
    },

);

const { ipcRenderer } = require("electron");
import { settings } from "../../api/settings/settings";
import type { AppSettingsKey, BrowserProfile } from "../../api/settings/settings-schema";
import { browserProfiles } from "../../api/browser-profiles";
import { ui } from "../../api/ui";
import { BrowserNetworkChannel, proxyLabel } from "../../../ipc/browser-network-ipc";
import type { BrowserNetwork, BrowserNetworkApplyResult } from "../../../ipc/browser-network-ipc";
import { ipcErrorMessage } from "../../../shared/utils";
import { t } from "../../../shared/i18n/t";
import { isWebImageUrl } from "../../../shared/browser-navigation-policy";
import { closedImageRoute, profileImageRoute, resolveRoutedSrc, torImageRoute } from "../link-editor/routed-src";
import type { ImageRoute } from "../link-editor/routed-src";
import type { SourceRoute } from "../../../shared/source-session";
import { DisposableStore } from "../../../shared/disposable-store";
import { LatestRequest } from "../../core/utils/latest-request";
import type { BrowserEditor } from "./BrowserEditor";

/**
 * The saved network for a browser page: its profile ("" = the built-in default
 * profile), or the shared Incognito setting.
 *
 * A malformed proxy entry is passed through rather than read as direct: main
 * rejects it and the page refuses to load, which is the fail-closed outcome for
 * a profile the user meant to proxy.
 *
 * `undefined`: the settings are not known or the profile is not in the list, so the page has no route.
 */
export function resolveProfileNetwork(profileName: string, isIncognito = false): BrowserNetwork | undefined {
    if (!settings.routesKnown || (!isIncognito && !browserProfiles.exists(profileName))) return undefined;
    const network: BrowserNetwork | undefined = isIncognito
        ? settings.get("browser-incognito-network")
        : profileName
            ? settings.get("browser-profiles").find((p: BrowserProfile) => p.name === profileName)?.network
            : settings.get("browser-default-network");
    if (network?.kind !== "proxy") return { kind: "direct" };
    return { kind: "proxy", protocol: network.protocol, host: network.host, port: network.port };
}

/**
 * Owns one browser page's profile network: applies the profile's
 * proxy to its session before the page mounts, re-applies it when the setting
 * changes, and exposes the route app-rendered content must use.
 *
 * Incognito pages use it too, with the shared Incognito setting; Tor pages have
 * their own route and never do.
 */
export class BrowserProfileNetworkModel {
    private readonly disposables = new DisposableStore();
    /** JSON of the network last applied, so unrelated settings edits do nothing. */
    private appliedKey: string | undefined;
    /** Set by the first `armProxy`; from then on the page follows settings edits. */
    private armed = false;
    private disposed = false;
    /** Stopped for a missing profile: only Retry resumes, not a settings edit. */
    private stopped = false;
    /** A superseded attempt writes nothing to the page. */
    private readonly latest = new LatestRequest();

    constructor(readonly model: BrowserEditor) {
        const networkSettings = ["browser-profiles", "browser-default-network", "browser-incognito-network"] as const satisfies readonly AppSettingsKey[];
        for (const key of networkSettings) {
            this.disposables.add(settings.watch(key, () => {
                // Only a page that has been armed follows edits (a failed one too, so
                // fixing the setting recovers it); one still being created arms itself
                // with the current value anyway.
                if (!this.armed || this.stopped) return;
                void this.armProxy().catch((err: unknown) => {
                    ui.notify(t("browser.profileNetworkApplyFailed", { error: ipcErrorMessage(err) }), "error");
                });
            }));
        }
    }

    private get applies(): boolean {
        const s = this.model.state.get();
        return !s.isTor;
    }

    /**
     * Put the profile session on its configured route. Must be awaited before
     * the page is added to the window. Rejects when main cannot apply the proxy;
     * the page must then not browse, since the session state is unknown.
     */
    armProxy = async (): Promise<void> => {
        if (this.disposed || !this.applies) return;
        this.armed = true;
        const { profileName, isIncognito } = this.model.state.get();
        const network = resolveProfileNetwork(profileName, isIncognito);
        // Only a missing profile waits for Retry. Unread settings resume by themselves: what is read is the saved route.
        this.stopped = !network && settings.routesKnown;
        if (!network) {
            this.latest.cancel(); // an apply in flight writes nothing
            this.appliedKey = undefined;
            this.model.state.update((s) => {
                s.networkToken = "";
                s.networkLabel = "";
                s.route = settings.routesKnown
                    ? { status: "failed", error: t("browser.profileMissing", { name: profileName }), reason: "missing-profile" }
                    : { status: "failed", error: t("browser.settingsNotRead"), reason: "unread-settings" };
            });
            return;
        }
        const key = JSON.stringify(network);
        const previousKey = this.appliedKey;
        if (key === previousKey) return;
        this.appliedKey = key;
        await this.latest.run(
            (): Promise<BrowserNetworkApplyResult> =>
                ipcRenderer.invoke(BrowserNetworkChannel.apply, this.model.partition, network),
            (result) => {
                this.model.state.update((s) => {
                    s.networkToken = result.token ?? "";
                    s.networkLabel = network.kind === "proxy" ? proxyLabel(network) : "";
                    s.route = { status: "ready" };
                });
                // A runtime change: new requests take the new route, but documents already
                // loaded stay as they are until reloaded.
                if (previousKey !== undefined && this.model.state.get().tabs.some((t) => t.url !== "about:blank")) {
                    ui.notify(t("browser.profileNetworkChanged"), "info");
                }
            },
            (err) => {
                // Forget the attempt so a retry (or the next settings edit) tries again.
                this.appliedKey = undefined;
                this.model.state.update((s) => { s.route = { status: "failed", error: ipcErrorMessage(err) }; });
                throw err;
            },
        );
    };

    /** True when this page's traffic is, or is meant to be, routed: Tor or a proxy. */
    get routed(): boolean {
        const s = this.model.state.get();
        return s.isTor || !!s.networkLabel || resolveProfileNetwork(s.profileName, s.isIncognito)?.kind !== "direct";
    }

    /**
     * The route that content taken out of this page must stay on: undefined only for a page known to be direct.
     */
    get sourceRoute(): SourceRoute | undefined {
        const s = this.model.state.get();
        if (s.isTor) return "tor";
        if (!this.routed && s.route.status === "ready") return undefined;
        return s.isIncognito ? "incognito" : `profile:${s.profileName ?? ""}`;
    }

    /**
     * Route for app-rendered remote resources of this page: Tor, a proxied
     * profile, or null for direct. A page whose route is not ready has a closed
     * route, never a direct one. Read at render time.
     */
    get imageRoute(): ImageRoute | null {
        const s = this.model.state.get();
        if (s.route.status !== "ready") return closedImageRoute();
        if (s.isTor) return torImageRoute(this.model.partition, s.torStatus === "connected");
        if (s.networkToken) return profileImageRoute(s.networkToken, s.isIncognito);
        return this.routed ? closedImageRoute() : null;
    }

    /**
     * Resolve a page-reported favicon/image URL for display in the host renderer.
     * Only web images are drawn: `null` for `file:`, UNC and other local URLs, which
     * the host would otherwise load itself (also covers a favicon restored from state).
     */
    routeSrc(src: string): string | null {
        if (!isWebImageUrl(src)) return null;
        return resolveRoutedSrc(src, this.imageRoute);
    }

    /**
     * For a download the host renderer makes itself (the favicon cache): the
     * routed URL to fetch, `undefined` for a direct page (fetch the URL as-is),
     * or `null` when it must not be fetched (route not up, or not a web image).
     */
    routedFetchUrl(src: string): string | null | undefined {
        if (!isWebImageUrl(src)) return null;
        const route = this.imageRoute;
        return route ? resolveRoutedSrc(src, route) : undefined;
    }

    /**
     * A `session-src` handle so a resource opened out of this page is fetched
     * through its session: `undefined` for a direct page or a non-network URL
     * (open it as-is), `null` when the page is routed but its route is not up —
     * the caller must then not open it at all.
     */
    async sessionSource(url: string): Promise<string | null | undefined> {
        if (!this.imageRoute || !/^https?:/i.test(url)) return undefined;
        if (this.model.state.get().route.status !== "ready") return null;
        const handle: string | undefined = await ipcRenderer.invoke(
            BrowserNetworkChannel.sessionSource, this.model.partition, url,
        );
        return handle ?? null;
    }

    /** Open the network info dialog (egress IP, location). */
    showInfoDialog = async (): Promise<void> => {
        const { showBrowserNetworkInfoDialog } = await import("../../api/dialogs/TorInfoDialog");
        await showBrowserNetworkInfoDialog(this.model.partition, this.model.state.get().networkLabel);
    };

    dispose = () => {
        // An Incognito page's session is its own; tell main to forget it. A
        // profile's session is shared with other pages and stays applied.
        if (this.armed && this.model.state.get().isIncognito) {
            void ipcRenderer.invoke(BrowserNetworkChannel.release, this.model.partition);
        }
        this.disposed = true;
        this.latest.cancel();
        this.disposables.dispose();
    };
}

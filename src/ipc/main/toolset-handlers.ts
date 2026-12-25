import { toolsetTrustService } from "../../main/toolsets/toolset-trust-service";
import type { ToolsetsApi } from "../contracts/toolsets";
import { bindDomain } from "./endpoint-registry";

export function initToolsetHandlers(): void {
    bindDomain<ToolsetsApi>({
        getToolsetTrust: () => toolsetTrustService.getSnapshot(),
        trustToolset: async (_event, root: string) => {
            await toolsetTrustService.trust(root);
            return toolsetTrustService.getSnapshot();
        },
        untrustToolset: async (_event, root: string) => {
            await toolsetTrustService.revoke(root);
            return toolsetTrustService.getSnapshot();
        },
    });
}

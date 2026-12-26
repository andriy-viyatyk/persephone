import { capabilities } from "../../api/capabilities/CapabilitiesClient";
import { CapabilityError } from "../../api/capability-error";
import { notifyEditCapabilityFailure, openImageForEdit } from "../../api/capability-feedback";
import { ui } from "../../api/ui";
import { t } from "../../../shared/i18n/t";
import { errMessage } from "../../../shared/utils";
import type { ILinkAction, ILinkData } from "../../../shared/link-data";

export async function invokeCapabilityAction(
    data: ILinkData,
    action: Extract<ILinkAction, { kind: "capability" }>,
): Promise<void> {
    if ("provider" in action) {
        try {
            await capabilities.invokeLinkHandler(action.id, action.payload, {
                version: action.version, provider: action.provider, sourceSession: data.sourceSession,
            });
        } catch (error: unknown) {
            ui.notify(t("api.failedToOpenBoardLink", { error: errMessage(error) }), "error");
        }
        return;
    }

    if (action.id === "image.edit") {
        try {
            data.openedPageId = (await openImageForEdit(action.payload, { sourceSession: data.sourceSession })).pageId;
        } catch (error) {
            notifyEditCapabilityFailure(error, "image.edit", t("api.failedToOpenImageForEditing"));
        }
        return;
    }

    try {
        const options = { version: 1, sourceSession: data.sourceSession };
        await capabilities.invoke("http.request.open", action.payload, options);
    } catch (error: unknown) {
        if (error instanceof CapabilityError && error.code === "no-handler") {
            ui.notify(t("api.noRestClientRegistered"), "warning");
        } else {
            ui.notify(t("api.failedToOpenRequestInRestClient", { error: errMessage(error) }), "error");
        }
    }
}

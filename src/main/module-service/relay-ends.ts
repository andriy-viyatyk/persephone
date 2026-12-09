import { CHANNEL_DETACHED_CODE, isReservedChannelCode } from "../../shared/channel-resume";
import { SERVICE_CHANNEL_CODES, serviceChannelCloseFrame, type ServiceChannelWire } from "../../shared/service-channel";
import type { WireError } from "../../shared/wire-error";

/**
 * The frame the relay sends the provider when the consumer sent a close frame. Reserved lifecycle
 * codes become `channel-closed`, so a board cannot fake `channel-detached` or `owner-released`.
 */
export function consumerCloseForProvider(frame: unknown): ServiceChannelWire {
    const reason = (frame as { reason?: WireError } | null)?.reason;
    if (reason && isReservedChannelCode(reason.code)) {
        return serviceChannelCloseFrame({ code: SERVICE_CHANNEL_CODES.closed, message: reason.message });
    }
    return frame as ServiceChannelWire;
}

/**
 * The frame the relay sends the provider when the consumer vanished without a close frame:
 * `channel-detached` for a detachable (resumable) relay, otherwise today's `channel-closed`.
 */
export function consumerGoneForProvider(detachable: boolean): ServiceChannelWire {
    return detachable
        ? serviceChannelCloseFrame({ code: CHANNEL_DETACHED_CODE, message: "The page detached from the channel." })
        : serviceChannelCloseFrame({ code: SERVICE_CHANNEL_CODES.closed, message: "Channel disconnected." });
}

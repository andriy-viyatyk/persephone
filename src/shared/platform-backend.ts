import { codedError } from "./coded-error";
import { platform, supportedPlatform, type SupportedPlatform } from "./platform";
import { featureUnavailableReason, platformFeatureSupport, type PlatformFeatureId } from "./platform-features";

export type PlatformBackendSlots<T> = Partial<Record<SupportedPlatform, () => T>>;

// Property reads that must not look like backend methods: `await backend` and `JSON.stringify(backend)` probe these.
const NON_METHOD_PROPERTIES: ReadonlySet<string | symbol> = new Set(["then", "toJSON"]);

/**
 * The backend for this platform, chosen by the feature table. Backend interfaces are methods only: no data
 * members, and no member named `then` or `toJSON`.
 * - feature available and the slot exists: the slot's factory runs once, now;
 * - feature unavailable: the unsupported backend, whose every method throws
 *   `codedError("unsupported-platform", <English reason>)`;
 * - feature available but no slot: throws, because the table and the backends disagree.
 */
export function selectPlatformBackend<T extends object>(
    featureId: PlatformFeatureId,
    slots: PlatformBackendSlots<T>,
): T {
    if (platformFeatureSupport(featureId) === "no") return createUnsupportedBackend<T>(featureId);
    const factory = supportedPlatform === undefined ? undefined : slots[supportedPlatform];
    if (!factory) {
        throw new Error(`Platform feature "${featureId}" is available on ${platform} but has no backend for it.`);
    }
    return factory();
}

function createUnsupportedBackend<T extends object>(featureId: PlatformFeatureId): T {
    const target = {};
    return new Proxy(target, {
        get(object, property, receiver) {
            if (typeof property === "symbol" || NON_METHOD_PROPERTIES.has(property) || property in object) {
                return Reflect.get(object, property, receiver);
            }
            return () => { throw codedError("unsupported-platform", featureUnavailableReason(featureId)); };
        },
    }) as T;
}

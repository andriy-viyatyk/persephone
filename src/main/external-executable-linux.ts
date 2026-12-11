import type { ExternalExecutableLookup, ExternalExecutableSpec } from "./external-executable";
import { findLinuxExecutable } from "./linux-executable-lookup";

export function createLinuxExecutableLookup(): ExternalExecutableLookup {
    const findName = (spec: ExternalExecutableSpec) => spec.linuxNames?.find((name) => findLinuxExecutable(name));
    return {
        findConfigured: findLinuxExecutable,
        findDefault(spec) {
            const name = findName(spec);
            return name ? findLinuxExecutable(name) : undefined;
        },
        findName,
        hasDefault: (spec) => Boolean(spec.linuxNames?.length),
    };
}

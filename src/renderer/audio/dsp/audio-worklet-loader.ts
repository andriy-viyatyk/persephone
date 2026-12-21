const workletModules = new WeakMap<AudioContext, Map<string, Promise<void>>>();

/** Adds a worklet given as source text, once per context and source. */
export function loadAudioWorklet(context: AudioContext, source: string): Promise<void> {
    let modules = workletModules.get(context);
    if (!modules) workletModules.set(context, modules = new Map());
    const loaded = modules.get(source);
    if (loaded) return loaded;
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    const loading = context.audioWorklet.addModule(url).catch((error: unknown) => {
        modules.delete(source);
        throw error;
    }).finally(() => URL.revokeObjectURL(url));
    modules.set(source, loading);
    return loading;
}

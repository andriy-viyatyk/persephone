import type { EditorModelInstance as EditorModel } from "../../editors/base/EditorModel";
import type { IAiCallContext } from "../ai-vision/root";
import type { IAiVisible } from "ai-vision";
import { GenericEditorFacade } from "./GenericEditorFacade";
import type { ScriptOrigin } from "../script-origin";
import type { IGenericEditorId } from "../../api/types/page";

type RegisteredEditorFacadeFactory = (
    editor: EditorModel,
    id: string,
    name: string,
    callContext?: IAiCallContext,
) => IEditorFacade;

export type IEditorFacade = IAiVisible & {
    readonly id: string;
    /** Facades that answer about a page's controls ask who is calling. */
    bindCaller?(origin: ScriptOrigin | undefined): void;
};

interface EditorFacadeRegistration {
    idOrPrefix: string;
    factory: RegisteredEditorFacadeFactory;
    guard?: (id: string) => boolean;
}

const exactFactories = new Map<string, RegisteredEditorFacadeFactory>();
const familyFactories: EditorFacadeRegistration[] = [];

export function registerEditorFacade<TEditor extends EditorModel>(
    idOrPrefix: string,
    factory: (
        editor: TEditor,
        id: string,
        name: string,
        callContext?: IAiCallContext,
    ) => IEditorFacade,
    guard?: (id: string) => boolean,
): void {
    // The registration declares the id-to-model pairing. The registry cannot validate that
    // pairing at runtime without importing editor classes, which would make editor loading static.
    const registeredFactory = factory as unknown as RegisteredEditorFacadeFactory;
    if (guard) {
        familyFactories.push({ idOrPrefix, factory: registeredFactory, guard });
    } else {
        exactFactories.set(idOrPrefix, registeredFactory);
    }
}

export const editorFacadeRegistry = {
    create(
        id: string,
        editor: EditorModel | null,
        name: string,
        callContext?: IAiCallContext,
    ): IEditorFacade {
        if (editor) {
            const factory = exactFactories.get(id)
                ?? familyFactories.find(entry => id.startsWith(entry.idOrPrefix) && entry.guard?.(id))?.factory;
            if (factory) {
                const facade = factory(editor, id, name, callContext);
                facade.bindCaller?.(callContext?.origin);
                return facade;
            }
        }
        // The id is whatever the page's editor has; the `.d.ts` lists the ids that have no facade of their own.
        return new GenericEditorFacade(id as IGenericEditorId, name);
    },
};


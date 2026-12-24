import { Editor, MarkdownView, TFile } from "obsidian";

import CrossLinksPlugin from "main";
import { NoteText, TextEdit, applyEdits } from "utils/edits";
import { isEditingView } from "utils/editor";

/** Find an editor in which the given note is open, preferably the active one. */
export function findEditor(plugin: CrossLinksPlugin, file: TFile): Editor | null {
    const { workspace } = plugin.app;
    const views = [workspace.getActiveViewOfType(MarkdownView), ...workspace.getLeavesOfType('markdown').map((leaf) => leaf.view)];
    for (const view of views) {
        if (view instanceof MarkdownView && view.file?.path === file.path && isEditingView(view)) return view.editor;
    }
    return null;
}

export async function readNote(plugin: CrossLinksPlugin, file: TFile): Promise<string> {
    return findEditor(plugin, file)?.getValue() ?? await plugin.app.vault.read(file);
}

export function editInEditor(editor: Editor, edits: TextEdit[]) {
    if (!edits.length) return;
    editor.transaction({
        changes: edits.map(({ from, to, insert }) => ({
            from: editor.offsetToPos(from),
            to: editor.offsetToPos(to),
            text: insert,
        }))
    });
}

/**
 * Change a note as a single undoable step.
 * Uses the editor if the note is open in one, so that unsaved changes are kept.
 * @param compute Gets the current text. Return null to leave the note as it is.
 * @returns whether `compute` returned edits
 */
export async function editNote(plugin: CrossLinksPlugin, file: TFile, compute: (note: NoteText) => TextEdit[] | null): Promise<boolean> {
    const editor = findEditor(plugin, file);
    if (editor) {
        const edits = compute(new NoteText(editor.getValue()));
        if (edits) editInEditor(editor, edits);
        return edits !== null;
    }

    let done = false;
    await plugin.app.vault.process(file, (text) => {
        const edits = compute(new NoteText(text));
        done = edits !== null;
        return edits ? applyEdits(text, edits) : text;
    });
    return done;
}

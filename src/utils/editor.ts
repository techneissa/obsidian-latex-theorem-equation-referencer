import { EditorState, SelectionRange } from '@codemirror/state';
import { SyntaxNodeRef } from '@lezer/common';
import { EditorPosition, Loc, MarkdownView } from "obsidian";

export function locToEditorPosition(loc: Loc): EditorPosition {
    return { ch: loc.col, line: loc.line };
}

export function isEditingView(markdownView: MarkdownView) {
    return markdownView.getMode() === "source";
}

/** CodeMirror/Lezer utilities */

export function nodeText(node: SyntaxNodeRef, state: EditorState): string {
    return state.sliceDoc(node.from, node.to);
}

export function rangesHaveOverlap(ranges: readonly SelectionRange[], from: number, to: number) {
    return ranges.some((range) => range.from <= to && range.to >= from);
}

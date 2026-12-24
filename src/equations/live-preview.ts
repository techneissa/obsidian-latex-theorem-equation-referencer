/**
 * Display equation numbers in Live Preview.
 */

import { StateEffect } from '@codemirror/state';
import { PluginValue, ViewPlugin, EditorView, ViewUpdate } from '@codemirror/view';
import CrossLinksPlugin from 'main';
import { MarkdownView, editorInfoField, loadMathJax } from 'obsidian';
import { resolveSettings } from 'utils/plugin';
import { DISPLAY_MATH, findEquation, replaceMathTag } from './common';


/** Tells an editor that the numbers might have changed. */
export const indexUpdateEffect = StateEffect.define<null>();

/** Register this only once, unlike the editor extensions, which can be created multiple times. */
export function registerIndexListenerForEditors(plugin: CrossLinksPlugin) {
    const notify = (path?: string) => {
        plugin.app.workspace.iterateAllLeaves(({ view }) => {
            if (view instanceof MarkdownView && view.getMode() === 'source' && (path === undefined || view.file?.path === path)) {
                view.editor.cm?.dispatch({ effects: indexUpdateEffect.of(null) });
            }
        });
    };
    plugin.registerEvent(plugin.indexManager.on('index-updated', (file) => notify(file.path)));
    plugin.registerEvent(plugin.indexManager.on('index-initialized', () => notify()));
}

export function createEquationNumberPlugin(plugin: CrossLinksPlugin) {
    return ViewPlugin.fromClass(class implements PluginValue {
        private timer: number | null = null;
        private isDestroyed = false;

        constructor(public view: EditorView) {
            loadMathJax().then(() => this.schedule());
        }

        update(update: ViewUpdate) {
            if (
                update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet
                || update.transactions.some((tr) => tr.effects.some((effect) => effect.is(indexUpdateEffect)))
            ) this.schedule();
        }

        /** Obsidian renders math right after the editor is updated, so wait for that. */
        schedule() {
            if (this.timer !== null || this.isDestroyed) return;
            this.timer = window.setTimeout(() => {
                this.timer = null;
                this.updateEquationNumbers();
            });
        }

        updateEquationNumbers() {
            const { view } = this;
            const mathEls = view.contentDOM.querySelectorAll<HTMLElement>(`:scope > .cm-embed-block.math > ${DISPLAY_MATH}`);
            if (!mathEls.length) return;

            const file = view.state.field(editorInfoField).file;
            const page = file && plugin.indexManager.index.getMarkdownPage(file.path);
            if (!page) return; // not indexed yet, or not a note (e.g. canvas)

            const { doc } = view.state;
            const getLines = (start: number, end: number) => // 0-based
                doc.sliceString(doc.line(start + 1).from, doc.line(Math.min(end + 1, doc.lines)).to);
            const settings = resolveSettings(undefined, plugin, file);

            let isChanged = false;
            for (const mathEl of mathEls) {
                // skip if the equation is being edited to avoid the delay of preview
                const mightBeClosingDollars = mathEl.parentElement?.previousElementSibling?.lastElementChild;
                if (mightBeClosingDollars?.matches('span.cm-formatting-math-end')) continue;

                let line: number;
                try {
                    line = doc.lineAt(view.posAtDOM(mathEl)).number - 1;
                } catch {
                    continue; // the element is about to be removed from the editor
                }
                const equation = findEquation(page, line, getLines);
                if (equation && replaceMathTag(mathEl, equation, settings)) isChanged = true;
            }
            // A number can change the height of the equation
            if (isChanged) view.requestMeasure();
        }

        destroy() {
            this.isDestroyed = true;
            if (this.timer !== null) window.clearTimeout(this.timer);
        }
    });
}

import { PluginValue, EditorView, ViewUpdate, ViewPlugin } from '@codemirror/view';

import CrossLinksPlugin from 'main';
import { THEOREM_INDEX, isNestedCallout } from './renderer';


/** Passes the index of each theorem callout in Live Preview to the renderer. */
export const createTheoremCalloutNumberingViewPlugin = (plugin: CrossLinksPlugin) => ViewPlugin.fromClass(
    class implements PluginValue {
        private timer: number | null = null;

        constructor(public view: EditorView) {
            this.schedule();
        }

        update(update: ViewUpdate) {
            if (update.docChanged || update.viewportChanged || update.geometryChanged || update.selectionSet) this.schedule();
        }

        /** Wait until the callouts have been rendered. */
        schedule() {
            if (this.timer !== null) return;
            this.timer = window.setTimeout(() => {
                this.timer = null;
                this.updateIndices();
            });
        }

        updateIndices() {
            const { view } = this;
            const infos = view.state.field(plugin.theoremCalloutsField, false);
            if (!infos?.size) return;

            for (const calloutEl of view.contentDOM.querySelectorAll<HTMLElement>('.callout.theorem-callout')) {
                // Embedded callouts belong to another note
                if (isNestedCallout(calloutEl) || calloutEl.closest('.internal-embed')) continue;

                let pos: number;
                try {
                    pos = view.posAtDOM(calloutEl);
                } catch {
                    continue; // the element is about to be removed from the editor
                }
                const info = infos.iter(pos);
                if (info.from !== pos) continue;

                const index = info.value?.index ?? null;
                if (index === null) calloutEl.removeAttribute(THEOREM_INDEX);
                else if (calloutEl.getAttribute(THEOREM_INDEX) !== String(index)) calloutEl.setAttribute(THEOREM_INDEX, String(index));
            }
        }

        destroy() {
            if (this.timer !== null) window.clearTimeout(this.timer);
        }
    }
);

import { App, Component, editorInfoField, editorLivePreviewField } from 'obsidian';
import { RangeSetBuilder } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView, PluginValue, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';

import CrossLinksPlugin from 'main';
import { nodeText, rangesHaveOverlap } from 'utils/editor';
import { Profile } from 'settings/profile';
import { renderInlineMarkdown } from 'utils/render';
import { resolveSettings } from 'utils/plugin';
import { makeProofClasses, makeProofElement, parseProof } from './common';

const INLINE_CODE = "inline-code";
const LINK_BEGIN = "formatting-link_formatting-link-start";
const LINK = "hmd-internal-link";
const LINK_END = "formatting-link_formatting-link-end";


class ProofWidget extends WidgetType {
    /** Owns what is rendered inside the widget, such as links. */
    private component: Component | null = null;

    constructor(
        private app: App,
        private which: "begin" | "end",
        private profile: Profile,
        /** Markdown to display instead of the profile's default text. */
        private markdown: string | undefined,
        private sourcePath: string
    ) {
        super();
    }

    eq(other: ProofWidget): boolean {
        return this.which === other.which && this.profile === other.profile && this.markdown === other.markdown && this.sourcePath === other.sourcePath;
    }

    toDOM(): HTMLElement {
        if (!this.markdown) return makeProofElement(this.which, this.profile);

        const el = createSpan({ cls: makeProofClasses(this.which, this.profile) });
        const component = this.component = new Component();
        component.load();
        renderInlineMarkdown(this.app, this.markdown, this.sourcePath, component).then((nodes) => el.replaceChildren(...nodes));
        return el;
    }

    destroy() {
        this.component?.unload();
        this.component = null;
    }

    ignoreEvent(): boolean {
        // the DOM element won't respond to clicks without this
        return false;
    }
}


export const createProofDecoration = (plugin: CrossLinksPlugin) => ViewPlugin.fromClass(
    class implements PluginValue {
        decorations: DecorationSet;

        constructor(view: EditorView) {
            this.decorations = this.makeDeco(view);
        }

        update(update: ViewUpdate) {
            if (update.view.composing) {
                this.decorations = this.decorations.map(update.changes); // User is using IME
            } else if (
                update.docChanged || update.viewportChanged || update.selectionSet
                || syntaxTree(update.state) !== syntaxTree(update.startState)
                || update.state.field(editorLivePreviewField) !== update.startState.field(editorLivePreviewField)
            ) {
                this.decorations = this.makeDeco(update.view);
            }
        }

        makeDeco({ state, visibleRanges }: EditorView): DecorationSet {
            if (!state.field(editorLivePreviewField)) return Decoration.none;

            const file = state.field(editorInfoField).file;
            const settings = resolveSettings(undefined, plugin, file ?? plugin.app.vault.getRoot());
            const profile = plugin.extraSettings.profiles[settings.profile];
            if (!profile) return Decoration.none;

            const builder = new RangeSetBuilder<Decoration>();
            let lastEnd = -1;

            for (const { from, to } of visibleRanges) {
                syntaxTree(state).iterate({
                    from, to,
                    enter({ name, node }) {
                        if (name !== INLINE_CODE) return;
                        const proof = parseProof(nodeText(node, state), settings);
                        if (!proof) return;

                        const start = node.from - 1; // 1 = "`".length
                        let end = node.to + 1;
                        let markdown = proof.display;

                        // `\begin{proof}`@[[link]]
                        if (proof.which === "begin" && state.sliceDoc(end, end + 1) === "@") {
                            const linkBegin = node.nextSibling?.nextSibling;
                            const link = linkBegin?.nextSibling;
                            const linkEnd = link?.nextSibling;
                            if (linkBegin?.name === LINK_BEGIN && link?.name === LINK && linkEnd?.name === LINK_END) {
                                const { linkedBeginPrefix, linkedBeginSuffix } = profile.body.proof;
                                markdown = `${linkedBeginPrefix}[[${nodeText(link, state)}]]${linkedBeginSuffix}`;
                                end = linkEnd.to;
                            }
                        }

                        // A node can be in two visible ranges, but must be added only once
                        if (start < lastEnd || rangesHaveOverlap(state.selection.ranges, start, end)) return;
                        lastEnd = end;
                        builder.add(start, end, Decoration.replace({
                            widget: new ProofWidget(plugin.app, proof.which, profile, markdown, file?.path ?? "")
                        }));
                    }
                });
            }
            return builder.finish();
        }
    }, {
    decorations: instance => instance.decorations
});

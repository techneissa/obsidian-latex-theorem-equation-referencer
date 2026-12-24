/**
 * The MathLinks plugin displays links; this plugin tells it the names of theorems and equations.
 * This file makes sure that it displays them again whenever they might have changed.
 */
import { MarkdownView, Plugin, TFile } from "obsidian";
import { syntaxTree } from "@codemirror/language";
import { StateEffectType } from "@codemirror/state";
import { EditorView, PluginValue, ViewPlugin, ViewUpdate } from "@codemirror/view";
import * as MathLinks from "obsidian-mathlinks";

import CrossLinksPlugin from "main";
import { CleverefProvider } from "cleveref";

type MathLinksPlugin = Plugin & { forceUpdateEffect?: StateEffectType<null> };

export class MathLinksConnection {
    private connectedTo: MathLinksPlugin | null = null;
    private provider: CleverefProvider | null = null;

    constructor(private plugin: CrossLinksPlugin) { }

    /** Connect to MathLinks if it is enabled. It can be enabled, updated or disabled at any time. */
    connect(): MathLinksPlugin | null {
        const { app } = this.plugin;
        const mathLinks: MathLinksPlugin | null = app.plugins.plugins.mathlinks ?? null;
        if (mathLinks === this.connectedTo) return mathLinks;

        if (this.provider) this.plugin.removeChild(this.provider);
        this.provider = null;
        this.connectedTo = mathLinks;
        if (mathLinks) {
            try {
                this.provider = this.plugin.addChild(MathLinks.addProvider(app, (mathLinks) => new CleverefProvider(mathLinks, this.plugin)));
            } catch (error) {
                console.warn(`${this.plugin.manifest.name}: Failed to connect to MathLinks:`, error);
            }
        }
        return mathLinks;
    }

    /** Update the links TO the given note, or all links. */
    updateLinksTo(file?: TFile) {
        if (!this.connect()) return;
        try {
            MathLinks.update(this.plugin.app, file);
        } catch (error) {
            console.warn(`${this.plugin.manifest.name}: Failed to update MathLinks:`, error);
        }
    }

    /**
     * Update the links IN the given note where it is open in Live Preview.
     * MathLinks looks up the name of a link while it is being written, when its destination might not be known yet.
     */
    updateLinksIn(file: TFile) {
        for (const { view } of this.plugin.app.workspace.getLeavesOfType("markdown")) {
            if (view instanceof MarkdownView && view.file?.path === file.path && view.editor.cm) this.refresh(view.editor.cm);
        }
    }

    refresh(view: EditorView) {
        const effect = this.connect()?.forceUpdateEffect;
        if (effect) view.dispatch({ effects: effect.of(null) });
    }
}

/**
 * MathLinks finds the links in the part of the note that the editor has parsed so far,
 * but doesn't look again when the editor has parsed the rest of a long note.
 */
export const createLinkRefresher = (connection: MathLinksConnection) => ViewPlugin.fromClass(class implements PluginValue {
    private timer: number | null = null;

    constructor(private view: EditorView) { }

    update({ docChanged, state, startState }: ViewUpdate) {
        if (docChanged || this.timer !== null || syntaxTree(state).length <= syntaxTree(startState).length) return;
        this.timer = window.setTimeout(() => {
            this.timer = null;
            connection.refresh(this.view);
        }, 100);
    }

    destroy() {
        if (this.timer !== null) window.clearTimeout(this.timer);
    }
});

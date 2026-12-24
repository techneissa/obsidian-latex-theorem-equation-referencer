import { Editor, EditorPosition, EditorSuggest, EditorSuggestContext, EditorSuggestTriggerInfo, KeymapEventHandler } from "obsidian";

import CrossLinksPlugin from "main";
import { MathBlock } from "index/typings/markdown";
import { MathSearchCore, SuggestParent, WholeVaultTheoremEquationSearchCore } from "./core";
import { QueryType, SearchRange } from './core';
import { SUGGESTION_TRIGGERS } from "settings/settings";


export class LinkAutocomplete extends EditorSuggest<MathBlock> implements SuggestParent {
    queryType!: QueryType;
    range!: SearchRange;
    core!: MathSearchCore;
    triggers!: Map<string, { range: SearchRange, queryType: QueryType }>;

    private handlers: KeymapEventHandler[] = [];

    constructor(public plugin: CrossLinksPlugin) {
        super(plugin.app);
        this.core = new WholeVaultTheoremEquationSearchCore(this);
        this.updateSettings();
    }

    /** Must be called when the settings have been changed. */
    updateSettings() {
        this.setTriggers();
        this.handlers.forEach((handler) => this.scope.unregister(handler));
        this.handlers = this.core.setScope();
    }

    get dvQuery(): string {
        return this.plugin.extraSettings.autocompleteDvQuery;
    }

    getContext() {
        return this.context;
    }

    getSelectedItem(): MathBlock | null {
        // Reference: https://github.com/tadashi-aikawa/obsidian-various-complements-plugin/blob/be4a12c3f861c31f2be3c0f81809cfc5ab6bb5fd/src/ui/AutoCompleteSuggest.ts#L595-L619
        return this.suggestions.values[this.suggestions.selectedItem] ?? null;
    }

    onTrigger(cursor: EditorPosition, editor: Editor): EditorSuggestTriggerInfo | null {
        const text = editor.getLine(cursor.line).slice(0, cursor.ch);
        for (const [trigger, { range, queryType }] of this.triggers) {
            const index = text.lastIndexOf(trigger);
            if (index < 0) continue;

            const query = text.slice(index + trigger.length);
            // Avoid conflict with the built-in link auto-completion, and with LaTeX commands such as \ref{...}
            if (query.startsWith("[[") || query.startsWith("{")) return null;
            this.queryType = queryType;
            this.range = range;
            const core = MathSearchCore.getCore(this);
            if (!core) return null;
            this.core = core;
            this.limit = this.plugin.extraSettings.suggestNumber;
            return { start: { line: cursor.line, ch: index }, end: cursor, query };
        }
        return null;
    }

    getSuggestions(context: EditorSuggestContext): Promise<MathBlock[]> {
        return this.core.getSuggestions(context.query);
    }

    renderSuggestion(block: MathBlock, el: HTMLElement): void {
        this.core.renderSuggestion(block, el);
    }

    selectSuggestion(item: MathBlock, evt: MouseEvent | KeyboardEvent): void {
        this.core.selectSuggestion(item);
        this.close();
    }

    private setTriggers() {
        const { extraSettings } = this.plugin;
        this.triggers = new Map(
            SUGGESTION_TRIGGERS
                .filter(({ enable, trigger }) => extraSettings[enable] && extraSettings[trigger])
                // Check longer triggers first, because e.g. "\ref:a" starts with "\ref"
                .sort((a, b) => extraSettings[b.trigger].length - extraSettings[a.trigger].length)
                .map(({ trigger, range, queryType }) => [extraSettings[trigger], { range, queryType }])
        );
    }
}

import { App, EditorSuggestContext, Instruction, KeymapEventHandler, Notice, Scope, SearchResult, TFile, prepareFuzzySearch, prepareSimpleSearch, sortSearchResults } from 'obsidian';

import CrossLinksPlugin from 'main';
import { MathIndex } from 'index/math-index';
import { EquationBlock, MarkdownBlock, MarkdownPage, MathBlock, TheoremCalloutBlock } from 'index/typings/markdown';
import { getFileTitle } from 'index/utils/normalizers';
import { LEAF_OPTION_TO_ARGS } from 'settings/settings';
import { formatLabel } from 'utils/format';
import { generateBlockID, getModifierNameInPlatform, openFileAndSelectPosition } from 'utils/obsidian';
import { resolveSettings } from 'utils/plugin';
import { MathSearchModal } from './modal';
import { renderTextWithMath, tryRenderMath } from 'utils/render';
import { NoteText, TextEdit, blockIDEdit } from 'utils/edits';
import { editInEditor, editNote } from 'file-io';


export type ScoredMathBlock = { match: SearchResult, block: MathBlock };

export type SearchRange = 'active' | 'vault' | 'recent' | 'dataview';
export type QueryType = 'theorem' | 'equation' | 'both';

export type MathSearchCoreCreator = (parent: SuggestParent) => MathSearchCore;

export interface SuggestParent {
    app: App;
    plugin: CrossLinksPlugin;
    scope: Scope;
    range: SearchRange;
    queryType: QueryType;
    dvQuery: string;
    getContext(): Omit<EditorSuggestContext, 'query'> | null;
    setInstructions(instructions: Instruction[]): void;
    getSelectedItem(): MathBlock | null;
}

export abstract class MathSearchCore {
    app: App;
    plugin: CrossLinksPlugin;
    index: MathIndex;
    scope: Scope;

    constructor(public parent: SuggestParent) {
        this.plugin = parent.plugin;
        this.app = this.plugin.app;
        this.index = this.plugin.indexManager.index;
        this.scope = parent.scope;
    }

    static getCore(parent: SuggestParent): MathSearchCore | null {
        const { app, range, queryType, dvQuery } = parent;
        if (range === 'dataview') {
            const dv = app.plugins.plugins.dataview?.api;
            if (!dv) return null;
            return new DataviewQuerySearchCore(parent, queryType, dv, dvQuery);
        }

        if (range === 'vault') {
            if (queryType === 'both') return new WholeVaultTheoremEquationSearchCore(parent);
            else if (queryType === 'theorem') return new WholeVaultTheoremSearchCore(parent);
            else if (queryType === 'equation') return new WholeVaultEquationSearchCore(parent);
        } else if (range === 'recent') return new RecentNotesSearchCore(parent, queryType);
        else if (range === 'active') return new ActiveNoteSearchCore(parent, queryType);

        return null;
    }

    /**
     * Set up the hotkeys and the instructions on how to use them.
     * @returns the handlers, for removing them from the scope
     */
    setScope(): KeymapEventHandler[] {
        const { modifierToJump, modifierToNoteLink, showModifierInstruction } = this.plugin.extraSettings;

        const handlers = [
            // Mod (by default) + Enter to jump to the selected item
            this.scope.register([modifierToJump], "Enter", () => {
                const item = this.parent.getSelectedItem();
                if (!item) return false;
                if (this.parent instanceof MathSearchModal) {
                    this.parent.close();
                } else {
                    // Remove what has been typed to open the suggestions
                    const context = this.parent.getContext();
                    if (context) context.editor.replaceRange("", context.start, context.end);
                }
                this.jumpTo(item);
                return false;
            }),
            // Shift (by default) + Enter to insert a link to the note containing the selected item
            this.scope.register([modifierToNoteLink], "Enter", () => {
                const item = this.parent.getSelectedItem();
                if (!item) return false;
                this.insertLink(item, true);
                if (this.parent instanceof MathSearchModal) this.parent.close();
                return false;
            })
        ];

        this.parent.setInstructions(showModifierInstruction ? [
            { command: "↑↓", purpose: "to navigate" },
            { command: "↵", purpose: "to insert link" },
            { command: `${getModifierNameInPlatform(modifierToNoteLink)} + ↵`, purpose: "to insert link to note" },
            { command: `${getModifierNameInPlatform(modifierToJump)} + ↵`, purpose: "to jump" },
        ] : []);

        return handlers;
    }

    jumpTo(item: MathBlock) {
        const file = this.app.vault.getAbstractFileByPath(item.$file);
        if (!(file instanceof TFile)) return;
        openFileAndSelectPosition(this.app, file, item.$pos, ...LEAF_OPTION_TO_ARGS[this.plugin.extraSettings.suggestLeafOption]);
    }

    async getSuggestions(query: string): Promise<MathBlock[]> {
        const ids = await this.getUnsortedSuggestions();
        const results = this.gradeSuggestions(ids, query);
        this.postProcessResults(results);
        sortSearchResults(results);
        return results.map((result) => result.block);
    }

    abstract getUnsortedSuggestions(): Promise<Array<string>> | Promise<Set<string>>;

    postProcessResults(results: ScoredMathBlock[]) { }

    gradeSuggestions(ids: Array<string> | Set<string>, query: string) {
        const callback = (this.plugin.extraSettings.searchMethod == "Fuzzy" ? prepareFuzzySearch : prepareSimpleSearch)(query);
        const results: ScoredMathBlock[] = [];

        for (const id of ids) {
            const block = this.index.load(id);
            if (!MathBlock.isMathBlock(block)) continue;

            let text = `${block.$printName ?? ""} ${block.$file}`;

            if (block.$type === "theorem") {
                const theorem = block as TheoremCalloutBlock;
                text += ` ${theorem.$settings.type}`;
                if (this.plugin.extraSettings.searchLabel) {
                    const file = this.app.vault.getAbstractFileByPath(block.$file);
                    if (file instanceof TFile) {
                        const resolvedSettings = resolveSettings(theorem.$settings, this.plugin, file);
                        // Pandoc labels live on $label, not in $settings
                        text += ` ${formatLabel({ ...resolvedSettings, label: theorem.$label }) ?? ""}`
                    }
                }
            } else if (block.$type === "equation") {
                text += " " + (block as EquationBlock).$mathText;
            }

            // run search
            const result = callback(text);
            if (result) {
                results.push({ match: result, block });
            }
        }

        return results;
    }

    renderSuggestion(block: MathBlock, el: HTMLElement): void {
        el.empty();
        const baseEl = el.createDiv({ cls: "math-booster-search-item" });
        if (block.$printName) baseEl.createDiv().append(...renderTextWithMath(block.$printName));
        if (EquationBlock.isEquationBlock(block)) {
            if (this.plugin.extraSettings.renderMathInSuggestion) baseEl.append(tryRenderMath(block.$mathText, true));
            else baseEl.createDiv({ text: block.$mathText });
        }
        baseEl.createEl("small", {
            text: `${getFileTitle(block.$file)}, line ${block.$position.start + 1}`,
            cls: "math-booster-search-item-description"
        });
    }

    selectSuggestion(item: MathBlock): void {
        // There is nowhere to insert a link in reading view
        if (this.parent.getContext()) this.insertLink(item, false);
        else this.jumpTo(item);
    }

    /** Insert a link to the given theorem or equation. If it has no block ID yet, add one. */
    async insertLink(block: MathBlock, isNoteLink: boolean): Promise<void> {
        const context = this.parent.getContext();
        const targetFile = this.app.vault.getAbstractFileByPath(block.$file);
        if (!context || !(targetFile instanceof TFile)) return;

        const { editor, start, end, file } = context;
        const isSameFile = targetFile === file;
        const newID = generateBlockID(this.app.metadataCache.getFileCache(targetFile) ?? {});

        // We can't use FileManager.generateMarkdownLink here.
        // This is because, when the user is turning off "Use [[Wikilinks]]", 
        // FileManager.generateMarkdownLink inserts a markdown link [](), not a wikilink [[]].
        // Markdown links are hard to deal with for the purpose of this plugin, and also
        // MathLinks has some issues with markdown links (https://github.com/zhaoshenzhai/obsidian-mathlinks/issues/47).
        // So we have to explicitly generate a wikilink here.
        const path = isSameFile && !isNoteLink ? "" : this.app.metadataCache.fileToLinktext(targetFile, file?.path ?? "");
        const space = resolveSettings(undefined, this.plugin, file ?? targetFile).insertSpace ? " " : "";
        const from = editor.posToOffset(start), to = editor.posToOffset(end);
        const insert = (subpath: string, otherEdits: TextEdit[] = []) => {
            const link = { from, to, insert: `[[${path}${subpath}]]${space}` };
            const added = otherEdits.filter((edit) => edit.from < from).reduce((sum, edit) => sum + edit.insert.length, 0);
            editInEditor(editor, [link, ...otherEdits]);
            editor.setCursor(editor.offsetToPos(from + added + link.insert.length));
        };

        if (isNoteLink) return insert("");

        if (isSameFile) {
            // Do both in one step, so that a single undo reverts them
            const result = blockIDEdit(new NoteText(editor.getValue()), block, newID);
            if (result) return insert(`#^${result.id}`, result.edit ? [result.edit] : []);
        } else {
            let id: string | undefined;
            await editNote(this.plugin, targetFile, (note) => {
                const result = blockIDEdit(note, block, newID);
                id = result?.id;
                return result && (result.edit ? [result.edit] : []);
            });
            if (id) return insert(`#^${id}`);
        }

        new Notice(`${this.plugin.manifest.name}: "${getFileTitle(block.$file)}" has just been changed. Try again in a moment.`);
    }
}


abstract class WholeVaultSearchCore extends MathSearchCore {
    postProcessResults(results: ScoredMathBlock[]) {
        const recentFiles = new Set(this.app.workspace.getLastOpenFiles());
        results.forEach((result) => {
            if (recentFiles.has(result.block.$file)) {
                result.match.score += this.plugin.extraSettings.upWeightRecent;
            }
        });
    }
}

export class WholeVaultTheoremEquationSearchCore extends WholeVaultSearchCore {
    async getUnsortedSuggestions(): Promise<Set<string>> {
        return this.index.getByType('block-math-booster');
    }
}

export class WholeVaultTheoremSearchCore extends WholeVaultSearchCore {
    async getUnsortedSuggestions(): Promise<Set<string>> {
        return this.index.getByType('block-theorem');
    }
}

export class WholeVaultEquationSearchCore extends WholeVaultSearchCore {
    async getUnsortedSuggestions(): Promise<Set<string>> {
        return this.index.getByType('block-equation');
    }
}


/** Suggest theorems and/or equations from the given set of files. */
export abstract class PartialSearchCore extends MathSearchCore {
    constructor(parent: SuggestParent, public type: QueryType) {
        super(parent);
    }

    abstract getPaths(): Promise<Array<string>>;

    filterBlock(block: MarkdownBlock): boolean {
        if (this.type === 'theorem') return TheoremCalloutBlock.isTheoremCalloutBlock(block);
        if (this.type === 'equation') return EquationBlock.isEquationBlock(block);
        return MathBlock.isMathBlock(block);
    }

    async getUnsortedSuggestions() {
        const ids: string[] = [];
        const pages = (await this.getPaths()).map((path) => this.index.load(path));
        for (const page of pages) {
            if (!MarkdownPage.isMarkdownPage(page)) continue;

            for (const section of page.$sections) {
                for (const block of section.$blocks) {
                    if (this.filterBlock(block)) ids.push(block.$id);
                }
            }
        }
        return ids;
    }
}


export class RecentNotesSearchCore extends PartialSearchCore {
    async getPaths() {
        return this.app.workspace.getLastOpenFiles();
    }
}


export class ActiveNoteSearchCore extends PartialSearchCore {
    async getPaths() {
        const path = this.app.workspace.getActiveFile()?.path;
        return path?.endsWith('.md') ? [path] : [];
    }
}

export class DataviewQuerySearchCore extends PartialSearchCore {
    public dvQuery: string;

    constructor(parent: SuggestParent, type: 'theorem' | 'equation' | 'both', public dv: any, dvQuery?: string) {
        super(parent, type);
        this.dvQuery = dvQuery ?? '';
    }

    async getPaths() {
        if (!this.dvQuery.trim()) return [];
        const result = await this.dv.query(this.dvQuery);
        if (!result.successful || result.value.type !== 'list') return [];
        // A list can also have values that are not links
        return (result.value.values as any[]).map((link) => link?.path).filter((path) => typeof path === 'string');
    }
}

import { MetadataCache, TFile, Vault } from 'obsidian';

import { InvertedIndex } from './storage/inverted';
import { Indexable, LINKBEARING_TYPE, Linkable } from './typings/indexable';
import { Link } from 'index/expression/link';
import { EquationBlock, MarkdownPage, MathBlock, TheoremCalloutBlock } from './typings/markdown';

import CrossLinksPlugin from 'main';
import { CONVERTER, formatLabel, formatTitle, formatTitleWithoutSubtitle, getEqNumberPrefix } from 'utils/format';
import { resolveSettings } from 'utils/plugin';
import { ResolvedMathSettings, TheoremRefFormat } from 'settings/settings';


export class MathIndex {
    /** The current store revision. */
    public revision: number;
    /**
     * Master collection of all object IDs. This is technically redundant with objects.keys() but this is a fast set
     * compared to an iterator.
     */
    private ids: Set<string>;
    /** The master collection of ALL indexed objects, mapping ID -> the object. */
    private objects: Map<string, Indexable>;
    /** Map parent object to it's direct child objects. */
    private children: Map<string, Set<string>>;

    // Indices for the various accepted query types. These will probably be moved to a different type later.
    /** Global map of object type -> list of all objects of that type. */
    private types: InvertedIndex<string>;
    /** Maps link strings to the object IDs that link to those links. */
    private links: InvertedIndex<string>;
    /** Maps a note's path to the displayed texts of the links to it. See updateLinkTexts(). */
    private linkTexts: Map<string, string> = new Map();

    public constructor(public plugin: CrossLinksPlugin, public vault: Vault, public metadataCache: MetadataCache) {
        this.revision = 0;
        this.ids = new Set();
        this.objects = new Map();
        this.children = new Map();

        this.types = new InvertedIndex();
        this.links = new InvertedIndex();
    }

    /** Update the revision of the datastore due to an external update. */
    public touch() {
        this.revision += 1;
    }

    /** Load an object by ID. */
    public load(id: string): Indexable | undefined;
    /** Load a list of objects by ID. */
    public load(ids: string[]): Indexable[];

    /** Load an object by ID or list of IDs. */
    load(id: string | string[]): Indexable | Indexable[] | undefined {
        if (Array.isArray(id)) {
            return id.map((a) => this.load(a)).filter((obj): obj is Indexable => obj !== undefined);
        }

        return this.objects.get(id);
    }

    /**
     * Store the given object, making it immediately queryable. Storing an object
     * takes ownership over it, and index-specific variables (prefixed via '$') may be
     * added to the object.
     */
    public store<T extends Indexable>(object: T | T[], substorer?: Substorer<T>) {
        this._recursiveStore(object, this.revision++, substorer, undefined);
    }

    /** Recursively store objects using a potential subindexer. */
    private _recursiveStore<T extends Indexable>(
        object: T | T[],
        revision: number,
        substorer?: Substorer<T>,
        parent?: Indexable
    ) {
        // Handle array inputs.
        if (Array.isArray(object)) {
            for (let element of object) {
                this._recursiveStore(element, revision, substorer, parent);
            }

            return;
        }

        // Delete the previous instance of this object if present.
        // TODO: Probably only actually need to delete the root objects.
        this._deleteRecursive(object.$id);

        // Assign the next revision to this object; indexed objects are implied to be root objects.
        object.$revision = revision;
        object.$parent = parent;

        // Add the object to the appropriate object maps.
        this.ids.add(object.$id);
        this.objects.set(object.$id, object);

        // Add the object to the parent children map.
        if (parent) {
            if (!this.children.has(parent.$id)) this.children.set(parent.$id, new Set());
            this.children.get(parent.$id)!.add(object.$id);
        }

        this._index(object);

        // Index any subordinate objects in this object.
        substorer?.(object, (incoming, subindex) => this._recursiveStore(incoming, revision, subindex, object));
    }

    /** Delete an object by ID from the index, recursively deleting any child objects as well. */
    public delete(id: string): boolean {
        this.linkTexts.delete(id);
        if (this._deleteRecursive(id)) {
            this.revision++;
            return true;
        }

        return false;
    }

    /** Internal method that does not bump the revision. */
    private _deleteRecursive(id: string): boolean {
        const object = this.objects.get(id);
        if (!object) {
            return false;
        }

        // Recursively delete all child objects.
        const children = this.children.get(id);
        if (children) {
            for (let child of children) {
                this._deleteRecursive(child);
            }

            this.children.delete(id);
        }

        // Drop this object from the appropriate maps.
        this._unindex(object);
        this.ids.delete(id);
        this.objects.delete(id);
        return true;
    }

    /** Add the given indexable to the appropriate indices. */
    private _index(object: Indexable) {
        this.types.set(object.$id, object.$types);
        this.links.set(object.$id, getLinkKeys(object));
    }

    /** Remove the given indexable from all indices. */
    private _unindex(object: Indexable) {
        this.types.delete(object.$id, object.$types);
        this.links.delete(object.$id, getLinkKeys(object));
    }

    /** Completely clear the datastore of all values. */
    public clear() {
        this.ids.clear();
        this.objects.clear();
        this.children.clear();

        this.types.clear();
        this.links.clear();
        this.linkTexts.clear();

        this.revision++;
    }

    /** Get all the backlinks to the given linkable. */
    public getBacklinks(object: Linkable) {
        return this.links.get(getLinkKey(object.$link));
    }

    /** Check if the given linkable object has any backlinks. */
    public isLinked(object: Linkable): boolean {
        return this.getBacklinks(object).size > 0;
    }

    /** Get the paths of all the notes that have a link to the given path. */
    public getPathsLinkingTo(path: string): string[] {
        return [...this.types.get("page")].filter((id) => this.getMarkdownPage(id)?.$links.some((link) => link.path === path));
    }

    /**
     * Update $printName and $refName of theorems and equations.
     * Additionally, set $main of a theorem callout to true if it is the only one in the file, if configured as such.
     * Finally, set $refName of the page to the refName of the main theorem, if it exists.
     *
     * This doesn't inform anyone about the change; that is up to MathIndexManager.
     *
     * @returns true if any link to this note might have to be displayed differently
     */
    public updateNames(file: TFile): boolean {
        const page = this.getMarkdownPage(file.path);
        if (!page) return false;

        const settings = resolveSettings(undefined, this.plugin, file);

        const theorems: TheoremCalloutBlock[] = [];
        let autoNumberedTheoremCount = 0;
        let mainTheorem: TheoremCalloutBlock | null = null;

        const equationNumberInit = Number(settings.eqNumberInit) || 0;
        let equationCount = 0;
        const eqPrefix = getEqNumberPrefix(this.plugin.app, file, settings);

        for (const block of page.$sections.flatMap((section) => section.$blocks)) {
            if (TheoremCalloutBlock.isTheoremCalloutBlock(block)) {
                theorems.push(block);
                if (block.$isMarkedAsMain) mainTheorem = block;
                block.$main = block.$isMarkedAsMain;
                // Theorem numbers start at 1, and are incremented by 1 
                // for each theorem callout.
                // They may be additionally formatted according to the settings.
                const resolvedSettings: ResolvedMathSettings = Object.assign({}, settings, block.$settings);
                if (block.$settings.number == 'auto') {
                    block.$index = autoNumberedTheoremCount;
                    resolvedSettings._index = autoNumberedTheoremCount++;
                }
                block.$theoremMainTitle = formatTitleWithoutSubtitle(this.plugin, file, resolvedSettings);
                block.$refName = this.formatMathLink(file, resolvedSettings, "refFormat");
                block.$titleSuffix = settings.titleSuffix;
                const label = this.plugin.extraSettings.searchLabel ? formatLabel({ ...resolvedSettings, label: block.$label }) : undefined;
                block.$searchText = [block.$printName, block.$file, block.$settings.type, label].filter(Boolean).join(" ");
            } else if (EquationBlock.isEquationBlock(block)) {
                // Equation numbers start at settings.eqNumberInit, and are incremented by 1
                // for each equation block that doesn't have a manual tag (i.e. \tag{...}) but
                // has any backlinks.
                // If an equation block has a manual tag, it is used as printNames & refNames.
                let printName: string | null = null;
                if (block.$manualTag !== null) {
                    if (block.$manualTag) printName = `(${block.$manualTag})`;
                } else if (!settings.numberOnlyReferencedEquations || block.$link && this.isLinked(block as Linkable)) {
                    block.$index = equationCount;
                    printName = "(" + eqPrefix + CONVERTER[settings.eqNumberStyle](equationNumberInit + equationCount) + settings.eqNumberSuffix + ")";
                    equationCount++;
                }
                block.$printName = printName;
                block.$searchText = [printName, block.$file, block.$mathText].filter(Boolean).join(" ");
                block.$refName = printName !== null ? settings.eqRefPrefix + printName + settings.eqRefSuffix : null;
            }
        }

        if (this.plugin.extraSettings.setOnlyTheoremAsMain && theorems.length == 1) {
            mainTheorem = theorems[0]!;
            mainTheorem.$main = true;
        }

        page.$refName = undefined;
        if (mainTheorem) {
            const resolvedSettings: ResolvedMathSettings = Object.assign({}, settings, mainTheorem.$settings);
            resolvedSettings._index = mainTheorem.$index;
            if (!resolvedSettings.ignoreMainTheoremCalloutWithoutTitle || mainTheorem.$theoremSubtitle)
                page.$refName = this.formatMathLink(file, resolvedSettings, "noteMathLinkFormat");
        }

        return this.updateLinkTexts(page);
    }

    /** Remember what links to this note look like, and return true if that differs from the last time. */
    private updateLinkTexts(page: MarkdownPage): boolean {
        const texts = JSON.stringify([
            page.$refName,
            ...[...page.$blocks].map(([id, block]) => MathBlock.isMathBlock(block) ? [id, block.$refName, block.$display] : null).filter(Boolean)
        ]);
        const isChanged = this.linkTexts.get(page.$path) !== texts;
        this.linkTexts.set(page.$path, texts);
        return isChanged;
    }

    formatMathLink(file: TFile, resolvedSettings: ResolvedMathSettings, key: "refFormat" | "noteMathLinkFormat"): string {
        const refFormat: TheoremRefFormat = resolvedSettings[key];
        if (refFormat == "[type] [number] ([title])") {
            return formatTitle(this.plugin, file, resolvedSettings, true);
        }
        if (refFormat == "[type] [number]") {
            return formatTitleWithoutSubtitle(this.plugin, file, resolvedSettings);
        }
        if (refFormat == "[title] if title exists, [type] [number] otherwise") {
            return resolvedSettings.title ? resolvedSettings.title : formatTitleWithoutSubtitle(this.plugin, file, resolvedSettings);
        }
        // if (refFormat == "[title] ([type] [number]) if title exists, [type] [number] otherwise") 
        const typePlusNumber = formatTitleWithoutSubtitle(this.plugin, file, resolvedSettings);
        return resolvedSettings.title ? `${resolvedSettings.title} (${typePlusNumber})` : typePlusNumber;
    }

    getByType(type: string) {
        return this.types.get(type);
    }

    getMarkdownPage(path: string): MarkdownPage | null {
        const page = this.load(path);
        return MarkdownPage.isMarkdownPage(page) ? page : null;
    }

    getTheoremCalloutBlock(id: string): TheoremCalloutBlock | null {
        const block = this.load(id);
        return TheoremCalloutBlock.isTheoremCalloutBlock(block) ? block : null;
    }

    getEquationBlock(id: string): EquationBlock | null {
        const block = this.load(id);
        return EquationBlock.isEquationBlock(block) ? block : null;
    }
}

/** A general function for storing sub-objects in a given object. */
export type Substorer<T extends Indexable> = (
    object: T,
    add: <U extends Indexable>(object: U | U[], subindex?: Substorer<U>) => void
) => void;

/** Block IDs are case-insensitive in Obsidian: [[#^Eq]] is a link to ^eq. */
function getLinkKey(link: Link): string {
    if (link.type !== "block") return link.obsidianLink();
    return Link.block(link.path, link.subpath?.toLowerCase() ?? '').obsidianLink();
}

function getLinkKeys(object: Indexable): string[] {
    return object.$types.includes(LINKBEARING_TYPE) ? ((object as Indexable & { $links?: Link[] }).$links ?? []).map(getLinkKey) : [];
}

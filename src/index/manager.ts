import { Component, EventRef, Events, TAbstractFile, TFile } from "obsidian";
import * as MathLinks from "obsidian-mathlinks";

import CrossLinksPlugin from "main";
import { iterDescendantFiles } from "utils/obsidian";
import { markdownImport } from "./import/markdown";
import { MathIndex } from "./math-index";
import { MarkdownPage } from "./typings/markdown";

/** Let Obsidian draw and respond to input after working for this long. */
const TIME_SLICE_MS = 8;
/** The number of notes to read from the disk at the same time. */
const BATCH_SIZE = 32;

/** Keeps the index in sync with the vault. */
export class MathIndexManager extends Component {
    index: MathIndex;
    /** If true, all notes have been indexed at least once and all numbers are available. */
    initialized = false;

    private events = new Events();
    /** Paths of the notes waiting to be indexed. */
    private queue: Set<string> = new Set();
    /** Paths of the notes whose theorem/equation numbers have to be computed again. */
    private outdatedNames: Set<string> = new Set();
    private isRunning = false;
    private isClosed = false;
    private waiting: (() => void)[] = [];
    private excludeExampleCallout: boolean;

    constructor(public plugin: CrossLinksPlugin) {
        super();
        this.index = new MathIndex(plugin, plugin.app.vault, plugin.app.metadataCache);
        this.excludeExampleCallout = plugin.extraSettings.excludeExampleCallout;
    }

    /** Obtain the current index revision, for determining if anything has changed. */
    get revision() {
        return this.index.revision;
    }

    /** Index the entire vault in the background, and follow the changes from then on. */
    initialize() {
        const { vault, metadataCache } = this.plugin.app;

        // Fired after a note is created or modified, or when the destinations of its links change
        this.registerEvent(metadataCache.on("resolve", (file) => this.request(file)));
        this.registerEvent(vault.on("rename", (file, oldPath) => this.onRename(file, oldPath)));
        this.registerEvent(vault.on("delete", (file) => this.onDelete(file)));

        this.registerEvent(this.on("local-settings-updated", (file) => {
            iterDescendantFiles(file, (descendant) => this.outdatedNames.add(descendant.path));
            if (this.initialized) this.updateNames();
        }));
        this.registerEvent(this.on("global-settings-updated", () => {
            if (this.excludeExampleCallout !== this.plugin.extraSettings.excludeExampleCallout) this.indexVault();
            else if (this.initialized) this.updateAllNames();
        }));

        this.indexVault();
    }

    onunload() {
        this.isClosed = true;
        this.queue.clear();
        this.waiting.splice(0).forEach((resolve) => resolve());
    }

    /** Queue a note for indexing. */
    request(file: TAbstractFile | null) {
        if (!(file instanceof TFile) || file.extension !== "md") return;
        this.queue.add(file.path);
        this.run();
    }

    /** Resolves when all notes queued so far have been indexed. */
    whenIdle(): Promise<void> {
        if (!this.isRunning || this.isClosed) return Promise.resolve();
        return new Promise((resolve) => this.waiting.push(resolve));
    }

    private indexVault() {
        this.initialized = false;
        this.excludeExampleCallout = this.plugin.extraSettings.excludeExampleCallout;

        // Start with the open notes, because the user is looking at them
        const { workspace, vault } = this.plugin.app;
        const openPaths = workspace.getLeavesOfType("markdown").map((leaf) => leaf.getViewState().state?.file);
        for (const path of openPaths) this.request(vault.getAbstractFileByPath(String(path)));
        for (const file of vault.getMarkdownFiles()) this.queue.add(file.path);
        this.run();
    }

    private async run() {
        if (this.isRunning || this.isClosed) return;
        this.isRunning = true;
        try {
            // Wait for a moment, because changes often come in groups
            await sleep(0);
            let sliceStart = performance.now();

            while (this.queue.size && !this.isClosed) {
                const files: TFile[] = [];
                for (const path of this.queue) {
                    this.queue.delete(path);
                    const file = this.plugin.app.vault.getAbstractFileByPath(path);
                    if (file instanceof TFile) files.push(file);
                    if (files.length >= BATCH_SIZE) break;
                }
                const paths = files.map((file) => file.path);
                const contents = await Promise.all(files.map((file) => this.read(file)));

                for (let i = 0; i < files.length && !this.isClosed; i++) {
                    const file = files[i]!, content = contents[i];
                    // The note might have been renamed or deleted while it was being read
                    if (content == null || file.path !== paths[i] || this.plugin.app.vault.getAbstractFileByPath(file.path) !== file) continue;
                    try {
                        this.import(file, content);
                    } catch (error) {
                        console.error(`${this.plugin.manifest.name}: Failed to index ${file.path}:`, error);
                    }

                    if (performance.now() - sliceStart > TIME_SLICE_MS) {
                        await sleep(0);
                        sliceStart = performance.now();
                    }
                }

                // Numbers of equations can depend on all the notes linking to them, so wait until all are indexed
                if (this.initialized && !this.isClosed) this.updateNames();
            }

            if (!this.initialized && !this.isClosed) {
                this.initialized = true;
                this.updateAllNames();
            }
        } finally {
            this.isRunning = false;
            this.waiting.splice(0).forEach((resolve) => resolve());
        }
    }

    private async read(file: TFile): Promise<string | null> {
        try {
            return await this.plugin.app.vault.cachedRead(file);
        } catch (error) {
            console.warn(`${this.plugin.manifest.name}: Failed to read ${file.path}:`, error);
            return null;
        }
    }

    private import(file: TFile, content: string) {
        const { metadataCache } = this.plugin.app;
        const metadata = metadataCache.getFileCache(file);
        if (!metadata) return; // Obsidian hasn't read this note yet; "resolve" will be fired when it has

        const page = MarkdownPage.from(
            markdownImport(file.path, content, metadata, this.excludeExampleCallout),
            (link) => {
                const destination = metadataCache.getFirstLinkpathDest(link.path, file.path);
                return destination ? link.withPath(destination.path) : link;
            }
        );

        this.addLinkedNotes(file.path); // the notes that were linked to before
        this.index.store(page, (page, store) => {
            store(page.$sections, (section, store) => store(section.$blocks));
        });
        this.addLinkedNotes(file.path); // the notes that are linked to now
        this.outdatedNames.add(file.path);
    }

    /** Equations can be configured to have a number only if they are linked to, so a link affects its destination. */
    private addLinkedNotes(path: string) {
        for (const link of this.index.getMarkdownPage(path)?.$links ?? []) {
            if (link.type === "block") this.outdatedNames.add(link.path);
        }
    }

    /** Compute the numbers in the outdated notes, and redraw them where they are displayed. */
    private updateNames() {
        const paths = [...this.outdatedNames];
        this.outdatedNames.clear();
        this.index.touch();

        for (const path of paths) {
            const file = this.plugin.app.vault.getAbstractFileByPath(path);
            if (!(file instanceof TFile)) continue;
            const areLinksOutdated = this.tryUpdateNames(file);
            this.trigger("index-updated", file);
            if (areLinksOutdated) this.updateMathLinks(file);
        }
        this.trigger("update", this.revision);
    }

    private updateAllNames() {
        this.outdatedNames.clear();
        this.index.touch();
        for (const file of this.plugin.app.vault.getMarkdownFiles()) this.tryUpdateNames(file);
        this.trigger("update", this.revision);
        this.trigger("index-initialized");
        this.updateMathLinks();
    }

    private tryUpdateNames(file: TFile): boolean {
        try {
            return this.index.updateNames(file);
        } catch (error) {
            console.error(`${this.plugin.manifest.name}: Failed to number theorems and equations in ${file.path}:`, error);
            return false;
        }
    }

    private updateMathLinks(file?: TFile) {
        const { app } = this.plugin;
        if (!app.plugins.plugins.mathlinks) return; // not installed or not loaded yet
        try {
            MathLinks.update(app, file);
        } catch (error) {
            console.warn(`${this.plugin.manifest.name}: Failed to update MathLinks:`, error);
        }
    }

    private onRename(file: TAbstractFile, oldPath: string) {
        // Local settings and exclusions are stored by path
        const { settings, excludedFiles } = this.plugin;
        const rename = (path: string) => {
            if (path === oldPath) return file.path;
            return path.startsWith(oldPath + "/") ? file.path + path.slice(oldPath.length) : path;
        };
        let isChanged = false;
        for (const path of Object.keys(settings)) {
            const newPath = rename(path);
            if (newPath === path) continue;
            settings[newPath] = settings[path]!;
            delete settings[path];
            isChanged = true;
        }
        excludedFiles.forEach((path, i) => {
            excludedFiles[i] = rename(path);
            isChanged ||= excludedFiles[i] !== path;
        });
        if (isChanged) this.plugin.saveSettings();

        if (!(file instanceof TFile) || file.extension !== "md") return;
        const linkingPaths = this.index.getPathsLinkingTo(oldPath);
        this.addLinkedNotes(oldPath);
        this.index.delete(oldPath);
        this.request(file);
        for (const path of linkingPaths) {
            if (path !== oldPath) this.request(this.plugin.app.vault.getAbstractFileByPath(path));
        }
    }

    private onDelete(file: TAbstractFile) {
        const { settings, excludedFiles } = this.plugin;
        const isExcluded = excludedFiles.includes(file.path);
        if (isExcluded) excludedFiles.splice(excludedFiles.indexOf(file.path), 1);
        if (file.path in settings || isExcluded) {
            delete settings[file.path];
            this.plugin.saveSettings();
        }

        if (!(file instanceof TFile) || file.extension !== "md") return;
        this.queue.delete(file.path);
        this.addLinkedNotes(file.path);
        this.index.delete(file.path);
        if (this.initialized) this.updateNames();
    }

    /** Called whenever the index has changed. */
    public on(evt: "update", callback: (revision: number) => any, context?: any): EventRef;
    /** The index of a single note has been updated. */
    public on(evt: "index-updated", callback: (file: TFile) => any): EventRef;
    /** The names of all theorems and equations have been updated. */
    public on(evt: "index-initialized", callback: () => any): EventRef;
    public on(evt: "local-settings-updated", callback: (file: TAbstractFile) => any): EventRef;
    public on(evt: "global-settings-updated", callback: () => any): EventRef;
    on(evt: string, callback: (...data: any) => any, context?: any): EventRef {
        return this.events.on(evt, callback, context);
    }

    /** Unsubscribe from an event using the event and original callback. */
    off(evt: string, callback: (...data: any) => any) {
        this.events.off(evt, callback);
    }

    /** Unsubscribe from an event using the event reference.  */
    offref(ref: EventRef) {
        this.events.offref(ref);
    }

    public trigger(evt: "update", revision: number): void;
    public trigger(evt: "index-updated", file: TFile): void;
    public trigger(evt: "index-initialized"): void;
    public trigger(evt: "local-settings-updated", file: TAbstractFile): void;
    public trigger(evt: "global-settings-updated"): void;
    trigger(evt: string, ...args: any[]): void {
        this.events.trigger(evt, ...args);
    }
}

import { App, ExtraButtonComponent, MarkdownPostProcessorContext, MarkdownRenderChild, MarkdownView, Notice, TFile } from "obsidian";

import CrossLinksPlugin from 'main';
import { TheoremCalloutModal } from 'settings/modals';
import { isTheoremCallout, resolveSettings } from 'utils/plugin';
import { isEditingView } from 'utils/editor';
import { NoteText, readTheoremLabel, theoremEdits } from 'utils/edits';
import { capitalize } from 'utils/general';
import { formatTitleWithoutSubtitle } from "utils/format";
import { renderTextWithMath } from "utils/render";
import { TheoremCalloutBlock } from "index/typings/markdown";
import { readTheoremCalloutSettings, readTheoremCalloutType } from 'utils/parse';
import { THEOREM_LIKE_ENV_ID_PREFIX_MAP, TheoremLikeEnvID } from 'env';
import { editNote, readNote } from 'file-io';
import { isPdfExport } from 'utils/obsidian';
import { DisplayedPart, findRenderedBlock, getDisplayedPart } from "utils/rendered-block";
import { ResolvedMathSettings } from "settings/settings";

/** The 0-based index of a theorem callout among the auto-numbered ones in the note. Only used in Live Preview and PDF export. */
export const THEOREM_INDEX = 'data-theorem-index';


export const createTheoremCalloutPostProcessor = (plugin: CrossLinksPlugin) => (element: HTMLElement, context: MarkdownPostProcessorContext) => {
    const file = plugin.app.vault.getAbstractFileByPath(context.sourcePath) ?? plugin.app.workspace.getActiveFile();
    if (!(file instanceof TFile)) return;

    const pdf = isPdfExport(element);
    let index = 0; // for numbering theorems in PDF export

    for (const calloutEl of element.querySelectorAll<HTMLElement>('.callout')) {
        if (!isTheoremCallout(plugin, calloutEl.getAttribute('data-callout') ?? '')) continue;

        if (pdf && !isNestedCallout(calloutEl) && readSettingsFromEl(calloutEl)?.number === 'auto') {
            calloutEl.setAttribute(THEOREM_INDEX, String(index++));
        }
        context.addChild(new TheoremCalloutRenderer(calloutEl, context, file, plugin));
    }
}

/** Only top-level callouts are numbered. */
export function isNestedCallout(calloutEl: HTMLElement): boolean {
    return calloutEl.parentElement?.closest('.callout, .internal-embed, .hover-popover')?.matches('.callout') ?? false;
}


/** What the title is made of, except for the subtitle, which Obsidian has already rendered. */
interface TheoremCalloutInfo {
    /** e.g. Theorem 1.1 (Cauchy-Schwarz) -> "theorem" */
    type: string;
    /** e.g. Theorem 1.1 (Cauchy-Schwarz) -> "Theorem 1.1" */
    mainTitle: string;
    titleSuffix: string;
}


/**
 * Renders the titles of theorem callouts. How to get the number depends on the situation:
 *
 * Reading view, embeds & hover popovers:
 *     Use the index. See utils/rendered-block.ts.
 * Live Preview:
 *     The index might be out-of-date. Also, context.getSectionInfo() returns null.
 *     So theorem-callouts/view-plugin.ts sets the "data-theorem-index" attribute for every editor update.
 * PDF export:
 *     The post processor above sets the attribute.
 */
class TheoremCalloutRenderer extends MarkdownRenderChild {
    app: App;
    private part: DisplayedPart | null = null;
    private editButton: HTMLElement | null = null;
    private timer: number | null = null;

    constructor(
        containerEl: HTMLElement,
        public context: MarkdownPostProcessorContext,
        public file: TFile,
        public plugin: CrossLinksPlugin
    ) {
        super(containerEl);
        this.app = plugin.app;
    }

    onload() {
        const { indexManager } = this.plugin;

        const observer = new MutationObserver(() => this.update());
        observer.observe(this.containerEl, { attributeFilter: [THEOREM_INDEX] });
        this.register(() => observer.disconnect());

        this.registerEvent(indexManager.on('index-updated', (file) => {
            if (file.path === this.file.path) this.update();
        }));
        this.registerEvent(indexManager.on('index-initialized', () => this.update()));

        this.update();
        // The element is not in an embed or a popover until Obsidian has put it there
        this.timer = window.setTimeout(() => this.update());
    }

    onunload() {
        if (this.timer !== null) window.clearTimeout(this.timer);
        this.editButton?.remove();
        this.editButton = null;
    }

    update() {
        const info = this.getInfo();
        if (!info) return;
        this.renderTitle(info);
        this.updateCssClasses(info);
        this.updateEditButton();
    }

    private getInfo(): TheoremCalloutInfo | null {
        const settings = readSettingsFromEl(this.containerEl);
        if (!settings) return null;

        const block = this.findBlock();
        const resolvedSettings: ResolvedMathSettings = resolveSettings(settings, this.plugin, this.file);
        if (block?.$theoremMainTitle) {
            return { type: settings.type, mainTitle: block.$theoremMainTitle, titleSuffix: resolvedSettings.titleSuffix };
        }

        const index = this.containerEl.getAttribute(THEOREM_INDEX);
        if (index !== null) resolvedSettings._index = +index;
        return {
            type: settings.type,
            mainTitle: formatTitleWithoutSubtitle(this.plugin, this.file, resolvedSettings),
            titleSuffix: resolvedSettings.titleSuffix
        };
    }

    /** Find the corresponding block in the index. */
    private findBlock(): TheoremCalloutBlock | null {
        if (!this.containerEl.isConnected || isNestedCallout(this.containerEl)) return null;

        const page = this.plugin.indexManager.index.getMarkdownPage(this.file.path);
        this.part ??= getDisplayedPart(this.plugin, this.containerEl, this.file.path);
        const block = findRenderedBlock(page, this.part, this.context, this.containerEl, ({ page, line, text }) => {
            const header = text.split('\n')[0]!;
            // The index might be behind the text, so make sure that it is the same callout
            const isSame = (block: TheoremCalloutBlock) => {
                const settings = readTheoremCalloutSettings(header);
                return settings?.type === block.$settings.type && settings.number === block.$settings.number && settings.title === block.$settings.title;
            };
            const block = page.getBlockByLineNumber(line);
            if (TheoremCalloutBlock.isTheoremCalloutBlock(block) && isSame(block)) return block;

            const candidates = page.$sections.flatMap((section) => section.$blocks).filter(TheoremCalloutBlock.isTheoremCalloutBlock).filter(isSame);
            return candidates.length === 1 ? candidates[0] : null;
        });
        return TheoremCalloutBlock.isTheoremCalloutBlock(block ?? undefined) ? block as TheoremCalloutBlock : null;
    }

    private renderTitle(info: TheoremCalloutInfo) {
        const titleEl = this.containerEl.querySelector<HTMLElement>(':scope > .callout-title > .callout-title-inner');
        if (!titleEl) return;

        let mainTitleEl = titleEl.querySelector<HTMLElement>(':scope > .theorem-callout-main-title');
        if (!mainTitleEl) {
            // This is the first time, so the title is still as Obsidian has rendered it
            mainTitleEl = createSpan({ cls: 'theorem-callout-main-title' });
            const subtitle = this.takeSubtitle(titleEl, info.type);
            const suffixEl = createSpan({ cls: 'theorem-callout-title-suffix' });
            if (subtitle.length) {
                const subtitleEl = createSpan({ cls: 'theorem-callout-subtitle' });
                subtitleEl.append('(', ...subtitle, ')');
                titleEl.replaceChildren(mainTitleEl, ' ', subtitleEl, suffixEl);
            } else {
                titleEl.replaceChildren(mainTitleEl, suffixEl);
            }
        }

        // Changing the DOM only when necessary keeps the text selection
        if (mainTitleEl.textContent !== info.mainTitle) mainTitleEl.textContent = info.mainTitle;
        const suffixEl = titleEl.querySelector(':scope > .theorem-callout-title-suffix');
        if (suffixEl && suffixEl.textContent !== info.titleSuffix) suffixEl.textContent = info.titleSuffix;
    }

    /** Get the title written by the user, or nothing if it is the default one, i.e. the callout type. */
    private takeSubtitle(titleEl: HTMLElement, type: string): (Node | string)[] {
        if (this.containerEl.getAttribute('data-callout') === 'math') {
            // In the version-1 format, the title is in the metadata
            const title = readSettingsFromEl(this.containerEl)?.title;
            return title ? renderTextWithMath(title) : [];
        }
        const defaults = [type, THEOREM_LIKE_ENV_ID_PREFIX_MAP[type as TheoremLikeEnvID] ?? type].map(capitalize);
        return defaults.includes(titleEl.textContent?.trim() ?? '') ? [] : Array.from(titleEl.childNodes);
    }

    private updateCssClasses(info: TheoremCalloutInfo) {
        const { theoremCalloutStyle, theoremCalloutFontInherit, profile } = resolveSettings(undefined, this.plugin, this.file);
        const classes = ["theorem-callout", "theorem-callout-" + info.type];
        for (const tag of this.plugin.extraSettings.profiles[profile]?.meta.tags ?? []) classes.push("theorem-callout-" + tag);
        if (theoremCalloutStyle !== "Custom") {
            classes.push("theorem-callout-" + theoremCalloutStyle.toLowerCase());
            if (theoremCalloutFontInherit) classes.push("theorem-callout-font-family-inherit");
        }

        const { classList } = this.containerEl;
        for (const cls of Array.from(classList)) {
            if (cls.startsWith('theorem-callout') && !classes.includes(cls)) classList.remove(cls);
        }
        classList.add(...classes);
    }

    private updateEditButton() {
        const isShown = this.plugin.extraSettings.showTheoremCalloutEditButton && !isNestedCallout(this.containerEl);
        if (!isShown) {
            this.editButton?.remove();
            this.editButton = null;
        } else if (!this.editButton) {
            const button = new ExtraButtonComponent(this.containerEl)
                .setIcon("settings-2")
                .setTooltip("Edit theorem callout");
            this.editButton = button.extraSettingsEl;
            this.editButton.addClass("theorem-callout-setting-button");
            this.editButton.addEventListener("click", (event) => {
                event.stopPropagation();
                this.openEditModal();
            });
        }
    }

    private async openEditModal() {
        const { plugin, file } = this;

        // Get the line number BEFORE opening the modal, because it needs the editor
        const lineNumber = this.getLineNumber();
        const note = new NoteText(await readNote(plugin, file));
        const line = lineNumber !== null ? note.lines[lineNumber] : undefined;
        const settings = line !== undefined ? readTheoremCalloutSettings(line, plugin.extraSettings.excludeExampleCallout) : undefined;
        const shown = readSettingsFromEl(this.containerEl);
        if (lineNumber === null || line === undefined || !settings || settings.type !== shown?.type || settings.number !== shown.number) {
            new Notice(`${plugin.manifest.name}: This callout could not be found in the note. Try again in a moment.`);
            return;
        }

        const { legacy, ...current } = settings;
        new TheoremCalloutModal(
            this.app, plugin, file,
            async (newSettings) => {
                const done = await editNote(plugin, file, (note) => theoremEdits(note, lineNumber, line, newSettings));
                if (!done) new Notice(`${plugin.manifest.name}: The note has changed in the meantime, so the callout was not edited.`);
            },
            "Confirm", "Edit Theorem Callout",
            { ...current, label: readTheoremLabel(note.lines, lineNumber) }
        ).open();
    }

    private getLineNumber(): number | null {
        const block = this.findBlock();
        if (block) return block.$position.start;

        // Live Preview
        for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
            const { view } = leaf;
            if (!(view instanceof MarkdownView) || !isEditingView(view) || view.file?.path !== this.file.path) continue;
            const cm = view.editor.cm;
            if (!cm?.contentDOM.contains(this.containerEl)) continue;
            try {
                return cm.state.doc.lineAt(cm.posAtDOM(this.containerEl)).number - 1;
            } catch {
                return null;
            }
        }
        return null;
    }
}


/** Read the type and the number from the attributes set by Obsidian. The title is given only for the version-1 format. */
function readSettingsFromEl(calloutEl: HTMLElement) {
    return readTheoremCalloutType({
        type: calloutEl.getAttribute('data-callout') ?? '',
        metadata: calloutEl.getAttribute('data-callout-metadata') ?? '',
    });
}

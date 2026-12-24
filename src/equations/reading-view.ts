/**
 * Display equation numbers in reading view, embeds, hover page preview, and PDF export.
 */

import { MarkdownRenderChild, MarkdownPostProcessorContext, TFile, Notice, loadMathJax } from "obsidian";

import CrossLinksPlugin from 'main';
import { resolveSettings } from 'utils/plugin';
import { EquationBlock } from "index/typings/markdown";
import { isPdfExport } from "utils/obsidian";
import { DisplayedPart, findRenderedBlock, getDisplayedPart } from "utils/rendered-block";
import { DISPLAY_MATH, findEquation, replaceMathTag } from "./common";


export const createEquationNumberProcessor = (plugin: CrossLinksPlugin) => async (el: HTMLElement, ctx: MarkdownPostProcessorContext) => {
    const sourceFile = plugin.app.vault.getAbstractFileByPath(ctx.sourcePath);
    if (!(sourceFile instanceof TFile)) return;

    // These elements are here from the beginning, but Obsidian renders the math in them later
    const mathEls = el.querySelectorAll<HTMLElement>('.math.math-block');
    if (!mathEls.length) return;

    const ids = isPdfExport(el) ? getEquationIDsForPdfExport(plugin, el, ctx) : null;
    const renderers = Array.from(mathEls).map((mathEl) => {
        const renderer = new EquationNumberRenderer(mathEl, plugin, sourceFile, ctx, ids?.get(mathEl));
        ctx.addChild(renderer);
        return renderer;
    });

    // PDF export waits for this promise. Obsidian has started to wait for MathJax before we do, so its math is ready when we continue.
    await loadMathJax();
    renderers.forEach((renderer) => renderer.update());
}


/**
 * The elements in a PDF don't have line numbers, so find the equations by counting them.
 */
function getEquationIDsForPdfExport(plugin: CrossLinksPlugin, el: HTMLElement, ctx: MarkdownPostProcessorContext): Map<HTMLElement, string> {
    const page = plugin.indexManager.index.getMarkdownPage(ctx.sourcePath);
    const equations = page?.$sections.flatMap((section) => section.$blocks).filter(EquationBlock.isEquationBlock);
    const mathEls = el.querySelectorAll<HTMLElement>(':scope > div.math.math-block');

    if (equations?.length !== mathEls.length) {
        new Notice(`${plugin.manifest.name}: This note has not been fully indexed yet, so the PDF will not have equation numbers. Export it again in a moment.`);
        return new Map();
    }
    return new Map(Array.from(mathEls).map((mathEl, i) => [mathEl, equations[i]!.$id]));
}


export class EquationNumberRenderer extends MarkdownRenderChild {
    private part: DisplayedPart | null = null;
    private timer: number | null = null;

    constructor(containerEl: HTMLElement, public plugin: CrossLinksPlugin, public file: TFile, public context: MarkdownPostProcessorContext, public equationID?: string) {
        super(containerEl);
    }

    onload() {
        const { indexManager } = this.plugin;
        this.registerEvent(indexManager.on("index-initialized", () => this.scheduleUpdate()));
        this.registerEvent(indexManager.on("index-updated", (file) => {
            if (file.path === this.file.path) this.scheduleUpdate();
        }));
        // The element is not in an embed or a popover until Obsidian has put it there
        this.scheduleUpdate();
    }

    onunload() {
        if (this.timer !== null) window.clearTimeout(this.timer);
    }

    private scheduleUpdate() {
        if (this.timer !== null) return;
        this.timer = window.setTimeout(() => {
            this.timer = null;
            this.update();
        });
    }

    update() {
        const mathEl = this.containerEl.querySelector<HTMLElement>(`:scope > ${DISPLAY_MATH}`);
        if (!mathEl) return;
        const equation = this.findEquation();
        if (equation) replaceMathTag(mathEl, equation, resolveSettings(undefined, this.plugin, this.file));
    }

    private findEquation(): EquationBlock | null {
        const { index } = this.plugin.indexManager;
        if (this.equationID) return index.getEquationBlock(this.equationID);

        if (!this.containerEl.isConnected) return null;
        this.part ??= getDisplayedPart(this.plugin, this.containerEl, this.file.path);
        const block = findRenderedBlock(index.getMarkdownPage(this.file.path), this.part, this.context, this.containerEl, ({ page, line, text }) => {
            const lines = text.split('\n');
            return findEquation(page, line, (start, end) => lines.slice(start - line, end - line + 1).join('\n'));
        });
        return EquationBlock.isEquationBlock(block ?? undefined) ? block as EquationBlock : null;
    }
}

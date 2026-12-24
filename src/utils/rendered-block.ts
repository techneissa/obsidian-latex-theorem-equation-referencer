import { MarkdownPostProcessorContext, TFile, parseLinktext, resolveSubpath } from "obsidian";

import CrossLinksPlugin from "main";
import { MarkdownBlock, MarkdownPage } from "index/typings/markdown";


/** Describes which part of a note is displayed. */
export type DisplayedPart =
    /** from the given line to the end of the section or the note */
    | { type: 'lines', offset: number }
    /** only a single block */
    | { type: 'block', id: string };

/**
 * An embed or a hover preview can display only a part of a note, and then the line numbers from
 * MarkdownPostProcessorContext.getSectionInfo() are relative to that part.
 * The part is given by the link: the `src` attribute of an embed, or the last hovered link.
 */
export function getDisplayedPart(plugin: CrossLinksPlugin, el: HTMLElement, sourcePath: string): DisplayedPart {
    const whole: DisplayedPart = { type: 'lines', offset: 0 };

    let linktext = el.closest('[src]')?.getAttribute('src');
    if (!linktext && el.closest('.hover-popover:not(.hover-editor)')) linktext = plugin.lastHoverLinktext;
    if (!linktext) return whole;

    const { metadataCache, vault } = plugin.app;
    const file = vault.getAbstractFileByPath(sourcePath);
    const cache = file instanceof TFile ? metadataCache.getFileCache(file) : null;
    const { subpath } = parseLinktext(linktext);
    const result = cache && subpath ? resolveSubpath(cache, subpath) : null;
    if (!result) return whole;
    if (result.type === 'block') return { type: 'block', id: result.block.id };
    return { type: 'lines', offset: result.start.line };
}

export interface RenderedSection {
    page: MarkdownPage;
    /** The first line of the section in the note. */
    line: number;
    /** The text of the section when it was rendered. */
    text: string;
}

/** Find the block in the index from which the given element was rendered. */
export function findRenderedBlock(
    page: MarkdownPage | null,
    part: DisplayedPart,
    context: MarkdownPostProcessorContext,
    el: HTMLElement,
    find: (section: RenderedSection) => MarkdownBlock | null | undefined
): MarkdownBlock | null {
    if (!page) return null;
    if (part.type === 'block') return page.$blocks.get(part.id) ?? null;

    const info = context.getSectionInfo(el); // null in Live Preview and in PDF export
    if (!info) return null;
    const text = info.text.split('\n').slice(info.lineStart, info.lineEnd + 1).join('\n');
    return find({ page, line: part.offset + info.lineStart, text }) ?? null;
}

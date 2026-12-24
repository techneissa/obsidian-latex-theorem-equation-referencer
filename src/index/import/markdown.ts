import { Link } from "index/expression/link";
import { getFileTitle } from "index/utils/normalizers";
import { CachedMetadata, SectionCache } from "obsidian";
import {
    JsonMarkdownBlock,
    JsonMarkdownPage,
    JsonMarkdownSection,
    JsonTheoremCalloutBlock,
    JsonEquationBlock,
    LineSpan,
} from "index/typings/json";
import { findManualTag, parseLatexComment, parseMarkdownComment, parseYamlLike, readTheoremCalloutSettings, trimMathText } from "utils/parse";


/** Find the last item that starts at or before the given line. `items` must be sorted by their start line. */
export function findAtOrBefore<T extends { $position: LineSpan }>(items: T[], line: number): T | undefined {
    let low = 0;
    let high = items.length;
    while (low < high) {
        const mid = (low + high) >> 1;
        if (items[mid]!.$position.start <= line) low = mid + 1;
        else high = mid;
    }
    return items[low - 1];
}

/** A list of links without duplicates. */
class LinkSet {
    private seen = new Set<string>();

    constructor(private target: Link[]) { }

    add(link: Link) {
        const key = link.obsidianLink();
        if (this.seen.has(key)) return;
        this.seen.add(key);
        this.target.push(link);
    }
}

/**
 * Given the raw source and Obsidian metadata for a given markdown file,
 * return full markdown file metadata.
 */
export function markdownImport(
    path: string,
    markdown: string,
    metadata: CachedMetadata,
    excludeExample: boolean
): JsonMarkdownPage {
    const lines = markdown.split("\n");

    const sections = importSections(path, lines, metadata);

    // `metadata.sections` lists the top-level blocks in the order they appear
    const blocks: JsonMarkdownBlock[] = [];
    for (const block of metadata.sections ?? []) {
        if (block.type === "heading") continue; // they are handled as sections
        const imported = importBlock(markdown, lines, block, blocks.length + 1, excludeExample);
        blocks.push(imported);
        findAtOrBefore(sections, imported.$position.start)?.$blocks.push(imported);
    }

    const links: Link[] = [];
    const pageLinks = new LinkSet(links);
    for (const linkdef of metadata.links ?? []) {
        const link = importLink(linkdef.link, path);
        pageLinks.add(link);

        const line = linkdef.position.start.line;
        findAtOrBefore(sections, line)?.$links.push(link);
        const block = findAtOrBefore(blocks, line);
        if (block && line <= block.$position.end) block.$links.push(link);
    }

    // Frontmatter links are only assigned to the page.
    for (const linkdef of metadata.frontmatterLinks ?? []) {
        pageLinks.add(importLink(linkdef.link, path, linkdef.displayText));
    }

    return {
        $path: path,
        $links: links,
        $sections: sections,
        $extension: "md",
        $position: { start: 0, end: lines.length },
    };
}

/** Same-note links are stored as "#^id" / "#Heading" with an empty path; give them the path of the note. */
function importLink(linktext: string, path: string, display?: string): Link {
    const link = Link.infer(linktext, false, display);
    return link.path ? link : link.withPath(path);
}

function importSections(path: string, lines: string[], metadata: CachedMetadata): JsonMarkdownSection[] {
    const headings = [...(metadata.headings ?? [])].sort((a, b) => a.position.start.line - b.position.start.line);

    const sections = headings.map((heading, index): JsonMarkdownSection => ({
        $ordinal: index + 1,
        $title: heading.heading,
        $level: heading.level,
        $position: {
            start: heading.position.start.line,
            end: (headings[index + 1]?.position.start.line ?? lines.length) - 1,
        },
        $blocks: [],
        $links: [],
    }));

    // Add an implicit section for the content before the first heading
    const firstHeadingLine = sections[0]?.$position.start ?? lines.length;
    if (lines.slice(0, firstHeadingLine).some((line) => line.trim())) {
        sections.unshift({
            $ordinal: 0,
            $title: getFileTitle(path),
            $level: 1,
            $position: { start: 0, end: firstHeadingLine - 1 },
            $blocks: [],
            $links: [],
        });
    }

    return sections;
}

function importBlock(markdown: string, lines: string[], block: SectionCache, ordinal: number, excludeExample: boolean): JsonMarkdownBlock {
    const start = block.position.start.line;
    const end = block.position.end.line;

    const base = {
        $ordinal: ordinal,
        $position: { start, end },
        $pos: block.position,
        $links: [],
        $blockId: block.id,
    };

    if (block.type === "math") {
        const mathText = trimMathText(markdown.slice(block.position.start.offset, block.position.end.offset));

        // Parse additional metadata from LaTeX comments
        const metadata: Record<string, string | undefined> = {};
        for (const line of mathText.split('\n')) {
            const { comment } = parseLatexComment(line);
            if (comment) Object.assign(metadata, parseYamlLike(comment));
        }

        return {
            ...base,
            $manualTag: findManualTag(mathText),
            $mathText: mathText,
            $type: "equation",
            $label: metadata.label,
            $display: metadata.display,
        } as JsonEquationBlock;
    }

    const settings = block.type === "callout" ? readTheoremCalloutSettings(lines[start] ?? '', excludeExample) : undefined;
    if (settings) {
        // Parse additional metadata from Markdown comments
        const metadata: Record<string, string | undefined> = {};
        for (let line of parseMarkdownComment(lines.slice(start + 1, end + 1).join('\n'))) {
            line = line.replace(/^>\s*/, '');
            if (line === 'main') metadata.main = 'true'; // %% main %% is the same as %% main: true %%
            else if (line) Object.assign(metadata, parseYamlLike(line));
        }

        return {
            ...base,
            $settings: settings,
            $type: "theorem",
            $label: metadata.label,
            $display: metadata.display,
            $main: metadata.main === 'true',
            $v1: settings.legacy,
        } as JsonTheoremCalloutBlock;
    }

    return { ...base, $type: block.type };
}

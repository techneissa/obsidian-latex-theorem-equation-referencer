import { readTheoremCalloutSettings } from "utils/parse";

/**
 * Find the theorem callouts that are numbered, given the lines of a note.
 *
 * Only top-level callouts count, as in the index: a callout nested in a list or in another callout is not numbered.
 * This reads plain lines instead of the editor's syntax tree, because that tree is incomplete in long notes.
 *
 * @returns the 0-based line and the index among the auto-numbered theorems (null if not auto-numbered)
 */
export function scanTheoremCallouts(lines: Iterable<string>, excludeExample: boolean): { line: number, index: number | null }[] {
    const found: { line: number, index: number | null }[] = [];
    let theoremIndex = 0;
    let lineNumber = -1;
    let inQuote = false;
    /** Returns true at the line that closes the current code block, math block, comment or frontmatter. */
    let isClosing: ((line: string) => boolean) | null = null;

    for (const line of lines) {
        lineNumber++;

        if (isClosing) {
            if (isClosing(line)) isClosing = null;
            continue;
        }

        if (/^ {0,3}>/.test(line)) {
            if (!inQuote && line.includes('[!')) {
                // A callout must have its [!type] at the head of the first line
                const settings = /^ {0,3}> *\[!/.test(line) ? readTheoremCalloutSettings(line, excludeExample) : undefined;
                if (settings) found.push({ line: lineNumber, index: settings.number === 'auto' ? theoremIndex++ : null });
            }
            inQuote = true;
            continue;
        }
        inQuote = false;

        if (lineNumber === 0 && /^---\s*$/.test(line)) {
            isClosing = (line) => /^---\s*$/.test(line);
            continue;
        }

        const fence = line.match(/^\s*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}(?=[^`]*$)|~{3,})/)?.[1];
        if (fence) {
            const closing = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`);
            isClosing = (line) => closing.test(line);
            continue;
        }

        // As Obsidian does, only accept closing dollars at the end of a line without any other dollar
        const dollars = line.match(/^\s*(\${2,})[^$]*$/)?.[1];
        if (dollars) {
            const closing = new RegExp(`^[^$]*\\\${${dollars.length},}\\s*$`);
            isClosing = (line) => closing.test(line);
            continue;
        }

        if (line.trimStart().startsWith('%%') && line.split('%%').length % 2 === 0) {
            isClosing = (line) => line.includes('%%');
        }
    }

    return found;
}

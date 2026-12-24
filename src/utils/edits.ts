/**
 * Compute the changes this plugin makes to a note's text.
 *
 * The index can be a few seconds behind the text, so a block's stored position is never trusted:
 * every function here first finds the block in the given text, and gives up if it is not there.
 */
import type { EquationBlock, MarkdownBlock, TheoremCalloutBlock } from "index/typings/markdown";
import { insertTagInMathText } from "equations/tag";
import { TheoremCalloutSettings } from "settings/settings";
import { readTheoremCalloutSettings, trimMathText } from "utils/parse";

/** Replace the text between two offsets. */
export interface TextEdit {
    from: number;
    to: number;
    insert: string;
}

/** Apply edits whose offsets all refer to the original text. */
export function applyEdits(text: string, edits: TextEdit[]): string {
    let result = '';
    let position = 0;
    for (const { from, to, insert } of [...edits].sort((a, b) => a.from - b.from)) {
        result += text.slice(position, from) + insert;
        position = to;
    }
    return result + text.slice(position);
}

export class NoteText {
    lines: string[];
    private starts: number[] = [];
    eol: string;

    constructor(public text: string) {
        this.eol = text.includes('\r\n') ? '\r\n' : '\n';
        let offset = 0;
        this.lines = text.split('\n').map((line) => {
            this.starts.push(offset);
            offset += line.length + 1;
            return line.replace(/\r$/, '');
        });
    }

    lineStart(line: number): number {
        return this.starts[line]!;
    }

    lineEnd(line: number): number {
        return this.starts[line]! + this.lines[line]!.length;
    }

    /**
     * Find the line at which the given block starts now.
     * If it has moved, it must be the only one that looks the same; otherwise we can't tell which one it is.
     */
    locate(block: MarkdownBlock): number | null {
        const span = block.$position.end - block.$position.start;
        const matches = this.getMatcher(block, span);
        if (!matches) return null;

        const isMatch = (line: number) => line + span < this.lines.length && matches(line);
        if (isMatch(block.$position.start)) return block.$position.start;
        const candidates = this.lines.map((_, line) => line).filter(isMatch);
        return candidates.length === 1 ? candidates[0]! : null;
    }

    private getMatcher(block: MarkdownBlock, span: number): ((line: number) => boolean) | null {
        if (block.$type === 'equation') {
            const mathText = normalize((block as EquationBlock).$mathText);
            return (line) => {
                if (!/^ {0,3}\$\$/.test(this.lines[line]!)) return false;
                return trimMathText(this.lines.slice(line, line + span + 1).join('\n')) === mathText;
            };
        }
        if (block.$type === 'theorem') {
            const { type, number, title } = (block as TheoremCalloutBlock).$settings;
            return (line) => {
                if (!/^ {0,3}> *\[!/.test(this.lines[line]!)) return false;
                const settings = readTheoremCalloutSettings(this.lines[line]!);
                return settings !== undefined && settings.type === type && settings.number === number && settings.title === title;
            };
        }
        return null;
    }
}

function normalize(text: string) {
    return text.replace(/\r\n/g, '\n');
}

/** Get the block's ID, along with the edit that adds the ID if the block doesn't have one yet. */
export function blockIDEdit(note: NoteText, block: MarkdownBlock, newID: string): { id: string, edit?: TextEdit } | null {
    const start = note.locate(block);
    if (start === null) return null;
    if (block.$blockId) return { id: block.$blockId };

    const end = start + block.$position.end - block.$position.start;

    // The ID might have been added since the last index update
    const next = note.lines.findIndex((line, i) => i > end && line.trim() !== '');
    const existing = next > 0 ? note.lines[next]!.match(/^\^([a-zA-Z0-9-]+)\s*$/)?.[1] : undefined;
    if (existing) return { id: existing };

    // Obsidian recognizes an ID on its own line only if a blank line (or the end of the note) follows it
    const needsBlankLine = (note.lines[end + 1] ?? '').trim() !== '';
    const offset = note.lineEnd(end);
    return {
        id: newID,
        edit: { from: offset, to: offset, insert: `${note.eol}${note.eol}^${newID}${needsBlankLine ? note.eol : ''}` }
    };
}

/** Write each automatic equation number into the note as a `\tag{}`. */
export function staticTagEdits(note: NoteText, equations: EquationBlock[]): { edits: TextEdit[], missed: number } {
    const edits: TextEdit[] = [];
    let missed = 0;
    const used = new Set<number>();

    for (const block of equations) {
        if (block.$printName === null || block.$manualTag !== null) continue;
        const start = note.locate(block);
        if (start === null || used.has(start)) {
            missed++;
            continue;
        }
        used.add(start);
        const end = start + block.$position.end - block.$position.start;
        // Only replace what is between the dollars, to keep e.g. a block ID after them
        const from = note.lineStart(start) + note.lines[start]!.indexOf('$$');
        const to = note.lineStart(end) + note.lines[end]!.lastIndexOf('$$') + 2;
        const tagged = insertTagInMathText(normalize(block.$mathText), block.$printName.slice(1, -1));
        edits.push({ from, to, insert: `$$\n${tagged}\n$$`.replace(/\n/g, note.eol) });
    }

    return { edits, missed };
}

const LABEL_LINE = /^(\s*>\s*%%\s*label:)\s*(.*?)\s*(%%\s*)$/;

/** Get the line number of `> %% label: ... %%` in the callout that starts at the given line. */
function findLabelLine(lines: string[], start: number): number | null {
    for (let line = start + 1; line < lines.length && /^\s*>/.test(lines[line]!); line++) {
        if (LABEL_LINE.test(lines[line]!)) return line;
    }
    return null;
}

export function readTheoremLabel(lines: string[], start: number): string | undefined {
    const line = findLabelLine(lines, start);
    return line === null ? undefined : lines[line]!.match(LABEL_LINE)?.[2];
}

/** Rewrite the first line of a theorem callout, and its label if it has changed. */
export function theoremEdits(note: NoteText, line: number, originalLine: string, settings: TheoremCalloutSettings): TextEdit[] | null {
    if (note.lines[line] !== originalLine) return null;

    const { label, ...rest } = settings;
    const edits = [{ from: note.lineStart(line), to: note.lineEnd(line), insert: generateTheoremCalloutFirstLine(rest) }];

    const labelLine = findLabelLine(note.lines, line);
    if (labelLine !== null) {
        if (label && label !== readTheoremLabel(note.lines, line)) {
            edits.push({
                from: note.lineStart(labelLine),
                to: note.lineEnd(labelLine),
                insert: note.lines[labelLine]!.replace(LABEL_LINE, (_, head, __, tail) => `${head} ${label} ${tail}`),
            });
        }
    } else if (label) {
        edits[0]!.insert += `${note.eol}> %% label: ${label} %%`;
    }
    return edits;
}

/** Convert `> [!math|{"type":"theorem", ...}]` to `> [!theorem]`. */
export function legacyCalloutEdits(note: NoteText, blocks: TheoremCalloutBlock[]): TextEdit[] {
    const edits: TextEdit[] = [];
    for (const block of blocks) {
        const line = note.locate(block);
        if (line === null) continue;
        const { type, number, title, label, setAsNoteMathLink } = block.$settings as TheoremCalloutSettings & { setAsNoteMathLink?: boolean };
        const newLines = [generateTheoremCalloutFirstLine({ type, number, title })];
        if (label) newLines.push(`> %% label: ${label} %%`);
        if (setAsNoteMathLink) newLines.push(`> %% main %%`);
        edits.push({ from: note.lineStart(line), to: note.lineEnd(line), insert: newLines.join(note.eol) });
    }
    return edits;
}

export function generateTheoremCalloutFirstLine(config: TheoremCalloutSettings): string {
    const metadata = config.number === 'auto' ? '' : config.number === '' ? '|*' : `|${config.number}`;
    let firstLine = `> [!${config.type}${metadata}]${config.fold ?? ''}${config.title ? ' ' + config.title : ''}`;
    if (config.label) firstLine += `\n> %% label: ${config.label} %%`;
    return firstLine;
}

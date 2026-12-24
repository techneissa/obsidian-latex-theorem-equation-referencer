import { THEOREM_LIKE_ENV_IDs, THEOREM_LIKE_ENV_PREFIXES, THEOREM_LIKE_ENV_PREFIX_ID_MAP, TheoremLikeEnvPrefix } from "env";
import { FoldOption, MinimalTheoremCalloutSettings } from "settings/settings";

export const THEOREM_CALLOUT_PATTERN = new RegExp(
    `> *\\[\\! *(?<type>${THEOREM_LIKE_ENV_IDs.join('|')}|${THEOREM_LIKE_ENV_PREFIXES.join('|')}|math) *(\\|(?<number>.*?))?\\](?<fold>[+-])?(?<title> .*)?`,
    'i'
);

type ParsedCallout = MinimalTheoremCalloutSettings & { legacy: boolean };

/** > [!type|HERE IS METADATA]
 * a.k.a the "data-callout-metadata" attribute
 */
export function parseTheoremCalloutMetadata(metadata: string) {
    const number = metadata.trim();
    if (!number) return 'auto';
    return number === '*' ? '' : number;
}

/** Convert a prefix to an ID (e.g. "thm" -> "theorem"). IDs are returned as they are. */
export function theoremTypeToID(type: string): string {
    type = type.trim().toLowerCase();
    return THEOREM_LIKE_ENV_PREFIX_ID_MAP[type as TheoremLikeEnvPrefix] ?? type;
}

/**
 * Read the metadata of a version-1 callout: `> [!math|{"type":"theorem", ...}]`.
 * Returns undefined for anything else, including JSON that is still being typed.
 */
export function parseLegacyMetadata(metadata: string): ParsedCallout | undefined {
    try {
        const settings = JSON.parse(metadata);
        if (!settings || typeof settings !== 'object' || typeof settings.type !== 'string') return undefined;
        return { ...settings, number: String(settings.number ?? 'auto'), legacy: true };
    } catch {
        return undefined;
    }
}

/**
 * @param excludeExample if true, then "> [!example]" will not be treated as a theorem callout but as the built-in example callout.
 */
export function readTheoremCalloutSettings(line: string, excludeExample: boolean = false): ParsedCallout | undefined {
    const raw = line.match(THEOREM_CALLOUT_PATTERN)?.groups as { type: string, number?: string, title?: string, fold?: string } | undefined;
    if (!raw) return undefined;

    const parsed = readTheoremCalloutType({ type: raw.type, metadata: raw.number ?? '' }, excludeExample);
    if (!parsed || parsed.legacy) return parsed;

    return {
        ...parsed,
        title: raw.title?.trim() || undefined,
        fold: (raw.fold ?? '') as FoldOption,
    };
}

/** Same as readTheoremCalloutSettings, for when the type and the metadata are already separated. */
export function readTheoremCalloutType(callout: { type: string, metadata: string }, excludeExample: boolean = false): ParsedCallout | undefined {
    const type = callout.type.trim().toLowerCase();
    if (type === 'math') return parseLegacyMetadata(callout.metadata);
    if (excludeExample && type === 'example') return undefined;
    return { type: theoremTypeToID(type), number: parseTheoremCalloutMetadata(callout.metadata), legacy: false };
}


export function trimMathText(text: string) {
    return text.match(/\$\$([\s\S]*)\$\$/)?.[1]?.trim() ?? text;
}

export function parseLatexComment(line: string): { nonComment: string, comment: string } {
    // A "%" is escaped only when it follows an odd number of backslashes: "\%" is a percent sign, "\\%" starts a comment.
    const match = line.match(/(?<!\\)(?:\\\\)*%/);
    if (match?.index !== undefined) {
        const percent = match.index + match[0].length - 1;
        return { nonComment: line.substring(0, percent), comment: line.substring(percent + 1) };
    }
    return { nonComment: line, comment: '' };
}

/** Remove all LaTeX comments, keeping the lines. */
export function stripLatexComments(text: string): string {
    return text.split('\n').map((line) => parseLatexComment(line).nonComment).join('\n');
}

/** Return the content of the first `\tag{...}` or `\tag*{...}` that is not commented out, or null. */
export function findManualTag(mathText: string): string | null {
    const text = stripLatexComments(mathText);
    const start = text.match(/\\tag\*?\s*\{/);
    if (start?.index === undefined) return null;

    const from = start.index + start[0].length;
    let depth = 1;
    for (let i = from; i < text.length; i++) {
        if (text[i] === '\\') i++; // skip escaped braces
        else if (text[i] === '{') depth++;
        else if (text[i] === '}' && --depth === 0) return text.slice(from, i);
    }
    return null;
}

/** Parse the given markdown text and returns all comments in it as an array of lines. */
export function parseMarkdownComment(markdown: string): string[] {
    const comments: string[] = [];
    for (const match of markdown.matchAll(/%%([\s\S]*?)%%/g)) {
        for (const line of (match[1] ?? '').split('\n')) {
            if (line.trim()) comments.push(line.trim());
        }
    }
    return comments;
}

/** Parse an one-line YAML-like string into a key-value pair. */
export function parseYamlLike(line: string): Record<string, string | undefined> | null {
    const result = line.match(/^(?<key>.*?):(?<value>.*)$/)?.groups;
    if (!result || !result.key || !result.value) return null;
    return { [result.key.trim()]: result.value.trim() };
}

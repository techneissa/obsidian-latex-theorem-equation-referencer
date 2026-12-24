import CrossLinksPlugin from "main";
import { Editor, MarkdownFileInfo, MarkdownView, Notice, TAbstractFile, TFile } from "obsidian";
import { DEFAULT_SETTINGS, MathContextSettings, MinimalTheoremCalloutSettings, ResolvedMathSettings, TheoremCalloutSettings } from "settings/settings";
import { getAncestors, getFile } from "./obsidian";
import { EquationBlock, TheoremCalloutBlock } from "index/typings/markdown";
import { editNote } from "file-io";
import { generateTheoremCalloutFirstLine, legacyCalloutEdits, staticTagEdits } from "./edits";
import { splitIntoLines } from "./general";
import { THEOREM_LIKE_ENV_IDs, THEOREM_LIKE_ENV_PREFIXES } from "env";


export function resolveSettings(settings: MinimalTheoremCalloutSettings, plugin: CrossLinksPlugin, currentFile: TAbstractFile): ResolvedMathSettings;
export function resolveSettings(settings: undefined, plugin: CrossLinksPlugin, currentFile: TAbstractFile): Required<MathContextSettings>;
export function resolveSettings(settings: MinimalTheoremCalloutSettings | undefined, plugin: CrossLinksPlugin, currentFile: TAbstractFile): Required<MathContextSettings> {
    /** Resolves settings. Does not overwride, but returns a new settings object.
     * Returned settings can be either 
     * - ResolvedMathContextSettings or 
     * - Required<MathContextSettings> & Partial<TheoremCalloutSettings>.
     * */
    const resolvedSettings = Object.assign({}, DEFAULT_SETTINGS);
    const ancestors = getAncestors(currentFile);
    for (const ancestor of ancestors) {
        Object.assign(resolvedSettings, plugin.settings[ancestor.path]);
    }
    Object.assign(resolvedSettings, settings);
    return resolvedSettings;
}

export function getProfile(plugin: CrossLinksPlugin, file: TFile) {
    const settings = resolveSettings(undefined, plugin, file);
    const profile = plugin.extraSettings.profiles[settings.profile];
    return profile;
}

export async function staticifyEqNumber(plugin: CrossLinksPlugin, file: TFile) {
    const page = plugin.indexManager.index.getMarkdownPage(file.path);
    if (!page) {
        new Notice(`${plugin.manifest.name}: This note has not been indexed yet. Try again in a moment.`);
        return;
    }
    const equations = page.$sections.flatMap((section) => section.$blocks).filter(EquationBlock.isEquationBlock);
    let count = 0, missed = 0;
    await editNote(plugin, file, (note) => {
        const result = staticTagEdits(note, equations);
        count = result.edits.length;
        missed = result.missed;
        return result.edits;
    });
    new Notice(`Converted ${count} equation number${count === 1 ? '' : 's'}.` + (missed ? ` ${missed} could not be found; run the command again in a moment.` : ''));
}

export function increaseQuoteLevel(content: string): string {
    let lines = content.split("\n");
    lines = lines.map((line) => "> " + line);
    return lines.join("\n");
}

/**
 * Correctly insert a display math even inside callouts or quotes.
 */
export function insertDisplayMath(editor: Editor) {
    const from = editor.getCursor('from');
    const quote = editor.getLine(from.line).slice(0, from.ch).match(/^\s*(?:>\s*)*/)?.[0] ?? '';
    const prefix = '> '.repeat(quote.split('>').length - 1);
    const hasTextBefore = from.ch > quote.length;

    const content = editor.getSelection().trim().split('\n').join('\n' + prefix);
    editor.replaceSelection(`${hasTextBefore ? '\n' + prefix : ''}$$\n${prefix}${content}\n${prefix}$$`);

    const line = from.line + (hasTextBefore ? 2 : 1);
    editor.setCursor({ line, ch: editor.getLine(line).length });
}

/** @returns whether the note had any callout in the old format */
export async function rewriteTheoremCalloutFromV1ToV2(plugin: CrossLinksPlugin, file: TFile): Promise<boolean> {
    const page = plugin.indexManager.index.getMarkdownPage(file.path);
    const blocks = page?.$sections.flatMap((section) => section.$blocks).filter(TheoremCalloutBlock.isTheoremCalloutBlock).filter((block) => block.$v1) ?? [];
    if (!blocks.length) return false;
    await editNote(plugin, file, (note) => legacyCalloutEdits(note, blocks));
    return true;
}

export function insertTheoremCallout(editor: Editor, config: TheoremCalloutSettings): void {
    const from = editor.getCursor('from');
    const hasTextBefore = editor.getLine(from.line).slice(0, from.ch).trim() !== '';
    const firstLine = generateTheoremCalloutFirstLine(config);
    const content = increaseQuoteLevel(editor.getSelection());

    // A callout has to start on its own line
    editor.replaceSelection((hasTextBefore ? '\n\n' : '') + firstLine + '\n' + content);

    const line = from.line + (hasTextBefore ? 2 : 0) + splitIntoLines(firstLine + '\n' + content).length - 1;
    editor.setCursor({ line, ch: editor.getLine(line).length });
}

export function isTheoremCallout(plugin: CrossLinksPlugin, type: string) {
    type = type.trim().toLowerCase();
    if (plugin.extraSettings.excludeExampleCallout && type === 'example') return false;
    return (THEOREM_LIKE_ENV_IDs as unknown as string[]).includes(type) || (THEOREM_LIKE_ENV_PREFIXES as unknown as string[]).includes(type) || type === 'math'
}

export function insertProof(plugin: CrossLinksPlugin, editor: Editor, context: MarkdownView | MarkdownFileInfo) {
    const settings = resolveSettings(undefined, plugin, context.file ?? getFile(plugin.app));
    const cursor = editor.getCursor();
    editor.replaceRange(`\`${settings.beginProof}\`\n\n\`${settings.endProof}\``, cursor);
    editor.setCursor({ line: cursor.line + 1, ch: 0 });
}

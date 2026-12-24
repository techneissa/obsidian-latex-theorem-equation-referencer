import { EditorSuggest, SectionCache, TFile } from "obsidian";

import CrossLinksPlugin from "main";
import { TheoremCalloutBlock } from 'index/typings/markdown';
import { isTheoremCallout, resolveSettings } from 'utils/plugin';
import { formatTitle } from 'utils/format';
import { capitalize } from 'utils/general';
import { readTheoremCalloutType } from 'utils/parse';
import { renderTextWithMath } from "utils/render";

/** An item in Obsidian's built-in link suggestions. Not in the public API, so don't assume that anything exists. */
interface BuiltinSuggestion {
    type?: string;
    file?: TFile;
    display?: string;
    node?: {
        type?: string;
        callout?: { type?: string, data?: string };
        children?: { type?: string, children?: { value?: string }[] }[];
        /** Unlike in the metadata cache, line numbers start from 1. */
        position?: SectionCache['position'];
    };
}

/** Show the titles of theorem callouts in Obsidian's built-in link suggestions, i.e. those for "[[". */
export const patchLinkCompletion = (plugin: CrossLinksPlugin) => {
    const suggest: EditorSuggest<BuiltinSuggestion> | undefined = (plugin.app.workspace as any).editorSuggest?.suggests?.[0];
    if (!suggest || !Object.hasOwn(suggest, 'suggestManager')) {
        console.warn(`${plugin.manifest.name}: Obsidian's link suggestions could not be found, so theorem titles will not be shown in them.`);
        return;
    }

    // This hides the original method of the class, and deleting it brings that back
    suggest.renderSuggestion = function (item, el) {
        Object.getPrototypeOf(suggest).renderSuggestion.call(suggest, item, el);
        try {
            renderTheoremSuggestion(plugin, item, el);
        } catch (error) {
            console.error(`${plugin.manifest.name}: Failed to show a theorem title in link suggestions:`, error);
        }
    };
    plugin.register(() => delete (suggest as Partial<typeof suggest>).renderSuggestion);
};

function renderTheoremSuggestion(plugin: CrossLinksPlugin, item: BuiltinSuggestion, el: HTMLElement) {
    const { extraSettings, indexManager } = plugin;
    const { file, node } = item;
    if (!extraSettings.showTheoremTitleinBuiltin || item.type !== 'block' || !file || node?.type !== 'callout') return;

    const type = node.callout?.type ?? '';
    const titleEl = el.querySelector<HTMLElement>('.suggestion-title');
    if (!titleEl || !isTheoremCallout(plugin, type)) return;

    const userTitle = node.children?.find((child) => child.type === 'callout-title')?.children?.map((child) => child.value ?? '').join('') ?? '';

    let title: string;
    const block = indexManager.index.getMarkdownPage(file.path)?.getBlockByLineNumber((node.position?.start.line ?? 0) - 1);
    if (TheoremCalloutBlock.isTheoremCalloutBlock(block)) {
        title = block.$printName;
    } else {
        const settings = readTheoremCalloutType({ type, metadata: node.callout?.data ?? '' }, extraSettings.excludeExampleCallout);
        if (!settings) return;
        settings.title ??= userTitle.trim().toLowerCase() === type.trim().toLowerCase() || userTitle === capitalize(settings.type) ? '' : userTitle;
        title = formatTitle(plugin, file, resolveSettings(settings, plugin, file), true);
    }

    el.addClass('cross-links-theorem-suggestion');
    titleEl.replaceChildren();
    titleEl.createDiv().append(...renderTextWithMath(title));
    const content = item.display?.slice(userTitle.length).trim();
    if (extraSettings.showTheoremContentinBuiltin && content) titleEl.createDiv({ text: content });
}

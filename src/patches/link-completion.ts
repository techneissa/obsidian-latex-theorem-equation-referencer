import { TFile } from "obsidian";

import CrossLinksPlugin from "main";
import { MarkdownPage, TheoremCalloutBlock } from 'index/typings/markdown';
import { isTheoremCallout } from 'utils/plugin';
import { renderTextWithMath } from "utils/render";
import { clearMathJaxTypeset } from "equations/common";

/**
 * Enhanced link completion for theorem callouts using DOM observation instead of monkey-patching.
 * This implementation uses MutationObserver to detect when suggestions are rendered
 * and enhances them with formatted theorem titles.
 */
export const patchLinkCompletion = (plugin: CrossLinksPlugin) => {
    let observer: MutationObserver | null = null;

    const enhanceSuggestionItem = (suggestionEl: HTMLElement) => {
        if (!plugin.extraSettings.showTheoremTitleinBuiltin) return;
        // Skip if already successfully enhanced
        if (suggestionEl.hasClass('cross-links-processed')) return;

        try {
            const isCallout = suggestionEl.querySelector('[data-callout]');
            if (!isCallout) return;

            const calloutType = isCallout.getAttribute('data-callout');
            if (!calloutType || !isTheoremCallout(plugin, calloutType)) return;

            const lineAttr = suggestionEl.getAttribute('data-line');
            const filePath =
                suggestionEl.getAttribute('data-file-path')
                || suggestionEl.getAttribute('data-path')
                || '';
            const file = filePath ? plugin.app.vault.getAbstractFileByPath(filePath) : null;
            if (!(file instanceof TFile)) return;

            const page = plugin.indexManager.index.load(file.path);
            if (!MarkdownPage.isMarkdownPage(page)) return;

            const lineNum = lineAttr ? parseInt(lineAttr, 10) : NaN;
            if (Number.isNaN(lineNum)) return;

            const block = page.getBlockByLineNumber(lineNum);
            if (!TheoremCalloutBlock.isTheoremCalloutBlock(block)) return;

            const suggestionTitleEl = suggestionEl.querySelector<HTMLElement>('.suggestion-title');
            if (!suggestionTitleEl) return;

            clearMathJaxTypeset(suggestionTitleEl);
            suggestionTitleEl.replaceChildren();
            const children = renderTextWithMath(block.$printName);
            const titleContainer = suggestionTitleEl.createDiv();
            titleContainer.replaceChildren(...children);

            suggestionEl.addClass('cross-links-processed');
            suggestionEl.addClass('cross-links-theorem-suggestion');
        } catch (error) {
            console.error('Cross-Links: Error enhancing suggestion:', error);
        }
    };

    const setupObserver = () => {
        // Observe the body for suggestion popups
        observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {
                if (mutation.type === 'childList') {
                    mutation.addedNodes.forEach((node) => {
                        if (node instanceof HTMLElement) {
                            // Check if this is a suggestion container
                            if (node.matches('.suggestion-container, .suggestion-item')) {
                                enhanceSuggestionItem(node);
                            }
                            // Also check children
                            node.querySelectorAll('.suggestion-item').forEach((item) => {
                                if (item instanceof HTMLElement) {
                                    enhanceSuggestionItem(item);
                                }
                            });
                        }
                    });
                }
            }
        });

        // Prefer suggestion popups when present; fall back to body for first open
        const root = document.body;
        observer.observe(root, {
            childList: true,
            subtree: true
        });
    };

    // Set up the observer
    setupObserver();

    // Clean up on unload
    plugin.register(() => {
        if (observer) {
            observer.disconnect();
            observer = null;
        }
    });
};
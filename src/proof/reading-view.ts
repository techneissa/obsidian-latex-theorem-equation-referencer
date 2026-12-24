import CrossLinksPlugin from "main";
import { MarkdownPostProcessorContext, MarkdownRenderChild, TFile } from "obsidian";
import { isEqualToOrChildOf } from "utils/obsidian";
import { resolveSettings } from "utils/plugin";
import { makeProofClasses, makeProofElement, parseProof } from "./common";
import { renderInlineMarkdown } from "utils/render";

export const createProofProcessor = (plugin: CrossLinksPlugin) => (element: HTMLElement, context: MarkdownPostProcessorContext) => {
    if (!plugin.extraSettings.enableProof) return;

    const file = plugin.app.vault.getAbstractFileByPath(context.sourcePath);
    if (!(file instanceof TFile)) return;

    const settings = resolveSettings(undefined, plugin, file);
    for (const code of element.querySelectorAll<HTMLElement>(":not(pre) > code")) {
        const proof = parseProof(code.textContent ?? "", settings);
        if (proof) context.addChild(new ProofRenderer(plugin, code, proof.which, file, proof.display));
    }
};


/** Find the link in `\begin{proof}`@[[link]], and remove the "@". */
function takeLinks(codeEl: HTMLElement): HTMLElement[] {
    const atSign = codeEl.nextSibling;
    const link = atSign?.nextSibling;
    if (atSign?.nodeType !== Node.TEXT_NODE || atSign.textContent !== "@" || !(link instanceof HTMLElement)) return [];

    // MathLinks replaces the original link by a clone with the displayed text changed
    const clone = link.nextSibling;
    const links = link.matches("a.original-internal-link") && clone instanceof HTMLElement && clone.matches("a.mathLink-internal-link")
        ? [link, clone]
        : link.matches("a.internal-link") ? [link] : [];
    if (links.length) atSign.remove();
    return links;
}

class ProofRenderer extends MarkdownRenderChild {
    /** The links to the theorem that is being proved. */
    private links: HTMLElement[] = [];

    constructor(public plugin: CrossLinksPlugin, containerEl: HTMLElement, public which: "begin" | "end", public file: TFile, public display?: string) {
        super(containerEl);
    }

    onload(): void {
        this.update();
        this.registerEvent(this.plugin.indexManager.on("local-settings-updated", (file) => {
            if (isEqualToOrChildOf(this.file, file)) this.update();
        }));
        this.registerEvent(this.plugin.indexManager.on("global-settings-updated", () => this.update()));
    }

    async update() {
        const settings = resolveSettings(undefined, this.plugin, this.file);
        const profile = this.plugin.extraSettings.profiles[settings.profile];
        if (!profile) return;

        if (this.which === "begin" && !this.links.length) this.links = takeLinks(this.containerEl);

        if (this.links.length) {
            // `\begin{proof}`@[[<link to Theorem 1>]] => Proof of Theorem 1.
            const { linkedBeginPrefix, linkedBeginSuffix } = profile.body.proof;
            const newEl = createSpan({ cls: makeProofClasses(this.which, profile) });
            newEl.append(linkedBeginPrefix, ...this.links, linkedBeginSuffix);
            this.replace(newEl);
        } else if (this.display) {
            // `\begin{proof}[Foo.]` => Foo.
            const newEl = createSpan({ cls: makeProofClasses(this.which, profile) });
            newEl.append(...await renderInlineMarkdown(this.plugin.app, this.display, this.file.path, this));
            this.replace(newEl);
        } else {
            // `\begin{proof}` => Proof.
            this.replace(makeProofElement(this.which, profile));
        }
    }

    private replace(newEl: HTMLElement) {
        this.containerEl.replaceWith(newEl);
        this.containerEl = newEl;
    }
}

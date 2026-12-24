import { App, Component, MarkdownRenderer, finishRenderMath, renderMath } from "obsidian";

/** Render math, or show its source if MathJax can't render it (e.g. because it is not loaded yet). */
export function tryRenderMath(source: string, display: boolean): HTMLElement {
    try {
        const el = renderMath(source, display);
        // Loads the styles for the characters used above. Obsidian combines the calls made in a short period.
        finishRenderMath();
        return el;
    } catch {
        return createSpan({ text: source });
    }
}

/** Obsidian's renderMath can't handle a text with math in it, such as "$\\sqrt{x}$ is a square root". */
export function renderTextWithMath(source: string): (HTMLElement | string)[] {
    const elements: (HTMLElement | string)[] = [];
    let position = 0;
    for (const match of source.matchAll(/(?<!\\)\$(.*?[^\s\\])\$/g)) {
        if (match.index > position) elements.push(source.slice(position, match.index));
        position = match.index + match[0].length;

        const mathSpan = createSpan({ cls: ["math", "math-inline", "is-loaded"] });
        mathSpan.replaceChildren(tryRenderMath(match[1]!, false));
        elements.push(mathSpan);
    }
    if (position < source.length) elements.push(source.slice(position));
    return elements;
}

/** Render markdown consisting of a single paragraph, and return the content of the paragraph. */
export async function renderInlineMarkdown(app: App, markdown: string, sourcePath: string, component: Component): Promise<ChildNode[]> {
    const el = createDiv();
    await MarkdownRenderer.render(app, markdown, el, sourcePath, component);
    return Array.from((el.querySelector(":scope > p") ?? el).childNodes);
}

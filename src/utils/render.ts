import { App, Component, MarkdownRenderer, finishRenderMath, renderMath } from "obsidian";

/** Rendered math by its source, from the least to the most recently used. Suggestions show the same math again and again. */
const cache: Map<string, HTMLElement> = new Map();
const CACHE_SIZE = 300;

/** Work on rendering for this long at a time, to keep typing and scrolling smooth. */
const TIME_SLICE_MS = 6;
let usedTime = 0;
let queue: { el: HTMLElement, source: string }[] = [];
let timer: number | null = null;

/** Render math, or show its source if MathJax can't render it (e.g. because it is not loaded yet). */
export function tryRenderMath(source: string, display: boolean): HTMLElement {
    const key = (display ? "$$" : "$") + source;
    let el = cache.get(key);
    if (!el) {
        try {
            el = renderMath(source, display);
        } catch {
            return createSpan({ text: source });
        }
        // Loads the styles for the characters used above. Obsidian combines the calls made in a short period.
        finishRenderMath();
    }
    cache.delete(key);
    cache.set(key, el);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    return el.cloneNode(true) as HTMLElement;
}

/**
 * Render display math into an element that is part of a long list.
 * If the list takes too long, the source is shown first, and the math follows as soon as there is time.
 */
export function renderMathInList(el: HTMLElement, source: string) {
    if (cache.has("$$" + source) || usedTime < TIME_SLICE_MS) {
        const start = performance.now();
        el.replaceChildren(tryRenderMath(source, true));
        usedTime += performance.now() - start;
    } else {
        el.setText(source);
        queue.push({ el, source });
    }
    timer ??= window.setTimeout(renderQueue);
}

function renderQueue() {
    timer = null;
    usedTime = 0;
    // Skip the items of a list that has been replaced in the meantime
    queue = queue.filter(({ el }) => el.isConnected);
    while (queue.length && usedTime < TIME_SLICE_MS) {
        const { el, source } = queue.shift()!;
        const start = performance.now();
        el.replaceChildren(tryRenderMath(source, true));
        usedTime += performance.now() - start;
    }
    if (queue.length) timer = window.setTimeout(renderQueue);
}

export function clearRenderedMath() {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    queue = [];
    cache.clear();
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

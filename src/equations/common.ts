import { EquationBlock, MarkdownPage } from "index/typings/markdown";
import { finishRenderMath, renderMath } from "obsidian";
import { MathContextSettings } from "settings/settings";
import { trimMathText } from "utils/parse";
import { insertTagInMathText } from "./tag";

export const DISPLAY_MATH = 'mjx-container.MathJax[display="true"]';

/** Stores what an element has been rendered from, to avoid rendering the same thing again. */
const RENDERED_FROM = 'data-cross-links-equation';

/**
 * Display the equation number in the given mjx-container element.
 * @returns true if the element has been changed
 */
export function replaceMathTag(displayMathEl: HTMLElement, equation: EquationBlock, settings: Required<MathContextSettings>): boolean {
    if (equation.$manualTag !== null) return false; // respect a tag (\tag{...}) manually set by the user

    const mathText = getMathTextWithTag(equation, settings.lineByLine);
    const renderedFrom = displayMathEl.getAttribute(RENDERED_FROM);
    if (mathText === (renderedFrom ?? equation.$mathText)) return false;

    let newEl: HTMLElement;
    try {
        newEl = renderMath(mathText, true);
    } catch (error) {
        console.warn("Cross-Links: Failed to render an equation with its number:", error);
        return false; // keep the equation without a number
    }

    // Keep the element itself, because Obsidian and other plugins might have a reference to it.
    // The attributes tell MathJax's stylesheet how to lay out the equation, for example `width="full"` if it has a number.
    for (const { name } of Array.from(displayMathEl.attributes)) {
        if (!name.startsWith('data-')) displayMathEl.removeAttribute(name);
    }
    for (const { name, value } of Array.from(newEl.attributes)) displayMathEl.setAttribute(name, value);
    displayMathEl.replaceChildren(...Array.from(newEl.childNodes));
    displayMathEl.setAttribute(RENDERED_FROM, mathText);

    finishRenderMath();
    return true;
}

export function getMathTextWithTag(equation: EquationBlock, lineByLine?: boolean): string {
    const tagContent = equation.$printName?.match(/^\((.+)\)$/)?.[1];
    return tagContent ? insertTagInMathText(equation.$mathText, tagContent, lineByLine) : equation.$mathText;
}

/**
 * Find the equation displayed at the given line.
 *
 * The index can be a few seconds behind the text. So this checks that the equation in the index is the same as in the text,
 * and if not, looks for the one that has been moved from the nearest line.
 *
 * @param getLines returns the text from line `start` to line `end`, inclusive
 */
export function findEquation(page: MarkdownPage, line: number, getLines: (start: number, end: number) => string): EquationBlock | null {
    const isSame = (block: EquationBlock) =>
        trimMathText(getLines(line, line + block.$position.end - block.$position.start)) === block.$mathText;

    const block = page.getBlockByLineNumber(line);
    if (EquationBlock.isEquationBlock(block) && block.$position.start === line && isSame(block)) return block;

    if (!getLines(line, line).startsWith('$$')) return null; // inside a list, a callout, etc.

    let nearest: EquationBlock | null = null;
    for (const section of page.$sections) {
        for (const block of section.$blocks) {
            if (!EquationBlock.isEquationBlock(block) || !isSame(block)) continue;
            if (!nearest || Math.abs(block.$position.start - line) < Math.abs(nearest.$position.start - line)) nearest = block;
        }
    }
    return nearest;
}

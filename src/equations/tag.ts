import { stripLatexComments, parseLatexComment } from "utils/parse";

/** Append `\tag{...}`, on a line of its own if the last line ends with a comment that would swallow it. */
function appendTag(text: string, tagContent: string): string {
    const lastLine = text.slice(text.lastIndexOf('\n') + 1);
    const isCommented = parseLatexComment(lastLine).nonComment.length < lastLine.length;
    return text + (isCommented ? '\n' : '') + `\\tag{${tagContent}}`;
}

export function insertTagInMathText(text: string, tagContent: string, lineByLine?: boolean): string {
    if (!lineByLine) return appendTag(text, tagContent);

    const align = stripLatexComments(text).match(/^\s*\\begin\{align\}([\s\S]*)\\end\{align\}\s*$/)?.[1];
    if (!align) return appendTag(text, tagContent);

    // Number each line of the outermost align, but not the lines of e.g. a matrix inside it
    const envStack: string[] = [];
    let index = 1;
    const tagged = align
        .split("\\\\")
        .map((line) => {
            for (const match of line.matchAll(/\\(begin|end)\{(.*?)\}/g)) {
                const env = match[2]!;
                if (match[1] === 'begin') envStack.push(env);
                else if (envStack[envStack.length - 1] === env) envStack.pop();
            }
            if (envStack.length || !line.trim() || /\\(nonumber|notag)(?![a-zA-Z])/.test(line)) return line;
            return line + `\\tag{${tagContent}-${index++}}`;
        }).join("\\\\");

    if (index <= 2) return appendTag(text, tagContent);

    return "\\begin{align}" + tagged + "\\end{align}";
}

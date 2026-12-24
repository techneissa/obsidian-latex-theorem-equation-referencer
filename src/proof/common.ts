import { Profile } from "settings/profile";

export function makeProofClasses(which: "begin" | "end", profile: Profile) {
    return [
        "math-booster-" + which + "-proof", // deprecated
        "latex-referencer-" + which + "-proof",
        ...profile.meta.tags.map((tag) => "math-booster-" + which + "-proof-" + tag), // deprecated
        ...profile.meta.tags.map((tag) => "latex-referencer-" + which + "-proof-" + tag)
    ];
}

export function makeProofElement(which: "begin" | "end", profile: Profile) {
    return createSpan({
        text: profile.body.proof[which],
        cls: makeProofClasses(which, profile)
    })
}

/**
 * Parse the content of an inline code.
 * - `\begin{proof}` -> { which: "begin" }
 * - `\begin{proof}[Solution.]` -> { which: "begin", display: "Solution." }
 * - `\end{proof}` -> { which: "end" }
 */
export function parseProof(code: string, { beginProof, endProof }: { beginProof: string, endProof: string }): { which: "begin" | "end", display?: string } | null {
    if (endProof && code === endProof) return { which: "end" };
    if (!beginProof || !code.startsWith(beginProof)) return null;
    const rest = code.slice(beginProof.length);
    if (!rest) return { which: "begin" };
    const display = rest.match(/^\[(.*)\]$/)?.[1];
    return display !== undefined ? { which: "begin", display } : null;
}

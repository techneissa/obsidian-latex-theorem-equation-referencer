import { test } from "node:test";
import { strict as assert } from "node:assert";

import type { CachedMetadata } from "obsidian";
import { insertTagInMathText } from "equations/tag";
import { markdownImport } from "index/import/markdown";
import { EquationBlock, MarkdownPage, TheoremCalloutBlock } from "index/typings/markdown";
import { scanTheoremCallouts } from "theorem-callouts/scan";
import { NoteText, applyEdits, blockIDEdit, staticTagEdits, theoremEdits } from "utils/edits";
import { findManualTag, readTheoremCalloutSettings } from "utils/parse";

/** Index a note. The given blocks are [type, first line, last line, block ID]. */
function index(text: string, blocks: [string, number, number, string?][], headings: number[] = []) {
	const lines = text.split("\n");
	const offset = (line: number) => lines.slice(0, line).join("\n").length + (line ? 1 : 0);
	const position = (start: number, end: number) => ({
		start: { line: start, col: 0, offset: offset(start) },
		end: { line: end, col: lines[end]!.length, offset: offset(end) + lines[end]!.length },
	});
	const metadata: CachedMetadata = {
		sections: blocks.map(([type, start, end, id]) => ({ type, id, position: position(start, end) })),
		headings: headings.map((line) => ({ heading: lines[line]!, level: 1, position: position(line, line) })),
	};
	const page = MarkdownPage.from(markdownImport("note.md", text, metadata, false));
	return page.$sections.flatMap((section) => section.$blocks);
}

test("a tag is not swallowed by a comment at the end of the equation", () => {
	assert.equal(insertTagInMathText("x = 1 % label: foo", "1"), "x = 1 % label: foo\n\\tag{1}");
	assert.equal(insertTagInMathText("50 \\%", "1"), "50 \\%\\tag{1}");
});

test("each line of an align gets a number, except in a matrix inside it", () => {
	assert.equal(
		insertTagInMathText("\\begin{align}a \\\\ \\begin{matrix}1\\\\2\\end{matrix} \\\\ c \\nonumber\\end{align}", "3", true),
		"\\begin{align}a \\tag{3-1}\\\\ \\begin{matrix}1\\\\2\\end{matrix} \\tag{3-2}\\\\ c \\nonumber\\end{align}"
	);
});

test("a manual tag ends at its own brace, and is ignored in a comment", () => {
	assert.equal(findManualTag("x \\tag{1} + \\text{a}"), "1");
	assert.equal(findManualTag("x \\tag*{$x_{1}$}"), "$x_{1}$");
	assert.equal(findManualTag("x % \\tag{1}"), null);
});

test("a half-typed version-1 callout is not an error", () => {
	assert.equal(readTheoremCalloutSettings('> [!math|{"type":"theo]'), undefined);
});

test("blocks before the first heading come first", () => {
	const blocks = index("$$\na\n$$\n# H\n$$\nb\n$$", [["math", 0, 2], ["heading", 3, 3], ["math", 4, 6]], [3]);
	assert.deepEqual(blocks.map((block) => (block as EquationBlock).$mathText), ["a", "b"]);
});

test("a block ID is added after the block, also at the end of the note", () => {
	const add = (text: string, start: number, end: number) => {
		const result = blockIDEdit(new NoteText(text), index(text, [["math", start, end]])[0]!, "id");
		return applyEdits(text, result?.edit ? [result.edit] : []);
	};
	assert.equal(add("$$\na\n$$", 0, 2), "$$\na\n$$\n\n^id");
	assert.equal(add("$$\na\n$$\ntext", 0, 2), "$$\na\n$$\n\n^id\n\ntext");
	assert.equal(add("$$\na\n$$\n\ntext", 0, 2), "$$\na\n$$\n\n^id\n\ntext");
	assert.equal(add("$$\na\n$$\n\n^old\n", 0, 2), "$$\na\n$$\n\n^old\n");
});

test("a block that has moved since it was indexed is found, unless it is ambiguous", () => {
	const text = "$$\na\n$$";
	const block = index(text, [["math", 0, 2]])[0]!;
	const added = "new line\n" + text;
	assert.equal(applyEdits(added, [blockIDEdit(new NoteText(added), block, "id")!.edit!]), "new line\n$$\na\n$$\n\n^id");
	assert.equal(blockIDEdit(new NoteText("new line\n" + text + "\n" + text), block, "id"), null);
	assert.equal(blockIDEdit(new NoteText("$$\nb\n$$"), block, "id"), null);
});

test("all equation numbers are converted to tags without damaging the text around them", () => {
	const text = "A\r\n$$\r\na\r\n$$\r\nB\r\n$$\r\nb \\tag{x}\r\n$$\r\n$$\r\nc\r\n$$ ^id\r\nC";
	const blocks = index(text, [["paragraph", 0, 0], ["math", 1, 3], ["paragraph", 4, 4], ["math", 5, 7], ["math", 8, 10], ["paragraph", 11, 11]])
		.filter(EquationBlock.isEquationBlock);
	["(1)", "(x)", "(2)"].forEach((name, i) => blocks[i]!.$printName = name);
	const { edits, missed } = staticTagEdits(new NoteText(text), blocks);
	assert.equal(missed, 0);
	assert.equal(applyEdits(text, edits), "A\r\n$$\r\na\\tag{1}\r\n$$\r\nB\r\n$$\r\nb \\tag{x}\r\n$$\r\n$$\r\nc\\tag{2}\r\n$$ ^id\r\nC");
});

test("editing a callout changes its label instead of adding another, and never touches another line", () => {
	const text = "> [!theorem] A\n> %% label: a %%\n> text";
	const edit = (line: string) => theoremEdits(new NoteText(text), 0, line, { type: "lemma", number: "auto", title: "B", label: "b" });
	assert.equal(applyEdits(text, edit("> [!theorem] A")!), "> [!lemma] B\n> %% label: b %%\n> text");
	assert.equal(edit("> [!theorem] Old"), null);
});

test("only top-level callouts are numbered in Live Preview", () => {
	const text = [
		"---", "a: 1", "---",
		"> [!theorem] 0", "> > [!lemma] nested", "",
		"```", "> [!theorem] code", "```",
		"$$", "> [!theorem] math", "$$ not closed yet", "> [!theorem] math", "$$",
		"%%", "> [!theorem] comment", "%%",
		"> quote", "> [!theorem] not the first line", "",
		"> [!definition|*] unnumbered", "",
		"- > [!theorem] in a list", "",
		"> [!thm] 1",
	];
	assert.deepEqual(scanTheoremCallouts(text, false), [{ line: 3, index: 0 }, { line: 20, index: null }, { line: 24, index: 1 }]);
});

test("the settings of a callout are read from its first line", () => {
	const block = index("> [!thm|1.2]- Title\n> %% main %%", [["callout", 0, 1]])[0] as TheoremCalloutBlock;
	assert.deepEqual(block.$settings, { type: "theorem", number: "1.2", title: "Title", fold: "-", legacy: false });
	assert.equal(block.$main, true);
});

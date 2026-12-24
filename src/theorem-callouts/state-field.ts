import { StateField, EditorState, RangeSet, RangeValue, Text } from '@codemirror/state';
import { editorInfoField } from 'obsidian';

import CrossLinksPlugin from 'main';
import { scanTheoremCallouts } from './scan';

export class TheoremCalloutInfo extends RangeValue {
    constructor(public index: number | null) {
        super();
    }
}

/** Stores the index of each theorem callout. */
export const createTheoremCalloutsField = (plugin: CrossLinksPlugin) => {
    const scan = (state: EditorState, doc: Text): RangeSet<TheoremCalloutInfo> => {
        // Canvas files are not indexed, so don't number the theorems in them, to be consistent with reading view
        if (state.field(editorInfoField, false)?.file?.extension !== 'md') return RangeSet.empty;

        return RangeSet.of(
            scanTheoremCallouts(doc.iterLines(), plugin.extraSettings.excludeExampleCallout).map(({ line, index }) => {
                const { from, to } = doc.line(line + 1);
                return new TheoremCalloutInfo(index).range(from, to);
            })
        );
    };

    return StateField.define<RangeSet<TheoremCalloutInfo>>({
        create: (state) => scan(state, state.doc),
        update: (value, tr) => tr.docChanged ? scan(tr.state, tr.newDoc) : value,
    });
};

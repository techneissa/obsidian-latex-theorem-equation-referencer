import { ButtonComponent, Setting, SliderComponent, TAbstractFile, TFolder, TextComponent, ToggleComponent, Component } from 'obsidian';

import CrossLinksPlugin from 'main';
import { THEOREM_LIKE_ENV_IDs, THEOREM_LIKE_ENVs, TheoremLikeEnvID } from 'env';
import { DEFAULT_SETTINGS, ExtraSettings, LEAF_OPTIONS, THEOREM_REF_FORMATS, THEOREM_CALLOUT_STYLES, TheoremCalloutSettings, MathContextSettings, NUMBER_STYLES, FoldOption, DEFAULT_EXTRA_SETTINGS, SUGGESTION_TRIGGERS } from 'settings/settings';
import { QueryType, SearchRange } from 'search/core';
import { formatTheoremCalloutType } from 'utils/format';
import { NumberKeys, BooleanKeys } from 'utils/general';
import { DEFAULT_PROFILES, ManageProfileModal } from './profile';


/** "Cauchy's theorem" -> "cauchy-theorem" */
function titleToLabel(title: string): string {
    return title.replaceAll("'s", '').replaceAll(' ', '-').toLowerCase().replaceAll(/[^a-z0-9\-]/g, '');
}

export class TheoremCalloutSettingsHelper {
    constructor(
        public contentEl: HTMLElement,
        public settings: TheoremCalloutSettings,
        public defaultSettings: Required<MathContextSettings> & Partial<TheoremCalloutSettings>,
        public plugin: CrossLinksPlugin,
    ) { }

    makeSettingPane() {
        const { contentEl, settings, defaultSettings, plugin } = this;

        // Set the initial values, because they are used as they are unless the user changes them
        settings.type ??= THEOREM_LIKE_ENV_IDs[0];
        settings.number ??= defaultSettings.numberDefault;
        settings.fold ??= plugin.extraSettings.foldDefault;

        let updateLabelPrefix = () => { };
        new Setting(contentEl)
            .setName("Type")
            .addDropdown((dropdown) => {
                for (const id of THEOREM_LIKE_ENV_IDs) {
                    dropdown.addOption(id, formatTheoremCalloutType(plugin, { type: id, profile: defaultSettings.profile }));
                }
                dropdown.setValue(settings.type).onChange((value) => {
                    settings.type = value;
                    updateLabelPrefix();
                });
            });

        const numberSetting = new Setting(contentEl).setName("Number")
            .addText((text) => text.setValue(settings.number).onChange((value) => { settings.number = value.trim(); }));
        const list = numberSetting.descEl.createEl("ul");
        list.createEl("li", { text: '"auto" - automatically numbered' });
        list.createEl("li", { text: "blank - unnumbered" });
        list.createEl("li", { text: "otherwise - used as is" });

        let labelInput: TextComponent | undefined;
        new Setting(contentEl)
            .setName("Title")
            .setDesc("You can include inline math in the title.")
            .addText((text) => {
                text.inputEl.classList.add("math-booster-title-form");
                text.setValue(settings.title ?? "")
                    .setPlaceholder("Ex) $\\sigma$-algebra")
                    .onChange((value) => {
                        // Follow the title unless the user has entered a label
                        if (labelInput && (settings.label ?? "") === titleToLabel(settings.title ?? "")) {
                            settings.label = titleToLabel(value);
                            labelInput.setValue(settings.label);
                        }
                        settings.title = value;
                    });
            });

        if (plugin.extraSettings.setLabelInModal) {
            const labelSetting = new Setting(contentEl).setName("Pandoc label");
            const prefixEl = labelSetting.controlEl.createDiv();
            updateLabelPrefix = () => prefixEl.setText(`${THEOREM_LIKE_ENVs[settings.type as TheoremLikeEnvID]?.prefix ?? settings.type}:${defaultSettings.labelPrefix}`);
            updateLabelPrefix();
            labelSetting.addText((text) => {
                labelInput = text;
                text.inputEl.classList.add("math-booster-label-form");
                text.setValue(settings.label ?? "").onChange((value) => { settings.label = value.trim(); });
            });
        }

        addFoldOptionSetting(contentEl, 'Collapse', (fold) => { settings.fold = fold }, settings.fold);
    }
}


function isRegExp(value: string): boolean {
    try {
        new RegExp(value);
        return true;
    } catch {
        return false;
    }
}

function isInteger(value: string): boolean {
    return /^\s*\d*\s*$/.test(value);
}


export abstract class SettingsHelper<SettingsType = MathContextSettings | ExtraSettings> extends Component {
    settingRefs: Record<keyof SettingsType, Setting>;

    constructor(
        public contentEl: HTMLElement,
        public settings: Partial<SettingsType>,
        public defaultSettings: Required<SettingsType>,
        public plugin: CrossLinksPlugin,
        public allowUnset: boolean,
        public addClear: boolean,
    ) {
        super();
        this.settingRefs = {} as Record<keyof SettingsType, Setting>;
    }

    /** Change a setting, or go back to the default if the value is undefined. */
    protected set<K extends keyof SettingsType>(name: K, value: SettingsType[K] | undefined) {
        if (value !== undefined) this.settings[name] = value;
        else if (this.allowUnset) delete this.settings[name];
        else this.settings[name] = this.defaultSettings[name];
        this.plugin.requestSaveSettings();
    }

    addClearButton(name: keyof SettingsType, setting: Setting, additionalCallback: () => void) {
        setting.addButton((button) => {
            button.setButtonText("Clear").onClick(() => {
                additionalCallback(); // this can store the default value as if the user had chosen it
                this.set(name, undefined);
            })
        });
    }

    addDropdownSetting(name: keyof SettingsType, options: readonly string[], prettyName: string, description?: string, defaultValue?: string, additionalOnChange?: () => void) {
        const setting = new Setting(this.contentEl).setName(prettyName);
        if (description) {
            setting.setDesc(description);
        }
        setting.addDropdown((dropdown) => {
            if (this.allowUnset) {
                dropdown.addOption("", "");
            }
            for (const option of options) {
                dropdown.addOption(option, option);
            }
            dropdown.setValue(
                defaultValue ?? (
                    this.allowUnset
                        ? (this.settings[name] ? this.settings[name] as unknown as string : "")
                        : (this.settings[name] ?? this.defaultSettings[name]) as unknown as string
                )
            );
            dropdown.onChange((value) => {
                this.set(name, (this.allowUnset && !value ? undefined : value) as SettingsType[typeof name] | undefined);
                additionalOnChange?.();
            })
        });
        this.settingRefs[name] = setting;
        return setting;
    }

    addTextSetting(name: keyof SettingsType, prettyName: string, description?: string, isValid?: (value: string) => boolean): Setting {
        const setting = new Setting(this.contentEl).setName(prettyName);
        if (description) {
            setting.setDesc(description);
        }
        let textComponent: TextComponent;
        setting.addText((text) => {
            textComponent = text;
            text.setPlaceholder(String(this.defaultSettings[name] ?? ""))
                .setValue(String(this.settings[name] ?? ""))
                .onChange((value) => {
                    // Mark an invalid value, and don't use it
                    const isInvalid = isValid !== undefined && !isValid(value);
                    text.inputEl.toggleClass("cross-links-invalid", isInvalid);
                    if (isInvalid) return;
                    if (typeof this.defaultSettings[name] === "number") this.set(name, (value.trim() ? +value : undefined) as SettingsType[typeof name] | undefined);
                    else this.set(name, value as SettingsType[typeof name]);
                })
        });
        if (this.addClear) {
            this.addClearButton(name, setting, () => {
                textComponent.setPlaceholder(String(this.defaultSettings[name] ?? "")).setValue("")
            });
        }
        this.settingRefs[name] = setting;
        return setting;
    }

    addToggleSetting(name: BooleanKeys<SettingsType>, prettyName: string, description?: string, additionalOnChange?: () => void): Setting {
        const setting = new Setting(this.contentEl).setName(prettyName);
        if (description) {
            setting.setDesc(description);
        }
        let toggleComponent: ToggleComponent;
        setting.addToggle((toggle) => {
            toggleComponent = toggle;
            toggle.setValue(this.defaultSettings[name] as unknown as boolean);
            if (typeof this.settings[name] == "boolean") {
                toggle.setValue(this.settings[name] as unknown as boolean);
            }
            toggle.onChange((value) => {
                this.set(name, value as SettingsType[typeof name]);
                additionalOnChange?.();
            });
        });
        if (this.addClear) {
            this.addClearButton(name, setting, () => {
                toggleComponent.setValue(this.defaultSettings[name] as unknown as boolean)
            });
        }
        this.settingRefs[name] = setting;
        return setting;
    }

    addSliderSetting(name: NumberKeys<SettingsType>, limits: { min: number, max: number, step: number | 'any' }, prettyName: string, description?: string): Setting {
        const setting = new Setting(this.contentEl).setName(prettyName);
        if (description) {
            setting.setDesc(description);
        }
        let sliderComponent: SliderComponent;
        setting.addSlider((slider) => {
            sliderComponent = slider;
            slider.setLimits(limits.min, limits.max, limits.step)
                .setDynamicTooltip()
                .setValue(this.defaultSettings[name] as unknown as number);
            if (typeof this.settings[name] == "number") {
                slider.setValue(this.settings[name] as unknown as number);
            }
            slider.onChange((value) => {
                this.set(name, value as SettingsType[typeof name]);
            })
        });
        if (this.addClear) {
            this.addClearButton(name, setting, () => {
                sliderComponent.setValue(this.defaultSettings[name] as unknown as number);
            });
        }
        this.settingRefs[name] = setting;
        return setting;
    }

    addHeading(text: string, cls?: string[]) {
        const setting = new Setting(this.contentEl).setName(text).setHeading();
        if (cls) setting.settingEl.classList.add(...cls);
        return setting;
    }
}


export class MathContextSettingsHelper extends SettingsHelper<MathContextSettings> {
    constructor(
        contentEl: HTMLElement,
        settings: Partial<MathContextSettings>,
        defaultSettings: Required<MathContextSettings>,
        plugin: CrossLinksPlugin,
        public file: TAbstractFile,
    ) {
        const isRoot = file instanceof TFolder && file.isRoot();
        super(contentEl, settings, defaultSettings, plugin, !isRoot, !isRoot);
    }

    onload() {
        this.addHeading('Theorem Callouts: General');

        this.addProfileSetting();
        const styleSetting = this.addDropdownSetting("theoremCalloutStyle", THEOREM_CALLOUT_STYLES, "Style");
        styleSetting.descEl.replaceChildren(
            "Choose between your custom style and preset styles. See the documentation for how to customize the appearance of theorem callouts. \"Custom\" is recommended, since it will give you the most control. You can view the CSS snippets for all the preset styles in the documentation or README on GitHub. The preset styles are only for a trial purpose, and they might not work well with some non-default themes.",
        );
        this.addToggleSetting("theoremCalloutFontInherit", "Don't override the app's font setting when using preset styles");
        this.addTextSetting("titleSuffix", "Title suffix", "Ex) \"\" > Definition 2 (Group) / \".\" > Definition 2 (Group).");
        this.addTextSetting("labelPrefix", "Pandoc label prefix", 'Useful for ensuring no label collision. Ex) When "Pandoc label prefix" = "foo:", A theorem with "Pandoc label" = "bar" is assigned "thm:foo:bar."');

        this.addHeading('Theorem Callouts: Numbering');

        this.addToggleSetting(
            "inferNumberPrefix",
            "Infer prefix from note title or properties",
            `Automatically infer a prefix from the note title or properties. See the documentation (Settings > Prefix inference) for an example.`
        );
        this.addTextSetting("inferNumberPrefixFromProperty", "Use property as source", "If set, use this property as the source of prefix inference. If not set, the note title will be used as the source.")
        this.addTextSetting("inferNumberPrefixRegExp", "Regular expression for parsing", undefined, isRegExp);
        this.addTextSetting("numberPrefix", "Manual prefix", "Even if \"Infer prefix from note title or properties\" is turned on, the inferred prefix will be overwritten by the value set here.");
        this.addTextSetting("numberSuffix", "Suffix");
        this.addTextSetting("numberInit", "Initial count", undefined, isInteger);
        this.addDropdownSetting("numberStyle", NUMBER_STYLES, "Style");
        this.addTextSetting("numberDefault", "Default value for the \"Number\" field of \"Insert theorem callout\" modal");

        this.addHeading('Theorem Callouts: Referencing');

        this.addDropdownSetting("refFormat", THEOREM_REF_FORMATS, "Format");
        this.addDropdownSetting(
            "noteMathLinkFormat",
            THEOREM_REF_FORMATS,
            'Format for a note that has its "main" theorem callout',
            `When a theorem callout is set as main by a markdown comment "%% main %%", this format will be used for links to the note containing that theorem callout.`
        );
        this.addToggleSetting('ignoreMainTheoremCalloutWithoutTitle', 'Ignore a "main" theorem callout without its own title');

        this.addHeading('Equations: Numbering', ['equation-heading']);

        this.addToggleSetting("numberOnlyReferencedEquations", "Number only referenced equations");
        this.addToggleSetting(
            "inferEqNumberPrefix",
            "Infer prefix from note title or properties",
            `Automatically infer a prefix from the note title or properties.  See the documentation (Settings > Prefix inference) for an example.`
        );
        this.addTextSetting("inferEqNumberPrefixFromProperty", "Use property as source", "If set, use this property as the source of prefix inference. If not set, the note title will be used as the source.")
        this.addTextSetting("inferEqNumberPrefixRegExp", "Regular expression for parsing", undefined, isRegExp);
        this.addTextSetting("eqNumberPrefix", "Manual prefix", "Even if \"Infer prefix from note title\" is turned on, the inferred prefix will be overwritten by the value set here.");
        this.addTextSetting("eqNumberSuffix", "Suffix");
        this.addTextSetting("eqNumberInit", "Initial count", undefined, isInteger);
        this.addDropdownSetting("eqNumberStyle", NUMBER_STYLES, "Style");
        this.addToggleSetting("lineByLine", "Number line by line in align");

        this.addHeading('Equations: Referencing');

        this.addTextSetting("eqRefPrefix", "Prefix");
        this.addTextSetting("eqRefSuffix", "Suffix");

        this.addHeading('Proofs (Experimental)', ['proof-heading']);

        this.addTextSetting("beginProof", "Beginning of a proof");
        this.addTextSetting("endProof", "End of a proof");

        this.addHeading('Search & Link Auto-Completion')
        this.addToggleSetting("insertSpace", "Append whitespace after inserted link");
    }

    addProfileSetting(defaultValue?: string): Setting {
        const profileSetting = this.addDropdownSetting("profile", Object.keys(this.plugin.extraSettings.profiles), "Profile", "A profile defines the displayed name of each environment.", defaultValue);
        new ButtonComponent(profileSetting.controlEl)
            .setButtonText("Manage profiles")
            .onClick(() => {
                new ManageProfileModal(this.plugin, this, profileSetting).open();
            });
        profileSetting.controlEl.classList.add("math-booster-profile-setting");
        return profileSetting;
    }
}


export class ExtraSettingsHelper extends SettingsHelper<ExtraSettings> {
    onload(): void {
        this.settingRefs["foldDefault"] = addFoldOptionSetting(
            this.contentEl, 'Default collapsibility when using the "Insert theorem callout" command', (fold) => {
                this.set("foldDefault", fold);
            }, this.defaultSettings.foldDefault);
        this.addToggleSetting("noteTitleInTheoremLink", "Show the note title at the head of a link to a theorem", "If turned on, a link to \"Theorem 1\" will look like \"Note title > Theorem 1\".");
        this.addToggleSetting("noteTitleInEquationLink", "Show the note title at the head of a link to an equation", "If turned on, a link to \"Eq.(1)\" will look like \"Note title > Eq.(1)\".");
        this.addToggleSetting("excludeExampleCallout", 'Don\'t treat "> [!example]" as a theorem callout', 'If turned on, a callout of the form "> [!example]" will be treated as Obsidian\'s built-in "Example" callout, and you will need to type "> [!exm]" instead to insert a theorem callout of "Example" type.');
        this.addToggleSetting("showTheoremCalloutEditButton", "Show an edit button on a theorem callout");
        this.addToggleSetting("setOnlyTheoremAsMain", "If a note has only one theorem callout, automatically set it as main", 'Regardless of this setting, putting "%% main %%" or "%% main: true %%" in a theorem callout will set it as main one of the note, which means any link to that note will be displayed with the theorem\'s title. Enabling this option implicitly sets a theorem callout as main when it\'s the only one in the note.');
        this.addToggleSetting("setLabelInModal", "Show LaTeX/Pandoc label input form in theorem callout insert/edit modal");
        this.addToggleSetting("enableProof", "Enable proof environment", `For example, you can replace a pair of inline codes \`${DEFAULT_SETTINGS.beginProof}\` & \`${DEFAULT_SETTINGS.endProof}\` with \"${DEFAULT_PROFILES[DEFAULT_SETTINGS.profile]?.body.proof.begin ?? 'Proof.'}\" & \"${DEFAULT_PROFILES[DEFAULT_SETTINGS.profile]?.body.proof.end ?? '◾'}\". You can style it with CSS snippets. See the documentation for the details.`);

        // Suggest

        this.addSliderSetting("suggestNumber", { min: 1, max: 50, step: 1 }, "Number of suggestions", "Specify how many items are suggested at one time. Set it to a smaller value if you have a performance issue when equation suggestions with math rendering on.");
        this.addToggleSetting("renderMathInSuggestion", "Render math in equation suggestions", "Turn this off if you have a performance issue and reducing the number of suggestions doesn't fix it.");
        this.addDropdownSetting("searchMethod", ["Fuzzy", "Simple"], "Search method", "Fuzzy search is more flexible, but simple search is lighter-weight.");
        this.addToggleSetting("searchLabel", "Include theorem callout label for search target");
        this.addSliderSetting("upWeightRecent", { min: 0, max: 0.5, step: 0.01 }, "Up-weight recently opened notes by", "It takes effect only if \"Search only recently opened notes\" is turned off.");
        this.addDropdownSetting("modifierToJump", ['Mod', 'Ctrl', 'Meta', 'Shift', 'Alt'], "Modifier key for jumping to suggestion", "Press Enter and this modifier key to jump to the currently selected suggestion.");
        this.addDropdownSetting("modifierToNoteLink", ['Mod', 'Ctrl', 'Meta', 'Shift', 'Alt'], "Modifier key for insert link to note", "Press Enter and this modifier key to insert a link to the note containing the currently selected item.");
        this.addToggleSetting("showModifierInstruction", "Show modifier key instruction");
        const list = this.settingRefs.modifierToJump.descEl.createEl("ul");
        list.createEl("li", { text: "Mod is Cmd on MacOS and Ctrl on other OS." });
        list.createEl("li", { text: "Meta is Cmd on MacOS and Win key on Windows." });
        this.addDropdownSetting("suggestLeafOption", LEAF_OPTIONS, "Opening option", "Specify how to open the selected suggestion.")

        this.addHeading('Obsidian\'s Built-in Link Auto-Completion (Experimental)')
            .setDesc('Configure how this plugin modifies the appearance of Obsidian\'s built-in link auto-completion (the one that pops up when you type "[["). This feature dives deep into Obsidian\'s internals, so it might break when Obsidian is updated. If you encounter any issue, please report it on GitHub.');
        this.addToggleSetting("showTheoremTitleinBuiltin", "Show theorem title");
        this.addToggleSetting("showTheoremContentinBuiltin", "Show theorem content", "Only effective when \"Show theorem title\" is turned on.");

        this.addHeading('Link Auto-Completion in the Editor')
            .setDesc(`It is recommended to turn off unnecessary auto-completions to improve performance.`);

        this.addTextSetting("autocompleteDvQuery", "Dataview query for editor link auto-completion", "Only LIST queries are supported.");

        this.addSuggestionSettings("Theorem & Equation Suggestions", "both");
        this.addSuggestionSettings("Theorem Suggestions", "theorem");
        this.addSuggestionSettings("Equation Suggestions", "equation");
    }

    /** Add a setting for each search range, with a trigger and a toggle. */
    private addSuggestionSettings(heading: string, type: QueryType) {
        const names: Record<SearchRange, string> = {
            vault: "Entire vault",
            recent: "Recently opened notes",
            active: "Active note",
            dataview: "Dataview query",
        };
        this.addHeading(heading);
        for (const { enable, trigger, range, queryType } of SUGGESTION_TRIGGERS) {
            if (queryType !== type) continue;
            const setting = this.addTextSetting(trigger, names[range]);
            const updateState = (isEnabled: boolean) => setting.controlEl.querySelector("input")!.disabled = !isEnabled;
            setting.addToggle((toggle) => {
                toggle.setValue(this.settings[enable] ?? this.defaultSettings[enable]).onChange((value) => {
                    this.set(enable, value);
                    updateState(value);
                });
            });
            updateState(this.settings[enable] ?? this.defaultSettings[enable]);
        }
    }
}


function addFoldOptionSetting(el: HTMLElement, name: string, onChange: (fold: FoldOption) => any, defaultValue?: FoldOption) {
    return new Setting(el)
        .setName(name)
        .addDropdown((dropdown) => {
            dropdown.addOption('', 'Unfoldable');
            dropdown.addOption('+', 'Foldable & expanded by default');
            dropdown.addOption('-', 'Foldable & folded by default');

            dropdown.setValue(defaultValue ?? DEFAULT_EXTRA_SETTINGS.foldDefault);

            dropdown.onChange((value) => onChange(value as FoldOption))
        });
}

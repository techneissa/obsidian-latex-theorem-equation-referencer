import { App, Component, Modal, PluginSettingTab, Setting } from "obsidian";

import CrossLinksPlugin, { VAULT_ROOT } from "../main";
import { DEFAULT_EXTRA_SETTINGS, DEFAULT_SETTINGS, MathContextSettings, ExtraSettings } from "./settings";
import { ExtraSettingsHelper, MathContextSettingsHelper } from "./helper";
import { ExcludedFileManageModal, LocalContextSettingsSuggestModal } from "settings/modals";


export class MathSettingTab extends PluginSettingTab {
    component: Component;
    /** The settings when this tab was opened, for finding out whether they have been changed. */
    private originalSettings: string | null = null;

    constructor(app: App, public plugin: CrossLinksPlugin) {
        super(app, plugin);
        this.component = new Component();
    }

    addRestoreDefaultsButton() {
        new Setting(this.containerEl)
            .addButton((btn) => {
                btn.setButtonText("Restore defaults").onClick(() => {
                    new RestoreDefaultsModal(this.app, () => {
                        const { profiles, ...defaults } = structuredClone(DEFAULT_EXTRA_SETTINGS);
                        this.plugin.settings[VAULT_ROOT] = structuredClone(DEFAULT_SETTINGS);
                        Object.assign(this.plugin.extraSettings, defaults);
                        // Keep the profiles made by the user
                        this.plugin.extraSettings.profiles = { ...profiles, ...this.plugin.extraSettings.profiles };
                        this.plugin.requestSaveSettings();
                        this.display();
                    }).open();
                });
            });
    }

    display() {
        const { containerEl } = this;
        containerEl.empty();
        // Recreate the component so repeated display() (e.g. Restore defaults)
        // does not accumulate SettingsHelper children.
        this.component.unload();
        this.component = new Component();
        this.component.load();
        
        this.originalSettings ??= this.serializeSettings();

        new Setting(containerEl).setName("Global").setHeading();

        const root = this.app.vault.getRoot();
        const globalHelper = new MathContextSettingsHelper(
            this.containerEl,
            this.plugin.settings[VAULT_ROOT] ?? {},
            DEFAULT_SETTINGS,
            this.plugin,
            root
        );
        this.component.addChild(globalHelper);

        const extraHelper = new ExtraSettingsHelper(
            this.containerEl,
            this.plugin.extraSettings,
            this.plugin.extraSettings,
            this.plugin,
            false, 
            false
        );
        this.component.addChild(extraHelper);

        const heading = extraHelper.addHeading('Equations: General');
        const numberingHeading = this.containerEl.querySelector<HTMLElement>('.equation-heading')!;
        this.containerEl.insertBefore(
            heading.settingEl,
            numberingHeading
        );
        this.containerEl.insertAfter(
            extraHelper.settingRefs.enableProof.settingEl,
            this.containerEl.querySelector('.proof-heading')!
        );
        this.containerEl.insertAfter(
            extraHelper.settingRefs.showTheoremCalloutEditButton.settingEl, 
            globalHelper.settingRefs.profile.settingEl
        );
        this.containerEl.insertAfter(
            extraHelper.settingRefs.excludeExampleCallout.settingEl, 
            globalHelper.settingRefs.profile.settingEl
        );
        this.containerEl.insertBefore(
            extraHelper.settingRefs.foldDefault.settingEl, 
            globalHelper.settingRefs.labelPrefix.settingEl
        );
        this.containerEl.insertBefore(
            extraHelper.settingRefs.setOnlyTheoremAsMain.settingEl, 
            globalHelper.settingRefs.labelPrefix.settingEl
        );
        this.containerEl.insertBefore(
            extraHelper.settingRefs.setLabelInModal.settingEl, 
            globalHelper.settingRefs.labelPrefix.settingEl
        );
        this.containerEl.insertAfter(
            extraHelper.settingRefs.noteTitleInTheoremLink.settingEl, 
            globalHelper.settingRefs.refFormat.settingEl
        );
        this.containerEl.insertAfter(
            extraHelper.settingRefs.noteTitleInEquationLink.settingEl, 
            globalHelper.settingRefs.eqRefSuffix.settingEl
        );

        this.containerEl.insertBefore(
            globalHelper.settingRefs.insertSpace.settingEl,
            extraHelper.settingRefs.searchMethod.settingEl,
        );

        this.addRestoreDefaultsButton();

        new Setting(containerEl).setName("Local").setHeading();
        new Setting(containerEl).setName("Local settings")
            .setDesc("Settings for a single note or folder, which take precedence over the global ones. You can also open them by right-clicking a note or a folder.")
            .addButton((btn) => {
                btn.setButtonText("Search files & folders")
                    .onClick(() => {
                        new LocalContextSettingsSuggestModal(this.app, this.plugin, this).open();
                    });
            });

        new Setting(containerEl)
            .setName("Excluded files")
            .setDesc("You can make your search results more visible by excluding certain files or folders.")
            .addButton((btn) => {
                btn.setButtonText("Manage")
                    .onClick(() => {
                        new ExcludedFileManageModal(this.app, this.plugin).open();
                    });
            });
    }

    hide() {
        super.hide();
        if (this.originalSettings !== null && this.originalSettings !== this.serializeSettings()) this.plugin.applySettings();
        this.originalSettings = null;
        this.component.unload();
    }

    private serializeSettings(): string {
        return JSON.stringify([this.plugin.settings, this.plugin.extraSettings]);
    }
}


class RestoreDefaultsModal extends Modal {
    constructor(app: App, public onConfirm: () => void) {
        super(app);
    }

    onOpen() {
        this.titleEl.setText("Restore Defaults");
        this.contentEl.createEl("p", { text: "All global settings will be reset. Your profiles and local settings will be kept." });
        new Setting(this.contentEl)
            .addButton((btn) => btn.setButtonText("Restore").setWarning().onClick(() => {
                this.close();
                this.onConfirm();
            }))
            .addButton((btn) => btn.setButtonText("Cancel").onClick(() => this.close()));
    }

    onClose() {
        this.contentEl.empty();
    }
}

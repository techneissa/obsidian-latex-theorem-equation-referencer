import { Modal, Setting, Component, MarkdownRenderer, Notice } from "obsidian";

import CrossLinksPlugin from "main";
import { rewriteTheoremCalloutFromV1ToV2 } from "utils/plugin";


export class MigrationModal extends Modal {
    private component = new Component();

    constructor(public plugin: CrossLinksPlugin) {
        super(plugin.app);
    }

    async onOpen() {
        let { contentEl, modalEl, titleEl } = this;
        contentEl.empty();
        this.component.load();

        modalEl.querySelector('.modal-close-button')?.remove();
        titleEl.setText("Convert Theorem Callouts From Version 1");

        const descEl = contentEl.createDiv();
        await MarkdownRenderer.render(
            this.app,
            `
This converts the theorem callouts written with Math Booster version 1 in all notes, from

\`\`\`md
> [!math|{"type":"theorem","number":"auto","title":"Main result","label":"main-result","_index":0}] Theorem 1 (Main result).
\`\`\`

to

\`\`\`md
> [!theorem] Main result
> %% label: main-result %%
\`\`\`

> [!WARNING] 
> **MAKE SURE YOU HAVE A BACKUP OF YOUR VAULT BEFORE CONTINUING. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY DAMAGES OR OTHER LIABILITY ARISING FROM THIS OPERATION.**
`,
            descEl, '', this.component);
        descEl.querySelectorAll('.copy-code-button').forEach(el => el.remove());

        await new Promise<void>((resolve) => {
            new Setting(contentEl)
                .setName('Convert all notes?')
                .addButton((button) => {
                    button.setButtonText('Convert').setWarning().onClick(() => resolve())
                })
                .addButton((button) => {
                    button.setButtonText('Cancel').onClick(() => this.close())
                });
        });

        if (!this.plugin.indexManager.initialized) {
            new Notice('The vault is still being indexed. Try again in a moment.');
            return;
        }

        contentEl.empty();

        let converted = 0;
        const progress = new Setting(contentEl).setName('Converting...');
        await new Promise<void>((resolve) => {
            progress.addProgressBar(async (bar) => {
                const files = this.app.vault.getMarkdownFiles();
                for (const [i, file] of files.entries()) {
                    try {
                        if (await rewriteTheoremCalloutFromV1ToV2(this.plugin, file)) converted++;
                    } catch (error) {
                        console.error(`${this.plugin.manifest.name}: Failed to convert ${file.path}:`, error);
                        new Notice(`Failed to convert ${file.path}.`);
                    }
                    bar.setValue((i + 1) / files.length * 100);
                }
                resolve();
            })
        });
        progress.setName(`Converted ${converted} note${converted === 1 ? '' : 's'}.`);

        new Setting(contentEl)
            .addButton((button) => {
                button.setButtonText('Close')
                    .setCta()
                    .onClick(() => this.close())
            })
    }

    onClose() {
        this.contentEl.empty();
        this.component.unload();
    }
}

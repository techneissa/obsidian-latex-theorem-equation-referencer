import { MarkdownView, Plugin, TFile, TFolder, debounce, loadMathJax } from 'obsidian';
import { StateField, Extension, RangeSet } from '@codemirror/state';

import * as MathLinks from 'obsidian-mathlinks';

import { MathContextSettings, DEFAULT_SETTINGS, ExtraSettings, DEFAULT_EXTRA_SETTINGS, UNION_TYPE_MATH_CONTEXT_SETTING_KEYS, UNION_TYPE_EXTRA_SETTING_KEYS } from 'settings/settings';
import { completeProfiles } from 'settings/profile';
import { MathSettingTab } from "settings/tab";
import { CleverefProvider } from 'cleveref';
import { createTheoremCalloutPostProcessor } from 'theorem-callouts/renderer';
import { createTheoremCalloutNumberingViewPlugin } from 'theorem-callouts/view-plugin';
import { ContextSettingModal, TheoremCalloutModal } from 'settings/modals';
import { createEquationNumberProcessor } from 'equations/reading-view';
import { createEquationNumberPlugin, registerIndexListenerForEditors } from 'equations/live-preview';
import { getMarkdownPreviewViewEl, getMarkdownSourceViewEl } from 'utils/obsidian';
import { getProfile, staticifyEqNumber, insertDisplayMath, insertTheoremCallout, insertProof } from 'utils/plugin';
import { MathIndexManager } from 'index/manager';
import { MigrationModal } from 'notice';
import { LinkAutocomplete } from 'search/editor-suggest';
import { MathSearchModal } from 'search/modal';
import { TheoremCalloutInfo, createTheoremCalloutsField } from 'theorem-callouts/state-field';
import { patchLinkCompletion } from 'patches/link-completion';
import { trackHoveredLink } from 'patches/page-preview';
import { createProofDecoration } from 'proof/live-preview';
import { createProofProcessor } from 'proof/reading-view';


export const VAULT_ROOT = '/';


export default class CrossLinksPlugin extends Plugin {
	settings!: Record<string, Partial<MathContextSettings>>;
	extraSettings!: ExtraSettings;
	excludedFiles!: string[];
	indexManager!: MathIndexManager;
	editorExtensions: Extension[] = [];
	theoremCalloutsField!: StateField<RangeSet<TheoremCalloutInfo>>;
	lastHoverLinktext: string | null = null;
	private linkAutocomplete!: LinkAutocomplete;
	private isUnloaded = false;

	/** Save the settings after the user has stopped changing them for a moment. */
	requestSaveSettings = debounce(() => this.saveSettings(), 1000, true);

	async onload() {
		await this.loadSettings();
		this.addSettingTab(new MathSettingTab(this.app, this));

		this.addChild(this.indexManager = new MathIndexManager(this));
		(window as any)['crossLinksIndex'] = this.indexManager.index;
		this.register(() => delete (window as any)['crossLinksIndex']);

		this.registerCommands();

		// Editor extensions
		this.registerEditorExtension(this.editorExtensions);
		registerIndexListenerForEditors(this);
		this.updateEditorExtensions();

		// Theorem/equation link autocompletion
		this.linkAutocomplete = new LinkAutocomplete(this);
		this.registerEditorSuggest(this.linkAutocomplete);

		// Reading view
		this.registerMarkdownPostProcessor(createTheoremCalloutPostProcessor(this));
		this.registerMarkdownPostProcessor(createEquationNumberProcessor(this));
		this.registerMarkdownPostProcessor(createProofProcessor(this));

		// Add profile's tags as CSS classes
		const updateCssClasses = () => this.app.workspace.getLeavesOfType('markdown').forEach(({ view }) => {
			if (view instanceof MarkdownView) this.setProfileTagAsCSSClass(view);
		});
		this.registerEvent(this.indexManager.on("local-settings-updated", updateCssClasses));
		this.registerEvent(this.indexManager.on("global-settings-updated", updateCssClasses));
		this.registerEvent(this.app.workspace.on("file-open", updateCssClasses));
		this.registerEvent(this.app.workspace.on("layout-change", updateCssClasses));

		trackHoveredLink(this);

		this.registerEvent(
			this.app.workspace.on("file-menu", (menu, file) => {
				if (!(file instanceof TFolder || file instanceof TFile && file.extension === 'md')) return;
				menu.addItem((item) => {
					item.setTitle(`${this.manifest.name}: Open local settings`)
						.setIcon('settings-2')
						.onClick(() => new ContextSettingModal(this.app, this, file).open());
				});
			})
		);

		this.app.workspace.onLayoutReady(() => {
			if (this.isUnloaded) return;
			loadMathJax(); // for showing math in titles and suggestions even if no note with math is open
			this.addMathLinksProvider();
			patchLinkCompletion(this);
			this.indexManager.initialize();
			updateCssClasses();
			this.forceRerender(); // for the notes opened before this plugin was loaded
		});
	}

	onunload() {
		this.isUnloaded = true;
		this.requestSaveSettings.run();
	}

	/** Let the MathLinks plugin display the names of theorems and equations in links. */
	private addMathLinksProvider() {
		if (!this.app.plugins.plugins.mathlinks) return;
		try {
			this.addChild(MathLinks.addProvider(this.app, (mathLinks) => new CleverefProvider(mathLinks, this)));
		} catch (error) {
			console.warn(`${this.manifest.name}: Failed to connect to MathLinks:`, error);
		}
	}

	async loadSettings() {
		try {
			this.settings = { [VAULT_ROOT]: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) };
			this.extraSettings = JSON.parse(JSON.stringify(DEFAULT_EXTRA_SETTINGS));
			this.excludedFiles = [];

			const loadedData = await this.loadData();
			if (!loadedData) return; // installed for the first time

			// Validate loaded data structure
			if (typeof loadedData !== 'object') {
				console.error("Cross-Links: Invalid settings data format, using defaults");
				return;
			}

			const { settings, extraSettings, excludedFiles } = loadedData;
			
			// Load context settings with validation
			if (settings && typeof settings === 'object') {
				for (const path in settings) {
					if (path != VAULT_ROOT) {
						this.settings[path] = {};
					}
					for (const _key in DEFAULT_SETTINGS) {
						const key = _key as keyof MathContextSettings;
						let val = settings[path]?.[key];
						if (val !== undefined) {
							if (key in UNION_TYPE_MATH_CONTEXT_SETTING_KEYS) {
								const allowableValues = UNION_TYPE_MATH_CONTEXT_SETTING_KEYS[key];
								if (!(allowableValues?.includes(val))) {
									// invalid value encountered, substitute the default value instead
									val = DEFAULT_SETTINGS[key];
									console.warn(`Cross-Links: Invalid value for ${key}, using default`);
								}
							}
							if (typeof val == typeof DEFAULT_SETTINGS[key]) {
								// @ts-ignore
								this.settings[path][key] = val;
							}
						}
					}
				}
			}

			// Load extra settings with validation
			if (extraSettings && typeof extraSettings === 'object') {
				for (const _key in DEFAULT_EXTRA_SETTINGS) {
					const key = _key as keyof ExtraSettings;
					let val = extraSettings[key];
					if (val !== undefined) {
						if (key in UNION_TYPE_EXTRA_SETTING_KEYS) {
							const allowableValues = UNION_TYPE_EXTRA_SETTING_KEYS[key];
							if (!(allowableValues?.includes(val))) {
								val = DEFAULT_EXTRA_SETTINGS[key];
								console.warn(`Cross-Links: Invalid value for ${key}, using default`);
							}
						}
						if (typeof val == typeof DEFAULT_EXTRA_SETTINGS[key]) {
							(this.extraSettings[key] as ExtraSettings[keyof ExtraSettings]) = val;
						}
					}
				}
			}

			completeProfiles(this.extraSettings.profiles);

			// Load excluded files
			if (Array.isArray(excludedFiles)) {
				this.excludedFiles = excludedFiles;
			}
		} catch (error) {
			console.error("Cross-Links: Error loading settings, using defaults:", error);
			// Settings already initialized with defaults above
		}
	}

	async saveSettings() {
		try {
			await this.saveData({
				version: this.manifest.version,
				settings: this.settings,
				extraSettings: this.extraSettings,
				excludedFiles: this.excludedFiles,
			});
		} catch (error) {
			console.error("Cross-Links: Error saving settings:", error);
		}
	}

	/** Must be called when the user has changed the global settings. */
	applySettings() {
		this.saveSettings();
		this.linkAutocomplete.updateSettings();
		this.updateEditorExtensions();
		this.indexManager.trigger('global-settings-updated');
		this.forceRerender();
	}

	setProfileTagAsCSSClass(view: MarkdownView) {
		if (!view.file) return;
		const tags = getProfile(this, view.file)?.meta.tags ?? [];
		const classes = [
			...tags.map((tag) => `math-booster-${tag}`), // legacy support
			...tags.map((tag) => `latex-referencer-${tag}`), // legacy support
			...tags.map((tag) => `cross-links-${tag}`),
		];
		for (const el of [getMarkdownSourceViewEl(view), getMarkdownPreviewViewEl(view)]) {
			if (!el) continue;
			for (const cls of Array.from(el.classList)) {
				if (/^(math-booster|latex-referencer|cross-links)-/.test(cls)) el.classList.remove(cls);
			}
			el.classList.add(...classes);
		}
	}

	updateEditorExtensions() {
		this.editorExtensions.length = 0;

		// theorem callouts
		this.editorExtensions.push(this.theoremCalloutsField = createTheoremCalloutsField(this));
		this.editorExtensions.push(createTheoremCalloutNumberingViewPlugin(this));

		// equation numbers
		this.editorExtensions.push(createEquationNumberPlugin(this));

		// proofs
		if (this.extraSettings.enableProof) {
			this.editorExtensions.push(createProofDecoration(this));
		}

		this.app.workspace.updateOptions();
	}

	registerCommands() {
		this.addCommand({
			id: 'insert-display-math',
			name: 'Insert display math',
			editorCallback: insertDisplayMath,
		});

		this.addCommand({
			id: 'insert-theorem-callout',
			name: 'Insert theorem callout',
			editorCheckCallback: (checking, editor, context) => {
				if (!context.file) return false;

				if (!checking) {
					new TheoremCalloutModal(
						this.app, this, context.file,
						(config) => {
							insertTheoremCallout(editor, config);
						},
						"Insert", "Insert Theorem Callout",
					).open();
				}

				return true;
			}
		});

		this.addCommand({
			id: 'search',
			name: 'Search',
			callback: () => {
				new MathSearchModal(this).open();
			}
		})

		this.addCommand({
			id: 'open-local-settings-for-current-note',
			name: 'Open local settings for the current note',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveViewOfType(MarkdownView)?.file;
				if (!file) return false;
				if (!checking) new ContextSettingModal(this.app, this, file).open();
				return true;
			}
		});

		this.addCommand({
			id: 'insert-proof',
			name: 'Insert proof',
			editorCallback: (editor, context) => insertProof(this, editor, context)
		});

		this.addCommand({
			id: 'convert-equation-number-to-tag',
			name: 'Convert equation numbers in the current note to static \\tag{}',
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (file?.extension !== 'md') return false;
				if (!checking) staticifyEqNumber(this, file);
				return true;
			}
		});

		this.addCommand({
			id: 'migrate-from-v1',
			name: 'Migrate from version 1',
			callback: () => {
				new MigrationModal(this).open();
			}
		});
	}

	/** Re-render the reading views of all open notes. */
	forceRerender() {
		for (const { view } of this.app.workspace.getLeavesOfType('markdown')) {
			if (!(view instanceof MarkdownView)) continue;
			const state = view.getEphemeralState();
			view.previewMode.rerender(true);
			view.setEphemeralState(state);
		}
	}
}

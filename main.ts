import { App, Editor, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, WorkspaceLeaf, EventRef, Menu, MenuItem } from 'obsidian';

// Remember to rename these classes and interfaces!

interface LockPinSettings {
	showNotifications: boolean;
	forceMode: boolean;
}

const DEFAULT_SETTINGS: LockPinSettings = {
	showNotifications: true,
	forceMode: false
}

export default class LockPinPlugin extends Plugin {
	settings: LockPinSettings;
	lockedTabs: Set<string> = new Set();
	private originalDetachMethod: any = null;

	async onload() {
		await this.loadSettings();

		// Save original detach method
		this.originalDetachMethod = WorkspaceLeaf.prototype.detach;

		// Override the detach method to prevent closing locked tabs
		this.patchLeafDetach();

		// Add the lock icon to tabs
		this.registerEvent(
			this.app.workspace.on('layout-change', () => {
				this.updateTabIcons();
			})
		);

		// Add command to toggle lock status
		this.addCommand({
			id: 'toggle-tab-lock',
			name: 'Toggle lock status of current tab',
			callback: () => {
				const activeLeaf = this.app.workspace.activeLeaf;
				if (activeLeaf) {
					this.toggleLock(activeLeaf);
				}
			}
		});

		// Add command to toggle force mode
		this.addCommand({
			id: 'toggle-force-mode',
			name: 'Toggle force lock mode',
			callback: () => {
				this.settings.forceMode = !this.settings.forceMode;
				this.saveSettings();
				this.updateTabIcons();
				new Notice(`Force lock mode ${this.settings.forceMode ? 'enabled' : 'disabled'}`);
			}
		});

		// Register event to intercept tab close operations
		// Use click event on tab close buttons for additional safety
		document.addEventListener('click', this.handleTabCloseClick.bind(this), true);

		// Register context menu event for tabs
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				menu.addItem((item) => {
					item.setTitle('Toggle force lock mode')
						.setIcon(this.settings.forceMode ? 'lock' : 'unlock')
						.onClick(() => {
							this.settings.forceMode = !this.settings.forceMode;
							this.saveSettings();
							this.updateTabIcons();
							new Notice(`Force lock mode ${this.settings.forceMode ? 'enabled' : 'disabled'}`);
						});
				});
			})
		);

		// Add settings tab
		this.addSettingTab(new LockPinSettingTab(this.app, this));

		// Initial update
		this.updateTabIcons();
	}

	onunload() {
		// Restore original detach method
		if (this.originalDetachMethod) {
			WorkspaceLeaf.prototype.detach = this.originalDetachMethod;
		}

		// Remove event listener
		document.removeEventListener('click', this.handleTabCloseClick.bind(this), true);
		
		// Clean up
		this.removeTabIcons();
	}

	private patchLeafDetach() {
		const plugin = this;
		
		WorkspaceLeaf.prototype.detach = function() {
			const id = plugin.getLeafId(this);
			if (plugin.lockedTabs.has(id)) {
				if (plugin.settings.showNotifications) {
					new Notice('This tab is locked. Unlock it first to close.');
				}
				return false;
			}
			
			// Call original method if not locked
			return plugin.originalDetachMethod.apply(this);
		};
	}

	private handleTabCloseClick(event: MouseEvent) {
		// Check if the click is on a tab close button
		const target = event.target as Element;
		if (target && (
			target.classList.contains('workspace-tab-header-tab-close') ||
			target.closest('.workspace-tab-header-tab-close')
		)) {
			// Find the tab element
			const tabEl = target.closest('.workspace-tab-header');
			if (tabEl) {
				const leaf = this.getLeafFromTabElement(tabEl);
				if (leaf) {
					const id = this.getLeafId(leaf);
					if (this.lockedTabs.has(id)) {
						// This is a locked tab, prevent closing
						event.stopPropagation();
						event.preventDefault();
						if (this.settings.showNotifications) {
							new Notice('This tab is locked. Unlock it first to close.');
						}
						return false;
					}
				}
			}
		}
		return true;
	}

	private getLeafId(leaf: WorkspaceLeaf): string {
		// Generate a unique ID for a leaf
		const viewType = leaf.view.getViewType();
		const state = leaf.getViewState();
		let id = viewType;
		
		if (state.state?.file) {
			id += `-${state.state.file}`;
		} else if (state.state?.id) {
			id += `-${state.state.id}`;
		}
		
		return id;
	}

	private toggleLock(leaf: WorkspaceLeaf) {
		const id = this.getLeafId(leaf);
		
		if (this.lockedTabs.has(id)) {
			this.lockedTabs.delete(id);
			if (this.settings.showNotifications) {
				new Notice('Tab unlocked');
			}
		} else {
			this.lockedTabs.add(id);
			if (this.settings.showNotifications) {
				new Notice('Tab locked');
			}
		}
		
		this.updateTabIcons();
	}

	// Make this method public so it can be called from settings
	public updateTabIcons() {
		// Remove existing icons first
		this.removeTabIcons();
		
		// Add icons to all tabs
		const tabs = document.querySelectorAll('.workspace-tab-header');
		
		tabs.forEach((tab: Element) => {
			const leaf = this.getLeafFromTabElement(tab);
			if (!leaf) return;
			
			const id = this.getLeafId(leaf);
			const isLocked = this.lockedTabs.has(id);
			
			const lockIcon = document.createElement('span');
			lockIcon.className = `lock-pin-icon ${isLocked ? 'lock-pin-locked' : ''}`;
			
			// Use different icons based on force mode
			if (this.settings.forceMode && isLocked) {
				lockIcon.setAttribute('aria-label', 'Force locked tab');
				lockIcon.innerHTML = '🔐'; // Heavy padlock for force mode
			} else {
				lockIcon.setAttribute('aria-label', isLocked ? 'Unlock tab' : 'Lock tab');
				lockIcon.innerHTML = isLocked ? '🔒' : '🔓';
			}
			
			lockIcon.addEventListener('click', (e: Event) => {
				e.stopPropagation();
				this.toggleLock(leaf);
			});
			
			tab.appendChild(lockIcon);
		});
	}

	private removeTabIcons() {
		// Remove all lock icons
		document.querySelectorAll('.lock-pin-icon').forEach(el => el.remove());
	}

	private getLeafFromTabElement(tabEl: Element): WorkspaceLeaf | null {
		// Try to find the leaf associated with a tab element
		const tabId = tabEl.getAttribute('data-tab-id');
		if (!tabId) return null;
		
		let foundLeaf: WorkspaceLeaf | null = null;
		
		this.app.workspace.iterateAllLeaves((leaf: any) => {
			const leafId = leaf.id;
			if (leafId === tabId) {
				foundLeaf = leaf;
				return true;
			}
		});
		
		return foundLeaf;
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}

class LockPinSettingTab extends PluginSettingTab {
	plugin: LockPinPlugin;

	constructor(app: App, plugin: LockPinPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const containerEl = this.containerEl;

		containerEl.empty();
		containerEl.createEl('h2', {text: 'Lock Pin Settings'});

		new Setting(containerEl)
			.setName('Show notifications')
			.setDesc('Show notifications when locking/unlocking tabs')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showNotifications)
				.onChange(async (value: boolean) => {
					this.plugin.settings.showNotifications = value;
					await this.plugin.saveSettings();
				}));
				
		new Setting(containerEl)
			.setName('Force lock mode')
			.setDesc('Enable stronger locking mechanism with a different icon')
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.forceMode)
				.onChange(async (value: boolean) => {
					this.plugin.settings.forceMode = value;
					await this.plugin.saveSettings();
					this.plugin.updateTabIcons();
				}));
	}
}

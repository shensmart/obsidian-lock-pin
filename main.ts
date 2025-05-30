import { App, Editor, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, WorkspaceLeaf, EventRef, Menu, MenuItem, TFile } from 'obsidian';
import { getTranslation } from './locales';

// Remember to rename these classes and interfaces!

interface LockPinSettings {
	showNotifications: boolean;
	forceMode: boolean;
	language: string;
	showMenuItems: boolean;
	lockedFiles: string[]; // 存储被锁定的文件路径（持久化用数组，运行时用Set）
}

const DEFAULT_SETTINGS: LockPinSettings = {
	showNotifications: true,
	forceMode: false,
	language: navigator.language.startsWith('zh') ? 'zh' : 'en',
	showMenuItems: true,
	lockedFiles: []
}

export default class LockPinPlugin extends Plugin {
	settings: LockPinSettings;
	lockedFileSet: Set<string> = new Set(); // 运行时用Set
	private originalDetachMethod: any = null;
	private isHandlingLeafChange: boolean = false;
	private recentlyCreatedLeafIds: Set<string> = new Set();

	private logDebug(message: string, data?: any) {
		console.log(`[LockPin] ${message}`, data || '');
	}

	async onload() {
		await this.loadSettings();
		this.app.workspace.onLayoutReady(() => {
			const files = this.app.vault.getFiles().map(f => f.path);
			this.lockedFileSet = new Set(this.settings.lockedFiles.filter(path => files.includes(path)));
			if (this.lockedFileSet.size !== this.settings.lockedFiles.length) {
				this.settings.lockedFiles = Array.from(this.lockedFileSet);
				this.saveSettings();
			}
		});
		
		// Save original detach method
		this.originalDetachMethod = WorkspaceLeaf.prototype.detach;

		// 保存原始 openFile 方法
		const originalOpenFile = WorkspaceLeaf.prototype.openFile;
		const plugin = this;
		WorkspaceLeaf.prototype.openFile = async function(file, ...args) {
		    // 新增逻辑：检查目标文件是否已被锁定并存在打开的标签页
		    if (file && plugin.lockedFileSet.has(file.path)) {
		        // 先查找当前分组内的标签页
		        const currentGroup = this.parent;
		        const allLeaves: WorkspaceLeaf[] = [];
		        plugin.app.workspace.iterateAllLeaves(leaf => allLeaves.push(leaf));
		        
		        // 先尝试在当前分组找
		        const targetLeafInCurrentGroup = allLeaves.find(leaf => {
		            const v = leaf.view;
		            const f = v instanceof MarkdownView ? v.file : null;
		            return f && f.path === file.path && leaf.parent === currentGroup;
		        });
		        
		        if (targetLeafInCurrentGroup) {
		            plugin.logDebug('找到当前分组内已打开的标签页，激活', { file: file.path });
		            plugin.app.workspace.setActiveLeaf(targetLeafInCurrentGroup);
		            return targetLeafInCurrentGroup;
		        }
		        
		        // 如果当前分组没有，再查找任意分组
		        const targetLeafInAnyGroup = allLeaves.find(leaf => {
		            const v = leaf.view;
		            const f = v instanceof MarkdownView ? v.file : null;
		            return f && f.path === file.path;
		        });
		        
		        if (targetLeafInAnyGroup) {
		            plugin.logDebug('找到其他分组已打开的标签页，激活', { file: file.path });
		            plugin.app.workspace.setActiveLeaf(targetLeafInAnyGroup);
		            return targetLeafInAnyGroup;
		        }
		    }
		
		    // 原有逻辑：处理当前锁定标签被覆盖的情况
		    const currentFile = this.view instanceof MarkdownView ? this.view.file : null;
		    if (currentFile && plugin.lockedFileSet.has(currentFile.path) && (!file || file.path !== currentFile.path)) {
		        const groupLeaves = plugin.app.workspace.getGroupLeaves(this);
		        const targetLeaf = groupLeaves.find(leaf => {
		            const v = leaf.view;
		            const f = v instanceof MarkdownView ? v.file : null;
		            return f && file && f.path === file.path && plugin.lockedFileSet.has(f.path);
		        });
		        if (targetLeaf) {
		            plugin.logDebug('锁定文件已在当前分组打开，直接激活该标签页', { file: file.path });
		            plugin.app.workspace.setActiveLeaf(targetLeaf);
		            return targetLeaf;
		        }
		        plugin.logDebug('拦截到锁定文件被覆盖，自动新建标签页（不分栏）打开', { locked: currentFile.path, toOpen: file?.path });
		        const newLeaf = plugin.app.workspace.getLeaf('tab');
		        newLeaf.openFile(file);
		        if (plugin.settings.showNotifications) {
		            new Notice(getTranslation('openedInNewTab', plugin.settings.language));
		        }
		        return this;
		    }
		    return originalOpenFile.apply(this, [file, ...args]);
		};

		// Override the detach method to prevent closing locked tabs
		this.patchLeafDetach();

		// Add the lock icon to tabs
		this.registerEvent(
			this.app.workspace.on('layout-change', () => {
				this.updateTabIcons();
			})
		);

		// 监听文件打开事件，防止锁定文件被覆盖
		this.registerEvent(
			this.app.workspace.on('file-open', (file: TFile | null) => {
				if (!file) return;
				const activeLeaf = this.app.workspace.activeLeaf;
				if (!activeLeaf) return;
				const view = activeLeaf.view;
				const currentFile = view instanceof MarkdownView ? view.file : null;
				if (currentFile && this.settings.lockedFiles.includes(currentFile.path) && currentFile.path !== file.path) {
					this.logDebug('锁定文件被激活，点击新文件，自动新建标签页打开', {locked: currentFile.path, toOpen: file.path});
					// 新建标签页打开新文件
					this.app.workspace.createLeafBySplit(activeLeaf).openFile(file);
					// 让原 leaf 继续显示锁定文件，不做切换
					return false;
				}
			})
		);

		// Add command to toggle lock status
		this.addCommand({
			id: 'toggle-tab-lock',
			name: getTranslation('toggleLock', this.settings.language),
			callback: () => {
				const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
				if (activeView) {
					this.toggleLock(activeView.leaf);
				}
			}
		});

		// Add command to toggle force mode
		this.addCommand({
			id: 'toggle-force-mode',
			name: getTranslation('forceLock', this.settings.language),
			callback: () => {
				this.settings.forceMode = !this.settings.forceMode;
				this.saveSettings();
				this.updateTabIcons();
				new Notice(getTranslation(
					this.settings.forceMode ? 'forceLockEnabled' : 'forceLockDisabled',
					this.settings.language
				));
			}
		});

		// Register event to intercept tab close operations
		// Use click event on tab close buttons for additional safety
		document.addEventListener('click', this.handleTabCloseClick.bind(this), true);

		// Register context menu event for tabs
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (this.settings.showMenuItems) {
					menu.addItem((item) => {
						const activeView = this.app.workspace.getActiveViewOfType(MarkdownView);
						const isLocked = activeView ? this.isTabLocked(activeView.leaf) : false;
						item.setTitle(getTranslation(isLocked ? 'unlock' : 'lock', this.settings.language))
							.setIcon(isLocked ? 'unlock' : 'lock')
							.onClick(() => {
								if (activeView) {
									this.toggleLock(activeView.leaf);
								}
							});
					});
				}
			})
		);

		// Add settings tab
		this.addSettingTab(new LockPinSettingTab(this.app, this));

		// Initial update
		this.updateTabIcons();

		// 添加文件打开事件监听
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				if (!leaf) return;
				const leafId = this.getLeafId(leaf);
				const view = leaf.view;
				const file = view instanceof MarkdownView ? view.file : null;
				if (file) {
					this.logDebug('标签页切换', {
						filePath: file.path,
						leafId,
						isLocked: this.isTabLocked(leaf),
						lockedFiles: this.settings.lockedFiles
					});
					if (this.isTabLocked(leaf)) {
						const lockedPath = this.settings.lockedFiles.find(path => path === file.path);
						if (lockedPath && lockedPath !== file.path) {
							this.logDebug('锁定标签页尝试打开不同文件，创建新标签页并阻止循环');
							const newLeaf = this.app.workspace.createLeafBySplit(leaf);
							newLeaf.openFile(file);
							if (this.settings.showNotifications) {
								new Notice(getTranslation('openedInNewTab', this.settings.language));
							}
							return;
						}
					}
				}
			})
		);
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

	private isTabLocked(leaf: WorkspaceLeaf): boolean {
		const view = leaf.view;
		const file = view instanceof MarkdownView ? view.file : null;
		return !!(file && this.lockedFileSet.has(file.path));
	}

	private patchLeafDetach() {
		const plugin = this;
		
		WorkspaceLeaf.prototype.detach = function() {
			const id = plugin.getLeafId(this);
			if (plugin.isTabLocked(this)) {
				if (plugin.settings.showNotifications) {
					new Notice(getTranslation('cannotCloseLocked', plugin.settings.language));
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
					if (this.isTabLocked(leaf)) {
						// This is a locked tab, prevent closing
						event.stopPropagation();
						event.preventDefault();
						if (this.settings.showNotifications) {
							new Notice(getTranslation('cannotCloseLocked', this.settings.language));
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

	private async toggleLock(leaf: WorkspaceLeaf) {
		const view = leaf.view;
		const file = view instanceof MarkdownView ? view.file : null;
		this.logDebug('toggleLock called', {leaf, viewType: view.getViewType(), file, filePath: file?.path});
		if (!file) return;
		const isLocked = this.lockedFileSet.has(file.path);
		if (isLocked) {
			this.lockedFileSet.delete(file.path);
		} else {
			this.lockedFileSet.add(file.path);
		}
		this.settings.lockedFiles = Array.from(this.lockedFileSet);
		if (this.settings.showNotifications) {
			new Notice(getTranslation(isLocked ? 'tabUnlocked' : 'tabLocked', this.settings.language));
		}
		await this.saveSettings();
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
			
			const isLocked = this.isTabLocked(leaf);
			
			const lockIcon = document.createElement('div');
			lockIcon.className = `lock-pin-icon ${isLocked ? 'lock-pin-locked' : ''}`;
			
			// Use different icons based on force mode
			if (this.settings.forceMode && isLocked) {
				lockIcon.setAttribute('aria-label', getTranslation('forceLock', this.settings.language));
				lockIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>';
			} else {
				lockIcon.setAttribute('aria-label', getTranslation(isLocked ? 'unlock' : 'lock', this.settings.language));
				lockIcon.innerHTML = isLocked ? 
					'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path></svg>' :
					'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>';
			}
			
			lockIcon.addEventListener('click', (e: Event) => {
				e.stopPropagation();
				this.toggleLock(leaf);
			});
			
			// Insert the icon before the close button
			const closeButton = tab.querySelector('.workspace-tab-header-tab-close');
			if (closeButton) {
				tab.insertBefore(lockIcon, closeButton);
			} else {
				tab.appendChild(lockIcon);
			}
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
		// 启动时同步lockedFiles到lockedFileSet
		this.lockedFileSet = new Set(this.settings.lockedFiles);
	}

	async saveSettings() {
		// 保存前同步lockedFileSet到lockedFiles
		this.settings.lockedFiles = Array.from(this.lockedFileSet);
		await this.saveData(this.settings);
	}

	private canOpenInLeaf(leaf: WorkspaceLeaf, file: TFile): boolean {
		const id = this.getLeafId(leaf);
		if (!this.isTabLocked(leaf)) {
			return true;
		}
		
		const lockedFilePath = this.settings.lockedFiles.find(path => path === file.path);
		return lockedFilePath === file.path;
	}

	// 新增：获取当前分组所有leaf的方法
	getGroupLeaves(leaf: WorkspaceLeaf): WorkspaceLeaf[] {
		const parent = leaf.parent;
		const groupLeaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves((l: WorkspaceLeaf) => {
			if (l.parent === parent) {
				groupLeaves.push(l);
			}
		});
		return groupLeaves;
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
		const lang = this.plugin.settings.language;

		containerEl.empty();
		containerEl.createEl('h2', {text: getTranslation('settings.title', lang)});

		new Setting(containerEl)
			.setName(getTranslation('settings.language', lang))
			.setDesc(getTranslation('settings.languageDesc', lang))
			.addDropdown(dropdown => dropdown
				.addOption('en', 'English')
				.addOption('zh', '中文')
				.setValue(this.plugin.settings.language)
				.onChange(async (value) => {
					this.plugin.settings.language = value;
					await this.plugin.saveSettings();
					this.display(); // Refresh the settings tab
				}));

		new Setting(containerEl)
			.setName(getTranslation('settings.showMenuItems', lang))
			.setDesc(getTranslation('settings.showMenuItemsDesc', lang))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showMenuItems)
				.onChange(async (value: boolean) => {
					this.plugin.settings.showMenuItems = value;
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName(getTranslation('settings.showNotifications', lang))
			.setDesc(getTranslation('settings.showNotificationsDesc', lang))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.showNotifications)
				.onChange(async (value: boolean) => {
					this.plugin.settings.showNotifications = value;
					await this.plugin.saveSettings();
				}));
				
		new Setting(containerEl)
			.setName(getTranslation('settings.forceLockMode', lang))
			.setDesc(getTranslation('settings.forceLockModeDesc', lang))
			.addToggle(toggle => toggle
				.setValue(this.plugin.settings.forceMode)
				.onChange(async (value: boolean) => {
					this.plugin.settings.forceMode = value;
					await this.plugin.saveSettings();
					this.plugin.updateTabIcons();
				}));
	}
}

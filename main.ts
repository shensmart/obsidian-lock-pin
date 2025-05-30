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
		
		// 界面初始化完成时先加载设置
		this.app.workspace.onLayoutReady(() => {
			// 加载和清理锁定文件
			const files = this.app.vault.getFiles().map(f => f.path);
			this.logDebug('系统文件为', files);
			this.lockedFileSet = new Set(this.settings.lockedFiles.filter(path => files.includes(path)));
			if (this.lockedFileSet.size !== this.settings.lockedFiles.length) {
				this.settings.lockedFiles = Array.from(this.lockedFileSet);
				this.saveSettings();
			}
			
			// 立即进行一次扫描
			this.scanAllOpenLeaves();
			
			// 延迟 2 秒再次扫描，确保所有标签页都加载完毕
			setTimeout(() => {
				this.logDebug('延迟扫描标签页');
				this.scanAllOpenLeaves();
				
				// 再延迟 3 秒进行最后一次扫描
				setTimeout(() => {
					this.logDebug('最终扫描标签页');
					this.scanAllOpenLeaves();
				}, 3000);
			}, 2000);
		});
		
		// Save original detach method
		this.originalDetachMethod = WorkspaceLeaf.prototype.detach;

		// 保存原始 openFile 方法
		const originalOpenFile = WorkspaceLeaf.prototype.openFile;
		const plugin = this;
		WorkspaceLeaf.prototype.openFile = async function(file, ...args) {
		    if (!file) {
		        return originalOpenFile.apply(this, [file, ...args]);
		    }
		    
		    // 增加短延迟，确保标签页完全加载
		    await new Promise(resolve => setTimeout(resolve, 10));
		    
		    plugin.logDebug('拦截到openFile调用', { 
		        filePath: file.path, 
		        isLocked: plugin.lockedFileSet.has(file.path),
		        currentLeafPath: plugin.getLeafId(this)
		    });
		    
		    // 1. 如果是锁定文件，先查找已打开的标签页
		    if (plugin.lockedFileSet.has(file.path)) {
		        const currentGroup = this.parent;
		        const allLeaves: WorkspaceLeaf[] = [];
		        
		        // 收集所有标签页
		        plugin.app.workspace.iterateAllLeaves(leaf => {
		            if (leaf.view instanceof MarkdownView && leaf.view.file) {
		                allLeaves.push(leaf);
		            }
		        });
		        
		        plugin.logDebug('查找到的所有MarkdownView标签页', { 
		            count: allLeaves.length,
		            allFilePaths: allLeaves.map(l => (l.view instanceof MarkdownView) ? l.view.file?.path : null)
		        });
		        
		        // 先找当前分组内的匹配标签页
		        const sameGroupLeaves = allLeaves.filter(leaf => leaf.parent === currentGroup);
		        const targetInSameGroup = sameGroupLeaves.find(leaf => {
		            const view = leaf.view;
		            if (!(view instanceof MarkdownView) || !view.file) return false;
		            return view.file.path === file.path;
		        });
		        
		        if (targetInSameGroup) {
		            plugin.logDebug('找到当前分组内已打开的标签页，激活', { 
		                file: file.path, 
		                leafPath: plugin.getLeafId(targetInSameGroup)
		            });
		            plugin.app.workspace.setActiveLeaf(targetInSameGroup, { focus: true });
		            return targetInSameGroup;
		        }
		        
		        // 再找其他分组的匹配标签页
		        const targetInOtherGroups = allLeaves.find(leaf => {
		            if (leaf.parent === currentGroup) return false; // 跳过当前分组
		            const view = leaf.view;
		            if (!(view instanceof MarkdownView) || !view.file) return false;
		            return view.file.path === file.path;
		        });
		        
		        if (targetInOtherGroups) {
		            plugin.logDebug('找到其他分组已打开的标签页，激活', { 
		                file: file.path, 
		                leafPath: plugin.getLeafId(targetInOtherGroups)
		            });
		            plugin.app.workspace.setActiveLeaf(targetInOtherGroups, { focus: true });
		            return targetInOtherGroups;
		        }
		        
		        // 如果是锁定文件但没找到已打开标签页，正常新建打开
		        plugin.logDebug('未找到已打开的锁定文件，正常打开', { file: file.path });
		    }
		    
		    // 2. 如果当前标签页是锁定的，且尝试打开不同文件，则新建标签页
		    const currentFile = this.view instanceof MarkdownView ? this.view.file : null;
		    if (currentFile && plugin.lockedFileSet.has(currentFile.path) && file.path !== currentFile.path) {
		        plugin.logDebug('拦截到锁定文件被覆盖，自动新建标签页（不分栏）打开', { 
		            locked: currentFile.path, 
		            toOpen: file.path 
		        });
		        const newLeaf = plugin.app.workspace.getLeaf('tab');
		        await newLeaf.openFile(file, ...args);
		        if (plugin.settings.showNotifications) {
		            new Notice(getTranslation('openedInNewTab', plugin.settings.language));
		        }
		        return this;
		    }
		    
		    // 3. 其他情况，调用原始方法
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

	// 新增方法：扫描所有已打开标签页并记录日志
	private scanAllOpenLeaves() {
		const allLeaves: WorkspaceLeaf[] = [];
		this.app.workspace.iterateAllLeaves(leaf => {
			if (leaf.view instanceof MarkdownView && leaf.view.file) {
				allLeaves.push(leaf);
			}
		});
		
		const lockedOpenLeaves = allLeaves.filter(leaf => {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || !view.file) return false;
			return this.lockedFileSet.has(view.file.path);
		});
		
		// 检查并记录锁定文件是否都能找到对应的标签页
		const missingLockedFiles = [];
		for (const lockedPath of this.lockedFileSet) {
			const found = allLeaves.some(leaf => {
				const view = leaf.view as MarkdownView;
				return view.file?.path === lockedPath;
			});
			if (!found) {
				missingLockedFiles.push(lockedPath);
			}
		}
		
		this.logDebug('扫描到的标签页', {
			totalMarkdownLeaves: allLeaves.length,
			lockedLeaves: lockedOpenLeaves.length,
			lockedFiles: this.settings.lockedFiles.length,
			allFilePaths: allLeaves.map(l => {
				const view = l.view as MarkdownView;
				return view.file?.path;
			}),
			lockedFilePaths: lockedOpenLeaves.map(l => {
				const view = l.view as MarkdownView;
				return view.file?.path;
			}),
			missingLockedFiles: missingLockedFiles
		});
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

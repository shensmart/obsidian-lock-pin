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
	lockedLeafMap: Map<string, WorkspaceLeaf> = new Map(); // 跟踪锁定文件对应的标签页
	private originalDetachMethod: any = null;
	private isHandlingLeafChange: boolean = false;
	private recentlyCreatedLeafIds: Set<string> = new Set();

	async onload() {
		await this.loadSettings();
		
		// 界面初始化完成时先加载设置
		this.app.workspace.onLayoutReady(() => {
			// 加载和清理锁定文件
			const files = this.app.vault.getFiles().map(f => f.path);
			this.lockedFileSet = new Set(this.settings.lockedFiles.filter(path => files.includes(path)));
			if (this.lockedFileSet.size !== this.settings.lockedFiles.length) {
				this.settings.lockedFiles = Array.from(this.lockedFileSet);
				this.saveSettings();
			}
			
			// 立即进行一次扫描
			this.scanAllOpenLeaves();
			
			// 多次延迟扫描，确保所有标签页都加载完毕
			setTimeout(() => {
				this.scanAllOpenLeaves();
				
				setTimeout(() => {
					this.scanAllOpenLeaves();
					
					setTimeout(() => {
						this.scanAllOpenLeaves();
						
						setTimeout(() => {
							this.scanAllOpenLeaves();
							
							// 最后一次扫描后，打开丢失的锁定文件
							setTimeout(() => {
								this.openMissingLockedFiles();
							}, 1000);
						}, 1000);
					}, 1000);
				}, 500);
			}, 500);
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
		    
		    // 1. 如果是锁定文件，优先检查 lockedLeafMap
		    if (plugin.lockedFileSet.has(file.path)) {
		        const trackedLeaf = plugin.lockedLeafMap.get(file.path);
		        if (trackedLeaf && trackedLeaf.view && plugin.isLeafValid(trackedLeaf)) {
		            plugin.app.workspace.setActiveLeaf(trackedLeaf, { focus: true });
		            return trackedLeaf;
		        }
		        
		        // 如果 lockedLeafMap 中没有或无效，再查找所有标签页
		        const currentGroup = this.parent;
		        const allLeaves: WorkspaceLeaf[] = [];
		        
		        // 收集所有标签页
		        plugin.app.workspace.iterateAllLeaves(leaf => {
		            if (leaf.view instanceof MarkdownView && leaf.view.file) {
		                allLeaves.push(leaf);
		            }
		        });
		        
		        // 先找当前分组内的匹配标签页
		        const sameGroupLeaves = allLeaves.filter(leaf => leaf.parent === currentGroup);
		        const targetInSameGroup = sameGroupLeaves.find(leaf => {
		            const view = leaf.view;
		            if (!(view instanceof MarkdownView) || !view.file) return false;
		            return view.file.path === file.path;
		        });
		        
		        if (targetInSameGroup) {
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
		            plugin.app.workspace.setActiveLeaf(targetInOtherGroups, { focus: true });
		            return targetInOtherGroups;
		        }
		    }
		    
		    // 2. 如果当前标签页是锁定的，且尝试打开不同文件，则新建标签页
		    const currentFile = this.view instanceof MarkdownView ? this.view.file : null;
		    if (currentFile && plugin.lockedFileSet.has(currentFile.path) && file.path !== currentFile.path) {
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
				
				// 更新锁定标签页映射
				if (this.lockedFileSet.has(file.path)) {
					this.lockedLeafMap.set(file.path, activeLeaf);
				}
				
				const view = activeLeaf.view;
				const currentFile = view instanceof MarkdownView ? view.file : null;
				if (currentFile && this.settings.lockedFiles.includes(currentFile.path) && currentFile.path !== file.path) {
					// 新建标签页打开新文件
					this.app.workspace.createLeafBySplit(activeLeaf).openFile(file);
					// 让原 leaf 继续显示锁定文件，不做切换
					return false;
				}
			})
		);

		// 注册文件打开监听器，主动跟踪锁定文件的标签页
		this.registerEvent(
			this.app.workspace.on('file-open', (file: TFile | null) => {
				if (!file) return;
				
				// 检查当前活跃的标签页
				const activeLeaf = this.app.workspace.activeLeaf;
				if (!activeLeaf || !(activeLeaf.view instanceof MarkdownView)) return;
				
				const filePath = file.path;
				
				// 如果是锁定文件，记录其标签页
				if (this.lockedFileSet.has(filePath)) {
					this.lockedLeafMap.set(filePath, activeLeaf);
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
				const view = leaf.view;
				const file = view instanceof MarkdownView ? view.file : null;
				if (file) {
					if (this.isTabLocked(leaf)) {
						const lockedPath = this.settings.lockedFiles.find(path => path === file.path);
						if (lockedPath && lockedPath !== file.path) {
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
		this.lockedLeafMap.clear();
	}

	private isTabLocked(leaf: WorkspaceLeaf): boolean {
		// 先尝试从 MarkdownView 获取文件路径
		if (leaf.view instanceof MarkdownView) {
			const file = leaf.view.file;
			if (file && this.lockedFileSet.has(file.path)) {
				return true;
			}
		}
		
		// 如果不是 MarkdownView 或没有找到文件，尝试从视图状态获取
		try {
			const state = leaf.getViewState();
			if (state && state.state && typeof state.state.file === 'string') {
				const filePath = state.state.file;
				if (this.lockedFileSet.has(filePath)) {
					return true;
				}
			}
		} catch (e) {
			// 忽略错误
		}
		
		return false;
	}

	private patchLeafDetach() {
		const plugin = this;
		
		WorkspaceLeaf.prototype.detach = function() {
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
		if (!file) return;
		const isLocked = this.lockedFileSet.has(file.path);
		if (isLocked) {
			this.lockedFileSet.delete(file.path);
			this.lockedLeafMap.delete(file.path);
		} else {
			this.lockedFileSet.add(file.path);
			this.lockedLeafMap.set(file.path, leaf);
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
			
			// 只有锁定的标签页才添加图标
			if (isLocked) {
				const lockIcon = document.createElement('div');
				lockIcon.className = 'lock-pin-icon lock-pin-locked';
				
				// Use different icons based on force mode
				if (this.settings.forceMode) {
					lockIcon.setAttribute('aria-label', getTranslation('forceLock', this.settings.language));
					lockIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>';
				} else {
					lockIcon.setAttribute('aria-label', getTranslation('unlock', this.settings.language));
					lockIcon.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect><path d="M7 11V7a5 5 0 0 1 9.9-1"></path></svg>';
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
		
		// 清理锁定文件映射
		this.lockedLeafMap.clear();
	}

	async saveSettings() {
		// 保存前同步lockedFileSet到lockedFiles
		this.settings.lockedFiles = Array.from(this.lockedFileSet);
		await this.saveData(this.settings);
	}

	private canOpenInLeaf(leaf: WorkspaceLeaf, file: TFile): boolean {
		if (!this.isTabLocked(leaf)) {
			return true;
		}
		
		const lockedFilePath = this.settings.lockedFiles.find(path => path === file.path);
		return lockedFilePath === file.path;
	}

	// 获取当前分组所有leaf的方法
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

	// 新增：判断标签页是否有效
	private isLeafValid(leaf: WorkspaceLeaf): boolean {
		try {
			// 检查是否能访问基本属性，如果抛出异常说明标签页无效
			if (!leaf || !leaf.view) return false;
			const viewType = leaf.view.getViewType();
			return viewType === 'markdown'; // 只考虑 Markdown 视图
		} catch (e) {
			return false;
		}
	}

	// 修改扫描方法，更全面地检查所有类型的视图
	private scanAllOpenLeaves() {
		const allLeaves: WorkspaceLeaf[] = [];
		
		// 更全面地收集所有标签页
		this.app.workspace.iterateAllLeaves(leaf => {
			// 先检查是否有view
			if (!leaf.view) return;
			
			// 尝试获取文件路径，不管是什么类型的视图
			let filePath: string | null = null;
			
			try {
				// 如果是MarkdownView
				if (leaf.view.getViewType() === 'markdown') {
					const markdownView = leaf.view as any;
					if (markdownView.file) {
						filePath = markdownView.file.path;
					}
				}
				
				// 如果是其他类型的视图，尝试从状态中获取文件路径
				if (!filePath) {
					const state = leaf.getViewState();
					if (state && state.state && typeof state.state.file === 'string') {
						filePath = state.state.file;
					}
				}
				
				// 如果找到了文件路径，添加到列表
				if (filePath) {
					allLeaves.push(leaf);
				}
			} catch (e) {
				// 忽略错误，继续检查其他标签页
			}
		});
		
		// 记录锁定标签页
		const lockedOpenLeaves = allLeaves.filter(leaf => {
			let filePath = null;
			try {
				// 尝试从MarkdownView获取文件路径
				if (leaf.view.getViewType() === 'markdown') {
					const markdownView = leaf.view as any;
					if (markdownView.file) {
						filePath = markdownView.file.path;
					}
				}
				
				// 如果没有，尝试从状态中获取
				if (!filePath) {
					const state = leaf.getViewState();
					if (state && state.state && typeof state.state.file === 'string') {
						filePath = state.state.file;
					}
				}
				
				return filePath && this.lockedFileSet.has(filePath);
			} catch (e) {
				return false;
			}
		});
		
		// 更新 lockedLeafMap
		for (const leaf of lockedOpenLeaves) {
			let filePath = null;
			try {
				// 尝试从MarkdownView获取文件路径
				if (leaf.view.getViewType() === 'markdown') {
					const markdownView = leaf.view as any;
					if (markdownView.file) {
						filePath = markdownView.file.path;
					}
				}
				
				// 如果没有，尝试从状态中获取
				if (!filePath) {
					const state = leaf.getViewState();
					if (state && state.state && typeof state.state.file === 'string') {
						filePath = state.state.file;
					}
				}
				
				if (filePath) {
					this.lockedLeafMap.set(filePath, leaf);
				}
			} catch (e) {
				// 忽略错误
			}
		}
	}

	// 修改打开丢失锁定文件的方法
	private async openMissingLockedFiles() {
		// 收集所有已打开的锁定文件路径
		const openedLockedFiles = new Set<string>();
		
		// 更全面地检查所有标签页
		this.app.workspace.iterateAllLeaves(leaf => {
			if (!leaf.view) return;
			
			let filePath: string | null = null;
			try {
				// 尝试从MarkdownView获取文件路径
				if (leaf.view.getViewType() === 'markdown') {
					const markdownView = leaf.view as any;
					if (markdownView.file) {
						filePath = markdownView.file.path;
					}
				}
				
				// 如果没有，尝试从状态中获取
				if (!filePath) {
					const state = leaf.getViewState();
					if (state && state.state && typeof state.state.file === 'string') {
						filePath = state.state.file;
					}
				}
				
				if (filePath && this.lockedFileSet.has(filePath)) {
					openedLockedFiles.add(filePath);
					// 确保已打开的锁定文件被记录
					this.lockedLeafMap.set(filePath, leaf);
				}
			} catch (e) {
				// 忽略错误
			}
		});
		
		// 找出丢失的锁定文件
		const missingLockedFiles: string[] = [];
		for (const filePath of this.lockedFileSet) {
			if (!openedLockedFiles.has(filePath)) {
				missingLockedFiles.push(filePath);
			}
		}
		
		if (missingLockedFiles.length > 0) {
			// 打开丢失的锁定文件
			for (const filePath of missingLockedFiles) {
				try {
					const file = this.app.vault.getAbstractFileByPath(filePath);
					if (file && file instanceof TFile) {
						// 使用 getLeaf('tab') 在新标签页中打开文件
						const leaf = this.app.workspace.getLeaf('tab');
						await leaf.openFile(file);
						
						// 确保新打开的文件被记录
						this.lockedLeafMap.set(filePath, leaf);
						
						// 添加短暂延迟，确保文件加载完成
						await new Promise(resolve => setTimeout(resolve, 100));
					}
				} catch (error) {
					// 忽略错误
				}
			}
			
			// 最后再次扫描，确保所有文件都已打开
			setTimeout(() => {
				this.scanAllOpenLeaves();
			}, 500);
		}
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

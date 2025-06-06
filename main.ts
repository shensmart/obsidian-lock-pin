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
		this.app.workspace.onLayoutReady(async () => {
			// 加载和清理锁定文件
			const files = this.app.vault.getFiles().map(f => f.path);
			this.lockedFileSet = new Set(this.settings.lockedFiles.filter(path => files.includes(path)));
			if (this.lockedFileSet.size !== this.settings.lockedFiles.length) {
				this.settings.lockedFiles = Array.from(this.lockedFileSet);
				this.saveSettings();
			}
			
			// 等待一段时间确保所有标签页都加载完毕
			await new Promise(resolve => setTimeout(resolve, 1000));
			
			// 进行一次完整扫描
			await this.scanAllOpenLeaves();
			
			// 再次等待并扫描
			await new Promise(resolve => setTimeout(resolve, 1000));
			await this.scanAllOpenLeaves();
			
			// 最后打开丢失的锁定文件
			await this.openMissingLockedFiles();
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
		            if (leaf.view) {
		                allLeaves.push(leaf);
		            }
		        });
		        
		        // 先找当前分组内的匹配标签页
		        const sameGroupLeaves = allLeaves.filter(leaf => leaf.parent === currentGroup);
		        const targetInSameGroup = sameGroupLeaves.find(leaf => {
		            const view = leaf.view;
		            if (!view) return false;
		            
		            // 尝试获取文件路径
		            let filePath = plugin.getLeafFilePath(leaf);
		            return filePath === file.path;
		        });
		        
		        if (targetInSameGroup) {
		            plugin.app.workspace.setActiveLeaf(targetInSameGroup, { focus: true });
		            return targetInSameGroup;
		        }
		        
		        // 再找其他分组的匹配标签页
		        const targetInOtherGroups = allLeaves.find(leaf => {
		            if (leaf.parent === currentGroup) return false; // 跳过当前分组
		            
		            // 尝试获取文件路径
		            let filePath = plugin.getLeafFilePath(leaf);
		            return filePath === file.path;
		        });
		        
		        if (targetInOtherGroups) {
		            plugin.app.workspace.setActiveLeaf(targetInOtherGroups, { focus: true });
		            return targetInOtherGroups;
		        }
		    }
		    
		    // 2. 如果当前标签页是锁定的，且尝试打开不同文件，则新建标签页
		    const currentFilePath = plugin.getLeafFilePath(this);
		    if (currentFilePath && plugin.lockedFileSet.has(currentFilePath) && file.path !== currentFilePath) {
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
				
				const currentFilePath = this.getLeafFilePath(activeLeaf);
				if (currentFilePath && this.settings.lockedFiles.includes(currentFilePath) && currentFilePath !== file.path) {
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
				if (!activeLeaf || !activeLeaf.view) return;
				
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
				const activeLeaf = this.app.workspace.activeLeaf;
				if (activeLeaf) {
					this.toggleLock(activeLeaf);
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
				const filePath = this.getLeafFilePath(leaf);
				
				if (filePath && this.isTabLocked(leaf)) {
					const lockedPath = this.settings.lockedFiles.find(path => path === filePath);
					if (lockedPath && lockedPath !== filePath) {
						const newLeaf = this.app.workspace.createLeafBySplit(leaf);
						newLeaf.openFile(this.app.vault.getAbstractFileByPath(filePath) as TFile);
						if (this.settings.showNotifications) {
							new Notice(getTranslation('openedInNewTab', this.settings.language));
						}
						return;
					}
				}
			})
		);

		// 注册MutationObserver监听tab容器变化，兼容kanban等插件激活时DOM重绘
		setTimeout(() => {
			const tabContainer = document.querySelector('.workspace-tab-header-container');
			if (tabContainer) {
				const observer = new MutationObserver(() => {
					console.log('[LockPin插件] MutationObserver触发，刷新锁定图标');
					this.updateTabIcons();
				});
				observer.observe(tabContainer, { childList: true, subtree: true });
				this.register(() => observer.disconnect());
				console.log('[LockPin插件] 已注册MutationObserver监听tab结构变化');
			}
		}, 1000);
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
		// 获取文件路径
		const filePath = this.getLeafFilePath(leaf);
		return !!(filePath && this.lockedFileSet.has(filePath));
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
		const filePath = this.getLeafFilePath(leaf);
		
		if (!filePath) {
			if (this.settings.showNotifications) {
				new Notice('无法锁定此标签页：找不到文件路径');
			}
			return;
		}
		
		const isLocked = this.lockedFileSet.has(filePath);
		if (isLocked) {
			this.lockedFileSet.delete(filePath);
			this.lockedLeafMap.delete(filePath);
		} else {
			this.lockedFileSet.add(filePath);
			this.lockedLeafMap.set(filePath, leaf);
		}
		
		this.settings.lockedFiles = Array.from(this.lockedFileSet);
		if (this.settings.showNotifications) {
			new Notice(getTranslation(isLocked ? 'tabUnlocked' : 'tabLocked', this.settings.language));
		}
		await this.saveSettings();
		this.updateTabIcons();
	}

	// 完全参考iconize插件Toggle Icon in Tabs方式，精准插入锁定图标到tab，并增加详细日志和kanban兼容
	public updateTabIcons() {
		console.log('[LockPin插件] updateTabIcons调用，当前lockedFileSet:', Array.from(this.lockedFileSet));
		// 先恢复所有关闭按钮的显示，防止解锁后X不出现
		document.querySelectorAll('.workspace-tab-header-inner-close-button').forEach(el => {
			el.classList.remove('hidden');
			el.classList.add('visible');
		});
		document.querySelectorAll('.lock-pin-icon').forEach(el => el.remove());

		document.querySelectorAll('.workspace-tab-header-inner').forEach((tabInner, idx) => {
			console.log(`[LockPin插件] 检查tab-inner[${idx}]`, tabInner);
			const tabHeader = tabInner.closest('.workspace-tab-header');
			console.log(`[LockPin插件] tabHeader:`, tabHeader);
			if (!tabHeader) return;
			const leaf = this.getLeafFromTabElement(tabHeader);
			console.log(`[LockPin插件] leaf:`, leaf);
			if (!leaf) return;
			const filePath = this.getLeafFilePath(leaf);
			console.log(`[LockPin插件] filePath:`, filePath);

			if (filePath && this.lockedFileSet.has(filePath)) {
				// 锁定时隐藏关闭按钮
				const closeBtn = tabInner.querySelector('.workspace-tab-header-inner-close-button');
				if (closeBtn) {
					closeBtn.classList.remove('visible');
					closeBtn.classList.add('hidden');
				}

				// 找到或创建statusContainer
				let statusContainer = tabInner.querySelector('.workspace-tab-header-status-container');
				if (!statusContainer) {
					console.log('[LockPin插件] 未找到statusContainer，自动创建', tabInner);
					statusContainer = document.createElement('div');
					statusContainer.className = 'workspace-tab-header-status-container';
					const closeBtn2 = tabInner.querySelector('.workspace-tab-header-inner-close-button');
					if (closeBtn2) {
						tabInner.insertBefore(statusContainer, closeBtn2);
					} else {
						tabInner.appendChild(statusContainer);
					}
				}
				console.log(`[LockPin插件] statusContainer:`, statusContainer);
				statusContainer.querySelectorAll('.lock-pin-icon').forEach(e => e.remove());

				// 创建锁定图标，class和SVG大小与原生一致
				const lockIcon = document.createElement('div');
				lockIcon.className = 'workspace-tab-header-status-icon mod-pinned lock-pin-icon';
				lockIcon.setAttribute('aria-label', this.settings.forceMode ? '强制锁定' : '已锁定');
				lockIcon.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="svg-icon lucide-lock"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
				lockIcon.onclick = (e) => {
					e.stopPropagation();
					this.toggleLock(leaf);
				};
				statusContainer.appendChild(lockIcon);
				console.log('[LockPin插件] 已为锁定文件插入锁图标', filePath);
			}
		});
	}

	private removeTabIcons() {
		// Remove all lock icons
		document.querySelectorAll('.lock-pin-icon').forEach(el => el.remove());
	}

	// 通过aria-label和leaf的文件名/标题做匹配，兼容新版Obsidian tab结构
	private getLeafFromTabElement(tabEl: Element): WorkspaceLeaf | null {
		const tabLabel = tabEl.getAttribute('aria-label');
		const tabType = tabEl.getAttribute('data-type');
		if (!tabLabel) return null;

		// 记录已找到的标签页，避免重复
		const foundLeaves = new Set<string>();
		let foundLeaf: WorkspaceLeaf | null = null;

		this.app.workspace.iterateAllLeaves((leaf: any) => {
			if (!leaf.view) return;

			// 获取文件路径
			const filePath = this.getLeafFilePath(leaf);
			if (!filePath) return;

			// 如果这个文件路径已经找到过，跳过
			if (foundLeaves.has(filePath)) return;

			// markdown文件
			if (leaf.view.getViewType() === 'markdown' && leaf.view.file) {
				if (leaf.view.file.basename === tabLabel || leaf.view.file.name === tabLabel) {
					foundLeaf = leaf;
					foundLeaves.add(filePath);
					return true;
				}
			}
			// kanban等类型可扩展
			else if (leaf.view.getViewType() === 'kanban' && leaf.view.title) {
				if (leaf.view.title === tabLabel) {
					foundLeaf = leaf;
					foundLeaves.add(filePath);
					return true;
				}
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

	// 判断标签页是否有效
	private isLeafValid(leaf: WorkspaceLeaf): boolean {
		try {
			// 检查是否能访问基本属性，如果抛出异常说明标签页无效
			if (!leaf || !leaf.view) return false;
			const viewType = leaf.view.getViewType();
			return viewType === 'markdown' || viewType === 'kanban'; // 支持Markdown和Kanban视图
		} catch (e) {
			return false;
		}
	}

	// 修改扫描方法，更全面地检查所有类型的视图
	private async scanAllOpenLeaves() {
		const allLeaves: WorkspaceLeaf[] = [];
		
		// 更全面地收集所有标签页
		this.app.workspace.iterateAllLeaves(leaf => {
			// 先检查是否有view
			if (!leaf.view) return;
			
			// 尝试获取文件路径，不管是什么类型的视图
			let filePath: string | null = null;
			
			try {
				filePath = this.getLeafFilePath(leaf);
				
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
			let filePath = this.getLeafFilePath(leaf);
			return filePath && this.lockedFileSet.has(filePath);
		});
		
		// 更新 lockedLeafMap
		for (const leaf of lockedOpenLeaves) {
			let filePath = this.getLeafFilePath(leaf);
			if (filePath) {
				this.lockedLeafMap.set(filePath, leaf);
			}
		}
		
		// 返回已打开的锁定文件路径集合
		return new Set(lockedOpenLeaves.map(leaf => this.getLeafFilePath(leaf)).filter(Boolean) as string[]);
	}

	// 修改打开丢失锁定文件的方法
	private async openMissingLockedFiles() {
		// 收集所有已打开的锁定文件路径
		const openedLockedFiles = await this.scanAllOpenLeaves();
		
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
						
						// 添加较长的延迟，确保文件完全加载
						await new Promise(resolve => setTimeout(resolve, 500));
					}
				} catch (error) {
					console.error('[LockPin插件] 打开文件失败:', error);
				}
			}
			
			// 最后再次扫描，确保所有文件都已打开
			await new Promise(resolve => setTimeout(resolve, 1000));
			await this.scanAllOpenLeaves();
		}
	}
	
	// 获取标签页的文件路径（支持不同类型的视图）
	private getLeafFilePath(leaf: WorkspaceLeaf): string | null {
		if (!leaf || !leaf.view) return null;
		
		const viewType = leaf.view.getViewType();
		let filePath: string | null = null;
		
		// 先尝试从 MarkdownView 获取文件路径
		if (viewType === 'markdown') {
			const view = leaf.view as any;
			if (view.file) {
				filePath = view.file.path;
			}
		}
		// 检查是否是 Kanban 视图
		else if (viewType === 'kanban') {
			try {
				// 尝试从 Kanban 视图获取文件路径
				const state = leaf.getViewState();
				
				if (state && state.state) {
					const stateObj = state.state as any;
					// 尝试不同的属性获取文件路径
					if (typeof stateObj.file === 'string') {
						filePath = stateObj.file;
					} else if (stateObj.path && typeof stateObj.path === 'string') {
						filePath = stateObj.path;
					} else if (stateObj.filePath && typeof stateObj.filePath === 'string') {
						filePath = stateObj.filePath;
					} else if (stateObj.data && typeof stateObj.data === 'object') {
						const dataObj = stateObj.data as any;
						if (dataObj.file && typeof dataObj.file === 'string') {
							filePath = dataObj.file;
						}
					}
				}
			} catch (e) {
				// 忽略错误
			}
		}
		// 其他类型的视图，尝试从状态中获取
		else {
			try {
				const state = leaf.getViewState();
				if (state && state.state && typeof state.state.file === 'string') {
					filePath = state.state.file;
				}
			} catch (e) {
				// 忽略错误
			}
		}
		
		return filePath;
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

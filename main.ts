import { App, Editor, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, WorkspaceLeaf, EventRef, Menu, MenuItem, TFile } from 'obsidian';
import { getTranslation } from './locales';

// Remember to rename these classes and interfaces!

// 定义锁定文件信息接口
interface LockedFileInfo {
	path: string;        // 文件路径，作为唯一标识符
	viewType?: string;   // 视图类型（可选）
	lastLeafId?: string; // 上次打开的标签页ID（可选）
}

// 修改LockPinSettings接口，支持新旧格式
interface LockPinSettings {
	showNotifications: boolean;
	forceMode: boolean;
	language: string;
	showMenuItems: boolean;
	lockedFiles: (string | LockedFileInfo)[]; // 支持新旧两种格式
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
	lockedFileSet: Set<string> = new Set(); // 运行时用Set存储文件路径
	lockedLeafMap: Map<string, WorkspaceLeaf> = new Map(); // 跟踪锁定文件对应的标签页
	private originalDetachMethod: any = null;
	private isHandlingLeafChange: boolean = false;
	private recentlyCreatedLeafIds: Set<string> = new Set();
	private fileExplorerClickHandler: (event: MouseEvent) => void;
	
	async onload() {
		await this.loadSettings();
		
		// 界面初始化完成时先加载设置
		this.app.workspace.onLayoutReady(async () => {
			console.log('[LockPin插件] 开始初始化插件');
			
			// 加载和清理锁定文件
			const files = this.app.vault.getFiles().map(f => f.path);
			
			// 从设置中提取文件路径到Set中
			this.lockedFileSet = new Set(
				this.settings.lockedFiles
					.map(item => this.getFilePathFromLockInfo(item))
					.filter(path => files.includes(path))
			);
			
			console.log('[LockPin插件] 加载锁定文件列表:', Array.from(this.lockedFileSet));
			
			// 清理不存在的锁定文件
			const validLockedFiles = this.settings.lockedFiles.filter(item => {
				const path = this.getFilePathFromLockInfo(item);
				return files.includes(path);
			});
			
			if (validLockedFiles.length !== this.settings.lockedFiles.length) {
				console.log('[LockPin插件] 清理不存在的锁定文件');
				// 确保所有条目都是LockedFileInfo格式
				this.settings.lockedFiles = validLockedFiles.map(item => {
					if (typeof item === 'string') {
						return { path: item };
					}
					return item;
				});
				await this.saveSettings();
			}
			
			// 等待一段时间确保所有标签页都加载完毕
			console.log('[LockPin插件] 等待标签页加载完毕...');
			await new Promise(resolve => setTimeout(resolve, 1000));
			
			// 进行一次完整扫描，更新锁定标签页映射
			await this.scanAllOpenLeaves();
			
			// 打印当前锁定文件和对应标签页的映射关系
			console.log('[LockPin插件] 初始化完成，当前锁定文件映射:', {
				lockedFiles: Array.from(this.lockedFileSet),
				lockedLeafMap: Array.from(this.lockedLeafMap.entries()).map(([path, leaf]) => ({
					path,
					leaf: leaf ? this.getLeafId(leaf) : null
				}))
			});
			
			// 更新所有标签页的图标
			this.updateTabIcons();
			
			// 监听文件资源管理器中的点击事件，优化锁定文件的打开方式
			this.registerFileExplorerClickHandler();
			
			// 添加直接的文件资源管理器点击事件监听
			this.registerDirectFileExplorerClickListener();
			
			// 添加特殊处理：文件资源管理器中的点击事件
			this.registerEvent(
				this.app.workspace.on('file-menu', (menu, file) => {
					if (file && this.lockedFileSet.has(file.path)) {
						console.log('[LockPin插件] 检测到文件菜单打开，文件路径:', file.path);
						
						// 检查是否已有打开的标签页
						const existingLeaf = this.lockedLeafMap.get(file.path);
						if (existingLeaf && existingLeaf.view && this.isLeafValid(existingLeaf)) {
							console.log('[LockPin插件] 找到锁定文件已打开的标签页:', (existingLeaf as any).id);
						} else {
							console.log('[LockPin插件] 未找到锁定文件已打开的标签页');
						}
					}
				})
			);
			
			// 不要在启动时自动打开丢失的锁定文件，而是等用户主动点击时再打开
			// await this.openMissingLockedFiles();
			
			// 添加调试命令
			this.addDebugCommands();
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
		    
		    const isDebugMode = true; // 设置为true开启详细日志
		    
		    // 获取当前标签页信息
		    const currentFilePath = plugin.getLeafFilePath(this);
		    const leafId = (this as any).id || 'unknown';
		    
		    if (isDebugMode) {
		        console.log('[LockPin插件] openFile被调用:', {
		            file: file.path,
		            currentLeaf: {
		                id: leafId,
		                currentFilePath: currentFilePath,
		                viewType: this.view ? this.view.getViewType() : 'unknown',
		                isLocked: currentFilePath ? plugin.lockedFileSet.has(currentFilePath) : false
		            },
		            isTargetFileLocked: plugin.lockedFileSet.has(file.path)
		        });
		    }
		    
		    // 1. 如果是锁定文件，优先检查 lockedLeafMap
		    if (plugin.lockedFileSet.has(file.path)) {
		        console.log('[LockPin插件] 尝试打开锁定文件:', file.path);
		        
		        // 检查当前标签页是否已经打开了这个文件
		        if (currentFilePath === file.path) {
		            // 当前标签页已经是要打开的锁定文件，直接返回
		            console.log('[LockPin插件] 当前标签页已经打开了该锁定文件');
		            return this;
		        }
		        
		        // 检查锁定文件映射表中是否有对应的标签页
		        const trackedLeaf = plugin.lockedLeafMap.get(file.path);
		        console.log('[LockPin插件] 锁定文件映射表中的标签页:', trackedLeaf ? {
		            id: (trackedLeaf as any).id,
		            viewType: trackedLeaf.view ? trackedLeaf.view.getViewType() : 'unknown',
		            isValid: plugin.isLeafValid(trackedLeaf)
		        } : 'not found');
		        
		        if (trackedLeaf && trackedLeaf.view && plugin.isLeafValid(trackedLeaf)) {
		            // 有有效的标签页，直接激活它
		            console.log('[LockPin插件] 找到锁定文件对应的标签页，直接激活');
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
		        
		        console.log('[LockPin插件] 搜索所有标签页中是否有打开该锁定文件的标签页，共找到标签页数量:', allLeaves.length);
		        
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
		            // 找到了匹配的标签页，激活它
		            console.log('[LockPin插件] 在当前分组找到匹配的标签页，激活它:', (targetInSameGroup as any).id);
		            plugin.app.workspace.setActiveLeaf(targetInSameGroup, { focus: true });
		            // 更新锁定文件映射表
		            plugin.lockedLeafMap.set(file.path, targetInSameGroup);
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
		            // 找到了其他分组的匹配标签页，激活它
		            console.log('[LockPin插件] 在其他分组找到匹配的标签页，激活它:', (targetInOtherGroups as any).id);
		            plugin.app.workspace.setActiveLeaf(targetInOtherGroups, { focus: true });
		            // 更新锁定文件映射表
		            plugin.lockedLeafMap.set(file.path, targetInOtherGroups);
		            return targetInOtherGroups;
		        }
		        
		        // 如果没有找到任何匹配的标签页，检查当前标签页是否是锁定的
		        // 注意：这里是关键修复，需要检查当前标签页是否为空标签页或非锁定标签页
		        const isEmptyTab = !currentFilePath || currentFilePath === '';
		        const isCurrentTabLocked = !isEmptyTab && plugin.lockedFileSet.has(currentFilePath);
		        
		        console.log('[LockPin插件] 当前标签页状态:', {
		            isEmptyTab: isEmptyTab,
		            isCurrentTabLocked: isCurrentTabLocked
		        });
		        
		        // 如果当前是空标签页或者未锁定标签页，直接使用当前标签页打开
		        if (!isCurrentTabLocked) {
		            // 当前标签页不是锁定的或是空标签页，可以直接使用
		            console.log('[LockPin插件] 当前标签页未锁定或为空，直接使用当前标签页');
		            const result = await originalOpenFile.apply(this, [file, ...args]);
		            // 更新锁定文件映射表
		            plugin.lockedLeafMap.set(file.path, this);
		            return result;
		        } else {
		            // 当前标签页是锁定的，需要创建新标签页
		            console.log('[LockPin插件] 当前标签页已锁定，创建新标签页打开文件');
		            const newLeaf = plugin.app.workspace.getLeaf('tab');
		            // 记录这个新创建的标签页ID，避免触发额外的新标签页创建
		            const newLeafId = (newLeaf as any).id;
		            console.log('[LockPin插件] 创建了新标签页:', newLeafId);
		            if (newLeafId) {
		                plugin.recentlyCreatedLeafIds.add(newLeafId);
		                // 5秒后从记录中移除
		                setTimeout(() => {
		                    plugin.recentlyCreatedLeafIds.delete(newLeafId);
		                }, 5000);
		            }
		            // 在新标签页中打开文件
		            await newLeaf.openFile(file, ...args);
		            // 更新锁定文件映射表
		            plugin.lockedLeafMap.set(file.path, newLeaf);
		            if (plugin.settings.showNotifications) {
		                new Notice(getTranslation('openedInNewTab', plugin.settings.language));
		            }
		            return newLeaf;
		        }
		    }
		    
		    // 2. 如果当前标签页是锁定的，且尝试打开不同文件，则新建标签页
		    if (currentFilePath && plugin.lockedFileSet.has(currentFilePath) && file.path !== currentFilePath) {
		        console.log('[LockPin插件] 当前标签页已锁定且尝试打开其他文件，创建新标签页');
		        const newLeaf = plugin.app.workspace.getLeaf('tab');
		        // 记录这个新创建的标签页ID，避免触发额外的新标签页创建
		        const newLeafId = (newLeaf as any).id;
		        console.log('[LockPin插件] 创建了新标签页:', newLeafId);
		        if (newLeafId) {
		            plugin.recentlyCreatedLeafIds.add(newLeafId);
		            // 5秒后从记录中移除
		            setTimeout(() => {
		                plugin.recentlyCreatedLeafIds.delete(newLeafId);
		            }, 5000);
		        }
		        await newLeaf.openFile(file, ...args);
		        if (plugin.settings.showNotifications) {
		            new Notice(getTranslation('openedInNewTab', plugin.settings.language));
		        }
		        return newLeaf;
		    }
		    
		    // 3. 其他情况，调用原始方法
		    console.log('[LockPin插件] 使用原始方法打开文件');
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
				
				// 检查这个标签页是否是我们刚刚创建的，如果是则跳过
				const leafId = (activeLeaf as any).id;
				if (leafId && this.recentlyCreatedLeafIds.has(leafId)) {
					return;
				}
				
				// 更新锁定标签页映射
				if (this.lockedFileSet.has(file.path)) {
					this.lockedLeafMap.set(file.path, activeLeaf);
				}
				
				const currentFilePath = this.getLeafFilePath(activeLeaf);
				if (currentFilePath && this.settings.lockedFiles.includes(currentFilePath) && currentFilePath !== file.path) {
					// 新建标签页打开新文件
					const newLeaf = this.app.workspace.createLeafBySplit(activeLeaf);
					// 记录这个新创建的标签页ID，避免触发额外的新标签页创建
					const newLeafId = (newLeaf as any).id;
					if (newLeafId) {
						this.recentlyCreatedLeafIds.add(newLeafId);
						// 5秒后从记录中移除
						setTimeout(() => {
							this.recentlyCreatedLeafIds.delete(newLeafId);
						}, 5000);
					}
					newLeaf.openFile(file);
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

		// Register context menu event for files in file explorer
		this.registerEvent(
			this.app.workspace.on('file-menu', (menu, file) => {
				if (this.settings.showMenuItems && file && file instanceof TFile) {
					const isLocked = this.lockedFileSet.has(file.path);
					menu.addItem((item) => {
						item.setTitle(getTranslation(isLocked ? 'unlock' : 'lock', this.settings.language))
							.setIcon(isLocked ? 'unlock' : 'lock')
							.onClick(async () => {
								// Find or open the file to get its leaf
								let leaf = this.findLeafByFilePath(file.path);
								if (!leaf) {
									// If the file is not open, open it first
									leaf = this.app.workspace.getLeaf('tab');
									await leaf.openFile(file);
								}
								if (leaf) {
									this.toggleLock(leaf);
								}
							});
					});
				}
			})
		);

		// 也为已经打开的标签页添加锁定/解锁命令到右键菜单
		this.registerEvent(
			this.app.workspace.on('editor-menu', (menu, editor, view) => {
				if (this.settings.showMenuItems && view && 'file' in view && view.file) {
					const filePath = view.file.path;
					const isLocked = this.lockedFileSet.has(filePath);
					menu.addItem((item) => {
						item.setTitle(getTranslation(isLocked ? 'unlock' : 'lock', this.settings.language))
							.setIcon(isLocked ? 'unlock' : 'lock')
							.onClick(() => {
								// 查找当前活动的leaf
								const activeLeaf = this.app.workspace.activeLeaf;
								if (activeLeaf) {
									this.toggleLock(activeLeaf);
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
				
				// 检查这个标签页是否是我们刚刚创建的，如果是则跳过
				const leafId = (leaf as any).id;
				if (leafId && this.recentlyCreatedLeafIds.has(leafId)) {
					return;
				}
				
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

		// 添加调试命令
		this.addCommand({
			id: 'debug-kanban-view',
			name: '调试当前 Kanban 视图',
			callback: () => {
				this.debugKanbanView();
			}
		});

		// 监听文件资源管理器中的点击事件
		this.registerDirectFileExplorerClickListener();
	}

	onunload() {
		console.log('[LockPin插件] 卸载插件...');
		
		// Restore original detach method
		if (this.originalDetachMethod) {
			console.log('[LockPin插件] 恢复原始detach方法');
			WorkspaceLeaf.prototype.detach = this.originalDetachMethod;
		}

		// Remove event listeners
		console.log('[LockPin插件] 移除事件监听器');
		document.removeEventListener('click', this.handleTabCloseClick.bind(this), true);
		
		// 移除文件资源管理器点击事件监听器
		if (this.fileExplorerClickHandler) {
			document.removeEventListener('click', this.fileExplorerClickHandler, true);
		}
		
		// 移除直接的文件点击事件监听器
		const fileItems = document.querySelectorAll('.nav-file-title');
		fileItems.forEach(item => {
			item.removeEventListener('click', this.handleFileItemClick);
		});
		
		// Clean up
		console.log('[LockPin插件] 清理资源');
		this.removeTabIcons();
		this.lockedLeafMap.clear();
		
		console.log('[LockPin插件] 插件卸载完成');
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
		if (target) {
			// 检查是否点击了关闭按钮（支持多种可能的选择器）
			const isCloseButton = 
				target.classList.contains('workspace-tab-header-tab-close') ||
				target.classList.contains('workspace-tab-header-inner-close-button') ||
				target.classList.contains('mod-close-button') ||
				target.closest('.workspace-tab-header-tab-close') ||
				target.closest('.workspace-tab-header-inner-close-button') ||
				target.closest('.mod-close-button');
				
			if (isCloseButton) {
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
			const viewType = leaf.view ? leaf.view.getViewType() : '未知';
			if (this.settings.showNotifications) {
				new Notice(`无法锁定此标签页：找不到文件路径\n视图类型: ${viewType}`);
			}
			console.log('[LockPin插件] 无法锁定标签页', {
				viewType: viewType,
				leaf: leaf
			});
			return;
		}
		
		const isLocked = this.lockedFileSet.has(filePath);
		if (isLocked) {
			// 解锁文件
			this.lockedFileSet.delete(filePath);
			this.lockedLeafMap.delete(filePath);
		} else {
			// 锁定文件
			this.lockedFileSet.add(filePath);
			this.lockedLeafMap.set(filePath, leaf);
		}
		
		if (this.settings.showNotifications) {
			new Notice(getTranslation(isLocked ? 'tabUnlocked' : 'tabLocked', this.settings.language));
		}
		
		// 保存设置
		await this.saveSettings();
		this.updateTabIcons();
	}

	// 完全参考iconize插件Toggle Icon in Tabs方式，精准插入锁定图标到tab，并增加详细日志和kanban兼容
	public updateTabIcons() {
		const isDebugMode = false; // 设置为true可以开启详细日志
		
		if (isDebugMode) {
			console.log('[LockPin插件] updateTabIcons调用，当前lockedFileSet:', Array.from(this.lockedFileSet));
		}
		
		const tabHeaders = document.querySelectorAll('.workspace-tab-header-inner');
		if (isDebugMode) {
			console.log('[LockPin插件] 找到标签页数量:', tabHeaders.length);
		}
		
		tabHeaders.forEach((tabInner, index) => {
			if (isDebugMode) {
				console.log(`[LockPin插件] 检查tab-inner[${index}]`, tabInner);
			}
			
			const tabHeader = tabInner.closest('.workspace-tab-header');
			if (!tabHeader) return;
			
			if (isDebugMode) {
				console.log('[LockPin插件] tabHeader:', tabHeader);
			}

			// 获取标签页对应的 leaf
			const leaf = this.getLeafFromTabElement(tabHeader);
			if (isDebugMode) {
				console.log('[LockPin插件] leaf:', leaf);
			}
			
			if (!leaf) {
				if (isDebugMode) {
					console.log('[LockPin插件] 无法获取标签页对应的leaf，尝试通过标签页标题匹配');
				}
				
				// 尝试通过标题匹配
				const tabTitle = tabHeader.getAttribute('aria-label');
				if (tabTitle) {
					if (isDebugMode) {
						console.log('[LockPin插件] 标签页标题:', tabTitle);
					}
					
					// 遍历所有leaf，尝试匹配
					let matchedLeaf: WorkspaceLeaf | null = null;
					this.app.workspace.iterateAllLeaves((l) => {
						if (!l.view) return;
						
						// 尝试获取标题
						let leafTitle = '';
						if (l.view.getViewType() === 'kanban') {
							const view = l.view as any;
							leafTitle = view.title || '';
							if (isDebugMode) {
								console.log('[LockPin插件] Kanban视图标题:', leafTitle);
							}
						} else if (l.view.getViewType() === 'markdown') {
							const view = l.view as any;
							if (view.file) {
								leafTitle = view.file.basename || view.file.name || '';
							}
						}
						
						if (leafTitle === tabTitle) {
							if (isDebugMode) {
								console.log('[LockPin插件] 通过标题匹配到leaf:', l);
							}
							// 更新leaf变量
							matchedLeaf = l;
						}
					});
					
					if (matchedLeaf) {
						// 使用匹配到的leaf
						const matchedFilePath = this.getLeafFilePath(matchedLeaf);
						if (matchedFilePath && this.lockedFileSet.has(matchedFilePath)) {
							if (isDebugMode) {
								console.log('[LockPin插件] 找到锁定的匹配文件:', matchedFilePath);
							}
							this.addLockIconToTab(tabHeader, matchedFilePath);
							return;
						}
					}
				}
			}

			// 获取文件路径
			const filePath = leaf ? this.getLeafFilePath(leaf) : null;
			if (isDebugMode) {
				console.log('[LockPin插件] filePath:', filePath);
			}
			
			if (!filePath && leaf && leaf.view && leaf.view.getViewType() === 'kanban') {
				if (isDebugMode) {
					console.log('[LockPin插件] Kanban视图无法获取文件路径，尝试更多方法');
				}
				
				const view = leaf.view as any;
				
				// 尝试通过DOM查找
				if (tabHeader) {
					const kanbanTitle = tabHeader.querySelector('.view-header-title');
					if (kanbanTitle && kanbanTitle.textContent) {
						if (isDebugMode) {
							console.log('[LockPin插件] Kanban标题:', kanbanTitle.textContent);
						}
						
						// 通过标题查找对应的文件
						const files = this.app.vault.getMarkdownFiles();
						const matchingFile = files.find(file => file.basename === kanbanTitle.textContent);
						if (matchingFile) {
							if (isDebugMode) {
								console.log('[LockPin插件] 通过标题匹配到Kanban文件:', matchingFile.path);
							}
							
							// 更新filePath变量
							const kanbanFilePath = matchingFile.path;
							if (this.lockedFileSet.has(kanbanFilePath)) {
								if (isDebugMode) {
									console.log('[LockPin插件] 找到锁定的Kanban文件:', kanbanFilePath);
								}
								
								this.addLockIconToTab(tabHeader, kanbanFilePath);
								return;
							}
						}
					}
				}
			}

			// 获取状态容器
			let statusContainer = tabHeader.querySelector('.workspace-tab-header-status-container');
			if (!statusContainer) {
				// 尝试为Kanban标签页创建状态容器
				if (leaf && leaf.view && leaf.view.getViewType() === 'kanban') {
					if (isDebugMode) {
						console.log('[LockPin插件] 为Kanban标签页创建状态容器');
					}
					
					statusContainer = document.createElement('div');
					statusContainer.className = 'workspace-tab-header-status-container';
					const tabTitle = tabHeader.querySelector('.workspace-tab-header-inner-title');
					if (tabTitle) {
						tabTitle.parentNode?.insertBefore(statusContainer, tabTitle.nextSibling);
					} else {
						tabHeader.appendChild(statusContainer);
					}
				} else {
					return;
				}
			}
			
			if (isDebugMode) {
				console.log('[LockPin插件] statusContainer:', statusContainer);
			}

			// 移除现有的锁图标
			const existingLock = statusContainer.querySelector('.lock-icon');
			if (existingLock) {
				existingLock.remove();
			}

			// 如果是锁定的文件，添加锁图标
			if (filePath && this.lockedFileSet.has(filePath)) {
				this.addLockIconToTab(tabHeader, filePath);
			} else {
				// 恢复关闭按钮
				// 查找所有可能的关闭按钮
				const closeButtons = [
					tabHeader.querySelector('.workspace-tab-header-tab-close'),
					tabHeader.querySelector('.workspace-tab-header-inner-close-button'),
					tabHeader.querySelector('.mod-close-button')
				].filter(Boolean);
				
				// 移除所有关闭按钮上的隐藏类
				closeButtons.forEach(button => {
					if (button && button.classList.contains('lock-pin-hidden')) {
						button.classList.remove('lock-pin-hidden');
					}
				});
			}
		});
	}
	
	// 添加锁定图标到标签页
	private addLockIconToTab(tabHeader: Element, filePath: string) {
		const isDebugMode = false; // 设置为true可以开启详细日志
		
		// 检查标签页是否正在关闭
		const isClosing = tabHeader.classList.contains('is-closing');
		if (isClosing) return;
		
		// 获取状态容器
		let statusContainer = tabHeader.querySelector('.workspace-tab-header-status-container');
		if (!statusContainer) {
			// 创建状态容器
			statusContainer = document.createElement('div');
			statusContainer.className = 'workspace-tab-header-status-container';
			const tabTitle = tabHeader.querySelector('.workspace-tab-header-inner-title');
			if (tabTitle) {
				tabTitle.parentNode?.insertBefore(statusContainer, tabTitle.nextSibling);
			} else {
				tabHeader.appendChild(statusContainer);
			}
		}
		
		// 创建锁图标
		const lockIcon = document.createElement('div');
		lockIcon.className = 'lock-icon';
		lockIcon.innerHTML = '🔒';
		lockIcon.style.cursor = 'pointer';
		lockIcon.style.padding = '2px';
		lockIcon.style.marginLeft = '4px';
		lockIcon.style.userSelect = 'none';
		statusContainer.appendChild(lockIcon);
		
		// 添加点击事件处理程序，点击锁定图标可以解锁
		lockIcon.addEventListener('click', (e) => {
			e.stopPropagation();
			// 查找对应的leaf
			const leaf = this.findLeafByFilePath(filePath);
			if (leaf) {
				this.toggleLock(leaf);
			}
		});
		
		if (isDebugMode) {
			console.log('[LockPin插件] 已为锁定文件插入锁图标', filePath);
		}
		
		// 隐藏关闭按钮 - 查找所有可能的关闭按钮
		const closeButtons = [
			tabHeader.querySelector('.workspace-tab-header-tab-close'),
			tabHeader.querySelector('.workspace-tab-header-inner-close-button'),
			tabHeader.querySelector('.mod-close-button')
		].filter(Boolean);
		
		// 为所有关闭按钮添加隐藏类
		closeButtons.forEach(button => {
			if (button) {
				button.classList.add('lock-pin-hidden');
			}
		});
	}

	private removeTabIcons() {
		// Remove all status icons
		document.querySelectorAll('.workspace-tab-header-status-icon').forEach(el => el.remove());
		// Remove all lock text
		document.querySelectorAll('.workspace-tab-header-lock-text').forEach(el => el.remove());
		// Remove all lock icons
		document.querySelectorAll('.lock-icon').forEach(el => el.remove());
		// Restore all close buttons
		document.querySelectorAll('.workspace-tab-header-tab-close.lock-pin-hidden').forEach(el => {
			el.classList.remove('lock-pin-hidden');
		});
	}

	// 通过aria-label和leaf的文件名/标题做匹配，兼容新版Obsidian tab结构
	private getLeafFromTabElement(tabEl: Element): WorkspaceLeaf | null {
		const tabLabel = tabEl.getAttribute('aria-label');
		const tabType = tabEl.getAttribute('data-type');
		if (!tabLabel) return null;
		
		console.log('[LockPin插件] 尝试匹配标签页:', { tabLabel, tabType });

		// 记录已找到的标签页，避免重复
		const foundLeaves = new Set<string>();
		let foundLeaf: WorkspaceLeaf | null = null;

		// 首先尝试精确匹配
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
					console.log('[LockPin插件] 通过Markdown文件名匹配到标签页:', filePath);
					return true;
				}
			}
			// kanban等类型可扩展
			else if (leaf.view.getViewType() === 'kanban') {
				const view = leaf.view as any;
				
				// 1. 通过title匹配
				if (view.title && (view.title === tabLabel)) {
					foundLeaf = leaf;
					foundLeaves.add(filePath);
					console.log('[LockPin插件] 通过Kanban标题匹配到标签页:', filePath);
					return true;
				}
				
				// 2. 通过文件名匹配
				if (filePath) {
					const fileName = filePath.split('/').pop();
					if (fileName) {
						const fileNameWithoutExt = fileName.replace('.md', '');
						if (fileNameWithoutExt === tabLabel) {
							foundLeaf = leaf;
							foundLeaves.add(filePath);
							console.log('[LockPin插件] 通过Kanban文件名匹配到标签页:', filePath);
							return true;
						}
					}
				}
				
				// 3. 尝试通过DOM查找标题
				if (view.containerEl) {
					const headerTitle = view.containerEl.querySelector('.view-header-title');
					if (headerTitle && headerTitle.textContent === tabLabel) {
						foundLeaf = leaf;
						foundLeaves.add(filePath);
						console.log('[LockPin插件] 通过Kanban DOM标题匹配到标签页:', filePath);
						return true;
					}
				}
			}
		});

		// 如果没有找到，尝试模糊匹配
		if (!foundLeaf) {
			console.log('[LockPin插件] 精确匹配失败，尝试模糊匹配');
			this.app.workspace.iterateAllLeaves((leaf: any) => {
				if (foundLeaf) return true; // 如果已经找到，跳过
				if (!leaf.view) return;
				
				// 只处理kanban视图
				if (leaf.view.getViewType() === 'kanban') {
					const view = leaf.view as any;
					const filePath = this.getLeafFilePath(leaf);
					if (!filePath) return;
					
					// 如果这个文件路径已经找到过，跳过
					if (foundLeaves.has(filePath)) return;
					
					// 尝试匹配标题的一部分
					if (view.title && tabLabel.includes(view.title)) {
						foundLeaf = leaf;
						foundLeaves.add(filePath);
						console.log('[LockPin插件] 通过Kanban标题部分匹配到标签页:', filePath);
						return true;
					}
					
					// 尝试匹配文件名的一部分
					const fileName = filePath.split('/').pop();
					if (fileName) {
						const fileNameWithoutExt = fileName.replace('.md', '');
						if (tabLabel.includes(fileNameWithoutExt)) {
							foundLeaf = leaf;
							foundLeaves.add(filePath);
							console.log('[LockPin插件] 通过Kanban文件名部分匹配到标签页:', filePath);
							return true;
						}
					}
				}
			});
		}

		return foundLeaf;
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
		
		// 检查是否是旧格式（字符串数组）
		const isOldFormat = this.settings.lockedFiles.length > 0 && 
			typeof this.settings.lockedFiles[0] === 'string';
		
		if (isOldFormat) {
			console.log('[LockPin插件] 检测到旧格式的锁定文件数据，正在转换...');
			
			// 转换为新格式
			const oldPaths = this.settings.lockedFiles as unknown as string[];
			this.settings.lockedFiles = oldPaths.map(path => ({
				path: path,
				viewType: path.endsWith('.md') ? 'markdown' : undefined
			}));
			
			// 保存转换后的格式
			await this.saveData(this.settings);
			console.log('[LockPin插件] 已将锁定文件数据转换为新格式');
		}
		
		// 启动时同步lockedFiles到lockedFileSet
		this.lockedFileSet = new Set(
			this.settings.lockedFiles.map(item => this.getFilePathFromLockInfo(item))
		);
		
		// 清理锁定文件映射
		this.lockedLeafMap.clear();
	}

	async saveSettings() {
		// 确保设置中的lockedFiles与运行时的lockedFileSet同步
		// 创建新的锁定文件信息数组
		const updatedLockedFiles: LockedFileInfo[] = [];
		
		// 遍历当前锁定的文件集合
		for (const filePath of this.lockedFileSet) {
			// 获取对应的标签页
			const leaf = this.lockedLeafMap.get(filePath);
			
			// 创建锁定文件信息对象
			const fileInfo: LockedFileInfo = {
				path: filePath,
				viewType: leaf?.view ? leaf.view.getViewType() : undefined,
				lastLeafId: leaf ? (leaf as any).id : undefined
			};
			
			// 添加到更新后的数组中
			updatedLockedFiles.push(fileInfo);
		}
		
		// 更新设置
		this.settings.lockedFiles = updatedLockedFiles;
		
		// 保存设置
		await this.saveData(this.settings);
		
		// 打印调试信息
		console.log('[LockPin插件] 保存设置，当前锁定文件:', this.settings.lockedFiles);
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
		const isDebugMode = true; // 设置为true可以开启详细日志
		
		if (isDebugMode) {
			console.log('[LockPin插件] 开始扫描所有打开的标签页');
		}
		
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
					if (isDebugMode) {
						console.log('[LockPin插件] 找到标签页:', {
							viewType: leaf.view.getViewType(),
							filePath: filePath,
							isLocked: this.lockedFileSet.has(filePath),
							leafId: (leaf as any).id || this.getLeafId(leaf)
						});
					}
				}
			} catch (e) {
				// 忽略错误，继续检查其他标签页
				if (isDebugMode) {
					console.log('[LockPin插件] 获取标签页文件路径时出错:', e);
				}
			}
		});
		
		if (isDebugMode) {
			console.log('[LockPin插件] 共找到标签页数量:', allLeaves.length);
		}
		
		// 记录锁定标签页
		const lockedOpenLeaves = allLeaves.filter(leaf => {
			let filePath = this.getLeafFilePath(leaf);
			return filePath && this.lockedFileSet.has(filePath);
		});
		
		if (isDebugMode) {
			console.log('[LockPin插件] 找到锁定的标签页数量:', lockedOpenLeaves.length);
		}
		
		// 清空并重建 lockedLeafMap
		this.lockedLeafMap.clear();
		
		// 更新 lockedLeafMap
		for (const leaf of lockedOpenLeaves) {
			let filePath = this.getLeafFilePath(leaf);
			if (filePath) {
				this.lockedLeafMap.set(filePath, leaf);
				if (isDebugMode) {
					console.log('[LockPin插件] 更新锁定标签页映射:', {
						filePath: filePath,
						viewType: leaf.view.getViewType(),
						leafId: (leaf as any).id || this.getLeafId(leaf)
					});
				}
				
				// 同时更新设置中的lastLeafId
				this.updateLockedFileInfo(filePath, leaf);
			}
		}
		
		// 检查是否有锁定文件没有找到对应的标签页
		if (isDebugMode) {
			const missingFiles = Array.from(this.lockedFileSet).filter(
				path => !Array.from(this.lockedLeafMap.keys()).includes(path)
			);
			
			if (missingFiles.length > 0) {
				console.log('[LockPin插件] 以下锁定文件没有找到对应的标签页:', missingFiles);
			}
		}
		
		// 返回已打开的锁定文件路径集合
		const openedLockedFiles = new Set(lockedOpenLeaves.map(leaf => this.getLeafFilePath(leaf)).filter(Boolean) as string[]);
		if (isDebugMode) {
			console.log('[LockPin插件] 已打开的锁定文件:', Array.from(openedLockedFiles));
		}
		return openedLockedFiles;
	}

	// 添加更新锁定文件信息的方法
	private updateLockedFileInfo(filePath: string, leaf: WorkspaceLeaf) {
		// 查找对应的锁定文件信息
		const fileInfoIndex = this.settings.lockedFiles.findIndex(item => 
			this.getFilePathFromLockInfo(item) === filePath
		);
		
		if (fileInfoIndex >= 0) {
			// 更新现有信息
			const existingInfo = this.settings.lockedFiles[fileInfoIndex];
			const leafId = (leaf as any).id;
			const viewType = leaf.view ? leaf.view.getViewType() : undefined;
			
			// 如果是字符串格式，转换为对象格式
			if (typeof existingInfo === 'string') {
				this.settings.lockedFiles[fileInfoIndex] = {
					path: existingInfo,
					viewType: viewType,
					lastLeafId: leafId
				};
			} else {
				// 更新现有对象
				existingInfo.lastLeafId = leafId;
				existingInfo.viewType = viewType;
			}
			
			// 异步保存设置
			this.saveSettings();
		}
	}

	// 修改findLeafByFilePath方法，优先使用lastLeafId查找
	private findLeafByFilePath(filePath: string): WorkspaceLeaf | null {
		// 首先检查锁定标签页映射
		const mappedLeaf = Array.from(this.lockedLeafMap.entries()).find(([path, _]) => path === filePath);
		if (mappedLeaf && mappedLeaf[1]) {
			// 直接使用映射的leaf
			return mappedLeaf[1];
		}
		
		// 如果在映射中没找到，尝试通过lastLeafId查找
		const fileInfo = this.settings.lockedFiles.find(item => 
			this.getFilePathFromLockInfo(item) === filePath
		);
		
		if (fileInfo && typeof fileInfo !== 'string' && fileInfo.lastLeafId) {
			const leafById = this.app.workspace.getLeafById(fileInfo.lastLeafId);
			if (leafById) {
				// 验证找到的标签页是否确实打开了该文件
				const leafPath = this.getLeafFilePath(leafById);
				if (leafPath === filePath) {
					// 更新锁定标签页映射
					this.lockedLeafMap.set(filePath, leafById);
					return leafById;
				}
			}
		}
		
		// 如果通过ID也没找到，搜索所有打开的标签页
		const leaves = this.app.workspace.getLeavesOfType('markdown');
		const kanbanLeaves = this.app.workspace.getLeavesOfType('kanban');
		const allLeaves = [...leaves, ...kanbanLeaves];
		
		for (const leaf of allLeaves) {
			const leafPath = this.getLeafFilePath(leaf);
			if (leafPath === filePath) {
				// 找到匹配的标签页，更新映射
				this.lockedLeafMap.set(filePath, leaf);
				// 更新设置中的lastLeafId
				this.updateLockedFileInfo(filePath, leaf);
				return leaf;
			}
		}
		
		return null;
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
						// 记录这个新创建的标签页ID，避免触发额外的新标签页创建
						const leafId = (leaf as any).id;
						if (leafId) {
							this.recentlyCreatedLeafIds.add(leafId);
						}
						await leaf.openFile(file);
						
						// 确保新打开的文件被记录
						this.lockedLeafMap.set(filePath, leaf);
						
						// 添加较长的延迟，确保文件完全加载
						await new Promise(resolve => setTimeout(resolve, 500));
						
						// 5秒后从记录中移除
						if (leafId) {
							setTimeout(() => {
								this.recentlyCreatedLeafIds.delete(leafId);
							}, 5000);
						}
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
	private getLeafFilePath(leaf: WorkspaceLeaf | null): string | null {
		if (!leaf || !leaf.view) return null;

		// markdown文件
		if (leaf.view.getViewType() === 'markdown') {
			const view = leaf.view as any;
			if (view.file) {
				return view.file.path;
			}
		}
		// kanban类型
		else if (leaf.view.getViewType() === 'kanban') {
			const view = leaf.view as any;
			
			// 避免重复输出，只在调试命令中输出详细结构
			const isDebugMode = false; // 设置为true可以开启详细日志
			
			if (isDebugMode) {
				console.log('[LockPin插件] Kanban视图结构:', {
					hasFile: !!view.file,
					filePath: view.filePath,
					title: view.title,
					hasContainerEl: !!view.containerEl,
					hasComponent: !!view.component
				});
			}
			
			// 尝试多种方式获取 kanban 的文件路径
			// 1. 通过 file 属性
			if (view.file && view.file.path) {
				return view.file.path;
			}
			
			// 2. 通过 filePath 属性
			if (view.filePath) {
				return view.filePath;
			}
			
			// 3. 通过 containerEl 查找数据属性
			if (view.containerEl) {
				const kanbanEl = view.containerEl.querySelector('.kanban-plugin__board');
				if (kanbanEl) {
					const filePath = kanbanEl.getAttribute('data-file-path');
					if (filePath) {
						return filePath;
					}
				}
				
				// 尝试查找更多的元素
				const kanbanElements = view.containerEl.querySelectorAll('[data-file-path]');
				for (const el of Array.from(kanbanElements) as Element[]) {
					const filePath = el.getAttribute('data-file-path');
					if (filePath) {
						return filePath;
					}
				}
				
				// 尝试查找更多的元素
				const kanbanDataElements = view.containerEl.querySelectorAll('[data-path]');
				for (const el of Array.from(kanbanDataElements) as Element[]) {
					const filePath = el.getAttribute('data-path');
					if (filePath) {
						return filePath;
					}
				}
			}
			
			// 4. 通过 component 属性
			if (view.component && view.component.props && view.component.props.filePath) {
				return view.component.props.filePath;
			}
			
			// 5. 通过 title 属性找到对应的文件
			if (view.title) {
				const files = this.app.vault.getMarkdownFiles();
				const matchingFile = files.find(file => file.basename === view.title);
				if (matchingFile) {
					return matchingFile.path;
				}
			}
			
			// 6. 尝试直接访问内部数据
			try {
				// @ts-ignore - 尝试访问可能存在的内部数据
				if (view._data && view._data.filePath) {
					return view._data.filePath;
				}
				
				// @ts-ignore - 尝试访问可能存在的内部数据
				if (view.data && view.data.filePath) {
					return view.data.filePath;
				}
				
				// @ts-ignore - 尝试访问可能存在的内部数据
				if (view.file && typeof view.file === 'string') {
					return view.file;
				}
			} catch (e) {
				if (isDebugMode) {
					console.log('[LockPin插件] 尝试访问内部数据失败', e);
				}
			}
		}
		return null;
	}

	// 添加命令来调试当前活跃的 Kanban 视图
	private debugKanbanView() {
		const activeLeaf = this.app.workspace.activeLeaf;
		if (!activeLeaf || !activeLeaf.view) {
			console.log('[LockPin插件] 没有活跃的标签页');
			return;
		}
		
		if (activeLeaf.view.getViewType() !== 'kanban') {
			console.log('[LockPin插件] 当前标签页不是 Kanban 视图');
			return;
		}
		
		const view = activeLeaf.view as any;
		console.log('[LockPin插件] Kanban 视图详细结构:', view);
		
		// 尝试获取 DOM 结构
		if (view.containerEl) {
			const kanbanBoard = view.containerEl.querySelector('.kanban-plugin__board');
			if (kanbanBoard) {
				console.log('[LockPin插件] Kanban 面板 DOM 属性:', {
					dataFilePath: kanbanBoard.getAttribute('data-file-path'),
					dataPluginId: kanbanBoard.getAttribute('data-plugin-id'),
					classList: Array.from(kanbanBoard.classList),
					attributes: Array.from(kanbanBoard.attributes).map((attr: Attr) => `${attr.name}=${attr.value}`)
				});
			}
		}
		
		// 尝试解析 Kanban 数据
		try {
			// @ts-ignore - 尝试访问可能存在的内部数据
			const data = view._data || view.data || {};
			console.log('[LockPin插件] Kanban 数据:', data);
		} catch (e) {
			console.log('[LockPin插件] 无法访问 Kanban 数据');
		}
	}

	// 注册文件资源管理器点击事件处理
	private registerFileExplorerClickHandler() {
		const isDebugMode = true; // 设置为true开启详细日志
		
		// 创建事件处理函数并保存到实例属性
		this.fileExplorerClickHandler = (event: MouseEvent) => {
			// 确保插件已加载
			if (!this.app || !this.app.workspace) return;
			
			const target = event.target as HTMLElement;
			if (!target) return;
			
			// 检查是否点击的是文件资源管理器中的文件
			const fileItem = target.closest('.nav-file-title') as HTMLElement;
			if (!fileItem) return;
			
			// 获取文件路径
			const filePath = this.getFilePathFromFileExplorerItem(fileItem);
			if (!filePath) return;
			
			// 检查是否是锁定的文件
			if (this.lockedFileSet.has(filePath)) {
				console.log('[LockPin插件] 检测到点击锁定文件:', filePath);
				
				// 检查是否已有打开的标签页
				const existingLeaf = this.findLeafByFilePath(filePath);
				console.log('[LockPin插件] 锁定文件映射表中的标签页:', existingLeaf ? (existingLeaf as any).id : 'not found');
				
				if (existingLeaf) {
					// 有有效的标签页，激活它并阻止默认行为
					event.preventDefault();
					event.stopPropagation();
					
					console.log('[LockPin插件] 找到锁定文件已打开的标签页，直接激活');
					
					this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
					return;
				}
				
				console.log('[LockPin插件] 未找到锁定文件已打开的标签页，使用默认行为');
			}
		};
		
		// 使用事件委托监听文件资源管理器中的点击事件
		document.addEventListener('click', this.fileExplorerClickHandler, true);
		
		console.log('[LockPin插件] 已注册文件资源管理器点击事件处理器');
	}

	// 监听文件资源管理器中的点击事件
	private registerDirectFileExplorerClickListener() {
		console.log('[LockPin插件] 开始监听文件资源管理器点击事件');
		
		// 使用延时确保文件资源管理器元素已加载
		setTimeout(() => {
			// 获取文件资源管理器元素 - 尝试多种选择器
			const fileExplorer = document.querySelector('.nav-files-container') || 
				document.querySelector('.nav-folder-children') || 
				document.querySelector('.file-explorer-core-container');
			
			if (!fileExplorer) {
				console.log('[LockPin插件] 未找到文件资源管理器元素，将使用事件委托方式监听');
				
				// 如果找不到特定容器，使用事件委托监听整个文档
				document.addEventListener('click', (event) => {
					const target = event.target as HTMLElement;
					const fileItem = target.closest('.nav-file-title') as HTMLElement;
					
					if (fileItem) {
						this.handleFileItemClick(event);
					}
				}, true);
				
				return;
			}
			
			console.log('[LockPin插件] 找到文件资源管理器元素:', fileExplorer);
			
			// 使用MutationObserver监听文件资源管理器的变化
			const observer = new MutationObserver((mutations) => {
				// 重新绑定点击事件
				this.bindFileExplorerClickEvents();
			});
			
			observer.observe(fileExplorer, { 
				childList: true, 
				subtree: true 
			});
			
			// 初始绑定点击事件
			this.bindFileExplorerClickEvents();
			
			// 注册清理函数
			this.register(() => observer.disconnect());
			
			console.log('[LockPin插件] 已监听文件资源管理器点击事件');
		}, 2000); // 等待2秒确保DOM已完全加载
	}

	// 绑定文件资源管理器中的文件点击事件
	private bindFileExplorerClickEvents() {
		// 获取所有文件项
		const fileItems = document.querySelectorAll('.nav-file-title');
		
		fileItems.forEach(item => {
			// 移除旧的点击事件监听器
			item.removeEventListener('click', this.handleFileItemClick);
			
			// 添加新的点击事件监听器
			item.addEventListener('click', this.handleFileItemClick.bind(this), true);
		});
		
		console.log('[LockPin插件] 已绑定文件点击事件到', fileItems.length, '个文件项');
	}

	// 处理文件项点击事件
	private handleFileItemClick(event: MouseEvent) {
		// 获取点击的文件项元素
		const target = event.target as HTMLElement;
		const fileItem = target.closest('.nav-file-title') as HTMLElement;
		
		if (!fileItem) return;
		
		// 获取文件路径
		const filePath = this.getFilePathFromFileExplorerItem(fileItem);
		if (!filePath) return;
		
		// 检查是否是锁定文件
		if (this.lockedFileSet.has(filePath)) {
			console.log('[LockPin插件] 检测到点击锁定文件:', filePath);
			
			// 查找该文件是否已经在某个标签页中打开
			const existingLeaf = this.findLeafByFilePath(filePath);
			
			console.log('[LockPin插件] 锁定文件映射表中的标签页:', existingLeaf ? (existingLeaf as any).id : 'not found');
			
			// 如果找到已打开的标签页，激活它并阻止默认行为
			if (existingLeaf) {
				event.preventDefault();
				event.stopPropagation();
				
				// 激活找到的标签页
				this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
				console.log('[LockPin插件] 已激活现有标签页:', (existingLeaf as any).id);
				return;
			}
			
			console.log('[LockPin插件] 未找到锁定文件已打开的标签页，使用默认行为');
		}
		
		// 添加直接点击处理日志
		console.log('[LockPin插件] 直接点击处理器：检测到点击锁定文件:', filePath);
		const leafForLog = this.findLeafByFilePath(filePath);
		console.log('[LockPin插件] 直接点击处理器：锁定文件映射表中的标签页:', 
			leafForLog ? (leafForLog as any).id : 'not found');
		console.log('[LockPin插件] 直接点击处理器：未找到锁定文件已打开的标签页，使用默认行为');
	}

	// 从文件资源管理器项中获取文件路径
	private getFilePathFromFileExplorerItem(fileItem: HTMLElement): string | null {
		// 尝试从data-path属性获取
		let filePath = fileItem.getAttribute('data-path');
		
		// 如果没有data-path属性，尝试从内部元素获取
		if (!filePath) {
			const titleEl = fileItem.querySelector('.nav-file-title-content');
			if (titleEl && titleEl.textContent) {
				filePath = titleEl.textContent.trim();
			}
		}
		
		// 尝试从父元素的data-path属性获取
		if (!filePath && fileItem.parentElement) {
			filePath = fileItem.parentElement.getAttribute('data-path');
		}
		
		return filePath;
	}

	// 添加命令来打印已锁定标签页数据
	private addDebugCommands() {
		// 添加命令打印锁定标签页数据
		this.addCommand({
			id: 'print-locked-tabs-data',
			name: '打印已锁定标签页数据',
			callback: () => {
				this.printLockedTabsData();
			}
		});
	}

	// 打印已锁定标签页数据
	private printLockedTabsData() {
		// 打印锁定文件集合
		console.log('===== 已锁定文件列表 =====');
		console.log(Array.from(this.lockedFileSet));
		
		// 打印锁定标签页映射
		console.log('===== 锁定标签页映射 =====');
		const mappingData = Array.from(this.lockedLeafMap.entries()).map(([path, leaf]) => {
			return {
				filePath: path,
				leafId: (leaf as any).id || 'unknown',
				viewType: leaf.view ? leaf.view.getViewType() : 'unknown',
				isValid: this.isLeafValid(leaf)
			};
		});
		console.log(mappingData);
		
		// 打印设置中保存的数据
		console.log('===== 设置中保存的锁定文件 =====');
		console.log(this.settings.lockedFiles);
		
		// 创建通知
		new Notice(`已在控制台打印锁定标签页数据，共 ${this.lockedFileSet.size} 个锁定文件`);
		
		// 检查设置中的数据格式
		if (this.settings.lockedFiles.length > 0) {
			const firstItem = this.settings.lockedFiles[0];
			if (typeof firstItem === 'string') {
				console.log('警告: 设置中的锁定文件仍然是旧格式（字符串数组）');
			} else {
				console.log('设置中的锁定文件是新格式（对象数组）');
			}
		}
		
		// 强制转换并保存为新格式
		this.forceConvertToNewFormat();
	}

	// 添加强制转换为新格式的方法
	private async forceConvertToNewFormat() {
		console.log('开始强制转换锁定文件格式...');
		
		// 创建新的锁定文件信息数组
		const updatedLockedFiles: LockedFileInfo[] = [];
		
		// 遍历当前锁定的文件集合
		for (const filePath of this.lockedFileSet) {
			// 获取对应的标签页
			const leaf = this.lockedLeafMap.get(filePath);
			
			// 创建锁定文件信息对象
			const fileInfo: LockedFileInfo = {
				path: filePath,
				viewType: leaf?.view ? leaf.view.getViewType() : undefined,
				lastLeafId: leaf ? (leaf as any).id : undefined
			};
			
			// 添加到更新后的数组中
			updatedLockedFiles.push(fileInfo);
			
			console.log(`转换文件: ${filePath} -> `, fileInfo);
		}
		
		// 更新设置
		this.settings.lockedFiles = updatedLockedFiles;
		
		// 保存设置
		await this.saveData(this.settings);
		
		console.log('锁定文件格式转换完成，已保存设置');
	}

	// 获取文件路径的辅助函数
	private getFilePathFromLockInfo(item: string | LockedFileInfo): string {
		return typeof item === 'string' ? item : item.path;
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


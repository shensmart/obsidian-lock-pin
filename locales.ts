export const translations = {
    en: {
        toggleLock: 'Toggle lock status',
        lock: 'Lock Pin',
        unlock: 'Unlock Pin',
        forceLock: 'Force lock mode',
        forceLockEnabled: 'Force lock mode enabled',
        forceLockDisabled: 'Force lock mode disabled',
        tabLocked: 'Tab locked pin',
        tabUnlocked: 'Tab unlocked pin',
        cannotCloseLocked: 'This tab is locked pin. Unlock it first to close.',
        openedInNewTab: 'File opened in a new tab because the current tab is locked',
        settings: {
            title: 'Lock Pin Settings',
            language: 'Language',
            languageDesc: 'Choose your preferred language',
            showMenuItems: 'Show menu items',
            showMenuItemsDesc: 'Show lock/unlock options in the context menu',
            showNotifications: 'Show notifications',
            showNotificationsDesc: 'Show notifications when locking/unlocking tabs',
            forceLockMode: 'Force lock mode',
            forceLockModeDesc: 'Enable stronger locking mechanism with a different icon'
        }
    },
    zh: {
        toggleLock: '切换锁定状态',
        lock: '固定标签页',
        unlock: '解除固定标签页',
        forceLock: '强制锁定模式',
        forceLockEnabled: '已启用强制锁定模式',
        forceLockDisabled: '已禁用强制锁定模式',
        tabLocked: '标签页已固定',
        tabUnlocked: '标签页已解除固定',
        cannotCloseLocked: '此标签页已固定，请先解除后再关闭。',
        openedInNewTab: '由于当前标签页已固定，文件已在新的标签页中打开',
        settings: {
            title: '标签页固定设置',
            language: '语言',
            languageDesc: '选择您偏好的语言',
            showMenuItems: '显示菜单项',
            showMenuItemsDesc: '在右键菜单中显示固定/解除固定选项',
            showNotifications: '显示通知',
            showNotificationsDesc: '固定/解除固定标签页时显示通知',
            forceLockMode: '强制固定模式',
            forceLockModeDesc: '启用更强的固定机制，使用不同的图标'
        }
    }
};

export function getTranslation(key: string, lang: string = 'en'): string {
    const keys = key.split('.');
    let value: any = translations[lang as keyof typeof translations];
    
    for (const k of keys) {
        if (value && typeof value === 'object') {
            value = value[k];
        } else {
            return key;
        }
    }
    
    return typeof value === 'string' ? value : key;
} 
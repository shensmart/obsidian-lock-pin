export const translations = {
    en: {
        toggleLock: 'Toggle lock status',
        lock: 'Lock',
        unlock: 'Unlock',
        forceLock: 'Force lock mode',
        forceLockEnabled: 'Force lock mode enabled',
        forceLockDisabled: 'Force lock mode disabled',
        tabLocked: 'Tab locked',
        tabUnlocked: 'Tab unlocked',
        cannotCloseLocked: 'This tab is locked. Unlock it first to close.',
        settings: {
            title: 'Lock Pin Settings',
            language: 'Language',
            languageDesc: 'Choose your preferred language',
            showNotifications: 'Show notifications',
            showNotificationsDesc: 'Show notifications when locking/unlocking tabs',
            forceLockMode: 'Force lock mode',
            forceLockModeDesc: 'Enable stronger locking mechanism with a different icon'
        }
    },
    zh: {
        toggleLock: '切换锁定状态',
        lock: '锁定',
        unlock: '解锁',
        forceLock: '强制锁定模式',
        forceLockEnabled: '已启用强制锁定模式',
        forceLockDisabled: '已禁用强制锁定模式',
        tabLocked: '标签页已锁定',
        tabUnlocked: '标签页已解锁',
        cannotCloseLocked: '此标签页已锁定，请先解锁后再关闭。',
        settings: {
            title: '标签页锁定设置',
            language: '语言',
            languageDesc: '选择您偏好的语言',
            showNotifications: '显示通知',
            showNotificationsDesc: '锁定/解锁标签页时显示通知',
            forceLockMode: '强制锁定模式',
            forceLockModeDesc: '启用更强的锁定机制，使用不同的图标'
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
// Run after npm run build. Uses an isolated Obsidian stub; never opens a vault.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const timers = new Map();
const listeners = new Set();
let observer;
let lastIcon;
let nextTimer = 0;
class Plugin {
  constructor(app) { this.app = app; this.cleanups = []; }
  async loadData() { return { lockedFiles: [], showNotifications: false }; }
  async saveData() {}
  register(fn) { this.cleanups.push(fn); }
  registerEvent() {}
  registerDomEvent(target, name, fn) { listeners.add(fn); this.register(() => listeners.delete(fn)); }
  addCommand() {}
  addSettingTab() {}
  unload() { this.onunload(); this.cleanups.reverse().forEach(fn => fn()); }
}
class WorkspaceLeaf {
  constructor(file) { this.view = { file, getViewType: () => 'markdown' }; this.parent = 'group'; }
  async openFile(file) { this.view.file = file; return this; }
  detach() { this.detached = true; }
}
const originalOpenFile = WorkspaceLeaf.prototype.openFile;
const originalDetach = WorkspaceLeaf.prototype.detach;
const document = {
  querySelectorAll: () => [],
  querySelector: () => ({}),
  createElement: () => ({ style: {}, addEventListener() {} }),
};
const obsidian = {
  Plugin, WorkspaceLeaf, PluginSettingTab: class {}, Notice: class {},
  setIcon: (el, name) => { lastIcon = name; },
};
const sandbox = {
  module: { exports: {} }, require: id => { assert.equal(id, 'obsidian'); return obsidian; },
  navigator: { language: 'en' }, document, setTimeout,
  window: {
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: id => timers.delete(id),
  },
  MutationObserver: class {
    constructor(callback) { this.callback = callback; this.connected = false; observer = this; }
    observe() { this.connected = true; }
    disconnect() { this.connected = false; }
  },
  console: { log() {}, error: console.error },
};
vm.runInNewContext(fs.readFileSync(path.join(root, 'main.js'), 'utf8'), sandbox);
const LockPin = sandbox.module.exports.default;
(async () => {
  const locked = { path: 'locked.md' }, other = { path: 'other.md' };
  const leaf = new WorkspaceLeaf(locked);
  const leaves = [leaf];
  let active;
  const app = { workspace: {
    onLayoutReady() {}, on() {}, iterateAllLeaves: fn => leaves.forEach(fn),
    getLeaf: () => { const created = new WorkspaceLeaf(null); leaves.push(created); return created; },
    setActiveLeaf: next => { active = next; },
  } };
  const plugin = new LockPin(app);
  plugin.updateTabIcons = () => {};
  await plugin.onload();
  plugin.lockedFileSet.add(locked.path);
  plugin.lockedLeafMap.set(locked.path, leaf);
  const opened = await leaf.openFile(other);
  assert.notEqual(opened, leaf);
  assert.equal(leaf.view.file, locked, 'opening another file must preserve the locked tab');
  assert.equal(opened.view.file, other);
  assert.equal(await opened.openFile(locked), leaf);
  assert.equal(active, leaf, 'reopening a locked note must activate its existing tab');
  assert.equal(leaves.length, 2, 'reopening must not create another tab');
  leaf.detach();
  assert.equal(leaf.detached, undefined, 'locked tab must reject close');
  let appended;
  const status = { appendChild: el => { appended = el; } };
  plugin.addLockIconToTab({ classList: { contains: () => false }, querySelector: selector => selector.includes('status-container') ? status : null }, locked.path);
  assert.equal(lastIcon, 'shield-check');
  assert.equal(appended.className, 'lock-icon');
  [...timers.values()][0]();
  plugin.updateTabIcons = () => assert.equal(observer.connected, false, 'disconnect observer while modifying tab DOM');
  observer.callback();
  assert.equal(observer.connected, true);
  plugin.unload();
  assert.equal(WorkspaceLeaf.prototype.openFile, originalOpenFile);
  assert.equal(WorkspaceLeaf.prototype.detach, originalDetach);
  assert.equal(listeners.size, 0, 'unload must remove registered DOM listeners');
  assert.equal(timers.size, 0, 'unload must cancel pending observer setup');
  assert.equal(observer.connected, false);
  leaf.detach();
  assert.equal(leaf.detached, true, 'unload must restore normal close behavior');
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json')));
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
  const versions = JSON.parse(fs.readFileSync(path.join(root, 'versions.json')));
  assert.equal(pkg.version, manifest.version);
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(versions[manifest.version], manifest.minAppVersion);
  console.log('PASS: locked tabs, reuse, shield icon, observer cleanup, unload restoration, release metadata');
})().catch(error => { console.error(error); process.exitCode = 1; });

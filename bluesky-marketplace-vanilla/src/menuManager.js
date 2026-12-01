/**
 * MenuManager — framework-free controller equivalent of the React
 * MenuManagerModal + its callback wiring.
 *
 * It produces a dialog descriptor in the format menu.js consumes
 * (`compile()` → { modal, id, nav, onhelp }) and self-manages a Bootstrap
 * modal: building the markup, binding one delegated event handler, and
 * re-rendering in place after each action.
 *
 * Dependencies are injected (so the package has no hard link to the host
 * app's source files):
 *   { mMenu, hiddenStore, getT }
 *
 * Data is read live from the injected `mMenu`:
 *   - sections  ← mMenu.mainMenu
 *   - hiddenSet ← mMenu._getHiddenSet()
 * Actions call mMenu.recreateMenuObject(), mMenu._findTabById(),
 * mMenu.injectTabButton() and persist hidden state via hiddenStore — matching
 * the behaviour of the previous React integration in init/marketplace.js.
 *
 * Importing a dialog file goes through the main process (customDialogs:import, assets/js/main/customDialogsHost.js):
 * the window may not write .js files into the custom dialogs folder.
 */

const templates = require('./templates');
const {flattenItems, collectMenus, makeUniqueId} = require('./menuUtils');
// BlueSkyJS Phase 2: files go through the main process (the custom dialogs folder may be listed and its
// dialogs deleted), dialogs through the app's remoteCompat; the custom menu store is mMenu.customMenuStore
const fs = global.requireFromRoot("assets/js/utils/fileBridge");
const path = require("path");
const {dialog, getCurrentWindow} = global.requireFromRoot("assets/js/utils/remoteCompat");

const MODAL_ID = templates.MODAL_ID;
const BODY_ID = templates.BODY_ID;

const hasDom = () => typeof document !== 'undefined';
const jq = () => (typeof window !== 'undefined' && window.$) ? window.$ : null;
const bs = () => (typeof window !== 'undefined' && window.bootstrap) ? window.bootstrap : null;

/** Escape a value for use inside a `[attr="..."]` CSS selector. */
function cssAttrEscape(value) {
    return String(value === undefined || value === null ? '' : value).replace(/(["\\])/g, '\\$1');
}

/** UI-only state, reset each time the dialog closes. */
const freshUi = () => ({
    activeTab: 'menus',       // 'menus' | 'custom'
    openPopover: null,        // 'add:<itemId>' | 'more:<itemId>' | 'group:<groupId>'
    newTabFormOpen: false,
    newGroupFormOpen: false,
    renameTabOpen: false,
    renameGroupId: null,
    menuFilter: '',
    lastCheckedAt: null,      // Date the custom dialogs folder was last scanned
    flash: null,              // {path, kind: 'updated' | 'imported'}: highlights a dialog row after an import/reload
    pendingInstallItemId: null, // "+ New tab…" from a dialog's Add to menu: add the dialog to the new tab
});

class MenuManager {
    constructor(deps = {}) {
        this.configure(deps);

        // UI-only state (mirrors React useState)
        this.activeSectionId = null;
        this.openSubmenuIds = new Set();
        this.ui = freshUi();

        // Cache for collectCustomMenus() to avoid repeated work. Call
        // invalidateCollectMenus() to force a refresh when underlying
        // data changes.
        this._collectCustomMenusCache = null;

        this._t = null;
        this._bound = false;
        this._dirty = false;
    }

    /** (Re)assign injected dependencies. */
    configure(deps = {}) {
        if ('mMenu' in deps) this.mMenu = deps.mMenu;
        if ('hiddenStore' in deps) this.hiddenStore = deps.hiddenStore;
        if ('getT' in deps) {
            this.getT = deps.getT;
            this._t = null; // re-resolve lazily
        }
        return this;
    }

    /** Translation function for the 'menu' namespace (falls back to identity). */
    get t() {
        if (!this._t) {
            this._t = (typeof this.getT === 'function') ? this.getT('menu') : ((key) => key);
        }
        return this._t;
    }

    // ── Data access ─────────────────────────────────────────────────────────

    getSections() {
        return (this.mMenu && this.mMenu.mainMenu) || [];
    }

    _buildContext() {
        const sections = this.getSections();
        // Open on the first tab rather than an empty page
        if (!sections.some((s) => s.id === this.activeSectionId)) {
            this.activeSectionId = sections.length ? sections[0].id : null;
        }
        return {
            sections,
            hiddenSet: this.mMenu._getHiddenSet(),
            activeSectionId: this.activeSectionId,
            openSubmenuIds: this.openSubmenuIds,
            customMenus: this.collectCustomMenus(),
            t: this.t,
            mMenu: this.mMenu,
            manager: this,
            ui: this.ui,
        };
    }

    _findItemById(itemId) {
        const customFiles = this.collectCustomMenus()
        return customFiles.find(i => i.id === itemId);
    }

    // ── menu.js dialog descriptor ─────────────────────────────────────────────

    compile() {
        return {
            ...this.getBuiltinModalDescriptor(),
            onhelp: {
                title: 'Menu Manager',
                r_help: '',
                body: 'Show or hide dialogs in the menus, add your own tabs and groups, and install custom dialogs.',
            },
            nav: {
                name: 'Menu Manager',
                icon: 'fas fa-bars',
                datasetRequired: false,
                modal: MODAL_ID,
            },
        };
    }

    /**
     * Descriptor consumed by the host's Menu._createBuiltinModals(): the same
     * { id, modal, onshow } shape as the other built-in dialogs, so the modal is
     * appended and wired through the host's standard appendItemToDOM() pipeline
     * (and rebuilt on every recreateMenuObject()). Intentionally omits `onhelp`
     * and `nav` to match the sibling modals and avoid the host help-popover
     * wiring (setupHelpPopover) running against a non-existent help button.
     */
    getBuiltinModalDescriptor() {
        return {
            id: MODAL_ID,
            onshow: undefined,
            onclick: 'global.menuManager.open()'
        };
    }

    // ── Rendering / lifecycle ────────────────────────────────────────────────

    /** Re-render the modal content in place from the latest data. */
    _refresh() {
        if (!hasDom()) return;
        const body = document.getElementById(BODY_ID);
        if (body) body.innerHTML = templates.renderBody(this._buildContext());
        this._afterRender();
    }

    /** Focus the field a form or pop-up asks for, and re-apply the dialog filter. */
    _afterRender() {
        if (!hasDom()) return;
        const modal = document.getElementById(MODAL_ID);
        if (!modal) return;
        const focusTarget = modal.querySelector('[autofocus]');
        if (focusTarget) {
            focusTarget.focus();
            if (typeof focusTarget.select === 'function' && focusTarget.value) focusTarget.select();
        }
        this._applyMenuFilter();
    }

    open() {
        if (!hasDom()) return undefined;
        let el = document.getElementById(MODAL_ID);
        this.invalidateCollectMenus();
        this.ui.lastCheckedAt = new Date();
        if (!el) {
            // Normally the host creates the modal via Menu._createBuiltinModals()
            // (see getBuiltinModalDescriptor). This is a defensive fallback for
            // the case where open() is somehow called before the menu was built.
            const html = templates.renderModalShell(this._buildContext());
            const $ = jq();
            if ($) $(document.body).append(html);
            else document.body.insertAdjacentHTML('beforeend', html);
            el = document.getElementById(MODAL_ID);
            this._afterRender();
        } else {
            this._refresh();
        }
        this._bindEvents();
        this._show(el);
        return el;
    }

    close() {
        if (!hasDom()) return;
        this._hide(document.getElementById(MODAL_ID));
    }

    _show(el) {
        const $ = jq();
        if ($ && $.fn && $.fn.modal) {
            $(`#${MODAL_ID}`).modal('show');
            return;
        }
        const bootstrap = bs();
        if (bootstrap && bootstrap.Modal && el) {
            bootstrap.Modal.getOrCreateInstance(el).show();
            return;
        }
        if (el) {
            el.classList.add('show');
            el.style.display = 'block';
        }
    }

    _hide(el) {
        const $ = jq();
        if ($ && $.fn && $.fn.modal) {
            $(`#${MODAL_ID}`).modal('hide');
            return;
        }
        const bootstrap = bs();
        if (bootstrap && bootstrap.Modal && el) {
            const inst = bootstrap.Modal.getInstance(el) || bootstrap.Modal.getOrCreateInstance(el);
            inst.hide();
            return;
        }
        if (el) {
            el.classList.remove('show');
            el.style.display = 'none';
        }
    }

    // ── Events (single delegated handler) ─────────────────────────────────────

    _bindEvents() {
        const $ = jq();
        if (this._bound || !$) return;
        const self = this;
        // Delegate on document so it survives body re-renders and recreateMenuObject.
        $(document).on('click', `#${MODAL_ID} [data-action]`, function (e) {
            e.preventDefault();
            self._handleAction(this);
        });
        // Enter in a text field triggers its button (data-submit-action on the input).
        $(document).on('keydown', `#${MODAL_ID} input[data-submit-action]`, function (e) {
            if (e.key !== 'Enter') return;
            e.preventDefault();
            const sectionId = this.getAttribute('data-section-id');
            const selector = `#${MODAL_ID} button[data-action="${this.getAttribute('data-submit-action')}"]`
                + (sectionId ? `[data-section-id="${cssAttrEscape(sectionId)}"]` : '');
            const button = document.querySelector(selector);
            if (button) $(button).trigger('click');
        });
        // Filters: the dialog filter (Menus tab) and the "Find a menu…" box in Add to menu
        $(document).on('input', `#${MODAL_ID} input[data-role="menu-filter"]`, function () {
            self.ui.menuFilter = this.value;
            self._applyMenuFilter();
        });
        $(document).on('input', `#${MODAL_ID} input[data-role="popover-filter"]`, function () {
            const q = this.value.trim().toLowerCase();
            const popover = this.closest('.mm-popover');
            if (!popover) return;
            popover.querySelectorAll('.mm-opt[data-label]').forEach((opt) => {
                opt.style.display = !q || opt.getAttribute('data-label').includes(q) ? '' : 'none';
            });
        });
        // A click outside an open pop-up list closes it. Only the list is removed (no re-render), so the
        // button that was clicked still receives its click.
        $(document).on('mousedown', function (event) {
            if (!self.ui.openPopover) return;
            if (event.target.closest && event.target.closest('.mm-popover, [data-action="toggle-popover"]')) return;
            self.ui.openPopover = null;
            document.querySelectorAll(`#${MODAL_ID} .mm-popover`).forEach((p) => p.remove());
            document.querySelectorAll(`#${MODAL_ID} [data-action="toggle-popover"]`).forEach((b) => {
                b.classList.remove('on');
                b.setAttribute('aria-expanded', 'false');
            });
        });
        // Rebuild the host menu (nav) once the dialog has fully closed and
        // Bootstrap has removed its backdrop. Deferring avoids tearing down the
        // open modal mid-interaction (which would orphan the modal backdrop).
        $(document).on('hidden.bs.modal', `#${MODAL_ID}`, function () {
            self._onHidden();
        });
        this._bound = true;
    }

    _handleAction(el) {
        const action = el.getAttribute('data-action');
        const itemId = el.getAttribute('data-item-id');
        const sectionId = el.getAttribute('data-section-id');
        const filePath = el.getAttribute('data-file-path');
        const closesPopover = action !== 'toggle-popover';
        if (closesPopover) this.ui.openPopover = null;

        switch (action) {
            case 'select-tab':
                this.selectTab(el.getAttribute('data-tab'));
                break;
            case 'select-section':
                this.selectSection(sectionId);
                break;
            case 'toggle-popover':
                this.togglePopover(el.getAttribute('data-popover'));
                break;
            case 'toggle-submenu':
                this.toggleSubmenu(itemId);
                break;
            case 'toggle-visibility':
                this.toggleVisibility(itemId, el.getAttribute('data-hidden') !== 'true', sectionId);
                break;
            case 'remove-from-section':
                this.removeFromSection(sectionId, itemId);
                break;
            case 'install-to-section': {
                // target is "<sectionId>" or "<sectionId>::<groupId>"
                const [targetSectionId, targetGroupId] = String(el.getAttribute('data-target') || '')
                    .split(templates.INSTALL_TARGET_SEPARATOR);
                if (targetSectionId) this.installToSection(targetSectionId, itemId, targetGroupId);
                break;
            }
            case 'close-forms':
                this.closeForms();
                break;
            case 'open-new-tab-form':
                this._openForm({newTabFormOpen: true});
                break;
            case 'open-new-group-form':
                this._openForm({newGroupFormOpen: true});
                break;
            case 'open-rename-tab':
                this._openForm({renameTabOpen: true});
                break;
            case 'open-rename-group':
                this._openForm({renameGroupId: itemId});
                break;
            case 'add-group': {
                const input = this._findInput('new-group-label', sectionId);
                this.addCustomGroup(sectionId, input && input.value);
                break;
            }
            case 'rename-group': {
                const input = this._findInput('rename-group-label', sectionId);
                this.renameCustomGroup(sectionId, itemId, input && input.value);
                break;
            }
            case 'delete-group':
                this.deleteCustomGroup(sectionId, itemId);
                break;
            case 'delete-custom-menu':
                this.deleteCustomMenu(itemId, filePath);
                break;
            case 'reload-custom-menu':
                this.handleReloadDialog(itemId);
                break;
            case 'add-tab': {
                const input = this._findInput('new-tab-label');
                this.addCustomTab(input && input.value);
                break;
            }
            case 'new-tab-from-add':
                this.ui.activeTab = 'menus';
                this.ui.pendingInstallItemId = itemId;
                this._openForm({newTabFormOpen: true});
                break;
            case 'rename-tab': {
                const input = this._findInput('rename-tab-label', sectionId);
                this.renameCustomTab(sectionId, input && input.value);
                break;
            }
            case 'delete-tab':
                this.deleteCustomTab(sectionId);
                break;
            case 'choose-folder':
                this.setCustomDialogsFolder();
                break;
            case 'open-folder':
                this.mMenu.openUserDialogsFolder();
                break;
            case 'check-new':
                this.handleRefreshClick();
                break;
            case 'import-dialog':
                this.importDialog();
                break;
            default:
                if (closesPopover) this._refresh();
                break;
        }
    }

    handleReloadDialog(itemId, {flash = true} = {}) {
        const theItem = this._findItemById(itemId);
        if (!theItem) return;
        if (theItem.resolvedDialog) {
            jq() && jq()(`#${theItem.resolvedDialog.id}`).remove();
        }
        // Always drop the cached module, so the file is read again even if this row was never resolved here
        if (theItem.path && typeof global.dialogCacheClear === 'function') global.dialogCacheClear(theItem.path);
        this.mMenu.setResolvedObject(theItem)
        if (theItem.sectionIds.length > 0) {
            this._markDirty();
            theItem.sectionIds.forEach((sectionId) => {
                const dialogObj = this.mMenu._findDialogInTab(theItem.id, this.mMenu._findTabById(sectionId));
                if (dialogObj) {
                    dialogObj.resolvedDialog = theItem.resolvedDialog;
                    dialogObj.error = theItem.error;
                    dialogObj._label = undefined;
                }
            })
        }
        if (flash) this.ui.flash = {path: theItem.path, kind: 'updated'};
        this._refresh();
    }

    _findInput(role, sectionId = null) {
        if (!hasDom()) return null;
        const sectionFilter = sectionId ? `[data-section-id="${cssAttrEscape(sectionId)}"]` : '';
        return document.querySelector(`#${MODAL_ID} [data-role="${role}"]${sectionFilter}`);
    }

    /** Show or hide dialog rows in the Menus tab that match the filter text (DOM only, no re-render). */
    _applyMenuFilter() {
        if (!hasDom()) return;
        const modal = document.getElementById(MODAL_ID);
        if (!modal) return;
        const q = String(this.ui.menuFilter || '').trim().toLowerCase();
        let anyVisible = false;
        modal.querySelectorAll('.mm-list > [data-filter-item]').forEach((row) => {
            const show = !q || row.getAttribute('data-label').includes(q);
            row.style.display = show ? '' : 'none';
            anyVisible = anyVisible || show;
        });
        modal.querySelectorAll('[data-filter-group]').forEach((group) => {
            const groupMatch = !q || group.getAttribute('data-label').includes(q);
            let childMatch = false;
            group.querySelectorAll('[data-filter-item]').forEach((row) => {
                const show = groupMatch || row.getAttribute('data-label').includes(q);
                row.style.display = show ? '' : 'none';
                childMatch = childMatch || (!!q && row.getAttribute('data-label').includes(q));
            });
            group.style.display = groupMatch || childMatch ? '' : 'none';
            // While filtering, open the groups whose dialogs match
            const body = group.querySelector('.mm-group-body');
            if (body) body.style.display = q && childMatch ? 'block' : '';
            anyVisible = anyVisible || groupMatch || childMatch;
        });
        const empty = modal.querySelector('[data-role="filter-empty"]');
        if (empty) empty.style.display = q && !anyVisible ? '' : 'none';
    }

    // ── UI-only state changes ─────────────────────────────────────────────────

    selectTab(tab) {
        this.ui.activeTab = tab === 'custom' ? 'custom' : 'menus';
        this.ui.openPopover = null;
        this._resetForms();
        this._refresh();
    }

    selectSection(sectionId) {
        this.activeSectionId = sectionId;
        this._resetForms();
        this.ui.menuFilter = '';
        this._refresh();
    }

    toggleSubmenu(itemId) {
        if (this.openSubmenuIds.has(itemId)) this.openSubmenuIds.delete(itemId);
        else this.openSubmenuIds.add(itemId);
        this._refresh();
    }

    togglePopover(key) {
        this.ui.openPopover = this.ui.openPopover === key ? null : key;
        this._refresh();
    }

    _resetForms() {
        Object.assign(this.ui, {newTabFormOpen: false, newGroupFormOpen: false, renameTabOpen: false, renameGroupId: null});
    }

    _openForm(state) {
        this._resetForms();
        Object.assign(this.ui, state);
        this._refresh();
    }

    closeForms() {
        this._resetForms();
        this.ui.pendingInstallItemId = null;
        this._refresh();
    }

    // ── Data-changing actions (parity with init/marketplace.js) ───────────────

    toggleVisibility(itemId, hidden, sectionId=undefined) {
        if (itemId === MODAL_ID) {
            console.log('Menu manager cannot be hidden')
            return;
        }
        const hiddenSet = this.mMenu._getHiddenSet();
        hidden ? hiddenSet.add(itemId) : hiddenSet.delete(itemId)
        this.hiddenStore.set('hiddenMenuObjects', Array.from(hiddenSet.values()));

        const customMenuItem = this._findItemById(itemId);
        if (customMenuItem !== undefined) {
            customMenuItem.isHidden = hidden;
            customMenuItem.sectionIds.forEach((menuSectionId) => {
                const menuItem = this.mMenu.findDialogById(itemId, menuSectionId)
                if (menuItem) menuItem.isHidden = hidden
            })
        } else {
            const dialog = this.mMenu.findDialogById(itemId);
            if (dialog) {
                dialog.isHidden = hidden;
            }
        }

        this._markDirty();
        this._refresh();
    }

    customMenuToJson(menuStructure) {
        return menuStructure.map(i => {
            const tab = {id: i.id};
            // User-created tabs keep their label; icon is kept for any tab that has one.
            if (i.isCustomTab) {
                tab.isCustomTab = true;
                tab.label = i.label;
            }
            if (i.icon) tab.icon = i.icon;
            const dialogToJson = btn => ({id: btn.id, path: btn._relativePath || btn.path});
            tab.buttons = (i.buttons || []).map(btn => {
                if (!Array.isArray(btn.children)) return dialogToJson(btn);
                // Button group (dropdown) created in the menu manager
                const group = {id: btn.id, label: btn.label};
                if (btn.icon) group.icon = btn.icon;
                group.children = btn.children.map(dialogToJson);
                return group;
            });
            return tab;
        })
    }

    /** Persist `mMenu.customMenu` to the custom dialogs store and reload the host menu data. */
    _saveCustomMenu() {
        const customMenuStore = this.mMenu.customMenuStore;
        customMenuStore.set('menu', this.customMenuToJson(this.mMenu.customMenu));
        this.mMenu.initMenus();
        this.invalidateCollectMenus();
        this._markDirty();
    }

    _requireCustomFolder() {
        if (this.mMenu.customMenuStore) return true;
        dialog.showErrorBox('Menu Manager', 'Choose a custom dialogs folder first (Custom dialogs tab). Your tabs and groups are saved there.');
        return false;
    }

    /** Create a new, empty user tab with the given label and select it. */
    addCustomTab(label) {
        label = String(label || '').trim();
        if (!label || !this._requireCustomFolder()) return;
        const takenIds = [...this.getSections(), ...this.mMenu.customMenu].map(i => i.id);
        const id = makeUniqueId('custom-tab', label, takenIds);
        this.mMenu.customMenu.push({id, label, isCustomTab: true, buttons: []});
        this._saveCustomMenu();
        this.activeSectionId = id;
        this._resetForms();
        // Came from a dialog's "Add to menu → + New tab…": put that dialog in the new tab
        const pending = this.ui.pendingInstallItemId;
        this.ui.pendingInstallItemId = null;
        if (pending && this._findItemById(pending)) {
            this.installToSection(id, pending);
        } else {
            this._refresh();
        }
        return id;
    }

    renameCustomTab(sectionId, label) {
        label = String(label || '').trim();
        const tab = this.mMenu.customMenu.find(i => i.id === sectionId && i.isCustomTab);
        this._resetForms();
        if (!label || !tab || tab.label === label) {
            this._refresh();
            return;
        }
        tab.label = label;
        this._saveCustomMenu();
        this._refresh();
    }

    /** Add an empty button group (a dropdown button) to a section; custom dialogs are installed into it. */
    addCustomGroup(sectionId, label) {
        label = String(label || '').trim();
        if (!sectionId || !label || !this._requireCustomFolder()) return;
        const customMenu = this.mMenu.customMenu;
        let tab = customMenu.find(i => i.id === sectionId);
        if (!tab) {
            tab = {id: sectionId, buttons: []};
            customMenu.push(tab);
        }
        const takenIds = this.getSections().flatMap(s => flattenItems(s.buttons || [])).map(b => b.id);
        const id = makeUniqueId('custom-group', label, takenIds);
        tab.buttons.push({id, label, children: []});
        this._saveCustomMenu();
        this.openSubmenuIds.add(id);
        this._resetForms();
        this._refresh();
        return id;
    }

    _findCustomGroup(sectionId, groupId) {
        const tab = this.mMenu.customMenu.find(i => i.id === sectionId);
        const index = tab ? tab.buttons.findIndex(b => b.id === groupId && Array.isArray(b.children)) : -1;
        return {tab, index, group: index > -1 ? tab.buttons[index] : undefined};
    }

    renameCustomGroup(sectionId, groupId, label) {
        label = String(label || '').trim();
        const {group} = this._findCustomGroup(sectionId, groupId);
        this._resetForms();
        if (!label || !group || group.label === label) {
            this._refresh();
            return;
        }
        group.label = label;
        this._saveCustomMenu();
        this._refresh();
    }

    /** Delete a button group created in the menu manager. Its dialogs stay in the custom dialogs folder. */
    deleteCustomGroup(sectionId, groupId) {
        const {tab, index, group} = this._findCustomGroup(sectionId, groupId);
        if (!group) {
            console.error('MenuManager: button group not found in the custom menu', {sectionId, groupId});
            this._refresh();
            return;
        }
        const count = group.children.length;
        if (dialog.showMessageBoxSync(getCurrentWindow(), {
            type: 'warning',
            buttons: ['Cancel', 'Delete group'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            message: `Delete the group "${group.label}"?`,
            detail: count > 0
                ? `The ${count === 1 ? 'dialog' : `${count} dialogs`} in it leave this menu. Their files stay in your custom dialogs folder, so you can add them back later.`
                : 'The group is empty.',
        }) !== 1) {
            this._refresh();
            return;
        }
        tab.buttons.splice(index, 1);
        this.openSubmenuIds.delete(groupId);
        this._saveCustomMenu();
        this._refresh();
    }

    /** Remove a user tab. Its dialogs stay in the custom dialogs folder and can be installed elsewhere. */
    deleteCustomTab(sectionId) {
        const customMenu = this.mMenu.customMenu;
        const index = customMenu.findIndex(i => i.id === sectionId && i.isCustomTab);
        if (index === -1) return;
        const tab = customMenu[index];
        if (dialog.showMessageBoxSync(getCurrentWindow(), {
            type: 'warning',
            buttons: ['Cancel', 'Delete tab'],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            message: `Delete the tab "${tab.label}"?`,
            detail: 'Its dialogs leave the menu. Their files stay in your custom dialogs folder, so you can add them to another tab.',
        }) !== 1) {
            return;
        }
        customMenu.splice(index, 1);
        this._saveCustomMenu();
        if (this.activeSectionId === sectionId) this.activeSectionId = null;
        this._refresh();
    }

    /** Remove a dialog from a tab's buttons and from any button group (children) in it. */
    _removeDialogFromTab(tab, itemId) {
        if (!tab || !Array.isArray(tab.buttons)) return;
        const idx = tab.buttons.findIndex((b) => b.id === itemId && !Array.isArray(b.children));
        if (idx > -1) tab.buttons.splice(idx, 1);
        tab.buttons.forEach((b) => {
            if (!Array.isArray(b.children)) return;
            const childIdx = b.children.findIndex((c) => c.id === itemId);
            if (childIdx > -1) b.children.splice(childIdx, 1);
        });
    }

    removeFromSection(sectionId, itemId, options = {skipRefresh: false}) {
        const customMenuStore = this.mMenu.customMenuStore
        const currentCustomMenu = this.mMenu.customMenu
        this._removeDialogFromTab(currentCustomMenu.find(i => i.id === sectionId), itemId)
        const newMenu = this.customMenuToJson(currentCustomMenu);
        customMenuStore.set('menu', newMenu);
        this._removeDialogFromTab(this.mMenu._findTabById(sectionId), itemId)
        if (!options.skipRefresh) {
            this.mMenu.initMenus()
            this.invalidateCollectMenus()
            this._markDirty();
            this._refresh();
        }
    }

    _injectCustomButton(tabId, buttonConfig, groupId = undefined) {
        const customMenuStore = this.mMenu.customMenuStore
        const currentCustomMenu = this.mMenu.customMenu
        const customTabIndex = currentCustomMenu.findIndex(i => i.id === tabId)
        if (groupId) {
            const group = customTabIndex > -1 && currentCustomMenu[customTabIndex].buttons
                .find(btn => btn.id === groupId && Array.isArray(btn.children));
            if (!group) {
                console.error('Button group not found in custom menu', {tabId, groupId});
                return;
            }
            if (group.children.some(child => child.id === buttonConfig.id)) {
                console.warn('Button is in this group already')
            } else {
                group.children.push(buttonConfig)
            }
        } else if (customTabIndex > -1) {
            const existingButtonIndex = currentCustomMenu[customTabIndex].buttons.findIndex(btn => {
                return btn.id === buttonConfig.id;
            });
            if (existingButtonIndex === -1) {
                currentCustomMenu[customTabIndex].buttons.push(buttonConfig)
            } else {
                console.warn('Button is there already')
            }
        } else {
            currentCustomMenu.push({ id: tabId, buttons: [buttonConfig] })
        }
        const newMenu = this.customMenuToJson(currentCustomMenu);
        customMenuStore.set('menu', newMenu);

        this.mMenu.initMenus()
        // Underlying custom-menu data changed — invalidate cache so
        // subsequent calls to collectCustomMenus() return fresh data.
        this.invalidateCollectMenus();
    }

    installToSection(sectionId, itemId, groupId = undefined) {
        const item = this._findItemById(itemId);
        if (item) {
            if (!this._requireCustomFolder()) return;
            this._injectCustomButton(sectionId, item, groupId)
            this._markDirty();
            this._refresh();
        } else {
            console.error('MenuManager: custom dialog not found', {sectionId, itemId})
            this._refresh();
        }
    }

    deleteCustomMenu(itemId, filePath) {
        if (dialog.showMessageBoxSync(getCurrentWindow(), {
            type: "warning",
            buttons: ["Cancel", "Delete file"],
            defaultId: 0,
            cancelId: 0,
            noLink: true,
            message: `Delete ${path.basename(filePath || '')}?`,
            detail: `The file is deleted from your custom dialogs folder and the dialog leaves every menu it is in.\n\n${filePath}`,
        }) !== 1) {
            this._refresh();
            return
        }

        try {
            fs.unlinkSync(filePath);
            const theItem = this._findItemById(itemId);
            if (theItem) {
                theItem.sectionIds.forEach((sectionId) => {
                    this.removeFromSection(sectionId, itemId, {skipRefresh: true});
                })
            }
            this.mMenu.initMenus()
            // Cache invalidation: we've removed items from the sections.
            this.invalidateCollectMenus();
            this._markDirty();
            this._refresh();
        } catch (err) {
            console.error('deleteCustomMenu unlink failed', err);
            dialog.showErrorBox('Menu Manager', `Couldn't delete ${filePath}: ${err.message}`);
        }
    }

    /**
     * Import a dialog file: main shows the file picker, asks Cancel/Replace when the file is already in the
     * folder and copies it there (with a same-name .svg icon). A replaced (or re-picked) dialog is reloaded
     * automatically; a new one is shown as "Imported just now", ready to be added to a menu.
     */
    async importDialog() {
        let result;
        try {
            const ipc = global.requireFromRoot('assets/js/utils/ipcCompat').getIpcRenderer();
            result = await ipc.invoke('customDialogs:import');
        } catch (err) {
            console.error('MenuManager: import failed', err);
            dialog.showErrorBox('Import custom dialog', `The dialog couldn't be imported: ${err.message}`);
            return;
        }
        if (!result || result.canceled) return;
        if (result.noFolder) {
            dialog.showErrorBox('Import custom dialog', 'Choose a custom dialogs folder first.');
            return;
        }

        this.invalidateCollectMenus();
        this.ui.lastCheckedAt = new Date();
        const item = this.collectCustomMenus().find(i => templates.samePath(i.path, result.path));
        if (!item) {
            this._refresh();
            return;
        }
        if (result.replaced || result.sameFile) {
            this.handleReloadDialog(item.id);
        } else {
            // Resolve it now, so a dialog that fails to load shows its error straight away
            this.handleReloadDialog(item.id, {flash: false});
            this.ui.flash = {path: item.path, kind: 'imported'};
            this._refresh();
        }
    }

    /** Mark that a data change requires the host menu (nav) to be rebuilt on close. */
    _markDirty() {
        this._dirty = true;
    }

    /**
     * Runs when the modal has fully closed (Bootstrap `hidden.bs.modal`): resets
     * transient UI state and, if any data changed during the session, rebuilds
     * the host menu once. Safe here because the modal is closed and Bootstrap has
     * already removed its backdrop.
     */
    _onHidden() {
        this.activeSectionId = null;
        this.openSubmenuIds.clear();
        this.ui = freshUi();
        if (this._dirty) {
            this._dirty = false;
            this._recreateMenu();
        }
    }

    _recreateMenu() {
        if (this.mMenu && typeof this.mMenu.recreateMenuObject === 'function') {
            try {
                this.mMenu.recreateMenuObject();
                // Recompute custom menus after the host recreates the menu
                // object in case the operation changed customMenu data.
                this.invalidateCollectMenus();
            } catch (err) {
                console.error('MenuManager: recreateMenuObject failed', err);
            }
        }
    }

    // ── Global wiring ─────────────────────────────────────────────────────────

    registerGlobals(target) {
        const g = target
            || (typeof global !== 'undefined' ? global : (typeof window !== 'undefined' ? window : {}));
        g.openMenuManager = () => this.open();
        g.menuManager = this;
        return g;
    }

    /**
     * Collect custom menus and cache the result for subsequent calls.
     * If you need fresh data, call `invalidateCollectMenus()` before calling
     * this method (or pass true to the optional `noCache` flag).
     */
    collectCustomMenus(noCache = false) {
        if (!noCache && this._collectCustomMenusCache) return this._collectCustomMenusCache;

        const storeData = this.mMenu.customMenu
        const collected = collectMenus(storeData)
        const scanned = this.scanCustomDialogFiles()
        const rootDir = this.mMenu.mPlaceDir
        const result = scanned.map(f => {
            const installedItem = collected.find(i => i.item.path === f.path || i.item._relativePath === f.path)
            if (!installedItem) {
                f._relativePath = path.relative(rootDir, f.path)
                f.path = path.resolve(rootDir, f.path)
            }
            return {...f, ...installedItem?.item, sectionIds: installedItem?.sectionIds || []}
        })

        this._collectCustomMenusCache = result;
        return result
    }

    /** Manually invalidate the cached result of `collectCustomMenus()`. */
    invalidateCollectMenus() {
        this._collectCustomMenusCache = null;
    }

    scanCustomDialogFiles() {
        const mPlaceDir = this.mMenu.mPlaceDir
        if (!mPlaceDir) {
            return []
        }
        try {
            return fs.readdirSync(mPlaceDir)
                .filter(f => f.endsWith('.js'))
                .map(f => {
                    const result = this.mMenu.addIdToDialogItem(
                        f,
                        'custom-dialog',
                        mPlaceDir
                    )
                    result._baseName = path.basename(f, '.js')
                    // Same-name .svg next to the dialog. Kept in `img` (a file path);
                    // `icon` is a CSS class name everywhere else.
                    const iconPath = path.join(mPlaceDir, `${result._baseName}.svg`)
                    result.img = fs.existsSync(iconPath) ? iconPath : undefined
                    result.isCustom = true
                    return result
                });
        } catch (e) {
            return []
        }
    }

    setCustomDialogsFolder = () => {
        const sessionStore = global.sessionStore
        const _selectFolder = () =>{
            const selectedFolders = dialog.showOpenDialogSync(
                getCurrentWindow(),
                {
                    title: 'Choose your custom dialogs folder',
                    defaultPath: this.mMenu.mPlaceDir || sessionStore.get("HomeDir"),
                    properties: ['openDirectory', 'createDirectory', 'treatPackageAsDirectory', 'dontAddToRecent'],
                });
            return selectedFolders ? selectedFolders[0].replace("file://", "") : null;
        }
        const folderPath = _selectFolder();
        if (!folderPath) return;

        try {
            this.mMenu.mPlaceDir = folderPath
            // Invalidate cached custom-menus since the folder changed.
            this.invalidateCollectMenus();
            if (fs.existsSync(this.mMenu.mPlacePath)) {
                this._markDirty()
            } else {
                // Seed with the built-in tabs only; user tabs belong to the previous folder.
                const menuStructure = this.mMenu.mainMenu
                    .filter(tab => !tab.isCustomTab)
                    .map(({id, icon}) => ({id, icon, buttons: []}))
                this.mMenu.customMenuStore.set('menu', menuStructure)
            }
            // Load the new folder's custom menu now, so tabs/groups added next build on it
            this.mMenu.initMenus()
            this.ui.lastCheckedAt = new Date();
            this.ui.activeTab = 'custom';
            this._refresh();
        } catch (error) {
            console.error('Error creating file marketplace:', error);
        }
    }

    /** "Check for new dialogs": scan the custom dialogs folder again. */
    handleRefreshClick = () => {
        this.invalidateCollectMenus();
        this.ui.lastCheckedAt = new Date();
        this._refresh();
    }
}

module.exports = {MenuManager, MODAL_ID};

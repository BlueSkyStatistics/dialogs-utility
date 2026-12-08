/**
 * HTML template renderers for the Menu Manager (redesign, issue #1882). Each function returns an HTML string.
 *
 * Two tabs:
 *   Menus           for everyone: show or hide dialogs (switches), add tabs and button groups.
 *   Custom dialogs  for dialog developers: the custom dialogs folder, importing, adding a dialog to menus.
 *
 * Interactions are wired with `data-action` / `data-*` attributes via a single delegated handler in the
 * controller (no inline onclick). Pop-up lists (Add to menu, the ⋯ menus) are rendered from controller state
 * (`openPopover`), so they survive the in-place re-render after every action.
 *
 * The render context (`ctx`) is:
 *   { sections, hiddenSet, activeSectionId, openSubmenuIds, customMenus, t, mMenu, ui }
 *   ui = { activeTab, openPopover, newTabFormOpen, newGroupFormOpen, renameTabOpen, renameGroupId,
 *          menuFilter, lastCheckedAt, flash }
 */

const {
    getItemIcon,
    getSectionName,
    flattenItems,
    findGroupOf,
    getCustomGroups,
} = require('./menuUtils');

/** Separates section id and group id in "Add to menu" targets. */
const INSTALL_TARGET_SEPARATOR = '::';

const MODAL_ID = 'menuManager';
const BODY_ID = 'menuManagerBody';

/** Escape text/attribute values for safe interpolation into HTML. */
function esc(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** Compare two file paths the way the OS does (case-insensitive on Windows). */
function samePath(a, b) {
    if (!a || !b) return false;
    const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');
    const isWin = typeof process !== 'undefined' && process.platform === 'win32';
    return isWin ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b);
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const uiOf = (ctx) => ctx.ui || {};

// ── Styles (scoped to the modal; colours come from the active theme's variables) ─────────────────────────

const STYLES = `
#${MODAL_ID} .modal-dialog{max-width:1120px}
#${MODAL_ID} .mm{--mm-primary:var(--dark,#2c3d51);--mm-header:var(--gray,#4a627c);--mm-accent:var(--orange-highlight,#fbb039);
  --mm-text:#1f2a37;--mm-muted:#5b6b7c;--mm-border:#d9dfe6;--mm-soft:#eef1f5;--mm-selected:#e3eaf2;--mm-bg:#f4f5f7;
  --mm-danger:#a12c2c;height:min(820px,90vh);display:flex;flex-direction:column;overflow:hidden;
  border:0;border-radius:8px}
/* custom.css gives every .modal-content a slate background and light text (!important): this dialog has a light body */
#${MODAL_ID} .modal-content.mm{background-color:var(--mm-bg)!important;color:var(--mm-text)!important}
#${MODAL_ID} .mm *{box-sizing:border-box}
#${MODAL_ID} .mm-header{background:var(--mm-header);padding:16px 24px 0;color:#fff;flex:none}
#${MODAL_ID} .mm-header-top{display:flex;align-items:center;justify-content:space-between}
#${MODAL_ID} .mm-header .modal-title{margin:0;font-size:20px;font-weight:600;color:#fff}
#${MODAL_ID} .mm-close{background:none;border:0;color:#fff;width:36px;height:36px;border-radius:6px}
#${MODAL_ID} .mm-close:hover{background:rgba(255,255,255,.12)}
#${MODAL_ID} .mm-subtitle{margin:2px 0 0;font-size:13px;color:#e4eaf0}
#${MODAL_ID} .mm-tabs{display:flex;gap:24px;margin-top:8px}
#${MODAL_ID} .mm-tab{background:none;border:0;border-bottom:3px solid transparent;color:#e4eaf0;font-size:14px;font-weight:500;padding:10px 2px}
#${MODAL_ID} .mm-tab.on{color:#fff;border-bottom-color:var(--mm-accent)}
#${MODAL_ID} .mm-body{flex:1;min-height:0;display:flex}
#${MODAL_ID} .mm-footer{flex:none;display:flex;align-items:center;gap:12px;padding:12px 24px;background:#fff;border-top:1px solid var(--mm-border);font-size:13px;color:var(--mm-muted)}
#${MODAL_ID} .mm-footer > span{flex:1}
#${MODAL_ID} .mm-btn-p,#${MODAL_ID} .mm-btn-s,#${MODAL_ID} .mm-btn-d{font-weight:600;border-radius:6px;display:inline-flex;align-items:center;gap:6px;white-space:nowrap;margin:0;text-transform:none;box-shadow:none}
#${MODAL_ID} .mm-btn-p{background:var(--mm-primary);border:1px solid var(--mm-primary);color:#fff}
#${MODAL_ID} .mm-btn-p:hover{filter:brightness(1.15);color:#fff}
#${MODAL_ID} .mm-btn-s{background:#fff;border:1px solid #b8c3cf;color:var(--mm-primary)}
#${MODAL_ID} .mm-btn-s:hover,#${MODAL_ID} .mm-btn-s.on{background:var(--mm-selected);color:var(--mm-primary)}
#${MODAL_ID} .mm-btn-d{background:#fff;border:1px solid #e3b5b5;color:var(--mm-danger)}
#${MODAL_ID} .mm-btn-d:hover{background:#fbeaea;color:var(--mm-danger)}
#${MODAL_ID} .mm-btn-xs{padding:3px 10px;font-size:12px;font-weight:500}
#${MODAL_ID} .mm-icon-btn{width:34px;height:34px;flex:none;display:inline-flex;align-items:center;justify-content:center;border:1px solid transparent;background:none;border-radius:6px;color:var(--mm-header)}
#${MODAL_ID} .mm-icon-btn:hover,#${MODAL_ID} .mm-icon-btn.on{background:var(--mm-soft);border-color:var(--mm-border)}
#${MODAL_ID} .mm-eyebrow{margin:0;font-size:12px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--mm-muted)}
#${MODAL_ID} .mm-h2{margin:0;font-size:18px;font-weight:600;color:var(--mm-text)}
#${MODAL_ID} .mm-sub,#${MODAL_ID} .mm-help{margin:2px 0 0;font-size:12px;color:var(--mm-muted)}
#${MODAL_ID} .mm-count{font-size:12px;font-weight:500;color:var(--mm-muted);white-space:nowrap}
#${MODAL_ID} .mm-tag{font-size:11px;font-weight:600;color:var(--mm-primary);background:var(--mm-soft);border:1px solid var(--mm-border);border-radius:10px;padding:1px 8px;white-space:nowrap}
#${MODAL_ID} .mm input.form-control,#${MODAL_ID} .mm select.form-control{color:var(--mm-text)!important;background:#fff;border:1px solid #b8c3cf;border-radius:6px;padding:6px 10px;height:auto}
#${MODAL_ID} .mm-side{width:260px;flex:none;background:#fff;border-right:1px solid var(--mm-border);display:flex;flex-direction:column;gap:8px;padding:16px 12px;overflow-y:auto}
#${MODAL_ID} .mm-side-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px 4px 12px}
#${MODAL_ID} .mm-side-item{display:flex;align-items:center;gap:8px;width:100%;border:0;background:none;text-align:left;padding:8px 12px;border-radius:6px;font-size:14px;color:var(--mm-text)}
#${MODAL_ID} .mm-side-item:hover{background:var(--mm-soft)}
#${MODAL_ID} .mm-side-item.on{background:var(--mm-selected);font-weight:600}
#${MODAL_ID} .mm-side-item .mm-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#${MODAL_ID} .mm-content{flex:1;min-width:0;display:flex;flex-direction:column;gap:12px;padding:20px 24px;overflow-y:auto;overflow-x:hidden}
#${MODAL_ID} .mm-content-head{display:flex;align-items:center;gap:12px}
#${MODAL_ID} .mm-filter{width:220px!important}
#${MODAL_ID} .mm-list{display:flex;flex-direction:column;gap:8px}
#${MODAL_ID} .mm-inline-form{background:#fff;border:1px solid var(--mm-border);border-radius:8px;padding:12px;display:flex;flex-direction:column;gap:8px}
#${MODAL_ID} .mm-inline-row{display:flex;gap:8px;align-items:center}
#${MODAL_ID} .mm-inline-row .form-control{flex:1}
#${MODAL_ID} .mm-actions{display:flex;gap:8px;justify-content:flex-end}
#${MODAL_ID} .mm-label{font-size:13px;font-weight:600;color:var(--mm-text);margin:0}
#${MODAL_ID} .mm-group{background:#fff;border:1px solid var(--mm-border);border-radius:8px}
#${MODAL_ID} .mm-group-head{display:flex;align-items:center;gap:10px;padding:4px 8px 4px 4px;min-height:44px}
#${MODAL_ID} .mm-group-toggle{flex:1;min-width:0;display:flex;align-items:center;gap:10px;border:0;background:none;text-align:left;padding:8px 10px;border-radius:6px;font-size:14px;font-weight:600;color:var(--mm-text)}
#${MODAL_ID} .mm-group-toggle .fa-chevron-right,#${MODAL_ID} .mm-group-toggle .fa-chevron-down{width:12px;color:var(--mm-header)}
#${MODAL_ID} .mm-group-body{border-top:1px solid #e6eaef}
#${MODAL_ID} .mm-collapsed{display:none}
#${MODAL_ID} .mm-group-empty{margin:0;padding:10px 14px 10px 42px;font-size:12px;color:var(--mm-muted)}
#${MODAL_ID} .mm-item{display:flex;align-items:center;gap:12px;padding:6px 14px;min-height:44px;background:#fff}
#${MODAL_ID} .mm-list > .mm-item{border:1px solid var(--mm-border);border-radius:8px}
#${MODAL_ID} .mm-group-body .mm-item{padding-left:42px}
#${MODAL_ID} .mm-item.is-hidden{background:#f8f9fb}
#${MODAL_ID} .mm-item .mm-name{flex:1;min-width:0;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#${MODAL_ID} .mm-item.is-hidden .mm-name{color:var(--mm-muted)}
#${MODAL_ID} .mm-hidden-note{font-size:12px;margin-left:8px;color:var(--mm-muted)}
#${MODAL_ID} .mm-item-icon{width:18px;text-align:center;color:var(--mm-header);flex:none}
#${MODAL_ID} .mm-item-icon.btnimg,#${MODAL_ID} img.mm-item-icon{width:18px;height:18px;object-fit:contain}
#${MODAL_ID} .mm .form-switch{padding-left:0;margin:0;min-height:0;display:flex}
/* app-base.css makes .form-check .form-check-input absolute with a negative margin (Bootstrap 4 layout): keep it in the row */
#${MODAL_ID} .mm .form-switch .form-check-input{position:static;width:40px;height:22px;margin:0;float:none;cursor:pointer;border-color:#b8c3cf}
#${MODAL_ID} .mm .form-switch .form-check-input:checked{background-color:var(--mm-primary);border-color:var(--mm-primary)}
#${MODAL_ID} .mm .form-switch .form-check-input:disabled{opacity:.4;cursor:default}
#${MODAL_ID} .mm-pop-wrap{position:relative;flex:none}
#${MODAL_ID} .mm-popover{position:absolute;right:0;top:calc(100% + 4px);z-index:1060;background:#fff;border:1px solid var(--mm-border);border-radius:8px;box-shadow:0 10px 28px rgba(20,30,45,.2);padding:6px;display:flex;flex-direction:column;gap:1px;min-width:200px}
#${MODAL_ID} .mm-popover-add{width:280px}
#${MODAL_ID} .mm-popover-add .form-control{margin-bottom:4px}
#${MODAL_ID} .mm-options{max-height:300px;overflow-y:auto;display:flex;flex-direction:column;gap:1px}
#${MODAL_ID} .mm-opt{display:flex;align-items:center;gap:8px;width:100%;border:0;background:none;text-align:left;padding:7px 10px;border-radius:5px;font-size:13px;color:var(--mm-text)}
#${MODAL_ID} .mm-opt:hover:not(:disabled){background:var(--mm-selected)}
#${MODAL_ID} .mm-opt.sub{padding-left:28px;color:#3b4a5a}
#${MODAL_ID} .mm-opt:disabled{color:#7d8a99;cursor:default}
#${MODAL_ID} .mm-opt-note{margin-left:auto;font-size:12px}
#${MODAL_ID} .mm-opt.strong{font-weight:600;color:var(--mm-primary)}
#${MODAL_ID} .mm-opt.danger{color:var(--mm-danger)}
#${MODAL_ID} .mm-sep{height:1px;background:#e6eaef;margin:4px 0}
#${MODAL_ID} .mm-pane{flex:1;min-width:0;display:flex;flex-direction:column;gap:16px;padding:20px 24px;overflow-y:auto}
#${MODAL_ID} .mm-folder{background:#fff;border:1px solid var(--mm-border);border-radius:8px;padding:14px 16px;display:flex;align-items:center;gap:14px}
#${MODAL_ID} .mm-folder > .fas{font-size:24px;color:var(--mm-header)}
#${MODAL_ID} .mm-path{font-family:"JetBrains Mono",Consolas,monospace;font-size:13px;color:var(--mm-text);margin-top:2px;word-break:break-all}
#${MODAL_ID} .mm-toolbar{display:flex;align-items:center;gap:10px}
#${MODAL_ID} .mm-drow{display:flex;align-items:flex-start;gap:14px;background:#fff;border:1px solid var(--mm-border);border-radius:8px;padding:12px 14px}
#${MODAL_ID} .mm-drow.is-error{border-color:#e3b5b5}
#${MODAL_ID} .mm-drow.is-updated{border-color:#9cc5a8;box-shadow:0 0 0 3px #e3f1e7}
#${MODAL_ID} .mm-drow > .mm-item-icon{margin-top:3px}
#${MODAL_ID} .mm-drow-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:6px}
#${MODAL_ID} .mm-drow-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
#${MODAL_ID} .mm-drow-title .mm-name{font-size:14px;font-weight:600}
#${MODAL_ID} .mm-file{font-family:"JetBrains Mono",Consolas,monospace;font-size:12px;color:var(--mm-muted)}
#${MODAL_ID} .mm-status{font-size:11px;font-weight:600;border-radius:4px;padding:2px 7px;white-space:nowrap}
#${MODAL_ID} .mm-status.new{color:#7a4b00;background:#fff3dc;border:1px solid #f2c46b}
#${MODAL_ID} .mm-status.error{color:#8a1f1f;background:#fbeaea;border:1px solid #e3b5b5}
#${MODAL_ID} .mm-status.ok{color:#1e5a31;background:#e3f1e7;border:1px solid #9cc5a8}
#${MODAL_ID} .mm-chips{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
#${MODAL_ID} .mm-chip{display:inline-flex;align-items:center;gap:2px;font-size:12px;font-weight:500;color:var(--mm-primary);background:var(--mm-soft);border:1px solid var(--mm-border);border-radius:12px;padding:2px 4px 2px 10px}
#${MODAL_ID} .mm-chip button{border:0;background:none;color:var(--mm-muted);font-size:15px;line-height:1;width:20px;height:20px;border-radius:10px;padding:0}
#${MODAL_ID} .mm-chip button:hover{background:#dfe5ec;color:var(--mm-text)}
#${MODAL_ID} .mm-error-text{font-size:12px;color:var(--mm-muted);user-select:text}
#${MODAL_ID} .mm-error-text summary{color:var(--mm-primary);cursor:pointer;font-weight:600;margin-top:2px}
#${MODAL_ID} .mm-error-text pre{white-space:pre-wrap;font-size:11px;margin:6px 0 0;color:var(--mm-text);background:var(--mm-soft);padding:8px;border-radius:6px;user-select:text}
#${MODAL_ID} .mm-empty{font-size:13px;color:var(--mm-muted);margin:0}
#${MODAL_ID} .mm-setup{max-width:400px;margin:24px auto;background:#fff;border:1px solid var(--mm-border);border-radius:10px;padding:24px;display:flex;flex-direction:column;gap:14px}
#${MODAL_ID} .mm-setup > .fas{font-size:36px;color:var(--mm-header)}
#${MODAL_ID} .mm-steps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:12px}
#${MODAL_ID} .mm-steps li{display:flex;gap:12px;align-items:flex-start}
#${MODAL_ID} .mm-num{width:24px;height:24px;border-radius:12px;flex:none;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600;background:#fff;color:var(--mm-primary);border:1.5px solid #b8c3cf}
#${MODAL_ID} .mm-num.on{background:var(--mm-primary);border-color:var(--mm-primary);color:#fff}
#${MODAL_ID} .mm-steps b{font-size:13px}
`;

// ── Shared pieces ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Icon of a dialog item: a font-icon class (`icon`) or, failing that, an image
 * (`nav.img` / same-name .svg), resolved the same way the main menu does it.
 */
function renderItemIcon(item, ctx) {
    const icon = getItemIcon(item);
    if (icon) return `<i class="${esc(icon)} mm-item-icon" aria-hidden="true"></i>`;
    const nav = (item.resolvedDialog && item.resolvedDialog.nav) || {};
    const resolve = ctx.mMenu && ctx.mMenu._resolveNavImgUrl;
    const imgUrl = typeof resolve === 'function'
        ? resolve.call(ctx.mMenu, {img: nav.img || item.img}, item)
        : undefined;
    if (imgUrl) return `<img class="mm-item-icon" src="${esc(imgUrl)}" alt="" draggable="false">`;
    // user-installed dialog with no icon and no usable image: default icon
    if (item.isCustom) return `<i class="${esc((ctx.mMenu && ctx.mMenu.defaultCustomIcon) || 'icon-light-up')} mm-item-icon" aria-hidden="true"></i>`;
    return '<span class="mm-item-icon" aria-hidden="true"></span>';
}

/** A button that opens a pop-up list kept in controller state (`ui.openPopover === key`). */
function renderPopover(ctx, key, trigger, content, {label, className = 'mm-icon-btn', popClass = ''} = {}) {
    const open = uiOf(ctx).openPopover === key;
    return `<div class="mm-pop-wrap">
        <button type="button" class="${className} ${open ? 'on' : ''}" data-action="toggle-popover" data-popover="${esc(key)}"
            aria-haspopup="true" aria-expanded="${open ? 'true' : 'false'}"${label ? ` aria-label="${esc(label)}" title="${esc(label)}"` : ''}>
            ${trigger}
        </button>
        ${open ? `<div class="mm-popover ${popClass}">${content}</div>` : ''}
    </div>`;
}

const ELLIPSIS = '<i class="fas fa-ellipsis-h" aria-hidden="true"></i>';

function getErrorDetails(error) {
    const stack = Array.isArray(error?.stack)
        ? error.stack.map((line) => String(line))
        : (error?.stack ? String(error.stack).split(/\r?\n/) : []);
    const message = String(error?.message || stack[0] || error || 'Unable to load custom menu.');
    const stackLines = stack[0] === message ? stack.slice(1) : stack;

    return {
        message,
        stack: stackLines.join('\n') || 'No stack trace is available.',
    };
}

// ── Header and footer ─────────────────────────────────────────────────────────────────────────────────────

function renderHeader(ctx) {
    const tab = uiOf(ctx).activeTab;
    const count = (ctx.customMenus || []).length;
    const subtitle = tab === 'custom'
        ? 'For dialog developers: install and test custom dialogs before sharing them.'
        : 'Choose which dialogs appear in the BlueSky menus.';
    return `<div class="mm-header">
        <div class="mm-header-top">
            <h5 class="modal-title" id="${MODAL_ID}Label">Menu Manager</h5>
            <button type="button" class="mm-close" data-bs-dismiss="modal" aria-label="Close"><i class="fas fa-times" aria-hidden="true"></i></button>
        </div>
        <p class="mm-subtitle">${subtitle}</p>
        <div class="mm-tabs" role="tablist">
            <button type="button" role="tab" class="mm-tab ${tab !== 'custom' ? 'on' : ''}" aria-selected="${tab !== 'custom'}"
                data-action="select-tab" data-tab="menus">Menus</button>
            <button type="button" role="tab" class="mm-tab ${tab === 'custom' ? 'on' : ''}" aria-selected="${tab === 'custom'}"
                data-action="select-tab" data-tab="custom">Custom dialogs${ctx.mMenu.mPlaceDir ? ` <span style="opacity:.8">(${count})</span>` : ''}</button>
        </div>
    </div>`;
}

function renderFooter(ctx) {
    const text = uiOf(ctx).activeTab === 'custom'
        ? 'Edited a dialog’s .js file? Click <b>Reload</b> on its row. <b>Delete file…</b> is under the <b>⋯</b> menu.'
        : 'Turn a switch off to hide a dialog. It stays installed and can be turned back on here. The menu updates when you close.';
    return `<div class="mm-footer">
        <i class="fas fa-info-circle" aria-hidden="true"></i>
        <span>${text}</span>
        <button type="button" class="btn mm-btn-p" data-bs-dismiss="modal">Done</button>
    </div>`;
}

// ── Menus tab ─────────────────────────────────────────────────────────────────────────────────────────────

/** Dialogs (not button groups) of a section, and how many of them are hidden. */
function sectionStats(section, hiddenSet) {
    const buttons = (section && section.buttons) || [];
    const dialogs = flattenItems(buttons).filter((b) => !Array.isArray(b.children));
    return {
        groups: buttons.filter((b) => Array.isArray(b.children)).length,
        dialogs: dialogs.length,
        hidden: dialogs.filter((b) => hiddenSet.has(b.id)).length,
    };
}

function renderNewTabForm() {
    return `<div class="mm-inline-form">
        <label class="mm-label" for="mmNewTabName">Tab name</label>
        <input id="mmNewTabName" type="text" class="form-control form-control-sm" maxlength="40" autofocus
            data-role="new-tab-label" data-submit-action="add-tab">
        <p class="mm-help">A new tab shows in the menu bar once it has at least one dialog. It is saved in your custom dialogs folder.</p>
        <div class="mm-actions">
            <button type="button" class="btn btn-sm mm-btn-s" data-action="close-forms">Cancel</button>
            <button type="button" class="btn btn-sm mm-btn-p" data-action="add-tab">Create tab</button>
        </div>
    </div>`;
}

/** Equivalent of SectionList.jsx: the menu tabs down the left. */
function renderSectionList(ctx) {
    const {sections, activeSectionId, t, hiddenSet} = ctx;
    const ui = uiOf(ctx);
    const hasFolder = !!ctx.mMenu.mPlaceDir;
    return `<aside class="mm-side" aria-label="Menu tabs">
        <div class="mm-side-head">
            <h6 class="mm-eyebrow">Menu tabs</h6>
            <button type="button" class="btn btn-sm mm-btn-s mm-btn-xs" data-action="open-new-tab-form"
                ${hasFolder ? '' : 'disabled title="Choose a custom dialogs folder first (Custom dialogs tab)"'}>
                <i class="fas fa-plus" aria-hidden="true"></i>New tab
            </button>
        </div>
        ${ui.newTabFormOpen && hasFolder ? renderNewTabForm() : ''}
        ${hasFolder ? '' : `<p class="mm-help" style="padding:0 12px">To add your own tabs, choose a folder in <a href="#" data-action="select-tab" data-tab="custom">Custom dialogs</a>.</p>`}
        <div>
            ${sections.map((section) => {
                const {hidden} = sectionStats(section, hiddenSet);
                return `<button type="button" class="mm-side-item ${section.id === activeSectionId ? 'on' : ''}"
                    data-action="select-section" data-section-id="${esc(section.id)}"
                    ${section.id === activeSectionId ? 'aria-current="true"' : ''}>
                    <span class="mm-name">${esc(getSectionName(section, t))}</span>
                    ${section.isCustomTab ? '<span class="mm-tag">Yours</span>' : ''}
                    ${hidden ? `<span class="mm-count">${hidden} hidden</span>` : ''}
                </button>`;
            }).join('')}
        </div>
    </aside>`;
}

/** Rename / delete controls for a user-created tab. */
function renderCustomTabControls(section, ctx) {
    if (!section || !section.isCustomTab) return '';
    if (uiOf(ctx).renameTabOpen) {
        return `<div class="mm-inline-form">
            <label class="mm-label" for="mmRenameTab">Tab name</label>
            <div class="mm-inline-row">
                <input id="mmRenameTab" type="text" class="form-control form-control-sm" maxlength="40" autofocus
                    value="${esc(section.label || '')}"
                    data-role="rename-tab-label" data-section-id="${esc(section.id)}" data-submit-action="rename-tab">
                <button type="button" class="btn btn-sm mm-btn-s" data-action="close-forms">Cancel</button>
                <button type="button" class="btn btn-sm mm-btn-p" data-action="rename-tab" data-section-id="${esc(section.id)}">Save</button>
            </div>
        </div>`;
    }
    return `<div class="mm-inline-row">
        <span class="mm-help" style="flex:1;margin:0">This is your tab. It is saved in your custom dialogs folder.</span>
        <button type="button" class="btn btn-sm mm-btn-s mm-btn-xs" data-action="open-rename-tab">Rename</button>
        <button type="button" class="btn btn-sm mm-btn-d mm-btn-xs" data-action="delete-tab" data-section-id="${esc(section.id)}">Delete tab…</button>
    </div>`;
}

function renderNewGroupForm(section) {
    return `<div class="mm-inline-form">
        <label class="mm-label" for="mmNewGroup">New group name</label>
        <div class="mm-inline-row">
            <input id="mmNewGroup" type="text" class="form-control form-control-sm" maxlength="40" autofocus
                data-role="new-group-label" data-section-id="${esc(section.id)}" data-submit-action="add-group">
            <button type="button" class="btn btn-sm mm-btn-s" data-action="close-forms">Cancel</button>
            <button type="button" class="btn btn-sm mm-btn-p" data-action="add-group" data-section-id="${esc(section.id)}">Create group</button>
        </div>
        <p class="mm-help">A group is a drop-down button in the menu. Add custom dialogs to it from the Custom dialogs tab.</p>
    </div>`;
}

/** One dialog row with its show/hide switch. */
function renderMenuItemCard(item, sectionId, ctx, inGroup = false) {
    const hidden = ctx.hiddenSet.has(item.id);
    const label = ctx.mMenu._getButtonLabel(item) || item._baseName || item.id;
    const locked = item.id === MODAL_ID; // the Menu Manager itself can't be hidden
    return `<div class="mm-item ${hidden ? 'is-hidden' : ''}" data-filter-item data-label="${esc(String(label).toLowerCase())}">
        ${renderItemIcon(item, ctx)}
        <span class="mm-name">${esc(label)}${hidden ? '<span class="mm-hidden-note">Hidden from menu</span>' : ''}</span>
        ${item.isCustom ? `<button type="button" class="btn btn-sm mm-btn-s mm-btn-xs"
            data-action="remove-from-section" data-section-id="${esc(sectionId)}" data-item-id="${esc(item.id)}">
            ${inGroup ? 'Remove from group' : 'Remove from tab'}</button>` : ''}
        <div class="form-check form-switch">
            <input class="form-check-input" type="checkbox" role="switch" ${hidden ? '' : 'checked'} ${locked ? 'disabled' : ''}
                aria-label="${esc(label)}: show in menu"
                data-action="toggle-visibility" data-item-id="${esc(item.id)}" data-hidden="${hidden ? 'true' : 'false'}">
        </div>
    </div>`;
}

/** A button group (drop-down) with its dialogs. */
function renderSubmenuGroup(item, sectionId, ctx) {
    const ui = uiOf(ctx);
    const open = ctx.openSubmenuIds.has(item.id);
    const label = item.label || ctx.t(item.id);
    const children = item.children || [];
    const hidden = children.filter((c) => ctx.hiddenSet.has(c.id)).length;
    const icon = item.icon || (item.isCustom ? ctx.mMenu.defaultCustomGroupIcon || 'fas fa-layer-group' : '');
    const renaming = item.isCustom && ui.renameGroupId === item.id;

    const head = renaming
        ? `<div class="mm-inline-row" style="flex:1;padding:4px 6px">
            <label class="visually-hidden sr-only" for="mmRenameGroup">Group name</label>
            <input id="mmRenameGroup" type="text" class="form-control form-control-sm" maxlength="40" autofocus value="${esc(label)}"
                data-role="rename-group-label" data-section-id="${esc(sectionId)}" data-submit-action="rename-group">
            <button type="button" class="btn btn-sm mm-btn-s" data-action="close-forms">Cancel</button>
            <button type="button" class="btn btn-sm mm-btn-p" data-action="rename-group"
                data-section-id="${esc(sectionId)}" data-item-id="${esc(item.id)}">Save</button>
        </div>`
        : `<button type="button" class="mm-group-toggle" data-action="toggle-submenu" data-item-id="${esc(item.id)}" aria-expanded="${open}">
            <i class="fas fa-chevron-${open ? 'down' : 'right'}" aria-hidden="true"></i>
            ${icon ? `<i class="${esc(icon)} mm-item-icon" aria-hidden="true"></i>` : ''}
            <span>${esc(label)}</span>
            ${item.isCustom ? '<span class="mm-tag">Your group</span>' : ''}
        </button>
        <span class="mm-count">${plural(children.length, 'dialog', 'dialogs')}${hidden ? ` · ${hidden} hidden` : ''}</span>
        ${item.isCustom ? renderPopover(ctx, `group:${item.id}`, ELLIPSIS, `
            <button type="button" class="mm-opt" role="menuitem" data-action="open-rename-group" data-item-id="${esc(item.id)}">Rename group…</button>
            <div class="mm-sep"></div>
            <button type="button" class="mm-opt danger" role="menuitem" data-action="delete-group"
                data-section-id="${esc(sectionId)}" data-item-id="${esc(item.id)}">Delete group…</button>`,
            {label: `Actions for group ${label}`}) : ''}`;

    return `<div class="mm-group" data-filter-group data-label="${esc(String(label).toLowerCase())}">
        <div class="mm-group-head">${head}</div>
        <div class="mm-group-body ${open ? '' : 'mm-collapsed'}">
            ${children.length === 0 && item.isCustom
                ? '<p class="mm-group-empty">Empty group. Add a custom dialog to it from the Custom dialogs tab.</p>'
                : ''}
            ${children.map((child) => renderMenuItemCard(child, sectionId, ctx, true)).join('')}
        </div>
    </div>`;
}

/** The selected tab's groups and dialogs. */
function renderSectionItems(section, ctx) {
    if (!section) {
        return '<section class="mm-content"><p class="mm-empty">Select a menu tab to see its dialogs.</p></section>';
    }
    const ui = uiOf(ctx);
    const hasFolder = !!ctx.mMenu.mPlaceDir;
    const buttons = section.buttons || [];
    const stats = sectionStats(section, ctx.hiddenSet);
    const summary = [
        stats.groups ? plural(stats.groups, 'group', 'groups') : '',
        plural(stats.dialogs, 'dialog', 'dialogs'),
        stats.hidden ? `${stats.hidden} hidden` : '',
    ].filter(Boolean).join(' · ');
    const empty = buttons.length === 0
        ? '<p class="mm-empty">This tab is empty. Add a custom dialog to it from the Custom dialogs tab; it appears in the main menu once it has a dialog.</p>'
        : '';

    return `<section class="mm-content">
        <div class="mm-content-head">
            <div style="flex:1;min-width:0">
                <h2 class="mm-h2">${esc(getSectionName(section, ctx.t))}</h2>
                <p class="mm-sub">${esc(summary)}</p>
            </div>
            <input type="search" class="form-control form-control-sm mm-filter" placeholder="Filter dialogs…" aria-label="Filter dialogs"
                data-role="menu-filter" value="${esc(ui.menuFilter || '')}">
            ${hasFolder ? `<button type="button" class="btn btn-sm mm-btn-s" data-action="open-new-group-form">
                <i class="fas fa-plus" aria-hidden="true"></i>New group</button>` : ''}
        </div>
        ${renderCustomTabControls(section, ctx)}
        ${ui.newGroupFormOpen && hasFolder ? renderNewGroupForm(section) : ''}
        ${empty}
        <div class="mm-list">
            ${buttons.map((item) => (
                item.children
                    ? renderSubmenuGroup(item, section.id, ctx)
                    : renderMenuItemCard(item, section.id, ctx)
            )).join('')}
        </div>
        <p class="mm-empty" data-role="filter-empty" style="display:none">No dialogs match the filter.</p>
    </section>`;
}

function renderMenusTab(ctx) {
    const activeSection = ctx.sections.find((s) => s.id === ctx.activeSectionId) || null;
    return `<div class="mm-body">${renderSectionList(ctx)}${renderSectionItems(activeSection, ctx)}</div>`;
}

// ── Custom dialogs tab ────────────────────────────────────────────────────────────────────────────────────

function renderSetup() {
    return `<div class="mm-pane"><div class="mm-setup">
        <i class="fas fa-folder-plus" aria-hidden="true"></i>
        <h2 class="mm-h2">Set up custom dialogs</h2>
        <p class="mm-help" style="font-size:13px">Build your own dialogs and test them here before sharing them with your team. You only need to choose a folder once.</p>
        <ol class="mm-steps">
            <li><span class="mm-num on">1</span><div><b>Choose a folder</b><p class="mm-help">BlueSky keeps your dialog files and your custom tabs here.</p></div></li>
            <li><span class="mm-num">2</span><div><b>Add a dialog</b><p class="mm-help">Import a .js file, or save one into the folder.</p></div></li>
            <li><span class="mm-num">3</span><div><b>Put it in a menu</b><p class="mm-help">Choose which tab or group it appears in.</p></div></li>
        </ol>
        <button type="button" class="btn mm-btn-p" style="justify-content:center" data-action="choose-folder">Choose folder…</button>
    </div></div>`;
}

/** The "Add to menu" list: every tab and every custom group, the places it is already in greyed out. */
function renderAddToMenuList(item, ctx) {
    const {sections, t} = ctx;
    const options = sections.map((s) => {
        const sectionName = getSectionName(s, t);
        const groupHoldingIt = findGroupOf(s, item.id);
        const directlyInIt = item.sectionIds.includes(s.id) && !groupHoldingIt;
        const option = (target, text, done, sub) => `<button type="button" class="mm-opt ${sub ? 'sub' : ''}" role="menuitem"
            data-action="install-to-section" data-item-id="${esc(item.id)}" data-target="${esc(target)}"
            data-label="${esc(`${sectionName} ${text}`.toLowerCase())}" ${done ? 'disabled' : ''}>
            ${esc(text)}${done ? '<span class="mm-opt-note">already added</span>' : ''}</button>`;
        return option(s.id, sectionName, directlyInIt, false) + getCustomGroups(s).map((g) => option(
            `${s.id}${INSTALL_TARGET_SEPARATOR}${g.id}`, g.label || t(g.id), !!groupHoldingIt && groupHoldingIt.id === g.id, true
        )).join('');
    }).join('');
    return `<input type="search" class="form-control form-control-sm" placeholder="Find a menu…" aria-label="Find a menu"
            data-role="popover-filter" autofocus>
        <div class="mm-options" role="menu">${options}</div>
        <div class="mm-sep"></div>
        <button type="button" class="mm-opt strong" data-action="new-tab-from-add" data-item-id="${esc(item.id)}">+ New tab…</button>`;
}

/** One custom dialog file: its status, where it appears, and its actions. */
function renderCustomMenuCard(item, ctx) {
    const {sections, t} = ctx;
    const ui = uiOf(ctx);
    const label = ctx.mMenu._getButtonLabel(item) || item._baseName;
    const fileName = item.path ? String(item.path).split(/[\\/]/).pop() : '';
    const flash = ui.flash && samePath(ui.flash.path, item.path) ? ui.flash.kind : null;
    const placed = item.sectionIds.length > 0;

    let status = '';
    if (item.error) status = `<span class="mm-status error">${flash === 'updated' ? 'Replaced, but couldn’t load' : 'Couldn’t load'}</span>`;
    else if (flash === 'updated') status = '<span class="mm-status ok">Updated · reloaded just now</span>';
    else if (flash === 'imported') status = '<span class="mm-status ok">Imported just now</span>';
    else if (!placed) status = '<span class="mm-status new">New · not in any menu yet</span>';

    const chips = placed ? `<div class="mm-chips">
        <span class="mm-help" style="margin:0 2px 0 0">Appears in:</span>
        ${item.sectionIds.map((sid) => {
            const section = sections.find((s) => s.id === sid);
            const group = findGroupOf(section, item.id);
            const sectionName = section ? getSectionName(section, t) : sid;
            const text = group ? `${sectionName} › ${group.label || t(group.id)}` : sectionName;
            return `<span class="mm-chip">${esc(text)}<button type="button" aria-label="Remove from ${esc(text)}" title="Remove from ${esc(text)}"
                data-action="remove-from-section" data-section-id="${esc(sid)}" data-item-id="${esc(item.id)}">&times;</button></span>`;
        }).join('')}
    </div>` : '';

    let detail = '';
    if (item.error) {
        const {message, stack} = getErrorDetails(item.error);
        detail = `<div class="mm-error-text">${esc(message)}
            <details><summary>Show details</summary><pre>${esc(stack)}</pre></details>
            <div>Fix the file, then click Reload or import it again.</div>
        </div>`;
    } else if (!placed) {
        detail = '<div class="mm-help" style="margin:0">Pick a menu to add it to. It appears there right away.</div>';
    }

    const addToMenu = item.error ? '' : renderPopover(ctx, `add:${item.id}`,
        `Add to menu <i class="fas fa-chevron-${ui.openPopover === `add:${item.id}` ? 'up' : 'down'}" aria-hidden="true"></i>`,
        renderAddToMenuList(item, ctx),
        {className: `btn btn-sm ${placed ? 'mm-btn-s' : 'mm-btn-p'}`, popClass: 'mm-popover-add'});

    return `<div class="mm-drow ${item.error ? 'is-error' : ''} ${flash ? 'is-updated' : ''}">
        ${item.error ? '<i class="fas fa-exclamation-triangle mm-item-icon" style="color:#a12c2c" aria-hidden="true"></i>' : renderItemIcon(item, ctx)}
        <div class="mm-drow-main">
            <div class="mm-drow-title"><span class="mm-name">${esc(label)}</span><span class="mm-file">${esc(fileName)}</span>${status}</div>
            ${chips}
            ${detail}
        </div>
        ${addToMenu}
        <button type="button" class="mm-icon-btn" title="Reload" aria-label="Reload ${esc(label)}"
            data-action="reload-custom-menu" data-item-id="${esc(item.id)}">
            <i class="fas fa-sync" aria-hidden="true"></i>
        </button>
        ${renderPopover(ctx, `more:${item.id}`, ELLIPSIS, `
            <button type="button" class="mm-opt danger" role="menuitem" data-action="delete-custom-menu"
                data-item-id="${esc(item.id)}" data-file-path="${esc(item.path || '')}">Delete file…</button>`,
            {label: `More actions for ${label}`})}
    </div>`;
}

const timeOf = (date) => date ? date.toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'}) : '';

/** Equivalent of CustomMenusPanel.jsx */
function renderCustomMenusPanel(ctx) {
    const {mMenu, customMenus} = ctx;
    const mPlaceDir = mMenu.mPlaceDir;
    if (!mPlaceDir) return renderSetup();
    const ui = uiOf(ctx);

    return `<div class="mm-pane" id="menuManagerCustomMenusPanel">
        <section class="mm-folder" aria-label="Custom dialogs folder">
            <i class="fas fa-folder" aria-hidden="true"></i>
            <div style="flex:1;min-width:0">
                <h6 class="mm-eyebrow">Custom dialogs folder</h6>
                <div class="mm-path">${esc(mPlaceDir)}</div>
                <p class="mm-help">BlueSky lists every <b>.js</b> file in this folder. A same-name <b>.svg</b> is used as its icon.</p>
            </div>
            <button type="button" class="btn btn-sm mm-btn-s" data-action="choose-folder">Change folder…</button>
            <button type="button" class="btn btn-sm mm-btn-s" data-action="open-folder">Show in Explorer</button>
        </section>
        <div class="mm-toolbar">
            <div style="flex:1;min-width:0">
                <h2 class="mm-h2" style="font-size:16px">Dialogs in this folder</h2>
                <p class="mm-sub">Added a file in Explorer? Click <b>Check for new dialogs</b>.${ui.lastCheckedAt ? ` Last checked at ${esc(timeOf(ui.lastCheckedAt))}.` : ''}</p>
            </div>
            <button type="button" class="btn btn-sm mm-btn-s" data-action="check-new"><i class="fas fa-sync" aria-hidden="true"></i>Check for new dialogs</button>
            <button type="button" class="btn btn-sm mm-btn-p" data-action="import-dialog"><i class="fas fa-file-import" aria-hidden="true"></i>Import dialog file…</button>
        </div>
        <div class="mm-list">
            ${customMenus.length === 0
                ? '<p class="mm-empty">No dialogs in this folder yet. Click <b>Import dialog file…</b>, or save a .js dialog into the folder and click <b>Check for new dialogs</b>.</p>'
                : customMenus.map((i) => renderCustomMenuCard(i, ctx)).join('')}
        </div>
    </div>`;
}

// ── Body and shell ────────────────────────────────────────────────────────────────────────────────────────

/** Everything inside .modal-content; re-rendered in place after each action. */
function renderBody(ctx) {
    const tab = uiOf(ctx).activeTab;
    return `${renderHeader(ctx)}
        ${tab === 'custom' ? `<div class="mm-body">${renderCustomMenusPanel(ctx)}</div>` : renderMenusTab(ctx)}
        ${renderFooter(ctx)}`;
}

/** Outer modal shell. */
function renderModalShell(ctx) {
    return `
    <div class="modal fade" id="${MODAL_ID}" tabindex="-1" role="dialog"
        aria-labelledby="${MODAL_ID}Label" aria-hidden="true">
        <style>${STYLES}</style>
        <div class="modal-dialog modal-xl modal-dialog-centered" role="document">
            <div class="modal-content mm" id="${BODY_ID}">
                ${renderBody(ctx)}
            </div>
        </div>
    </div>`;
}

module.exports = {
    MODAL_ID,
    BODY_ID,
    INSTALL_TARGET_SEPARATOR,
    esc,
    samePath,
    getErrorDetails,
    renderSectionList,
    renderNewTabForm,
    renderCustomTabControls,
    renderMenuItemCard,
    renderSubmenuGroup,
    renderSectionItems,
    renderAddToMenuList,
    renderCustomMenuCard,
    renderCustomMenusPanel,
    renderBody,
    renderModalShell,
};

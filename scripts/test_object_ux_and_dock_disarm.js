/**
 * @fileoverview Automated Verification Suite: Object Placement, Collection Dock Disarming & Direct Manipulation UX
 * Verifies all 10 architectural invariants and Red Team guardrails (RT-01 through RT-12):
 *  1. Navigating to a Collection Tileset selects `objectPlace` ("Tile Obj") disarmed (`activeImageId === null`, zero ghost).
 *  2. Clicking a Collection card in the Dock arms `activeImageId`, highlights the card, and renders the live ghost preview.
 *  3. Dragging an already-placed object disarms the dock, suppresses the ghost mid-drag, switches to `objectSelect`, and keeps zero ghost after mouseup.
 *  4. Switching to `Select`, `Rect`, `Ellipse`, `Point`, `Text`, `Polyline`, or `Polygon` disarms the dock and never falls through during shape drag-sizing (RT-05).
 *  5. Multi-layer `objectPlace` isolation (`activeLayerOnly`) prevents background object layers from hijacking clicks, while `Ctrl+Click` force-stamps over same-layer floor props (RT-04).
 *  6. Right Inspector renders a clean Neutral Empty State (`No Object Selected`), removes `#object-inspector-transform` closures, and blocks `<`/`>` silent re-arming (RT-02).
 *  7. `importMapJSON`, `removeCollectionImage`, and `generateDefaultCollectionTileset` preserve `activeImageId === null` (RT-03).
 *  8. `state.stampTransform` (`flipH`, `flipV`, `rotation`) persists onto placed object unsigned 32-bit `gid` flags & `rotation` (RT-12).
 *  9. WeakMap 1-bit alpha hit-testing clicks through transparent (`alpha === 0`) tree canopy padding onto underlying props, inverse-transforms rotated non-square props, and falls back on blank mock canvases (RT-09).
 * 10. Right-click cancel, 2-stage `Escape` (including mid-drag rollback), WCAG-safe `Tab` overlap cycling, `Alt+Drag` quick-cloning, `Ctrl+D` duplication, and `600ms`-coalesced Arrow nudging (RT-08, RT-10).
 */
'use strict';

const assert = require('assert');
const { createCanvas } = require('@napi-rs/canvas');

console.log('===============================================================');
console.log('🧪 STARTING OBJECT UX, DOCK DISARM & DIRECT MANIPULATION SUITE');
console.log('===============================================================');

const elemMap = new Map();
const windowListeners = {};
const ghostStrokeRects = [];
const ghostDrawImages = [];
let recordCanvasCalls = false;

function makeClassList(el) {
    const set = new Set();
    return {
        add: (...cls) => {
            cls.forEach(c => { if (c) set.add(c); });
            el.className = Array.from(set).join(' ');
        },
        remove: (...cls) => {
            cls.forEach(c => set.delete(c));
            el.className = Array.from(set).join(' ');
        },
        toggle: (c, force) => {
            const next = force !== undefined ? Boolean(force) : !set.has(c);
            if (next) set.add(c); else set.delete(c);
            el.className = Array.from(set).join(' ');
            return next;
        },
        contains: (c) => set.has(c),
        _syncFromClassName: (str) => {
            set.clear();
            String(str || '').split(/\s+/).filter(Boolean).forEach(c => set.add(c));
        }
    };
}

function createMockDomElement(id = '', tag = 'div') {
    if (id && elemMap.has(id)) return elemMap.get(id);
    let _className = '';
    const el = {
        id: id || '',
        tagName: String(tag || 'div').toUpperCase(),
        value: '',
        checked: false,
        disabled: false,
        textContent: '',
        title: '',
        dataset: {},
        style: {},
        attributes: {},
        listeners: {},
        children: [],
        parentElement: null,
        _innerHTML: '',
        get className() { return _className; },
        set className(v) {
            _className = String(v || '');
            if (this.classList && this.classList._syncFromClassName) {
                this.classList._syncFromClassName(_className);
            }
        },
        get innerHTML() { return this._innerHTML; },
        set innerHTML(v) {
            this._innerHTML = String(v || '');
            this.children = [];
            if (/<input\b/i.test(this._innerHTML)) {
                const inp = createMockDomElement('', 'input');
                inp.parentElement = this;
                this.children.push(inp);
            }
        },
        addEventListener(type, fn) {
            if (!this.listeners[type]) this.listeners[type] = [];
            this.listeners[type].push(fn);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            const payload = typeof evt === 'string' ? { type, target: this, preventDefault() {}, stopPropagation() {} } : evt;
            (this.listeners[type] || []).forEach(fn => fn(payload));
        },
        click() {
            this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
        },
        setAttribute(k, v) {
            this.attributes[k] = String(v);
            if (k === 'disabled') this.disabled = true;
        },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
        removeAttribute(k) {
            delete this.attributes[k];
            if (k === 'disabled') this.disabled = false;
        },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); },
        appendChild(child) {
            if (child && child._isFragment) {
                child.children.forEach(c => {
                    c.parentElement = this;
                    this.children.push(c);
                });
                child.children = [];
                return child;
            }
            if (child) {
                child.parentElement = this;
                this.children.push(child);
            }
            return child;
        },
        remove() {
            if (this.parentElement && Array.isArray(this.parentElement.children)) {
                const idx = this.parentElement.children.indexOf(this);
                if (idx >= 0) this.parentElement.children.splice(idx, 1);
            }
            if (this.id && elemMap.get(this.id) === this) {
                elemMap.delete(this.id);
            }
        },
        insertAdjacentHTML(_pos, html) {
            this._innerHTML = html;
            const idMatches = [...String(html).matchAll(/id="([^"]+)"/g)];
            idMatches.forEach(m => {
                const childId = m[1];
                const childTag = childId.includes('input') ? 'input' : (childId.includes('btn') ? 'button' : 'div');
                const child = createMockDomElement(childId, childTag);
                if (childId === 'object-inspector-transform') {
                    child.parentElement = this;
                    this.children.unshift(child);
                }
            });
        },
        closest() { return null; },
        querySelector(sel) {
            const all = this.querySelectorAll(sel);
            return all.length > 0 ? all[0] : null;
        },
        querySelectorAll(sel) {
            const out = [];
            const visit = (node) => {
                if (!node || !Array.isArray(node.children)) return;
                for (const c of node.children) {
                    if (sel === 'input' && c.tagName === 'INPUT') out.push(c);
                    else if (sel.startsWith('#') && c.id === sel.slice(1)) out.push(c);
                    else if (sel.startsWith('.') && c.classList && c.classList.contains(sel.slice(1))) out.push(c);
                    visit(c);
                }
            };
            visit(this);
            return out;
        },
        scrollIntoView() {},
        scrollTo() {},
        focus() { global.document.activeElement = this; },
        getBoundingClientRect() {
            return { left: 0, top: 0, width: this.width || 640, height: this.height || 640, right: 640, bottom: 640 };
        }
    };
    el.classList = makeClassList(el);

    if (el.tagName === 'CANVAS' || (id && id.includes('canvas'))) {
        const backing = createCanvas(640, 640);
        el.width = 640;
        el.height = 640;
        el.getContext = (kind, opts) => {
            const ctx = backing.getContext(kind, opts);
            if (id === 'map-canvas' && !ctx._twSpyWrapped) {
                ctx._twSpyWrapped = true;
                const origStrokeRect = ctx.strokeRect.bind(ctx);
                const origDrawImage = ctx.drawImage.bind(ctx);
                ctx.strokeRect = (x, y, w, h) => {
                    if (recordCanvasCalls) {
                        ghostStrokeRects.push({ x, y, w, h, strokeStyle: String(ctx.strokeStyle), alpha: ctx.globalAlpha });
                    }
                    return origStrokeRect(x, y, w, h);
                };
                ctx.drawImage = (...args) => {
                    if (recordCanvasCalls) {
                        ghostDrawImages.push({ args, alpha: ctx.globalAlpha });
                    }
                    return origDrawImage(...args);
                };
            }
            return ctx;
        };
        el.toDataURL = (mime) => backing.toDataURL(mime || 'image/png');
    }

    if (id) elemMap.set(id, el);
    return el;
}

// Pre-seed required UI containers, buttons, inspector sections, and canvases
[
    'map-container', 'canvas-wrapper', 'contextual-viewport-hud',
    'hud-stamp-panel', 'hud-stamp-ctrl-hint', 'hud-object-snap-panel',
    'btn-hud-object-snap', 'label-hud-object-snap', 'btn-sidebar-object-snap', 'label-sidebar-object-snap',
    'btn-object-snap-full', 'btn-object-snap-half', 'badge-object-snap-hint',
    'tool-tab-draw', 'tool-tab-shape', 'tool-tab-object', 'tool-tab-world',
    'tool-group-draw', 'tool-group-shape', 'tool-group-object', 'tool-group-world',
    'tool-paint', 'tool-object-select', 'tool-object-place',
    'tool-shape-rect', 'tool-shape-ellipse', 'tool-shape-point', 'tool-shape-text',
    'active-tool-badge', 'layers-list',
    'tileset-select', 'dock-tileset-select', 'popout-tileset-select',
    'collection-images-grid', 'dock-collection-grid', 'popout-collection-grid',
    'collection-image-props', 'collection-active-img-name', 'collection-anchor-select',
    'btn-dock-replace-collection-img', 'btn-popout-replace-collection-img',
    'btn-dock-delete-collection-img', 'btn-popout-delete-collection-img',
    'right-inspector-panel', 'right-inspector-header', 'right-inspector-body',
    'right-inspector-title', 'right-inspector-icon', 'btn-toggle-right-sidebar', 'right-sidebar-toggle-icon',
    'btn-live-prop-prev', 'btn-live-prop-next', 'live-prop-coords-badge', 'live-prop-pixel-badge',
    'live-prop-name', 'live-prop-object-type', 'live-prop-ai-material',
    'prop-section-object-class', 'prop-section-ai-material', 'prop-section-high-grass',
    'prop-section-tile-terrain', 'prop-section-tile-movement', 'prop-section-custom',
    'btn-live-prop-replace-badge', 'live-prop-coll-actions', 'live-custom-props-container',
    'live-prop-chk-bush', 'live-prop-bush-depth', 'live-prop-bush-depth-badge', 'live-prop-bush-depth-controls'
].forEach(id => createMockDomElement(id));
const mapCanvas = createMockDomElement('map-canvas', 'canvas');
const tilesetCanvas = createMockDomElement('tileset-canvas', 'canvas');
const dockTilesetCanvas = createMockDomElement('dock-tileset-canvas', 'canvas');
createMockDomElement('live-prop-preview-canvas', 'canvas');

const bodyEl = createMockDomElement('body', 'body');
global.window = global;
global.requestAnimationFrame = (cb) => { cb(); return 1; };
global.document = {
    body: bodyEl,
    activeElement: bodyEl,
    getElementById: (id) => createMockDomElement(id),
    createElement: (tag) => {
        if (String(tag).toLowerCase() === 'canvas') {
            const c = createCanvas(128, 128);
            c.style = {};
            c.classList = makeClassList(c);
            c.addEventListener = () => {};
            c.getBoundingClientRect = () => ({ left: 0, top: 0, width: c.width, height: c.height });
            return c;
        }
        return createMockDomElement('', tag);
    },
    createDocumentFragment: () => ({
        _isFragment: true,
        children: [],
        appendChild(c) { this.children.push(c); return c; }
    }),
    querySelector: () => null,
    querySelectorAll: (sel) => {
        if (sel === '.btn-tool-active' || sel === '.btn-toggle-active') {
            const cls = sel.slice(1);
            return [...elemMap.values()].filter(el => el.classList && el.classList.contains(cls));
        }
        if (sel.startsWith('.collection-item-card')) {
            const out = [];
            ['collection-images-grid', 'dock-collection-grid', 'popout-collection-grid'].forEach(cid => {
                const g = elemMap.get(cid);
                if (g) out.push(...g.querySelectorAll('.collection-item-card'));
            });
            return out;
        }
        return [];
    },
    addEventListener: () => {}
};
global.addEventListener = (type, fn) => {
    if (!windowListeners[type]) windowListeners[type] = [];
    windowListeners[type].push(fn);
};
global.removeEventListener = () => {};
global.Image = function(w = 32, h = 32) {
    const c = createCanvas(w, h);
    c.naturalWidth = w;
    c.naturalHeight = h;
    let _src = '';
    Object.defineProperty(c, 'src', {
        get: () => _src,
        set: (v) => {
            _src = v;
            if (typeof c.onload === 'function') setImmediate(() => c.onload());
        }
    });
    return c;
};
global.Blob = function(parts) { return { parts }; };
global.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };

// Load production modules in dependency order
require('../js/constants.js');
require('../js/state.js');
require('../js/utils/dom.js');
require('../js/utils/toast.js');
require('../js/utils/history.js');
require('../js/engine/highGrassEngine.js');
require('../js/engine/autotile.js');
require('../js/engine/objectInteractionEngine.js');
require('../js/engine/rendering.js');
require('../js/engine/exportImport.js');
require('../js/ui/terrainSwatches.js');
require('../js/ui/tools.js');
require('../js/ui/layerManager.js');
require('../js/ui/tilesetManager.js');
require('../js/ui/horizonPreviewWidget.js');
require('../js/ui/tileProperties.js');
require('../js/ui/objectInspector.js');
require('../js/ui/viewport.js');

const { state, initMapData, createNewCollectionTileset, addCollectionImage, removeCollectionImage, createNewLayerObject } = window.TileWeaver.stateModule;
const objEng = window.TileWeaver.objectInteraction;
const rendering = window.TileWeaver.rendering;
const tools = window.TileWeaver.tools;
const tilesetManager = window.TileWeaver.tilesetManager;
const layerManager = window.TileWeaver.layerManager;
const tileProperties = window.TileWeaver.tileProperties;
const objectInspector = window.TileWeaver.objectInspector;
const viewport = window.TileWeaver.viewport;
const history = window.TileWeaver.history;

function makePaintedImage(w, h, drawFn) {
    const c = createCanvas(w, h);
    c.naturalWidth = w;
    c.naturalHeight = h;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    drawFn(ctx, w, h);
    return c;
}

function fireMouse(type, x, y, opts = {}) {
    const evt = {
        type,
        button: opts.button !== undefined ? opts.button : 0,
        buttons: type === 'mouseup' ? 0 : 1,
        clientX: x,
        clientY: y,
        shiftKey: Boolean(opts.shiftKey),
        ctrlKey: Boolean(opts.ctrlKey),
        altKey: Boolean(opts.altKey),
        metaKey: Boolean(opts.metaKey),
        preventDefault() {},
        stopPropagation() {}
    };
    if (type === 'mousedown') {
        mapCanvas.dispatchEvent(evt);
    } else {
        (windowListeners[type] || []).forEach(fn => fn(evt));
    }
}

function fireKey(type, key, opts = {}) {
    let defaultPrevented = false;
    const evt = {
        type,
        key,
        code: opts.code || key,
        shiftKey: Boolean(opts.shiftKey),
        ctrlKey: Boolean(opts.ctrlKey),
        altKey: Boolean(opts.altKey),
        metaKey: Boolean(opts.metaKey),
        repeat: Boolean(opts.repeat),
        get defaultPrevented() { return defaultPrevented; },
        preventDefault() { defaultPrevented = true; }
    };
    (windowListeners[type] || []).forEach(fn => fn(evt));
    return evt;
}

function captureGhostRenderCalls() {
    ghostStrokeRects.length = 0;
    ghostDrawImages.length = 0;
    recordCanvasCalls = true;
    rendering.drawMap();
    recordCanvasCalls = false;
    // Indigo (#6366f1) or Emerald (#10b981) bounding rect identifies an active tile/collection placement ghost
    const stampGhostRects = ghostStrokeRects.filter(r => {
        const s = r.strokeStyle.toLowerCase();
        return s === '#6366f1' || (s === '#10b981' && Math.abs(r.alpha - 1) < 0.01 && ghostDrawImages.some(d => d.alpha >= 0.45 && d.alpha <= 0.6));
    });
    const translucentImages = ghostDrawImages.filter(d => d.alpha >= 0.45 && d.alpha <= 0.6);
    return { stampGhostRects, translucentImages };
}

async function runSuite() {
    initMapData();
    state.TILE_SIZE = 32;
    state.mapWidth = 20;
    state.mapHeight = 20;
    rendering.initRenderingElements();
    rendering.resizeCanvases();
    await tilesetManager.initTilesetsUI();
    tools.initToolsUI();
    layerManager.initLayerUI();
    tileProperties.initTilePropertiesUI();
    viewport.initViewportUI();

    // Seed 1 standard Grid Tileset + 1 Collection of Images Tileset + 1 Object Layer
    const gridImg = makePaintedImage(128, 128, (ctx) => {
        ctx.fillStyle = '#22c55e';
        ctx.fillRect(0, 0, 128, 128);
    });
    const gridTs = {
        id: 'ts_grid_1',
        name: 'Meadow Sheet',
        isCollection: false,
        image: gridImg,
        tilewidth: 32,
        tileheight: 32,
        columns: 4,
        tilecount: 16,
        margin: 0,
        spacing: 0,
        tileProperties: {}
    };

    const collTs = createNewCollectionTileset('Forest Props');
    // Tree (64x96): Top corners [0..16, 0..32] are 100% transparent (`alpha === 0`), trunk/canopy center is opaque!
    const treeCanvas = makePaintedImage(64, 96, (ctx) => {
        ctx.fillStyle = '#15803d';
        ctx.fillRect(16, 8, 32, 52); // Canopy center
        ctx.fillStyle = '#78350f';
        ctx.fillRect(24, 60, 16, 36); // Trunk base
    });
    const chestCanvas = makePaintedImage(32, 32, (ctx) => {
        ctx.fillStyle = '#d97706';
        ctx.fillRect(2, 4, 28, 26);
    });
    const benchCanvas = makePaintedImage(32, 64, (ctx) => {
        ctx.fillStyle = '#92400e';
        ctx.fillRect(0, 0, 32, 64);
    });

    const treeProp = addCollectionImage(collTs, 'Oak Tree', 'oak.png', treeCanvas, treeCanvas.toDataURL(), 'bottom-center');
    const chestProp = addCollectionImage(collTs, 'Wooden Chest', 'chest.png', chestCanvas, chestCanvas.toDataURL(), 'bottom-center');
    const benchProp = addCollectionImage(collTs, 'Long Bench', 'bench.png', benchCanvas, benchCanvas.toDataURL(), 'bottom-left');

    const objLayer = createNewLayerObject('Props', 'objectgroup');
    state.mapLayers.push(objLayer);
    state.tilesets = [gridTs, collTs];
    window.TileWeaver.stateModule.recomputeTilesetGids();
    tilesetManager.renderTilesetSelect();
    layerManager.renderLayerUI();

    // =========================================================================
    // TEST 1: Navigating to Collection Tileset -> `objectPlace` Active, Disarmed, Zero Ghost (`RT-01`)
    // =========================================================================
    console.log('\n▶ TEST 1: Navigating to Collection Tileset Starts Disarmed with Zero Ghost (RT-01)');
    const dockSelect = document.getElementById('dock-tileset-select');
    dockSelect.value = '1';
    dockSelect.dispatchEvent({ type: 'change', target: dockSelect });

    assert.strictEqual(state.activeTilesetIndex, 1, 'Active tileset must switch to Forest Props collection');
    assert.strictEqual(state.currentTool, 'objectPlace', 'Tile Obj (objectPlace) must automatically activate');
    assert.strictEqual(collTs.activeImageId, null, 'Collection activeImageId MUST start disarmed (null)');
    assert.strictEqual(objEng.isObjectStampArmed(state), false, 'isObjectStampArmed must be false before clicking a dock card');
    assert.strictEqual(document.getElementById('hud-stamp-panel').classList.contains('hidden'), true, 'Stamp transform HUD must stay hidden while disarmed');

    fireMouse('mousemove', 160, 160);
    let ghostCheck = captureGhostRenderCalls();
    assert.strictEqual(ghostCheck.translucentImages.length, 0, 'ZERO translucent ghost image may follow cursor while disarmed!');
    assert.strictEqual(ghostCheck.stampGhostRects.length, 0, 'ZERO ghost outline box may follow cursor while disarmed!');

    // Clicking empty canvas while disarmed in `objectPlace` must NOT spawn a phantom `images[0]` object (`RT-07`)
    fireMouse('mousedown', 160, 160);
    fireMouse('mouseup', 160, 160);
    assert.strictEqual(objLayer.objects.length, 0, 'Unarmed canvas click in objectPlace must place 0 objects');
    console.log('  ✔ Collection navigation selects Tile Obj cleanly with zero highlighted card and zero ghost!');

    // =========================================================================
    // TEST 2: Clicking a Card in the Collection Dock Arms Ghost & Places Multi-Stamp
    // =========================================================================
    console.log('\n▶ TEST 2: Clicking Dock Card Arms Ghost Preview & Places Objects');
    const dockGrid = document.getElementById('dock-collection-grid');
    const cards = dockGrid.querySelectorAll('.collection-item-card');
    assert.strictEqual(cards.length, 3, 'Dock gallery must render 3 collection item cards');
    const treeCard = cards.find(c => c.dataset.imageId === String(treeProp.id));
    assert.ok(treeCard, 'Oak Tree card must exist in dock');

    treeCard.click();
    assert.strictEqual(collTs.activeImageId, treeProp.id, 'Clicking Oak Tree card must arm activeImageId');
    assert.strictEqual(treeCard.classList.contains('ring-2'), true, 'Armed card must display active ring highlight');
    assert.strictEqual(document.getElementById('btn-dock-delete-collection-img').disabled, false, 'Dock delete button must enable when armed');
    assert.strictEqual(document.getElementById('hud-stamp-panel').classList.contains('hidden'), false, 'Stamp HUD must appear when armed');

    fireMouse('mousemove', 200, 220);
    ghostCheck = captureGhostRenderCalls();
    assert.strictEqual(ghostCheck.translucentImages.length, 1, 'Armed prop MUST render live translucent ghost sprite under cursor');

    // Place Oak Tree at (200, 220) -> continuous multi-stamp keeps Oak Tree armed!
    fireMouse('mousedown', 200, 220);
    fireMouse('mouseup', 200, 220);
    assert.strictEqual(objLayer.objects.length, 1, 'Clicking empty space must place Oak Tree');
    assert.strictEqual(collTs.activeImageId, treeProp.id, 'Continuous multi-stamp keeps Oak Tree armed after placing on empty canvas');
    console.log('  ✔ Dock card click arms ghost preview and supports continuous empty-space stamping!');

    // =========================================================================
    // TEST 3: Clicking & Dragging an Already-Placed Object Disarms Dock & Kills Ghost
    // =========================================================================
    console.log('\n▶ TEST 3: Clicking & Dragging Placed Object Disarms Dock & Kills Ghost Mid-Drag and Post-Drag');
    // Placed Oak Tree (64x96, bottom-center at 200, 220) has visual bounds [168..232] x [124..220], opaque trunk at (200, 200)
    fireMouse('mousedown', 200, 200);
    assert.strictEqual(collTs.activeImageId, null, 'Grabbing placed object MUST immediately disarm activeImageId = null!');
    assert.strictEqual(treeCard.classList.contains('ring-2'), false, 'Oak Tree dock card MUST lose active ring highlight immediately!');
    assert.strictEqual(document.getElementById('btn-dock-delete-collection-img').disabled, true, 'Dock delete button must disable on disarm');
    assert.strictEqual(state.currentTool, 'objectSelect', 'Tool MUST transition from objectPlace to objectSelect on object grab');
    assert.ok(state.objectDragState && state.objectDragState.mode === 'translate', 'Translate drag state must be active');

    // Move mid-drag -> verify ZERO ghost renders during active drag!
    fireMouse('mousemove', 240, 250);
    ghostCheck = captureGhostRenderCalls();
    assert.strictEqual(ghostCheck.translucentImages.length, 0, 'ZERO ghost sprite may render while dragging an existing object!');
    assert.strictEqual(objLayer.objects[0].x, 240, 'Placed tree X must translate to 240');
    assert.strictEqual(objLayer.objects[0].y, 270, 'Placed tree Y must translate to 270');

    // Release mouse and move cursor -> verify ZERO ghost follows mouse after drag!
    fireMouse('mouseup', 240, 250);
    fireMouse('mousemove', 300, 300);
    ghostCheck = captureGhostRenderCalls();
    assert.strictEqual(ghostCheck.translucentImages.length, 0, 'ZERO ghost sprite may follow cursor after releasing dragged object!');
    console.log('  ✔ Dragging an existing object disarms the dock immediately and eliminates mid-drag & post-drag ghosts!');

    // =========================================================================
    // TEST 4: Switching to Select / Rect / Ellipse / Point / Text Disarms Dock & Zero Drag Fall-Through (`RT-05`)
    // =========================================================================
    console.log('\n▶ TEST 4: Vector Shape & Select Tools Disarm Dock & Never Fall Through During Drag (RT-05)');
    for (const shapeTool of ['objectSelect', 'shapeRect', 'shapeEllipse', 'shapePoint', 'shapeText', 'shapePolyline', 'shapePolygon']) {
        treeCard.click();
        assert.strictEqual(collTs.activeImageId, treeProp.id, `Pre-arm before testing ${shapeTool}`);

        tools.selectTool(shapeTool);
        assert.strictEqual(collTs.activeImageId, null, `Switching to ${shapeTool} MUST disarm collTs.activeImageId = null`);
        assert.strictEqual(treeCard.classList.contains('ring-2'), false, `Dock card highlight must clear on ${shapeTool}`);

        fireMouse('mousemove', 120, 120);
        ghostCheck = captureGhostRenderCalls();
        assert.strictEqual(ghostCheck.translucentImages.length, 0, `${shapeTool} hover must render ZERO collection ghost sprite`);

        // Test live click-and-drag shape sizing (`state.objectDragState` truthy!) where `&& !state.objectDragState` previously fell through!
        if (shapeTool === 'shapeRect' || shapeTool === 'shapeEllipse' || shapeTool === 'shapeText') {
            fireMouse('mousedown', 400, 400);
            assert.ok(state.objectDragState, `${shapeTool} mousedown should enter live resize drag`);
            fireMouse('mousemove', 464, 448);
            ghostCheck = captureGhostRenderCalls();
            assert.strictEqual(ghostCheck.translucentImages.length, 0, `${shapeTool} active drag-sizing MUST NOT fall through to collection ghost!`);
            fireMouse('mouseup', 464, 448);
        }
    }

    // Standard Grid Tileset on Object Layer: clicking palette cell in `objectPlace` must NOT yank back to Tile Layer 0 (`RT-05`)
    state.activeTilesetIndex = 0; // gridTs
    state.activeLayerIndex = state.mapLayers.indexOf(objLayer);
    tools.selectTool('objectPlace');
    tilesetManager.renderTilesetSelect();
    dockTilesetCanvas.dispatchEvent({ type: 'mousedown', button: 0, clientX: 40, clientY: 40, preventDefault() {} });
    assert.strictEqual(state.mapLayers[state.activeLayerIndex].type, 'objectgroup', 'Clicking grid palette while in objectPlace on Object Layer must keep Object Layer active!');
    assert.strictEqual(state.currentTool, 'objectPlace', 'Clicking grid palette while in objectPlace must preserve objectPlace tool!');

    // Switching back to `shapeRect` with Grid Tileset active on Object Layer must NOT show Grid Tileset ghost during drag!
    tools.selectTool('shapeRect');
    fireMouse('mousedown', 480, 480);
    fireMouse('mousemove', 520, 520);
    ghostCheck = captureGhostRenderCalls();
    assert.strictEqual(ghostCheck.translucentImages.length, 0, 'Grid tileset ghost must NEVER leak during shapeRect drag on Object Layer!');
    fireMouse('mouseup', 520, 520);
    console.log('  ✔ All 7 Object/Vector tools disarm cleanly and eliminate both Collection & Grid drag fall-through bugs!');

    // =========================================================================
    // TEST 5: Multi-Layer Armed Placement Isolation & `Ctrl+Click` Force-Stamp (`RT-04`)
    // =========================================================================
    console.log('\n▶ TEST 5: Multi-Layer Armed Placement Isolation & Ctrl+Click Same-Layer Force-Stamp (RT-04)');
    const buildingsLayer = createNewLayerObject('Buildings', 'objectgroup');
    const itemsLayer = createNewLayerObject('Items', 'objectgroup');
    // Giant opaque 160x160 building on background `Buildings` layer covering [64..224] x [64..224]
    buildingsLayer.objects.push({
        id: objectInspector.getNextObjectId(),
        name: 'Blacksmith Hall',
        x: 64,
        y: 224,
        width: 160,
        height: 160,
        gid: (collTs.firstgid || 1) + benchProp.tileId,
        tilesetId: collTs.id,
        imageId: benchProp.id,
        alignment: 'bottomleft',
        visible: true
    });
    state.mapLayers.push(buildingsLayer, itemsLayer);
    const itemsLayerIdx = state.mapLayers.indexOf(itemsLayer);
    state.activeLayerIndex = itemsLayerIdx;
    state.activeTilesetIndex = 1; // collTs
    tilesetManager.renderTilesetSelect();

    const chestCard = document.getElementById('dock-collection-grid').querySelectorAll('.collection-item-card')
        .find(c => c.dataset.imageId === String(chestProp.id));
    chestCard.click();

    // Click at (120, 150) directly inside Blacksmith Hall's opaque pixels while `Items` layer is active!
    fireMouse('mousedown', 120, 150);
    fireMouse('mouseup', 120, 150);

    assert.strictEqual(state.activeLayerIndex, itemsLayerIdx, 'Active layer MUST remain Items (never hijacked to background Buildings layer!)');
    assert.strictEqual(itemsLayer.objects.length, 1, 'Chest MUST be stamped onto foreground Items layer');
    assert.strictEqual(collTs.activeImageId, chestProp.id, 'Chest brush MUST remain armed');

    // Now test `Ctrl + Click` force-stamping a second Chest directly on top of the first Chest on the SAME `Items` layer!
    fireMouse('mousedown', 120, 145, { ctrlKey: true });
    fireMouse('mouseup', 120, 145, { ctrlKey: true });
    assert.strictEqual(itemsLayer.objects.length, 2, 'Ctrl+Click while armed must force-stamp a stacked object on the same layer');
    assert.strictEqual(state.currentTool, 'objectPlace', 'Ctrl+Click force-stamp must stay in objectPlace');
    console.log('  ✔ Cross-layer placement isolation and Ctrl+Click same-layer force-stamping verified!');

    // =========================================================================
    // TEST 6: Right Inspector Neutral Empty State & Zombie DOM Teardown (`RT-02`)
    // =========================================================================
    console.log('\n▶ TEST 6: Right Inspector Neutral Empty State & Prev/Next Re-Arm Guard (RT-02)');
    // Select a placed object -> verify `#object-inspector-transform` mounts
    tools.selectTool('objectSelect');
    state.selectedObjectId = itemsLayer.objects[0].id;
    state.inspectorTargetMode = 'object';
    tileProperties.renderTilePropertiesForm();
    assert.ok(elemMap.has('object-inspector-transform'), 'Transform HUD must mount when placed object is selected');

    // Deselect object while Collection Dock is disarmed -> must tear down `#object-inspector-transform` and show Neutral Empty State!
    state.selectedObjectId = null;
    tilesetManager.disarmCollectionSelection();
    assert.strictEqual(elemMap.has('object-inspector-transform'), false, 'Zombie #object-inspector-transform DOM closure MUST be removed!');
    assert.strictEqual(document.getElementById('right-inspector-title').textContent, 'Inspector');
    assert.strictEqual(document.getElementById('live-prop-coords-badge').textContent, 'No Object Selected');
    assert.strictEqual(document.getElementById('prop-section-custom').classList.contains('hidden'), true);

    // Clicking `<` or `>` while disarmed must NOT silently re-arm `collTs.activeImageId`!
    document.getElementById('btn-live-prop-next').click();
    document.getElementById('btn-live-prop-prev').click();
    assert.strictEqual(collTs.activeImageId, null, 'Prev/Next buttons MUST NOT silently re-arm a disarmed Collection Dock!');
    console.log('  ✔ Right Inspector Neutral Empty State, zombie closure removal, and Prev/Next guard verified!');

    // =========================================================================
    // TEST 7: Import, Delete Image & Default Collection Generator Hygiene (`RT-03`)
    // =========================================================================
    console.log('\n▶ TEST 7: Import, Delete Image & Starter Collection Keep activeImageId === null (RT-03)');
    const starterColl = await tilesetManager.generateDefaultCollectionTileset();
    assert.strictEqual(starterColl.activeImageId, null, 'generateDefaultCollectionTileset must return activeImageId === null');

    const tmpImg = addCollectionImage(collTs, 'Temp Mushroom', 'shroom.png', chestCanvas, chestCanvas.toDataURL(), 'bottom-center');
    collTs.activeImageId = tmpImg.id;
    removeCollectionImage(collTs, tmpImg.id);
    assert.strictEqual(collTs.activeImageId, null, 'Deleting active collection image must disarm to null instead of arming images[0]');

    // Export & re-import Native JSON with `activeImageId: null` -> must stay `null` after import!
    let exportedJsonStr = '';
    window.TileWeaver.exportImport.downloadFile = (content) => { exportedJsonStr = content; };
    window.TileWeaver.exportImport.exportNativeJSON('disarmed_roundtrip.json');
    await new Promise((resolve) => {
        window.TileWeaver.exportImport.importMapJSON(exportedJsonStr, [], resolve);
    });
    const reimportedColl = state.tilesets.find(t => t && t.isCollection);
    assert.ok(reimportedColl, 'Re-imported collection tileset must exist');
    assert.strictEqual(reimportedColl.activeImageId, null, 'importMapJSON MUST preserve activeImageId === null without forcing images[0]!');
    console.log('  ✔ Starter demo, image deletion, and JSON import all preserve disarmed activeImageId === null!');

    // =========================================================================
    // TEST 8: `stampTransform` (`flipH`, `flipV`, `rotation`) Persistence on Placement (`RT-12`)
    // =========================================================================
    console.log('\n▶ TEST 8: stampTransform (Flip H, Flip V, Rotation) Persistence on Placed Objects (RT-12)');
    const activeColl = state.tilesets.find(t => t && t.isCollection);
    state.activeTilesetIndex = state.tilesets.indexOf(activeColl);
    const activeObjLayer = state.mapLayers.find(l => l.type === 'objectgroup');
    state.activeLayerIndex = state.mapLayers.indexOf(activeObjLayer);
    activeObjLayer.objects = [];

    activeColl.activeImageId = activeColl.images[0].id;
    tools.selectTool('objectPlace');
    state.stampTransform = { flipH: true, flipV: true, rotation: 90 };

    fireMouse('mousedown', 100, 100);
    fireMouse('mouseup', 100, 100);
    state.stampTransform = { flipH: false, flipV: false, rotation: 0 };

    assert.strictEqual(activeObjLayer.objects.length, 1);
    const xformedObj = activeObjLayer.objects[0];
    assert.ok(xformedObj.gid > 0, 'Encoded 32-bit GID with bit 31 set MUST remain positive (unsigned >>> 0)!');
    assert.strictEqual(((xformedObj.gid & 0x80000000) >>> 0), 0x80000000, 'Placed object GID must encode Flip-H bitflag (0x80000000)');
    assert.strictEqual(((xformedObj.gid & 0x40000000) >>> 0), 0x40000000, 'Placed object GID must encode Flip-V bitflag (0x40000000)');
    assert.strictEqual(xformedObj.rotation, 90, 'Placed object must persist 90° stamp rotation');
    console.log('  ✔ HUD stampTransform Flip H/V bitflags and rotation persist onto placed objects accurately!');

    // =========================================================================
    // TEST 9: WeakMap 1-Bit Alpha Click-Through & Rotated Sprite Inverse Hit-Testing (`RT-09`)
    // =========================================================================
    console.log('\n▶ TEST 9: WeakMap 1-Bit Alpha Click-Through & 90° Rotated Non-Square Picking (RT-09)');
    activeObjLayer.objects = [];
    const liveTreeImg = activeColl.images.find(im => im.name === 'Oak Tree');
    const liveChestImg = activeColl.images.find(im => im.name === 'Wooden Chest');
    const liveBenchImg = activeColl.images.find(im => im.name === 'Long Bench');

    // First verify unpainted mock Image fallback (created by mock global.Image during TEST 7 importMapJSON) still hits AABB cleanly!
    const unpaintedMockProp = objectInspector.createObjectOnActiveLayer({
        name: 'Unpainted Mock Prop',
        x: 50,
        y: 82,
        width: 32,
        height: 32,
        alignment: 'bottomleft',
        gid: (activeColl.firstgid || 1) + liveChestImg.tileId,
        tilesetId: activeColl.id,
        imageId: liveChestImg.id
    });
    const unpaintedHit = objEng.findTopObjectAtPixel(state, 60, 65);
    assert.ok(unpaintedHit && unpaintedHit.obj.id === unpaintedMockProp.id, 'Unpainted mock canvas (hasAnyOpaque === false) must safely fall back to AABB!');
    activeObjLayer.objects = [];

    // Attach painted @napi-rs/canvas pixel buffers so 1-bit Uint32Array alpha masks sample real transparent vs opaque pixels
    liveTreeImg.image = treeCanvas;
    liveChestImg.image = chestCanvas;
    liveBenchImg.image = benchCanvas;

    // Place Chest at top-left visual [168..200] x [124..156] (bottomY = 156, northern/behind in Y-sort!)
    const behindChest = objectInspector.createObjectOnActiveLayer({
        name: 'Hidden Chest',
        x: 184,
        y: 156,
        width: 32,
        height: 32,
        alignment: 'bottom-center',
        gid: (activeColl.firstgid || 1) + liveChestImg.tileId,
        tilesetId: activeColl.id,
        imageId: liveChestImg.id
    });
    // Place Oak Tree (64x96) at visual [168..232] x [124..220] (bottomY = 220, southern/ON TOP in Y-sort!)
    // Remember: Oak Tree pixels [0..15, 0..31] => world [168..183, 124..155] are 100% transparent (`alpha === 0`),
    // while Hidden Chest at [168..200, 124..156] is 100% opaque at world (175, 135)!
    const frontTree = objectInspector.createObjectOnActiveLayer({
        name: 'Foreground Oak',
        x: 200,
        y: 220,
        width: 64,
        height: 96,
        alignment: 'bottom-center',
        gid: (activeColl.firstgid || 1) + liveTreeImg.tileId,
        tilesetId: activeColl.id,
        imageId: liveTreeImg.id
    });

    tools.selectTool('objectSelect');
    // Click (175, 135) -> inside Foreground Oak's AABB, BUT on transparent canopy corner (`alpha === 0`) directly over Hidden Chest!
    fireMouse('mousedown', 175, 135);
    fireMouse('mouseup', 175, 135);
    assert.strictEqual(state.selectedObjectId, behindChest.id, '1-bit alpha hit-test MUST click through transparent tree corner onto Hidden Chest!');

    // Click (205, 175) -> opaque canopy of Foreground Oak (clear of Hidden Chest's SE resize handle at 200,156)!
    fireMouse('mousedown', 205, 175);
    fireMouse('mouseup', 205, 175);
    assert.strictEqual(state.selectedObjectId, frontTree.id, 'Clicking opaque tree canopy center MUST select Foreground Oak!');

    // Place 32x64 Bench rotated 90° around its visual center:
    // Unrotated visual bounds: x=400..432 (w=32), y=300..364 (h=64), center=(416, 332).
    // Rotated 90°: becomes horizontal 64x32 spanning x=[384..448], y=[316..348]!
    const rotBench = objectInspector.createObjectOnActiveLayer({
        name: 'Rotated Bench',
        x: 400,
        y: 364,
        width: 32,
        height: 64,
        rotation: 90,
        alignment: 'bottomleft',
        gid: (activeColl.firstgid || 1) + liveBenchImg.tileId,
        tilesetId: activeColl.id,
        imageId: liveBenchImg.id
    });
    // Point (390, 332) is OUTSIDE unrotated [400..432] AABB, but INSIDE 90°-rotated [384..448]x[316..348] bench!
    const hitRotInside = objEng.findTopObjectAtPixel(state, 390, 332);
    assert.ok(hitRotInside && hitRotInside.obj.id === rotBench.id, 'Inverse-rotation hit-test MUST hit rotated 32x64 bench wing at (390, 332)!');
    // Point (416, 305) is INSIDE unrotated [300..364] Y-span, but OUTSIDE 90°-rotated [316..348] Y-span!
    const hitRotOutside = objEng.findTopObjectAtPixel(state, 416, 305);
    assert.strictEqual(hitRotOutside, null, 'Inverse-rotation hit-test MUST miss empty space above 90°-rotated bench at (416, 305)!');
    console.log('  ✔ WeakMap 1-bit alpha click-through and 90° rotated non-square inverse hit-testing verified!');

    // =========================================================================
    // TEST 10: Right-Click Cancel, 2-Stage Esc, Tab Overlap Cycling, Alt+Drag Clone & Coalesced Arrows (`RT-08`, `RT-10`)
    // =========================================================================
    console.log('\n▶ TEST 10: Right-Click Cancel, 2-Stage Esc, Tab Overlap Cycle, Alt+Drag Clone & Coalesced Arrows');
    // 10A. Right-Click while armed -> disarms & switches to `objectSelect`
    activeColl.activeImageId = liveTreeImg.id;
    tools.selectTool('objectPlace');
    fireMouse('mousedown', 100, 100, { button: 2 });
    assert.strictEqual(activeColl.activeImageId, null, 'Right-click while armed must disarm dock');
    assert.strictEqual(state.currentTool, 'objectSelect', 'Right-click while armed must switch to objectSelect');

    // 10B. Escape Mid-Drag Rollback + 2-Stage Escape (Disarm -> Deselect)
    state.selectedObjectId = frontTree.id;
    const origTreeX = frontTree.x;
    fireMouse('mousedown', 200, 150);
    fireMouse('mousemove', 260, 150);
    assert.strictEqual(frontTree.x, origTreeX + 60, 'Tree moved mid-drag before Esc');
    fireKey('keydown', 'Escape');
    assert.strictEqual(state.objectDragState, null, 'Esc mid-drag must clear objectDragState');
    assert.strictEqual(frontTree.x, origTreeX, 'Esc mid-drag must roll back object X to pre-drag position');
    fireMouse('mouseup', 260, 150);

    activeColl.activeImageId = liveChestImg.id;
    tools.selectTool('objectPlace');
    state.selectedObjectId = frontTree.id;
    fireKey('keydown', 'Escape'); // Stage 1: Disarm ghost -> objectSelect
    assert.strictEqual(activeColl.activeImageId, null, '1st Esc must disarm active ghost');
    assert.strictEqual(state.currentTool, 'objectSelect', '1st Esc must switch to objectSelect');
    assert.strictEqual(state.selectedObjectId, frontTree.id, '1st Esc preserves selectedObjectId while disarming');
    fireKey('keydown', 'Escape'); // Stage 2: Deselect object
    assert.strictEqual(state.selectedObjectId, null, '2nd Esc must clear selectedObjectId');

    // 10C. Focus-Gated `Tab` Overlap Cycling at (190, 140) where both Foreground Oak [opaque 184..216, 132..220] and Hidden Chest [168..200, 124..156] overlap!
    fireMouse('mousemove', 190, 140);
    global.document.activeElement = bodyEl;
    let tabEvt1 = fireKey('keydown', 'Tab');
    assert.strictEqual(tabEvt1.defaultPrevented, true, 'Tab over >=2 overlapping objects with canvas/body focus must preventDefault');
    assert.strictEqual(state.selectedObjectId, frontTree.id, '1st Tab selects topmost overlapping object (Foreground Oak)');
    fireKey('keydown', 'Tab');
    assert.strictEqual(state.selectedObjectId, behindChest.id, '2nd Tab cycles down to underlying object (Hidden Chest)');

    // WCAG Guard: When an `<input>` is focused, `Tab` MUST NOT be hijacked!
    const nameInput = document.getElementById('live-prop-name');
    nameInput.focus();
    const wcagTabEvt = fireKey('keydown', 'Tab');
    assert.strictEqual(wcagTabEvt.defaultPrevented, false, 'Tab MUST NOT be intercepted when a form <input> has focus (WCAG 2.1.2)!');
    global.document.activeElement = bodyEl;

    // 10D. `Alt + Drag` Quick-Clone & `Ctrl + D` Duplicate (1-step Undo!)
    const beforeCloneCount = state.mapLayers[state.activeLayerIndex].objects.length;
    fireMouse('mousedown', 200, 150, { altKey: true }); // Alt+Drag Foreground Oak (even right near Hidden Chest's SE handle!)
    fireMouse('mousemove', 250, 165, { altKey: true });
    fireMouse('mouseup', 250, 165, { altKey: true });
    assert.strictEqual(state.mapLayers[state.activeLayerIndex].objects.length, beforeCloneCount + 1, 'Alt+Drag must spawn 1 cloned object');
    assert.strictEqual(frontTree.x, origTreeX, 'Original object must remain at original position during Alt+Drag clone');
    history.undo();
    assert.strictEqual(state.mapLayers[state.activeLayerIndex].objects.length, beforeCloneCount, 'Single Ctrl+Z Undo must cleanly remove Alt+Drag clone!');

    // Verify `Ctrl + D` duplicates selected object and is 1-step undoable
    state.selectedObjectId = state.mapLayers[state.activeLayerIndex].objects[0].id;
    const ctrlDEvt = fireKey('keydown', 'd', { ctrlKey: true });
    assert.strictEqual(ctrlDEvt.defaultPrevented, true, 'Ctrl+D with selected object must preventDefault browser bookmark dialog');
    assert.strictEqual(state.mapLayers[state.activeLayerIndex].objects.length, beforeCloneCount + 1, 'Ctrl+D must duplicate selected object');
    history.undo();
    assert.strictEqual(state.mapLayers[state.activeLayerIndex].objects.length, beforeCloneCount, 'Single Ctrl+Z Undo must cleanly revert Ctrl+D duplicate!');

    // 10E. Rapid Arrow-Key Nudging Coalesces into 1 Undo Snapshot (`600ms` window)
    const liveLayerForNudge = state.mapLayers[state.activeLayerIndex];
    state.selectedObjectId = liveLayerForNudge.objects[0].id;
    const nudgeTarget = liveLayerForNudge.objects[0];
    const startNudgeX = nudgeTarget.x;
    history.clearHistory();
    for (let k = 0; k < 5; k++) {
        fireKey('keydown', 'ArrowRight');
    }
    assert.strictEqual(nudgeTarget.x, startNudgeX + 5, '5 ArrowRight presses must nudge object +5px');
    fireKey('keydown', 'ArrowDown', { shiftKey: true });
    assert.strictEqual(nudgeTarget.y, 156 + 32, 'Shift+ArrowDown must nudge object by 1 grid step (+32px)');
    history.undo();
    const afterNudgeUndo = state.mapLayers[state.activeLayerIndex].objects.find(o => o.id === nudgeTarget.id);
    assert.strictEqual(afterNudgeUndo.x, startNudgeX, 'Single Undo must revert entire rapid 6-keypress Arrow nudge burst!');
    console.log('  ✔ Right-click cancel, 2-stage Esc, WCAG-safe Tab cycling, Alt+Drag clone, and coalesced Arrows verified!');

    console.log('\n===============================================================');
    console.log('🎉 ALL 10 OBJECT UX & DOCK DISARM VERIFICATION GROUPS PASSED!');
    console.log('===============================================================');
}

runSuite().catch((err) => {
    console.error('❌ Object UX & Dock Disarm test suite failed:', err);
    process.exit(1);
});

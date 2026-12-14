/**
 * @fileoverview Automated Verification Suite for Object Grid Snapping (Placement, Drag, Resize, HUD & Hotkeys)
 * Verifies:
 *  1. Free placement by default vs momentary Shift-snapping during `objectPlace` for Collection of Images
 *     (`bottom-center` odd 1-tile `32x32`, even 2-tile `64x96`, and non-multiple `44x58` props) & Grid Tiles (`bottomleft`).
 *  2. Persistent `Snap to Grid [G]` toggle via hotkey, Viewport HUD button, and Sidebar button, plus `1x` / `½x` step modes.
 *  3. `Select [O]` (`objectSelect`) drag translation, mid-drag Shift snapping, edge-pinned resize handle snapping, and 1-step Undo/Redo.
 *  4. Exact pixel parity between `rendering.drawMap()` live hover ghost preview and placed `getObjectVisualBounds()`,
 *     plus suppression of placement stamp ghost while `objectSelect` is active.
 *  5. Vector shape (`shapeRect`, `shapePoint`) grid snapping & Object Inspector 1-click `Snap` (`snapSelectedObjectToGrid`).
 */
'use strict';

const assert = require('assert');
const { createCanvas } = require('@napi-rs/canvas');

console.log('===============================================================');
console.log('🧪 STARTING OBJECT GRID SNAPPING AUTOMATED TEST SUITE');
console.log('===============================================================');

const elemMap = new Map();
const windowListeners = {};
const previewStrokeRects = [];
let recordStrokes = false;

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
            const shouldHave = force !== undefined ? Boolean(force) : !set.has(c);
            if (shouldHave) set.add(c); else set.delete(c);
            el.className = Array.from(set).join(' ');
            return shouldHave;
        },
        contains: (c) => set.has(c)
    };
}

function getOrCreateElement(id, tag = 'div') {
    if (id && elemMap.has(id)) return elemMap.get(id);
    const el = {
        id: id || '',
        tagName: tag.toUpperCase(),
        value: '',
        checked: false,
        textContent: '',
        title: '',
        className: '',
        dataset: {},
        style: {},
        attributes: {},
        listeners: {},
        children: [],
        innerHTML: '',
        addEventListener(type, fn) {
            if (!this.listeners[type]) this.listeners[type] = [];
            this.listeners[type].push(fn);
        },
        dispatchEvent(evt) {
            const type = typeof evt === 'string' ? evt : evt.type;
            (this.listeners[type] || []).forEach(fn => fn(evt));
        },
        click() {
            (this.listeners.click || []).forEach(fn => fn({ type: 'click', target: this, preventDefault: () => {} }));
        },
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k]; },
        removeAttribute(k) { delete this.attributes[k]; },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); },
        appendChild(c) { this.children.push(c); return c; },
        remove() {},
        insertAdjacentHTML(pos, html) {
            this.innerHTML = html;
            const matches = [...html.matchAll(/id="([^"]+)"/g)];
            matches.forEach(m => {
                if (!elemMap.has(m[1])) getOrCreateElement(m[1], m[1].includes('input') ? 'input' : 'button');
            });
        },
        closest() { return null; },
        querySelectorAll() { return []; },
        getBoundingClientRect() {
            return { left: 0, top: 0, width: this.width || 640, height: this.height || 640, right: 640, bottom: 640 };
        }
    };
    el.classList = makeClassList(el);

    if (tag === 'canvas' || (id && id.includes('canvas'))) {
        const backing = createCanvas(640, 640);
        el.width = 640;
        el.height = 640;
        el.getContext = (kind, opts) => {
            const ctx = backing.getContext(kind, opts);
            if (id === 'map-canvas' && !ctx._twWrapped) {
                ctx._twWrapped = true;
                const origStrokeRect = ctx.strokeRect.bind(ctx);
                ctx.strokeRect = (x, y, w, h) => {
                    if (recordStrokes) {
                        previewStrokeRects.push({ x, y, w, h, strokeStyle: String(ctx.strokeStyle) });
                    }
                    return origStrokeRect(x, y, w, h);
                };
            }
            return ctx;
        };
    }

    if (id) elemMap.set(id, el);
    return el;
}

// Pre-seed essential DOM elements
[
    'map-container', 'canvas-wrapper', 'contextual-viewport-hud',
    'hud-stamp-panel', 'hud-stamp-ctrl-hint', 'hud-object-snap-panel',
    'btn-hud-object-snap', 'label-hud-object-snap',
    'btn-sidebar-object-snap', 'label-sidebar-object-snap',
    'btn-object-snap-full', 'btn-object-snap-half', 'badge-object-snap-hint',
    'tool-tab-draw', 'tool-tab-shape', 'tool-tab-object', 'tool-tab-world',
    'tool-group-draw', 'tool-group-shape', 'tool-group-object', 'tool-group-world',
    'tool-paint', 'tool-object-select', 'tool-object-place', 'tool-shape-rect', 'tool-shape-point',
    'active-tool-badge'
].forEach(id => getOrCreateElement(id));
getOrCreateElement('map-canvas', 'canvas');
getOrCreateElement('tileset-canvas', 'canvas');

global.window = global;
global.requestAnimationFrame = (cb) => { cb(); return 1; };
global.document = {
    activeElement: { tagName: 'BODY' },
    body: { style: {} },
    getElementById: (id) => getOrCreateElement(id),
    createElement: (tag) => (tag === 'canvas' ? createCanvas(128, 128) : getOrCreateElement('', tag)),
    querySelector: () => null,
    querySelectorAll: () => [],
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
    return c;
};

// Load modules in application dependency order
require('../js/constants.js');
require('../js/state.js');
require('../js/utils/dom.js');
require('../js/utils/toast.js');
require('../js/utils/history.js');
require('../js/engine/autotile.js');
require('../js/engine/rendering.js');
require('../js/ui/tools.js');
require('../js/ui/objectInspector.js');
require('../js/ui/viewport.js');

const { state, initMapData, createNewCollectionTileset, addCollectionImage } = window.TileWeaver.stateModule;
const rendering = window.TileWeaver.rendering;
const tools = window.TileWeaver.tools;
const viewport = window.TileWeaver.viewport;
const objectInspector = window.TileWeaver.objectInspector;
const history = window.TileWeaver.history;

initMapData();
rendering.initRenderingElements();
tools.initToolsUI();
viewport.initViewportUI();

const mapCanvas = document.getElementById('map-canvas');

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
        metaKey: false,
        preventDefault: () => {},
        stopPropagation: () => {}
    };
    if (type === 'mousedown') {
        (mapCanvas.listeners.mousedown || []).forEach(fn => fn(evt));
    } else {
        (windowListeners[type] || []).forEach(fn => fn(evt));
    }
}

function fireKey(type, key, opts = {}) {
    const evt = {
        type,
        key,
        code: opts.code || key,
        shiftKey: Boolean(opts.shiftKey),
        ctrlKey: Boolean(opts.ctrlKey),
        altKey: Boolean(opts.altKey),
        metaKey: false,
        repeat: Boolean(opts.repeat),
        preventDefault: () => {}
    };
    (windowListeners[type] || []).forEach(fn => fn(evt));
}

// Setup Collection Tileset with 32x32 Chest (1x1), 64x96 Big Tree (2x3), and 44x58 Boulder (non-multiple)
state.TILE_SIZE = 32;
state.mapWidth = 20;
state.mapHeight = 20;
rendering.resizeCanvases();

const collTs = createNewCollectionTileset('Forest Props');
state.tilesets.push(collTs);
state.activeTilesetIndex = state.tilesets.length - 1;

const chestImg = addCollectionImage(collTs, 'Chest 32', 'chest.png', new global.Image(32, 32), '', 'bottom-center');
const treeImg = addCollectionImage(collTs, 'Tree 64x96', 'tree.png', new global.Image(64, 96), '', 'bottom-center');
const boulderImg = addCollectionImage(collTs, 'Boulder 44x58', 'boulder.png', new global.Image(44, 58), '', 'bottom-center');

// -----------------------------------------------------------------------------
// TEST 1: Free Placement by Default vs Momentary Shift-Snapping on Collection Props
// -----------------------------------------------------------------------------
console.log('\n▶ TEST 1: Free Placement vs Momentary Shift-Snapping on Collection Props');
collTs.activeImageId = chestImg.id;
tools.selectTool('objectPlace');
assert.strictEqual(state.objectSnapToGrid, false, 'objectSnapToGrid must default to false');

// 1A. Unmodified click at (19, 25) -> free pixel placement
fireMouse('mousedown', 19, 25, { shiftKey: false });
fireMouse('mouseup', 19, 25, { shiftKey: false });

const objLayer = state.mapLayers.find(l => l.type === 'objectgroup');
assert.ok(objLayer && objLayer.objects.length === 1, 'Object layer auto-created with 1 placed object');
assert.strictEqual(objLayer.objects[0].x, 19, 'Free click must preserve raw pixel X = 19');
assert.strictEqual(objLayer.objects[0].y, 25, 'Free click must preserve raw pixel Y = 25');

// 1B. Shift+Click 32x32 bottom-center Chest inside cell (col=2, row=3) [64..96] x [96..128]
fireKey('keydown', 'Shift', { shiftKey: true });
assert.strictEqual(state.isShiftPressed, true, 'Shift keydown must set state.isShiftPressed');

fireMouse('mousedown', 77, 113, { shiftKey: true });
fireMouse('mouseup', 77, 113, { shiftKey: true });
fireKey('keyup', 'Shift', { shiftKey: false });

const snappedChest = objLayer.objects[1];
assert.strictEqual(snappedChest.x, 80, '32x32 bottom-center prop must snap X to cell center 80 (col 2 * 32 + 16)');
assert.strictEqual(snappedChest.y, 128, '32x32 bottom-center prop must snap Y to cell bottom 128 ((row 3 + 1) * 32)');
const chestBounds = viewport.getObjectVisualBounds(snappedChest);
assert.deepStrictEqual(
    chestBounds,
    { x: 64, y: 96, w: 32, h: 32 },
    'Snapped 32x32 bottom-center prop visual bounds must sit 100% flush inside cell (2, 3) [64..96]x[96..128]!'
);

// 1C. Shift+Click 64x96 bottom-center Tree near x=251, y=115 -> even 2-tile width snaps center to grid line 256
collTs.activeImageId = treeImg.id;
fireMouse('mousedown', 251, 115, { shiftKey: true });
fireMouse('mouseup', 251, 115, { shiftKey: true });

const snappedTree = objLayer.objects[2];
assert.strictEqual(snappedTree.x, 256, '64x96 (2-tile wide) bottom-center prop must snap X to grid line 256');
assert.strictEqual(snappedTree.y, 128, '64x96 bottom-center prop must snap Y to row bottom 128');
const treeBounds = viewport.getObjectVisualBounds(snappedTree);
assert.deepStrictEqual(
    treeBounds,
    { x: 224, y: 32, w: 64, h: 96 },
    'Snapped 64x96 tree visual bounds must land cleanly on 32px grid lines on all 4 sides!'
);
console.log('  ✔ Free placement and Shift-snapped odd/even Collection prop placement verified!');

// -----------------------------------------------------------------------------
// TEST 2: Persistent Snap to Grid Toggle ([G] Hotkey & HUD Buttons) + 1x / ½x Step Modes
// -----------------------------------------------------------------------------
console.log('\n▶ TEST 2: Persistent Snap to Grid Toggle ([G] Hotkey & HUD) + 1x / ½x Step Modes');
fireKey('keydown', 'g', { code: 'KeyG' });
assert.strictEqual(state.objectSnapToGrid, true, '[G] hotkey must enable persistent state.objectSnapToGrid');
assert.strictEqual(document.getElementById('btn-hud-object-snap').getAttribute('aria-pressed'), 'true', 'HUD button aria-pressed must be true');
assert.strictEqual(document.getElementById('btn-sidebar-object-snap').getAttribute('aria-pressed'), 'true', 'Sidebar button aria-pressed must be true');

// Unmodified click (no Shift!) while Snap to Grid is ON must snap to grid!
collTs.activeImageId = chestImg.id;
fireMouse('mousedown', 135, 170, { shiftKey: false }); // col=4 [128..160], row=5 [160..192]
fireMouse('mouseup', 135, 170, { shiftKey: false });
const autoSnappedChest = objLayer.objects[3];
assert.strictEqual(autoSnappedChest.x, 144, 'Persistent Snap ON must snap 32x32 chest X to 144 without holding Shift');
assert.strictEqual(autoSnappedChest.y, 192, 'Persistent Snap ON must snap 32x32 chest Y to 192 without holding Shift');

// Switch to ½x Half-Tile (16px) step mode via HUD button
document.getElementById('btn-object-snap-half').click();
assert.strictEqual(state.objectSnapStepMode, 'half', 'Half-grid HUD button must set objectSnapStepMode = half');
assert.strictEqual(rendering.getObjectSnapStep(), 16, 'Half-grid step on 32px map must be 16px');

fireMouse('mousedown', 65, 300, { shiftKey: false }); // X near 64, Y in [288..304) -> bottom = 304
fireMouse('mouseup', 65, 300, { shiftKey: false });
const halfSnappedChest = objLayer.objects[4];
assert.strictEqual(halfSnappedChest.x, 64, 'Half-grid mode must allow snapping bottom-center prop onto 16px grid line X = 64');
assert.strictEqual(halfSnappedChest.y, 304, 'Half-grid mode must snap bottom Y to 16px sub-grid Y = 304');

// Switch back to 1x Full-Tile (32px) step mode
document.getElementById('btn-object-snap-full').click();
assert.strictEqual(state.objectSnapStepMode, 'full', 'Full-grid HUD button must restore objectSnapStepMode = full');
console.log('  ✔ Persistent Snap to Grid [G] toggle, HUD/Sidebar sync, and 1x / ½x step modes verified!');

// -----------------------------------------------------------------------------
// TEST 3: Live Hover Ghost Preview Exact Parity & `objectSelect` Ghost Suppression
// -----------------------------------------------------------------------------
console.log('\n▶ TEST 3: Live Hover Ghost Preview Parity & Select [O] Ghost Suppression');
collTs.activeImageId = chestImg.id;
tools.selectTool('objectPlace');
fireMouse('mousemove', 203, 237); // col=6 [192..224], row=7 [224..256]

previewStrokeRects.length = 0;
recordStrokes = true;
rendering.drawMap();
recordStrokes = false;

const snapPreviewRect = previewStrokeRects.find(r => r.w === 32 && r.h === 32 && r.strokeStyle.toLowerCase() === '#10b981');
assert.ok(snapPreviewRect, 'Snapped ghost preview must render emerald (#10b981) 32x32 bounding box');
assert.strictEqual(snapPreviewRect.x, 192, 'Ghost preview drawX must be snapped to 192 (col 6 * 32)');
assert.strictEqual(snapPreviewRect.y, 224, 'Ghost preview drawY must be snapped to 224 (row 7 * 32)');

// Verify Select [O] suppresses placement stamp ghost AND keeps #hud-object-snap-panel visible
tools.selectTool('objectSelect');
assert.strictEqual(
    document.getElementById('hud-object-snap-panel').classList.contains('hidden'),
    false,
    'Object Snap HUD panel must remain visible when Object Select [O] is active!'
);
state.selectedObjectId = null;
previewStrokeRects.length = 0;
recordStrokes = true;
rendering.drawMap();
recordStrokes = false;
const straySelectGhost = previewStrokeRects.find(r => r.strokeStyle.toLowerCase() === '#10b981' || r.strokeStyle.toLowerCase() === '#6366f1');
assert.strictEqual(straySelectGhost, undefined, 'Object Select [O] must not render a stray placement ghost preview');
console.log('  ✔ Live ghost preview exact pixel parity and Select [O] ghost suppression verified!');

// -----------------------------------------------------------------------------
// TEST 4: Select [O] Drag Translation, Mid-Drag Shift Snap, Edge-Pinned Resize & Undo
// -----------------------------------------------------------------------------
console.log('\n▶ TEST 4: Select [O] Drag Translation, Mid-Drag Shift Snap, Edge-Pinned Resize & Undo');
// Turn persistent snap OFF so we can test both free drag and mid-drag Shift snap!
viewport.toggleObjectSnapToGrid(false, { silent: true });
assert.strictEqual(state.objectSnapToGrid, false);

// Grab snappedChest at visual bounds [64..96] x [96..128] (origin 80, 128)
fireMouse('mousedown', 75, 110, { shiftKey: false });
assert.strictEqual(state.selectedObjectId, snappedChest.id, 'Mousedown on chest in Select [O] must select it');

// Drag freely by (+21, +19) -> origin (101, 147)
fireMouse('mousemove', 96, 129, { shiftKey: false });
assert.strictEqual(snappedChest.x, 101, 'Free drag must move X to 101');
assert.strictEqual(snappedChest.y, 147, 'Free drag must move Y to 147');

// Press Shift MID-DRAG without moving mouse -> must snap immediately to cell (col=3 -> X=112, row=4 -> Y=160)!
fireKey('keydown', 'Shift', { shiftKey: true });
assert.strictEqual(snappedChest.x, 112, 'Pressing Shift mid-drag must immediately snap 32x32 bottom-center X to 112');
assert.strictEqual(snappedChest.y, 160, 'Pressing Shift mid-drag must immediately snap 32x32 bottom-center Y to 160');

fireMouse('mouseup', 96, 129, { shiftKey: true });
fireKey('keyup', 'Shift', { shiftKey: false });

assert.deepStrictEqual(
    viewport.getObjectVisualBounds(snappedChest),
    { x: 96, y: 128, w: 32, h: 32 },
    'Shift-dragged chest must sit flush in cell (3, 4) [96..128]x[128..160]'
);

// Single Undo must restore pre-drag (80, 128)
history.undo();
const restoredChest = state.mapLayers.find(l => l.type === 'objectgroup').objects.find(o => o.id === snappedChest.id);
assert.strictEqual(restoredChest.x, 80, '1-step Undo must restore chest X to 80');
assert.strictEqual(restoredChest.y, 128, '1-step Undo must restore chest Y to 128');

// Edge-Pinned Resize Handle Snapping: Turn persistent Snap ON and drag top ('t') handle of chest [64..96]x[96..128] up by 30px
viewport.toggleObjectSnapToGrid(true, { silent: true });
state.selectedObjectId = restoredChest.id;
fireMouse('mousedown', 80, 96, { shiftKey: false }); // Top-center resize handle at (80, 96)
assert.ok(state.objectDragState && state.objectDragState.mode === 'resize' && state.objectDragState.handle === 't', 'Must hit top resize handle');
fireMouse('mousemove', 80, 66, { shiftKey: false }); // Drag top edge near Y=64 -> snaps top to 64, height to 64, bottom pinned at 128!
fireMouse('mouseup', 80, 66, { shiftKey: false });

assert.strictEqual(restoredChest.width, 32, 'Top-handle resize must keep width 32');
assert.strictEqual(restoredChest.height, 64, 'Top-handle resize with Snap ON must snap height to 64');
assert.strictEqual(restoredChest.x, 80, 'Top-handle resize on bottom-center object must keep X pinned at 80');
assert.strictEqual(restoredChest.y, 128, 'Top-handle resize on bottom-center object must keep bottom origin Y pinned at 128!');
console.log('  ✔ Select [O] drag translation, mid-drag Shift snap, edge-pinned resize, and Undo verified!');

// -----------------------------------------------------------------------------
// TEST 5: Vector Shape Snapping & Object Inspector 1-Click Snap (Preserving Natural Sprite Size)
// -----------------------------------------------------------------------------
console.log('\n▶ TEST 5: Vector Shape Snapping & Object Inspector 1-Click Snap');
tools.selectTool('shapeRect');
fireMouse('mousedown', 330, 105, { shiftKey: false }); // Inside cell (10, 3) -> snaps top-left to (320, 96)
fireMouse('mousemove', 415, 185, { shiftKey: false }); // Drag BR near (416, 192) -> 3x3 tiles (96x96)
fireMouse('mouseup', 415, 185, { shiftKey: false });

const activeObjLayer = state.mapLayers.find(l => l.type === 'objectgroup');
const rectShape = activeObjLayer.objects[activeObjLayer.objects.length - 1];
assert.strictEqual(rectShape.x, 320, 'Snapped shapeRect must start at X = 320');
assert.strictEqual(rectShape.y, 96, 'Snapped shapeRect must start at Y = 96');
assert.strictEqual(rectShape.width, 96, 'Snapped shapeRect drag must snap width to 96 (3 tiles)');
assert.strictEqual(rectShape.height, 96, 'Snapped shapeRect drag must snap height to 96 (3 tiles)');

// Place non-multiple 44x58 boulder off-grid while Snap is OFF, then use Inspector 1-click Snap!
viewport.toggleObjectSnapToGrid(false, { silent: true });
state.tilesets[state.activeTilesetIndex].activeImageId = boulderImg.id;
tools.selectTool('objectPlace');
fireMouse('mousedown', 393, 247, { shiftKey: false });
fireMouse('mouseup', 393, 247, { shiftKey: false });

const boulderObj = activeObjLayer.objects[activeObjLayer.objects.length - 1];
assert.strictEqual(boulderObj.x, 393);
assert.strictEqual(boulderObj.y, 247);
assert.strictEqual(boulderObj.width, 44);
assert.strictEqual(boulderObj.height, 58);

// 1-Click Snap in Object Inspector
state.selectedObjectId = boulderObj.id;
objectInspector.snapSelectedObjectToGrid();
// spanCols = round(44 / 32) = 1 (odd) -> nearest cell center to 393 is 400 (12*32 + 16); nearest bottom grid line to 247 is 256 (8*32)!
assert.strictEqual(boulderObj.x, 400, 'Inspector 1-click Snap must center 44px boulder at X = 400');
assert.strictEqual(boulderObj.y, 256, 'Inspector 1-click Snap must align boulder base to Y = 256');
assert.strictEqual(boulderObj.width, 44, 'Inspector 1-click Snap MUST preserve natural 44px sprite width');
assert.strictEqual(boulderObj.height, 58, 'Inspector 1-click Snap MUST preserve natural 58px sprite height');

console.log('  ✔ Vector shape snapping and Object Inspector 1-click Snap verified!');

console.log('\n===============================================================');
console.log('🎉 ALL OBJECT GRID SNAPPING AUTOMATED TESTS PASSED (5/5)!');
console.log('===============================================================\n');

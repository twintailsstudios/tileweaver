/**
 * @fileoverview Comprehensive Adversarial & End-to-End Test Suite for the 2.5D Interior Wallpaper Facade & Wall Portal System
 * @subsystem Wallpaper Facade Engine, Wall Portals, Overlay Compositor, Autotiling, 2.5D Elevation/Physics, Rendering, History, Export/Import & Wizard/HUD UI
 *
 * Covers all 6 core test groups & Red-Team invariants:
 *  1. Dual-Tier `4x4` Core (16-Slot) & `6x5` Studio (30-Slot) Slot Matrix, 16->30 Fallback, Variations, Seam Modes & `halfCrop` Shadows
 *  2. Magnetic Upward Raycast Brush, 2-Tile Corridor 1-Row Floor Reserve (`Shift` Override), Stepped L-Corner Non-Welding, `Alt`-Erase & Cross-Layer Snapping
 *  3. Reactive `wall_9x3` Mutation Pruning/Splitting & Unified `overlayCompositor` Survival (Dual-Grid, Static Props, Resize, Clone, Delete Tileset)
 *  4. Same-Layer `underBase` Furniture Protection & Real `@napi-rs/canvas` Pixel Draw-Order Verification (`Decor` vs `Ground` vs `Arch Overhang`)
 *  5. Non-Destructive `layer.wallPortals[]` (`Door`, `Arch`, `Window` + Sunbeam), Side-Wall (`pipeV`) Non-Self-Bricking (`capS` Suppression) & Guarded Room Back-Wall Fill BFS
 *  6. Stroke-Delta + Snapshot Undo/Redo, Derived Passability & `twCliffNav16` RLE, `Z=0` + `Z=1` Elevated Plateau `.tmj` / Pre-Expanded / Native v3.3 / PNG Export & Idempotent Re-Import, plus Wizard/HUD/Swatch UI
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createCanvas, Image: NapiImage } = require('@napi-rs/canvas');

console.log('===============================================================');
console.log('🧱 STARTING 2.5D WALLPAPER FACADE & WALL PORTALS TEST SUITE');
console.log('===============================================================\n');

const ROOT_DIR = path.resolve(__dirname, '..');

// -----------------------------------------------------------------------------
// Headless DOM + Real @napi-rs/canvas Harness
// -----------------------------------------------------------------------------
const domElements = new Map();
const windowListeners = {};
const downloads = [];

function createMockElement(id = '', tagName = 'DIV') {
    const tag = String(tagName || 'DIV').toUpperCase();
    if (tag === 'CANVAS') {
        const c = createCanvas(384, 384);
        c.id = id;
        c.tagName = 'CANVAS';
        c.style = {};
        const cls = new Set();
        c.classList = {
            add: (...xs) => xs.forEach(x => cls.add(x)),
            remove: (...xs) => xs.forEach(x => cls.delete(x)),
            toggle: (x, force) => {
                const next = force !== undefined ? !!force : !cls.has(x);
                if (next) cls.add(x); else cls.delete(x);
                return next;
            },
            contains: (x) => cls.has(x)
        };
        c.listeners = {};
        c.addEventListener = (ev, fn) => {
            c.listeners[ev] = c.listeners[ev] || [];
            c.listeners[ev].push(fn);
        };
        c.getBoundingClientRect = () => ({ left: 0, top: 0, width: c.width || 384, height: c.height || 384 });
        return c;
    }

    const classes = new Set();
    const listeners = {};
    let _className = '';
    const el = {
        id,
        tagName: tag,
        value: '',
        checked: false,
        disabled: false,
        textContent: '',
        innerHTML: '',
        title: '',
        dataset: {},
        style: { setProperty: () => {} },
        children: [],
        listeners,
        get className() { return _className; },
        set className(val) {
            _className = String(val || '');
            classes.clear();
            _className.split(/\s+/).filter(Boolean).forEach(x => classes.add(x));
        },
        classList: {
            add: (...xs) => xs.forEach(x => classes.add(x)),
            remove: (...xs) => xs.forEach(x => classes.delete(x)),
            toggle: (x, force) => {
                const next = force !== undefined ? !!force : !classes.has(x);
                if (next) classes.add(x); else classes.delete(x);
                return next;
            },
            contains: (x) => classes.has(x)
        },
        addEventListener: (ev, fn) => {
            listeners[ev] = listeners[ev] || [];
            listeners[ev].push(fn);
        },
        click: (evExtra = {}) => {
            (listeners.click || []).forEach(fn => fn({
                target: el,
                currentTarget: el,
                preventDefault: () => {},
                stopPropagation: () => {},
                ...evExtra
            }));
        },
        appendChild: (ch) => { el.children.push(ch); ch.parentNode = el; return ch; },
        removeChild: (ch) => { el.children = el.children.filter(x => x !== ch); },
        insertAdjacentHTML: () => {},
        setAttribute: (k, v) => { if (k === 'disabled') el.disabled = true; el[k] = v; },
        removeAttribute: (k) => { if (k === 'disabled') el.disabled = false; delete el[k]; },
        hasAttribute: (k) => (k === 'disabled' ? !!el.disabled : k in el),
        querySelector: () => null,
        querySelectorAll: () => [],
        scrollIntoView: () => {},
        scrollTo: () => {},
        scrollLeft: 0,
        scrollTop: 0,
        clientWidth: 384,
        clientHeight: 384,
        focus: () => {},
        select: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 384, height: 384 })
    };
    return el;
}

[
    'map-canvas', 'grid-canvas', 'tileset-canvas', 'dock-tileset-canvas',
    'terrain-tileset-canvas', 'terrain-preview-canvas',
    'terrain-canvas-mat1', 'terrain-canvas-mat2', 'terrain-canvas-mat3'
].forEach(cid => {
    domElements.set(cid, createMockElement(cid, 'CANVAS'));
});

global.window = {
    innerWidth: 1600,
    innerHeight: 900,
    devicePixelRatio: 1,
    addEventListener: (ev, fn) => {
        windowListeners[ev] = windowListeners[ev] || [];
        windowListeners[ev].push(fn);
    },
    confirm: () => true,
    alert: () => {},
    requestAnimationFrame: (cb) => cb()
};
global.confirm = () => true;
global.alert = () => {};
global.requestAnimationFrame = global.window.requestAnimationFrame;

global.document = {
    readyState: 'complete',
    activeElement: { tagName: 'BODY' },
    body: createMockElement('body', 'BODY'),
    getElementById: (id) => {
        if (!domElements.has(id)) {
            const tag = id.includes('canvas') ? 'CANVAS' : (id.includes('input') || id.includes('width') || id.includes('height') ? 'INPUT' : 'DIV');
            domElements.set(id, createMockElement(id, tag));
        }
        return domElements.get(id);
    },
    createElement: (tag) => createMockElement('', tag),
    createDocumentFragment: () => createMockElement('frag', 'FRAGMENT'),
    querySelector: () => null,
    querySelectorAll: (sel) => {
        if (sel === '.btn-tool-active' || sel === '.btn-toggle-active') {
            const cls = sel.slice(1);
            return Array.from(domElements.values()).filter(e => e.classList && e.classList.contains(cls));
        }
        return [];
    }
};

const dataUrlCanvasRegistry = new Map();

global.Image = function(w = 256, h = 192) {
    const c = createCanvas(w, h);
    c.naturalWidth = w;
    c.naturalHeight = h;
    let _src = '';
    Object.defineProperty(c, 'src', {
        get() { return _src; },
        set(val) {
            _src = val;
            if (typeof val === 'string' && dataUrlCanvasRegistry.has(val)) {
                const srcCanvas = dataUrlCanvasRegistry.get(val);
                c.width = srcCanvas.width;
                c.height = srcCanvas.height;
                c.naturalWidth = srcCanvas.width;
                c.naturalHeight = srcCanvas.height;
                const ctx = c.getContext('2d');
                ctx.clearRect(0, 0, c.width, c.height);
                ctx.drawImage(srcCanvas, 0, 0);
            }
            if (typeof c.onload === 'function') c.onload();
        }
    });
    return c;
};

// Load TileWeaver modules in exact production `index.html` script order
const moduleFiles = [
    'js/constants.js',
    'js/state.js',
    'js/utils/dom.js',
    'js/utils/toast.js',
    'js/utils/history.js',
    'js/engine/cliffTransitions.js',
    'js/engine/wallPortals.js',
    'js/engine/wallpaperFacade.js',
    'js/engine/overlayCompositor.js',
    'js/engine/cliffNavCompiler.js',
    'js/engine/cliffElevation.js',
    'js/engine/autotile.js',
    'js/engine/rendering.js',
    'js/engine/exportImport.js',
    'js/ui/tools.js',
    'js/ui/header.js',
    'js/ui/layerManager.js',
    'js/ui/tilesetManager.js',
    'js/ui/terrainSwatches.js',
    'js/ui/autotileWizard.js',
    'js/ui/cliffBrushHud.js',
    'js/ui/wallpaperBrushHud.js',
    'js/ui/viewport.js'
];

for (const relPath of moduleFiles) {
    const absPath = path.join(ROOT_DIR, relPath);
    eval(fs.readFileSync(absPath, 'utf8'));
}

window.TileWeaver.exportImport.downloadFile = (content, filename, mimeType) => {
    downloads.push({ content, filename, mimeType });
};

const constants = window.TileWeaver.constants;
const { state, initMapData } = window.TileWeaver.stateModule;
const history = window.TileWeaver.history;
const wallPortals = window.TileWeaver.wallPortals;
const wallpaperFacade = window.TileWeaver.wallpaperFacade;
const overlayCompositor = window.TileWeaver.overlayCompositor;
const cliffNavCompiler = window.TileWeaver.cliffNavCompiler;
const cliffElevation = window.TileWeaver.cliffElevation;
const autotile = window.TileWeaver.autotile;
const rendering = window.TileWeaver.rendering;
const exportImport = window.TileWeaver.exportImport;
const tools = window.TileWeaver.tools;
const header = window.TileWeaver.header;
const layerManager = window.TileWeaver.layerManager;
const tilesetManager = window.TileWeaver.tilesetManager;
const swatches = window.TileWeaver.terrainSwatches;
const wizard = window.TileWeaver.autotileWizard;
const wpHud = window.TileWeaver.wallpaperBrushHud;

let passedTests = 0;
function runTest(title, fn) {
    try {
        fn();
        passedTests++;
        console.log(`  ✅ PASS: ${title}`);
    } catch (err) {
        console.error(`  ❌ FAIL: ${title}`);
        console.error(err);
        process.exit(1);
    }
}

// -----------------------------------------------------------------------------
// Fixtures: Color-Coded Tilesets & Autotiles (`wall_9x3`, `4x4` Core, `6x5` Studio, `6x5` Cliff, Props)
// -----------------------------------------------------------------------------
function makeTileset(id, name, cols, rows, painterFn) {
    const tsSize = 32;
    const canvas = createCanvas(cols * tsSize, rows * tsSize);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            if (painterFn) {
                painterFn(ctx, c, r, c * tsSize, r * tsSize, tsSize);
            } else {
                ctx.fillStyle = `rgb(${(c * 37 + 40) % 255}, ${(r * 53 + 60) % 255}, 180)`;
                ctx.fillRect(c * tsSize, r * tsSize, tsSize, tsSize);
            }
        }
    }
    canvas.naturalWidth = canvas.width;
    canvas.naturalHeight = canvas.height;
    const dataUrl = canvas.toDataURL('image/png');
    dataUrlCanvasRegistry.set(dataUrl, canvas);
    return {
        id,
        name,
        image: canvas,
        dataUrl,
        sourceData: dataUrl,
        tilewidth: tsSize,
        tileheight: tsSize,
        margin: 0,
        spacing: 0,
        type: 'grid',
        tileProperties: {}
    };
}

function createWall9x3Autotile(id, name, tilesetId) {
    const mapping = {};
    const mat = constants.WALL_9X3_MATRIX;
    for (let r = 0; r < mat.length; r++) {
        for (let c = 0; c < mat[r].length; c++) {
            const k = mat[r][c];
            if (k && !mapping[k]) {
                mapping[k] = [{ tx: c, ty: r, weight: 100, rate: 100, isBase: true }];
            }
        }
    }
    return {
        id,
        name,
        mode: '16tile',
        isWall: true,
        isCliff: false,
        isWallpaper: false,
        tilesetId,
        mat1Name: name,
        mapping
    };
}

function createWallpaperAutotile(id, name, tilesetId, tier = '6x5') {
    const mapping = {};
    const mat = tier === '4x4' ? constants.WALLPAPER_4X4_MATRIX : constants.WALLPAPER_STUDIO_6X5_MATRIX;
    for (let r = 0; r < mat.length; r++) {
        for (let c = 0; c < mat[r].length; c++) {
            const k = mat[r][c];
            if (k) {
                mapping[k] = [{ tx: c, ty: r, weight: 100, rate: 100, isBase: true }];
            }
        }
    }
    return {
        id,
        name,
        mode: 'wallpaper',
        isWall: false,
        isCliff: false,
        isWallpaper: true,
        tilesetId,
        mat1Name: name,
        mapping
    };
}

function createCliff6x5Autotile(id, name, tilesetId) {
    const mapping = {};
    const mat = constants.CLIFF_DIORAMA_6X5_MATRIX;
    for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 6; c++) {
            const k = mat[r][c];
            if (k) {
                mapping[k] = [{ tx: c, ty: r, weight: 100, rate: 100, isBase: true }];
            }
        }
    }
    return {
        id,
        name,
        mode: 'cliff_6x5',
        isCliff: true,
        isWall: false,
        isWallpaper: false,
        tilesetId,
        mat1Name: 'Plateau Stone',
        mat2Name: 'Cliff Rock',
        mapping
    };
}

function setupCleanIndoorProject(cols = 16, rows = 14) {
    state.mapWidth = cols;
    state.mapHeight = rows;
    state.GRID_COLS = cols;
    state.GRID_ROWS = rows;
    state.TILE_SIZE = 32;
    state.tilesets = [];
    state.autotiles = [];
    state.materials = [];
    state.animatedTiles = [];
    state.wallpaperBrushHeight = 2;
    state.wallpaperPreviewHeight = 2;
    state.wallpaperToolMode = 'brush';
    state.wallpaperSeamMode = 'trim';
    state.wallpaperWindowSunbeam = true;
    state.isAltPressed = false;
    state.isShiftPressed = false;
    initMapData();
    if (history.clearHistory) history.clearHistory();

    // `initMapData()` creates Layer 0 ("Base Layer (Ground)") & Layer 1 ("Details Layer (Decor)")
    const decorLayer = state.mapLayers[1];
    decorLayer.name = 'Walls & Decor';
    state.activeLayerIndex = 1;

    // Tileset 1: 9x3 Structural Stone Wall Caps (Navy `#1e3a8a`)
    const tsWall = makeTileset('ts_wall9x3', 'Stone Walls 9x3', 9, 3, (ctx, c, r, ox, oy, s) => {
        ctx.fillStyle = '#1e3a8a';
        ctx.fillRect(ox, oy, s, s);
        ctx.fillStyle = '#60a5fa';
        ctx.fillRect(ox + 2, oy + 2, s - 4, 6);
    });

    // Tileset 2: 4x4 Core Only Wallpaper (16-Slot Core `#9333ea`)
    const tsWp4x4 = makeTileset('ts_wp_core4x4', 'Oak Wainscot 4x4', 4, 4, (ctx, c, r, ox, oy, s) => {
        ctx.fillStyle = '#9333ea';
        ctx.fillRect(ox, oy, s, s);
    });

    // Tileset 3: 6x5 Studio Wallpaper (30-Slot Studio: `shadow_l` = `#0ea5e9`, `shadow_r` = `#f43f5e`, Face = `#a855f7`)
    const tsWp6x5 = makeTileset('ts_wp_studio6x5', 'Royal Studio 6x5', 6, 5, (ctx, c, r, ox, oy, s) => {
        const key = constants.WALLPAPER_STUDIO_6X5_MATRIX[r][c];
        if (key === 'shadow_l') {
            ctx.fillStyle = 'rgba(14, 165, 233, 1.0)';
            ctx.fillRect(ox, oy, s, s);
        } else if (key === 'shadow_r') {
            ctx.fillStyle = 'rgba(244, 63, 94, 1.0)';
            ctx.fillRect(ox, oy, s, s);
        } else if (key === 'shadow_c') {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
            ctx.fillRect(ox, oy, s, 10);
        } else {
            ctx.fillStyle = '#a855f7';
            ctx.fillRect(ox, oy, s, s);
        }
    });

    // Tileset 4: Static Furniture & Ground Props (Tile (0,0) = Opaque Bookcase `#22c55e`, Tile (1,0) = Golden Floor `#eab308`)
    const tsProps = makeTileset('ts_props', 'Interior Props', 4, 2, (ctx, c, r, ox, oy, s) => {
        if (c === 0 && r === 0) {
            ctx.fillStyle = '#22c55e';
            ctx.fillRect(ox, oy, s, s);
        } else if (c === 1 && r === 0) {
            ctx.fillStyle = '#eab308';
            ctx.fillRect(ox, oy, s, s);
        } else {
            ctx.fillStyle = '#f97316';
            ctx.fillRect(ox, oy, s, s);
        }
    });

    state.tilesets.push(tsWall, tsWp4x4, tsWp6x5, tsProps);

    const atWall = createWall9x3Autotile('at_wall_stone', 'Stone Wall', tsWall.id);
    const atWpCore = createWallpaperAutotile('at_wp_core', 'Oak Wainscot', tsWp4x4.id, '4x4');
    const atWpStudio = createWallpaperAutotile('at_wp_studio', 'Royal Paneling', tsWp6x5.id, '6x5');
    state.autotiles.push(atWall, atWpCore, atWpStudio);

    autotile.invalidateAutotileCaches();
    wallpaperFacade.stampWallpaperAutotileProperties(atWpCore, tsWp4x4);
    wallpaperFacade.stampWallpaperAutotileProperties(atWpStudio, tsWp6x5);
    swatches.syncMaterialsFromAutotiles();

    state.activeAutotileId = atWpStudio.id;
    return { tsWall, tsWp4x4, tsWp6x5, tsProps, atWall, atWpCore, atWpStudio, decorLayer, groundLayer: state.mapLayers[0] };
}

function refreshAutotile3x3(layerIdx, col, row) {
    for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
            const nc = col + dc;
            const nr = row + dr;
            if (nc >= 0 && nc < state.mapWidth && nr >= 0 && nr < state.mapHeight) {
                autotile.updateAutotileCell(layerIdx, nc, nr);
            }
        }
    }
}

function paintWallCell(layer, layerIdx, col, row, wallAutotileId = 'at_wall_stone') {
    layer.data[row][col] = {
        tilesetId: 'ts_wall9x3',
        tx: 0,
        ty: 0,
        autotileId: wallAutotileId
    };
    refreshAutotile3x3(layerIdx, col, row);
}

function buildWallRectRoom(layer, layerIdx, left, top, right, bottom, wallAutotileId = 'at_wall_stone') {
    for (let c = left; c <= right; c++) {
        paintWallCell(layer, layerIdx, c, top, wallAutotileId);
        paintWallCell(layer, layerIdx, c, bottom, wallAutotileId);
    }
    for (let r = top + 1; r < bottom; r++) {
        paintWallCell(layer, layerIdx, left, r, wallAutotileId);
        paintWallCell(layer, layerIdx, right, r, wallAutotileId);
    }
}

function getWallpaperOverlaysAt(layer, col, row) {
    const cell = layer.data[row] && layer.data[row][col];
    if (!cell || !Array.isArray(cell.overlays)) return [];
    return cell.overlays.filter(ov => ov && ov.isWallpaperOverlay);
}

function getWallpaperFaceOverlaysAt(layer, col, row) {
    return getWallpaperOverlaysAt(layer, col, row).filter(ov => !ov.isShadowOverlay);
}

function getPortalOverlaysAt(layer, col, row) {
    const cell = layer.data[row] && layer.data[row][col];
    if (!cell || !Array.isArray(cell.overlays)) return [];
    return cell.overlays.filter(ov => ov && ov.isPortalOverlay);
}

// =============================================================================
// TEST GROUP 1: 4x4 Core & 6x5 Studio Matrices, Fallback, Variations & Shadows
// =============================================================================
console.log('--- Group 1: Dual-Tier 4x4 Core & 6x5 Studio Slot Matrix & Resolution ---');

runTest('1.1 Canonical 4x4 Core (16-Slot) & 6x5 Studio (30-Slot) matrices and MODE_SLOTS invariants', () => {
    assert.strictEqual(constants.MAX_WALLPAPER_HEIGHT, 6);
    assert.deepStrictEqual(constants.WALLPAPER_HEIGHTS, [1, 2, 3, 4, 5, 6]);
    assert.strictEqual(constants.MAX_WALLPAPER_ROOM_FILL_CELLS, 2500);

    assert.strictEqual(constants.WALLPAPER_4X4_MATRIX.length, 4);
    constants.WALLPAPER_4X4_MATRIX.forEach(row => assert.strictEqual(row.length, 4));

    assert.strictEqual(constants.WALLPAPER_STUDIO_6X5_MATRIX.length, 5);
    constants.WALLPAPER_STUDIO_6X5_MATRIX.forEach((row, rIdx) => {
        assert.strictEqual(row.length, 6);
        if (rIdx < 4) {
            assert.deepStrictEqual(row.slice(0, 4), constants.WALLPAPER_4X4_MATRIX[rIdx]);
        }
    });

    const wpSlots = constants.MODE_SLOTS.wallpaper;
    assert.strictEqual(wpSlots.length, 30);
    const coreSlots = wpSlots.filter(s => s.requiredCore === true);
    const studioSlots = wpSlots.filter(s => s.requiredCore === false);
    assert.strictEqual(coreSlots.length, 16, 'Exactly 16 Required Core slots');
    assert.strictEqual(studioSlots.length, 14, 'Exactly 14 Optional Studio Extension slots');
});

runTest('1.2 Pure 4x4 (16-tile) Core assembly across H = 1..6 and W = 1..5 with graceful outer-corner fallback', () => {
    for (const width of [1, 2, 3, 5]) {
        for (let h = 1; h <= 6; h++) {
            const { decorLayer, atWpCore } = setupCleanIndoorProject(14, 14);
            const pts = [];
            for (let dc = 0; dc < width; dc++) {
                paintWallCell(decorLayer, 1, 3 + dc, 2);
                pts.push({ col: 3 + dc, row: 2 });
            }
            wallpaperFacade.applyWallpaperBrushStroke(1, pts, {
                autotileId: atWpCore.id,
                height: h
            });

            assert.strictEqual(decorLayer.wallpapers.length, width);
            for (let dc = 0; dc < width; dc++) {
                const c = 3 + dc;
                for (let dy = 1; dy <= h; dy++) {
                    const ovs = getWallpaperOverlaysAt(decorLayer, c, 2 + dy);
                    assert.strictEqual(ovs.length, 1, `Expected 1 wallpaper overlay at W=${width}, H=${h}, col=${c}, dy=${dy}`);
                    const sk = ovs[0].slotKey;
                    assert.strictEqual(constants.WALLPAPER_SLOT_METADATA[sk].isOptionalStudio, false, `4x4 Core must never pick unmapped Studio slot (${sk})`);

                    if (h === 1) {
                        if (width === 1) assert.strictEqual(sk, 'single_1x1');
                        else if (dc === 0) assert.strictEqual(sk, 'h1_l');
                        else if (dc === width - 1) assert.strictEqual(sk, 'h1_r');
                        else assert.strictEqual(sk, 'h1_c');
                    } else if (dy === 1) {
                        if (width === 1) assert.strictEqual(sk, 'col_top');
                        else if (dc === 0) assert.strictEqual(sk, 'top_l');
                        else if (dc === width - 1) assert.strictEqual(sk, 'top_r');
                        else assert.strictEqual(sk, 'top_c');
                    } else if (dy === h) {
                        if (width === 1) assert.strictEqual(sk, 'col_bot');
                        else if (dc === 0) assert.strictEqual(sk, 'bot_l');
                        else if (dc === width - 1) assert.strictEqual(sk, 'bot_r');
                        else assert.strictEqual(sk, 'bot_c');
                    } else {
                        if (width === 1) assert.strictEqual(sk, 'col_mid');
                        else if (dc === 0) assert.strictEqual(sk, 'mid_l');
                        else if (dc === width - 1) assert.strictEqual(sk, 'mid_r');
                        else assert.strictEqual(sk, 'mid_c');
                    }
                }
                assert.strictEqual(getWallpaperOverlaysAt(decorLayer, c, 2 + h + 1).length, 0);
            }
        }
    }
});

runTest('1.3 6x5 Studio inner corners (`top_l`) vs protruding outer bevels (`out_top_r`), H=2 variations (`var_top_1`/`var_bot_1`), Seam Mode & `halfCrop` 1-wide pillar shadow pixels', () => {
    const { decorLayer, atWpStudio, atWpCore } = setupCleanIndoorProject(18, 14);

    // Left corner at c=2 has a vertical side wall extending south (Inner Corner!), Right end at c=8 stops in open air (Outer Corner!)
    for (let c = 2; c <= 8; c++) paintWallCell(decorLayer, 1, c, 2);
    for (let r = 3; r <= 7; r++) paintWallCell(decorLayer, 1, 2, r);
    // Isolated 1-tile pillar at c=12, r=2
    paintWallCell(decorLayer, 1, 12, 2);

    const pts = [];
    for (let c = 3; c <= 8; c++) pts.push({ col: c, row: 2 });
    pts.push({ col: 12, row: 2 });
    wallpaperFacade.applyWallpaperBrushStroke(1, pts, { autotileId: atWpStudio.id, height: 2 });

    // c=3 abuts south-extending wall at c=2 -> Inner Left (`top_l`, `bot_l`)!
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 3, 3)[0].slotKey, 'top_l');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 3, 4)[0].slotKey, 'bot_l');

    // c=8 is an exposed peninsula end -> Protruding Outer Right (`out_top_r`, `out_bot_r`)!
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 8, 3)[0].slotKey, 'out_top_r');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 8, 4)[0].slotKey, 'out_bot_r');

    // Floor Contact Shadows at row `2 + 2 + 1 = 5`:
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 3, 5)[0].slotKey, 'shadow_l');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 5, 5)[0].slotKey, 'shadow_c');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 8, 5)[0].slotKey, 'shadow_r');

    // Isolated 1-wide pillar at c=12 emits TWO half-cropped shadow overlays (`shadow_l` left + `shadow_r` right)!
    const pillarShadows = getWallpaperOverlaysAt(decorLayer, 12, 5);
    assert.strictEqual(pillarShadows.length, 2);
    assert.strictEqual(pillarShadows[0].slotKey, 'shadow_l');
    assert.strictEqual(pillarShadows[0].halfCrop, 'left');
    assert.strictEqual(pillarShadows[1].slotKey, 'shadow_r');
    assert.strictEqual(pillarShadows[1].halfCrop, 'right');

    // Real @napi-rs/canvas pixel check on (12, 5): left half = sky blue (`14, 165, 233`), right half = rose (`244, 63, 94`)!
    const testCanvas = createCanvas(16 * 32, 8 * 32);
    const testCtx = testCanvas.getContext('2d');
    const tsMap = new Map(state.tilesets.map(t => [t.id, t]));
    rendering.drawCellOverlays(testCtx, decorLayer.data[5][12].overlays, 12 * 32, 5 * 32, 32, state.tilesets[0], tsMap, new Map(), 0);
    const leftPx = testCtx.getImageData(12 * 32 + 4, 5 * 32 + 4, 1, 1).data;
    const rightPx = testCtx.getImageData(12 * 32 + 24, 5 * 32 + 4, 1, 1).data;
    assert.strictEqual(leftPx[0], 14);
    assert.strictEqual(leftPx[1], 165);
    assert.strictEqual(rightPx[0], 244);
    assert.strictEqual(rightPx[1], 63);

    // Style Seam Mode ('trim' vs 'seamless'): paint `atWpCore` on c=6..8 next to `atWpStudio` on c=3..5
    wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 6, row: 2 }, { col: 7, row: 2 }, { col: 8, row: 2 }], {
        autotileId: atWpCore.id,
        height: 2
    });
    assert.ok(['out_top_r', 'top_r'].includes(getWallpaperOverlaysAt(decorLayer, 5, 3)[0].slotKey));
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 6, 3)[0].slotKey, 'top_l');

    wpHud.toggleWallpaperSeamMode('seamless');
    assert.ok(['top_c', 'var_top_1'].includes(getWallpaperOverlaysAt(decorLayer, 5, 3)[0].slotKey));
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 6, 3)[0].slotKey, 'top_c');

    // Verify H=2 variations (`var_top_1`, `var_bot_1`) across a 16-tile span
    const { decorLayer: varLayer } = setupCleanIndoorProject(20, 10);
    const varPts = [];
    for (let c = 1; c <= 16; c++) {
        paintWallCell(varLayer, 1, c, 1);
        varPts.push({ col: c, row: 1 });
    }
    wallpaperFacade.applyWallpaperBrushStroke(1, varPts, { autotileId: 'at_wp_studio', height: 2 });
    const topCenterKeys = [];
    const botCenterKeys = [];
    for (let c = 2; c <= 15; c++) {
        topCenterKeys.push(getWallpaperOverlaysAt(varLayer, c, 2)[0].slotKey);
        botCenterKeys.push(getWallpaperOverlaysAt(varLayer, c, 3)[0].slotKey);
    }
    assert.ok(topCenterKeys.includes('var_top_1'), 'Expected H=2 walls to utilize var_top_1');
    assert.ok(botCenterKeys.includes('var_bot_1'), 'Expected H=2 walls to utilize var_bot_1');
});

// =============================================================================
// TEST GROUP 2: Magnetic Raycast, Corridor Reserve, Stepped L, Alt-Erase & Cross-Layer
// =============================================================================
console.log('\n--- Group 2: Magnetic Upward Raycast, Corridor Reserve & Cross-Layer Snapping ---');

runTest('2.1 Upward raycast snaps 0..H rows below wall_9x3, ignores open floor, refuses to weld stepped L-walls & Alt-erases from any curtain row', () => {
    const { decorLayer } = setupCleanIndoorProject(16, 14);
    for (let c = 2; c <= 4; c++) paintWallCell(decorLayer, 1, c, 2);
    for (let c = 4; c <= 7; c++) paintWallCell(decorLayer, 1, c, 3);

    // 1. Stray click far out in open floor (r=9 with H=3 -> raycast 9..6 finds no wall) -> 0 anchors!
    const missRes = wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 3, row: 9 }], {
        autotileId: 'at_wp_studio',
        height: 3
    });
    assert.strictEqual(missRes.mutated, false);
    assert.strictEqual(decorLayer.wallpapers.length, 0);

    // 2. Dragging 2 rows BELOW the wall (`r=4` under `r=2` for c=2,3 and `r=5` under `r=3` for c=4..7) snaps magnetically!
    const snapRes = wallpaperFacade.applyWallpaperBrushStroke(
        1,
        [
            { col: 2, row: 4 }, { col: 3, row: 4 },
            { col: 4, row: 5 }, { col: 5, row: 5 }, { col: 6, row: 5 }, { col: 7, row: 5 }
        ],
        { autotileId: 'at_wp_studio', height: 3 }
    );
    assert.strictEqual(snapRes.mutated, true);
    assert.strictEqual(decorLayer.wallpapers.length, 6, 'c=2,3 at r=2 (2) + c=4,5,6,7 at r=3 (4) = 6 anchors ((4,2) skipped because south wall (4,3) closes it)');

    // Verify c=3 (anchored at r=2) and c=4 (anchored at r=3) DO NOT weld horizontally across stepped rAnchor!
    const c3Top = getWallpaperOverlaysAt(decorLayer, 3, 3)[0].slotKey;
    const c4Top = getWallpaperOverlaysAt(decorLayer, 4, 4)[0].slotKey;
    assert.strictEqual(c3Top, 'top_r', 'c=3 abuts south-stepping wall at (4,3) -> must terminate as inner right corner top_r, not top_c');
    assert.ok(['top_l', 'out_top_l'].includes(c4Top), 'c=4 anchored at r=3 must start as left corner, not top_c');

    // 3. Alt-Erase by clicking the bottom wainscot row (col=5, row=6, 3 rows below anchor r=3!)
    const eraseRes = wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 5, row: 6 }], {
        autotileId: 'at_wp_studio',
        height: 3,
        isAltErase: true
    });
    assert.strictEqual(eraseRes.mutated, true);
    assert.strictEqual(wallpaperFacade.findAnchorAt(decorLayer, 5, 3), null);
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 5, 4).length, 0);
    assert.ok(['top_l', 'out_top_l'].includes(getWallpaperOverlaysAt(decorLayer, 6, 4)[0].slotKey));
});

runTest('2.2 Tight 2-tile-deep corridor reserves 1 walkable floor row by default, and Shift (`forceFullInfill`) overrides', () => {
    const { decorLayer } = setupCleanIndoorProject(12, 10);
    // North wall at r=2, South wall at r=5 -> only 2 interior floor rows (r=3, r=4)!
    for (let c = 2; c <= 7; c++) {
        paintWallCell(decorLayer, 1, c, 2);
        paintWallCell(decorLayer, 1, c, 5);
    }

    // Paint with tall H=4 brush WITHOUT Shift: effH clamps to `1` (`r=3` solid wall face, `r=4` kept open & walkable!)
    wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 4, row: 3 }, { col: 5, row: 3 }], {
        autotileId: 'at_wp_studio',
        height: 4,
        forceFullInfill: false
    });
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 4, 3).length, 1, 'Row 3 gets H=1 clamped wallpaper face');
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 4, 4).length, 0, 'Row 4 has zero solid wall face overlays');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 2, 'Row 3 wallpaper face is Solid X');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 4), 0, 'Row 4 corridor floor remains 100% walkable!');

    // Re-paint WITH Shift (`forceFullInfill: true`): fills both r=3 and r=4 (`effH = 2`)!
    wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 4, row: 3 }, { col: 5, row: 3 }], {
        autotileId: 'at_wp_studio',
        height: 4,
        forceFullInfill: true
    });
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 4, 3).length, 1);
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 4, 4).length, 1);
});

runTest('2.3 Cross-layer anchor detection: painting Wallpaper while Layer 0 (Ground) is active snaps to wall_9x3 on Layer 1', () => {
    const { decorLayer, groundLayer } = setupCleanIndoorProject(12, 10);
    for (let c = 3; c <= 7; c++) paintWallCell(decorLayer, 1, c, 2);

    // User leaves Layer 0 ("Ground") selected while painting Wallpaper [W]
    state.activeLayerIndex = 0;
    tools.selectTool('wallpaper');

    const res = wallpaperFacade.applyWallpaperBrushStroke(0, [{ col: 4, row: 3 }, { col: 5, row: 3 }], {
        autotileId: 'at_wp_studio',
        height: 2
    });
    assert.strictEqual(res.mutated, true);
    assert.strictEqual(res.layerIdx, 1, 'Cross-layer resolver must target Layer 1 hosting wall_9x3');
    assert.strictEqual(groundLayer.wallpapers.length, 0);
    assert.strictEqual(decorLayer.wallpapers.length, 2);
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 5, 3).length, 1);
});

// =============================================================================
// TEST GROUP 3: Reactive wall_9x3 Mutation & Unified overlayCompositor Survival
// =============================================================================
console.log('\n--- Group 3: Reactive wall_9x3 Reconciliation & Overlay Survival ---');

runTest('3.1 Erasing wall_9x3 prunes dangling 5x wallpaper; adding a vertical pipeV divider splits wallpaper into inner corners', () => {
    const { decorLayer } = setupCleanIndoorProject(14, 14);
    const pts = [];
    for (let c = 2; c <= 8; c++) {
        paintWallCell(decorLayer, 1, c, 1);
        pts.push({ col: c, row: 1 });
    }
    wallpaperFacade.applyWallpaperBrushStroke(1, pts, { autotileId: 'at_wp_studio', height: 5 });
    assert.strictEqual(decorLayer.wallpapers.length, 7);
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 5, 6).length, 1, '5x bottom row at r=6');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 5, 7).length, 1, '5x shadow row at r=7');

    // 1. Subdivide room at c=5 by drawing a vertical wall southward at (5, 2) and (5, 3)!
    paintWallCell(decorLayer, 1, 5, 2);
    paintWallCell(decorLayer, 1, 5, 3);
    wallpaperFacade.reconcileWallpaperAnchorsInBox(1, 4, 6, 1, 4);

    assert.strictEqual(wallpaperFacade.findAnchorAt(decorLayer, 5, 1), null, 'tSouth junction (5, 1) anchor pruned');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 4, 2)[0].slotKey, 'top_r');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 6, 2)[0].slotKey, 'top_l');

    // 2. Erase wall cap at (2, 1) -> dangling 5x wallpaper + shadow down to r=7 is 100% pruned!
    decorLayer.data[1][2] = null;
    refreshAutotile3x3(1, 2, 1);
    wallpaperFacade.reconcileWallpaperAnchorsInBox(1, 1, 3, 1, 2);
    assert.strictEqual(wallpaperFacade.findAnchorAt(decorLayer, 2, 1), null);
    for (let r = 2; r <= 7; r++) {
        assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 2, r).length, 0, `Row ${r} must have zero dangling overlays`);
    }
});

runTest('3.2 Wallpaper overlays survive static prop stamps, Map Resize, Layer Clone & Tileset Deletion', () => {
    const { decorLayer, tsProps } = setupCleanIndoorProject(14, 12);
    for (let c = 2; c <= 9; c++) paintWallCell(decorLayer, 1, c, 2);
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 }, { col: 8, row: 2 }
    ], { autotileId: 'at_wp_studio', height: 2 });

    // 1. Stamp a static bookcase (`ts_props` (0,0)) directly onto wallpapered cell (4, 4)
    decorLayer.data[4][4] = { tilesetId: tsProps.id, tx: 0, ty: 0 };
    overlayCompositor.syncLayerCellWithOverlays(1, decorLayer, 4, 4);
    assert.strictEqual(decorLayer.data[4][4].tilesetId, tsProps.id, 'Base bookcase tile preserved');
    assert.ok(!decorLayer.data[4][4].isOverlayOnly, 'Cell has real base tile, so isOverlayOnly is cleared');
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 4, 4).length, 1, 'Wallpaper overlay preserved behind bookcase!');

    // 2. Map Resize (`14x12` -> `7x10`): anchors at c=3..6 survive, out-of-bounds c=7..8 are pruned!
    header.initHeaderUI();
    document.getElementById('map-width-input').value = '7';
    document.getElementById('map-height-input').value = '10';
    document.getElementById('btn-resize-map').click();

    assert.strictEqual(state.mapWidth, 7);
    const resizedDecor = state.mapLayers[1];
    assert.ok(resizedDecor.wallpapers.every(a => a.col < 7 && a.row < 10));
    assert.strictEqual(getWallpaperFaceOverlaysAt(resizedDecor, 4, 4).length, 1, 'In-bounds bookcase + wallpaper survived map resize!');
    assert.strictEqual(resizedDecor.data[4][4].tilesetId, tsProps.id);
    assert.ok(!resizedDecor.data[8][1], 'Transparent upper-layer cells untouched by walls/props remain empty');

    // 3. Layer Clone (`cloneLayerObject`) deep-clones `wallpapers` & `wallPortals` with zero shared reference mutation
    wallPortals.placeOrToggleWallPortal(1, 5, 2, 'window', { castSunbeam: true });
    const cloned = layerManager.cloneLayerObject(resizedDecor);
    assert.strictEqual(cloned.wallpapers.length, resizedDecor.wallpapers.length);
    assert.strictEqual(cloned.wallPortals.length, 1);
    cloned.wallpapers[0].height = 6;
    assert.strictEqual(resizedDecor.wallpapers[0].height, 2, 'Mutating clone must not mutate source layer wallpapers');

    // 4. Delete `ts_props` tileset: bookcase base tile at (4,4) converts back to `isOverlayOnly: true`, while wallpaper overlay survives!
    const propsIdx = state.tilesets.findIndex(t => t.id === tsProps.id);
    state.activeTilesetIndex = propsIdx;
    tilesetManager.handleDeleteTileset();
    assert.strictEqual(resizedDecor.data[4][4].isOverlayOnly, true, 'Cell converts back to isOverlayOnly carrier when prop tileset is deleted');
    assert.strictEqual(getWallpaperFaceOverlaysAt(resizedDecor, 4, 4).length, 1, 'Wallpaper overlay survives prop tileset deletion!');
});

// =============================================================================
// TEST GROUP 4: Same-Layer `underBase` Furniture Protection & Canvas Pixel Proof
// =============================================================================
console.log('\n--- Group 4: Same-Layer underBase Furniture Protection & Pixel Draw Order ---');

runTest('4.1 Wallpaper renders BEHIND same-layer furniture (`#22c55e` over `#a855f7`), OVER Dual-Grid ground (`#a855f7` over `#eab308`), and Arch lintel renders OVER base', () => {
    const { decorLayer, groundLayer, tsProps } = setupCleanIndoorProject(10, 10);

    // Case A: Layer 1 ("Walls & Decor") has wall at (2..5, 1), 2x purple wallpaper (`#a855f7`) on rows 2..3, AND green bookcase (`#22c55e`) at (3, 3)
    for (let c = 2; c <= 5; c++) paintWallCell(decorLayer, 1, c, 1);
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 2, row: 1 }, { col: 3, row: 1 }, { col: 4, row: 1 }, { col: 5, row: 1 }
    ], { autotileId: 'at_wp_studio', height: 2 });
    decorLayer.data[3][3] = { tilesetId: tsProps.id, tx: 0, ty: 0 };
    overlayCompositor.syncLayerCellWithOverlays(1, decorLayer, 3, 3);

    const wpOvOnDecor = getWallpaperFaceOverlaysAt(decorLayer, 3, 3)[0];
    assert.strictEqual(
        overlayCompositor.shouldRenderOverlayUnderBase(decorLayer.data[3][3], wpOvOnDecor, false),
        true,
        'Wallpaper on same cell as static bookcase on Decor layer MUST render underBase!'
    );

    // Stamp an Archway at (4, 1): its overhang lintel (`cliffPass: 'tops'`) at (4, 2) MUST render overBase (`false`)!
    wallPortals.placeOrToggleWallPortal(1, 4, 1, 'arch');
    const archOverhangOvs = getPortalOverlaysAt(decorLayer, 4, 2).filter(o => o.cliffPass === 'tops');
    assert.ok(archOverhangOvs.length > 0, 'Expected arch overhang overlay at (4, 2)');
    assert.strictEqual(
        overlayCompositor.shouldRenderOverlayUnderBase(decorLayer.data[2][4], archOverhangOvs[0], false),
        false,
        'Archway overhang lintel must render overBase!'
    );

    // Case B: Layer 0 ("Ground") has Dual-Grid floor cell (`isDualGridComposite: true`, `#eab308`) + wallpaper overlay (`#a855f7`) at (2, 7)
    groundLayer.terrainVertices[7][2] = 1; // Layer 0 hosts Dual-Grid ground terrain!
    for (let c = 1; c <= 3; c++) paintWallCell(groundLayer, 0, c, 5);
    groundLayer.data[7][2] = { tilesetId: tsProps.id, tx: 1, ty: 0, isDualGridComposite: true };
    wallpaperFacade.applyWallpaperBrushStroke(0, [{ col: 1, row: 5 }, { col: 2, row: 5 }, { col: 3, row: 5 }], {
        autotileId: 'at_wp_studio',
        height: 2
    });
    const wpOvOnGround = getWallpaperFaceOverlaysAt(groundLayer, 2, 7)[0];
    assert.strictEqual(
        overlayCompositor.shouldRenderOverlayUnderBase(groundLayer.data[7][2], wpOvOnGround, true),
        false,
        'Wallpaper over Dual-Grid ground terrain MUST render overBase!'
    );

    // Real @napi-rs/canvas full-layer render proof via `rendering.renderTileLayerRegion`!
    const outCanvas = createCanvas(10 * 32, 10 * 32);
    const outCtx = outCanvas.getContext('2d');
    const tsMap = new Map(state.tilesets.map(t => [t.id, t]));
    rendering.renderTileLayerRegion(outCtx, 0, groundLayer, 0, 0, 9, 9, 0, 0, tsMap, state.tilesets[0], new Map(), 0);
    rendering.renderTileLayerRegion(outCtx, 1, decorLayer, 0, 0, 9, 9, 0, 0, tsMap, state.tilesets[0], new Map(), 0);

    // Pixel at (3, 3) on Decor layer MUST be Bookcase Green `#22c55e` (34, 197, 94), NOT Wallpaper Purple!
    const pxBookcase = outCtx.getImageData(3 * 32 + 16, 3 * 32 + 16, 1, 1).data;
    assert.strictEqual(pxBookcase[0], 34);
    assert.strictEqual(pxBookcase[1], 197);
    assert.strictEqual(pxBookcase[2], 94);

    // Pixel at (3, 2) above bookcase (wallpaper crown with no bookcase) MUST be Wallpaper Purple `#a855f7` (168, 85, 247)!
    const pxCrown = outCtx.getImageData(3 * 32 + 16, 2 * 32 + 16, 1, 1).data;
    assert.strictEqual(pxCrown[0], 168);
    assert.strictEqual(pxCrown[1], 85);
    assert.strictEqual(pxCrown[2], 247);

    // Pixel at (2, 7) on Ground layer MUST be Wallpaper Purple `#a855f7` (drawn OVER `#eab308` Dual-Grid floor)!
    const pxGroundWp = outCtx.getImageData(2 * 32 + 16, 7 * 32 + 16, 1, 1).data;
    assert.strictEqual(pxGroundWp[0], 168);
    assert.strictEqual(pxGroundWp[1], 85);
    assert.strictEqual(pxGroundWp[2], 247);
});

// =============================================================================
// TEST GROUP 5: 2.5D Wall Portals (Door/Arch/Window) & Guarded Room Back-Wall Fill
// =============================================================================
console.log('\n--- Group 5: Non-Destructive Portals, Side-Wall capS Guard & Room Back-Wall Fill ---');

runTest('5.1 Horizontal Door, Open-Floor Guard, Erased-Gap Door, Side-Wall (`pipeV`) Door non-self-bricking, Window + Sunbeam & Alt-Click healing', () => {
    const { decorLayer } = setupCleanIndoorProject(16, 14);
    const initialTilesetCount = state.tilesets.length;

    // Build closed 9x7 room: left=2, top=2, right=10, bottom=8
    buildWallRectRoom(decorLayer, 1, 2, 2, 10, 8);
    const northPts = [];
    for (let c = 3; c <= 9; c++) northPts.push({ col: c, row: 2 });
    wallpaperFacade.applyWallpaperBrushStroke(1, northPts, { autotileId: 'at_wp_studio', height: 2 });

    // 0. Clicking in the middle of open room floor (6, 6) between North & South `pipeH` walls MUST NOT create a fake vertical doorway!
    const openFloorClick = wallPortals.placeOrToggleWallPortal(1, 6, 6, 'door');
    assert.strictEqual(openFloorClick.mutated, false, 'Open room floor between parallel horizontal walls must NOT be treated as a doorway gap!');

    // 1. Place Horizontal `Door` by clicking the LOWER painted wallpaper face (col=6, row=4 -> snaps up to anchor (6, 2)!)
    const doorRes = wallPortals.placeOrToggleWallPortal(1, 6, 4, 'door');
    assert.strictEqual(doorRes.mutated, true);
    assert.strictEqual(doorRes.action, 'added');
    assert.strictEqual(doorRes.portal.axis, 'h');
    assert.strictEqual(doorRes.portal.col, 6);
    assert.strictEqual(doorRes.portal.row, 2);
    assert.strictEqual(state.tilesets.length, initialTilesetCount, 'Companion portal sheet must NEVER pollute user state.tilesets!');

    // Underlying wall_9x3 cell at (6, 2) is NON-DESTRUCTIVELY masked (`isPortalMaskedWall: true`, `autotileId` intact!)
    assert.strictEqual(decorLayer.data[2][6].autotileId, 'at_wall_stone');
    assert.strictEqual(decorLayer.data[2][6].isPortalMaskedWall, true);
    // Entire 2.5D doorway passage (r=2, r=3, r=4) is walkable (`Passable O = 1`)!
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 2), 1);
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 3), 1);
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 4), 1);
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(5, 3), 2);
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(7, 3), 2);

    // 2. Side-Wall (`pipeV`) Vertical Door at (2, 5) on the West wall!
    const sideDoorRes = wallPortals.placeOrToggleWallPortal(1, 2, 5, 'door');
    assert.strictEqual(sideDoorRes.mutated, true);
    assert.strictEqual(sideDoorRes.portal.axis, 'v');
    // RED-TEAM INVARIANT: Northern wall stub (2, 4) MUST suppress its south extrusion (`isVerticalAnchorSuppressedByPortal === true`, `isValidSouthWallAnchor === false`)!
    assert.strictEqual(wallPortals.isVerticalAnchorSuppressedByPortal(decorLayer, 2, 4), true);
    assert.strictEqual(wallpaperFacade.isValidSouthWallAnchor(decorLayer, 2, 4), false, 'Northern side-wall stub above vertical door must NOT extrude capS/wallpaper into doorway!');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(2, 5), 1, 'Vertical side-wall door threshold (2, 5) must be Passable O = 1');

    // 3. Place `Window` with Sunbeam at (4, 3) -> snaps to (4, 2), keeps wall cap + `Solid X` collision intact, projects `sunbeam_floor` onto walkable floor (4, 5)!
    const winRes = wallPortals.placeOrToggleWallPortal(1, 4, 3, 'window', { castSunbeam: true });
    assert.strictEqual(winRes.mutated, true);
    assert.ok(!decorLayer.data[2][4].isPortalMaskedWall, 'Window must NOT mask structural wall cap');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 2), 2, 'Window wall cap remains Solid X');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 2, 'Window wall face remains Solid X');
    const sunbeamOvs = getPortalOverlaysAt(decorLayer, 4, 5);
    assert.strictEqual(sunbeamOvs.length, 1, 'Expected floor sunbeam overlay at rAnchor + effH + 1 = (4, 5)');
    assert.strictEqual(sunbeamOvs[0].slotKey, 'sunbeam_floor');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 5), 0, 'Sunbeam floor remains walkable!');

    // 4. Clicking an ALREADY-ERASED 1-tile doorway gap at (8, 8) on the South wall also stamps a valid Door barrier!
    decorLayer.data[8][8] = null;
    refreshAutotile3x3(1, 8, 8);
    const gapDoorRes = wallPortals.placeOrToggleWallPortal(1, 8, 8, 'door');
    assert.strictEqual(gapDoorRes.mutated, true);
    assert.strictEqual(gapDoorRes.portal.axis, 'h');
    assert.strictEqual(gapDoorRes.portal.col, 8);
    assert.strictEqual(gapDoorRes.portal.row, 8);

    // 5. `Alt+Click` (`removeOnly: true`) on North Door (6, 3) heals BOTH `wall_9x3` AND continuous wallpaper!
    const healRes = wallPortals.placeOrToggleWallPortal(1, 6, 3, 'door', { removeOnly: true });
    assert.strictEqual(healRes.mutated, true);
    assert.strictEqual(healRes.action, 'removed');
    assert.ok(!decorLayer.data[2][6].isPortalMaskedWall, 'wall_9x3 healed immediately');
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 6, 3).length, 1, 'Wallpaper face healed immediately');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 3), 2, 'Solid X wall face collision restored');
});

runTest('5.2 Guarded 1-Click Room Back-Wall Fill: L-room + divider + portals + mixed floors, South cutaway exclusion & leak circuit breaker', () => {
    const { decorLayer, groundLayer, tsProps } = setupCleanIndoorProject(18, 16);

    // Build an L-shaped room:
    // Top-left wing: cols 2..8, top=2; steps down at col=8 from r=2..4; top-right wing: cols 8..14, top=4;
    // South wall: cols 2..14, bottom=11; West wall: col=2, r=2..11; East wall: col=14, r=4..11.
    for (let c = 2; c <= 8; c++) paintWallCell(decorLayer, 1, c, 2);
    for (let r = 2; r <= 4; r++) paintWallCell(decorLayer, 1, 8, r);
    for (let c = 8; c <= 14; c++) paintWallCell(decorLayer, 1, c, 4);
    for (let c = 2; c <= 14; c++) paintWallCell(decorLayer, 1, c, 11);
    for (let r = 3; r <= 10; r++) paintWallCell(decorLayer, 1, 2, r);
    for (let r = 5; r <= 10; r++) paintWallCell(decorLayer, 1, 14, r);

    // Add an interior horizontal divider stub inside the room at r=7, cols 5..7
    for (let c = 5; c <= 7; c++) paintWallCell(decorLayer, 1, c, 7);

    // Paint mixed floor tiles on Layer 0 (rug patch inside room) to prove BFS ignores floor texture changes
    for (let r = 5; r <= 9; r++) {
        for (let c = 4; c <= 10; c++) {
            groundLayer.data[r][c] = { tilesetId: tsProps.id, tx: (c + r) % 2, ty: 0, isDualGridComposite: true };
        }
    }

    // Punch TWO doorways on the room perimeter:
    //  - North doorway at (5, 2) sealed with a `door` portal
    //  - South doorway gap at (10, 11) erased first and sealed with an `arch` portal
    wallPortals.placeOrToggleWallPortal(1, 5, 2, 'door');
    decorLayer.data[11][10] = null;
    refreshAutotile3x3(1, 10, 11);
    wallPortals.placeOrToggleWallPortal(1, 10, 11, 'arch');

    // 1. Execute 1-Click Room Back-Wall Fill inside the room at (6, 9) with H=2!
    const fillRes = wallpaperFacade.applyRoomBackWallFill(1, 6, 9, {
        autotileId: 'at_wp_studio',
        height: 2
    });
    assert.strictEqual(fillRes.mutated, true, 'Room sealed by walls + Door/Arch portals must fill cleanly!');
    assert.ok(fillRes.touchedCount > 0);

    assert.ok(wallpaperFacade.findAnchorAt(decorLayer, 3, 2), 'North wing back wall wallpapered');
    assert.ok(wallpaperFacade.findAnchorAt(decorLayer, 7, 2), 'North wing right of door wallpapered');
    assert.ok(wallpaperFacade.findAnchorAt(decorLayer, 8, 4), 'L-step corner wallpapered');
    assert.ok(wallpaperFacade.findAnchorAt(decorLayer, 12, 4), 'East wing back wall wallpapered');
    assert.ok(wallpaperFacade.findAnchorAt(decorLayer, 6, 7), 'Interior south-facing divider stub wallpapered');

    // CRITICAL INVARIANT: South perimeter cutaway wall at r=11 (`(c, 12)` is OUTSIDE `visited`) MUST NOT get exterior wallpaper!
    for (let c = 2; c <= 14; c++) {
        assert.strictEqual(
            wallpaperFacade.findAnchorAt(decorLayer, c, 11),
            null,
            `South cutaway perimeter wall (${c}, 11) must NEVER get exterior wallpaper during Room Fill!`
        );
    }

    // 2. Leak Circuit Breaker Test A (Map-Edge Leak):
    decorLayer.wallpapers = [];
    wallpaperFacade.refreshLayerWallpaperCells(decorLayer, 1);
    decorLayer.data[11][11] = null;
    refreshAutotile3x3(1, 11, 11);

    const leakRes = wallpaperFacade.applyRoomBackWallFill(1, 6, 9, {
        autotileId: 'at_wp_studio',
        height: 2
    });
    assert.strictEqual(leakRes.mutated, false);
    assert.strictEqual(leakRes.abortedLeak, true);
    assert.strictEqual(leakRes.reason, 'map_edge_leak');
    assert.strictEqual(decorLayer.wallpapers.length, 0, 'Aborted Room Fill must leave ZERO partial mutations!');

    // 3. Leak Circuit Breaker Test B (`2,500`-cell Ceiling + `allowLargeFill` Shift Override on a `60x60` grand hall):
    const { decorLayer: hallLayer } = setupCleanIndoorProject(60, 60);
    buildWallRectRoom(hallLayer, 1, 2, 2, 57, 57); // Interior = 54 * 54 = 2,916 floor cells > 2,500!
    const capAbort = wallpaperFacade.applyRoomBackWallFill(1, 30, 30, {
        autotileId: 'at_wp_studio',
        height: 2,
        allowLargeFill: false
    });
    assert.strictEqual(capAbort.mutated, false);
    assert.strictEqual(capAbort.abortedLeak, true);
    assert.strictEqual(capAbort.reason, 'max_cells_exceeded');
    assert.strictEqual(hallLayer.wallpapers.length, 0);

    const shiftOverride = wallpaperFacade.applyRoomBackWallFill(1, 30, 30, {
        autotileId: 'at_wp_studio',
        height: 2,
        allowLargeFill: true
    });
    assert.strictEqual(shiftOverride.mutated, true);
    assert.strictEqual(hallLayer.wallpapers.length, 54);
});

// =============================================================================
// TEST GROUP 6: Undo/Redo, twCliffNav16 Physics, Z=1 Plateau & Export/Import Parity
// =============================================================================
console.log('\n--- Group 6: Undo/Redo, twCliffNav16 Physics, Elevated Z=1 Rooms & Export/Import ---');

runTest('6.1 Stroke-Delta & Snapshot Undo/Redo across Wallpaper Brush, Portals, Room Fill & Shift+Height Resize', () => {
    const { decorLayer } = setupCleanIndoorProject(14, 12);
    buildWallRectRoom(decorLayer, 1, 2, 2, 10, 9);

    // 1. Stroke-delta transaction for Wallpaper Brush
    history.beginHistoryTransaction();
    wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 }], {
        autotileId: 'at_wp_studio',
        height: 2
    });
    history.commitHistoryTransaction();
    assert.strictEqual(state.mapLayers[1].wallpapers.length, 3);

    history.undo();
    assert.strictEqual(state.mapLayers[1].wallpapers.length, 0);
    assert.strictEqual(getWallpaperFaceOverlaysAt(state.mapLayers[1], 4, 3).length, 0);

    history.redo();
    assert.strictEqual(state.mapLayers[1].wallpapers.length, 3);
    assert.strictEqual(getWallpaperFaceOverlaysAt(state.mapLayers[1], 4, 3).length, 1);

    // 2. Stroke-delta transaction for Door Portal placement
    history.beginHistoryTransaction();
    wallPortals.placeOrToggleWallPortal(1, 4, 2, 'door');
    history.commitHistoryTransaction();
    assert.strictEqual(state.mapLayers[1].wallPortals.length, 1);
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 1);

    history.undo();
    assert.strictEqual(state.mapLayers[1].wallPortals.length, 0);
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 2);

    history.redo();
    assert.strictEqual(state.mapLayers[1].wallPortals.length, 1);
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 1);

    // 3. `Shift+Click` HUD height pill (`setWallpaperBrushHeight(4, true)`) resizes existing anchors undoably!
    wpHud.setWallpaperBrushHeight(4, true);
    assert.ok(state.mapLayers[1].wallpapers.every(a => a.height === 4));
    assert.strictEqual(getWallpaperFaceOverlaysAt(state.mapLayers[1], 3, 6).length, 1, '4x bottom row at r=6');

    history.undo();
    assert.ok(state.mapLayers[1].wallpapers.every(a => a.height === 2));
    assert.strictEqual(getWallpaperFaceOverlaysAt(state.mapLayers[1], 3, 6).length, 0);
});

runTest('6.2 Derived Passability, Manual Override Preservation, aiMaterial Integrity & twCliffNav16 16px RLE Physics', () => {
    const { decorLayer, tsWp6x5 } = setupCleanIndoorProject(14, 12);
    const pts = [];
    for (let c = 2; c <= 9; c++) {
        paintWallCell(decorLayer, 1, c, 2);
        pts.push({ col: c, row: 2 });
    }
    wallpaperFacade.applyWallpaperBrushStroke(1, pts, { autotileId: 'at_wp_studio', height: 2 });

    // Place Door at (4, 2) and Arch at (7, 2)
    wallPortals.placeOrToggleWallPortal(1, 4, 2, 'door');
    wallPortals.placeOrToggleWallPortal(1, 7, 2, 'arch');

    // 1. `state.passabilityGrid` MUST remain untouched (all 0s)!
    for (let r = 0; r < state.mapHeight; r++) {
        for (let c = 0; c < state.mapWidth; c++) {
            assert.strictEqual(state.passabilityGrid[r][c], 0);
        }
    }

    // 2. Derived Effective Passability:
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(3, 3), 2, 'Wallpaper upper face is Solid X (2)');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(3, 4), 2, 'Wallpaper lower face is Solid X (2)');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(3, 5), 0, 'Floor contact shadow row is walkable (0)');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 1, 'Door passage is Passable O (1)');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(7, 3), 3, 'Arch upper lintel is Overhang * (3)');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(7, 4), 1, 'Arch floor threshold is Passable O (1)');

    // Manual override on (3, 4) -> manual `Passable O (1)` wins without mutating anchors
    state.passabilityGrid[4][3] = 1;
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(3, 4), 1);
    state.passabilityGrid[4][3] = 0;

    // 3. `aiMaterial` per-tile properties on `tsWp6x5`:
    // Face tile `top_c` at (1, 0) -> `aiMaterial: 'boulder'`, `passable: 'solid'`;
    // Shadow tile `shadow_c` at (1, 4) -> `aiMaterial: ''`, `passable: 'passable'`!
    assert.strictEqual(tsWp6x5.tileProperties['1_0'].aiMaterial, 'boulder');
    assert.strictEqual(tsWp6x5.tileProperties['tile_1_0'].aiMaterial, 'boulder');
    assert.strictEqual(tsWp6x5.tileProperties['1_0'].passable, 'solid');
    assert.strictEqual(tsWp6x5.tileProperties['1_4'].aiMaterial, '');
    assert.strictEqual(tsWp6x5.tileProperties['tile_1_4'].aiMaterial, '');
    assert.strictEqual(tsWp6x5.tileProperties['1_4'].passable, 'passable');

    // 4. `compileMapCliffNav16` 16px sub-cell bitfield verification:
    const nav16 = cliffNavCompiler.compileMapCliffNav16();
    assert.ok(nav16 && nav16.data, 'compileMapCliffNav16 must compile indoor maps with wallpapers/portals!');
    const sampleSub = (col, row) => {
        const sx = col * 2;
        const sy = row * 2;
        return cliffNavCompiler.unpackNav16Word(nav16.data[sy * nav16.width + sx]);
    };
    assert.strictEqual(sampleSub(3, 3).upperBlocked, true, 'Wallpaper face sub-cell blocked');
    assert.strictEqual(sampleSub(3, 5).upperBlocked, false, 'Floor shadow sub-cell walkable');
    assert.strictEqual(sampleSub(3, 5).inShadow, true, 'Floor shadow sub-cell flagged IN_SHADOW = true');
    assert.strictEqual(sampleSub(4, 3).upperBlocked, false, 'Door passage sub-cell unblocked');
    assert.ok(sampleSub(7, 3).upperZ > sampleSub(7, 3).lowerZ, 'Arch lintel sub-cell flagged Dual-Z walk-under');
    assert.strictEqual(sampleSub(7, 3).lowerBlocked, false, 'Arch walk-under floor pocket unblocked');
    assert.strictEqual(sampleSub(7, 3).upperBlocked, true, 'Arch overhead lintel roof blocked');
});

runTest('6.3 Elevated Z=1 Plateau Room (`__tw_z2_walls`), Same-Layer `beforeParent` Ordering & Lossless Native v3.3 / Tiled .tmj / Pre-Expanded / PNG Round-Trips', () => {
    const { decorLayer, groundLayer, tsProps } = setupCleanIndoorProject(16, 16);

    // Add a 6x5 Cliff tileset & autotile and raise a Z=1 plateau across cols 2..8, rows 1..6 on Layer 0!
    const tsCliff = makeTileset('ts_cliff6x5', 'Cliff 6x5', 6, 5);
    state.tilesets.push(tsCliff);
    const atCliff = createCliff6x5Autotile('at_cliff_main', 'Mountain Cliff', tsCliff.id);
    state.autotiles.push(atCliff);
    state.activeCliffAutotileId = atCliff.id;
    autotile.invalidateAutotileCaches();

    cliffElevation.ensureLayerElevationVertices(groundLayer);
    for (let vy = 1; vy <= 7; vy++) {
        for (let vx = 2; vx <= 9; vx++) {
            groundLayer.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    cliffElevation.refreshLayerElevationCells(groundLayer, 0);

    // Build an indoor wall + 2x wallpaper room ON TOP of the Z=1 plateau (`rAnchor = 2, cols 3..7`) on Layer 1!
    for (let c = 3; c <= 7; c++) paintWallCell(decorLayer, 1, c, 2);
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 }
    ], { autotileId: 'at_wp_studio', height: 2 });

    // Place a Door at (5, 2), a Window+Sunbeam at (6, 2), and a same-layer Bookcase prop at (4, 4)!
    wallPortals.placeOrToggleWallPortal(1, 5, 2, 'door');
    wallPortals.placeOrToggleWallPortal(1, 6, 2, 'window', { castSunbeam: true });
    decorLayer.data[4][4] = { tilesetId: tsProps.id, tx: 0, ty: 0 };
    overlayCompositor.syncLayerCellWithOverlays(1, decorLayer, 4, 4);

    // 1. Verify `buildSynthesizedCliffLayersForExport` Z-routing & `beforeParent` same-layer furniture protection!
    const tsMetaMap = new Map(state.tilesets.map((t, idx) => [t.id, { firstgid: idx * 64 + 1, columns: 6 }]));
    const subLayers = cliffElevation.buildSynthesizedCliffLayersForExport(decorLayer, tsMetaMap);
    const z2Walls = subLayers.find(sl => sl.name === 'Walls & Decor__tw_z2_walls');
    assert.ok(z2Walls, 'Wallpaper on Z=1 plateau MUST route to __tw_z2_walls (Z+1=2) so Z=1 cliff top does not occlude it!');
    assert.strictEqual(z2Walls.__twEmitBeforeParent, true, 'Decor layer wallpaper sub-layer MUST emit BEFORE parent layer so same-layer furniture renders in front!');

    // 2. Export PNG smoke check
    downloads.length = 0;
    exportImport.exportPNG();

    // 3. Export Pre-Expanded 16px Phaser .tmj check
    downloads.length = 0;
    exportImport.exportPreExpandedTMJ();
    assert.strictEqual(downloads.length, 1);
    const preTmj = JSON.parse(downloads[0].content);
    assert.strictEqual(preTmj.tilewidth, 16);
    assert.ok(preTmj.tilesets.some(ts => ts.name && ts.name.includes('Portals')), 'Pre-expanded TMJ embeds companion portal tileset when portals exist');

    // 4. Native JSON v3.3 Export -> Import Round-Trip
    downloads.length = 0;
    exportImport.exportNativeJSON();
    assert.strictEqual(downloads.length, 1);
    const nativeJsonStr = downloads[0].content;
    const nativeParsed = JSON.parse(nativeJsonStr);
    assert.strictEqual(nativeParsed.layers[1].wallpapers.length, 5);
    assert.strictEqual(nativeParsed.layers[1].wallPortals.length, 2);

    exportImport.importMapJSON(nativeJsonStr, 'indoor_v33.json');
    assert.strictEqual(state.mapLayers[1].wallpapers.length, 5);
    assert.strictEqual(state.mapLayers[1].wallPortals.length, 2);
    assert.strictEqual(state.tilesets.some(t => t.__twCompanionWallPortalTs), false, 'Companion tileset must never leak into state.tilesets on Native import');
    assert.strictEqual(getWallpaperFaceOverlaysAt(state.mapLayers[1], 4, 4).length, 1);
    assert.strictEqual(state.mapLayers[1].data[4][4].tilesetId, tsProps.id, 'Same-layer bookcase preserved across Native round-trip');
    assert.strictEqual(getPortalOverlaysAt(state.mapLayers[1], 6, 5).length, 1, 'Window sunbeam regenerated cleanly on Native import');

    // 5. Tiled .tmj 2x Consecutive Export -> Re-Import -> Export -> Re-Import Idempotence!
    for (let cycle = 1; cycle <= 2; cycle++) {
        downloads.length = 0;
        exportImport.exportTiledTMJ();
        assert.strictEqual(downloads.length, 1);
        const tmjStr = downloads[0].content;
        const tmjObj = JSON.parse(tmjStr);

        // Verify `Walls & Decor__tw_z2_walls` appears BEFORE `Walls & Decor` in `tmjObj.layers`!
        const subIdx = tmjObj.layers.findIndex(l => l.name === 'Walls & Decor__tw_z2_walls');
        const parentIdx = tmjObj.layers.findIndex(l => l.name === 'Walls & Decor');
        assert.ok(subIdx !== -1 && parentIdx !== -1 && subIdx < parentIdx, `Cycle ${cycle}: __tw_z2_walls must precede parent Decor layer in Tiled layer stack!`);

        const layerCountBefore = state.mapLayers.length;
        const tilesetCountBefore = state.tilesets.length;
        exportImport.importMapJSON(tmjStr, `indoor_cycle_${cycle}.tmj`);

        assert.strictEqual(state.mapLayers.length, layerCountBefore, `Cycle ${cycle}: Zero synthesized __tw_ layer duplication on .tmj re-import!`);
        assert.strictEqual(state.tilesets.length, tilesetCountBefore, `Cycle ${cycle}: Companion portal tileset stripped cleanly on .tmj re-import!`);
        assert.strictEqual(state.mapLayers[1].wallpapers.length, 5);
        assert.strictEqual(state.mapLayers[1].wallPortals.length, 2);
        assert.strictEqual(state.passabilityGrid[3][4], 0, `Cycle ${cycle}: Derived wallpaper Solid X must NOT bake destructively into manual state.passabilityGrid!`);
        assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 2, `Cycle ${cycle}: Derived wallpaper Solid X active after .tmj re-import`);
        assert.strictEqual(cliffElevation.getEffectivePassabilityAt(5, 3), 1, `Cycle ${cycle}: Derived Door Passable O active after .tmj re-import`);
    }
});

runTest('6.4 Wizard 4x4/6x5 Presets (Blank Optional Skipping), Unified Walls Swatch + Auto Tool Switch & Template PNG Generator', () => {
    setupCleanIndoorProject(12, 10);

    // Create a 6x5 sheet where the 16 Core slots + 3 shadow slots have pixels, while `out_*` and `var_*` are left transparent!
    const tsPartial6x5 = makeTileset('ts_partial_6x5', 'Partial Studio 6x5', 6, 5, (ctx, c, r, ox, oy, s) => {
        const isCore = c < 4 && r < 4;
        const isShadow = r === 4 && c < 3;
        if (isCore || isShadow) {
            ctx.fillStyle = '#c084fc';
            ctx.fillRect(ox, oy, s, s);
        }
    });
    state.tilesets.push(tsPartial6x5);
    state.activeTilesetIndex = state.tilesets.length - 1;

    wizard.openTerrainWizard();
    wizard.setTerrainWizardMode('wall');
    wizard.setWallWizardSubMode('wallpaper');
    wizard.applyWallpaper6x5PresetAt(0, 0);

    const mappedKeys = Object.keys(state.terrainMapping);
    assert.strictEqual(mappedKeys.length, 19);
    assert.ok(state.terrainMapping.top_c);
    assert.ok(state.terrainMapping.shadow_c);
    assert.strictEqual(state.terrainMapping.out_top_l, undefined, 'Blank optional Studio slot must be skipped by applyWallpaper6x5PresetAt');
    assert.strictEqual(state.terrainMapping.var_top_1, undefined, 'Blank optional variation slot must be skipped');

    document.getElementById('terrain-autotile-name').value = 'Artist Partial Studio';
    document.getElementById('terrain-mat1-name').value = 'Artist Studio Wall';
    wizard.saveTerrainAutotile();

    assert.strictEqual(state.currentTool, 'wallpaper', 'Saving Wallpaper in Wizard must auto-select Wallpaper [W] tool');
    const savedMat = state.materials.find(m => m.name === 'Artist Studio Wall');
    assert.ok(savedMat, 'Expected saved wallpaper material in state.materials');
    assert.strictEqual(savedMat.isWall, true, 'Wallpaper swatch lives inside unified Walls category');
    assert.strictEqual(savedMat.isWallpaper, true, 'Wallpaper swatch flagged with isWallpaper: true');

    tools.selectTool('paint');
    assert.strictEqual(state.currentTool, 'paint');
    swatches.selectMaterialSwatch(savedMat.id);
    assert.strictEqual(state.currentTool, 'wallpaper');

    const guide4x4 = wpHud.generateWallpaperTemplateCanvas(32, '4x4');
    const guide6x5 = wpHud.generateWallpaperTemplateCanvas(32, '6x5');
    assert.strictEqual(guide4x4.width, 128);
    assert.strictEqual(guide4x4.height, 128);
    assert.strictEqual(guide6x5.width, 192);
    assert.strictEqual(guide6x5.height, 160);
});

// =============================================================================
// TEST GROUP 7: Real Viewport DOM Mouse/Key Events, Cliff-Free .tmj & Material Deletion
// =============================================================================
console.log('\n--- Group 7: Real Viewport DOM Pointer/Key Events, Cliff-Free .tmj & Material Deletion ---');

runTest('7.1 Real #map-canvas mousedown/mousemove/mouseup stroke, [W] hotkey, Alt HUD badge & Right-Click Eyedropper (Wallpaper vs Furniture priority)', () => {
    const { decorLayer, tsProps } = setupCleanIndoorProject(14, 12);
    buildWallRectRoom(decorLayer, 1, 2, 2, 10, 9);

    const viewport = window.TileWeaver.viewport;
    tools.initToolsUI();
    wpHud.initWallpaperBrushHudUI();
    viewport.initViewportUI();

    // 1. Press 'w' hotkey on window -> selects `'wallpaper'` tool & reveals `#hud-wallpaper-panel`!
    tools.selectTool('paint');
    assert.strictEqual(state.currentTool, 'paint');
    (windowListeners.keydown || []).forEach(fn => fn({ key: 'w', target: document.body, preventDefault: () => {} }));
    assert.strictEqual(state.currentTool, 'wallpaper', 'Pressing [W] must activate Wallpaper tool');
    assert.strictEqual(document.getElementById('hud-wallpaper-panel').classList.contains('hidden'), false, '#hud-wallpaper-panel must become visible');

    // 2. Press & release Alt key -> `#hud-wp-alt-badge` updates dynamically
    (windowListeners.keydown || []).forEach(fn => fn({ key: 'Alt', altKey: true, target: document.body, preventDefault: () => {} }));
    assert.strictEqual(state.isAltPressed, true);
    assert.ok(document.getElementById('hud-wp-alt-badge').textContent.includes('Erasing'));
    (windowListeners.keyup || []).forEach(fn => fn({ key: 'Alt', altKey: false, target: document.body, preventDefault: () => {} }));
    assert.strictEqual(state.isAltPressed, false);

    // 3. Simulate real left-button mouse drag across (col=3..6, row=3) (1 row below north wall r=2!) on `#map-canvas`
    const mapCanvas = document.getElementById('map-canvas');
    mapCanvas.width = 14 * 32;
    mapCanvas.height = 12 * 32;
    state.zoomLevel = 1.0;
    state.panX = 0;
    state.panY = 0;
    state.wallpaperBrushHeight = 3;
    state.activeAutotileId = 'at_wp_studio';

    const fireCanvasMouse = (evName, col, row, button = 0, extra = {}) => {
        const list = (mapCanvas.listeners && mapCanvas.listeners[evName]) || windowListeners[evName] || [];
        list.forEach(fn => fn({
            button,
            buttons: button === 0 ? 1 : 2,
            clientX: col * 32 + 16,
            clientY: row * 32 + 16,
            preventDefault: () => {},
            stopPropagation: () => {},
            ...extra
        }));
    };

    fireCanvasMouse('mousedown', 3, 3, 0);
    fireCanvasMouse('mousemove', 6, 3, 0);
    (windowListeners.mouseup || []).forEach(fn => fn({ button: 0 }));

    assert.strictEqual(decorLayer.wallpapers.length, 4, 'Mouse drag (3,3)->(6,3) must snap & paint 4 north-wall anchors');
    assert.ok(decorLayer.wallpapers.every(a => a.height === 3));

    // 4. Right-Click Eyedropper (`mousedown` button=2) on painted wallpaper face (5, 4):
    // First switch to Paint tool & height 1 so we prove Eyedropper restores `wallpaper` tool + `3x` height + Royal Paneling swatch!
    tools.selectTool('paint');
    state.wallpaperBrushHeight = 1;
    fireCanvasMouse('mousedown', 5, 4, 2);
    (windowListeners.mouseup || []).forEach(fn => fn({ button: 2 }));
    assert.strictEqual(state.currentTool, 'wallpaper', 'Right-clicking painted wallpaper face must switch to Wallpaper [W]');
    assert.strictEqual(state.wallpaperBrushHeight, 3, 'Right-clicking 3x wallpaper face must adopt its 3x height!');

    // 5. Place a static bookcase prop at (4, 4) in front of the 3x wallpaper, then Right-Click (4, 4):
    // Eyedropper MUST pick the foreground bookcase tile (`paint` tool + `ts_props`), NOT the wallpaper behind it!
    decorLayer.data[4][4] = { tilesetId: tsProps.id, tx: 0, ty: 0 };
    overlayCompositor.syncLayerCellWithOverlays(1, decorLayer, 4, 4);
    fireCanvasMouse('mousedown', 4, 4, 2);
    (windowListeners.mouseup || []).forEach(fn => fn({ button: 2 }));
    assert.strictEqual(state.tilesets[state.activeTilesetIndex].id, tsProps.id, 'Eyedropper on furniture in front of wallpaper must pick the foreground furniture!');
});

runTest('7.2 Cliff-Free Indoor Map .tmj Round-Trip, Asset Vault Usage Counting & Wallpaper Swatch Deletion Cleanup', () => {
    const { decorLayer } = setupCleanIndoorProject(14, 12);
    const { syncAssetsFromExistingTilesets, getAssetUsage } = window.TileWeaver.stateModule;
    syncAssetsFromExistingTilesets();

    // Pure indoor map (ZERO elevationVertices anywhere on any layer!)
    buildWallRectRoom(decorLayer, 1, 2, 2, 11, 9);
    wallpaperFacade.applyRoomBackWallFill(1, 5, 5, { autotileId: 'at_wp_studio', height: 2 });
    wallPortals.placeOrToggleWallPortal(1, 6, 2, 'door');

    // 1. Verify Asset Vault `getAssetUsage` counts `layer.wallpapers` so active wallpaper sheets are never marked 'Unused'!
    const wpAsset = state.assets.find(a => a && Array.isArray(a.assignedTilesetIds) && a.assignedTilesetIds.includes('ts_wp_studio6x5'));
    assert.ok(wpAsset, 'Expected Studio 6x5 asset record in Asset Vault');
    const usage = getAssetUsage(wpAsset.id);
    assert.ok(usage.placedTilesCount > 0, 'Asset Vault must count placed wallpaper anchors as active map usage');

    // 2. Export cliff-free indoor map to Tiled `.tmj` and re-import -> verify `twManualPassabilityGrid`, `twCliffNav16` & `__tw_z1_walls`!
    downloads.length = 0;
    exportImport.exportTiledTMJ();
    assert.strictEqual(downloads.length, 1);
    const tmjObj = JSON.parse(downloads[0].content);
    assert.ok(tmjObj.layers.some(l => l.name === 'Walls & Decor__tw_z1_walls'), 'Cliff-free Z=0 indoor map emits __tw_z1_walls');
    assert.ok((tmjObj.properties || []).some(p => p.name === 'twManualPassabilityGrid'), 'Cliff-free wallpaper map emits twManualPassabilityGrid');
    assert.ok((tmjObj.properties || []).some(p => p.name === 'twCliffNav16'), 'Cliff-free wallpaper map emits twCliffNav16 RLE physics');

    exportImport.importMapJSON(downloads[0].content, 'cliff_free_indoor.tmj');
    assert.strictEqual(state.mapLayers.length, 2, 'Zero sub-layer duplication on cliff-free .tmj re-import');
    assert.strictEqual(state.passabilityGrid[3][4], 0, 'Manual passability grid stays clean (all 0s) after cliff-free .tmj re-import');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(4, 3), 2, 'Derived wallpaper Solid X restored');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 3), 1, 'Derived Door Passable O restored');

    // 3. Delete `Royal Paneling` (`at_wp_studio`) swatch with mode `'erase'` -> cleanly prunes `layer.wallpapers` & overlays!
    const studioMat = state.materials.find(m => m && m.isWallpaper && Array.isArray(m.autotileIds) && m.autotileIds.includes('at_wp_studio'));
    assert.ok(studioMat);
    swatches.executeMaterialDeletion(studioMat.id, 'erase');
    assert.strictEqual(state.mapLayers[1].wallpapers.length, 0, 'Deleting wallpaper material with erase must prune matching layer.wallpapers');
    assert.strictEqual(getWallpaperFaceOverlaysAt(state.mapLayers[1], 4, 3).length, 0, 'Deleted wallpaper overlays must be cleared from layer.data');
});

// =============================================================================
// TEST GROUP 8: Adversarial Reviewer Regression Suite (Phaser 3, Swap/Reassign,
//               1-Layer Dual-Grid + Wall Survival, Cutaway Doors, Object-Layer Snap)
// =============================================================================
console.log('\n--- Group 8: Phaser 3 Runtime, Material Swap, 1-Layer Dual-Grid Survival & Cutaway Guards ---');

runTest('8.1 TileWeaverPhaser.createDualGridLayer runtime parity: companion portal textures, Z=1 plateau depth (`__tw_z2_walls`), `beforeParent` Decor furniture depth & walk-under Arch `tops`', () => {
    const phaserCode = fs.readFileSync(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverPhaser.js'), 'utf8');
    const phaserCjs = phaserCode.replace('export class TileWeaverPhaser', 'class TileWeaverPhaser') + '\nmodule.exports = { TileWeaverPhaser };';
    const phaserMod = { exports: {} };
    new Function('module', 'exports', phaserCjs)(phaserMod, phaserMod.exports);
    const { TileWeaverPhaser } = phaserMod.exports;

    const { decorLayer, groundLayer, tsProps } = setupCleanIndoorProject(14, 14);
    const tsCliff = makeTileset('ts_cliff_phaser', 'Cliff Phaser 6x5', 6, 5);
    state.tilesets.push(tsCliff);
    const atCliff = createCliff6x5Autotile('at_cliff_phaser', 'Phaser Cliff', tsCliff.id);
    state.autotiles.push(atCliff);
    state.activeCliffAutotileId = atCliff.id;
    autotile.invalidateAutotileCaches();

    // Raise Z=1 plateau at cols 2..9, rows 1..7 on Ground Layer 0
    cliffElevation.ensureLayerElevationVertices(groundLayer);
    for (let vy = 1; vy <= 8; vy++) {
        for (let vx = 2; vx <= 10; vx++) {
            groundLayer.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    cliffElevation.refreshLayerElevationCells(groundLayer, 0);

    // Build an elevated Z=1 room on Layer 1 ("Walls & Decor") with Wallpaper, Arch, Window+Sunbeam, and Bookcase
    for (let c = 3; c <= 8; c++) paintWallCell(decorLayer, 1, c, 2);
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 }, { col: 8, row: 2 }
    ], { autotileId: 'at_wp_studio', height: 2 });
    wallPortals.placeOrToggleWallPortal(1, 5, 2, 'arch');
    wallPortals.placeOrToggleWallPortal(1, 7, 2, 'window', { castSunbeam: true });
    decorLayer.data[4][4] = { tilesetId: tsProps.id, tx: 0, ty: 0 };
    overlayCompositor.syncLayerCellWithOverlays(1, decorLayer, 4, 4);

    // Also build a Z=0 ground-level room at row=10 on Layer 1 to test `0 < z1_walls.depth < parentDepth`!
    for (let c = 3; c <= 6; c++) paintWallCell(decorLayer, 1, c, 10);
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 3, row: 10 }, { col: 4, row: 10 }, { col: 5, row: 10 }, { col: 6, row: 10 }
    ], { autotileId: 'at_wp_studio', height: 2 });

    downloads.length = 0;
    exportImport.exportTiledTMJ();
    const tmjData = JSON.parse(downloads[0].content);

    // Mock Phaser 3 Scene + Tilemap API
    const createdTextures = new Set();
    const addedMapTilesets = [];
    const mockScene = {
        cache: { tilemap: { get: () => ({ data: tmjData }) } },
        textures: {
            exists: (k) => createdTextures.has(k),
            createCanvas: (k, w, h) => {
                createdTextures.add(k);
                const c = createCanvas(w, h);
                return { width: w, height: h, context: c.getContext('2d'), refresh: () => {}, getSourceImage: () => c };
            },
            get: () => null
        },
        make: {
            tilemap: (cfg) => ({
                data: cfg.data,
                addTilesetImage: (name, key, tw, th, m, s, fgid) => ({ name, key, tw, th, firstgid: fgid }),
                createLayer: (_idx, _ts) => {
                    const lObj = {
                        gridData: cfg.data,
                        depth: 0,
                        scale: 1,
                        setDepth(d) { this.depth = d; },
                        setScale(sc) { this.scale = sc; },
                        getTileAt: () => null
                    };
                    return lObj;
                }
            })
        }
    };
    const mockMap = {
        key: 'indoor_phaser_map',
        width: tmjData.width,
        height: tmjData.height,
        tileWidth: 32,
        tileHeight: 32,
        addTilesetImage: (name, key, tw, th, m, s, fgid) => {
            const tsObj = { name, key, tileWidth: tw, tileHeight: th, firstgid: fgid };
            addedMapTilesets.push(tsObj);
            return tsObj;
        },
        createLayer: (name) => ({
            name,
            depth: 0,
            setDepth(d) { this.depth = d; }
        })
    };
    const userTilesets = tmjData.tilesets
        .filter(t => !(t.properties || []).some(p => p.name === '__twCompanionWallPortalTs'))
        .map(t => ({
            name: t.name,
            columns: t.columns,
            rows: Math.max(1, Math.floor((t.tilecount || 1) / (t.columns || 1))),
            image: { width: t.imagewidth, height: t.imageheight },
            firstgid: t.firstgid,
            margin: 0,
            spacing: 0
        }));

    const phaserDecor = TileWeaverPhaser.createDualGridLayer(mockScene, mockMap, 'Walls & Decor', userTilesets, {
        depth: 115,
        useInterleavedElevationDepths: true
    });
    assert.ok(phaserDecor && Array.isArray(phaserDecor.companionCliffLayers));

    // 1. Companion `__twCompanionWallPortalTs` texture & tileset registered automatically!
    assert.ok(Array.from(createdTextures).some(k => k.includes('Portals')), 'TileWeaverPhaser must register embedded __twCompanionWallPortalTs base64 texture!');
    assert.ok(addedMapTilesets.some(t => t.name.includes('Portals')), 'TileWeaverPhaser must attach companion portal tileset via map.addTilesetImage!');

    // 2. Elevated Z=1 room wallpaper routed to `__tw_z2_walls` (above Z=1 plateau top `60`, AND below parent Decor `115` so bookcases render in front!)
    const z2WallsLayer = phaserDecor.companionCliffLayers.find(l => l.name === 'Walls & Decor__tw_z2_walls');
    assert.ok(z2WallsLayer, 'TileWeaverPhaser must mount Z=1 plateau wallpaper in __tw_z2_walls (NOT Z=0 __tw_ground_overlays)!');
    assert.strictEqual(z2WallsLayer.elevationZ, 2);
    assert.ok(z2WallsLayer.depth > 60 && z2WallsLayer.depth < 115, `Expected 60 < z2WallsLayer.depth (${z2WallsLayer.depth}) < 115 so wallpaper clears Z=1 plateau top AND stays behind parent Decor furniture!`);

    // 3. Z=0 room wallpaper (`__tw_z1_walls`) mounted with `depth = 1` on parent -> `0 < depth < 1`!
    const phaserDecorLow = TileWeaverPhaser.createDualGridLayer(mockScene, mockMap, 'Walls & Decor', userTilesets, {
        depth: 1,
        useInterleavedElevationDepths: true
    });
    const z1WallsLow = phaserDecorLow.companionCliffLayers.find(l => l.name === 'Walls & Decor__tw_z1_walls');
    assert.ok(z1WallsLow && z1WallsLow.depth > 0 && z1WallsLow.depth < 1, `Expected 0 < z1WallsLow.depth (${z1WallsLow && z1WallsLow.depth}) < 1!`);

    // 4. Walk-under Archway lintel routed to `tops` (`depth > parentDepth` & above walking entities)!
    const z2TopsArch = phaserDecor.companionCliffLayers.find(l => l.name === 'Walls & Decor__tw_z2_tops');
    assert.ok(z2TopsArch, 'Archway lintel must mount in __tw_z2_tops');
    assert.strictEqual(z2TopsArch.cliffPass, 'tops');
    assert.ok(z2TopsArch.depth > 115, `Archway lintel depth (${z2TopsArch.depth}) must exceed parent Decor depth (115) for walk-under occlusion!`);
});

runTest('8.2 Single-layer Dual-Grid + wall_9x3 + Door + Wallpaper + Furniture: Terrain Brush [T] next to walls preserves walls/wallpaper & furniture renders in front', () => {
    const { groundLayer, tsProps } = setupCleanIndoorProject(14, 12);

    // Add a Dual-Grid ground autotile so `Terrain Brush [T]` paints real Dual-Grid floor tiles on Layer 0!
    const tsDg = makeTileset('ts_dg_floor', 'Wood DualGrid', 6, 3, (ctx, _c, _r, ox, oy, s) => {
        ctx.fillStyle = '#eab308';
        ctx.fillRect(ox, oy, s, s);
    });
    state.tilesets.push(tsDg);
    const dgMapping = {};
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 6; c++) {
            const k = constants.DUALGRID_6X3_MATRIX[r][c];
            if (k) dgMapping[k] = [{ tx: c, ty: r, weight: 100, rate: 100, isBase: true }];
        }
    }
    state.autotiles.push({
        id: 'at_wood_dg',
        name: 'Stone ↔ Hardwood',
        mode: 'dualgrid',
        tilesetId: tsDg.id,
        mat1Name: 'Subfloor',
        mat2Name: 'Hardwood',
        mapping: dgMapping
    });
    autotile.invalidateAutotileCaches();
    swatches.syncMaterialsFromAutotiles();

    // Put `wall_9x3` room + `Door` + `2x` Wallpaper + Static Bookcase ALL ON LAYER 0 (`groundLayer`)!
    for (let c = 2; c <= 8; c++) paintWallCell(groundLayer, 0, c, 2);
    wallpaperFacade.applyWallpaperBrushStroke(0, [
        { col: 2, row: 2 }, { col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 }, { col: 8, row: 2 }
    ], { autotileId: 'at_wp_studio', height: 2 });
    wallPortals.placeOrToggleWallPortal(0, 5, 2, 'door');

    // Now paint Dual-Grid hardwood on Layer 0 at row=3 (1 tile south of `wall_9x3` at row=2, so refresh box covers row=2!)
    state.activeLayerIndex = 0;
    const woodMat = state.materials.find(m => m && m.name === 'Hardwood');
    swatches.selectMaterialSwatch(woodMat.id);
    assert.strictEqual(state.currentTool, 'terrain');

    const mapCanvas = document.getElementById('map-canvas');
    mapCanvas.width = 14 * 32;
    mapCanvas.height = 12 * 32;
    const fireMouse = (evName, col, row) => {
        const list = (mapCanvas.listeners && mapCanvas.listeners[evName]) || windowListeners[evName] || [];
        list.forEach(fn => fn({
            button: 0,
            buttons: 1,
            clientX: col * 32 + 16,
            clientY: row * 32 + 16,
            preventDefault: () => {},
            stopPropagation: () => {}
        }));
    };
    fireMouse('mousedown', 3, 3);
    fireMouse('mousemove', 7, 3);
    (windowListeners.mouseup || []).forEach(fn => fn({ button: 0 }));

    // CRITICAL INVARIANT: `wall_9x3` caps at row=2, masked `Door` at (5,2), and `2x` wallpaper on rows 3..4 MUST ALL SURVIVE!
    assert.strictEqual(groundLayer.data[2][3].autotileId, 'at_wall_stone', 'wall_9x3 cap at (3, 2) must NOT be clobbered by nearby Dual-Grid floor refresh!');
    assert.strictEqual(groundLayer.data[2][5].isPortalMaskedWall, true, 'Masked Door cell at (5, 2) must NOT be clobbered by nearby Dual-Grid floor refresh!');
    assert.strictEqual(getWallpaperFaceOverlaysAt(groundLayer, 3, 3).length, 1, 'Wallpaper overlay over painted Dual-Grid floor at (3, 3) must survive!');

    // Stamp a static green Bookcase (`#22c55e`) at (4, 4) on this SAME `layerHostsGround === true` Layer 0:
    // Bookcase MUST render IN FRONT OF purple wallpaper (`#a855f7`), while Dual-Grid floor at (3, 3) renders BEHIND purple wallpaper!
    groundLayer.data[4][4] = { tilesetId: tsProps.id, tx: 0, ty: 0 };
    overlayCompositor.syncLayerCellWithOverlays(0, groundLayer, 4, 4);

    const outCanvas = createCanvas(14 * 32, 12 * 32);
    const outCtx = outCanvas.getContext('2d');
    const tsMap = new Map(state.tilesets.map(t => [t.id, t]));
    rendering.renderTileLayerRegion(outCtx, 0, groundLayer, 0, 0, 13, 11, 0, 0, tsMap, state.tilesets[0], new Map(), 0);

    const pxBookcaseOn1Layer = outCtx.getImageData(4 * 32 + 16, 4 * 32 + 16, 1, 1).data;
    assert.strictEqual(pxBookcaseOn1Layer[0], 34, '1-layer static bookcase R must be #22c55e (34), NOT buried under purple wallpaper!');
    assert.strictEqual(pxBookcaseOn1Layer[1], 197);
    assert.strictEqual(pxBookcaseOn1Layer[2], 94);

    const pxWpOverDg = outCtx.getImageData(3 * 32 + 16, 3 * 32 + 16, 1, 1).data;
    assert.strictEqual(pxWpOverDg[0], 168, '1-layer wallpaper over Dual-Grid floor must still render overBase (#a855f7)!');
    assert.strictEqual(pxWpOverDg[1], 85);
    assert.strictEqual(pxWpOverDg[2], 247);
});

runTest('8.3 Wallpaper Swap Material, Reassign Deletion, Disambiguated Quick-Rename & Search Filter (`terrainSwatches.js`)', () => {
    const { decorLayer, tsWp4x4 } = setupCleanIndoorProject(14, 12);
    swatches.initTerrainSwatchesUI();

    for (let c = 2; c <= 7; c++) paintWallCell(decorLayer, 1, c, 2);
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 2, row: 2 }, { col: 3, row: 2 }, { col: 4, row: 2 }
    ], { autotileId: 'at_wp_studio', height: 2 });
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 }
    ], { autotileId: 'at_wp_core', height: 2 });
    wallPortals.placeOrToggleWallPortal(1, 3, 2, 'window', { autotileId: 'at_wp_studio' });

    const studioMat = state.materials.find(m => m && m.isWallpaper && m.autotileIds.includes('at_wp_studio'));
    const coreMat = state.materials.find(m => m && m.isWallpaper && m.autotileIds.includes('at_wp_core'));
    assert.ok(studioMat && coreMat);

    // 1. Global Swap Material (`Royal Paneling` -> `Oak Wainscot` across active layer)
    swatches.openSwapMaterialModal(studioMat.id);
    document.getElementById('swap-source-mat-select').value = studioMat.id;
    document.getElementById('swap-target-mat-select').value = coreMat.id;
    document.getElementById('swap-scope-select').value = 'active_layer';
    document.getElementById('swap-update-autotiles').checked = true;
    swatches.confirmPerformMaterialSwap();

    assert.ok(decorLayer.wallpapers.every(w => w.autotileId === 'at_wp_core'), 'Swap Material must update layer.wallpapers autotileId!');
    assert.strictEqual(decorLayer.wallPortals[0].autotileId, 'at_wp_core', 'Swap Material must update layer.wallPortals autotileId!');
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 2, 3)[0].tilesetId, tsWp4x4.id, 'Live cell overlays must refresh to target wallpaper tileset!');
    const studioMatAfterSwap = state.materials.find(m => m && m.isWallpaper && m.autotileIds.includes('at_wp_studio'));
    assert.strictEqual(studioMatAfterSwap.name, 'Royal Paneling', 'Swap Material must NOT corrupt standalone source wallpaper mat1Name!');

    // 2. Safe Delete Modal telemetry + `strategy === 'reassign'` back to `Royal Paneling`
    swatches.openSafeDeleteMaterialModal(coreMat.id);
    assert.strictEqual(document.getElementById('safe-delete-mat-type-badge').textContent, 'Facade');
    assert.ok(document.getElementById('safe-delete-mat-impact-summary').innerHTML.includes('6 wall columns'), 'Safe Delete summary must report painted wallpaper column count!');
    swatches.executeMaterialDeletion(coreMat.id, 'reassign', studioMatAfterSwap.id);
    assert.strictEqual(decorLayer.wallpapers.length, 6, 'Reassign deletion must preserve all 6 wallpaper columns!');
    assert.ok(decorLayer.wallpapers.every(w => w.autotileId === 'at_wp_studio'));
    assert.strictEqual(decorLayer.wallPortals[0].autotileId, 'at_wp_studio');

    // 3. Disambiguated Quick-Properties Rename (`"Stone Wall"` wall_9x3 + `"Stone Wall"` wallpaper -> `"Stone Wall (Facade)"` -> renamed to `"Castle Tapestry"`)
    const atSameNameWp = createWallpaperAutotile('at_wp_same', 'Stone Wall', tsWp4x4.id, '4x4');
    state.autotiles.push(atSameNameWp);
    swatches.syncMaterialsFromAutotiles();
    const disambigMat = state.materials.find(m => m && m.isWallpaper && m.autotileIds.includes('at_wp_same'));
    assert.strictEqual(disambigMat.name, 'Stone Wall (Facade)');
    swatches.openQuickPropertiesDrawer(disambigMat.id);
    document.getElementById('quick-mat-name').value = 'Castle Tapestry';
    swatches.saveQuickProperties();
    swatches.syncMaterialsFromAutotiles();
    const renamedMat = state.materials.find(m => m && m.isWallpaper && m.autotileIds.includes('at_wp_same'));
    assert.strictEqual(renamedMat.name, 'Castle Tapestry', 'Renamed disambiguated wallpaper must persist across syncMaterialsFromAutotiles!');
    assert.strictEqual(state.autotiles.find(a => a.id === 'at_wall_stone').mat1Name, 'Stone Wall', 'Unrelated wall_9x3 mat1Name must remain untouched!');

    // 4. Search `"facade"` matches `"Castle Tapestry"` even though `"Castle Tapestry"` does not contain `"facade"` or `"wall"`!
    document.getElementById('input-swatch-search').value = 'facade';
    state.swatchSearchQuery = 'facade';
    swatches.renderTerrainSwatchesUI();
    const gridEl = document.getElementById('terrain-swatches-grid');
    assert.ok(!gridEl.innerHTML.includes('No matching materials found'), 'Searching "facade" must match isWallpaper swatches!');
    document.getElementById('input-swatch-search').value = '';
    state.swatchSearchQuery = '';
});

runTest('8.4 South cutaway un-wallpapered Doorways never extrude floating jambs or leak Passable O; Sunbeam renders OVER Decor animated floor tiles', () => {
    const { decorLayer, groundLayer, tsProps } = setupCleanIndoorProject(16, 14);
    buildWallRectRoom(decorLayer, 1, 2, 2, 10, 8);

    // Wallpaper ONLY the North wall (r=2) with 2x; leave South cutaway wall (r=8) un-wallpapered!
    wallpaperFacade.applyWallpaperBrushStroke(1, [
        { col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 }, { col: 6, row: 2 }, { col: 7, row: 2 }, { col: 8, row: 2 }, { col: 9, row: 2 }
    ], { autotileId: 'at_wp_studio', height: 2 });

    // Place a solid wallpapered garden wall on Layer 0 south of the house at (6, 11), and set active cursor brush height to `5x`!
    paintWallCell(groundLayer, 0, 6, 11);
    wallpaperFacade.applyWallpaperBrushStroke(0, [{ col: 6, row: 11 }], { autotileId: 'at_wp_studio', height: 1 });
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 9), 0, 'Exterior ground at (6, 9) starts Unset (0)');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 11), 2, 'Garden wall south of house starts Solid X = 2');
    state.wallpaperBrushHeight = 5;

    // Punch a `Door` on the un-wallpapered South cutaway wall at (6, 8)
    const southDoor = wallPortals.placeOrToggleWallPortal(1, 6, 8, 'door');
    assert.strictEqual(southDoor.mutated, true);
    assert.strictEqual(getPortalOverlaysAt(decorLayer, 6, 8).length, 1, 'South cutaway door renders door_sill at r=8');
    assert.strictEqual(getPortalOverlaysAt(decorLayer, 6, 9).length, 0, 'Un-wallpapered cutaway door must NOT extrude floating jambs at r=9!');
    assert.strictEqual(getPortalOverlaysAt(decorLayer, 6, 10).length, 0, 'Un-wallpapered cutaway door must NOT extrude floating jambs at r=10!');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 8), 1, 'South cutaway door cap (6, 8) is Passable O = 1');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 9), 0, 'South cutaway door must NOT leak Passable O = 1 onto exterior tiles at (6, 9)!');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 10), 0, 'South cutaway door must NOT leak Passable O = 1 onto exterior tiles at (6, 10)!');
    assert.strictEqual(cliffElevation.getEffectivePassabilityAt(6, 11), 2, 'Garden wall at (6, 11) remains Solid X = 2!');

    // Place an Animated Floor Tile (`#22c55e` opaque green frame at tsProps (0,0)) on Decor layer at (5, 5) (`rAnchor + effH + 1`),
    // and mount a `Window` with `castSunbeam: true` above it at (5, 2): sunbeam MUST blend ON TOP OF (`overBase`) the animated tile!
    state.animatedTiles.push({
        id: 'anim_rug_glow',
        name: 'Animated Rug',
        tilesetId: tsProps.id,
        frameDurationMs: 200,
        frames: [{ tx: 0, ty: 0 }]
    });
    decorLayer.data[5][5] = { tilesetId: tsProps.id, tx: 0, ty: 0, animTileId: 'anim_rug_glow' };
    wallPortals.placeOrToggleWallPortal(1, 5, 2, 'window', { castSunbeam: true });

    const beamOvs = getPortalOverlaysAt(decorLayer, 5, 5).filter(o => o.slotKey === 'sunbeam_floor');
    assert.strictEqual(beamOvs.length, 1);
    assert.strictEqual(overlayCompositor.shouldRenderOverlayUnderBase(decorLayer.data[5][5], beamOvs[0], false, decorLayer, 5, 5), false, 'sunbeam_floor must render overBase over animated floor tiles!');

    const outCanvas = createCanvas(16 * 32, 14 * 32);
    const outCtx = outCanvas.getContext('2d');
    const tsMap = new Map(state.tilesets.map(t => [t.id, t]));
    const animMap = new Map(state.animatedTiles.map(a => [a.id, a]));
    rendering.renderTileLayerRegion(outCtx, 1, decorLayer, 0, 0, 15, 13, 0, 0, tsMap, state.tilesets[0], animMap, 0);

    // Pure green animated tile is RGB(34, 197, 94); warm yellow ~22% sunbeam on top shifts R significantly upward (> 60)!
    const pxSunlitAnim = outCtx.getImageData(5 * 32 + 8, 5 * 32 + 6, 1, 1).data;
    assert.ok(pxSunlitAnim[0] > 60, `Expected warm sunbeam blended OVER animated floor tile (got R=${pxSunlitAnim[0]}, pure green is R=34)!`);
});

runTest('8.5 Cross-layer Wallpaper [W] click while an Object Layer is selected + Room Fill South-wall barrier nudge + Wizard live edit refresh & 1-wide pillar .tmj shadow', () => {
    const { decorLayer } = setupCleanIndoorProject(16, 14);
    buildWallRectRoom(decorLayer, 1, 2, 2, 10, 8);
    // Add a 1-wide south-pointing pillar stub at (6, 4) inside the room (`tNorth` at (6,2), `pipeV` at (6,3), `capS` at (6,4))
    paintWallCell(decorLayer, 1, 6, 3);
    paintWallCell(decorLayer, 1, 6, 4);

    // 1. Add & activate an `objectgroup` layer (`Layer 2: "Furniture Objects"`), press `W`, and click `#map-canvas` at (4, 3)!
    const objLayer = window.TileWeaver.stateModule.createNewLayerObject('Furniture Objects', 'objectgroup');
    state.mapLayers.push(objLayer);
    state.activeLayerIndex = 2;
    tools.selectTool('wallpaper');
    state.wallpaperToolMode = 'brush';
    state.wallpaperBrushHeight = 2;
    state.activeAutotileId = 'at_wp_studio';

    const mapCanvas = document.getElementById('map-canvas');
    mapCanvas.width = 16 * 32;
    mapCanvas.height = 14 * 32;
    (mapCanvas.listeners.mousedown || []).forEach(fn => fn({
        button: 0, buttons: 1, clientX: 4 * 32 + 16, clientY: 3 * 32 + 16,
        preventDefault: () => {}, stopPropagation: () => {}
    }));
    (windowListeners.mouseup || []).forEach(fn => fn({ button: 0 }));

    assert.ok(wallpaperFacade.findAnchorAt(decorLayer, 4, 2), 'Clicking #map-canvas with Wallpaper [W] while an Object Layer is active must snap cross-layer onto Layer 1!');

    // 2. Click `applyRoomBackWallFill` directly on the SOUTH cutaway `wall_9x3` cap `(5, 8)`:
    // Must nudge NORTH into the enclosed room interior `(5, 7)` and fill the room's back walls + `(6, 4)` pillar tip instead of leaking south!
    const southCapFill = wallpaperFacade.applyRoomBackWallFill(1, 5, 8, {
        autotileId: 'at_wp_studio',
        height: 2
    });
    assert.strictEqual(southCapFill.mutated, true, 'Clicking Room Fill on a closed room\'s South wall cap must find the enclosed interior room!');
    assert.ok(wallpaperFacade.findAnchorAt(decorLayer, 6, 4), '1-wide pillar tip (6, 4) wallpapered');

    // 3. Verify standard 32px `.tmj` consolidates the 1-wide pillar floor shadow at (6, 7) into ONE shadow GID (zero double-stacked `__tw_z1_walls_b` layer!)
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 6, 7).length, 2, 'Canvas2D & 16px Pre-Expanded keep 2 half-cropped pillar shadow overlays');
    downloads.length = 0;
    exportImport.exportTiledTMJ();
    const tmj32 = JSON.parse(downloads[0].content);
    assert.strictEqual(
        tmj32.layers.some(l => l.name === 'Walls & Decor__tw_z1_walls_b'),
        false,
        'Standard 32px Tiled .tmj must emit 1 clean fallback shadow GID for 1-wide pillars instead of double-stacking shadow_l + shadow_r across two layers!'
    );

    // 4. `openTerrainWizardForAutotile` disambiguation + live map overlay refresh on `saveTerrainAutotile` edit!
    const atSameWp = createWallpaperAutotile('at_wp_edit_test', 'Stone Wall', 'ts_wp_studio6x5', '6x5');
    state.autotiles.push(atSameWp);
    swatches.syncMaterialsFromAutotiles();
    wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 3, row: 2 }, { col: 4, row: 2 }], { autotileId: 'at_wp_edit_test', height: 2 });
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 3, 3)[0].tx, 0, 'Initial top_l tx is 0');

    wizard.openTerrainWizardForAutotile('at_wp_edit_test');
    assert.strictEqual(state.terrainWizardMode, 'wall');
    assert.strictEqual(state.wallWizardSubMode, 'wallpaper', 'openTerrainWizardForAutotile must open Wallpaper sub-mode even when mat1Name collides with a wall_9x3 wall!');

    // Remap `top_l` from `(0, 0)` to `(2, 0)` in wizard and save -> existing painted cell `(3, 3)` on `decorLayer` must update immediately!
    state.terrainMapping.top_l = [{ tx: 2, ty: 0, rate: 100, weight: 100, locked: false, isBase: true }];
    wizard.saveTerrainAutotile();
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 3, 3)[0].tx, 2, 'Saving edited Wallpaper in Terrain Wizard must immediately refresh existing painted map overlays!');
});

runTest('8.6 Real assets/manor_wallpaper_6x5.png sheet verification & 1-click Auto 6x5 Studio wizard mapping', () => {
    const fs = require('fs');
    const { createManorWallpaper6x5Canvas, verifyManorWallpaper6x5Canvas } = require('./generate_wallpaper_6x5_tileset.js');
    const manorPngPath = path.join(__dirname, '..', 'assets', 'manor_wallpaper_6x5.png');
    assert.ok(fs.existsSync(manorPngPath), 'assets/manor_wallpaper_6x5.png must exist on disk');

    const manorCanvas = createManorWallpaper6x5Canvas();
    verifyManorWallpaper6x5Canvas(manorCanvas);

    const { decorLayer } = setupCleanIndoorProject(12, 10);
    const tsManor = {
        id: 'ts_manor_wp6x5',
        name: 'Manor Wallpaper 6x5',
        filename: 'manor_wallpaper_6x5.png',
        image: manorCanvas,
        imagewidth: 192,
        imageheight: 160,
        tilewidth: 32,
        tileheight: 32,
        columns: 6,
        tilecount: 30,
        margin: 0,
        spacing: 0,
        tileProperties: {}
    };
    state.tilesets.push(tsManor);
    state.activeTilesetIndex = state.tilesets.length - 1;

    wizard.openTerrainWizard();
    wizard.setTerrainWizardMode('wall');
    wizard.setWallWizardSubMode('wallpaper');
    wizard.applyWallpaper6x5PresetAt(0, 0);
    document.getElementById('terrain-autotile-name').value = 'Manor Wainscot & Sage Wallpaper';
    document.getElementById('terrain-mat1-name').value = 'Manor Wainscot';

    assert.strictEqual(Object.keys(state.terrainMapping).length, 30, 'Auto 6x5 Studio must map all 30/30 slots on manor_wallpaper_6x5.png in 1 click!');
    wizard.saveTerrainAutotile();

    const savedManorAT = state.autotiles.find(a => a && a.name === 'Manor Wainscot & Sage Wallpaper');
    assert.ok(savedManorAT && savedManorAT.mode === 'wallpaper', 'Saved Manor 6x5 Studio wallpaper autotile exists');

    // Paint onto a protruding wall (c=3..5, r=2) and verify outer bevel (`out_top_l`) + translucent floor shadow (`shadow_*`) pass pixel probes!
    for (let c = 3; c <= 5; c++) paintWallCell(decorLayer, 1, c, 2);
    wallpaperFacade.applyWallpaperBrushStroke(1, [{ col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 }], {
        autotileId: savedManorAT.id,
        height: 2
    });
    assert.strictEqual(getWallpaperFaceOverlaysAt(decorLayer, 3, 3)[0].slotKey, 'out_top_l', 'Protruding left edge uses populated out_top_l bevel');
    assert.strictEqual(getWallpaperOverlaysAt(decorLayer, 4, 5)[0].slotKey, 'shadow_c', 'Row rAnchor + H + 1 emits populated translucent shadow_c');
});

console.log('\n===============================================================');
console.log(`🎉 ALL ${passedTests} WALLPAPER FACADE & PORTAL TESTS PASSED!`);
console.log('===============================================================');

/**
 * @fileoverview Comprehensive Adversarial & End-to-End Test Suite for the Modular "Is High Grass" & Half-Body Wading System
 * @subsystem highGrassEngine, horizonPreviewWidget, walkDummyPreview, tileProperties, materialProperties,
 *            terrainSwatches, viewport, tools, rendering, exportImport, TileWeaverHighGrass & TileWeaverPhaser
 *
 * Verifies all 14 Red-Team Architectural Invariants & Boundary Edge Cases:
 *  1. Frozen `HIGH_GRASS_SCHEMA`, default `bushDepthPx` (`Math.round(tileHeight * 0.375)` -> `12px` @ `32px`, `6px` @ `16px`),
 *     16-bit word pack/unpack, and empty/malformed RLE16 boundary resilience.
 *  2. Zero Opaque-Tile Mutation & Gutter-Compensated Canopy Cutout Classification (`RT-01`, `RT-04`, `RT-07`, `RT-13`):
 *     - 100% opaque tiles are NEVER pixel-keyed or modified (`Buffer.compare` byte-identical before & after!).
 *     - Extruded (`margin=2, spacing=4`) transparent-canopy tiles classify as Mode A (`isCutout = true`), while
 *       `overlay_dualgrid` sheets with opaque `grid_15` interior lock uniformly to Mode B (`isCutout = false`).
 *     - Read-only palette sampler extracts dark root, mid green, and bright tip tones without mutating source pixels.
 *  3. Dual-Grid `16x16` Sub-Quadrant Bitmask Precision (`TL=1, TR=2, BL=4, BR=8`, `RT-03`) & Zero `grid_0` Pollution (`RT-07`):
 *     - Painting a curved Dual-Grid Tall Grass patch tags ONLY grass-occupied `16x16` sub-cells (zero dirt-border bleed).
 *     - `exportPreExpandedTMJ` tags ONLY occupied `16x16` sub-quadrants on `grid_1..grid_14` and leaves `grid_0` clean.
 *  4. Top-Down Multi-Layer Road/Bridge Cancellation (`RT-06`), `flipV`/`180°` Inversion Suppression (`RT-13`), & `Solid X` Guard.
 *  5. 2.5D Cliff Plateau (`Z=1`) vs Behind-Cliff Overhang Pocket (`Z=0`) `upperDepthPx` / `lowerDepthPx` Separation (`RT-05`)
 *     + Flat 0-Cliff Map `twHighGrass16` Emission + Zero-Byte Omission on Grass-Free Maps.
 *  6. Polymorphic Inspector (`Grid Tile`, `Collection Template`, `Placed Object`), `64x64` Horizon Drag Letterbox Math &
 *     1-Step Coalesced Undo, `Place Object` `isBush` Inheritance (`RT-08`), and Sparse Non-Bush Persistence (`RT-11`).
 *  7. Walk-Dummy Tool (`[D]` / `Shift+W`) Preserving `Wallpaper [W]` (`RT-12`), WASD Key Shielding, High Grass `16px` View Overlay,
 *     and Real `@napi-rs/canvas` Pixel Verification of `< 0.04ms` `3x4`-Cell Foreground Micro-Overdraw (`RT-09`).
 *  8. Isomorphic DOM-Free `TileWeaverHighGrass.js` + `TileWeaverPhaser.js` Runtime:
 *     - `computeEntityDepth` `> 3200px` (`7680px` / `16000px`) Y-sort monotonicity fix (`RT-02`).
 *     - Flat 0-cliff AND 2.5D cliff `createCliffCollider` + 64-sprite zero-GC AOI pool + 768B `Int32Array` rustle ring buffer
 *     - Airborne ledge-hop (`arcOffsetY < -2`) & stair wading suppression + `crown` / `crop` / `translucent` styles + `<= 48%` critter clamp.
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createCanvas } = require('@napi-rs/canvas');

console.log('===============================================================');
console.log('🌿 STARTING MODULAR "IS HIGH GRASS" & WADING OCCLUSION TEST SUITE');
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
        const w = id === 'live-prop-preview-canvas' ? 64 : 384;
        const h = id === 'live-prop-preview-canvas' ? 64 : 384;
        const c = createCanvas(w, h);
        c.id = id;
        c.tagName = 'CANVAS';
        c.style = {};
        c.dataset = {};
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
        c.getBoundingClientRect = () => ({ left: 0, top: 0, width: c.width || w, height: c.height || h });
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
        dispatchEvent: (evName, extra = {}) => {
            (listeners[evName] || []).forEach(fn => fn({
                target: el,
                currentTarget: el,
                preventDefault: () => {},
                stopPropagation: () => {},
                ...extra
            }));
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
        remove: () => {},
        insertAdjacentHTML: () => {},
        setAttribute: (k, v) => { if (k === 'disabled') el.disabled = true; el[k] = v; },
        removeAttribute: (k) => { if (k === 'disabled') el.disabled = false; delete el[k]; },
        hasAttribute: (k) => (k === 'disabled' ? !!el.disabled : k in el),
        closest: () => null,
        querySelector: () => ({ value: '', addEventListener: () => {} }),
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
    'live-prop-preview-canvas', 'terrain-tileset-canvas', 'terrain-preview-canvas'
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
    requestAnimationFrame: () => 1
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
            const tag = id.includes('canvas') ? 'CANVAS' : (id.includes('input') || id.includes('chk') || id.includes('depth') ? 'INPUT' : 'DIV');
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
            } else if (typeof val === 'string' && val.startsWith('data:image/png;base64,')) {
                const pngBuf = Buffer.from(val.slice('data:image/png;base64,'.length), 'base64');
                if (pngBuf.length >= 24) {
                    const pw = pngBuf.readUInt32BE(16);
                    const ph = pngBuf.readUInt32BE(20);
                    if (pw > 0 && ph > 0) {
                        c.width = pw;
                        c.height = ph;
                        c.naturalWidth = pw;
                        c.naturalHeight = ph;
                    }
                }
            }
            if (typeof c.onload === 'function') c.onload();
        }
    });
    return c;
};

// Load modules in exact production `index.html` script order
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
    'js/engine/highGrassEngine.js',
    'js/engine/foliageClumpScatter.js',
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
    'js/ui/horizonPreviewWidget.js',
    'js/ui/tileProperties.js',
    'js/ui/objectInspector.js',
    'js/ui/materialClumpScatterUI.js',
    'js/ui/materialProperties.js',
    'js/ui/cliffBrushHud.js',
    'js/ui/wallpaperBrushHud.js',
    'js/ui/walkDummyPreview.js',
    'js/ui/viewport.js'
];

for (const relPath of moduleFiles) {
    eval(fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8'));
}

window.TileWeaver.exportImport.downloadFile = (content, filename, mimeType) => {
    downloads.push({ content, filename, mimeType });
};

const constants = window.TileWeaver.constants;
const { state, initMapData } = window.TileWeaver.stateModule;
const history = window.TileWeaver.history;
const hge = window.TileWeaver.highGrassEngine;
const cliffElevation = window.TileWeaver.cliffElevation;
const cliffNavCompiler = window.TileWeaver.cliffNavCompiler;
const autotile = window.TileWeaver.autotile;
const rendering = window.TileWeaver.rendering;
const exportImport = window.TileWeaver.exportImport;
const tools = window.TileWeaver.tools;
const swatches = window.TileWeaver.terrainSwatches;
const horizonWidget = window.TileWeaver.horizonPreviewWidget;
const tileProperties = window.TileWeaver.tileProperties;
const materialProperties = window.TileWeaver.materialProperties;
const walkDummyPreview = window.TileWeaver.walkDummyPreview;
const viewport = window.TileWeaver.viewport;

const TileWeaverHighGrass = require('../plugins/phaser/TileWeaverHighGrass.js');
const TileWeaverCliffNav = require('../plugins/phaser/TileWeaverCliffNav.js');

const phaserCode = fs.readFileSync(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverPhaser.js'), 'utf8');
const phaserCjs = phaserCode.replace('export class TileWeaverPhaser', 'class TileWeaverPhaser') + '\nmodule.exports = { TileWeaverPhaser };';
const phaserMod = { exports: {} };
new Function('module', 'exports', phaserCjs)(phaserMod, phaserMod.exports);
const { TileWeaverPhaser } = phaserMod.exports;

let passed = 0;
function runTest(name, fn) {
    try {
        fn();
        passed++;
        console.log(`  ✅ PASS: ${name}`);
    } catch (err) {
        console.error(`  ❌ FAIL: ${name}`);
        console.error(err);
        process.exit(1);
    }
}

function makeTilesetWithMargin(id, name, cols, rows, tileSize = 32, margin = 0, spacing = 0, painterFn = null) {
    const imgW = margin * 2 + cols * tileSize + Math.max(0, cols - 1) * spacing;
    const imgH = margin * 2 + rows * tileSize + Math.max(0, rows - 1) * spacing;
    const canvas = createCanvas(imgW, imgH);
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, imgW, imgH);
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const ox = margin + c * (tileSize + spacing);
            const oy = margin + r * (tileSize + spacing);
            if (painterFn) {
                painterFn(ctx, c, r, ox, oy, tileSize);
            } else {
                ctx.fillStyle = '#1e8449';
                ctx.fillRect(ox, oy, tileSize, tileSize);
            }
        }
    }
    canvas.naturalWidth = imgW;
    canvas.naturalHeight = imgH;
    const dataUrl = canvas.toDataURL('image/png');
    dataUrlCanvasRegistry.set(dataUrl, canvas);
    return {
        id,
        name,
        image: canvas,
        dataUrl,
        tilewidth: tileSize,
        tileheight: tileSize,
        imagewidth: imgW,
        imageheight: imgH,
        columns: cols,
        margin,
        spacing,
        tileProperties: {}
    };
}

function resetCleanProject(cols = 12, rows = 10, tileSize = 32) {
    state.mapWidth = cols;
    state.mapHeight = rows;
    state.TILE_SIZE = tileSize;
    state.tilesets = [];
    state.autotiles = [];
    state.materials = [];
    state.animatedTiles = [];
    state.showHighGrass = false;
    state.currentTool = 'paint';
    initMapData();
    history.clearHistory();
    hge.invalidateHighGrassCaches();
    autotile.invalidateAutotileCaches();
}

// =============================================================================
// GROUP 1: Schema Immutability, Default Depth Ratios & Codec Edge Cases
// =============================================================================
console.log('--- Group 1: Schema Immutability, Default Ratios & RLE16 Boundary Guards ---');

runTest('1.1 Frozen HIGH_GRASS_SCHEMA, 37.5% default depth ratio (12px @ 32px, 6px @ 16px) & 16-bit word round-trip', () => {
    assert.ok(constants.HIGH_GRASS_SCHEMA, 'HIGH_GRASS_SCHEMA must exist on constants');
    assert.strictEqual(Object.isFrozen(constants.HIGH_GRASS_SCHEMA), true, 'HIGH_GRASS_SCHEMA must be deep-frozen');
    assert.strictEqual(hge.computeDefaultBushDepthPx(32), 12, '32px tile default bushDepthPx must be 12px');
    assert.strictEqual(hge.computeDefaultBushDepthPx(16), 6, '16px tile default bushDepthPx must be 6px');
    assert.strictEqual(hge.clampBushDepthPx(999, 32), 63, 'Depth > 63 clamps to 63 (6-bit max)');
    assert.strictEqual(hge.clampBushDepthPx(-5, 32), 12, 'Non-positive depth falls back to default ratio');

    const packed = hge.packHighGrass16Word(14, 9, true, false, 2);
    const unpacked = hge.unpackHighGrass16Word(packed);
    assert.deepStrictEqual(unpacked, {
        upperDepthPx: 14,
        lowerDepthPx: 9,
        upperIsCutout: true,
        lowerIsCutout: false,
        styleHint: 2
    });
    assert.deepStrictEqual(TileWeaverHighGrass.unpackHighGrass16Word(packed), unpacked, 'Runtime plugin unpack parity');
});

runTest('1.2 Empty, null, malformed & truncated RLE16 payloads decode safely without throwing', () => {
    assert.strictEqual(hge.decodeHighGrass16RLE(null), null);
    assert.strictEqual(hge.decodeHighGrass16RLE('not-valid-json{{{'), null);
    assert.strictEqual(hge.decodeHighGrass16RLE({ properties: [] }), null);
    assert.strictEqual(TileWeaverHighGrass.decodeHighGrass16(undefined), null);
    assert.strictEqual(TileWeaverHighGrass.decodeHighGrass16('{bad'), null);

    const emptyEncoded = hge.encodeHighGrass16RLE(new Uint16Array(0), 0, 0, 16);
    const emptyDecoded = TileWeaverHighGrass.decodeHighGrass16(emptyEncoded);
    assert.strictEqual(emptyDecoded.width, 0);
    assert.strictEqual(emptyDecoded.data.length, 0);
    assert.strictEqual(emptyDecoded.hasAnyHighGrass, false);
});

// =============================================================================
// GROUP 2: Zero Opaque-Tile Mutation & Extruded Gutter-Safe Cutout Probe
// =============================================================================
console.log('\n--- Group 2: Zero Opaque-Tile Mutation & Extruded Gutter-Safe Cutout Probe ---');

runTest('2.1 100% opaque tiles remain byte-for-byte UNTOUCHED while transparent-canopy extruded tiles classify as Mode A', () => {
    resetCleanProject(8, 8, 32);

    // Extruded tileset (`margin=2, spacing=4`):
    // - Tile (0, 0): 100% opaque GBA-style tall grass (dark teal roots, mid green blades, bright lime tips, alpha = 255 everywhere)
    // - Tile (1, 0): Transparent-canopy cutout tuft (upper half has transparent gaps alpha = 0 between jagged green blades)
    // - Tile (2, 0): 100% transparent empty air tile
    const ts = makeTilesetWithMargin('ts_grass_modes', 'Extruded Grass Sheet', 3, 1, 32, 2, 4, (ctx, c, _r, ox, oy, s) => {
        if (c === 0) {
            ctx.fillStyle = '#0c3829';
            ctx.fillRect(ox, oy, s, s);
            ctx.fillStyle = '#229954';
            ctx.fillRect(ox, oy + 6, s, 18);
            ctx.fillStyle = '#b4eb6c';
            for (let bx = 2; bx < s; bx += 6) {
                ctx.fillRect(ox + bx, oy + 2, 2, 6);
            }
        } else if (c === 1) {
            // Leave background transparent (alpha=0); draw jagged blades rising into upper canopy
            ctx.fillStyle = '#145a32';
            ctx.fillRect(ox + 2, oy + 18, s - 4, 14);
            ctx.fillStyle = '#58d68d';
            for (let bx = 3; bx < s - 3; bx += 6) {
                ctx.fillRect(ox + bx, oy + 4, 3, 16);
            }
        }
    });
    state.tilesets.push(ts);

    // Snapshot raw RGBA bytes of the 100% opaque tile BEFORE classification, palette sampling, and map compilation
    const rawCtx = ts.image.getContext('2d');
    const beforeOpaqueBytes = Buffer.from(rawCtx.getImageData(2, 2, 32, 32).data);

    assert.strictEqual(hge.classifyTileCanopyCutout(ts, 0, 0, 32, 32), false, '100% opaque tile MUST classify as Mode B (isCutout = false)');
    assert.strictEqual(hge.classifyTileCanopyCutout(ts, 1, 0, 32, 32), true, 'Extruded transparent-canopy tuft MUST classify as Mode A (isCutout = true)');
    assert.strictEqual(hge.classifyTileCanopyCutout(ts, 2, 0, 32, 32), false, '100% empty air tile MUST NOT classify as cutout grass');

    const pal = hge.sampleOpaqueGrassPalette(ts, 0, 0, 32, 32);
    assert.ok(pal.rootHex && pal.midHex && pal.tipHex, 'Read-only palette sampler must extract 3 tones');
    assert.notStrictEqual(pal.rootHex, pal.tipHex, 'Extracted root shadow and sunlit tip tones must differ');

    const afterOpaqueBytes = Buffer.from(rawCtx.getImageData(2, 2, 32, 32).data);
    assert.strictEqual(Buffer.compare(beforeOpaqueBytes, afterOpaqueBytes), 0, '100% opaque tile pixels MUST remain 100% untouched (zero keying)!');
});

runTest('2.2 overlay_dualgrid with transparent border slots but 100% opaque grid_15 interior locks uniformly to Mode B (RT-07)', () => {
    resetCleanProject(8, 8, 32);
    const ts = makeTilesetWithMargin('ts_ov_dg', 'Overlay DG', 6, 3, 32, 0, 0, (ctx, c, r, ox, oy, s) => {
        const key = constants.DUALGRID_6X3_MATRIX[r][c];
        if (key === 'grid_15') {
            // 100% opaque center fill
            ctx.fillStyle = '#1e8449';
            ctx.fillRect(ox, oy, s, s);
        } else if (key && key !== 'grid_0') {
            // Half transparent border transition
            ctx.fillStyle = '#1e8449';
            ctx.fillRect(ox, oy + 16, s, 16);
        }
    });
    state.tilesets.push(ts);

    const mapping = {};
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 6; c++) {
            const k = constants.DUALGRID_6X3_MATRIX[r][c];
            if (k) mapping[k] = { tx: c, ty: r };
        }
    }
    const at = {
        id: 'at_tall_ov',
        name: 'Dirt -> Opaque Tall Grass',
        mode: 'overlay_dualgrid',
        tilesetId: ts.id,
        mat1Name: 'Dirt',
        mat2Name: 'Tall Grass',
        mapping
    };
    state.autotiles.push(at);
    swatches.syncMaterialsFromAutotiles();
    const grassMat = state.materials.find(m => m.name === 'Tall Grass');
    grassMat.isBush = true;
    grassMat.bushDepthPx = 14;

    // Even though border slot grid_3 has 50% alpha=0 in its upper half, grid_15 is 100% opaque -> entire autotile locks to Mode B!
    assert.strictEqual(hge.classifyAutotileCanopyCutout(at, false, new Map([[ts.id, ts]]), 32), false, 'Opaque grid_15 interior must lock autotile to Mode B');
});

// =============================================================================
// GROUP 3: Dual-Grid 16x16 Sub-Quadrant Precision (TL=1,TR=2,BL=4,BR=8) & Export
// =============================================================================
console.log('\n--- Group 3: Dual-Grid 16x16 Sub-Quadrant Precision & Zero Dirt-Border Bleed ---');

runTest('3.1 Single Dual-Grid grass vertex (vx=3, vy=3) marks ONLY the 4 touching 16x16 sub-quadrants & leaves shared grid_0 clean', () => {
    resetCleanProject(8, 8, 32);
    const ts = makeTilesetWithMargin('ts_dg', 'Meadow DG', 6, 3, 32);
    state.tilesets.push(ts);
    const mapping = {};
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 6; c++) {
            const k = constants.DUALGRID_6X3_MATRIX[r][c];
            if (k) mapping[k] = { tx: c, ty: r };
        }
    }
    state.autotiles.push({
        id: 'at_dirt_highgrass',
        name: 'Dirt ↔ High Grass',
        mode: 'dualgrid',
        tilesetId: ts.id,
        mat1Name: 'Dirt',
        mat2Name: 'High Grass',
        mapping
    });
    swatches.syncMaterialsFromAutotiles();

    const dirtMat = state.materials.find(m => m.name === 'Dirt');
    const grassMat = state.materials.find(m => m.name === 'High Grass');
    grassMat.isBush = true;
    grassMat.bushDepthPx = 15;
    swatches.syncMaterialAnchorTileAiProperty(grassMat);

    // Verify shared `grid_0` Dirt anchor (1, 1) was NEVER polluted with `isBush: true`!
    const dirtAnchorProps = ts.tileProperties[`${dirtMat.tx}_${dirtMat.ty}`];
    assert.ok(!dirtAnchorProps || !dirtAnchorProps.isBush, 'Shared grid_0 base Dirt tile MUST NEVER be stamped with isBush: true!');

    // Paint ONE Dual-Grid vertex at (vx=3, vy=3) with High Grass (`grassMat.vertexVal`)
    const layer0 = state.mapLayers[0];
    layer0.isDualGrid = true;
    layer0.terrainVertices[3][3] = grassMat.vertexVal;
    for (let r = 2; r <= 3; r++) {
        for (let c = 2; c <= 3; c++) {
            layer0.data[r][c] = autotile.getDualGridTileForCell(0, c, r, 'at_dirt_highgrass');
        }
    }

    const compiled = hge.compileMapHighGrass16();
    assert.strictEqual(compiled.hasAnyHighGrass, true);

    // Vertex (3, 3) is:
    // - BR (dx=1, dy=1) of cell (2, 2) -> sub-cell (sx=5, sy=5)
    // - BL (dx=0, dy=1) of cell (3, 2) -> sub-cell (sx=6, sy=5)
    // - TR (dx=1, dy=0) of cell (2, 3) -> sub-cell (sx=5, sy=6)
    // - TL (dx=0, dy=0) of cell (3, 3) -> sub-cell (sx=6, sy=6)
    const expectedGrassSubs = new Set(['5,5', '6,5', '5,6', '6,6']);
    let totalFlagged = 0;
    for (let sy = 0; sy < compiled.height; sy++) {
        for (let sx = 0; sx < compiled.width; sx++) {
            const u = hge.unpackHighGrass16Word(compiled.data[sy * compiled.width + sx]);
            if (u.upperDepthPx > 0) {
                totalFlagged++;
                assert.ok(expectedGrassSubs.has(`${sx},${sy}`), `Unexpected ghost grass bleed onto dirt sub-cell (${sx}, ${sy})!`);
                assert.strictEqual(u.upperDepthPx, 15);
            }
        }
    }
    assert.strictEqual(totalFlagged, 4, 'Exactly the 4 grass-occupied 16x16 quadrants around vertex (3,3) must be flagged (0 dirt bleed!)');

    // Verify `exportPreExpandedTMJ` 16x16 sub-tile metadata on transition slot `grid_8` (col=3, row=0 -> BR corner ONLY, qBit=8)
    downloads.length = 0;
    exportImport.exportPreExpandedTMJ('pre_dg_grass.json');
    const preObj = JSON.parse(downloads[0].content);
    const preTs = preObj.tilesets[0];
    const exportCols = preTs.columns; // 6 * 2 = 12
    const g8 = mapping.grid_8; // BR corner grass only -> (dx=1, dy=1)
    const idTL = (g8.ty * 2 + 0) * exportCols + (g8.tx * 2 + 0);
    const idTR = (g8.ty * 2 + 0) * exportCols + (g8.tx * 2 + 1);
    const idBL = (g8.ty * 2 + 1) * exportCols + (g8.tx * 2 + 0);
    const idBR = (g8.ty * 2 + 1) * exportCols + (g8.tx * 2 + 1);

    const hasBushProp = (id) => {
        const entry = (preTs.tiles || []).find(t => t.id === id);
        return Boolean(entry && (entry.properties || []).some(p => p.name === 'isBush' && p.value === true));
    };
    assert.strictEqual(hasBushProp(idTL), false, 'grid_8 TL dirt sub-quadrant must NOT have isBush: true');
    assert.strictEqual(hasBushProp(idTR), false, 'grid_8 TR dirt sub-quadrant must NOT have isBush: true');
    assert.strictEqual(hasBushProp(idBL), false, 'grid_8 BL dirt sub-quadrant must NOT have isBush: true');
    assert.strictEqual(hasBushProp(idBR), true, 'grid_8 BR grass sub-quadrant MUST have isBush: true');
});

// =============================================================================
// GROUP 4: Multi-Layer Road Cancellation, FlipV/Rotation & Solid X Passability
// =============================================================================
console.log('\n--- Group 4: Multi-Layer Road Cancellation, FlipV/180° & Solid X Guards ---');

runTest('4.1 Upper-layer stone road cancels lower grass (RT-06); flipV/90°/180° suppresses wading (RT-13); Solid X clears grass', () => {
    resetCleanProject(8, 6, 32);
    const ts = makeTilesetWithMargin('ts_road', 'Grass & Road', 4, 1, 32);
    // Tile (0, 0) = High Grass (depth 14px); Tile (1, 0) = Cobblestone Road (isBush = false)
    ts.tileProperties['0_0'] = { name: 'Tall Grass', isBush: true, bushDepthPx: 14, passable: 'passable', custom: {} };
    ts.tileProperties['tile_0_0'] = ts.tileProperties['0_0'];
    ts.tileProperties['1_0'] = { name: 'Stone Road', isBush: false, passable: 'passable', custom: {} };
    ts.tileProperties['tile_1_0'] = ts.tileProperties['1_0'];
    state.tilesets.push(ts);

    const ground = state.mapLayers[0];
    const decor = state.mapLayers[1];

    // Fill cells (1,2), (2,2), (3,2), (4,2), (5,2) on Ground Layer 0 with Tall Grass
    ground.data[2][1] = { tilesetId: ts.id, tx: 0, ty: 0 }; // Pure grass
    ground.data[2][2] = { tilesetId: ts.id, tx: 0, ty: 0 }; // Covered by Stone Road on Layer 1
    ground.data[2][3] = { tilesetId: ts.id, tx: 0, ty: 0, flipH: true }; // Horizontal flip -> STILL upright, keeps wading!
    ground.data[2][4] = { tilesetId: ts.id, tx: 0, ty: 0, flipV: true }; // Vertical flip -> roots on top, suppresses wading!
    ground.data[2][5] = { tilesetId: ts.id, tx: 0, ty: 0 }; // Manual Solid X passability override

    decor.data[2][2] = { tilesetId: ts.id, tx: 1, ty: 0 }; // Stone Road over grass at (2, 2)
    state.passabilityGrid[2][5] = 2; // Solid X at (5, 2)

    const compiled = hge.compileMapHighGrass16();
    const depthAtCell = (c, r) => hge.unpackHighGrass16Word(compiled.data[(r * 2) * compiled.width + (c * 2)]).upperDepthPx;

    assert.strictEqual(depthAtCell(1, 2), 14, 'Uncovered grass cell (1,2) retains 14px wading depth');
    assert.strictEqual(depthAtCell(2, 2), 0, 'Stone Road on Layer 1 MUST cancel Layer 0 grass underneath (RT-06)!');
    assert.strictEqual(depthAtCell(3, 2), 14, 'Pure flipH keeps grass blades upright -> retains 14px wading depth');
    assert.strictEqual(depthAtCell(4, 2), 0, 'Upside-down flipV grass tile MUST suppress wading (RT-13)!');
    assert.strictEqual(depthAtCell(5, 2), 0, 'Manual Solid X passability cell MUST clear wading depth!');
});

// =============================================================================
// GROUP 5: 2.5D Cliff Overhang Pocket Separation & Flat/Cliff Export Parity
// =============================================================================
console.log('\n--- Group 5: 2.5D Cliff Overhang Pocket Separation & Flat/Cliff Export Parity ---');

runTest('5.1 Flat 0-cliff maps emit twHighGrass16 when grass exists & omit it (0 extra bytes) when no grass exists (RT-05)', () => {
    resetCleanProject(6, 6, 32);
    const ts = makeTilesetWithMargin('ts_flat', 'Flat Sheet', 2, 1, 32);
    state.tilesets.push(ts);
    state.mapLayers[0].data[1][1] = { tilesetId: ts.id, tx: 0, ty: 0 };

    // 1. Zero high grass on map -> twHighGrass16 MUST NOT be emitted!
    downloads.length = 0;
    exportImport.exportTiledTMJ('flat_no_grass.tmj');
    const tmjNoGrass = JSON.parse(downloads[0].content);
    assert.strictEqual((tmjNoGrass.properties || []).some(p => p.name === 'twHighGrass16'), false, 'Maps without High Grass must emit 0 extra twHighGrass16 bytes');

    // 2. Enable High Grass on tile (0, 0) on a FLAT 0-cliff map -> twHighGrass16 MUST be emitted even without twCliffNav16!
    ts.tileProperties['0_0'] = { name: 'Meadow Bush', isBush: true, bushDepthPx: 11, passable: 'passable', custom: {} };
    ts.tileProperties['tile_0_0'] = ts.tileProperties['0_0'];
    state.highGrassRevision++;

    downloads.length = 0;
    exportImport.exportTiledTMJ('flat_with_grass.tmj');
    const tmjFlatGrass = JSON.parse(downloads[0].content);
    assert.strictEqual((tmjFlatGrass.properties || []).some(p => p.name === 'twCliffNav16'), false, 'Flat map has no cliff nav');
    const hgProp = (tmjFlatGrass.properties || []).find(p => p.name === 'twHighGrass16');
    assert.ok(hgProp && hgProp.value, 'Flat 0-cliff map WITH High Grass MUST emit twHighGrass16 (RT-05)!');

    const decoded = TileWeaverHighGrass.decodeHighGrass16(tmjFlatGrass);
    assert.ok(decoded && decoded.hasAnyHighGrass);
    const wade = TileWeaverHighGrass.resolveWadingAt(decoded, 1 * 32 + 16, 1 * 32 + 24, { entityZ: 0, spriteHeight: 32 });
    assert.strictEqual(wade.inHighGrass, true);
    assert.strictEqual(wade.rawDepthPx, 11);
});

runTest('5.2 2.5D Cliff Overhang separates Z=1 plateau grass (upperDepthPx) from Z=0 behind-cliff pocket grass (lowerDepthPx)', () => {
    resetCleanProject(10, 10, 32);
    const tsCliff = makeTilesetWithMargin('ts_cliff65', 'Cliff 6x5', 6, 5, 32);
    const tsFlora = makeTilesetWithMargin('ts_flora', 'Flora', 2, 1, 32);
    tsFlora.tileProperties['0_0'] = { name: 'Lowland Grass', isBush: true, bushDepthPx: 10, passable: 'passable', custom: {} };
    tsFlora.tileProperties['tile_0_0'] = tsFlora.tileProperties['0_0'];
    tsFlora.tileProperties['1_0'] = { name: 'Highland Grass', isBush: true, bushDepthPx: 15, passable: 'passable', custom: {} };
    tsFlora.tileProperties['tile_1_0'] = tsFlora.tileProperties['1_0'];
    state.tilesets.push(tsCliff, tsFlora);

    const cliffMapping = {};
    for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 6; c++) {
            const k = constants.CLIFF_DIORAMA_6X5_MATRIX[r][c];
            if (k) cliffMapping[k] = { tx: c, ty: r };
        }
    }
    state.autotiles.push({
        id: 'at_cliff_main',
        name: 'Rock Cliff',
        mode: 'cliff_6x5',
        isCliff: true,
        tilesetId: tsCliff.id,
        mat1Name: 'Plateau',
        mat2Name: 'Rock',
        mapping: cliffMapping
    });
    state.cliffBrushHeight = 2;

    // Layer 0: Lowland Z=0 Tall Grass (`10px`) painted across northern overhang pocket rows 2..3
    const layer0 = state.mapLayers[0];
    for (let r = 1; r <= 4; r++) {
        for (let c = 2; c <= 6; c++) {
            layer0.data[r][c] = { tilesetId: tsFlora.id, tx: 0, ty: 0 };
        }
    }

    // Layer 1: Z=1 Cliff Plateau (`vy = 3..6, vx = 2..7`) with Highland Grass (`15px`) on plateau interior `(4, 4)`
    const layer1 = state.mapLayers[1];
    cliffElevation.ensureLayerElevationVertices(layer1);
    for (let vy = 3; vy <= 6; vy++) {
        for (let vx = 2; vx <= 7; vx++) {
            layer1.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    cliffElevation.refreshLayerElevationCells(layer1, 1);
    layer1.data[4][4] = {
        tilesetId: tsFlora.id,
        tx: 1,
        ty: 0,
        overlays: layer1.data[4][4] ? layer1.data[4][4].overlays : undefined
    };

    const nav = cliffNavCompiler.compileMapCliffNav16();
    const hg = hge.compileMapHighGrass16({ compiledNav16: nav });

    // Find a northern overhang pocket sub-cell (`upperZ = 1, lowerZ = 0`)
    let foundPocket = false;
    for (let sy = 4; sy <= 7; sy++) {
        for (let sx = 5; sx <= 10; sx++) {
            const idx = sy * nav.width + sx;
            const nw = cliffNavCompiler.unpackNav16Word(nav.data[idx]);
            if (nw.upperZ === 1 && nw.lowerZ === 0) {
                foundPocket = true;
                const fx = sx * 16 + 8;
                const fy = sy * 16 + 10;
                const wadeLowland = TileWeaverHighGrass.resolveWadingAt(hg, fx, fy, { entityZ: 0, spriteHeight: 32, nav });
                assert.strictEqual(wadeLowland.inHighGrass, true, 'Z=0 player tucked behind cliff overhang MUST wade in lowland pocket grass!');
                assert.strictEqual(wadeLowland.rawDepthPx, 10, 'Behind-cliff lowland pocket depth must be 10px');
                break;
            }
        }
        if (foundPocket) break;
    }
    assert.ok(foundPocket, 'Expected Z=1 over Z=0 northern cliff overhang pocket sub-cell');

    // Check Z=1 plateau top at cell (4, 4) -> (x=144, y=144)
    const wadePlateau = TileWeaverHighGrass.resolveWadingAt(hg, 4 * 32 + 16, 4 * 32 + 20, { entityZ: 1, spriteHeight: 32, nav });
    assert.strictEqual(wadePlateau.inHighGrass, true, 'Z=1 player on elevated plateau MUST wade in highland grass!');
    assert.strictEqual(wadePlateau.rawDepthPx, 15, 'Highland plateau grass depth must be 15px');
});

// =============================================================================
// GROUP 6: 64x64 Horizon Widget Drag Undo, Object Inheritance & Sparse Schema
// =============================================================================
console.log('\n--- Group 6: 64x64 Horizon Widget, Object Place Inheritance & Sparse Persistence ---');

runTest('6.1 Letterbox 64x64 Horizon drag coalesces into 1 Undo step & Place Object inherits isBush/bushDepthPx cleanly (RT-08/10/11)', () => {
    resetCleanProject(8, 8, 32);
    const tsColl = window.TileWeaver.stateModule.createNewCollectionTileset('Tall Flora Props');
    const plantCanvas = createCanvas(32, 64);
    plantCanvas.naturalWidth = 32;
    plantCanvas.naturalHeight = 64;
    const imgObj = window.TileWeaver.stateModule.addCollectionImage(tsColl, 'Giant Reed', 'giant_reed.png', plantCanvas, '', 'bottom-center');
    state.tilesets.push(tsColl);
    state.activeTilesetIndex = 0;

    tileProperties.initTilePropertiesUI();
    horizonWidget.initHorizonPreviewWidgetUI();
    viewport.initViewportUI();

    tileProperties.updateLiveTilePropertiesPanel();

    // Check `Is High Grass / Bush` on the 32x64 Collection Template -> default depth = round(64 * 0.375) = 24px
    const bushChk = document.getElementById('live-prop-chk-bush');
    const depthSlider = document.getElementById('live-prop-bush-depth');
    bushChk.checked = true;
    depthSlider.value = '';
    tileProperties.saveCurrentTileProperties();
    tileProperties.renderTilePropertiesForm();

    assert.strictEqual(imgObj.isBush, true);
    assert.strictEqual(imgObj.bushDepthPx, 24, '32x64 Collection prop default bushDepthPx must be 24px (37.5% of 64px)');

    // Simulate dragging the Wading Horizon bar on `#live-prop-preview-canvas` across 5 mousemove events:
    // Letterbox fit for 32x64 in 64x64 -> scaleY = 1.0, drawY = 0, drawH = 64 -> dragging to clientY = 46 => depth = 64 - 46 = 18px!
    const previewCanvas = document.getElementById('live-prop-preview-canvas');
    (previewCanvas.listeners.mousedown || []).forEach(fn => fn({ button: 0, clientY: 50, preventDefault: () => {} }));
    for (const cy of [49, 48, 47, 46]) {
        (windowListeners.mousemove || []).forEach(fn => fn({ clientY: cy }));
    }
    (windowListeners.mouseup || []).forEach(fn => fn({}));

    assert.strictEqual(imgObj.bushDepthPx, 18, 'Dragging horizon bar to Y=46 on 32x64 prop must set bushDepthPx = 18px');

    // Single Undo MUST revert the entire drag back to 24px in ONE step (zero 60Hz history spam!)
    history.undo();
    const restoredImg = state.tilesets[0].images[0];
    assert.strictEqual(restoredImg.bushDepthPx, 24, '1-step Undo must revert coalesced horizon drag back to 24px');
    history.redo();
    assert.strictEqual(state.tilesets[0].images[0].bushDepthPx, 18, '1-step Redo must restore dragged 18px depth');

    // Now switch to an Object Layer and stamp this Collection Template via `objectPlace` -> MUST inherit `isBush: true, bushDepthPx: 18`!
    const objLayer = window.TileWeaver.stateModule.createNewLayerObject('Props', 'objectgroup');
    state.mapLayers.push(objLayer);
    state.activeLayerIndex = state.mapLayers.length - 1;
    tools.selectTool('objectPlace');

    const mapCanvas = document.getElementById('map-canvas');
    mapCanvas.width = 256;
    mapCanvas.height = 256;
    (mapCanvas.listeners.mousedown || []).forEach(fn => fn({
        button: 0, buttons: 1, clientX: 96, clientY: 128,
        preventDefault: () => {}, stopPropagation: () => {}
    }));
    (windowListeners.mouseup || []).forEach(fn => fn({ button: 0 }));

    assert.strictEqual(objLayer.objects.length, 1, 'Object must be placed on active objectgroup');
    const placedObj = objLayer.objects[0];
    assert.strictEqual(placedObj.custom.isBush, true, 'Placed object MUST inherit isBush: true (RT-08)');
    assert.strictEqual(placedObj.custom.bushDepthPx, 18, 'Placed object MUST inherit bushDepthPx: 18 (RT-08)');

    // 1. Unchecking `Is High Grass` on a Placed Object whose backing template HAS `isBush === true`
    // MUST persist an explicit `custom.isBush = false` override (`Placed Object > Template` precedence)
    // so `renderTilePropertiesForm()` and `compileMapHighGrass16()` NEVER snap back to the template's `isBush: true`!
    state.selectedObjectId = placedObj.id;
    tileProperties.renderTilePropertiesForm();
    bushChk.checked = false;
    tileProperties.saveCurrentTileProperties();
    tileProperties.renderTilePropertiesForm();
    assert.strictEqual(placedObj.custom.isBush, false, 'Unchecking isBush on an object inherited from a bush template MUST persist explicit false override');
    assert.strictEqual(placedObj.custom.bushDepthPx, undefined, 'bushDepthPx must be removed when unchecked');
    assert.strictEqual(bushChk.checked, false, 'Inspector checkbox MUST remain unchecked after renderTilePropertiesForm()');
    assert.strictEqual(hge.resolveObjectHighGrassConfig(placedObj, state.tilesets, 64).isBush, false, 'Placed Object false override MUST take precedence over bush template!');

    // 2. On a Placed Object whose backing template is NOT a bush (`!inheritedBush`), unchecking `Is High Grass`
    // MUST sparsely delete `custom.isBush` & `custom.bushDepthPx` (`0` extra properties for Tiled TMJ parity)!
    const liveCollTs = state.tilesets[0];
    const crateCanvas = createCanvas(32, 32);
    crateCanvas.naturalWidth = 32;
    crateCanvas.naturalHeight = 32;
    const crateImg = window.TileWeaver.stateModule.addCollectionImage(liveCollTs, 'Wooden Crate', 'crate.png', crateCanvas, '', 'bottom-center');
    const crateObj = window.TileWeaver.objectInspector.createObjectOnActiveLayer({
        name: 'Crate',
        x: 64,
        y: 64,
        width: 32,
        height: 32,
        gid: (liveCollTs.firstgid || 1) + (crateImg.tileId || 1),
        tilesetId: liveCollTs.id,
        imageId: crateImg.id,
        custom: {}
    });
    state.selectedObjectId = crateObj.id;
    tileProperties.renderTilePropertiesForm();
    bushChk.checked = true;
    tileProperties.saveCurrentTileProperties();
    assert.strictEqual(crateObj.custom.isBush, true);
    bushChk.checked = false;
    tileProperties.saveCurrentTileProperties();
    tileProperties.renderTilePropertiesForm();
    assert.strictEqual(crateObj.custom.isBush, undefined, 'Unchecking isBush on a non-bush-template Placed Object must sparsely delete custom.isBush');
    assert.strictEqual(crateObj.custom.bushDepthPx, undefined, 'Unchecking isBush on a non-bush-template Placed Object must sparsely delete custom.bushDepthPx');
    assert.strictEqual(crateObj.properties.length, 0, 'Non-bush Placed Object must have 0 extra properties');
});

runTest('6.2 getCachedMapHighGrass16 invalidates immediately on Placed Object translation/resize & Layer Reorder + duplicateMaterial preserves High Grass', () => {
    resetCleanProject(8, 8, 32);
    const ts = makeTilesetWithMargin('ts_cache_inv', 'CacheInv', 2, 1, 32);
    ts.tileProperties['0_0'] = { name: 'Grass', isBush: true, bushDepthPx: 12, passable: 'passable', custom: {} };
    ts.tileProperties['tile_0_0'] = ts.tileProperties['0_0'];
    ts.tileProperties['1_0'] = { name: 'Stone Road', isBush: false, passable: 'passable', custom: {} };
    ts.tileProperties['tile_1_0'] = ts.tileProperties['1_0'];
    state.tilesets.push(ts);

    // Layer 0 = Grass at (2, 2); Layer 1 = Stone Road at (2, 2) cancelling grass
    state.mapLayers[0].data[2][2] = { tilesetId: ts.id, tx: 0, ty: 0 };
    state.mapLayers[1].data[2][2] = { tilesetId: ts.id, tx: 1, ty: 0 };

    const gBeforeReorder = hge.getCachedMapHighGrass16();
    assert.strictEqual(gBeforeReorder.data[(2 * 2) * gBeforeReorder.width + (2 * 2)], 0, 'Road on top cancels grass');

    // Reorder Layer 1 below Layer 0 WITHOUT changing layer count or visibility -> cached grid MUST recompile!
    window.TileWeaver.layerManager.reorderLayer(1, 0);
    const gAfterReorder = hge.getCachedMapHighGrass16();
    assert.ok(gAfterReorder.data[(2 * 2) * gAfterReorder.width + (2 * 2)] !== 0, 'Moving Grass layer above Stone Road MUST invalidate cached grid and restore High Grass!');

    // Placed Object translation WITHOUT changing objCount -> cached grid MUST move grass from old coords to new coords!
    const objLayer = window.TileWeaver.stateModule.createNewLayerObject('DynamicBushes', 'objectgroup');
    const bushObj = {
        id: 501,
        name: 'Movable Bush',
        gid: 1,
        tilesetId: ts.id,
        tx: 0,
        ty: 0,
        x: 32,
        y: 64,
        width: 32,
        height: 32,
        alignment: 'bottomleft',
        visible: true,
        custom: { isBush: true, bushDepthPx: 14 },
        properties: [{ name: 'isBush', type: 'bool', value: true }, { name: 'bushDepthPx', type: 'int', value: 14 }]
    };
    objLayer.objects.push(bushObj);
    state.mapLayers.push(objLayer);

    const gAtOldPos = hge.getCachedMapHighGrass16();
    assert.ok(gAtOldPos.data[3 * gAtOldPos.width + 2] !== 0, 'Bush object initially marks cell (1,1) bottom sub-row');
    assert.strictEqual(gAtOldPos.data[11 * gAtOldPos.width + 10], 0, 'Destination cell (5,5) initially has 0 grass');

    // Move object directly to (160, 192) -> cell (5, 5)
    bushObj.x = 160;
    bushObj.y = 192;
    const gAtNewPos = hge.getCachedMapHighGrass16();
    assert.strictEqual(gAtNewPos.data[3 * gAtNewPos.width + 2], 0, 'Old object position MUST NOT retain ghost High Grass!');
    assert.ok(gAtNewPos.data[11 * gAtNewPos.width + 10] !== 0, 'New object position MUST immediately compile High Grass!');

    // Verify duplicateMaterial preserves `isBush` and `bushDepthPx`
    state.materials.push({
        id: 'mat_orig_bush',
        name: 'Original Tall Grass',
        vertexVal: 1,
        tilesetId: ts.id,
        tx: 0,
        ty: 0,
        isBush: true,
        bushDepthPx: 15,
        isStandalone: true,
        autotileIds: []
    });
    swatches.duplicateMaterial('mat_orig_bush');
    const dupMat = state.materials.find(m => m && m.name === 'Original Tall Grass (Copy)');
    assert.ok(dupMat, 'Duplicated material must exist');
    assert.strictEqual(dupMat.isBush, true, 'duplicateMaterial must preserve mat.isBush');
    assert.strictEqual(dupMat.bushDepthPx, 15, 'duplicateMaterial must preserve mat.bushDepthPx');
});

// =============================================================================
// GROUP 7: Walk-Dummy Tool [D], Wallpaper [W] Preservation & Real Pixel Overdraw
// =============================================================================
console.log('\n--- Group 7: Walk-Dummy Tool [D], WASD Shielding & Real Canvas Foreground Overdraw ---');

runTest('7.1 Bare [W] still activates Wallpaper [W]; [D] activates Walk Dummy; WASD moves dummy without triggering Autotile [A]', () => {
    resetCleanProject(10, 10, 32);
    tools.initToolsUI();
    walkDummyPreview.initWalkDummyPreviewUI();

    const fireKey = (key, shiftKey = false) => {
        (windowListeners.keydown || []).forEach(fn => fn({
            key,
            code: key,
            shiftKey,
            ctrlKey: false,
            metaKey: false,
            altKey: false,
            preventDefault: () => {}
        }));
    };

    // 1. Bare 'w' MUST still select 'wallpaper'
    tools.selectTool('paint');
    fireKey('w', false);
    assert.strictEqual(state.currentTool, 'wallpaper', 'Bare [W] must remain bound to Wallpaper [W]');

    // 2. Bare 'd' selects 'walkDummy'
    fireKey('d', false);
    assert.strictEqual(state.currentTool, 'walkDummy', 'Bare [D] must activate Walk Dummy');

    // 3. While in 'walkDummy', pressing 'a' or 'w' moves the dummy and NEVER switches tools!
    const startX = state.walkDummy.x;
    const startY = state.walkDummy.y;
    fireKey('a', false);
    assert.strictEqual(state.currentTool, 'walkDummy', 'Pressing [A] in Walk Dummy must NOT switch to Autotile [A]');
    assert.ok(state.walkDummy.x < startX, 'Pressing [A] must walk dummy West');

    fireKey('w', false);
    assert.strictEqual(state.currentTool, 'walkDummy', 'Pressing [W] in Walk Dummy must NOT switch to Wallpaper [W]');
    assert.ok(state.walkDummy.y < startY, 'Pressing [W] must walk dummy North');

    // Release keys & verify Escape returns cleanly to Brush [P]
    (windowListeners.keyup || []).forEach(fn => fn({ key: 'a', code: 'KeyA' }));
    (windowListeners.keyup || []).forEach(fn => fn({ key: 'w', code: 'KeyW' }));
    fireKey('Escape', false);
    assert.strictEqual(state.currentTool, 'paint', 'Escape exits Walk Dummy back to Brush [P]');
});

runTest('7.2 Real @napi-rs/canvas pixel verification: Mode A cutout grass blades draw OVER Walk-Dummy lower legs while head stays visible above', () => {
    resetCleanProject(6, 6, 32);
    // Pure bright magenta cutout grass blades (`#ff00ff`) in lower 14px (`y = 18..31`), transparent top (`y = 0..17`)
    const tsCutout = makeTilesetWithMargin('ts_magenta_tuft', 'Cutout Tuft', 1, 1, 32, 0, 0, (ctx, _c, _r, ox, oy, s) => {
        ctx.fillStyle = '#ff00ff';
        ctx.fillRect(ox, oy + 18, s, 14);
    });
    tsCutout.tileProperties['0_0'] = { name: 'Magenta Reed', isBush: true, bushDepthPx: 14, passable: 'passable', custom: {} };
    tsCutout.tileProperties['tile_0_0'] = tsCutout.tileProperties['0_0'];
    state.tilesets.push(tsCutout);
    state.mapLayers[0].data[2][2] = { tilesetId: tsCutout.id, tx: 0, ty: 0 };

    const mapCanvas = document.getElementById('map-canvas');
    mapCanvas.width = 6 * 32;
    mapCanvas.height = 6 * 32;
    rendering.initRenderingElements();

    tools.selectTool('walkDummy');
    state.showGrid = false;
    state.showPassability = false;
    state.showRegions = false;
    state.walkDummy.preset = 'hero_32x48';
    state.walkDummy.x = 2 * 32 + 16; // Center of cell (2, 2) = 80
    state.walkDummy.y = 2 * 32 + 30; // Bottom of cell (2, 2) = 94 (lower half `dy=1` covers y = 80..95!)
    rendering.drawMap();

    const ctx = mapCanvas.getContext('2d');
    // 1. Sample lower leg pixel at (80, 88) -> MUST be occluded by foreground Mode A magenta tuft (`R=255, G=0, B=255`)!
    const legPx = ctx.getImageData(80, 88, 1, 1).data;
    assert.strictEqual(legPx[0], 255, 'Lower leg pixel R must be covered by foreground cutout tuft (#ff00ff)');
    assert.strictEqual(legPx[1], 0, 'Lower leg pixel G must be covered by foreground cutout tuft (#ff00ff)');
    assert.strictEqual(legPx[2], 255, 'Lower leg pixel B must be covered by foreground cutout tuft (#ff00ff)');

    // 2. Sample upper torso/cap pixel at (80, 62) (above y = 80) -> MUST be the visible Walk-Dummy sprite (`alpha = 255`, NOT magenta)!
    const torsoPx = ctx.getImageData(80, 62, 1, 1).data;
    assert.strictEqual(torsoPx[3], 255, 'Upper body pixel above grass must be drawn');
    assert.ok(!(torsoPx[0] === 255 && torsoPx[1] === 0 && torsoPx[2] === 255), 'Upper body pixel MUST remain clearly visible above grass!');
});

runTest('7.3 Multi-Layer @napi-rs/canvas pixel proof: Layer 0 opaque dirt NEVER guillotines Walk-Dummy legs beneath Layer 1 Mode A cutout grass', () => {
    resetCleanProject(6, 6, 32);
    // Layer 0 tileset: 100% opaque bright SaddleBrown Dirt (`#8b4513` -> R=139, G=69, B=19), `isBush: false`
    const tsDirt = makeTilesetWithMargin('ts_base_dirt', 'BaseDirt', 1, 1, 32, 0, 0, (ctx, _c, _r, ox, oy, s) => {
        ctx.fillStyle = '#8b4513';
        ctx.fillRect(ox, oy, s, s);
    });
    // Layer 1 tileset: Mode A Cutout Grass with a bright emerald blade column at center `x = 15..17` (`#00ff88` -> R=0, G=255, B=136)
    // and transparent `alpha = 0` gaps on the left/right (`x = 0..14` and `x = 18..31`) where the dummy's boots must stay visible!
    const tsBlades = makeTilesetWithMargin('ts_sparse_blades', 'SparseBlades', 1, 1, 32, 0, 0, (ctx, _c, _r, ox, oy, _s) => {
        ctx.fillStyle = '#00ff88';
        ctx.fillRect(ox + 15, oy + 16, 3, 16);
    });
    tsBlades.tileProperties['0_0'] = { name: 'Sparse Cutout Tuft', isBush: true, bushDepthPx: 14, passable: 'passable', custom: {} };
    tsBlades.tileProperties['tile_0_0'] = tsBlades.tileProperties['0_0'];
    state.tilesets.push(tsDirt, tsBlades);

    // Layer 0 = Opaque Dirt across (2, 2); Layer 1 = Mode A Cutout Grass over (2, 2)
    state.mapLayers[0].data[2][2] = { tilesetId: tsDirt.id, tx: 0, ty: 0 };
    state.mapLayers[1].data[2][2] = { tilesetId: tsBlades.id, tx: 0, ty: 0 };

    const mapCanvas = document.getElementById('map-canvas');
    mapCanvas.width = 6 * 32;
    mapCanvas.height = 6 * 32;
    rendering.initRenderingElements();

    tools.selectTool('walkDummy');
    state.showGrid = false;
    state.showPassability = false;
    state.showRegions = false;
    state.walkDummy.preset = 'hero_32x48';
    state.walkDummy.x = 2 * 32 + 16; // x = 80 (blade column spans x = 79..81; left boot stands in transparent gap at x = 75!)
    state.walkDummy.y = 2 * 32 + 30; // y = 94
    rendering.drawMap();

    const ctx = mapCanvas.getContext('2d');
    // 1. Center blade pixel `(80, 88)` -> occluded by Layer 1's `#00ff88` foreground grass blade!
    const bladePx = ctx.getImageData(80, 88, 1, 1).data;
    assert.strictEqual(bladePx[0], 0, 'Center blade R must be #00ff88');
    assert.strictEqual(bladePx[1], 255, 'Center blade G must be #00ff88');
    assert.strictEqual(bladePx[2], 136, 'Center blade B must be #00ff88');

    // 2. Left boot pixel `(75, 88)` inside transparent gap between grass blades -> MUST show Walk-Dummy's dark boot,
    //    NEVER Layer 0's opaque SaddleBrown Dirt (`R=139, G=69, B=19`)!
    const bootGapPx = ctx.getImageData(75, 88, 1, 1).data;
    assert.ok(!(bootGapPx[0] === 139 && bootGapPx[1] === 69 && bootGapPx[2] === 19),
        `Layer 0 opaque dirt MUST NEVER re-blit over Walk-Dummy boots in transparent gaps between Layer 1 blades (got RGB=${bootGapPx[0]},${bootGapPx[1]},${bootGapPx[2]})!`);
});

runTest('7.4 Real-Browser Collide Cliffs & Walls parity: index.html loads TileWeaverCliffNav & standalone fallback climbs Z=0->Z=1 stairs + hops ledges', () => {
    const indexHtmlSrc = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    assert.ok(indexHtmlSrc.includes('plugins/phaser/TileWeaverCliffNav.js'), 'index.html MUST load plugins/phaser/TileWeaverCliffNav.js for live browser Swept-AABB parity');

    resetCleanProject(10, 10, 32);
    const tsCliff = makeTilesetWithMargin('ts_cliff_walk', 'CliffWalk', 6, 5, 32);
    state.tilesets.push(tsCliff);
    const cliffMapping = {};
    for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 6; c++) {
            const k = constants.CLIFF_DIORAMA_6X5_MATRIX[r][c];
            if (k) cliffMapping[k] = { tx: c, ty: r };
        }
    }
    state.autotiles.push({
        id: 'at_cliff_walk',
        name: 'CliffWalkAT',
        mode: 'cliff_6x5',
        isCliff: true,
        tilesetId: tsCliff.id,
        mat1Name: 'Plateau',
        mat2Name: 'Rock',
        mapping: cliffMapping
    });
    state.cliffBrushHeight = 2;

    const layer = state.mapLayers[0];
    cliffElevation.ensureLayerElevationVertices(layer);
    for (let vy = 2; vy <= 5; vy++) {
        for (let vx = 2; vx <= 7; vx++) {
            layer.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    // Stamp a South Staircase at col=3 and a South Jump Ledge at col=5 along the south rim!
    window.TileWeaver.cliffTransitions.placeOrToggleCliffTransition(0, 3, 5, 'stairs', 2);
    window.TileWeaver.cliffTransitions.placeOrToggleCliffTransition(0, 5, 5, 'ledge', 2);
    cliffElevation.refreshLayerElevationCells(layer, 0);
    state.elevationVerticesRevision++;

    // Temporarily hide `window.TileWeaverCliffNav` to test the standalone fallback stair-climb & ledge-hop too!
    const savedGlobalNav = window.TileWeaverCliffNav;
    try {
        window.TileWeaverCliffNav = undefined;
        global.TileWeaverCliffNav = undefined;

        tools.selectTool('walkDummy');
        state.walkDummy.collideWorld = true;
        state.walkDummy.x = 3 * 32 + 16; // Centered on South Staircase col=3 (`x = 112`)
        state.walkDummy.y = 7 * 32 + 16; // Lowland south of stairs (`y = 240`, `Z = 0`)
        state.walkDummy.z = 0;

        // Walk straight North up the staircase onto the Z=1 plateau (`y ~ 112`)
        for (let step = 0; step < 32; step++) {
            walkDummyPreview.moveDummyByDelta(0, -4.5, 16);
        }
        assert.strictEqual(state.walkDummy.z, 1, `Walk-Dummy with Collide Cliffs & Walls MUST climb stairs onto Z=1 plateau even without global TileWeaverCliffNav (got y=${state.walkDummy.y}, z=${state.walkDummy.z})!`);
        assert.ok(state.walkDummy.y <= 4 * 32, 'Walk-Dummy must reach Z=1 plateau interior');

        // Walk East across Z=1 plateau to Jump Ledge col=5 (`x = 176`) and push South to trigger ledge hop back to Z=0!
        state.walkDummy.x = 5 * 32 + 16;
        state.walkDummy.y = 4 * 32 + 20;
        for (let step = 0; step < 30; step++) {
            walkDummyPreview.moveDummyByDelta(0, 4, 20);
        }
        assert.strictEqual(state.walkDummy.z, 0, 'Pushing South into a Jump Ledge on Z=1 must hop dummy cleanly down to Z=0!');
    } finally {
        window.TileWeaverCliffNav = savedGlobalNav;
        global.TileWeaverCliffNav = savedGlobalNav;
    }
});

// =============================================================================
// GROUP 8: Phaser 3 & Headless Node Runtime (7680px Depth Fix, AOI Pool & Hops)
// =============================================================================
console.log('\n--- Group 8: Phaser 3 & Headless Node Runtime (7680px Y-Sort, 64-Sprite Pool & Hops) ---');

runTest('8.1 computeEntityDepth fixes >3200px clamping bug across 7680px & 16000px maps while preserving +0.0001 crown ordering (RT-02)', () => {
    // Even WITHOUT passing mapHeightPx (2-arg call!), y=5400 and y=6800 on a 7680px map MUST strictly monotonic-sort!
    const d5400 = TileWeaverPhaser.computeEntityDepth(5400, 0);
    const d5401 = TileWeaverPhaser.computeEntityDepth(5401, 0);
    const d6800 = TileWeaverPhaser.computeEntityDepth(6800, 0);
    const d16000 = TileWeaverPhaser.computeEntityDepth(16000, 0);

    assert.ok(d5400 < d5401, `y=5400 (${d5400}) must sort strictly behind y=5401 (${d5401})`);
    assert.ok(d5400 + 0.0001 < d5401, 'Entity blade crown at y=5400 (+0.0001) must NEVER overtake an entity 1px south at y=5401!');
    assert.ok(d5401 < d6800 && d6800 < d16000, 'Entities from 5400px..16000px must strictly Y-sort without clamping at 3200px!');
    assert.ok(d16000 < 56, `Max 500-tile Y depth (${d16000}) must stay strictly below upper_walls (+56)!`);
    assert.strictEqual(TileWeaverCliffNav.computeEntityDepth(6800, 0) > TileWeaverCliffNav.computeEntityDepth(5400, 0), true);
});

runTest('8.2 Phaser createCliffCollider works on flat 0-cliff maps, recycles 64-sprite AOI pool (0 leaks), rustles, clamps critters <=48% & suppresses mid-air hops', () => {
    resetCleanProject(8, 8, 32);
    const ts = makeTilesetWithMargin('ts_ph', 'Phaser Grass', 1, 1, 32);
    ts.tileProperties['0_0'] = { name: 'Tall Grass', isBush: true, bushDepthPx: 14, passable: 'passable', custom: {} };
    ts.tileProperties['tile_0_0'] = ts.tileProperties['0_0'];
    state.tilesets.push(ts);
    state.mapLayers[0].data[3][3] = { tilesetId: ts.id, tx: 0, ty: 0 };

    downloads.length = 0;
    exportImport.exportTiledTMJ('phaser_flat_grass.tmj');
    const tmjData = JSON.parse(downloads[0].content);

    let nowClock = 100;
    const createdImages = [];
    const mockScene = {
        time: { get now() { return nowClock; } },
        cache: { tilemap: { get: () => ({ data: tmjData }) } },
        textures: {
            _set: new Set(),
            exists(k) { return this._set.has(k); },
            createCanvas(k, w, h) {
                this._set.add(k);
                const c = createCanvas(w, h);
                return { context: c.getContext('2d'), refresh: () => {} };
            }
        },
        add: {
            image(x, y, key) {
                const img = {
                    x, y, key, visible: true, depth: 0, scaleX: 1, scaleY: 1, tint: 0xffffff,
                    setOrigin() { return this; },
                    setVisible(v) { this.visible = v; return this; },
                    setPosition(nx, ny) { this.x = nx; this.y = ny; return this; },
                    setScale(sx, sy) { this.scaleX = sx; this.scaleY = sy; return this; },
                    setDepth(d) { this.depth = d; return this; },
                    setTint(t) { this.tint = t; return this; },
                    destroy() { this.destroyed = true; }
                };
                createdImages.push(img);
                return img;
            }
        }
    };

    // Flat map (`nav === null`!), yet `createCliffCollider` + `updateEntity` MUST drive High Grass wading & Y-depth!
    const runtime = TileWeaverPhaser.createCliffCollider(mockScene, tmjData, null, { wadeStyle: 'crown' });
    assert.strictEqual(runtime.nav, null, 'Flat map has null cliff nav');
    assert.ok(runtime.hgGrid && runtime.hgGrid.hasAnyHighGrass, 'Flat map must decode hgGrid automatically');

    const hero = {
        x: 3 * 32 + 16,
        y: 3 * 32 + 24,
        width: 32,
        height: 48,
        depth: 0,
        setDepth(d) { this.depth = d; }
    };

    // Run 120 simulated frames moving slightly inside grass -> pool MUST recycle 2 sprites (NEVER allocating > 2 sprites!)
    for (let f = 0; f < 120; f++) {
        nowClock += 16;
        hero.x = 3 * 32 + 12 + (f % 8);
        runtime.updateEntity(hero, { spriteWidth: 32, spriteHeight: 48 });
    }
    assert.strictEqual(hero.inHighGrass, true, 'Hero on grass tile must have entity.inHighGrass === true');
    assert.strictEqual(hero.highGrassDepthPx, 14, 'Hero (48px tall) gets full 14px wading depth');
    assert.strictEqual(createdImages.length, 2, '120 frames of wading MUST recycle the 2 pooled AOI sprites with ZERO leaks!');
    assert.ok(createdImages[0].depth > hero.depth && createdImages[0].depth < hero.depth + 0.001, 'Crown overlay must sort at entity.depth + 0.0001');

    // Critter clamp (`16px` tall critter in `14px` grass MUST clamp to `floor(16 * 0.48) = 7px` so it never drowns completely!)
    nowClock += 16;
    const critter = { x: 3 * 32 + 16, y: 3 * 32 + 24, width: 14, height: 16, setDepth(d) { this.depth = d; } };
    runtime.updateEntity(critter, { spriteWidth: 14, spriteHeight: 16 });
    assert.strictEqual(critter.inHighGrass, true);
    assert.strictEqual(critter.highGrassDepthPx, 7, '16px tall critter must clamp wading depth to <= 48% (7px)');

    // Airborne Ledge-Hop (`arcOffsetY = -12`) MUST suppress grass wading mid-jump (`RT-13`) while keeping critter's crown intact!
    nowClock += 16;
    runtime.updateEntity(hero, { spriteWidth: 32, spriteHeight: 48, arcOffsetY: -12 });
    assert.strictEqual(hero.inHighGrass, false, 'Airborne jumping entity (arcOffsetY < -2) must suppress grass wading!');
    assert.strictEqual(createdImages[0].visible === false && createdImages[1].visible === false, true, 'Hero pooled blade overlays must hide during airborne jump');
    assert.strictEqual(createdImages[2].visible, true, 'Critter pooled blade overlay must NOT be wiped by hero jumping or staggered frame updates!');

    // Critter stepping off grass hides critter's slot cleanly
    critter.x = 16;
    critter.y = 16;
    runtime.updateEntity(critter, { spriteWidth: 14, spriteHeight: 16 });
    assert.strictEqual(createdImages.every(im => im.visible === false), true, 'All pooled overlays hidden once both entities leave grass');

    // Test `'crop'` mode frame-trim safety & automatic `setCrop()` reset on exit
    let cropArgs = null;
    const cropSprite = {
        x: 3 * 32 + 16,
        y: 3 * 32 + 24,
        width: 32,
        height: 32,
        frame: { cutWidth: 28, cutHeight: 30 },
        setDepth(d) { this.depth = d; },
        setCrop(...args) { cropArgs = args; }
    };
    nowClock += 16;
    runtime.updateEntity(cropSprite, { wadeStyle: 'crop', spriteHeight: 32 });
    assert.deepStrictEqual(cropArgs, [0, 0, 28, 16], 'Crop mode must respect trimmed frame dimensions (30 - 14 = 16)');

    // Step off grass onto bare ground (0, 0) -> `setCrop()` with 0 args MUST restore full sprite!
    nowClock += 16;
    cropSprite.x = 16;
    cropSprite.y = 16;
    runtime.updateEntity(cropSprite, { wadeStyle: 'crop', spriteHeight: 32 });
    assert.strictEqual(cropSprite.inHighGrass, false);
    assert.deepStrictEqual(cropArgs, [], 'Stepping out of grass must reset setCrop() cleanly');

    runtime.highGrassOverlay.destroy();
    assert.strictEqual(runtime.highGrassOverlay.pool.length, 0, 'destroy() must release pooled sprites');
});

runTest('8.3 Multi-entity scene WITHOUT scene.time preserves concurrent wading slots & Mode A cutout stamps real 16x16 tileset frames without bleeding adjacent stone tiles', () => {
    resetCleanProject(8, 8, 32);
    // Tile (0, 0) = Transparent-canopy Mode A cutout grass; Tile (1, 0) = Opaque non-grass Stone Road
    const ts = makeTilesetWithMargin('ts_cut_phaser', 'CutoutFlora', 2, 1, 32, 0, 0, (ctx, c, _r, ox, oy, s) => {
        if (c === 0) {
            ctx.fillStyle = '#27ae60';
            ctx.fillRect(ox, oy + 16, s, 16);
        } else {
            ctx.fillStyle = '#7f8c8d';
            ctx.fillRect(ox, oy, s, s);
        }
    });
    ts.tileProperties['0_0'] = { name: 'Cutout Reed', isBush: true, bushDepthPx: 14, passable: 'passable', custom: {} };
    ts.tileProperties['tile_0_0'] = ts.tileProperties['0_0'];
    ts.tileProperties['1_0'] = { name: 'Stone Road', isBush: false, passable: 'passable', custom: {} };
    ts.tileProperties['tile_1_0'] = ts.tileProperties['1_0'];
    state.tilesets.push(ts);

    // Cell (2, 2) = Mode A Cutout Grass (`subX = 4..5, subY = 4..5`); Cell (3, 2) = Stone Road (`subX = 6..7, subY = 4..5`); Cell (2, 4) = Mode A Cutout Grass
    state.mapLayers[0].data[2][2] = { tilesetId: ts.id, tx: 0, ty: 0 };
    state.mapLayers[0].data[2][3] = { tilesetId: ts.id, tx: 1, ty: 0 };
    state.mapLayers[0].data[4][2] = { tilesetId: ts.id, tx: 0, ty: 0 };

    downloads.length = 0;
    exportImport.exportTiledTMJ('phaser_cutout_multi.tmj');
    const tmjData = JSON.parse(downloads[0].content);

    const addedFrames = {};
    const createdImages = [];
    // Deliberately omit `scene.time` to verify multi-entity WeakMap pool works in headless/custom-clock scenes!
    const headlessScene = {
        cache: { tilemap: { get: () => ({ data: tmjData }) } },
        textures: {
            _set: new Set(['CutoutFlora']),
            exists(k) { return this._set.has(k); },
            createCanvas(k, w, h) {
                this._set.add(k);
                const c = createCanvas(w, h);
                return { context: c.getContext('2d'), refresh: () => {} };
            },
            get(k) {
                if (k === 'CutoutFlora') {
                    return {
                        key: 'CutoutFlora',
                        frames: addedFrames,
                        has(fName) { return Boolean(addedFrames[fName]); },
                        add(fName, _srcIdx, sx, sy, sw, sh) {
                            addedFrames[fName] = { sx, sy, sw, sh };
                        }
                    };
                }
                return { key: '__MISSING' };
            }
        },
        add: {
            image(x, y, key) {
                const img = {
                    x, y, key, frameName: null, visible: true, depth: 0, scaleX: 1, scaleY: 1, tint: 0xffffff,
                    setOrigin() { return this; },
                    setVisible(v) { this.visible = v; return this; },
                    setPosition(nx, ny) { this.x = nx; this.y = ny; return this; },
                    setScale(sx, sy) { this.scaleX = sx; this.scaleY = sy; return this; },
                    setDepth(d) { this.depth = d; return this; },
                    setTint(t) { this.tint = t; return this; },
                    clearTint() { this.tint = 0xffffff; return this; },
                    setTexture(tk, fn) { this.key = tk; this.frameName = fn || null; return this; },
                    destroy() { this.destroyed = true; }
                };
                createdImages.push(img);
                return img;
            }
        }
    };

    const runtime = TileWeaverPhaser.createCliffCollider(headlessScene, tmjData, null, { wadeStyle: 'crown' });

    // Place Hero near right border of grass cell (2, 2) (`x = 92`, so `x - 7 = 85 -> subX = 5` grass, `x + 7 = 99 -> subX = 6` STONE ROAD!)
    const hero = { x: 92, y: 2 * 32 + 28, width: 32, height: 48, setDepth(d) { this.depth = d; } };
    // Place NPC simultaneously in grass cell (2, 4) (`x = 80 -> x - 7 = 73 (subX=4), x + 7 = 87 (subX=5)`)
    const npc = { x: 80, y: 4 * 32 + 28, width: 32, height: 48, setDepth(d) { this.depth = d; } };

    runtime.updateEntity(hero, { spriteWidth: 32, spriteHeight: 48 });
    runtime.updateEntity(npc, { spriteWidth: 32, spriteHeight: 48 });

    // Hero straddles grass `subX=5` and stone road `subX=6`: ONLY `subX=5` (1 cutout slot!) must be stamped—ZERO stone road bleed!
    // NPC spans grass `subX=4` and `subX=5`: 2 distinct cutout slots stamped!
    const visibleSprites = createdImages.filter(im => im.visible);
    assert.strictEqual(visibleSprites.length, 3, 'Hero (1 grass sub-cell, ignoring adjacent stone road!) + NPC (2 grass sub-cells) = 3 active sprites without wiping each other!');
    for (const spr of visibleSprites) {
        assert.strictEqual(spr.key, 'CutoutFlora', 'Mode A cutout wading must bind actual Phaser tileset texture');
        assert.ok(String(spr.frameName).startsWith('__tw_hg16_'), `Expected Mode A 16x16 sub-tile frame, got ${spr.frameName}`);
        // Tile (0,0) occupies x=0..31; Tile (1,0) stone road occupies x=32..63 -> frame srcX MUST NEVER be >= 32!
        const frameMeta = addedFrames[spr.frameName];
        assert.ok(frameMeta && frameMeta.sx < 32, `Foreground cutout frame must NEVER sample stone road tile at sx >= 32 (got sx=${frameMeta && frameMeta.sx})!`);
    }
});

runTest('8.4 Phaser entity mid-grass despawn auto-reclamation, unexpanded 32px Dual-Grid Mode A cutout frames & Mode B biome palette tinting', () => {
    resetCleanProject(6, 6, 32);
    // Build a 6x3 Mode A transparent-canopy Dual-Grid sheet (`margin=2, spacing=4`) + an Autumn Golden Wheat tile at row 3 (`#d4a017`)
    const ts = makeTilesetWithMargin('ts_dg_phaser', 'SavannaSheet', 6, 4, 32, 2, 4, (ctx, c, r, ox, oy, s) => {
        if (r < 3) {
            const key = constants.DUALGRID_6X3_MATRIX[r][c];
            if (key && key !== 'grid_0') {
                // Transparent upper canopy (`y=0..15`), emerald blades in lower half (`y=16..31`)
                ctx.fillStyle = '#2ecc71';
                ctx.fillRect(ox + 2, oy + 16, s - 4, 16);
            } else {
                // Opaque dirt base `grid_0`
                ctx.fillStyle = '#784212';
                ctx.fillRect(ox, oy, s, s);
            }
        } else if (c === 0 && r === 3) {
            // 100% opaque Mode B Autumn Golden Wheat tile (`R=212, G=160, B=23` -> red-dominant golden tint, NOT neon green!)
            ctx.fillStyle = '#d4a017';
            ctx.fillRect(ox, oy, s, s);
        }
    });
    ts.tileProperties['0_3'] = { name: 'Golden Wheat', isBush: true, bushDepthPx: 13, passable: 'passable', custom: {} };
    ts.tileProperties['tile_0_3'] = ts.tileProperties['0_3'];
    state.tilesets.push(ts);

    const mapping = {};
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 6; c++) {
            const key = constants.DUALGRID_6X3_MATRIX[r][c];
            if (key) mapping[key] = { tx: c, ty: r };
        }
    }
    state.autotiles.push({
        id: 'at_dg_cut',
        name: 'Cutout DG',
        mode: 'dualgrid',
        tilesetId: ts.id,
        mat1Name: 'Base Dirt',
        mat2Name: 'Cutout Grass',
        mapping
    });
    swatches.syncMaterialsFromAutotiles();
    const grassMat = state.materials.find(m => m.name === 'Cutout Grass');
    grassMat.isBush = true;
    grassMat.bushDepthPx = 14;
    swatches.syncMaterialAnchorTileAiProperty(grassMat);

    const ground = state.mapLayers[0];
    ground.name = 'Ground';
    ground.isDualGrid = true;
    ground.terrainVertices[2][2] = grassMat.vertexVal;
    for (let r = 1; r <= 2; r++) {
        for (let c = 1; c <= 2; c++) {
            ground.data[r][c] = autotile.getDualGridTileForCell(0, c, r, 'at_dg_cut');
        }
    }
    // Separate static layer with 100% opaque Golden Wheat at (4, 4)
    state.mapLayers[1].name = 'WheatLayer';
    state.mapLayers[1].data[4][4] = { tilesetId: ts.id, tx: 0, ty: 3 };

    downloads.length = 0;
    exportImport.exportTiledTMJ('phaser_unexpanded_dg.tmj'); // Standard 32px UNEXPANDED .tmj!
    const tmj32 = JSON.parse(downloads[0].content);

    let nowClock = 200;
    const textureFrames = new Map();
    const canvasTextures = new Map();
    const createdSprites = [];

    const makeTexMock = (key, srcCanvas) => {
        const frames = {};
        textureFrames.set(key, frames);
        return {
            key,
            frames,
            getSourceImage() { return srcCanvas; },
            has(f) { return Boolean(frames[f]); },
            add(f, _idx, sx, sy, sw, sh) { frames[f] = { sx, sy, sw, sh }; }
        };
    };
    const baseTexMock = makeTexMock('SavannaSheet', ts.image);

    const mockPhaserScene = {
        time: { get now() { return nowClock; } },
        cache: { tilemap: { get: () => ({ data: tmj32 }) } },
        textures: {
            exists(k) { return k === 'SavannaSheet' || canvasTextures.has(k); },
            get(k) {
                if (k === 'SavannaSheet') return baseTexMock;
                if (canvasTextures.has(k)) return canvasTextures.get(k);
                return { key: '__MISSING' };
            },
            createCanvas(k, w, h) {
                const c = createCanvas(w, h);
                const tMock = Object.assign(makeTexMock(k, c), {
                    context: c.getContext('2d'),
                    refresh: () => {}
                });
                canvasTextures.set(k, tMock);
                return tMock;
            }
        },
        make: {
            tilemap(cfg) {
                return {
                    width: cfg.width,
                    height: cfg.height,
                    addTilesetImage(name, key, tw, th, m, sp, gid) { return { name, key, tileWidth: tw, tileHeight: th, firstgid: gid }; },
                    createLayer(_idx, _ts) {
                        return { setDepth() {}, setScale() {}, getTileAt() { return null; } };
                    }
                };
            }
        },
        add: {
            image(x, y, key) {
                const img = {
                    x, y, key, frameName: null, visible: true, depth: 0, scaleX: 1, scaleY: 1, tint: 0xffffff,
                    setOrigin() { return this; },
                    setVisible(v) { this.visible = v; return this; },
                    setPosition(nx, ny) { this.x = nx; this.y = ny; return this; },
                    setScale(sx, sy) { this.scaleX = sx; this.scaleY = sy; return this; },
                    setDepth(d) { this.depth = d; return this; },
                    setTint(t) { this.tint = t; return this; },
                    clearTint() { this.tint = 0xffffff; return this; },
                    setTexture(tk, fn) { this.key = tk; this.frameName = fn || null; return this; },
                    destroy() { this.destroyed = true; }
                };
                createdSprites.push(img);
                return img;
            }
        }
    };

    const mapMock = {
        key: 'map32',
        width: tmj32.width,
        height: tmj32.height,
        tileWidth: 32,
        tileHeight: 32,
        createLayer() { return { setDepth() {} }; }
    };

    // 1. Mount Dual-Grid layer via `createDualGridLayer` on unexpanded 32px `.tmj`, then `createCliffCollider` (NO explicit `grassTint`!)
    TileWeaverPhaser.createDualGridLayer(mockPhaserScene, mapMock, 'Ground', [{
        name: 'SavannaSheet',
        firstgid: tmj32.tilesets[0].firstgid,
        tileWidth: 32,
        tileHeight: 32,
        margin: 2,
        spacing: 4,
        columns: 6,
        rows: 4,
        total: 24,
        image: ts.image
    }], { depth: 0, elevationDepthStep: 100 });

    const runtime = TileWeaverPhaser.createCliffCollider(mockPhaserScene, tmj32, null, { maxGrassPoolSize: 8 });

    // Step onto Mode A Dual-Grid transition sub-cell `(subX=3, subY=3)` (BR quadrant of cell `(1, 1)` touching vertex `(2, 2)`)
    const dgHero = { x: 3 * 16 + 8, y: 3 * 16 + 14, width: 16, height: 32, setDepth(d) { this.depth = d; } };
    runtime.updateEntity(dgHero, { spriteWidth: 16, spriteHeight: 32 });
    assert.strictEqual(dgHero.inHighGrass, true);
    const activeDgSprites = createdSprites.filter(s => s.visible);
    assert.strictEqual(activeDgSprites.length, 1);
    assert.strictEqual(activeDgSprites[0].key, 'SavannaSheet__tw_clean16', 'Unexpanded 32px Dual-Grid Mode A cutout MUST resolve exact 16x16 frame from gutterless expanded sub-layer!');

    // 2. Step onto Mode B 100% opaque Golden Wheat at `(4, 4)` -> crown MUST auto-sample golden wheat tint (`R > G > B`), NOT neon green `0x2ecc71`!
    dgHero.x = 4 * 32 + 16;
    dgHero.y = 4 * 32 + 26;
    nowClock += 16;
    runtime.updateEntity(dgHero, { spriteWidth: 16, spriteHeight: 32 });
    const wheatSpr = createdSprites.find(s => s.visible);
    assert.ok(wheatSpr, 'Golden Wheat Mode B crown sprite must be visible');
    const tintR = (wheatSpr.tint >>> 16) & 0xFF;
    const tintG = (wheatSpr.tint >>> 8) & 0xFF;
    const tintB = wheatSpr.tint & 0xFF;
    assert.ok(tintR > tintG && tintG > tintB && wheatSpr.tint !== 0x2ecc71,
        `Mode B crown MUST read-only sample Golden Wheat biome tint (expected R>G>B, got 0x${wheatSpr.tint.toString(16)})!`);

    // 3. Entity Despawn While Inside High Grass: spawn an NPC with `.once('destroy')` AND an NPC that simply sets `active = false`,
    //    despawn BOTH mid-wade WITHOUT calling `updateEntity(npc)` outside grass -> slots MUST auto-reclaim with 0 orphaned visible sprites!
    const destroyListeners = [];
    const npcEvented = {
        x: 4 * 32 + 16, y: 4 * 32 + 24, width: 32, height: 48, active: true,
        setDepth(d) { this.depth = d; },
        once(ev, cb) { if (ev === 'destroy') destroyListeners.push(cb); },
        destroy() { this.active = false; this.destroyed = true; destroyListeners.forEach(fn => fn()); }
    };
    const npcPlain = {
        x: 4 * 32 + 16, y: 4 * 32 + 24, width: 32, height: 48, active: true,
        setDepth(d) { this.depth = d; }
    };
    runtime.updateEntity(npcEvented, { spriteWidth: 32, spriteHeight: 48 });
    runtime.updateEntity(npcPlain, { spriteWidth: 32, spriteHeight: 48 });
    assert.strictEqual(createdSprites.filter(s => s.visible).length, 5, 'dgHero(1) + npcEvented(2) + npcPlain(2) = 5 active sprites');

    // Destroy `npcEvented` via Phaser EventEmitter -> immediate slot release!
    npcEvented.destroy();
    assert.strictEqual(createdSprites.filter(s => s.visible).length, 3, 'npcEvented.destroy() MUST immediately hide & release its 2 pooled grass sprites!');

    // Despawn `npcPlain` by setting `npcPlain.active = false` (never calling updateEntity(npcPlain) again!) -> next clock tick sweeps it!
    npcPlain.active = false;
    nowClock += 16;
    runtime.updateEntity(dgHero, { spriteWidth: 16, spriteHeight: 32 });
    assert.strictEqual(createdSprites.filter(s => s.visible).length, 1, 'Frame sweep MUST reclaim slots from inactive/despawned entities with 0 orphaned blade sprites!');
});

(async () => {
    console.log('\n--- Group 9: Full Async Export -> importMapJSON Lossless Round-Trip ---');
    try {
        // Build a rich project exercising all 4 High Grass authoring targets simultaneously:
        //  1) Grid Tile (`isBush: true, bushDepthPx: 13`)
        //  2) Dual-Grid Material Swatch (`isBush: true, bushDepthPx: 15`)
        //  3) Collection Prop Template (`isBush: true, bushDepthPx: 22`)
        //  4) Placed Scene Object (`custom.isBush: true, custom.bushDepthPx: 19`)
        const setupRichHighGrassProject = () => {
            resetCleanProject(8, 8, 32);
            const tsGrid = makeTilesetWithMargin('ts_rt_grid', 'MeadowGrid', 6, 4, 32);
            tsGrid.tileProperties['5_3'] = { name: 'Standalone Fern', isBush: true, bushDepthPx: 13, passable: 'passable', custom: {} };
            tsGrid.tileProperties['tile_5_3'] = tsGrid.tileProperties['5_3'];
            state.tilesets.push(tsGrid);

            const mapping = {};
            for (let r = 0; r < 3; r++) {
                for (let c = 0; c < 6; c++) {
                    const key = constants.DUALGRID_6X3_MATRIX[r][c];
                    if (key) mapping[key] = { tx: c, ty: r };
                }
            }
            state.autotiles.push({
                id: 'at_rt_grass',
                name: 'Savanna DG',
                mode: 'dualgrid',
                tilesetId: tsGrid.id,
                mat1Name: 'Dirt',
                mat2Name: 'Savanna Grass',
                mapping
            });
            swatches.syncMaterialsFromAutotiles();
            const savannaMat = state.materials.find(m => m.name === 'Savanna Grass');
            savannaMat.isBush = true;
            savannaMat.bushDepthPx = 15;
            swatches.syncMaterialAnchorTileAiProperty(savannaMat);

            const ground = state.mapLayers[0];
            ground.isDualGrid = true;
            ground.data[1][5] = { tilesetId: tsGrid.id, tx: 5, ty: 3 };
            ground.terrainVertices[3][3] = savannaMat.vertexVal;
            for (let r = 2; r <= 3; r++) {
                for (let c = 2; c <= 3; c++) {
                    ground.data[r][c] = autotile.getDualGridTileForCell(0, c, r, 'at_rt_grass');
                }
            }

            const tsColl = window.TileWeaver.stateModule.createNewCollectionTileset('FloraCollection');
            const reedCanvas = createCanvas(32, 64);
            reedCanvas.naturalWidth = 32;
            reedCanvas.naturalHeight = 64;
            const reedUrl = reedCanvas.toDataURL('image/png');
            dataUrlCanvasRegistry.set(reedUrl, reedCanvas);
            const reedImg = window.TileWeaver.stateModule.addCollectionImage(tsColl, ' Papyrus', 'papyrus.png', reedCanvas, reedUrl, 'bottom-center');
            reedImg.isBush = true;
            reedImg.bushDepthPx = 22;
            state.tilesets.push(tsColl);

            const objLayer = window.TileWeaver.stateModule.createNewLayerObject('FloraObjects', 'objectgroup');
            objLayer.objects.push({
                id: 101,
                name: 'Heroic Bush',
                type: '',
                gid: (tsColl.firstgid || 100) + reedImg.tileId,
                tilesetId: tsColl.id,
                imageId: reedImg.id,
                x: 160,
                y: 192,
                width: 32,
                height: 64,
                rotation: 0,
                visible: true,
                alignment: 'bottom-center',
                custom: { isBush: true, bushDepthPx: 19 },
                properties: [
                    { name: 'isBush', type: 'bool', value: true },
                    { name: 'bushDepthPx', type: 'int', value: 19 }
                ]
            });
            state.mapLayers.push(objLayer);
        };

        // 9.1 Native JSON round-trip
        setupRichHighGrassProject();
        downloads.length = 0;
        exportImport.exportNativeJSON('rt_native.json');
        const nativePayload = downloads[0].content;
        resetCleanProject(4, 4, 32);
        await exportImport.importMapJSON(nativePayload);

        const natGridTs = state.tilesets.find(t => !t.isCollection);
        assert.strictEqual(natGridTs.tileProperties['5_3'].isBush, true, 'Native import must restore Grid Tile isBush');
        assert.strictEqual(natGridTs.tileProperties['5_3'].bushDepthPx, 13, 'Native import must restore Grid Tile bushDepthPx');
        const natSavanna = state.materials.find(m => m.name === 'Savanna Grass');
        assert.strictEqual(natSavanna.isBush, true, 'Native import must restore Material Swatch isBush');
        assert.strictEqual(natSavanna.bushDepthPx, 15, 'Native import must restore Material Swatch bushDepthPx');
        const natCollTs = state.tilesets.find(t => t.isCollection);
        assert.strictEqual(natCollTs.images[0].isBush, true, 'Native import must restore Collection Template isBush');
        assert.strictEqual(natCollTs.images[0].bushDepthPx, 22, 'Native import must restore Collection Template bushDepthPx');
        const natObjLayer = state.mapLayers.find(l => l.type === 'objectgroup');
        assert.strictEqual(natObjLayer.objects[0].custom.isBush, true, 'Native import must restore Placed Object custom.isBush');
        assert.strictEqual(natObjLayer.objects[0].custom.bushDepthPx, 19, 'Native import must restore Placed Object custom.bushDepthPx');
        passed++;
        console.log('  ✅ PASS: 9.1 exportNativeJSON -> importMapJSON restores Grid Tile, Material, Collection Template & Placed Object High Grass');

        // 9.2 Standard Tiled .tmj round-trip
        setupRichHighGrassProject();
        downloads.length = 0;
        exportImport.exportTiledTMJ('rt_standard.tmj');
        const tmjPayload = downloads[0].content;
        resetCleanProject(4, 4, 32);
        await exportImport.importMapJSON(tmjPayload);

        const tmjGridTs = state.tilesets.find(t => !t.isCollection);
        assert.strictEqual(tmjGridTs.tileProperties['5_3'].isBush, true, 'Tiled TMJ import must restore Grid Tile isBush');
        assert.strictEqual(tmjGridTs.tileProperties['5_3'].bushDepthPx, 13, 'Tiled TMJ import must restore Grid Tile bushDepthPx');
        const tmjSavanna = state.materials.find(m => m.name === 'Savanna Grass');
        assert.strictEqual(tmjSavanna.isBush, true, 'Tiled TMJ import must restore Material Swatch isBush');
        assert.strictEqual(tmjSavanna.bushDepthPx, 15, 'Tiled TMJ import must restore Material Swatch bushDepthPx');
        const tmjCollTs = state.tilesets.find(t => t.isCollection);
        assert.strictEqual(tmjCollTs.images[0].isBush, true, 'Tiled TMJ import must restore Collection Template isBush');
        assert.strictEqual(tmjCollTs.images[0].bushDepthPx, 22, 'Tiled TMJ import must restore Collection Template bushDepthPx');
        const tmjObjLayer = state.mapLayers.find(l => l.type === 'objectgroup');
        assert.strictEqual(tmjObjLayer.objects[0].custom.isBush, true, 'Tiled TMJ import must restore Placed Object custom.isBush');
        assert.strictEqual(tmjObjLayer.objects[0].custom.bushDepthPx, 19, 'Tiled TMJ import must restore Placed Object custom.bushDepthPx');
        // Verify `bottom-center` Placed Bush at `x = 160, width = 32` (`[144 .. 176]` -> `subX = 9, 10`) stays centered after TMJ import (zero +16px east shift!)
        const tmjRecompiledHg = hge.compileMapHighGrass16();
        assert.ok(tmjRecompiledHg.data[11 * tmjRecompiledHg.width + 9] !== 0, 'bottom-center Placed Bush left half (subX=9) MUST compile High Grass after TMJ import!');
        assert.strictEqual(tmjRecompiledHg.data[11 * tmjRecompiledHg.width + 11], 0, 'bottom-center Placed Bush MUST NOT shift +16px east onto subX=11 after TMJ import!');
        passed++;
        console.log('  ✅ PASS: 9.2 exportTiledTMJ -> importMapJSON restores Grid Tile, Material, Collection Template & Placed Object High Grass');

        // 9.3 Pre-Expanded 16px .json round-trip
        setupRichHighGrassProject();
        downloads.length = 0;
        exportImport.exportPreExpandedTMJ('rt_pre16.json');
        const pre16Payload = downloads[0].content;
        resetCleanProject(4, 4, 32);
        await exportImport.importMapJSON(pre16Payload);

        const preGridTs = state.tilesets.find(t => !t.isCollection);
        assert.strictEqual(preGridTs.tileProperties['5_3'].isBush, true, 'Pre-Expanded 16px import must restore Grid Tile isBush');
        assert.strictEqual(preGridTs.tileProperties['5_3'].bushDepthPx, 13, 'Pre-Expanded 16px import must restore Grid Tile bushDepthPx');
        const preSavanna = state.materials.find(m => m.name === 'Savanna Grass');
        assert.strictEqual(preSavanna.isBush, true, 'Pre-Expanded 16px import must restore Material Swatch isBush');
        assert.strictEqual(preSavanna.bushDepthPx, 15, 'Pre-Expanded 16px import must restore Material Swatch bushDepthPx');
        const preCollTs = state.tilesets.find(t => t.isCollection);
        assert.strictEqual(preCollTs.images[0].isBush, true, 'Pre-Expanded 16px import must restore Collection Template isBush');
        assert.strictEqual(preCollTs.images[0].bushDepthPx, 22, 'Pre-Expanded 16px import must restore Collection Template bushDepthPx');
        const preObjLayer = state.mapLayers.find(l => l.type === 'objectgroup');
        assert.strictEqual(preObjLayer.objects[0].custom.isBush, true, 'Pre-Expanded 16px import must restore Placed Object custom.isBush');
        assert.strictEqual(preObjLayer.objects[0].custom.bushDepthPx, 19, 'Pre-Expanded 16px import must restore Placed Object custom.bushDepthPx');
        passed++;
        console.log('  ✅ PASS: 9.3 exportPreExpandedTMJ -> importMapJSON restores Grid Tile, Material, Collection Template & Placed Object High Grass');

        // 9.4 Real Sample Asset `assets/tall_grass_overlay_6x3.png` + Auto 15-Tile Overlay Preset E2E Test
        const { createTallGrassOverlay6x3Canvas, verifyTallGrassOverlay6x3Canvas } = require('./generate_tall_grass_6x3_tileset.js');
        const tgCanvas = createTallGrassOverlay6x3Canvas();
        tgCanvas.naturalWidth = tgCanvas.width;
        tgCanvas.naturalHeight = tgCanvas.height;
        verifyTallGrassOverlay6x3Canvas(tgCanvas);

        resetCleanProject(6, 6, 32);
        state.tilesets.push({
            id: 'ts_tg_6x3',
            name: 'Tall Grass 6x3 Overlay',
            filename: 'tall_grass_overlay_6x3.png',
            image: tgCanvas,
            width: 192,
            height: 96,
            tilewidth: 32,
            tileheight: 32,
            columns: 6,
            tilecount: 18,
            margin: 0,
            spacing: 0,
            tileProperties: {}
        });
        state.activeTilesetIndex = 0;

        const dgMat = window.TileWeaver.constants.DUALGRID_6X3_MATRIX;
        const tgMapping = {};
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 6; c++) {
                const k = dgMat[r][c];
                if (k) tgMapping[k] = [{ tx: c, ty: r, rate: 100, weight: 100, isBase: k === 'grid_0' || k === 'grid_15' }];
            }
        }
        state.autotiles.push({
            id: 'at_tg_6x3',
            name: 'Short Turf ↔ Tall Grass',
            mode: 'overlay_dualgrid',
            isOverlayMode: true,
            tilesetId: 'ts_tg_6x3',
            mat1Name: 'Short Turf',
            mat2Name: 'Tall Grass',
            mapping: tgMapping
        });
        state.activeAutotileId = 'at_tg_6x3';
        window.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
        const tgMat = state.materials.find(m => m.name === 'Tall Grass');
        tgMat.isBush = true;
        tgMat.bushDepthPx = 14;
        state.structureRevision++;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        assert.strictEqual(
            hge.classifyAutotileCanopyCutout(state.autotiles[0], false, new Map([['ts_tg_6x3', state.tilesets[0]]]), 32),
            true,
            'tall_grass_overlay_6x3.png MUST classify as Mode A (Transparent Canopy Cutout)'
        );

        // Paint a 3x3 patch of Tall Grass (`vertexVal = 1` across `1..4 x 1..4`)
        state.mapLayers[0].isDualGrid = true;
        for (let vy = 1; vy <= 4; vy++) {
            for (let vx = 1; vx <= 4; vx++) {
                state.mapLayers[0].terrainVertices[vy][vx] = tgMat.vertexVal;
            }
        }
        for (let r = 0; r < 6; r++) {
            for (let c = 0; c < 6; c++) {
                state.mapLayers[0].data[r][c] = window.TileWeaver.autotile.getDualGridTileForCell(0, c, r, 'at_tg_6x3');
            }
        }

        // Interior cell `(2, 2)` (`bitmask === 15`) MUST keep `grid_0` `(1, 1)` as base + `grid_15` `(5, 0)` in `overlays[]`!
        const interiorTgCell = state.mapLayers[0].data[2][2];
        assert.strictEqual(interiorTgCell.tx, 1, 'Interior Mode A overlay_dualgrid cell must keep grid_0 tx=1 underneath');
        assert.strictEqual(interiorTgCell.ty, 1, 'Interior Mode A overlay_dualgrid cell must keep grid_0 ty=1 underneath');
        assert.ok(Array.isArray(interiorTgCell.overlays) && interiorTgCell.overlays.length === 1, 'Interior Mode A cell must carry grid_15 overlay');
        assert.strictEqual(interiorTgCell.overlays[0].tx, 5, 'Interior Mode A overlay must be grid_15 tx=5');
        assert.strictEqual(interiorTgCell.overlays[0].ty, 0, 'Interior Mode A overlay must be grid_15 ty=0');
        passed++;
        console.log('  ✅ PASS: 9.4 Real tall_grass_overlay_6x3.png maps 1:1 with Auto 15-Tile Overlay Preset, composites grid_15 over grid_0 & classifies Mode A');

        // =========================================================================
        // GROUP 10: Option #2 `depthScale` (1 | 2 | 4 -> 0..252px) & 3-File `resolveFoliageCoverAt` Parity
        // =========================================================================
        console.log('\n--- Group 10: Option #2 depthScale (0..252px) & 3-File resolveFoliageCoverAt Parity ---');

        // 10.1 Verify 2-arg vs 3-arg clampBushDepthPx, depthScale 1|2|4 RLE header & standalone ES-Module fallback parity
        assert.strictEqual(hge.clampBushDepthPx(999, 32), 63, '2-arg clampBushDepthPx keeps 63 ceiling');
        assert.strictEqual(hge.clampBushDepthPx(96, 32, 112), 96, '3-arg clampBushDepthPx unlocks 96px on 112px canopy');
        assert.strictEqual(hge.clampBushDepthPx(999, 32, 300), 252, '3-arg clampBushDepthPx caps at 252px (63 * 4)');

        // Load TileWeaverPhaser WITH `require` disabled so its embedded standalone `_TW_HIGH_GRASS` fallback executes directly!
        const standalonePhaserMod = { exports: {} };
        new Function('module', 'exports', 'require', phaserCjs)(standalonePhaserMod, standalonePhaserMod.exports, undefined);
        const StandalonePhaser = standalonePhaserMod.exports.TileWeaverPhaser;

        for (const [targetDepth, expectedScale] of [[40, 1], [96, 2], [220, 4]]) {
            resetCleanProject(8, 8, 32);
            const mat = {
                id: 'mat_tall_clump',
                name: 'Tall Highland Grass',
                vertexVal: 1,
                isBush: true,
                bushDepthPx: targetDepth,
                canopyHeightPx: Math.max(112, targetDepth),
                scatterClumps: [{ kind: 'strip', tilesetId: 'ts_1', sx: 0, sy: 0, sw: 64, sh: Math.max(112, targetDepth), width: 64, height: Math.max(112, targetDepth), weight: 100 }]
            };
            state.materials = [
                { id: 'mat_base', name: 'Dirt', vertexVal: 0, isBush: false },
                mat
            ];
            state.mapLayers[0].isDualGrid = true;
            for (let vy = 3; vy <= 5; vy++) {
                for (let vx = 3; vx <= 5; vx++) {
                    state.mapLayers[0].terrainVertices[vy][vx] = 1;
                }
            }
            state.highGrassRevision++;
            const compiled = hge.compileMapHighGrass16();
            assert.strictEqual(compiled.depthScale, expectedScale, `Depth ${targetDepth}px must select depthScale=${expectedScale}`);
            const rle = hge.encodeHighGrass16RLE(compiled);
            if (expectedScale === 1) {
                assert.strictEqual(rle.depthScale, undefined, 'depthScale=1 omits header field for 100% Phase 1 byte parity');
            } else {
                assert.strictEqual(rle.depthScale, expectedScale, `RLE header must carry depthScale=${expectedScale}`);
            }

            const decEditor = hge.decodeHighGrass16RLE(rle);
            const decNode = TileWeaverHighGrass.decodeHighGrass16(rle);
            const decStandalone = StandalonePhaser.decodeHighGrass(rle);
            assert.strictEqual(decEditor.depthScale, expectedScale);
            assert.strictEqual(decNode.depthScale, expectedScale);
            assert.strictEqual(decStandalone.depthScale, expectedScale);

            // Evaluate 160px TastyTails character foliage cover across ALL THREE decoders (exact 1:1 parity, `RT2-10`)
            const c1 = hge.resolveFoliageCoverAt(decEditor, 4 * 32, 4 * 32, { spriteHeight: 160, spriteWidth: 64 });
            const c2 = TileWeaverHighGrass.resolveFoliageCoverAt(decNode, 4 * 32, 4 * 32, { spriteHeight: 160, spriteWidth: 64 });
            const c3 = StandalonePhaser.resolveFoliageCoverAt(decStandalone, 4 * 32, 4 * 32, { spriteHeight: 160, spriteWidth: 64 });
            assert.deepStrictEqual(c2, c1, 'TileWeaverHighGrass.resolveFoliageCoverAt must match highGrassEngine 1:1');
            assert.deepStrictEqual(c3, c1, 'Standalone TileWeaverPhaser.resolveFoliageCoverAt must match highGrassEngine 1:1');
            assert.ok(Math.abs(c1.footDepthPx - targetDepth) <= expectedScale, `Decoded depth (${c1.footDepthPx}) within 1 LSB (${expectedScale}px) of ${targetDepth}`);
        }
        passed++;
        console.log('  ✅ PASS: 10.1 twHighGrass16 depthScale (1 | 2 | 4 -> 0..252px) & 3-file standalone codec parity');

        // 10.2 Behind-curtain stealth cover on bare dirt 16px north of 96px tall grass (`RT2-10`)
        {
            resetCleanProject(10, 10, 32);
            state.materials = [
                { id: 'mat_dirt', name: 'Dirt', vertexVal: 0, isBush: false },
                {
                    id: 'mat_meadow_tall',
                    name: 'Meadow Tall',
                    vertexVal: 1,
                    isBush: true,
                    bushDepthPx: 96,
                    canopyHeightPx: 112,
                    scatterClumps: [{ kind: 'strip', tilesetId: 'ts_1', sx: 0, sy: 0, sw: 64, sh: 112, width: 64, height: 112, weight: 100 }]
                }
            ];
            state.mapLayers[0].isDualGrid = true;
            // Grass occupies sub-rows sy >= 8 (`y >= 128px`, vertices vy = 4..7)
            for (let vy = 4; vy <= 7; vy++) {
                for (let vx = 3; vx <= 7; vx++) {
                    state.mapLayers[0].terrainVertices[vy][vx] = 1;
                }
            }
            state.highGrassRevision++;
            const hg = TileWeaverHighGrass.decodeHighGrass16(hge.encodeHighGrass16RLE(hge.compileMapHighGrass16()));

            // Inside grass (`x = 160, y = 160`): >= 55% cover
            const insideCover = TileWeaverHighGrass.resolveFoliageCoverAt(hg, 160, 160, { spriteHeight: 160, spriteWidth: 64 });
            assert.strictEqual(insideCover.inFootGrass, true);
            assert.ok(insideCover.coverRatio >= 0.58, `160px hero inside 96px grass must get >= 58% cover (got ${insideCover.coverRatio})`);

            // Note: Dual-Grid vertex `vy = 4` spans `sy = 7..8` (`y >= 112px`); `y = 108px` (`sy = 6`) is bare dirt 4px north of the grass edge!
            const behindCurtain = TileWeaverHighGrass.resolveFoliageCoverAt(hg, 160, 108, { spriteHeight: 160, spriteWidth: 64 });
            assert.strictEqual(behindCurtain.inFootGrass, false, 'Feet at y=108 (sy=6) stand on bare dirt north of vy=4 grass (y>=112)');
            assert.ok(behindCurtain.visualCoverPx >= 78 && behindCurtain.coverRatio >= 0.48, `160px hero 4px north on dirt must get south-curtain stealth cover (got ${behindCurtain.visualCoverPx}px / ${behindCurtain.coverRatio})`);

            // Far north on dirt (`y = 16px`): 0% cover
            const farNorth = TileWeaverHighGrass.resolveFoliageCoverAt(hg, 160, 16, { spriteHeight: 160, spriteWidth: 64 });
            assert.strictEqual(farNorth.visualCoverPx, 0);
            assert.strictEqual(farNorth.coverRatio, 0);
        }
        passed++;
        console.log('  ✅ PASS: 10.2 resolveFoliageCoverAt reports >= 50% stealth cover both inside 96px grass and 1 row north on bare dirt (RT2-10)');

        console.log('\n===============================================================');
        console.log(`🎉 ALL ${passed} MODULAR HIGH GRASS & WADING SYSTEM TESTS PASSED!`);
        console.log('===============================================================');
    } catch (err) {
        console.error('  ❌ FAIL: Async Export -> importMapJSON Round-Trip');
        console.error(err);
        process.exit(1);
    }
})();

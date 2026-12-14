/**
 * @fileoverview Comprehensive Adversarial & End-to-End Test Suite for the 6x5 Diorama Cliff System & 2.5D Elevation Engine
 * @subsystem Autotiling, 2.5D Elevation, Canvas Rendering, History, Export/Import, Phaser Runtime & Wizard UI
 *
 * Covers all 14 architectural & red-team invariants:
 *  1. Canonical 6x5 Standing Diorama & Dual-Grid Matrices + Bit-Packed Vertex Codec Boundaries
 *  2. Dual-Grid 16px Centerline Height Extrusion Math (H = 1 -> 0 mid + 1 base, H = 2 -> 1 mid + 1 base, H = 3 -> 2 mid + 1 base)
 *  3. 45° Diagonal Cliff Dual Half-Column Wall Overlays + Concave Inner-Corner Creases (grid_7 / grid_11)
 *  4. Sheer-to-Terrace Mixed Drop (v = [2, 2, 0, 1]) halfCrop ('left' / 'right') Real @napi-rs/canvas Pixel Verification
 *  5. Exact Orthographic Y_world Depth Sort (Multi-Tier Terrace Z=2->Z=1->Z=0 AND Narrow Canyon Z=2->Z=0->Z=1)
 *  6. Elevated Biomes (Dirt on Z=1 Plateau) + 3-Material Ground Sub-Quadrants Coexisting Beneath Cliff Overlays
 *  7. Cliff Sculpt Stroke Z-Lock, Alt+Drag Lower, Flatten, Eyedropper Right-Click, and Terrace vs. Sheer Solvers
 *  8. Layer-0 Stroke Delta Undo/Redo ([P0-4.1] `!0 === true` & non-square `(col, row)` regression guards)
 *  9. Static Hand-Painted Tiles Preserved Beneath Cliff Overhangs & Contact Shadows ([P1-4.4])
 * 10. Non-Destructive Derived Passability (O / X / *) Preserving Manual User Overrides ([P1-4.2])
 * 11. NPC_Alpha Per-Slot aiMaterial Integrity (`grid_15 = 'elevated_terrain'`, `wall_mid_c = 'cliff_wall'`, `wall_base_c = ''`)
 * 12. Tiled .tmj & Pre-Expanded 16px Sub-Layer Compilation + 3x Consecutive Export -> Import Idempotence ([P0-3.1])
 * 13. Map Resize, Layer Clone Isolation, Legacy cliff_vstretch Migration & TileWeaverPhaser Companion Mounting
 * 14. Wizard 6x5 Diorama / Dual-Grid Presets (Transparent Optional Slot Skipping) & 6x5 Aseprite Guide PNG Generator
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createCanvas, Image: NapiImage } = require('@napi-rs/canvas');

console.log('===============================================================');
console.log('🏔️ STARTING 6x5 DIORAMA CLIFF & 2.5D ELEVATION TEST SUITE');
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
                if (next) classes.add(x); else clsDel(x);
                return next;
            },
            contains: (x) => classes.has(x)
        },
        addEventListener: (ev, fn) => {
            listeners[ev] = listeners[ev] || [];
            listeners[ev].push(fn);
        },
        click: () => {
            (listeners.click || []).forEach(fn => fn({ target: el, currentTarget: el, preventDefault: () => {}, stopPropagation: () => {} }));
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
        focus: () => {},
        select: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 384, height: 384 })
    };
    function clsDel(x) { classes.delete(x); }
    return el;
}

['map-canvas', 'tileset-canvas', 'terrain-tileset-canvas', 'terrain-preview-canvas',
 'terrain-canvas-mat1', 'terrain-canvas-mat2', 'terrain-canvas-mat3'].forEach(cid => {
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
    requestAnimationFrame: (cb) => cb()
};
global.requestAnimationFrame = global.window.requestAnimationFrame;

global.document = {
    readyState: 'complete',
    activeElement: { tagName: 'BODY' },
    body: createMockElement('body', 'BODY'),
    getElementById: (id) => {
        if (!domElements.has(id)) {
            domElements.set(id, createMockElement(id, id.includes('canvas') ? 'CANVAS' : 'DIV'));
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

// Native @napi-rs/canvas-backed Image constructor so drawImage() renders real RGBA pixels with zero InvalidArg errors
global.Image = function(w = 256, h = 192) {
    const c = createCanvas(w, h);
    c.naturalWidth = w;
    c.naturalHeight = h;
    let _src = '';
    Object.defineProperty(c, 'src', {
        get() { return _src; },
        set(val) {
            _src = val;
            if (typeof val === 'string' && val.startsWith('data:image/png;base64,')) {
                try {
                    const nImg = new NapiImage();
                    nImg.src = Buffer.from(val.slice('data:image/png;base64,'.length), 'base64');
                    if (nImg.width > 0 && nImg.height > 0) {
                        c.width = nImg.width;
                        c.height = nImg.height;
                        c.naturalWidth = nImg.width;
                        c.naturalHeight = nImg.height;
                        const ctx = c.getContext('2d');
                        ctx.clearRect(0, 0, c.width, c.height);
                        ctx.drawImage(nImg, 0, 0);
                    }
                } catch (_) {}
            }
            if (typeof c.onload === 'function') c.onload();
        }
    });
    return c;
};

// Load TileWeaver modules in exact production dependency order
const moduleFiles = [
    'js/constants.js',
    'js/state.js',
    'js/utils/dom.js',
    'js/utils/toast.js',
    'js/utils/history.js',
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
    'js/ui/viewport.js'
];

for (const relPath of moduleFiles) {
    const absPath = path.join(ROOT_DIR, relPath);
    eval(fs.readFileSync(absPath, 'utf8'));
}

// Intercept file downloads for round-trip serialization assertions
window.TileWeaver.exportImport.downloadFile = (content, filename, mimeType) => {
    downloads.push({ content, filename, mimeType });
};

const constants = window.TileWeaver.constants;
const { state, initMapData } = window.TileWeaver.stateModule;
const history = window.TileWeaver.history;
const cliffElevation = window.TileWeaver.cliffElevation;
const autotile = window.TileWeaver.autotile;
const rendering = window.TileWeaver.rendering;
const exportImport = window.TileWeaver.exportImport;
const tools = window.TileWeaver.tools;
const header = window.TileWeaver.header;
const layerManager = window.TileWeaver.layerManager;
const swatches = window.TileWeaver.terrainSwatches;
const wizard = window.TileWeaver.autotileWizard;
const cliffHud = window.TileWeaver.cliffBrushHud;
const viewport = window.TileWeaver.viewport;

/**
 * Builds a deterministic color-coded 8x6 (256x192 @ 32px) spritesheet canvas:
 * - Rows 0..4, Cols 0..5: 6x5 Standing Diorama Cliff sheet (with distinct left/right half-column colors on `wall_mid_c`
 *   and transparent optional variation slots at `(1,3)`, `(2,3)`, `(3,3)`, `(4,3)` when `leaveOptionalBlank = true`).
 * - Row 5: Ground biome tiles (`(0,5)` Grass `#22c55e`, `(1,5)` Dirt `#d97706`, `(2,5)` Sand `#eab308`, `(3,5)` Bridge `#94a3b8`).
 */
function buildTestSpritesheet(leaveOptionalBlank = false) {
    const sheet = createCanvas(256, 192);
    const ctx = sheet.getContext('2d');
    ctx.clearRect(0, 0, 256, 192);

    const mat = constants.CLIFF_DIORAMA_6X5_MATRIX;
    const optionalKeys = new Set(['var_top_1', 'var_lip_1', 'var_wall_1', 'var_base_1', 'wall_base_c_alt']);

    for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 6; c++) {
            const key = mat[r][c];
            if (!key || key === 'grid_0') continue;
            if (leaveOptionalBlank && optionalKeys.has(key)) continue;

            const ox = c * 32;
            const oy = r * 32;

            if (key === 'wall_mid_c') {
                // Distinct Left (#dc2626 red) vs Right (#2563eb blue) halves to prove halfCrop pixel accuracy!
                ctx.fillStyle = 'rgb(220, 38, 38)';
                ctx.fillRect(ox, oy, 16, 32);
                ctx.fillStyle = 'rgb(37, 99, 235)';
                ctx.fillRect(ox + 16, oy, 16, 32);
            } else if (key === 'wall_base_c') {
                // Semi-transparent base shadow (`alpha ~ 0.5`) so underlying ground pixels shine through!
                ctx.fillStyle = 'rgba(30, 41, 59, 0.5)';
                ctx.fillRect(ox, oy, 32, 20);
            } else if (key === 'wall_mid_in_l') {
                // Inner-crease left (`halfOccupancy: 'right'`, rock ONLY in x = ox + 16 .. ox + 31; x = ox .. ox + 15 transparent!)
                ctx.fillStyle = 'rgb(124, 58, 237)';
                ctx.fillRect(ox + 16, oy, 16, 32);
            } else if (key === 'wall_mid_in_r') {
                // Inner-crease right (`halfOccupancy: 'left'`, rock ONLY in x = ox .. ox + 15; x = ox + 16 .. ox + 31 transparent!)
                ctx.fillStyle = 'rgb(109, 40, 217)';
                ctx.fillRect(ox, oy, 16, 32);
            } else if (key === 'wall_base_in_l') {
                // Inner-crease base left (`halfOccupancy: 'right'`, rock ONLY in x = ox + 16 .. ox + 31; x = ox .. ox + 15 transparent!)
                ctx.fillStyle = 'rgb(13, 148, 136)';
                ctx.fillRect(ox + 16, oy, 16, 32);
            } else if (key === 'wall_base_in_r') {
                // Inner-crease base right (`halfOccupancy: 'left'`, rock ONLY in x = ox .. ox + 15; x = ox + 16 .. ox + 31 transparent!)
                ctx.fillStyle = 'rgb(15, 118, 110)';
                ctx.fillRect(ox, oy, 16, 32);
            } else if (key.endsWith('_l')) {
                ctx.fillStyle = 'rgb(180, 83, 9)';
                ctx.fillRect(ox + 16, oy, 16, 32);
            } else if (key.endsWith('_r')) {
                ctx.fillStyle = 'rgb(146, 64, 14)';
                ctx.fillRect(ox, oy, 16, 32);
            } else {
                ctx.fillStyle = `rgb(${40 + c * 30}, ${90 + r * 25}, 120)`;
                ctx.fillRect(ox, oy, 32, 32);
            }
        }
    }

    // Row 5: Ground & static tiles
    ctx.fillStyle = 'rgb(34, 197, 94)';  ctx.fillRect(0 * 32, 5 * 32, 32, 32); // (0,5) Grass
    ctx.fillStyle = 'rgb(217, 119, 6)';  ctx.fillRect(1 * 32, 5 * 32, 32, 32); // (1,5) Dirt
    ctx.fillStyle = 'rgb(234, 179, 8)';  ctx.fillRect(2 * 32, 5 * 32, 32, 32); // (2,5) Sand
    ctx.fillStyle = 'rgb(148, 163, 184)'; ctx.fillRect(3 * 32, 5 * 32, 32, 32); // (3,5) Static Bridge
    sheet.naturalWidth = 256;
    sheet.naturalHeight = 192;
    return sheet;
}

function setupCleanCliffProject(mapW = 12, mapH = 12, leaveOptionalBlank = true) {
    state.mapWidth = mapW;
    state.mapHeight = mapH;
    state.TILE_SIZE = 32;
    state.cliffBrushHeight = 2;
    state.cliffSculptMode = 'raise';
    state.cliffEdgeMode = 'terrace';
    state.terrainBrushRadius = 1;
    state.isAltPressed = false;
    state.strokeLockedElevationZ = -1;
    initMapData();

    const sheet = buildTestSpritesheet(leaveOptionalBlank);
    const dataUrl = sheet.toDataURL('image/png');
    state.tilesets = [{
        id: 'ts_cliff_main',
        name: 'highland_diorama',
        filename: 'highland_diorama.png',
        image: sheet,
        dataUrl,
        imagewidth: 256,
        imageheight: 192,
        tilewidth: 32,
        tileheight: 32,
        columns: 8,
        tilecount: 48,
        firstgid: 1,
        margin: 0,
        spacing: 0,
        tileProperties: {}
    }];
    state.activeTilesetIndex = 0;

    // Ground Dual-Grid autotile (Grass <-> Dirt) + Standalone Sand for 3-material junctions
    const grassDirtMapping = {};
    for (let i = 0; i < 16; i++) {
        grassDirtMapping[`grid_${i}`] = [{ tx: i === 0 ? 0 : 1, ty: 5, rate: 100, weight: 100 }];
    }
    state.autotiles = [{
        id: 'at_grass_dirt',
        name: 'Grass ↔ Dirt',
        mode: 'dualgrid',
        isCliff: false,
        isWall: false,
        tilesetId: 'ts_cliff_main',
        mat1Name: 'Grass',
        mat2Name: 'Dirt',
        mapping: grassDirtMapping
    }];

    // Map 6x5 Standing Diorama Cliff autotile via Wizard preset helper
    wizard.applyCliff6x5PresetAt(0, 0, 'diorama');
    const cliffMapping = Object.assign({}, state.terrainMapping);
    const cliffAT = {
        id: 'at_cliff_6x5',
        name: 'Highland Diorama Cliff',
        mode: 'cliff_6x5',
        isCliff: true,
        isWall: false,
        tilesetId: 'ts_cliff_main',
        mat1Name: 'Highland Plateau',
        mat2Name: 'Granite Wall',
        mapping: cliffMapping
    };
    state.autotiles.push(cliffAT);
    state.structureRevision++;
    autotile.invalidateAutotileCaches();
    swatches.syncMaterialsFromAutotiles();

    // Add standalone Sand material (vertexVal = 3) for 3-material ground composite tests
    state.materials.push({
        id: 'mat_sand',
        name: 'Sand',
        color: '#eab308',
        priority: 3,
        vertexVal: state.materials.length,
        aiMaterial: 'ground',
        isStandalone: true,
        tilesetId: 'ts_cliff_main',
        tx: 2,
        ty: 5,
        autotileIds: [],
        isCliff: false,
        isWall: false
    });
    state.structureRevision++;
    autotile.invalidateAutotileCaches();

    // Fill Layer 0 with base Grass Dual-Grid cells
    const layer0 = state.mapLayers[0];
    layer0.isDualGrid = true;
    for (let r = 0; r < mapH; r++) {
        for (let c = 0; c < mapW; c++) {
            layer0.data[r][c] = autotile.getDualGridTileForCell(0, c, r, 'at_grass_dirt');
        }
    }
    history.clearHistory();
    return { sheet, cliffAT, layer0 };
}

(async function runSuite() {
    // =========================================================================
    // TEST 1: 6x5 Standing Diorama Matrix, Slot Metadata & Bit-Packed Vertex Codec
    // =========================================================================
    console.log('▶ TEST 1: 6x5 Standing Diorama Matrix + Bit-Packed Vertex Codec');
    assert.strictEqual(constants.CLIFF_DIORAMA_6X5_MATRIX.length, 5, 'Diorama matrix must have 5 rows');
    constants.CLIFF_DIORAMA_6X5_MATRIX.forEach(r => assert.strictEqual(r.length, 6, 'Each Diorama row must have 6 cols'));
    assert.strictEqual(Object.isFrozen(constants.CLIFF_DIORAMA_6X5_MATRIX), true, 'Diorama matrix must be frozen');
    assert.strictEqual(constants.CLIFF_DUALGRID_6X5_MATRIX, undefined, 'Deprecated CLIFF_DUALGRID_6X5_MATRIX must be removed');
    assert.strictEqual(constants.CLIFF_7X6_MATRIX, undefined, 'Deprecated CLIFF_7X6_MATRIX must be removed');
    assert.strictEqual(constants.MODE_SLOTS.cliff_vstretch, undefined, 'Deprecated MODE_SLOTS.cliff_vstretch must be removed');
    assert.strictEqual(constants.MODE_SLOTS.cliff_6x5.length, 30, 'MODE_SLOTS.cliff_6x5 must define all 30 slots');

    // Verify Standing Diorama connected 3x5 island alignment: Row 2 [grid_2, grid_3, grid_1] directly above Row 3 [wall_mid_l, wall_mid_c, wall_mid_r]
    assert.deepStrictEqual(constants.CLIFF_DIORAMA_6X5_MATRIX[2].slice(0, 3), ['grid_2', 'grid_3', 'grid_1']);
    assert.deepStrictEqual(constants.CLIFF_DIORAMA_6X5_MATRIX[3].slice(0, 3), ['wall_mid_l', 'wall_mid_c', 'wall_mid_r']);
    assert.deepStrictEqual(constants.CLIFF_DIORAMA_6X5_MATRIX[4].slice(0, 3), ['wall_base_l', 'wall_base_c', 'wall_base_r']);

    const dioramaSet = new Set(constants.CLIFF_DIORAMA_6X5_MATRIX.flat());
    assert.strictEqual(dioramaSet.size, 30, 'All 30 Diorama slots must be unique');

    // Bit-packing round-trips & boundary clamping
    assert.strictEqual(cliffElevation.packElevationVertex(7, 0), 0, 'z=0 must always pack to 0');
    assert.strictEqual(cliffElevation.packElevationVertex(7, -5), 0, 'Negative z must clamp to 0');
    const packedMax = cliffElevation.packElevationVertex(255, 999);
    assert.strictEqual(cliffElevation.unpackCliffStyleIdx(packedMax), 255);
    assert.strictEqual(cliffElevation.unpackElevationZ(packedMax), 255, 'z > 255 must clamp to 255');
    const packedMid = cliffElevation.packElevationVertex(42, 3);
    assert.strictEqual(cliffElevation.unpackCliffStyleIdx(packedMid), 42);
    assert.strictEqual(cliffElevation.unpackElevationZ(packedMid), 3);
    console.log('  ✔ 6x5 Standing Diorama & Dual-Grid schemas and 16-bit vertex codec verified!\n');

    // =========================================================================
    // TEST 2: Dual-Grid 16px Centerline Height Extrusion Math (H = 1, 2, 3)
    // =========================================================================
    console.log('▶ TEST 2: 16px Centerline Height Extrusion Formula (H = 1, H = 2, H = 3)');
    setupCleanCliffProject(12, 12, true);
    const layer0 = state.mapLayers[0];
    // Raise a 3x2 mesa at vertices x = 3..6, y = 2..4 -> South lip sits at cell row = 4 (`vTL=1, vTR=1, vBL=0, vBR=0`)
    for (let vy = 2; vy <= 4; vy++) {
        for (let vx = 3; vx <= 6; vx++) {
            layer0.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }

    for (const testH of [1, 2, 3]) {
        cliffHud.setCliffBrushHeight(testH);
        const expectedMidRows = testH - 1;
        // Lip row = 4 -> must carry `grid_3`
        const lipCell = layer0.data[4][4];
        assert.ok(lipCell && Array.isArray(lipCell.overlays), `H=${testH}: Lip cell must have overlays`);
        assert.ok(lipCell.overlays.some(o => o.slotKey === 'grid_3'), `H=${testH}: Row 4 must emit grid_3 south lip`);

        let actualMidRows = 0;
        let actualBaseRows = 0;
        for (let r = 5; r <= 9; r++) {
            const ovs = (layer0.data[r][4] && layer0.data[r][4].overlays) || [];
            if (ovs.some(o => o.slotKey === 'wall_mid_c')) actualMidRows++;
            if (ovs.some(o => o.slotKey === 'wall_base_c')) actualBaseRows++;
        }
        assert.strictEqual(actualMidRows, expectedMidRows, `H=${testH}: Expected ${expectedMidRows} wall_mid_c rows, got ${actualMidRows}`);
        assert.strictEqual(actualBaseRows, 1, `H=${testH}: Expected exactly 1 wall_base_c row, got ${actualBaseRows}`);
    }
    cliffHud.setCliffBrushHeight(2);
    console.log('  ✔ H=1 (0 mid + 1 base), H=2 (1 mid + 1 base), and H=3 (2 mid + 1 base) verified!\n');

    // =========================================================================
    // TEST 3: 45° Diagonal Dual Half-Columns & Inner Creases (grid_7 / grid_11)
    // =========================================================================
    console.log('▶ TEST 3: 45° Diagonal Cliff Dual Half-Columns & Concave Inner Creases');
    setupCleanCliffProject(12, 12, true);
    const diagLayer = state.mapLayers[0];
    // Build an L-shaped + diagonal plateau so we test both 45° staggered half-columns AND `grid_7` / `grid_11` creases!
    // Left side (`vx = 2..3`) extends down to `vy = 4`; Right side (`vx = 4..5`) stops higher at `vy = 3` (`grid_11` at col=3, row=3!)
    for (let vy = 1; vy <= 4; vy++) {
        for (let vx = 2; vx <= 3; vx++) {
            diagLayer.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    for (let vy = 1; vy <= 3; vy++) {
        for (let vx = 4; vx <= 5; vx++) {
            diagLayer.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    // Cell `(col=3, row=3)` has corners: TL=(3,3)=1, TR=(4,3)=1, BL=(3,4)=1, BR=(4,4)=0 -> bitmask = 1+2+4 = 7 (`grid_7`!)
    const creaseCell = autotile.getDualGridTileForCell(0, 3, 3, 'at_grass_dirt');
    assert.ok(creaseCell.overlays.some(o => o.slotKey === 'grid_7'), 'Cell (3,3) must emit grid_7 inner SE cutout');

    // Cell `(col=3, row=4)` directly below `grid_7` (H=2):
    // - Right half-column (`vx=4`) dropped at `lipRow = 3` (`offset = 1` at `row = 4`, inner crease because `vx=3` is still Z=1 at `vy=3,4`) -> `wall_mid_in_l`!
    // - Cell `(col=3, row=5)` (`offset = 2` from `lipRow=3` for `vx=4` -> `wall_base_in_l` AND `offset = 1` from `lipRow=4` for `vx=3` -> `wall_mid_r`)!
    const belowCrease1 = autotile.getDualGridTileForCell(0, 3, 4, 'at_grass_dirt');
    assert.ok(belowCrease1.overlays.some(o => o.slotKey === 'wall_mid_in_l'), 'Row 4 below grid_7 must emit wall_mid_in_l inner crease');

    const dualHalfCell = autotile.getDualGridTileForCell(0, 3, 5, 'at_grass_dirt');
    const slotKeys35 = dualHalfCell.overlays.map(o => o.slotKey);
    assert.ok(slotKeys35.includes('wall_mid_r') && slotKeys35.includes('wall_base_in_l'),
        `Cell (3,5) must simultaneously emit Left half wall_mid_r + Right half wall_base_in_l, got: ${slotKeys35.join(', ')}`);

    // Real @napi-rs/canvas pixel check on `dualHalfCell` (col=3, row=5):
    // `wall_mid_r` (rgb 146,64,14 on x=0..15) and `wall_base_in_l` (rgb 13,148,136 on x=16..31) MUST coexist without overwriting each other!
    const dualCanvas = createCanvas(32, 32);
    const dualCtx = dualCanvas.getContext('2d');
    dualCtx.clearRect(0, 0, 32, 32);
    const tsMap3 = new Map([[state.tilesets[0].id, state.tilesets[0]]]);
    rendering.drawCellOverlays(dualCtx, dualHalfCell.overlays, 0, 0, 32, state.tilesets[0], tsMap3, new Map(), 0);
    const pxDualLeft = dualCtx.getImageData(8, 16, 1, 1).data;
    const pxDualRight = dualCtx.getImageData(24, 16, 1, 1).data;
    assert.deepStrictEqual([pxDualLeft[0], pxDualLeft[1], pxDualLeft[2], pxDualLeft[3]], [146, 64, 14, 255],
        'Dual half-column cell (3,5) at x=8 MUST show wall_mid_r without being overwritten by wall_base_in_l');
    assert.deepStrictEqual([pxDualRight[0], pxDualRight[1], pxDualRight[2], pxDualRight[3]], [13, 148, 136, 255],
        'Dual half-column cell (3,5) at x=24 MUST show wall_base_in_l without being overwritten by wall_mid_r');
    console.log('  ✔ Dual non-overlapping 16px half-column walls and inner-crease AO tiles pixel-verified!\n');

    // =========================================================================
    // TEST 4: Sheer-to-Terrace Mixed Drop (v = [2, 2, 0, 1]) Real Pixel Check
    // =========================================================================
    console.log('▶ TEST 4: Sheer-to-Terrace Mixed Drop (v = [2, 2, 0, 1]) halfCrop Pixel Check');
    setupCleanCliffProject(12, 12, true);
    const mixLayer = state.mapLayers[0];
    // At row=2, col=4: TL=2, TR=2, BL=0 (sheer drop to ground), BR=1 (terrace step to Z=1 extending down to vy=5)
    mixLayer.elevationVertices[2][4] = cliffElevation.packElevationVertex(0, 2);
    mixLayer.elevationVertices[2][5] = cliffElevation.packElevationVertex(0, 2);
    mixLayer.elevationVertices[3][4] = 0;
    for (let vy = 3; vy <= 5; vy++) {
        mixLayer.elevationVertices[vy][5] = cliffElevation.packElevationVertex(0, 1);
    }

    // With H=2:
    // - Left half (`vx=4`): drops `2 -> 0` = `4` rows (`rows 3, 4, 5, 6`)
    // - Right half (`vx=5`): drops `2 -> 1` = `2` rows (`rows 3, 4`)
    // Therefore at `row = 5` (`offset = 3`), ONLY the Left half (`halfCrop: 'left'`) of `wall_mid_c` is drawn!
    const mixedRow5 = autotile.getDualGridTileForCell(0, 4, 5, 'at_grass_dirt');
    const leftCropOv = mixedRow5.overlays.find(o => o.slotKey === 'wall_mid_c' && o.halfCrop === 'left');
    assert.ok(leftCropOv, 'Row 5 of v=[2,2,0,1] drop must emit wall_mid_c with halfCrop="left"');

    const pixelCanvas = createCanvas(32, 32);
    const pCtx = pixelCanvas.getContext('2d');
    pCtx.clearRect(0, 0, 32, 32);
    const tsMap = new Map([[state.tilesets[0].id, state.tilesets[0]]]);
    rendering.drawCellOverlays(pCtx, [leftCropOv], 0, 0, 32, state.tilesets[0], tsMap, new Map(), 0);
    const pxLeft = pCtx.getImageData(8, 16, 1, 1).data;
    const pxRight = pCtx.getImageData(24, 16, 1, 1).data;
    assert.strictEqual(pxLeft[0], 220, 'Left half (x=8) must render red pixels from wall_mid_c left half');
    assert.strictEqual(pxLeft[3], 255, 'Left half (x=8) must be opaque');
    assert.strictEqual(pxRight[3], 0, 'Right half (x=24) must remain completely un-drawn (alpha=0) under halfCrop="left"');
    console.log('  ✔ Real @napi-rs/canvas pixel inspection confirmed 16x32 halfCrop precision!\n');

    // =========================================================================
    // TEST 5: Exact Y_world Depth Sort — Terrace vs. Narrow Canyon
    // =========================================================================
    console.log('▶ TEST 5: Orthographic Y_world Depth Sort (Multi-Tier Terrace & Narrow Canyon)');
    // 5A. Terrace: Tier 2 lip at `lipRow = 2` (`H = 2`) casts `wall_base_c` onto `row = 4`, where Tier 1 interior `grid_15` sits!
    const tier2WallSort = cliffElevation.computeWallSortKey(2, 2, 2);
    const tier1TopSort = cliffElevation.computeTopSortKey(4, 1, 2, 15);
    assert.ok(tier2WallSort > tier1TopSort,
        `Tier 2 wall base (${tier2WallSort}) must sort AFTER Tier 1 terrace interior (${tier1TopSort}) so wall lands ON terrace`);

    // 5B. Narrow Canyon: Tier 2 sheer cliff (`Z=2 -> Z=0`) at `lipRow = 2` (`H = 2`) casts wall down to `row = 6`;
    // Southern Tier 1 plateau starts its north rim (`grid_12`, bitmask=12) at `row = 6`!
    // Southern Tier 1 (`Y_world = 6.75*32 + 64 = 280`) is closer to the camera than Northern Tier 2 (`Y_world = 2.5*32 + 128 + 0.5 = 208.5`)!
    const southMesaNorthRimSort = cliffElevation.computeTopSortKey(6, 1, 2, 12);
    assert.ok(southMesaNorthRimSort > tier2WallSort,
        `Southern Z=1 foreground north rim (${southMesaNorthRimSort}) must occlude Northern Z=2 canyon wall (${tier2WallSort})`);
    console.log('  ✔ Zero-tie orthographic Y_world depth sort verified on both Terraces and Narrow Canyons!\n');

    // =========================================================================
    // TEST 6: Elevated Ground Biomes on Z=1 Plateau + 3-Material Ground Under Cliff
    // =========================================================================
    console.log('▶ TEST 6: Elevated Ground Biomes (Dirt on Plateau) & 3-Material Sub-Quadrants Under Cliff');
    setupCleanCliffProject(12, 12, true);
    const bioLayer = state.mapLayers[0];
    // Sculpt a 4x4 Z=1 plateau covering cells `c = 2..5, r = 2..5` (`vy = 2..6, vx = 2..6`)
    for (let vy = 2; vy <= 6; vy++) {
        for (let vx = 2; vx <= 6; vx++) {
            bioLayer.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    const dirtMat = state.materials.find(m => m.name === 'Dirt');
    const sandMat = state.materials.find(m => m.name === 'Sand');
    assert.ok(dirtMat && sandMat, 'Dirt and Sand materials must exist');

    // Paint Dirt (`dirtMat.vertexVal`) on interior plateau cell `(c=3, r=3)` (`vy=3..4, vx=3..4`)
    for (let vy = 3; vy <= 4; vy++) {
        for (let vx = 3; vx <= 4; vx++) {
            bioLayer.terrainVertices[vy][vx] = dirtMat.vertexVal;
        }
    }
    const plateauDirtCell = autotile.getDualGridTileForCell(0, 3, 3, 'at_grass_dirt');
    assert.ok(plateauDirtCell && Array.isArray(plateauDirtCell.overlays) && plateauDirtCell.overlays.length >= 2,
        'Elevated Dirt cell must contain grid_15 plateau followed by elevated Dirt decor overlay');
    const idxGrid15 = plateauDirtCell.overlays.findIndex(o => o.slotKey === 'grid_15');
    const idxElevDirt = plateauDirtCell.overlays.findIndex(o => o.isElevatedGround === true);
    assert.ok(idxGrid15 >= 0 && idxElevDirt > idxGrid15,
        'Elevated Dirt overlay MUST sort strictly after grid_15 so Dirt is visible on top of the plateau!');

    // Create a 3-material ground junction (Grass + Dirt + Sand -> `isDualGridComposite: true`) at `(col=4, row=8)`,
    // right where the plateau's `wall_base_c` contact shadow lands (`lipRow = 6`, `H = 2` -> `row = 8`)!
    bioLayer.terrainVertices[8][4] = 0; // Grass
    bioLayer.terrainVertices[8][5] = dirtMat.vertexVal;
    bioLayer.terrainVertices[9][4] = sandMat.vertexVal;
    bioLayer.terrainVertices[9][5] = dirtMat.vertexVal;
    const triGroundUnderShadow = autotile.getDualGridTileForCell(0, 4, 8, 'at_grass_dirt');
    bioLayer.data[8][4] = triGroundUnderShadow;
    assert.strictEqual(triGroundUnderShadow.isDualGridComposite, true, '3-material ground cell must remain isDualGridComposite');
    assert.ok(triGroundUnderShadow.overlays.some(o => o.slotKey === 'wall_base_c'), '3-material ground cell must also carry wall_base_c shadow');

    const compCanvas = createCanvas(32, 32);
    const compCtx = compCanvas.getContext('2d');
    const handledSub = autotile.drawDualGridCellSubQuadrants(compCtx, 0, 4, 8, triGroundUnderShadow, 4 * 32, 8 * 32);
    assert.strictEqual(handledSub, true, '[P0-2.1] drawDualGridCellSubQuadrants must NOT bail out when cell has cliff overlays!');
    console.log('  ✔ Elevated plateau biomes and 3-material ground sub-quadrants under cliff shadows verified!\n');

    // =========================================================================
    // TEST 7: Sculpt Z-Lock, Alt+Drag Lower, Flatten, Terrace vs. Sheer Solvers
    // =========================================================================
    console.log('▶ TEST 7: Sculpt Stroke Z-Lock, Alt+Drag Lower, Flatten, and Terrace vs. Sheer Solvers');
    setupCleanCliffProject(14, 14, true);
    tools.selectTool('cliff');
    assert.strictEqual(state.currentTool, 'cliff');

    // 7A. Sweeping back over the same cells in ONE stroke must lock at Z=1 (never runaway-climbing to Z=2!)
    viewport.applyCliffSculptPoints([{ col: 4, row: 4 }], true, false);
    viewport.applyCliffSculptPoints([{ col: 5, row: 4 }, { col: 4, row: 4 }, { col: 5, row: 5 }], false, false);
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[4][4]), 1,
        'Single continuous stroke sweeping over itself must stay locked at Z=1');

    // 7B. Starting a NEW stroke (`isStrokeStart = true`) on the solid Z=1 interior (`(4,4)` where all 4 corners are Z=1) raises to Z=2,
    // and in `terrace` mode (`H=2`), automatically pushes Tier 1's southern lip down so Tier 2's wall lands on Tier 1!
    state.cliffEdgeMode = 'terrace';
    viewport.applyCliffSculptPoints([{ col: 4, row: 4 }], true, false);
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[4][4]), 2,
        'Second stroke starting on Z=1 interior must step up to Z=2');
    // Tier 2 south lip is at `vy = 5`; `requiredSpan = 2 + 1 = 3` -> `vy = 6, 7, 8` must have been auto-terraced to `Z >= 1`!
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[7][4]), 1,
        'Auto-Terrace mode must widen Z=1 southward so Z=2 wall base lands cleanly on Z=1 terrace');

    // 7C. Momentary `Alt+Drag` (`eventAltKey = true`) lowers Z=2 -> Z=1 without changing `state.cliffSculptMode` (`'raise'`)!
    viewport.applyCliffSculptPoints([{ col: 4, row: 4 }], true, true);
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[4][4]), 1,
        'Alt+Drag must momentarily lower Z=2 back to Z=1');
    assert.strictEqual(state.cliffSculptMode, 'raise', 'Momentary Alt+Drag must keep base cliffSculptMode as raise');

    // 7D. Sheer mode collapses narrow intermediate lips into sheer `Z=2 -> Z=0` drops!
    setupCleanCliffProject(14, 14, true);
    state.cliffEdgeMode = 'sheer';
    // Create narrow Z=1 mesa at `c=4..5, r=4` (`vy = 4..5`), then raise `(4,4)` to `Z=2`:
    viewport.applyCliffSculptPoints([{ col: 4, row: 4 }, { col: 5, row: 4 }], true, false);
    // Extend `vy=5..6` slightly by 1 row so `(4,4)` has all 4 corners = 1 while `vy=6` is the southern lip (span = 1 < 3):
    viewport.applyCliffSculptPoints([{ col: 4, row: 5 }, { col: 5, row: 5 }], false, false);
    // Now raise `(4,4)` to Z=2 in Sheer mode -> narrow 1-tile Z=1 lip at `vy=6` collapses to Z=0!
    viewport.applyCliffSculptPoints([{ col: 4, row: 4 }], true, false);
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[4][4]), 2);
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[6][4]), 0,
        'Sheer mode must collapse narrow 1-tile intermediate lip into a sheer Z=2 -> Z=0 drop');

    // 7E. Flatten mode levels neighboring cells to sampled starting cell elevation
    cliffHud.setCliffSculptMode('flatten');
    viewport.applyCliffSculptPoints([{ col: 4, row: 4 }], true, false);
    viewport.applyCliffSculptPoints([{ col: 6, row: 4 }], false, false);
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[4][6]), 2,
        'Flatten mode must bring (6,4) up to sampled Z=2 level');
    cliffHud.setCliffSculptMode('raise');
    state.cliffEdgeMode = 'terrace';
    console.log('  ✔ Z-Lock, Alt+Drag Lower, Flatten, Auto-Terrace, and Sheer Merge verified!\n');

    // =========================================================================
    // TEST 8: Layer-0 Delta Transaction Undo & Redo ([P0-4.1] Bug Fix)
    // =========================================================================
    console.log('▶ TEST 8: Layer-0 Delta Transaction Undo/Redo & Non-Square Coordinate Guard ([P0-4.1])');
    setupCleanCliffProject(12, 12, true);
    assert.strictEqual(state.activeLayerIndex, 0, 'Must test on Layer Index 0 (!0 === true regression trap)');

    history.beginHistoryTransaction('cliff');
    viewport.applyCliffSculptPoints([{ col: 5, row: 2 }], true, false);
    history.commitHistoryTransaction();

    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[2][5]), 1, 'Pre-undo elevation must be 1');
    assert.ok(state.mapLayers[0].data[2][5].overlays && state.mapLayers[0].data[2][5].overlays.length > 0, 'Pre-undo cell must have cliff overlays');

    history.undo();
    assert.strictEqual(state.mapLayers[0].elevationVertices[2][5], 0, 'Undo on Layer 0 must restore elevationVertices[2][5] to 0');
    assert.strictEqual(Boolean(state.mapLayers[0].data[2][5].overlays && state.mapLayers[0].data[2][5].overlays.length), false,
        'Undo on Layer 0 must remove cliff overlays from cell (col=5, row=2)');

    history.redo();
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[2][5]), 1, 'Redo on Layer 0 must re-apply Z=1');
    assert.ok(state.mapLayers[0].data[2][5].overlays && state.mapLayers[0].data[2][5].overlays.length > 0, 'Redo on Layer 0 must restore cliff overlays');

    // Non-square Passability Delta `(col = 7, row = 2)` Undo/Redo
    tools.selectTool('passability');
    history.beginHistoryTransaction('passability');
    viewport.applyTool(7, 2);
    history.commitHistoryTransaction();
    assert.strictEqual(state.passabilityGrid[2][7], 1, 'Passability at (col=7, row=2) must be 1');
    history.undo();
    assert.strictEqual(state.passabilityGrid[2][7], 0, 'Undo must restore passabilityGrid[row=2][col=7] to 0 without transposing axes');
    history.redo();
    assert.strictEqual(state.passabilityGrid[2][7], 1, 'Redo must restore passabilityGrid[row=2][col=7] to 1');
    console.log('  ✔ Layer-0 delta transactions and non-square (col, row) coordinates verified!\n');

    // =========================================================================
    // TEST 9: Static Hand-Painted Stamps Coexisting Beneath Cliff Overhangs ([P1-4.4])
    // =========================================================================
    console.log('▶ TEST 9: Static Hand-Painted Stamps Preserved Beneath Cliff Shadows ([P1-4.4])');
    setupCleanCliffProject(12, 12, true);
    // Paint a static bridge tile `(tx=3, ty=5)` at `(col=4, row=5)` (no `autotileId`!)
    tools.selectTool('paint');
    state.selectedStamp = { col: 3, row: 5, width: 1, height: 1 };
    viewport.applyTool(4, 5);
    assert.strictEqual(state.mapLayers[0].data[5][4].tx, 3);
    assert.strictEqual(state.mapLayers[0].data[5][4].autotileId, undefined);

    // Sculpt a cliff at `(col=4, row=3)` (`H=2` -> wall/shadow lands across `row=4` and `row=5`!)
    tools.selectTool('cliff');
    viewport.applyCliffSculptPoints([{ col: 4, row: 3 }], true, false);

    const bridgeCellAfterCliff = state.mapLayers[0].data[5][4];
    assert.strictEqual(bridgeCellAfterCliff.tx, 3, 'Static bridge tile tx MUST NOT be overwritten by cliff sculpting');
    assert.strictEqual(bridgeCellAfterCliff.ty, 5, 'Static bridge tile ty MUST NOT be overwritten by cliff sculpting');
    assert.ok(Array.isArray(bridgeCellAfterCliff.overlays) && bridgeCellAfterCliff.overlays.some(o => o.isCliffOverlay),
        'Static bridge tile must receive cliff shadow/wall overlays on top without losing its base tile!');
    console.log('  ✔ Static hand-painted floor stamps and cliff overhangs coexist without punching holes!\n');

    // =========================================================================
    // TEST 10: Non-Destructive Passability & Manual Override Preservation ([P1-4.2])
    // =========================================================================
    console.log('▶ TEST 10: Non-Destructive Derived Passability (O / X / *) & Manual Override Preservation');
    setupCleanCliffProject(12, 12, true);
    // Paint a manual walkable bridge override `O` (`1`) at `(col=4, row=5)` BEFORE sculpting a cliff over it
    state.passabilityGrid[5][4] = 1;
    // Sculpt a 3x2 Z=1 mesa covering `c=3..5, r=2..3` (`vy=2..4, vx=3..6`) in a single continuous stroke:
    // - `(col=4, row=1)` has `grid_12` north back-rim (`derived = 3` `*` Overhang)
    // - `(col=4, row=2)` & `(4, 3)` have `grid_15` interior (`derived = 1` `O` Passable)
    // - `(col=4, row=4)` has `grid_3` south lip (`derived = 2` `X` Solid)
    // - `(col=4, row=5)` has `wall_mid_c` (`derived = 2` `X`, while manual override is `1` `O`!)
    // - `(col=4, row=6)` has `wall_base_c` (`derived = 0` Auto -> inherits walkable lower ground!)
    viewport.applyCliffSculptPoints([
        { col: 3, row: 2 }, { col: 4, row: 2 }, { col: 5, row: 2 },
        { col: 3, row: 3 }, { col: 4, row: 3 }, { col: 5, row: 3 }
    ], true, false);

    assert.strictEqual(state.passabilityGrid[5][4], 1, 'Manual passability override MUST NEVER be overwritten by cliff sculpting');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(4, 1), 3, 'North rim grid_12 must derive Overhang (*) = 3');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(4, 2), 1, 'Plateau interior grid_15 must derive Passable (O) = 1');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(4, 4), 2, 'South lip grid_3 must derive Solid (X) = 2');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(4, 5), 2, 'Middle wall shaft wall_mid_c must derive Solid (X) = 2');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(4, 6), 0, 'Base footing wall_base_c must derive 0 (inherits lower ground)');

    const effGrid = cliffElevation.buildEffectivePassabilityGrid();
    assert.strictEqual(effGrid[5][4], 1, 'Effective exported passability must honor manual O (1) over derived X (2)');
    assert.strictEqual(effGrid[4][4], 2, 'Effective exported passability must emit derived X (2) where manual is 0');
    console.log('  ✔ Non-destructive derived passability (O / X / *) and manual override preservation verified!\n');

    // =========================================================================
    // TEST 11: NPC_Alpha Per-Slot aiMaterial Stamping ([P1-3.3])
    // =========================================================================
    console.log('▶ TEST 11: NPC_Alpha Per-Slot aiMaterial Integrity ([P1-3.3])');
    const tsProps = state.tilesets[0].tileProperties;
    // In CLIFF_DIORAMA_6X5_MATRIX at (0,0):
    // - `grid_15` is at `(tx=1, ty=1)` -> must be `'elevated_terrain'` (`passable: 'O'`)
    // - `wall_mid_c` is at `(tx=1, ty=3)` -> must be `'cliff_wall'` (`passable: 'X'`)
    // - `grid_12` is at `(tx=1, ty=0)` -> must be `'cliff_wall'` (`passable: '*'`)
    // - `wall_base_c` is at `(tx=1, ty=4)` -> must NOT be `'cliff_wall'` (so cliff-foot water shorelines remain walkable!)
    assert.strictEqual(tsProps['1_1']?.aiMaterial, 'elevated_terrain', 'grid_15 must stamp aiMaterial="elevated_terrain"');
    assert.strictEqual(tsProps['1_1']?.passable, 'passable');
    assert.strictEqual(tsProps['1_3']?.aiMaterial, 'cliff_wall', 'wall_mid_c must stamp aiMaterial="cliff_wall"');
    assert.strictEqual(tsProps['1_3']?.passable, 'solid');
    assert.strictEqual(tsProps['1_0']?.passable, 'overhang', 'grid_12 north rim must stamp passable="overhang"');
    assert.ok(!tsProps['1_4'] || tsProps['1_4'].aiMaterial !== 'cliff_wall',
        'wall_base_c MUST NOT stamp cliff_wall so cliff-foot shorelines remain walkable');
    console.log('  ✔ Per-slot NPC_Alpha aiMaterial tags verified (grid_15=elevated_terrain, wall_mid=cliff_wall, wall_base=empty)!\n');

    // =========================================================================
    // TEST 12: .tmj & Pre-Expanded Sub-Layers + 3x Consecutive Round-Trip Idempotence
    // =========================================================================
    console.log('▶ TEST 12: .tmj & Pre-Expanded Sub-Layers + 3x Round-Trip Idempotence ([P0-3.1])');
    downloads.length = 0;
    // Add a Tier 2 peak on `(4, 3)` so export exercises multi-tier (`Z=1` + `Z=2`) sub-layers!
    state.mapLayers[0].elevationVertices[3][4] = cliffElevation.packElevationVertex(0, 2);
    for (let r = 0; r < state.mapHeight; r++) {
        for (let c = 0; c < state.mapWidth; c++) {
            state.mapLayers[0].data[r][c] = autotile.getDualGridTileForCell(0, c, r, 'at_grass_dirt');
        }
    }

    const baseLogicalCount = state.mapLayers.length; // 2 logical layers ("Base Layer" + "Details Layer")
    assert.strictEqual(baseLogicalCount, 2);
    let lastExportedTmj = null;
    for (let cycle = 1; cycle <= 3; cycle++) {
        downloads.length = 0;
        exportImport.exportTiledTMJ(`cycle_${cycle}.tmj`);
        assert.strictEqual(downloads.length, 1, `Cycle ${cycle}: exportTiledTMJ must emit 1 file`);
        const parsedTmj = JSON.parse(downloads[0].content);
        lastExportedTmj = parsedTmj;

        // Exported .tmj MUST contain 2 logical layers + synthesized companion cliff sub-layers (`>= 3` synth layers!)
        const synthCount = parsedTmj.layers.filter(l =>
            Array.isArray(l.properties) && l.properties.some(p => p.name === '__twSynthesizedSubLayer' && p.value === true)
        ).length;
        assert.ok(synthCount >= 3, `Cycle ${cycle}: Exported .tmj must include synthesized Z=1/Z=2 walls & tops sub-layers (got ${synthCount})`);
        assert.strictEqual(parsedTmj.layers.length, baseLogicalCount + synthCount, `Cycle ${cycle}: Total .tmj layers must equal ${baseLogicalCount} logical + ${synthCount} synth layers`);

        // Analyze & Re-import into TileWeaver
        const analysis = exportImport.analyzeMapJSON(parsedTmj);
        assert.strictEqual(analysis.layersCount, baseLogicalCount, `Cycle ${cycle}: analyzeMapJSON must report ${baseLogicalCount} logical layers`);
        await exportImport.importMapJSON(JSON.stringify(parsedTmj));

        assert.strictEqual(state.mapLayers.length, baseLogicalCount,
            `Cycle ${cycle}: Re-importing .tmj MUST collapse synthesized sub-layers back to ${baseLogicalCount} logical layers (got ${state.mapLayers.length})!`);
        assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[3][4]), 2,
            `Cycle ${cycle}: Tier Z=2 vertex must survive round-trip`);
        assert.strictEqual(state.passabilityGrid[5][4], 1,
            `Cycle ${cycle}: Manual passability override (1) must survive round-trip`);
        assert.strictEqual(state.passabilityGrid[4][4], 0,
            `Cycle ${cycle}: Derived cliff passability MUST NOT leak into manual state.passabilityGrid on re-import!`);
    }

    // Safety Fallback Test: If an external Tiled user strips `elevationVertices` & `twCellMeta` from parent layer,
    // `importMapJSON` MUST keep all split layers so external Tiled edits are never lost!
    const strippedExternalTmj = JSON.parse(JSON.stringify(lastExportedTmj));
    strippedExternalTmj.layers[0].properties = [];
    const expectedExternalLayerCount = strippedExternalTmj.layers.length;
    await exportImport.importMapJSON(JSON.stringify(strippedExternalTmj));
    assert.strictEqual(state.mapLayers.length, expectedExternalLayerCount,
        'External Tiled file with stripped parent metadata MUST preserve all split layers losslessly');

    // Pre-Expanded 16px Sub-Grid Export -> Re-Import Round-Trip (including plateau interior + static prop stamp)
    setupCleanCliffProject(10, 10, true);
    const preBaseCount = state.mapLayers.length;
    viewport.applyCliffSculptPoints([
        { col: 4, row: 4 }, { col: 5, row: 4 },
        { col: 4, row: 5 }, { col: 5, row: 5 }
    ], true, false);
    // Paint a genuine static Bridge stamp on `(5, 5)` while leaving `(4, 4)` as pure elevated plateau interior
    tools.selectTool('paint');
    state.selectedStamp = { col: 3, row: 5, width: 1, height: 1 };
    viewport.applyTool(5, 5);
    tools.selectTool('cliff');

    downloads.length = 0;
    exportImport.exportPreExpandedTMJ('phaser_pre.tmj');
    const preTmj = JSON.parse(downloads[0].content);
    assert.strictEqual(preTmj.tilewidth, 16);
    assert.strictEqual(preTmj.width, 20);
    assert.ok(preTmj.layers.length >= preBaseCount + 2, 'Pre-expanded TMJ must include 20x20 16px synthesized cliff sub-layers');
    await exportImport.importMapJSON(JSON.stringify(preTmj));
    assert.strictEqual(state.mapLayers.length, preBaseCount, 'Re-importing pre-expanded TMJ must collapse companion sub-layers back to logical layer count');
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[4][4]), 1,
        'Pre-expanded TMJ re-import must restore elevationVertices');
    assert.strictEqual(state.mapLayers[0].data[4][4].autotileId, 'at_grass_dirt',
        'Pre-expanded TMJ re-import MUST preserve Dual-Grid autotileId on ground cells');
    assert.strictEqual(state.mapLayers[0].data[4][4].overlays.some(o => o.isElevatedGround), false,
        'Pre-expanded TMJ re-import MUST NOT smother Dual-Grid plateau interior (4,4) with a spurious lowland Grass tops_decor overlay!');
    assert.strictEqual(state.mapLayers[0].data[5][5].overlays.some(o => o.isElevatedGround), true,
        'Pre-expanded TMJ re-import MUST preserve genuine static prop stamp painted on plateau (5,5) as tops_decor!');
    console.log('  ✔ 3x .tmj round-trip idempotence (1->1->1), external strip fallback, and 16px Pre-Expanded round-trip verified!\n');

    // =========================================================================
    // TEST 13: Map Resize, Layer Clone, Legacy Migration & TileWeaverPhaser
    // =========================================================================
    console.log('▶ TEST 13: Map Resize, Layer Clone, Legacy Migration & TileWeaverPhaser Mounting');
    setupCleanCliffProject(10, 10, true);
    viewport.applyCliffSculptPoints([{ col: 3, row: 3 }], true, false);

    // 13A. Layer Clone deep-copy isolation
    const cloned = layerManager.cloneLayerObject(state.mapLayers[0]);
    assert.strictEqual(cliffElevation.unpackElevationZ(cloned.elevationVertices[3][3]), 1);
    cloned.elevationVertices[3][3] = 0;
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[3][3]), 1,
        'Mutating cloned layer elevationVertices must NOT mutate source layer');

    // 13B. Map Resize via Header UI (`10x10` -> `14x12` -> `8x8`)
    header.initHeaderUI();
    document.getElementById('map-width-input').value = '14';
    document.getElementById('map-height-input').value = '12';
    document.getElementById('btn-resize-map').click();
    assert.strictEqual(state.mapLayers[0].elevationVertices.length, 13, 'Resized elevationVertices must have H+1 = 13 rows');
    assert.strictEqual(state.mapLayers[0].elevationVertices[0].length, 15, 'Resized elevationVertices must have W+1 = 15 cols');
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[3][3]), 1,
        'Map resize must preserve existing elevated cliff vertices');

    // 13C. Legacy `cliff_vstretch` vertex migration
    const cliffMat = state.materials.find(m => m.isCliff);
    state.mapLayers[0].terrainVertices[8][8] = cliffMat.vertexVal;
    const migratedCount = cliffElevation.migrateLegacyCliffVerticesOnLayer(state.mapLayers[0], 0);
    assert.strictEqual(migratedCount, 1);
    assert.strictEqual(state.mapLayers[0].terrainVertices[8][8], 0, 'Migrated cliff vertex must reset underlying ground terrainVertices to 0');
    assert.strictEqual(cliffElevation.unpackElevationZ(state.mapLayers[0].elevationVertices[8][8]), 1,
        'Migrated cliff vertex must populate elevationVertices at Z=1');

    // 13D. TileWeaverPhaser companion cliff sub-layer mounting & monotonic depth stepping
    const phaserSrc = fs.readFileSync(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverPhaser.js'), 'utf8')
        .replace('export class TileWeaverPhaser', 'class TileWeaverPhaser') + '\nmodule.exports = { TileWeaverPhaser };';
    const phaserMod = { exports: {} };
    new Function('module', 'exports', phaserSrc)(phaserMod, phaserMod.exports);
    const { TileWeaverPhaser } = phaserMod.exports;

    const createdPhaserLayers = [];
    const mockPhaserMap = {
        key: 'cliff_map',
        width: preTmj.width,
        height: preTmj.height,
        tileWidth: 16,
        tileHeight: 16,
        createLayer: (name) => {
            const lObj = {
                name,
                depth: 0,
                setDepth(d) { this.depth = d; },
                setScale() {}
            };
            createdPhaserLayers.push(lObj);
            return lObj;
        }
    };
    const mockPhaserScene = {
        cache: { tilemap: { get: () => ({ data: preTmj }) } }
    };
    const baseLayerName = preTmj.layers[0].name;
    const mountedBase = TileWeaverPhaser.createDualGridLayer(mockPhaserScene, mockPhaserMap, baseLayerName, [], { depth: 10 });
    assert.ok(mountedBase && Array.isArray(mountedBase.companionCliffLayers) && mountedBase.companionCliffLayers.length >= 2,
        'TileWeaverPhaser must automatically mount synthesized companion cliff layers');
    let prevDepth = mountedBase.depth;
    for (const comp of mountedBase.companionCliffLayers) {
        assert.ok(comp.depth > prevDepth, `Companion layer ${comp.name} depth (${comp.depth}) must exceed previous (${prevDepth})`);
        prevDepth = comp.depth;
    }
    console.log('  ✔ Map resize, layer clone isolation, legacy migration, and Phaser companion mounting verified!\n');

    // =========================================================================
    // TEST 14: Wizard Optional Variation Skipping & 6x5 Guide Template PNG
    // =========================================================================
    console.log('▶ TEST 14: Wizard Transparent Optional Slot Skipping & 6x5 Aseprite Guide PNG');
    setupCleanCliffProject(10, 10, true); // `leaveOptionalBlank = true`
    assert.strictEqual(state.autotiles[1].mapping.var_top_1, undefined,
        'Blank/transparent optional variation slots on artist sheet must be skipped automatically');
    assert.ok(Array.isArray(state.autotiles[1].mapping.grid_15), 'Required core slots must be mapped');

    setupCleanCliffProject(10, 10, false); // `leaveOptionalBlank = false` (artist painted variations!)
    assert.ok(Array.isArray(state.autotiles[1].mapping.var_top_1),
        'Non-empty optional variation slots painted on artist sheet must be mapped automatically');

    const guideCanvas = cliffHud.generateCliff6x5TemplateCanvas(32);
    assert.ok(guideCanvas, 'generateCliff6x5TemplateCanvas must return a canvas');
    assert.strictEqual(guideCanvas.width, 192, '6x5 template @ 32px must be 192px wide');
    assert.strictEqual(guideCanvas.height, 160, '6x5 template @ 32px must be 160px tall');
    const guideCtx = guideCanvas.getContext('2d');
    const isWarmStone = (px) => px[0] === 87 && px[1] === 83 && px[2] === 78 && px[3] === 255; // #57534e
    const isDarkSlateBackdrop = (px) =>
        ((px[0] === 30 && px[1] === 41 && px[2] === 59) || (px[0] === 15 && px[1] === 23 && px[2] === 42)) && px[3] === 255; // #1e293b / #0f172a

    // In CLIFF_DIORAMA_6X5_MATRIX (0-indexed cols 0..5, rows 0..4):
    // - `wall_mid_in_l` (`col=3, row=3`) & `wall_base_in_l` (`col=3, row=4`): right half occupied (`dx=24`), left half backdrop (`dx=8`), AO crease at `dx=17`
    // - `wall_mid_in_r` (`col=4, row=3`) & `wall_base_in_r` (`col=4, row=4`): left half occupied (`dx=8`), right half backdrop (`dx=24`), AO crease at `dx=15`
    for (const [slotName, cIdx, rIdx, occDx, emptyDx, aoDx] of [
        ['wall_mid_in_l',  3, 3, 24,  8, 17],
        ['wall_mid_in_r',  4, 3,  8, 24, 15],
        ['wall_base_in_l', 3, 4, 24,  8, 17],
        ['wall_base_in_r', 4, 4,  8, 24, 15]
    ]) {
        const ox = cIdx * 32;
        const oy = rIdx * 32;
        const occPx = guideCtx.getImageData(ox + occDx, oy + 8, 1, 1).data;
        const empPx = guideCtx.getImageData(ox + emptyDx, oy + 8, 1, 1).data;
        const aoPx = guideCtx.getImageData(ox + aoDx, oy + 8, 1, 1).data;
        assert.ok(isWarmStone(occPx),
            `${slotName} at (${cIdx},${rIdx}) occupied 16px half must render #57534e warm stone, got rgb(${occPx[0]},${occPx[1]},${occPx[2]})`);
        assert.ok(isDarkSlateBackdrop(empPx),
            `${slotName} at (${cIdx},${rIdx}) unoccupied 16px half must remain dark slate backdrop, got rgb(${empPx[0]},${empPx[1]},${empPx[2]})`);
        assert.deepStrictEqual([aoPx[0], aoPx[1], aoPx[2]], [15, 23, 42],
            `${slotName} at (${cIdx},${rIdx}) must draw #0f172a vertical AO crease inside its occupied half`);
    }
    const pngBuf = guideCanvas.toBuffer('image/png');
    assert.ok(pngBuf.length > 500, 'Generated 6x5 template PNG buffer must contain rich rendered guide graphics');

    // Boundary check: outer half-columns (`wall_mid_l/r`, `wall_base_l/r`), full center (`wall_mid_c`, `wall_base_c`), AND 16px minimum tileSize
    assert.ok(isWarmStone(guideCtx.getImageData(0 * 32 + 24, 3 * 32 + 8, 1, 1).data) && isDarkSlateBackdrop(guideCtx.getImageData(0 * 32 + 8, 3 * 32 + 8, 1, 1).data),
        'wall_mid_l (0,3) must occupy right half only');
    assert.ok(isWarmStone(guideCtx.getImageData(1 * 32 + 8, 3 * 32 + 8, 1, 1).data) && isWarmStone(guideCtx.getImageData(1 * 32 + 24, 3 * 32 + 8, 1, 1).data),
        'wall_mid_c (1,3) must occupy full 32px width');
    assert.ok(isWarmStone(guideCtx.getImageData(2 * 32 + 8, 3 * 32 + 8, 1, 1).data) && isDarkSlateBackdrop(guideCtx.getImageData(2 * 32 + 24, 3 * 32 + 8, 1, 1).data),
        'wall_mid_r (2,3) must occupy left half only');
    const guide16 = cliffHud.generateCliff6x5TemplateCanvas(16);
    assert.strictEqual(guide16.width, 96, '6x5 template @ 16px minimum must be 96px wide');
    assert.strictEqual(guide16.height, 80, '6x5 template @ 16px minimum must be 80px tall');
    // Odd non-power-of-two tileSize (`25px` -> `half=12, rem=13`) must fill right/bottom quadrants cleanly without 1px gaps
    const guide25 = cliffHud.generateCliff6x5TemplateCanvas(25);
    assert.strictEqual(guide25.width, 150);
    assert.strictEqual(guide25.height, 125);
    const g25Ctx = guide25.getContext('2d');
    const g25TopRightEdge = g25Ctx.getImageData(1 * 25 + 23, 1 * 25 + 2, 1, 1).data; // `grid_15` right edge inside border
    assert.deepStrictEqual([g25TopRightEdge[0], g25TopRightEdge[1], g25TopRightEdge[2]], [22, 163, 74],
        'Odd 25px template grid_15 right quadrant must span full rem=13px width with zero 1px gap');
    console.log('  ✔ Transparent optional slot detection and 192x160 6x5 Guide PNG half-column rock/backdrop pixels verified!\n');

    // =========================================================================
    // TEST 15: Transparent Upper Layer Sculpting & Boundary / Error-Path Guards
    // =========================================================================
    console.log('▶ TEST 15: Transparent Upper Layer ("Details Layer") Sculpting & Boundary Guards');
    setupCleanCliffProject(10, 10, true);
    state.activeLayerIndex = 1; // Switch to empty upper "Details Layer (Decor)" (`data` is all `null`!)
    viewport.applyCliffSculptPoints([{ col: 4, row: 3 }], true, false);

    // Cells outside the cliff on Layer 1 MUST remain `null` (transparent, NOT filled with opaque Grass!)
    assert.strictEqual(state.mapLayers[1].data[0][0], null, 'Upper layer cell (0,0) outside cliff must remain null');
    assert.strictEqual(state.mapLayers[1].data[3][0], null, 'Upper layer cell (0,3) inside bounding box margin must remain null');
    assert.strictEqual(state.mapLayers[1].data[3][4].isOverlayOnly, true,
        'Upper layer cliff cell must be flagged isOverlayOnly=true so no spurious (0,0) base tile renders');

    // Empty / Out-of-Bounds / Locked / Hidden / ObjectGroup guards
    assert.strictEqual(cliffElevation.applyElevationSculptStroke(1, []).mutated, false, 'Empty points must no-op cleanly');
    assert.strictEqual(cliffElevation.applyElevationSculptStroke(1, [{ col: -99, row: 999 }]).mutated, false, 'Out-of-bounds points must no-op cleanly');
    assert.deepStrictEqual(cliffElevation.resolveCliffOverlaysForCell(null, 0, 0, null), []);
    assert.deepStrictEqual(cliffElevation.resolveCliffOverlaysForCell(state.mapLayers[1], -1, 500, null), []);

    state.mapLayers[1].locked = true;
    assert.strictEqual(cliffElevation.applyElevationSculptStroke(1, [{ col: 2, row: 2 }]).mutated, false, 'Locked layer must reject sculpt strokes');
    state.mapLayers[1].locked = false;
    state.mapLayers[1].visible = false;
    assert.strictEqual(cliffElevation.applyElevationSculptStroke(1, [{ col: 2, row: 2 }]).mutated, false, 'Hidden layer must reject sculpt strokes');
    state.mapLayers[1].visible = true;
    console.log('  ✔ Transparent upper-layer sculpting (isOverlayOnly) and all boundary/locked/hidden guards verified!\n');

    // =========================================================================
    // TEST 16: Multi-Style Cliffs, Same-Name 'Grass' Top Guard & Southern Border Z=3 (H=3)
    // =========================================================================
    console.log('▶ TEST 16: Same-Name Grass Top Guard, Multi-Style Continuous Walls & Southern Border Z=3 (H=3)');
    setupCleanCliffProject(12, 12, true);
    // Add a cliff_6x5 set whose `mat1Name` is `'Grass'` (matching Base Ground!) + a second cliff_6x5 set sharing `'Grass'` top!
    state.autotiles.push({
        id: 'at_cliff_grass_granite',
        name: 'Grass Granite Cliff',
        mode: 'cliff_6x5',
        isCliff: true,
        isWall: false,
        tilesetId: 'ts_cliff_main',
        mat1Name: 'Grass',
        mat2Name: 'Granite Wall',
        mapping: Object.assign({}, state.autotiles[1].mapping)
    });
    const iceSheet = buildTestSpritesheet(true);
    state.tilesets.push({
        id: 'ts_cliff_ice',
        name: 'glacial_diorama',
        filename: 'glacial_diorama.png',
        image: iceSheet,
        dataUrl: iceSheet.toDataURL('image/png'),
        imagewidth: 256,
        imageheight: 192,
        tilewidth: 32,
        tileheight: 32,
        columns: 8,
        tilecount: 48,
        firstgid: 49,
        margin: 0,
        spacing: 0,
        tileProperties: {}
    });
    state.autotiles.push({
        id: 'at_cliff_grass_ice',
        name: 'Grass Ice Cliff',
        mode: 'cliff_6x5',
        isCliff: true,
        isWall: false,
        tilesetId: 'ts_cliff_ice',
        mat1Name: 'Grass',
        mat2Name: 'Ice Wall',
        mapping: Object.assign({}, state.autotiles[1].mapping)
    });
    state.structureRevision++;
    autotile.invalidateAutotileCaches();
    swatches.syncMaterialsFromAutotiles();

    const baseGrassMat = state.materials.find(m => m.name === 'Grass');
    assert.ok(baseGrassMat && baseGrassMat.isCliff === false,
        'Ground "Grass" swatch MUST remain isCliff=false even when cliff_6x5 sets use mat1Name="Grass"!');
    const graniteMat = state.materials.find(m => m.isCliff && m.autotileIds.includes('at_cliff_grass_granite'));
    const iceMat = state.materials.find(m => m.isCliff && m.autotileIds.includes('at_cliff_grass_ice'));
    assert.ok(graniteMat && iceMat && graniteMat.id !== iceMat.id,
        'Each cliff_6x5 set must receive its own distinct selectable cliff swatch!');

    const styleGranite = cliffElevation.getStyleIdxForAutotile('at_cliff_grass_granite');
    const styleIce = cliffElevation.getStyleIdxForAutotile('at_cliff_grass_ice');
    assert.notStrictEqual(styleGranite, styleIce, 'Distinct cliff_6x5 sets must receive distinct cliffStyleIdx values');

    // Place Granite (`vx=3`) and Ice (`vx=4`) side-by-side along a continuous south lip (`vy=2`, dropping to `0` at `vy=3`)
    state.mapLayers[0].elevationVertices[2][3] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[2][4] = cliffElevation.packElevationVertex(styleIce, 1);
    const multiStyleWall = autotile.getDualGridTileForCell(0, 3, 3, 'at_grass_dirt');
    assert.ok(multiStyleWall.overlays.some(o => o.halfCrop === 'left' && o.autotileId === 'at_cliff_grass_granite'),
        'Multi-style continuous cliff wall must halfCrop left half from Granite wall_mid_c without indented outer-edge seam');
    assert.ok(multiStyleWall.overlays.some(o => o.halfCrop === 'right' && o.autotileId === 'at_cliff_grass_ice'),
        'Multi-style continuous cliff wall must halfCrop right half from Ice wall_mid_c without indented outer-edge seam');

    // Multi-style Z=1 plateau transition cells (both vertical left/right seam at (col=2,row=5) AND horizontal seam at (col=1,row=6))
    // plus elevated Dirt `tops_decor` on (col=1, row=6) to verify strict `walls < tops < tops_b < tops_decor` monotonic layer order!
    state.mapLayers[0].elevationVertices[5][1] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[5][2] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[5][3] = cliffElevation.packElevationVertex(styleIce, 1);
    state.mapLayers[0].elevationVertices[6][1] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[6][2] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[6][3] = cliffElevation.packElevationVertex(styleIce, 1);
    state.mapLayers[0].elevationVertices[7][1] = cliffElevation.packElevationVertex(styleIce, 1);
    state.mapLayers[0].elevationVertices[7][2] = cliffElevation.packElevationVertex(styleIce, 1);
    state.mapLayers[0].elevationVertices[7][3] = cliffElevation.packElevationVertex(styleIce, 1);

    const dirtMat16 = state.materials.find(m => m.name === 'Dirt');
    state.mapLayers[0].terrainVertices[6][1] = dirtMat16.vertexVal;
    state.mapLayers[0].terrainVertices[6][2] = dirtMat16.vertexVal;
    state.mapLayers[0].terrainVertices[7][1] = dirtMat16.vertexVal;
    state.mapLayers[0].terrainVertices[7][2] = dirtMat16.vertexVal;
    cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

    for (const [tc, tr] of [[2, 5], [1, 6]]) {
        const transCell = state.mapLayers[0].data[tr][tc];
        const cellTops = transCell.overlays.filter(o => o.cliffPass === 'tops' && o.elevationZ === 1);
        assert.strictEqual(cellTops.length, 2, `Multi-style Z=1 transition cell (${tc},${tr}) must emit 2 tops overlays`);
        assert.ok(cellTops[0].sortKey < cellTops[1].sortKey, `Cell (${tc},${tr}) tops overlays must be in ascending sortKey order`);
        assert.strictEqual(cellTops[0].autotileId, 'at_cliff_grass_granite', `Cell (${tc},${tr}) first tops overlay must be Granite`);
        assert.strictEqual(cellTops[1].autotileId, 'at_cliff_grass_ice', `Cell (${tc},${tr}) second tops overlay must be Ice`);
        assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(tc, tr), 1,
            `Multi-style Z=1 interior plateau cell (${tc},${tr}) must remain Passable (O = 1)`);
    }

    const meta16 = new Map([
        ['ts_cliff_main', { firstgid: 1, columns: 8, meta: { firstgid: 1, columns: 16 } }],
        ['ts_cliff_ice',  { firstgid: 49, columns: 8, meta: { firstgid: 193, columns: 16 } }]
    ]);
    const synth32 = cliffElevation.buildSynthesizedCliffLayersForExport(state.mapLayers[0], meta16);
    const idxTopsA = synth32.findIndex(l => l.name.endsWith('__tw_z1_tops'));
    const idxTopsB = synth32.findIndex(l => l.name.endsWith('__tw_z1_tops_b'));
    const idxDecor16 = synth32.findIndex(l => l.name.endsWith('__tw_z1_tops_decor'));
    assert.ok(idxTopsA >= 0 && idxTopsB > idxTopsA && idxDecor16 > idxTopsB,
        `Synthesized 32px Tiled layers MUST order __tw_z1_tops (${idxTopsA}) < __tw_z1_tops_b (${idxTopsB}) < __tw_z1_tops_decor (${idxDecor16})`);
    for (const [tc, tr] of [[2, 5], [1, 6]]) {
        const gidA = synth32[idxTopsA].data[tr * 12 + tc];
        const gidB = synth32[idxTopsB].data[tr * 12 + tc];
        assert.ok(gidA >= 1 && gidA < 49, `Cell (${tc},${tr}) __tw_z1_tops must hold Granite GID (1..48), got ${gidA}`);
        assert.ok(gidB >= 49, `Cell (${tc},${tr}) __tw_z1_tops_b must hold Ice GID (>=49) in ascending overlay order, got ${gidB}`);
    }
    assert.ok(synth32[idxDecor16].data[6 * 12 + 1] >= 1 && synth32[idxDecor16].data[6 * 12 + 1] < 49,
        'Elevated Dirt tops_decor on (1,6) must sit in __tw_z1_tops_decor strictly above __tw_z1_tops_b');

    const synth16 = cliffElevation.buildSynthesizedCliffLayersForExport(state.mapLayers[0], meta16, {
        isPreExpanded: true,
        resolveTsMeta: (id) => meta16.get(id).meta
    });
    const idxPreTopsA = synth16.findIndex(l => l.name.endsWith('__tw_z1_tops'));
    const idxPreTopsB = synth16.findIndex(l => l.name.endsWith('__tw_z1_tops_b'));
    const idxPreDecor = synth16.findIndex(l => l.name.endsWith('__tw_z1_tops_decor'));
    assert.ok(idxPreTopsA >= 0 && idxPreTopsB > idxPreTopsA && idxPreDecor > idxPreTopsB,
        `Pre-expanded 16px layers MUST ALSO order __tw_z1_tops (${idxPreTopsA}) < __tw_z1_tops_b (${idxPreTopsB}) < __tw_z1_tops_decor (${idxPreDecor})`);
    // Even on halfCrop cell `(col=2, row=5)` where `ci=0` only writes `dx=0` (`c*2`), `isCellOccupiedInBucket` checks all 4 sub-cells so `ci=1` (`dx=1`) lands in `__tw_z1_tops_b`!
    assert.ok(synth16[idxPreTopsA].data[(5 * 2) * 24 + (2 * 2)] >= 1 && synth16[idxPreTopsA].data[(5 * 2) * 24 + (2 * 2)] < 193,
        'Pre-expanded cell (2,5) left sub-column must emit Granite in __tw_z1_tops');
    assert.ok(synth16[idxPreTopsB].data[(5 * 2) * 24 + (2 * 2 + 1)] >= 193,
        'Pre-expanded cell (2,5) right sub-column must emit Ice in __tw_z1_tops_b strictly after __tw_z1_tops');

    // Multi-pass overflow bucket monotonicity check (`walls_3`, `tops_3`, `tops_decor_2`) on a single cell (col=0, row=9)
    // including a BR-only (`dx=1, dy=1`) subQuads overlay in `isPreExpanded` mode!
    state.mapLayers[0].data[9][0] = {
        tx: 0, ty: 5, tilesetId: 'ts_cliff_main',
        overlays: [
            { tx: 0, ty: 3, tilesetId: 'ts_cliff_main', isCliffOverlay: true, cliffPass: 'walls', elevationZ: 1, sortKey: 10 },
            { tx: 1, ty: 3, tilesetId: 'ts_cliff_main', isCliffOverlay: true, cliffPass: 'walls', elevationZ: 1, sortKey: 11 },
            { tx: 2, ty: 3, tilesetId: 'ts_cliff_ice',  isCliffOverlay: true, cliffPass: 'walls', elevationZ: 1, sortKey: 12 },
            { tx: 1, ty: 1, tilesetId: 'ts_cliff_main', isCliffOverlay: true, cliffPass: 'tops',  elevationZ: 1, sortKey: 20,
              subQuads: [null, null, null, { tx: 1, ty: 1, tilesetId: 'ts_cliff_main' }] },
            { tx: 1, ty: 1, tilesetId: 'ts_cliff_ice',  isCliffOverlay: true, cliffPass: 'tops',  elevationZ: 1, sortKey: 21 },
            { tx: 0, ty: 1, tilesetId: 'ts_cliff_main', isCliffOverlay: true, cliffPass: 'tops',  elevationZ: 1, sortKey: 22 },
            { tx: 1, ty: 5, tilesetId: 'ts_cliff_main', isCliffOverlay: true, cliffPass: 'tops_decor', isElevatedGround: true, elevationZ: 1, sortKey: 30 },
            { tx: 2, ty: 5, tilesetId: 'ts_cliff_main', isCliffOverlay: true, cliffPass: 'tops_decor', isElevatedGround: true, elevationZ: 1, sortKey: 31 }
        ]
    };
    for (const isPre of [false, true]) {
        const overflowSynth = cliffElevation.buildSynthesizedCliffLayersForExport(state.mapLayers[0], meta16, {
            isPreExpanded: isPre,
            resolveTsMeta: (id) => meta16.get(id).meta
        });
        const expectedOrder = [
            '__tw_z1_walls', '__tw_z1_walls_b', '__tw_z1_walls_3',
            '__tw_z1_tops', '__tw_z1_tops_b', '__tw_z1_tops_3',
            '__tw_z1_tops_decor', '__tw_z1_tops_decor_2'
        ];
        let lastIdx = -1;
        for (const suf of expectedOrder) {
            const idx = overflowSynth.findIndex(l => l.name.endsWith(suf));
            assert.ok(idx > lastIdx, `isPreExpanded=${isPre}: Expected ${suf} at index > ${lastIdx}, got ${idx}`);
            lastIdx = idx;
        }
    }
    state.mapLayers[0].data[9][0] = autotile.getDualGridTileForCell(0, 0, 9, 'at_grass_dirt');

    // Multi-tier + multi-style terrace seam (`TL=(Granite,2), TR=(Ice,2), BL=(Granite,1), BR=(Ice,1)`)
    // AND multi-style `grid_7` inner-crease cutout (`TL=Granite, TR=Ice, BL=Granite, BR=0`):
    for (let vy = 0; vy <= 12; vy++) state.mapLayers[0].elevationVertices[vy].fill(0);
    state.mapLayers[0].elevationVertices[2][2] = cliffElevation.packElevationVertex(styleGranite, 2);
    state.mapLayers[0].elevationVertices[2][3] = cliffElevation.packElevationVertex(styleIce, 2);
    state.mapLayers[0].elevationVertices[3][2] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[3][3] = cliffElevation.packElevationVertex(styleIce, 1);
    const terraceSeamZ1 = cliffElevation.resolveCliffOverlaysForCell(state.mapLayers[0], 2, 2, null)
        .filter(o => o.cliffPass === 'tops' && o.elevationZ === 1);
    assert.strictEqual(terraceSeamZ1.length, 2);
    assert.strictEqual(terraceSeamZ1[0].halfCrop, 'left', 'Multi-tier Z=2->Z=1 vertical seam must halfCrop="left" Granite on Z=1 terrace');
    assert.strictEqual(terraceSeamZ1[1].halfCrop, 'right', 'Multi-tier Z=2->Z=1 vertical seam must halfCrop="right" Ice on Z=1 terrace');

    state.mapLayers[0].elevationVertices[5][7] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[5][8] = cliffElevation.packElevationVertex(styleIce, 1);
    state.mapLayers[0].elevationVertices[6][7] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[6][8] = 0; // `grid_7` with Granite left half (TL+BL) & Ice right half (TR+BR)
    const creaseSeamOvs = cliffElevation.resolveCliffOverlaysForCell(state.mapLayers[0], 7, 5, null)
        .filter(o => o.cliffPass === 'tops' && o.elevationZ === 1);
    assert.strictEqual(creaseSeamOvs.length, 2);
    assert.strictEqual(creaseSeamOvs[0].halfCrop, 'left', 'Multi-style grid_7 (Granite left, Ice right) must halfCrop="left" Granite grid_7');
    assert.strictEqual(creaseSeamOvs[1].halfCrop, 'right', 'Multi-style grid_7 (Granite left, Ice right) must halfCrop="right" Ice grid_7');

    // Horizontal seam on `grid_10` West Side Rim (`TL=0, TR=Granite, BL=0, BR=Ice` at cell col=9, row=5):
    state.mapLayers[0].elevationVertices[5][10] = cliffElevation.packElevationVertex(styleGranite, 1);
    state.mapLayers[0].elevationVertices[6][10] = cliffElevation.packElevationVertex(styleIce, 1);
    const westRimSeamOvs = cliffElevation.resolveCliffOverlaysForCell(state.mapLayers[0], 9, 5, null)
        .filter(o => o.cliffPass === 'tops' && o.elevationZ === 1);
    assert.strictEqual(westRimSeamOvs.length, 2);
    assert.ok(Array.isArray(westRimSeamOvs[1].subQuads) && westRimSeamOvs[1].subQuads[3] &&
        !westRimSeamOvs[1].subQuads[0] && !westRimSeamOvs[1].subQuads[1] && !westRimSeamOvs[1].subQuads[2],
        'Multi-style grid_10 West Side Rim must crop Ice grid_10 onto BR quadrant via subQuads without rounded grid_8 artifact');

    // Z=3, H=3 ridge right at the southern map border (`row = mapHeight - 1 = 11`) + .tmj & PNG export
    cliffHud.setCliffBrushHeight(3);
    state.mapLayers[0].elevationVertices[10][5] = cliffElevation.packElevationVertex(styleGranite, 3);
    state.mapLayers[0].elevationVertices[10][6] = cliffElevation.packElevationVertex(styleIce, 3);
    cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);
    assert.ok(state.mapLayers[0].data[11][5].overlays.length >= 2, 'Southern-border Z=3 wall must truncate cleanly at mapHeight-1 without OOB');
    downloads.length = 0;
    exportImport.exportTiledTMJ('south_border_z3.tmj');
    assert.strictEqual(downloads.length, 1);
    exportImport.exportPNG();
    cliffHud.setCliffBrushHeight(2);
    console.log('  ✔ Ground Grass swatch safety, multi-style halfCrop walls, and Z=3 (H=3) southern border verified!\n');

    // =========================================================================
    // TEST 17: Upper Transparent Layer Preserved Across Resize & Pre-Expanded TMJ Round-Trip
    // =========================================================================
    console.log('▶ TEST 17: Upper Transparent Layer ("Details Layer") Resize & Pre-Expanded TMJ Round-Trip');
    setupCleanCliffProject(10, 10, true);
    state.activeLayerIndex = 1;
    viewport.applyCliffSculptPoints([{ col: 4, row: 3 }], true, false);
    assert.strictEqual(state.mapLayers[1].isDualGrid, undefined, 'Sculpting cliff on empty upper layer must NOT mark layer as ground Dual-Grid');

    // 17A. Resize 10x10 -> 12x12 must keep non-cliff cells on Layer 1 `null`!
    document.getElementById('map-width-input').value = '12';
    document.getElementById('map-height-input').value = '12';
    document.getElementById('btn-resize-map').click();
    assert.strictEqual(state.mapLayers[1].data[0][0], null, 'Map resize must NOT flood transparent upper layer with opaque Grass');
    assert.strictEqual(state.mapLayers[1].data[11][11], null, 'Newly expanded upper-layer cells must remain null');
    assert.strictEqual(state.mapLayers[1].data[3][4].isOverlayOnly, true, 'Upper-layer cliff cells must remain isOverlayOnly after resize');

    // 17B. exportPreExpandedTMJ + importMapJSON must keep upper-layer parent base GIDs = 0 and re-imported non-cliff cells `null`!
    downloads.length = 0;
    exportImport.exportPreExpandedTMJ('upper_transparent_pre.tmj');
    const upperPreTmj = JSON.parse(downloads[0].content);
    const rawDetailsPre = upperPreTmj.layers.find(l => l.name === state.mapLayers[1].name);
    assert.ok(rawDetailsPre && rawDetailsPre.data.every(gid => gid === 0),
        'Pre-expanded upper transparent layer base data must stay 100% transparent (all 0 GIDs)!');
    await exportImport.importMapJSON(JSON.stringify(upperPreTmj));
    assert.strictEqual(state.mapLayers[1].data[0][0], null,
        'Re-importing Pre-Expanded TMJ must NOT flood transparent upper layer with opaque Grass!');
    assert.strictEqual(state.mapLayers[1].data[3][4].isOverlayOnly, true,
        'Re-importing Pre-Expanded TMJ must restore upper-layer cliff as isOverlayOnly!');
    console.log('  ✔ Upper transparent layer stays 100% transparent across Resize and Pre-Expanded TMJ round-trip!\n');

    // =========================================================================
    // TEST 18: Static Stamps, Bucket, AnimTile & Eraser on Plateaus & Under Cliffs
    // =========================================================================
    console.log('▶ TEST 18: Static Stamps, Bucket, AnimTile & Eraser on Elevated Plateaus (Pixel + TMJ Verified)');
    setupCleanCliffProject(12, 12, true);
    state.activeLayerIndex = 0;
    tools.selectTool('cliff');
    viewport.applyCliffSculptPoints([
        { col: 3, row: 3 }, { col: 4, row: 3 },
        { col: 3, row: 4 }, { col: 4, row: 4 }
    ], true, false);
    // Cell `(4, 4)` has all 4 corners = Z=1 (`bitmask === 15`, `grid_15` opaque plateau interior)
    tools.selectTool('paint');
    state.selectedStamp = { col: 3, row: 5, width: 1, height: 1 }; // rgb(148, 163, 184) Static Bridge/Prop
    viewport.applyTool(4, 4);

    // Render cell `(4, 4)` via `rendering.renderTileLayerRegion` onto real `@napi-rs/canvas`
    // and assert static stamp pixels (`rgb(148, 163, 184)`) appear ON TOP OF opaque `grid_15`!
    const platStampCanvas = createCanvas(32, 32);
    const platStampCtx = platStampCanvas.getContext('2d');
    const tsMap18 = new Map([[state.tilesets[0].id, state.tilesets[0]]]);
    rendering.renderTileLayerRegion(platStampCtx, 0, state.mapLayers[0], 4, 4, 4, 4, 4 * 32, 4 * 32, tsMap18, state.tilesets[0], new Map(), 0);
    const platPx = platStampCtx.getImageData(16, 16, 1, 1).data;
    assert.strictEqual(platPx[0], 148, 'Static stamp painted on Z=1 plateau MUST render visibly ABOVE grid_15 (expected R=148)');
    assert.strictEqual(platPx[1], 163);
    assert.strictEqual(platPx[2], 184);

    // Export .tmj and confirm `(4, 4)` is emitted into `__tw_z1_tops_decor` AFTER `__tw_z1_tops`!
    downloads.length = 0;
    exportImport.exportTiledTMJ('plateau_static.tmj');
    const platTmj = JSON.parse(downloads[0].content);
    const idxTop18 = platTmj.layers.findIndex(l => l.name.endsWith('__tw_z1_tops'));
    const idxDecor18 = platTmj.layers.findIndex(l => l.name.endsWith('__tw_z1_tops_decor'));
    assert.ok(idxTop18 >= 0 && idxDecor18 > idxTop18, 'Exported .tmj must place static plateau stamp in __tw_z1_tops_decor above __tw_z1_tops');
    assert.ok(platTmj.layers[idxDecor18].data[4 * 12 + 4] > 0, '__tw_z1_tops_decor must contain non-zero GID at (4,4)');

    // Erase `[E]` on `(4, 4)` must remove the static stamp while preserving the `Z=1` cliff plateau (`isOverlayOnly: true`)!
    tools.selectTool('erase');
    viewport.applyTool(4, 4);
    assert.ok(state.mapLayers[0].data[4][4] && state.mapLayers[0].data[4][4].overlays.some(o => o.slotKey === 'grid_15'),
        'Eraser [E] must remove static tile without punching a hole through live Z=1 cliff overlays!');

    // AnimTile painted at cliff foot `(col=4, row=6)` (`wall_base_c`) must preserve cliff base shadow overlay!
    state.animatedTiles = [{
        id: 'anim_water',
        name: 'Water',
        tilesetId: 'ts_cliff_main',
        frameDurationMs: 200,
        frames: [{ tx: 2, ty: 5 }, { tx: 1, ty: 5 }]
    }];
    state.activeAnimTileId = 'anim_water';
    tools.selectTool('animtile');
    viewport.applyTool(4, 6);
    assert.ok(state.mapLayers[0].data[6][4].animTileId === 'anim_water' &&
        Array.isArray(state.mapLayers[0].data[6][4].overlays) &&
        state.mapLayers[0].data[6][4].overlays.some(o => o.isCliffOverlay),
        'Painting Animated Tile at cliff foot must preserve overhanging cliff base/wall overlays!');
    console.log('  ✔ Static plateau stamps, .tmj tops_decor, Eraser hole-prevention, and AnimTile cliff foot verified!\n');

    // =========================================================================
    // TEST 19: Narrow 1-Vertex Canyon Occlusion (`vy=[2,0,1,1]`, H=2) & Terrace Rim Decor
    // =========================================================================
    console.log('▶ TEST 19: Narrow 1-Vertex Canyon Foreground Occlusion & Terrace Rim Road Continuity');
    setupCleanCliffProject(12, 12, true);
    const canLayer = state.mapLayers[0];
    // Column `vx = 4..5`: `vy=1` is Z=2, `vy=2` is Z=0 (1-vertex narrow canyon!), `vy=3..6` is Z=1, with `unitH = 2`!
    canLayer.elevationVertices[1][4] = cliffElevation.packElevationVertex(0, 2);
    canLayer.elevationVertices[1][5] = cliffElevation.packElevationVertex(0, 2);
    canLayer.elevationVertices[2][4] = 0;
    canLayer.elevationVertices[2][5] = 0;
    for (let vy = 3; vy <= 6; vy++) {
        canLayer.elevationVertices[vy][4] = cliffElevation.packElevationVertex(0, 1);
        canLayer.elevationVertices[vy][5] = cliffElevation.packElevationVertex(0, 1);
    }
    cliffElevation.refreshLayerElevationCells(canLayer, 0);

    // At `row = 2` (`grid_12` North Rim of South Z=1) AND `row = 3` (`grid_15` Interior of South Z=1),
    // the Northern Z=2 wall MUST sort BEFORE (`<`) the Southern Z=1 foreground cliff!
    for (const checkRow of [2, 3]) {
        const ovs = canLayer.data[checkRow][4].overlays;
        const wallIdx = ovs.findIndex(o => o.cliffPass === 'walls');
        const southTopIdx = ovs.findIndex(o => o.cliffPass === 'tops' && o.elevationZ === 1);
        assert.ok(wallIdx >= 0 && southTopIdx > wallIdx,
            `Row ${checkRow}: Southern Z=1 foreground cliff (idx ${southTopIdx}) MUST occlude Northern Z=2 canyon wall (idx ${wallIdx})!`);
    }
    const canyonExport = cliffElevation.buildSynthesizedCliffLayersForExport(canLayer, new Map([['ts_cliff_main', { firstgid: 1, columns: 8 }]]));
    const z1WallsIdx = canyonExport.findIndex(l => l.name.endsWith('__tw_z1_walls'));
    const z1TopsIdx = canyonExport.findIndex(l => l.name.endsWith('__tw_z1_tops'));
    assert.ok(z1WallsIdx >= 0 && z1TopsIdx > z1WallsIdx,
        'Narrow canyon .tmj sub-layers must clamp occluded northern wall into __tw_z1_walls BEFORE __tw_z1_tops!');

    // 19B. Narrow canyon where Southern foreground ridge (`vy=3`, Z=1 Ice) ALSO drops to `Z=0` at `vy=4`
    // while Northern background cliff (`vy=1`, Z=3 Granite) casts a 6-row sheer wall reaching `row=4,5`:
    // Southern Ice's front wall MUST occlude Northern Granite's canyon wall on BOTH Canvas2D and .tmj!
    const iceTs19 = buildTestSpritesheet(true);
    state.tilesets.push({
        id: 'ts_ice_19', name: 'ice19', filename: 'ice19.png', image: iceTs19, dataUrl: iceTs19.toDataURL('image/png'),
        imagewidth: 256, imageheight: 192, tilewidth: 32, tileheight: 32, columns: 8, tilecount: 48, firstgid: 49, tileProperties: {}
    });
    state.autotiles.push({
        id: 'at_ice_19', name: 'Ice 19', mode: 'cliff_6x5', isCliff: true, tilesetId: 'ts_ice_19',
        mat1Name: 'Glacier', mat2Name: 'Ice Wall', mapping: Object.assign({}, state.autotiles[1].mapping)
    });
    state.structureRevision++;
    cliffElevation.invalidateElevationCaches();
    const sGran19 = cliffElevation.getStyleIdxForAutotile('at_cliff_6x5');
    const sIce19 = cliffElevation.getStyleIdxForAutotile('at_ice_19');
    for (let vy = 0; vy <= 12; vy++) canLayer.elevationVertices[vy].fill(0);
    canLayer.elevationVertices[1][4] = cliffElevation.packElevationVertex(sGran19, 3);
    canLayer.elevationVertices[1][5] = cliffElevation.packElevationVertex(sGran19, 3);
    canLayer.elevationVertices[2][4] = 0;
    canLayer.elevationVertices[2][5] = 0;
    canLayer.elevationVertices[3][4] = cliffElevation.packElevationVertex(sIce19, 1);
    canLayer.elevationVertices[3][5] = cliffElevation.packElevationVertex(sIce19, 1);
    cliffElevation.refreshLayerElevationCells(canLayer, 0);
    for (const wRow of [4, 5]) {
        const wOvs = canLayer.data[wRow][4].overlays.filter(o => o.cliffPass === 'walls');
        assert.strictEqual(wOvs.length, 2, `Canyon row ${wRow} must contain both background and foreground walls`);
        assert.strictEqual(wOvs[0].autotileId, 'at_cliff_6x5', `Row ${wRow} background Granite wall must draw FIRST`);
        assert.strictEqual(wOvs[1].autotileId, 'at_ice_19', `Row ${wRow} foreground Ice wall must draw SECOND (occluding Granite)`);
    }
    const canyonWallSynth = cliffElevation.buildSynthesizedCliffLayersForExport(canLayer, new Map([
        ['ts_cliff_main', { firstgid: 1, columns: 8 }],
        ['ts_ice_19', { firstgid: 49, columns: 8 }]
    ]));
    const cwA = canyonWallSynth.findIndex(l => l.name.endsWith('__tw_z1_walls'));
    const cwB = canyonWallSynth.findIndex(l => l.name.endsWith('__tw_z1_walls_b'));
    assert.ok(cwA >= 0 && cwB > cwA, 'Canyon foreground/background walls must emit __tw_z1_walls < __tw_z1_walls_b');
    assert.ok(canyonWallSynth[cwA].data[4 * 12 + 4] < 49 && canyonWallSynth[cwB].data[4 * 12 + 4] >= 49,
        'Canyon .tmj at (4,4) must place Granite (<49) in __tw_z1_walls and foreground Ice (>=49) in __tw_z1_walls_b!');

    // Paint Dirt on Tier 1 terrace cell `(col=7, row=4)` right next to a Tier 2 West Rim (`v = [1, 2, 1, 2]`)!
    const dirtMat19 = state.materials.find(m => m.name === 'Dirt');
    for (let vy = 4; vy <= 5; vy++) {
        canLayer.elevationVertices[vy][7] = cliffElevation.packElevationVertex(0, 1);
        canLayer.elevationVertices[vy][8] = cliffElevation.packElevationVertex(0, 2);
        canLayer.terrainVertices[vy][7] = dirtMat19.vertexVal;
        canLayer.terrainVertices[vy][8] = dirtMat19.vertexVal;
    }
    const adjRimCell = autotile.getDualGridTileForCell(0, 7, 4, 'at_grass_dirt');
    const iZ1Top = adjRimCell.overlays.findIndex(o => o.slotKey === 'grid_15' && o.elevationZ === 1);
    const iZ1Decor = adjRimCell.overlays.findIndex(o => o.isElevatedGround && o.elevationZ === 1);
    const iZ2Rim = adjRimCell.overlays.findIndex(o => o.slotKey === 'grid_10' && o.elevationZ === 2);
    assert.ok(iZ1Top >= 0 && iZ1Decor > iZ1Top && iZ2Rim > iZ1Decor,
        'Elevated Dirt Road on Z=1 must sort above Z=1 grid_15 and below Z=2 grid_10 rim without getting chopped off!');
    console.log('  ✔ Narrow 1-vertex canyon occlusion and Z=1 -> Z=2 rim road continuity verified!\n');

    // =========================================================================
    // TEST 20: Wall Height Resize (`1x -> 3x`) Undo/Redo Zero-Debris Invariant
    // =========================================================================
    console.log('▶ TEST 20: Wall Height Resize (1x -> 3x) Undo/Redo Zero-Debris Invariant');
    setupCleanCliffProject(12, 12, true);
    cliffHud.setCliffBrushHeight(1);
    history.clearHistory();

    history.beginHistoryTransaction('cliff');
    viewport.applyCliffSculptPoints([{ col: 4, row: 2 }], true, false);
    history.commitHistoryTransaction();

    // Switch wall height from `1x` to `3x` (extends wall down to `row = 6`), then Undo twice!
    cliffHud.setCliffBrushHeight(3);
    assert.ok(state.mapLayers[0].data[6][4].overlays && state.mapLayers[0].data[6][4].overlays.length > 0,
        '3x wall height must extrude base onto row 6');

    history.undo(); // Undo `1x -> 3x` height change
    assert.strictEqual(state.cliffBrushHeight, 1, 'First Undo must restore cliffBrushHeight to 1');
    assert.strictEqual(Boolean(state.mapLayers[0].data[6][4].overlays && state.mapLayers[0].data[6][4].overlays.length), false,
        'First Undo must remove 3x wall overlays from row 6');

    history.undo(); // Undo initial `1x` cliff stroke
    for (let r = 0; r < 12; r++) {
        for (let c = 0; c < 12; c++) {
            const ovs = state.mapLayers[0].data[r][c] && state.mapLayers[0].data[r][c].overlays;
            assert.strictEqual(Boolean(ovs && ovs.length), false, `Cell (${c},${r}) must have zero leftover cliff debris after full Undo`);
        }
    }
    cliffHud.setCliffBrushHeight(2);
    console.log('  ✔ Wall height resize (1x -> 3x) Undo/Redo leaves zero orphan wall debris!\n');

    // =========================================================================
    // TEST 21: Streamlined Single-Canonical 6x5 Diorama Wizard & Highland Asset Check
    // =========================================================================
    console.log('▶ TEST 21: Streamlined 6x5 Diorama-Only Wizard & Highland Asset Mapping');
    const htmlSource = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
    assert.strictEqual(htmlSource.includes('btn-terrain-auto-cliff6x5-dg'), false, '6x5 Dual-Grid Top button must be removed from index.html');
    assert.strictEqual(htmlSource.includes('btn-terrain-auto-cliff7x6'), false, 'Legacy 7x6 button must be removed from index.html');
    assert.strictEqual(htmlSource.includes('material-card-lowerground'), false, 'Legacy Material 3 Lower Ground card must be removed from index.html');
    assert.strictEqual(htmlSource.includes('btn-terrain-auto-cliff6x5'), true, 'Auto 6x5 Diorama button must exist in index.html');
    assert.strictEqual(htmlSource.includes('btn-terrain-download-cliff-template'), true, '6x5 Guide PNG button must exist in index.html');

    // Load real `highland_cliff_6x5` sheet and verify 1-click Auto 6x5 Diorama maps all 29 painted slots + grid_0!
    const { createHighlandCliff6x5Canvas } = require('./generate_cliff_6x5_tileset.js');
    const realCliffCanvas = createHighlandCliff6x5Canvas();
    realCliffCanvas.naturalWidth = 192;
    realCliffCanvas.naturalHeight = 160;
    state.tilesets[0].image = realCliffCanvas;
    state.tilesets[0].imagewidth = 192;
    state.tilesets[0].imageheight = 160;
    state.tilesets[0].columns = 6;
    wizard.applyCliff6x5PresetAt(0, 0);
    assert.strictEqual(Object.keys(state.terrainMapping).length, 30, 'Auto 6x5 Diorama on highland_cliff_6x5.png must map all 30 slots (including populated Col-5 variations)');
    console.log('  ✔ Streamlined 6x5 Diorama-only wizard UI and highland_cliff_6x5.png 1-click mapping verified!\n');

    // =========================================================================
    // TEST 22: 5-Predicate `isRedundantBaseTerrainFillTile` Guard (`RT-13`)
    // =========================================================================
    console.log('▶ TEST 22: 5-Predicate Lowland Base-Fill Suppression vs. Desert Oasis Preservation (RT-13)');
    {
        setupCleanCliffProject(10, 10, false);
        const guardLayer22 = state.mapLayers[0];
        const baseMat22 = state.materials.find(m => m && m.vertexVal === 0);
        const cliffAuto22 = state.autotiles.find(a => a && a.isCliff);
        assert.ok(baseMat22 && cliffAuto22, 'Base Grass material and Cliff autotile must exist');

        // Sculpt a 2x2 Z=1 plateau at c=3..4, r=3..4
        for (let vy = 3; vy <= 5; vy++) {
            for (let vx = 3; vx <= 5; vx++) {
                guardLayer22.elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
            }
        }
        // Simulate legacy un-autotiled lowland Grass cell `(tx=baseMat22.tx, ty=baseMat22.ty)` at (3,3)
        guardLayer22.data[3][3] = { tilesetId: baseMat22.tilesetId, tx: baseMat22.tx, ty: baseMat22.ty };
        cliffAuto22.mat1Name = 'Cliff Top';
        assert.strictEqual(cliffElevation.isRedundantBaseTerrainFillTile(guardLayer22, 3, 3, guardLayer22.data[3][3], cliffAuto22), true,
            'Un-autotiled base Grass on generic "Cliff Top" plateau must be flagged redundant');
        cliffAuto22.mat1Name = 'Grass';
        assert.strictEqual(cliffElevation.isRedundantBaseTerrainFillTile(guardLayer22, 3, 3, guardLayer22.data[3][3], cliffAuto22), true,
            'Un-autotiled base Grass on "Grass" cliff plateau must be flagged redundant');
        const suppressedOvs = cliffElevation.resolveCliffOverlaysForCell(guardLayer22, 3, 3, guardLayer22.data[3][3]);
        assert.strictEqual(suppressedOvs.some(o => o.cliffPass === 'tops_decor'), false,
            'Redundant lowland Grass MUST NOT emit into tops_decor over grid_15 / var_top_1');

        // Intentional Grass oasis stamped onto a Sandstone / Desert cliff (`mat1Name = 'Sandstone'`) MUST be preserved!
        cliffAuto22.mat1Name = 'Sandstone';
        assert.strictEqual(cliffElevation.isRedundantBaseTerrainFillTile(guardLayer22, 3, 3, guardLayer22.data[3][3], cliffAuto22), false,
            'Intentional Grass oasis tile stamped onto a Sandstone cliff plateau MUST NOT be suppressed');
        const oasisOvs = cliffElevation.resolveCliffOverlaysForCell(guardLayer22, 3, 3, guardLayer22.data[3][3]);
        assert.strictEqual(oasisOvs.some(o => o.cliffPass === 'tops_decor'), true,
            'Intentional Grass oasis on Sandstone plateau MUST emit into tops_decor');
    }
    console.log('  ✔ 5-predicate tops_decor guard verified for Grass/Cliff Top suppression and Sandstone oasis preservation!\n');

    // =========================================================================
    // TEST 23: Full 1x..6x Cliff Wall Extrusion, HUD Buttons, Wizard Preview & Undo
    // =========================================================================
    console.log('▶ TEST 23: Full 1x..6x Wall Extrusion Formula, HUD [1x..6x] Pills, 288px Wizard Preview & Undo');
    {
        assert.strictEqual(constants.MAX_CLIFF_WALL_HEIGHT, 6, 'MAX_CLIFF_WALL_HEIGHT must be 6');
        assert.deepStrictEqual(Array.from(constants.CLIFF_WALL_HEIGHTS), [1, 2, 3, 4, 5, 6]);
        for (let h = 1; h <= 6; h++) {
            assert.ok(htmlSource.includes(`id="btn-cliff-h${h}"`), `index.html must include #btn-cliff-h${h}`);
            assert.ok(htmlSource.includes(`id="btn-preview-h${h}"`), `index.html must include #btn-preview-h${h}`);
        }

        setupCleanCliffProject(14, 16, false);
        cliffHud.initCliffBrushHudUI();
        cliffHud.setCliffBrushHeight(1);
        history.clearHistory();

        history.beginHistoryTransaction('sculpt_1x_to_6x');
        viewport.applyCliffSculptPoints([{ col: 5, row: 2 }, { col: 6, row: 2 }], true, false);
        history.commitHistoryTransaction();

        // Click through every HUD height button 1x -> 2x -> 3x -> 4x -> 5x -> 6x and verify exact (H-1) mid + 1 base!
        for (let h = 1; h <= 6; h++) {
            document.getElementById(`btn-cliff-h${h}`).click();
            assert.strictEqual(state.cliffBrushHeight, h, `Clicking btn-cliff-h${h} must set cliffBrushHeight = ${h}`);
            // Lip is at row 3 (`vy=3 -> 4`); mid shaft spans `row = 4 .. 3 + (h - 1)`; base sits at `row = 3 + h`!
            for (let m = 1; m <= h - 1; m++) {
                const midOvs = state.mapLayers[0].data[3 + m][5] && state.mapLayers[0].data[3 + m][5].overlays;
                assert.ok(midOvs && midOvs.some(o => o.slotKey === 'wall_mid_c'),
                    `H=${h}x must emit wall_mid_c at row ${3 + m}`);
            }
            const baseOvs = state.mapLayers[0].data[3 + h][5] && state.mapLayers[0].data[3 + h][5].overlays;
            assert.ok(baseOvs && baseOvs.some(o => o.slotKey === 'wall_base_c'),
                `H=${h}x must emit wall_base_c at row ${3 + h}`);
            if (3 + h + 1 < 16) {
                const belowBase = state.mapLayers[0].data[3 + h + 1][5] && state.mapLayers[0].data[3 + h + 1][5].overlays;
                assert.strictEqual(Boolean(belowBase && belowBase.some(o => o.isCliffOverlay)), false,
                    `H=${h}x must NOT emit cliff overlays past base row ${3 + h}`);
            }
        }

        // Undo from 6x -> 5x -> ... -> 1x and verify taller wall rows are cleanly removed at every step!
        for (let prevH = 5; prevH >= 1; prevH--) {
            history.undo();
            assert.strictEqual(state.cliffBrushHeight, prevH, `Undo must step cliffBrushHeight back to ${prevH}`);
            const staleRow = state.mapLayers[0].data[3 + prevH + 1][5] && state.mapLayers[0].data[3 + prevH + 1][5].overlays;
            assert.strictEqual(Boolean(staleRow && staleRow.some(o => o.isCliffOverlay)), false,
                `Undo to ${prevH}x must clear previous ${prevH + 1}x base row ${3 + prevH + 1}`);
        }

        // Verify Terrain Wizard live cliff preview expands cleanly up to 9 rows (288px) at 6x!
        state.terrainWizardMode = 'cliff';
        wizard.initAutotileWizardUI();
        document.getElementById('btn-preview-h6').click();
        assert.strictEqual(state.cliffPreviewHeight, 6, 'Clicking btn-preview-h6 must set cliffPreviewHeight = 6');
        const prevCanvas = document.getElementById('terrain-preview-canvas');
        assert.strictEqual(prevCanvas.height, 9 * 32, '6x cliff preview canvas must expand to 9 tile rows (288px)');
    }
    console.log('  ✔ Full 1x..6x extrusion, HUD buttons, 288px 6x wizard preview, and multi-step Undo verified!\n');

    console.log('===============================================================');
    console.log('🎉 ALL 23/23 6x5 DIORAMA CLIFF & 2.5D ELEVATION TESTS PASSED!');
    console.log('===============================================================');
})().catch(err => {
    console.error('❌ Cliff 6x5 Test Suite Failed:', err);
    process.exit(1);
});

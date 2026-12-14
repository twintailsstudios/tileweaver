/**
 * @fileoverview Comprehensive End-to-End & Adversarial Verification Suite for:
 *   - Height-Scaled 16x16 Overhang Pockets (16px @ 1x, 48px @ 2x, 80px @ 3x) & 48px Rock Barrier Invariant
 *   - 48px Front-Clearance Cutline & Conditional Occlusion Sub-Layers (walls, lips, upper_walls, tops, tops_decor)
 *   - Multi-Face Cliff Stairs (South, East & West + Tapered Cabinet Side-Walls) & One-Way Jump Ledges
 *   - 3x Export/Import Idempotence, Sub-Quadrant Property Guard, and Static Object `inferredElevationZ`
 *   - Isomorphic Hybrid Physics (`TileWeaverPhaser` @ 144Hz Arcade + `TileWeaverCliffNav` @ 30Hz `server-loop.js`)
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createCanvas, Image: NapiImage } = require('@napi-rs/canvas');

console.log('===============================================================');
console.log('🧗 STARTING CLIFF NAV16, MULTI-FACE STAIRS & HYBRID PHYSICS SUITE');
console.log('===============================================================\n');

const ROOT_DIR = path.resolve(__dirname, '..');

// -----------------------------------------------------------------------------
// Headless DOM + Real @napi-rs/canvas Harness
// -----------------------------------------------------------------------------
const domElements = new Map();
const windowListeners = {};
const downloads = [];
const toastLog = [];

function createMockElement(id = '', tagName = 'DIV') {
    const tag = String(tagName || 'DIV').toUpperCase();
    if (tag === 'CANVAS') {
        const c = createCanvas(512, 512);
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
        c.getBoundingClientRect = () => {
            const w = c.width || 512;
            const h = c.height || 512;
            return { left: 0, top: 0, right: w, bottom: h, width: w, height: h };
        };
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
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 1024, bottom: 1024, width: 1024, height: 1024 })
    };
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
                    nImg.onload = () => {
                        if (nImg.width > 0 && nImg.height > 0) {
                            c.width = nImg.width;
                            c.height = nImg.height;
                            c.naturalWidth = nImg.width;
                            c.naturalHeight = nImg.height;
                            const ctx = c.getContext('2d');
                            ctx.clearRect(0, 0, c.width, c.height);
                            ctx.drawImage(nImg, 0, 0);
                        }
                        if (typeof c.onload === 'function') c.onload();
                    };
                    nImg.src = Buffer.from(val.slice('data:image/png;base64,'.length), 'base64');
                    return;
                } catch (_) {}
            }
            if (typeof c.onload === 'function') c.onload();
        }
    });
    return c;
};

// Load production modules in exact index.html script order
const moduleFiles = [
    'js/constants.js',
    'js/state.js',
    'js/utils/dom.js',
    'js/utils/toast.js',
    'js/utils/history.js',
    'js/engine/cliffTransitions.js',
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
    'js/ui/viewport.js'
];

for (const relPath of moduleFiles) {
    eval(fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf8'));
    if (relPath === 'js/utils/toast.js') {
        const origShowMsg = window.TileWeaver.toast.showMessage;
        window.TileWeaver.toast.showMessage = (msg, type) => {
            toastLog.push({ msg: String(msg || ''), type });
            if (origShowMsg) origShowMsg(msg, type);
        };
    }
}

// Intercept downloads
window.TileWeaver.exportImport.downloadFile = (content, filename, mimeType) => {
    downloads.push({ content, filename, mimeType });
};

// Load standalone Node/Phaser runtime modules
const CliffNav = require(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverCliffNav.js'));
const phaserPluginSrc = fs.readFileSync(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverPhaser.js'), 'utf8')
    .replace('export class TileWeaverPhaser', 'class TileWeaverPhaser') + '\nmodule.exports = { TileWeaverPhaser };';
const phaserMod = { exports: {} };
new Function('module', 'exports', 'require', phaserPluginSrc)(phaserMod, phaserMod.exports, require);
const { TileWeaverPhaser } = phaserMod.exports;

const constants = window.TileWeaver.constants;
const { state, initMapData } = window.TileWeaver.stateModule;
const history = window.TileWeaver.history;
const cliffTransitions = window.TileWeaver.cliffTransitions;
const cliffNavCompiler = window.TileWeaver.cliffNavCompiler;
const cliffElevation = window.TileWeaver.cliffElevation;
const autotile = window.TileWeaver.autotile;
const rendering = window.TileWeaver.rendering;
const exportImport = window.TileWeaver.exportImport;
const tools = window.TileWeaver.tools;
const header = window.TileWeaver.header;
const layerManager = window.TileWeaver.layerManager;
const swatches = window.TileWeaver.terrainSwatches;
const cliffHud = window.TileWeaver.cliffBrushHud;
const viewport = window.TileWeaver.viewport;

const { createHighlandCliff6x5Canvas } = require('./generate_cliff_6x5_tileset.js');

/**
 * Builds an 8x6 (256x192px) test spritesheet combining the real 6x5 Highland Cliff Diorama
 * in Rows 0..4 (Cols 0..5) + Ground/Water/Boulder tiles in Row 5.
 */
function buildCliffAndBiomeSheet() {
    const sheet = createCanvas(256, 192);
    const ctx = sheet.getContext('2d');
    const cliff6x5 = createHighlandCliff6x5Canvas();
    ctx.drawImage(cliff6x5, 0, 0);

    // Row 5: Ground biomes (Grass, Dirt, Water, Boulder)
    ctx.fillStyle = 'rgb(74, 158, 52)';  ctx.fillRect(0 * 32, 5 * 32, 32, 32); // (0,5) Grass
    ctx.fillStyle = 'rgb(194, 120, 56)'; ctx.fillRect(1 * 32, 5 * 32, 32, 32); // (1,5) Dirt
    ctx.fillStyle = 'rgb(37, 99, 235)';  ctx.fillRect(2 * 32, 5 * 32, 32, 32); // (2,5) Water
    ctx.fillStyle = 'rgb(71, 85, 105)';  ctx.fillRect(3 * 32, 5 * 32, 32, 32); // (3,5) Solid Boulder
    sheet.naturalWidth = 256;
    sheet.naturalHeight = 192;
    return sheet;
}

function resetCliffWorld(mapW = 16, mapH = 16) {
    state.mapWidth = mapW;
    state.mapHeight = mapH;
    state.TILE_SIZE = 32;
    state.cliffBrushHeight = 2;
    state.cliffSculptMode = 'raise';
    state.cliffEdgeMode = 'terrace';
    state.terrainBrushRadius = 1;
    state.projectProfile = 'ecological';

    const sheet = buildCliffAndBiomeSheet();
    const mapping6x5 = {};
    const mat6x5 = constants.CLIFF_DIORAMA_6X5_MATRIX;
    for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 6; c++) {
            mapping6x5[mat6x5[r][c]] = [{ tx: c, ty: r }];
        }
    }

    const dgGroundMapping = {};
    for (let i = 0; i < 16; i++) {
        dgGroundMapping[`grid_${i}`] = [{ tx: i === 0 ? 0 : 2, ty: 5 }];
    }

    state.tilesets = [{
        id: 'ts_world',
        name: 'highland_world',
        filename: 'highland_world.png',
        image: sheet,
        dataUrl: sheet.toDataURL('image/png'),
        imagewidth: 256,
        imageheight: 192,
        tilewidth: 32,
        tileheight: 32,
        columns: 8,
        tilecount: 48,
        firstgid: 1,
        margin: 0,
        spacing: 0,
        tileProperties: {
            '2_5': { name: 'Deep Water', passable: 'solid', aiMaterial: 'water_source' },
            '3_5': { name: 'Granite Boulder', passable: 'solid', aiMaterial: 'boulder' }
        }
    }];

    state.autotiles = [
        {
            id: 'at_grass_water',
            name: 'Grass Water',
            mode: 'dualgrid',
            isCliff: false,
            isWall: false,
            tilesetId: 'ts_world',
            mat1Name: 'Grass',
            mat2Name: 'Water',
            mapping: dgGroundMapping
        },
        {
            id: 'at_cliff_highland',
            name: 'Highland Cliff',
            mode: 'cliff_6x5',
            isCliff: true,
            isWall: false,
            tilesetId: 'ts_world',
            mat1Name: 'Grass',
            mat2Name: 'Limestone Cliff',
            mapping: mapping6x5
        }
    ];

    state.materials = [
        { id: 'mat_grass', name: 'Grass', vertexVal: 0, tx: 0, ty: 5, tilesetId: 'ts_world', priority: 0, isCliff: false, aiMaterial: 'ground', autotileIds: ['at_grass_water'] },
        { id: 'mat_water', name: 'Water', vertexVal: 1, tx: 2, ty: 5, tilesetId: 'ts_world', priority: 1, isCliff: false, aiMaterial: 'water_source', autotileIds: ['at_grass_water'] },
        { id: 'mat_cliff', name: 'Limestone Cliff', vertexVal: 2, tx: 1, ty: 1, tilesetId: 'ts_world', priority: 2, isCliff: true, aiMaterial: 'elevated_terrain', autotileIds: ['at_cliff_highland'] }
    ];

    cliffElevation.stampCliffAutotileProperties(state.autotiles[1], state.tilesets[0]);
    state.structureRevision = (state.structureRevision || 0) + 1;
    autotile.invalidateAutotileCaches();
    cliffElevation.invalidateElevationCaches();

    initMapData();
    history.clearHistory();
    rendering.initRenderingElements();
    header.initHeaderUI();
    cliffHud.initCliffBrushHudUI();
    viewport.initViewportUI();

    state.activeLayerIndex = 0;
    tools.selectTool('cliff');
}

/**
 * Simulates a single Phaser 3 Arcade Physics frame (`collideSpriteVsTilemapLayer`) using the exact
 * `processCallback` produced by `TileWeaverPhaser.createCliffCollider`.
 */
function stepPhaserArcadeClientFrame(cliffRuntime, entity, vx, vy, dtSec) {
    const nav = cliffRuntime.nav;
    const stSize = nav.subTileSize;
    const body = entity.body;

    const resolveAxis = (isX) => {
        const minSx = Math.max(0, Math.floor(body.x / stSize) - 1);
        const maxSx = Math.min(nav.width - 1, Math.floor((body.x + body.width) / stSize) + 1);
        const minSy = Math.max(0, Math.floor(body.y / stSize) - 1);
        const maxSy = Math.min(nav.height - 1, Math.floor((body.y + body.height) / stSize) + 1);

        for (let sy = minSy; sy <= maxSy; sy++) {
            for (let sx = minSx; sx <= maxSx; sx++) {
                const tLeft = sx * stSize;
                const tRight = tLeft + stSize;
                const tTop = sy * stSize;
                const tBot = tTop + stSize;

                if (body.x + body.width <= tLeft + 1e-5 || body.x >= tRight - 1e-5 ||
                    body.y + body.height <= tTop + 1e-5 || body.y >= tBot - 1e-5) {
                    continue;
                }

                const mockTile = {
                    x: sx, y: sy, index: 1,
                    collideUp: true, collideDown: true, collideLeft: true, collideRight: true
                };
                if (!cliffRuntime.processCallback(entity, mockTile)) continue;

                if (isX) {
                    if (vx > 0 && mockTile.collideLeft) {
                        body.x = tLeft - body.width;
                    } else if (vx < 0 && mockTile.collideRight) {
                        body.x = tRight;
                    }
                } else {
                    if (vy > 0 && mockTile.collideUp) {
                        body.y = tTop - body.height;
                    } else if (vy < 0 && mockTile.collideDown) {
                        body.y = tBot;
                    }
                }
            }
        }
    };

    // Sub-step if single-frame delta > 8px (matching Phaser Arcade `TILE_BIAS` / sub-step safety)
    const totalDx = vx * dtSec;
    const totalDy = vy * dtSec;
    const subSteps = Math.max(1, Math.ceil(Math.max(Math.abs(totalDx), Math.abs(totalDy)) / 8));
    for (let s = 0; s < subSteps; s++) {
        body.x += totalDx / subSteps;
        resolveAxis(true);
        body.y += totalDy / subSteps;
        resolveAxis(false);
        body.bottom = body.y + body.height;
        cliffRuntime.updateEntity(entity, { spriteHeight: entity.spriteHeight || 36 });
    }
}

(async () => {
    // =========================================================================
    // TEST 1: Schema Parity & Backward-Compatible Frozen Constants
    // =========================================================================
    console.log('▶ TEST 1: NAV16 Schema Parity & Frozen AI_MATERIAL_KEYS / 6x5 Matrix Integrity');
    assert.strictEqual(constants.AI_MATERIAL_KEYS.length, 12, 'AI_MATERIAL_KEYS must stay frozen at 12 entries');
    assert.strictEqual(constants.CLIFF_DIORAMA_6X5_MATRIX.length, 5, '6x5 Diorama matrix must stay 5 rows');
    assert.ok(Object.isFrozen(constants.NAV16_SCHEMA), 'NAV16_SCHEMA must be deep-frozen');
    assert.strictEqual(constants.NAV16_SCHEMA.TRANS_STAIR_SOUTH, CliffNav.NAV16.TRANS_STAIR_SOUTH);
    assert.strictEqual(constants.NAV16_SCHEMA.TRANS_STAIR_EAST, CliffNav.NAV16.TRANS_STAIR_EAST);
    assert.strictEqual(constants.NAV16_SCHEMA.TRANS_STAIR_WEST, CliffNav.NAV16.TRANS_STAIR_WEST);
    assert.strictEqual(constants.NAV16_SCHEMA.TRANS_LEDGE_SOUTH, CliffNav.NAV16.TRANS_LEDGE_SOUTH);
    assert.strictEqual(TileWeaverPhaser.CliffNav.NAV16.IN_SHADOW_BIT, 1 << 13);
    console.log('  ✔ NAV16 schema constants and frozen 6x5 / AI_MATERIAL registries verified!\n');

    // =========================================================================
    // TEST 2: Height-Scaled Overhang Pockets (1x..6x = 16px..176px) & 48px Barrier
    // =========================================================================
    console.log('▶ TEST 2: Height-Scaled Overhang Pockets (1x..6x = 16px..176px) & 48px Spine Barrier');
    for (const [unitH, expectedPocketSubRows, expectedPocketPx] of [
        [1, 1, 16],
        [2, 3, 48],
        [3, 5, 80],
        [4, 7, 112],
        [5, 9, 144],
        [6, 11, 176]
    ]) {
        // 2A. Test on a standard 7x7 plateau (`c=4..10, r=4..10` -> `vy=4..11, vx=4..11`) on a 20x24 world
        resetCliffWorld(20, 24);
        cliffHud.setCliffBrushHeight(unitH);
        const pts = [];
        for (let r = 4; r <= 10; r++) {
            for (let c = 4; c <= 10; c++) pts.push({ col: c, row: r });
        }
        viewport.applyCliffSculptPoints(pts, true, false);

        const nav = cliffNavCompiler.compileMapCliffNav16();
        const sxCenter = 6 * 2; // col=6, dx=0 (interior column of north rim)
        const syRim = 4 * 2 - 1; // vy=4 -> sy=7 (`r=3, dy=1`)
        const sxWestRim = 7;     // vx=4 (`col=3, dx=1`)
        const sxEastRim = 22;    // vx=11 (`col=11, dx=0`)

        // Above north rim (`sy = syRim - 1 = 6`): open Z=0 ground, NOT overhang
        const aboveRim = CliffNav.unpackNav16Word(nav.data[(syRim - 1) * nav.width + sxCenter]);
        assert.strictEqual(aboveRim.upperZ, 0);
        assert.strictEqual(aboveRim.lowerZ, 0);
        assert.strictEqual(aboveRim.upperBlocked, false);

        // Inside pocket: exact `expectedPocketSubRows` sub-rows (`16px / 48px / 80px`)
        let actualPocketRows = 0;
        for (let sy = syRim; sy < nav.height; sy++) {
            const w = CliffNav.unpackNav16Word(nav.data[sy * nav.width + sxCenter]);
            if (w.upperZ > w.lowerZ) {
                assert.strictEqual(w.upperZ, 1);
                assert.strictEqual(w.lowerZ, 0);
                assert.strictEqual(w.lowerBlocked, false, `H=${unitH}: Z=0 pocket sub-row ${sy} must be walkable`);
                assert.strictEqual(w.inShadow, true, `H=${unitH}: Overhang pocket must stamp IN_SHADOW=1`);
                actualPocketRows++;
            } else {
                break;
            }
        }
        assert.strictEqual(actualPocketRows, expectedPocketSubRows,
            `H=${unitH}x plateau must create exact ${expectedPocketPx}px (${expectedPocketSubRows} sub-row) walk-behind pocket!`);

        // Side rims inside northern pocket (`sy = syRim .. syRim + expectedPocketSubRows - 1`) MUST let Z=0 walk horizontally in/out,
        // while keeping Z=1 contained on the plateau (`sxWestRim - 1` / `sxEastRim + 1` blocked at Z=1)!
        for (let syP = syRim; syP < syRim + expectedPocketSubRows; syP++) {
            assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxWestRim, syP, 0), false, `H=${unitH}: West pocket rim (sx=${sxWestRim}, sy=${syP}) must NOT trap Z=0`);
            assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxEastRim, syP, 0), false, `H=${unitH}: East pocket rim (sx=${sxEastRim}, sy=${syP}) must NOT trap Z=0`);
            assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxWestRim, syP, 1), false, `H=${unitH}: West pocket rim must stay walkable at Z=1`);
            assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxWestRim - 1, syP, 1), true, `H=${unitH}: Z=1 must stay contained at West rim`);
            assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxEastRim + 1, syP, 1), true, `H=${unitH}: Z=1 must stay contained at East rim`);
        }
        // Side rims south of pocket (`sySouth = syRim + expectedPocketSubRows`): open outside 16px bevel, solid inside for Z=0!
        const sySouth = syRim + expectedPocketSubRows;
        assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxWestRim - 1, sySouth, 0), false, 'West side outside 16px bevel must be 100% open to Z=0');
        assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxWestRim, sySouth, 0), true, `H=${unitH}: West side south of pocket inside 16px bevel must block Z=0`);
        assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxEastRim, sySouth, 0), true, `H=${unitH}: East side south of pocket inside 16px bevel must block Z=0`);
        assert.strictEqual(CliffNav.isSubCellBlocked(nav, sxWestRim, sySouth, 1), false, 'West side inside 16px bevel must be walkable at Z=1');

        // Southern base (`lipRow = 11` -> `baseRow = 11 + unitH`): `dy=0` is solid rock, `dy=1` is walkable contact shadow!
        const baseRow = 11 + unitH;
        const baseRock = CliffNav.unpackNav16Word(nav.data[(baseRow * 2) * nav.width + sxCenter]);
        const baseShadow = CliffNav.unpackNav16Word(nav.data[(baseRow * 2 + 1) * nav.width + sxCenter]);
        assert.strictEqual(baseRock.upperBlocked, true, `H=${unitH}: wall_base dy=0 rock half-row must block Z=0`);
        assert.strictEqual(baseShadow.upperBlocked, false, `H=${unitH}: wall_base dy=1 shadow half-row must be walkable at Z=0`);
        assert.strictEqual(baseShadow.inShadow, true, `H=${unitH}: wall_base dy=1 shadow half-row must set IN_SHADOW=1`);

        // 2B. Extreme 1-Vertex-Thin Spine (`elev[5][4..9] = 1`, `elev[4]=0`, `elev[6]=0`):
        // Verify BOTH full `16px..176px` pocket AND exact `48px` (`3`-sub-row) solid rock barrier!
        resetCliffWorld(20, 24);
        cliffHud.setCliffBrushHeight(unitH);
        for (let vx = 4; vx <= 9; vx++) {
            state.mapLayers[0].elevationVertices[5][vx] = cliffElevation.packElevationVertex(0, 1);
        }
        cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);
        const spineNav = cliffNavCompiler.compileMapCliffNav16();
        const spineRimSy = 5 * 2 - 1; // sy = 9
        let spinePocket = 0;
        let syCursor = spineRimSy;
        while (syCursor < spineNav.height) {
            const uw = CliffNav.unpackNav16Word(spineNav.data[syCursor * spineNav.width + sxCenter]);
            if (uw.upperZ > uw.lowerZ) { spinePocket++; syCursor++; }
            else break;
        }
        let spineSolidRock = 0;
        while (syCursor < spineNav.height) {
            if (CliffNav.isSubCellBlocked(spineNav, sxCenter, syCursor, 0)) { spineSolidRock++; syCursor++; }
            else break;
        }
        assert.strictEqual(spinePocket, expectedPocketSubRows,
            `H=${unitH}x 1-vertex spine must still grant full ${expectedPocketPx}px pocket`);
        assert.strictEqual(spineSolidRock, 3,
            `H=${unitH}x 1-vertex spine MUST preserve exact 3 sub-rows (48px) of solid rock barrier to southern foot!`);
    }

    // 2C. Concave Northern L-Corners (`grid_13` & `grid_14`) smooth pocket check
    resetCliffWorld(14, 14);
    cliffHud.setCliffBrushHeight(1);
    // L-shape plateau leaving TR of (5,4) at Z=0 (`grid_13` at col=5, row=4: TL=1, TR=0, BL=1, BR=1)
    viewport.applyCliffSculptPoints([
        { col: 4, row: 4 }, { col: 4, row: 5 }, { col: 5, row: 5 }, { col: 6, row: 5 }
    ], true, false);
    const lNav = cliffNavCompiler.compileMapCliffNav16();
    // `grid_13` at `(col=5, row=4)`: `BR` (`sx=11, sy=9`) is below `TR=0 -> BR=1` -> must be an overhang pocket!
    const grid13BR = CliffNav.unpackNav16Word(lNav.data[9 * lNav.width + 11]);
    assert.strictEqual(grid13BR.upperZ, 1);
    assert.strictEqual(grid13BR.lowerZ, 0);
    assert.strictEqual(grid13BR.lowerBlocked, false, 'Concave northern L-corner (grid_13 BR) must allow smooth Z=0 overhang tuck');
    console.log('  ✔ 16px / 48px / 80px height-scaled pockets, 48px spine rock barrier, and concave L-corners verified!\n');

    // =========================================================================
    // TEST 3: Water Under Overhangs (`lowerBlocked = 1`) & Multi-Layer Cliffs
    // =========================================================================
    console.log('▶ TEST 3: Deep Water Behind Cliff (`lowerBlocked=1, upperBlocked=0`) & Multi-Layer Composition');
    resetCliffWorld(14, 14);
    cliffHud.setCliffBrushHeight(2);
    // Paint a Water river across `vy = 3..5` on Layer 0 (`Base Layer`)
    for (let vy = 3; vy <= 5; vy++) {
        for (let vx = 3; vx <= 8; vx++) {
            state.mapLayers[0].terrainVertices[vy][vx] = 1; // Water (`aiMaterial: 'water_source'`)
        }
    }
    cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

    // Sculpt a Z=1 cliff bridge/overhang on Layer 1 (`Details Layer`) spanning `c=4..6, r=4..6` over that river!
    state.activeLayerIndex = 1;
    viewport.applyCliffSculptPoints([
        { col: 4, row: 4 }, { col: 5, row: 4 }, { col: 6, row: 4 },
        { col: 4, row: 5 }, { col: 5, row: 5 }, { col: 6, row: 5 },
        { col: 4, row: 6 }, { col: 5, row: 6 }, { col: 6, row: 6 }
    ], true, false);
    state.activeLayerIndex = 0;

    const riverNav = cliffNavCompiler.compileMapCliffNav16();
    // Check sub-cell `(sx = 10, sy = 7)` (`col=5, row=3, dy=1` — northern overhang pocket over the river!)
    const overRiver = CliffNav.unpackNav16Word(riverNav.data[7 * riverNav.width + 10]);
    assert.strictEqual(overRiver.upperZ, 1);
    assert.strictEqual(overRiver.lowerZ, 0);
    assert.strictEqual(overRiver.upperBlocked, false, 'Dry Z=1 cliff top rim on Layer 1 must be walkable at Z=1');
    assert.strictEqual(overRiver.lowerBlocked, true, 'Deep Water on Layer 0 beneath overhang pocket MUST block Z=0 walkers!');
    assert.strictEqual(CliffNav.isSubCellBlocked(riverNav, 10, 7, 1), false);
    assert.strictEqual(CliffNav.isSubCellBlocked(riverNav, 10, 7, 0), true);
    console.log('  ✔ River-under-overhang (`lowerBlocked=1, upperBlocked=0`) and multi-layer composition verified!\n');

    // =========================================================================
    // TEST 4: 48px Cutline Sub-Layers (`lips` + `upper_walls`) & Phaser SubMap
    // =========================================================================
    console.log('▶ TEST 4: 48px Cutline (`walls < lips < Z0 < upper_walls < tops < decor < Z1`) & 32px->16px Phaser SubMap');
    resetCliffWorld(16, 18);
    cliffHud.setCliffBrushHeight(3); // 3x cliff (96px wall, 80px pocket!)
    // Sculpt BOTH a 1-vertex ridge at `vy=3, vx=3..5` (exercises `upper_walls`!) AND a 3x3 plateau at `c=8..10, r=4..6`
    for (let vx = 3; vx <= 5; vx++) {
        state.mapLayers[0].elevationVertices[3][vx] = cliffElevation.packElevationVertex(0, 1);
    }
    for (let vy = 4; vy <= 7; vy++) {
        for (let vx = 8; vx <= 11; vx++) {
            state.mapLayers[0].elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
        }
    }
    cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

    downloads.length = 0;
    exportImport.exportPreExpandedTMJ('cutline_pre.tmj');
    const cutPreTmj = JSON.parse(downloads[0].content);
    const getLayerBySuffix = (suf) => cutPreTmj.layers.find(l => l.name.endsWith(suf));

    const lWalls = getLayerBySuffix('__tw_z1_walls');
    const lLips  = getLayerBySuffix('__tw_z1_lips');
    const lUpper = getLayerBySuffix('__tw_z1_upper_walls');
    const lTops  = getLayerBySuffix('__tw_z1_tops');
    assert.ok(lWalls && lLips && lUpper && lTops, '3x cliff export must emit walls, lips, upper_walls, and tops sub-layers');

    // On the 1-vertex 3x ridge (`vx=4 -> sx=8`, `vy=3 -> lipRow=3`):
    // - `r=4` (`offset=1`, `sy=8,9`, `48..80px` above foot, inside 80px pocket!) -> MUST sit in `__tw_z1_upper_walls`!
    // - `r=5` (`offset=2`, `sy=10,11`, `16..48px` above foot!) -> MUST sit in `__tw_z1_walls`!
    assert.ok(lUpper.data[8 * cutPreTmj.width + 8] > 0, 'Upper wall_mid inside 80px 3x pocket must route to __tw_z1_upper_walls');
    assert.strictEqual(lWalls.data[8 * cutPreTmj.width + 8], 0, 'Upper wall_mid inside 80px pocket must NOT duplicate into __tw_z1_walls');
    assert.ok(lWalls.data[10 * cutPreTmj.width + 8] > 0, 'Lower wall_mid within 48px of foot must route to __tw_z1_walls');

    // On the 3x3 plateau (`c=8..10, r=4..6`):
    // - West Side Rim `grid_10` at `(col=7, row=6)` (`sy=12,13`, south of the 80px pocket `[sy=7..11]`) -> MUST route to `__tw_z1_lips`!
    // - West Side Rim `grid_10` at `(col=7, row=4)` (`sy=8,9`, inside the 80px NW pocket!) -> MUST stay in `__tw_z1_tops`!
    assert.ok(lLips.data[12 * cutPreTmj.width + 15] > 0, 'Side rim south of pocket must route to __tw_z1_lips (prevents quadruped tail guillotine)');
    assert.ok(lTops.data[8 * cutPreTmj.width + 15] > 0, 'Side rim inside NW overhang pocket must stay in __tw_z1_tops (occludes behind-cliff body)');

    // Verify `TileWeaverPhaser.createDualGridLayer` on a STANDARD `32x32` `.tmj` expands companion layers onto 16x16 `subMap`s!
    downloads.length = 0;
    exportImport.exportTiledTMJ('cutline_32.tmj');
    const cut32Tmj = JSON.parse(downloads[0].content);
    const createdSubMaps = [];
    const mockScene32 = {
        cache: { tilemap: { get: () => ({ data: cut32Tmj }) } },
        make: {
            tilemap: (cfg) => {
                createdSubMaps.push(cfg);
                return {
                    addTilesetImage: (name) => ({ name }),
                    createLayer: () => ({
                        depth: 0,
                        setDepth(d) { this.depth = d; },
                        setScale() {}
                    })
                };
            }
        }
    };
    const mockMap32 = { key: 'cut32', width: 16, height: 18, tileWidth: 32, tileHeight: 32, createLayer: () => null };
    const baseSubLayer = TileWeaverPhaser.createDualGridLayer(
        mockScene32,
        mockMap32,
        cut32Tmj.layers[0].name,
        [{ name: 'highland_world', id: 'ts_world', columns: 8, rows: 6, firstgid: 1 }],
        { depth: 0, elevationDepthStep: 100 }
    );
    assert.ok(baseSubLayer && baseSubLayer.companionCliffLayers.length >= 4, '32x32 .tmj must expand into 16x16 companion subMap layers');
    const dWalls = baseSubLayer.companionCliffLayers.find(l => l.cliffPass === 'walls').depth;
    const dLips  = baseSubLayer.companionCliffLayers.find(l => l.cliffPass === 'lips').depth;
    const dUpper = baseSubLayer.companionCliffLayers.find(l => l.cliffPass === 'upper_walls').depth;
    const dTops  = baseSubLayer.companionCliffLayers.find(l => l.cliffPass === 'tops').depth;
    const dZ0Front = TileWeaverPhaser.computeEntityDepth(7680, 0, 7680, { baseDepth: 0, elevationDepthStep: 100 });
    const dZ0Back  = TileWeaverPhaser.computeEntityDepth(0, 0, 7680, { baseDepth: 0, elevationDepthStep: 100 });
    const dZ1Top   = TileWeaverPhaser.computeEntityDepth(128, 1, 7680, { baseDepth: 0, elevationDepthStep: 100 });

    assert.ok(dWalls < dLips && dLips < dZ0Back && dZ0Front < dUpper && dUpper < dTops && dTops < dZ1Top,
        `Strict interleaved ordering failed: walls(${dWalls}) < lips(${dLips}) < Z0(${dZ0Back}..${dZ0Front}) < upper_walls(${dUpper}) < tops(${dTops}) < Z1(${dZ1Top})`);
    console.log('  ✔ 48px cutline pass routing, 7680px depth normalization, and 32px->16px Phaser SubMap expansion verified!\n');

    // =========================================================================
    // TEST 5: Multi-Face Stairs (S, E, W + Tapered Side-Walls), Ledges & Lifecycle
    // =========================================================================
    console.log('▶ TEST 5: Multi-Face Stairs (South, East, West + Tapered Side-Walls), Ledges, Resize & Undo/Redo');
    resetCliffWorld(18, 18);
    cliffHud.setCliffBrushHeight(2);

    // Sculpt a 5x5 Z=1 plateau at `c=6..10, r=4..8` (`vy=4..9, vx=6..11`)
    const mesaPts = [];
    for (let r = 4; r <= 8; r++) {
        for (let c = 6; c <= 10; c++) mesaPts.push({ col: c, row: r });
    }
    history.beginHistoryTransaction('sculpt_mesa');
    viewport.applyCliffSculptPoints(mesaPts, true, false);
    history.commitHistoryTransaction();

    // Activate Stairs mode via HUD button click
    document.getElementById('btn-cliff-mode-stairs').click();
    assert.strictEqual(state.cliffSculptMode, 'stairs');

    // 5A. Clicking Northern Back-Rim (`col=8, row=3`) must be rejected cleanly with informative toast!
    toastLog.length = 0;
    viewport.applyCliffSculptPoints([{ col: 8, row: 3 }], true, false);
    assert.strictEqual(state.mapLayers[0].cliffTransitions.length, 0, 'North back-rim must reject stairs');
    assert.ok(toastLog.some(t => t.msg.toLowerCase().includes('self-occluded')), 'North rim click must explain 3/4 occlusion');

    // 5B. Place South Stairs (`col=8, row=9`), East Stairs (`col=11, row=6`), and West Stairs (`col=5, row=6`)!
    // Wait: check exact rim coordinates of `vy=4..9, vx=6..11`:
    // - South Lip (`zTL=1, zTR=1, zBL=0, zBR=0`): `row = 9 - 0`? Let's check: `vy=9` has `z=1`, `vy=10` has `z=0` -> cell `row = 9`!
    // - East Rim (`zTL=1, zBL=1, zTR=0, zBR=0`): `vx=11` has `z=1`, `vx=12` has `z=0` -> cell `col = 11`, `row = 5`!
    // - West Rim (`zTR=1, zBR=1, zTL=0, zBL=0`): `vx=5` has `z=0`, `vx=6` has `z=1` -> cell `col = 5`, `row = 5`!
    history.beginHistoryTransaction('place_south_stair');
    viewport.applyCliffSculptPoints([{ col: 8, row: 9 }], true, false);
    history.commitHistoryTransaction();

    history.beginHistoryTransaction('place_east_stair');
    viewport.applyCliffSculptPoints([{ col: 11, row: 5 }], true, false);
    history.commitHistoryTransaction();

    history.beginHistoryTransaction('place_west_stair');
    viewport.applyCliffSculptPoints([{ col: 5, row: 5 }], true, false);
    history.commitHistoryTransaction();

    // Place South, East, and West Jump Ledges too (`btn-cliff-mode-ledge`)
    document.getElementById('btn-cliff-mode-ledge').click();
    assert.strictEqual(state.cliffSculptMode, 'ledge');
    viewport.applyCliffSculptPoints([{ col: 7, row: 9 }], true, false);  // South Ledge
    viewport.applyCliffSculptPoints([{ col: 11, row: 7 }], true, false); // East Ledge
    viewport.applyCliffSculptPoints([{ col: 5, row: 7 }], true, false);  // West Ledge

    assert.strictEqual(state.mapLayers[0].cliffTransitions.length, 6, 'Must hold 3 staircases + 3 jump ledges');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(8, 9), 1, 'South stair lip cell must report Passable (O = 1)');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(8, 10), 1, 'South stair shaft cell must report Passable (O = 1)');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(12, 5), 1, 'East stair tread cell must report Passable (O = 1)');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(12, 6), 2, 'East stair tapered southern stone side-wall must report Solid (X = 2)');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(4, 5), 1, 'West stair tread cell must report Passable (O = 1)');
    assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(4, 6), 2, 'West stair tapered southern stone side-wall must report Solid (X = 2)');

    // 5C. Real `@napi-rs/canvas` pixel verification of East & West tapered stone side-walls (with hover OFF)!
    state.showGrid = false;
    state.showPassability = false;
    state.hoverCol = -1;
    state.hoverRow = -1;
    rendering.resizeCanvases();
    rendering.drawMap();
    const mapCtx = document.getElementById('map-canvas').getContext('2d');
    // Sample East stair mid-tread `(col=12, row=5)` vs background `(col=15, row=5)` AND tapered side-wall `(col=12, row=6)`!
    const grassPx = Array.from(mapCtx.getImageData(15 * 32 + 16, 5 * 32 + 16, 1, 1).data);
    const eastStepPx = Array.from(mapCtx.getImageData(12 * 32 + 8, 5 * 32 + 16, 1, 1).data);
    const eastSideWallPx = Array.from(mapCtx.getImageData(12 * 32 + 8, 6 * 32 + 8, 1, 1).data);
    const westStepPx = Array.from(mapCtx.getImageData(4 * 32 + 24, 5 * 32 + 16, 1, 1).data);
    const westSideWallPx = Array.from(mapCtx.getImageData(4 * 32 + 24, 6 * 32 + 8, 1, 1).data);
    assert.strictEqual(eastStepPx[3], 255, 'East stair tread must render opaque stone pixels (alpha=255)');
    assert.strictEqual(eastSideWallPx[3], 255, 'East stair tapered southern side-wall must render opaque stone pixels at (12,6)');
    assert.strictEqual(westStepPx[3], 255, 'West stair mirrored tread must render opaque stone pixels at (4,5)');
    assert.strictEqual(westSideWallPx[3], 255, 'West stair mirrored tapered side-wall must render opaque stone pixels at (4,6)');
    assert.notDeepStrictEqual(eastStepPx, grassPx, 'East stair tread must render stone step pixels over background');
    assert.notDeepStrictEqual(eastSideWallPx, grassPx, 'East stair tapered southern side-wall must render stone pixels at (12,6)');
    assert.notDeepStrictEqual(westStepPx, grassPx, 'West stair mirrored tread must render stone step pixels at (4,5)');
    assert.notDeepStrictEqual(westSideWallPx, grassPx, 'West stair mirrored tapered side-wall must render stone pixels at (4,6)');

    // Verify Nav16 ALSO blocks Z=0 side-entry onto East/West raised stair steps from the south (`(12,6)` -> `sx=24, sy=12`)
    const sideWallNav = cliffNavCompiler.compileMapCliffNav16();
    assert.strictEqual(CliffNav.isSubCellBlocked(sideWallNav, 24, 12, 0), true,
        'East stair tapered southern side-wall (sx=24, sy=12) MUST block Z=0 walkers from side-entering raised steps');
    assert.strictEqual(CliffNav.isSubCellBlocked(sideWallNav, 9, 12, 0), true,
        'West stair tapered southern side-wall (sx=9, sy=12) MUST block Z=0 walkers from side-entering raised steps');

    // 5D. Wall Height Stretching (`2x -> 3x -> 2x`) + Undo/Redo + Clone + Flatten Auto-Prune
    cliffHud.setCliffBrushHeight(3);
    assert.ok(state.mapLayers[0].data[12][8].overlays.some(o => o.slotKey === 'stair_s_base'),
        'Switching Wall Height 2x -> 3x must stretch South Stairs base down to row 12');
    assert.ok(state.mapLayers[0].data[6][13].overlays.some(o => o.isTransitionOverlay),
        'Switching Wall Height 2x -> 3x must extend East Stairs tapered side-wall out to col 13');
    history.undo(); // Undo 2x -> 3x height change
    assert.strictEqual(state.cliffBrushHeight, 2);

    // Clone layer isolation
    const clonedLayer = layerManager.cloneLayerObject(state.mapLayers[0]);
    assert.strictEqual(clonedLayer.cliffTransitions.length, 6);
    clonedLayer.cliffTransitions.pop();
    assert.strictEqual(state.mapLayers[0].cliffTransitions.length, 6, 'Mutating cloned cliffTransitions must NOT affect source layer');

    // Undo / Redo delta transaction on West Stairs
    // (Note: 3 ledges weren't wrapped in transactions above, let's test explicit transaction toggle!)
    document.getElementById('btn-cliff-mode-stairs').click();
    history.beginHistoryTransaction('remove_west_stair');
    viewport.applyCliffSculptPoints([{ col: 5, row: 5 }], true, false); // Toggle off West Stairs
    history.commitHistoryTransaction();
    assert.strictEqual(state.mapLayers[0].cliffTransitions.length, 5, 'Clicking existing stairs must toggle them off');
    history.undo();
    assert.strictEqual(state.mapLayers[0].cliffTransitions.length, 6, 'Undo must restore toggled-off West Stairs');
    history.redo();
    assert.strictEqual(state.mapLayers[0].cliffTransitions.length, 5, 'Redo must re-remove West Stairs');
    history.undo(); // Back to all 6 transitions!

    // Flatten auto-prune: lowering `(col=8, row=8)` (`vy=9` drops to 0) must auto-prune the South Stair at `(8,9)`!
    cliffHud.setCliffSculptMode('lower');
    history.beginHistoryTransaction('lower_south_lip');
    viewport.applyCliffSculptPoints([{ col: 8, row: 8 }], true, false);
    history.commitHistoryTransaction();
    assert.strictEqual(state.mapLayers[0].cliffTransitions.some(t => t.col === 8 && t.row === 9), false,
        'Lowering/flattening host cliff lip MUST auto-prune orphaned staircase');
    history.undo();
    assert.strictEqual(state.mapLayers[0].cliffTransitions.some(t => t.col === 8 && t.row === 9), true,
        'Undoing cliff lower stroke MUST restore both the cliff lip AND its attached staircase!');
    console.log('  ✔ South/East/West stairs, tapered stone side-walls, 3x stretch, clone, Undo/Redo, and auto-prune verified!\n');

    // =========================================================================
    // TEST 6: 3x Round-Trip Idempotence, Sub-Quad Property Guard & Object Z
    // =========================================================================
    console.log('▶ TEST 6: 3x Export/Import Idempotence, [P1-4] Sub-Quad Property Guard & [P0-3] Object ElevationZ');
    // Add an `objectgroup` layer with a Tree on the Z=1 plateau `(8.5*32, 6.5*32)`, a Bush at Z=0 `(1*32, 1*32)`, and a Bird with explicit `elevationZ = 2`
    const envLayer = window.TileWeaver.stateModule.createNewLayerObject('environment', 'objectgroup');
    envLayer.objects.push(
        { id: 101, name: 'Plateau Oak', type: 'tree', x: 8 * 32, y: 6 * 32, width: 32, height: 32, custom: {} },
        { id: 102, name: 'Lowland Berry', type: 'bush', x: 1 * 32, y: 1 * 32, width: 32, height: 32, custom: {} },
        { id: 103, name: 'High Hawk', type: 'bird', x: 8 * 32, y: 6 * 32, width: 32, height: 32, custom: { elevationZ: 2 } }
    );
    state.mapLayers.push(envLayer);

    const expectedLayerCount = state.mapLayers.length; // 3 logical layers
    const expectedTsCount = state.tilesets.length;     // 1 logical tileset (`ts_world`)

    for (const exporter of ['native', 'tmj', 'preExpanded']) {
        for (let cycle = 1; cycle <= 3; cycle++) {
            downloads.length = 0;
            if (exporter === 'native') exportImport.exportNativeJSON();
            else if (exporter === 'tmj') exportImport.exportTiledTMJ(`rt_${cycle}.tmj`);
            else exportImport.exportPreExpandedTMJ(`rt_pre_${cycle}.tmj`);

            const payloadStr = downloads[0].content;
            const parsed = JSON.parse(payloadStr);

            if (exporter !== 'native') {
                // Verify companion transition tileset AND twCliffNav16 are present in exported file
                assert.ok(parsed.tilesets.some(t => t.properties && t.properties.some(p => p.name === '__twCompanionTransitionTs' && p.value === true)),
                    `${exporter} cycle ${cycle}: Exported map with stairs must embed companion transition tileset`);
                assert.ok(parsed.properties.some(p => p.name === 'twCliffNav16' && p.value),
                    `${exporter} cycle ${cycle}: Exported map must embed RLE16 twCliffNav16`);

                // Verify static object `inferredElevationZ` (`[P0-3]`)
                const expEnv = parsed.layers.find(l => l.name === 'environment');
                const oak = expEnv.objects.find(o => o.name === 'Plateau Oak');
                const berry = expEnv.objects.find(o => o.name === 'Lowland Berry');
                const hawk = expEnv.objects.find(o => o.name === 'High Hawk');
                assert.strictEqual(TileWeaverPhaser.resolveObjectElevationZ(null, oak), 1, 'Plateau Oak must carry inferredElevationZ = 1');
                assert.strictEqual(TileWeaverPhaser.resolveObjectElevationZ(null, berry), 0, 'Lowland Berry must carry inferredElevationZ = 0');
                assert.strictEqual(TileWeaverPhaser.resolveObjectElevationZ(null, hawk), 2, 'Explicit elevationZ = 2 must be preserved');

                if (exporter === 'preExpanded') {
                    // [Gap 3] Verify transparent TL quadrant (id=0) of `grid_8` (tx=0, ty=0) vs occupied BR quadrant (`dx=1, dy=1`)!
                    const worldTs = parsed.tilesets.find(t => t.name === 'highland_world');
                    const brId = (0 * 2 + 1) * worldTs.columns + (0 * 2 + 1); // BR of (0,0) `grid_8`
                    const brEntry = worldTs.tiles.find(t => t.id === brId);
                    assert.ok(brEntry && brEntry.properties.some(p => p.name === 'passable' && p.value === 'overhang'),
                        'Pre-expanded grid_8 occupied BR sub-quadrant must carry passable="overhang"');
                    // Verify `wall_mid_l` (tx=0, ty=3): unoccupied BL (`dx=0, dy=1`) must NOT be stamped!
                    const wallMidL_BL = (3 * 2 + 1) * worldTs.columns + (0 * 2 + 0);
                    assert.strictEqual(worldTs.tiles.find(t => t.id === wallMidL_BL), undefined,
                        'Pre-expanded wall_mid_l transparent left sub-quadrant must NOT receive solid rock properties');
                }
            }

            const analysis = exportImport.analyzeMapJSON(parsed);
            assert.strictEqual(analysis.layersCount, expectedLayerCount, `${exporter} cycle ${cycle}: analyzeMapJSON layersCount must stay ${expectedLayerCount}`);
            assert.strictEqual(analysis.requiredAssets.some(a => a.filename.includes('__tw_cliff_trans')), false,
                `${exporter} cycle ${cycle}: analyzeMapJSON must never prompt user for procedural companion sheet`);

            await exportImport.importMapJSON(payloadStr);
            assert.strictEqual(state.mapLayers.length, expectedLayerCount, `${exporter} cycle ${cycle}: Logical layers must stay ${expectedLayerCount}`);
            assert.strictEqual(state.tilesets.length, expectedTsCount, `${exporter} cycle ${cycle}: Logical tilesets must stay ${expectedTsCount}`);
            assert.strictEqual(state.mapLayers[0].cliffTransitions.length, 6, `${exporter} cycle ${cycle}: All 6 transitions must survive round-trip`);

            // [P1-4] Verify canonical 32x32 cliff `tileProperties` were NOT clobbered by empty BR sub-quadrants!
            const reimportedProps = state.tilesets[0].tileProperties;
            assert.strictEqual(reimportedProps['2_0']?.passable, 'overhang', `${exporter} cycle ${cycle}: grid_4 (2,0) passable="overhang" must survive Pre-Expanded re-import!`);
            assert.strictEqual(reimportedProps['2_2']?.aiMaterial, 'cliff_wall', `${exporter} cycle ${cycle}: grid_1 (2,2) aiMaterial="cliff_wall" must survive Pre-Expanded re-import!`);
        }
    }

    // Benchmark 240x240 (`alpha_map.json` scale: 230,400 sub-cells) RLE16 size & decode speed
    const bigArr = new Uint16Array(480 * 480);
    bigArr.fill(CliffNav.NAV16.UPPER_BLOCKED_BIT, 12000, 12480);
    const rleBig = cliffNavCompiler.encodeNav16RLE(bigArr, 480, 480, 16);
    const rleJson = JSON.stringify(rleBig);
    assert.ok(rleJson.length < 1024, `240x240 RLE16 payload should be ultra-compact (<1KB), got ${rleJson.length}B`);
    const t0 = Date.now();
    const decodedBig = CliffNav.decodeNav16(rleJson);
    const decodeMs = Date.now() - t0;
    assert.strictEqual(decodedBig.data.length, 480 * 480);
    assert.ok(decodeMs < 50, `240x240 RLE16 decode must run in <50ms, took ${decodeMs}ms`);
    console.log(`  ✔ 3x Native / TMJ / Pre-Expanded idempotence, [P1-4] property guard, [P0-3] object Z, and 240x240 RLE16 (${rleJson.length}B) verified!\n`);

    // =========================================================================
    // TEST 7: Hybrid 144Hz Phaser Arcade vs. 30Hz `server-loop.js` Physics Parity
    // =========================================================================
    console.log('▶ TEST 7: Hybrid 144Hz Phaser 3 Arcade Client vs. 30Hz `server-loop.js` Parity & Adversarial Edge Cases');
    downloads.length = 0;
    exportImport.exportPreExpandedTMJ('hybrid_sim.tmj');
    const simTmj = JSON.parse(downloads[0].content);

    const mockHybridScene = {
        cache: { tilemap: { get: () => ({ data: simTmj }) } },
        textures: { exists: () => false, createCanvas: () => ({ refresh: () => {} }) },
        make: {
            tilemap: (cfg) => ({
                addTilesetImage: () => ({}),
                createLayer: () => ({
                    visible: true,
                    setVisible(v) { this.visible = v; },
                    setCollision() {}
                })
            })
        },
        physics: { add: { collider: () => ({ active: true }) } }
    };
    const cliffRuntime = TileWeaverPhaser.createCliffCollider(mockHybridScene, { key: 'hybrid' }, []);
    const serverNav = CliffNav.decodeNav16(simTmj);
    assert.ok(cliffRuntime.nav && serverNav && cliffRuntime.collisionLayer.visible === false);

    // 7A. Plateau Rim Containment (`Z = 1` player sprinting North toward `row=3` drop-off — zero `gid=0` walk-off!)
    {
        const clientEnt = { z: 1, renderZ: 1, depth: 0, setDepth(d) { this.depth = d; }, body: { x: 9 * 32 + 6, y: 5 * 32, width: 20, height: 12 } };
        const serverBody = { x: 9 * 32 + 6, y: 5 * 32, width: 20, height: 12, z: 1 };
        for (let i = 0; i < 144; i++) stepPhaserArcadeClientFrame(cliffRuntime, clientEnt, 0, -240, 1 / 144);
        for (let i = 0; i < 30; i++) CliffNav.stepSweptAABB(serverNav, serverBody, 0, -240 * (1 / 30));
        // North rim of `vy=4` plateau begins at `sy=7` (`y = 7 * 16 = 112px`): both MUST stop cleanly at `y = 112`!
        assert.ok(Math.abs(clientEnt.body.y - 112) < 0.5, `144Hz client Z=1 player must stop at north rim y=112, got ${clientEnt.body.y}`);
        assert.ok(Math.abs(serverBody.y - 112) < 0.5, `30Hz server Z=1 player must stop at north rim y=112, got ${serverBody.y}`);
        assert.strictEqual(clientEnt.z, 1);
        assert.strictEqual(serverBody.z, 1);
    }

    // 7B. High-Speed `720 px/s` Sprint (`24px/tick` @ 30Hz!) into `48px` (`H=2`) Northern Overhang Pocket (Zero Tunneling!)
    {
        const clientEnt = { z: 0, renderZ: 0, depth: 0, setDepth(d) { this.depth = d; }, body: { x: 9 * 32 + 6, y: 2 * 32, width: 20, height: 12 } };
        const serverBody = { x: 9 * 32 + 6, y: 2 * 32, width: 20, height: 12, z: 0 };
        for (let i = 0; i < 72; i++) stepPhaserArcadeClientFrame(cliffRuntime, clientEnt, 0, 720, 1 / 144);
        for (let i = 0; i < 15; i++) CliffNav.stepSweptAABB(serverNav, serverBody, 0, 720 * (1 / 30));
        // `sy_rim = 7` (`y = 112`), `48px` pocket spans `sy = 7, 8, 9` (`y = 112..160`), blocked at `sy = 10` (`y = 160` -> `body.y = 160 - 12 = 148`)!
        assert.ok(Math.abs(clientEnt.body.y - 148) < 0.5, `144Hz client Z=0 sprinter must tuck 48px to y=148, got ${clientEnt.body.y}`);
        assert.ok(Math.abs(serverBody.y - 148) < 0.5, `30Hz server Z=0 sprinter at 720px/s MUST NOT tunnel past y=148, got ${serverBody.y}`);
        assert.strictEqual(clientEnt.isBehindCliff, true);
        assert.strictEqual(serverBody.isBehindOverhang, true);
        assert.strictEqual(serverBody.z, 0, 'Z=0 sprinter behind cliff must NEVER back-door flip to Z=1');
    }

    // 7C. Bidirectional Traversal + Mid-Stair `2x2` AABB Turn Across ALL THREE Stair Orientations (South, East, West)!
    const stairTests = [
        // South Stairs at `col=8, row=9` (lowland at `row=12` -> climb North `-y` onto `row=8` plateau, then back South `+y`!)
        { label: 'South Stairs', startX: 8 * 32 + 6, startY: 12 * 32 + 4, climbVx: 0, climbVy: -120, sideVx: 90, sideVy: 0 },
        // East Stairs at `col=11, row=5` (lowland at `col=14, row=5` -> climb West `-x` onto `col=10, row=5` plateau, then back East!)
        { label: 'East Stairs',  startX: 14 * 32 + 4, startY: 5 * 32 + 10, climbVx: -120, climbVy: 0, sideVx: 0, sideVy: 90 },
        // West Stairs at `col=5, row=5` (lowland at `col=2, row=5` -> climb East `+x` onto `col=6, row=5` plateau, then back West!)
        { label: 'West Stairs',  startX: 2 * 32 + 8,  startY: 5 * 32 + 10, climbVx: 120,  climbVy: 0, sideVx: 0, sideVy: 90 }
    ];

    for (const stCfg of stairTests) {
        const cEnt = { z: 0, renderZ: 0, depth: 0, setDepth(d) { this.depth = d; }, body: { x: stCfg.startX, y: stCfg.startY, width: 20, height: 12 } };
        const sBody = { x: stCfg.startX, y: stCfg.startY, width: 20, height: 12, z: 0 };

        // Step 1: Climb halfway (`0.55s`) -> verify on stairs (`0 < renderZ < 1`), parity `< 0.01`, AND side-rail walk-off blocked!
        // Run exact 15 ticks @ 30Hz (`0.5s`) vs 72 ticks @ 144Hz (`0.5s`):
        for (let i = 0; i < 72; i++) stepPhaserArcadeClientFrame(cliffRuntime, cEnt, stCfg.climbVx, stCfg.climbVy, 1 / 144);
        for (let i = 0; i < 15; i++) CliffNav.stepSweptAABB(serverNav, sBody, stCfg.climbVx / 30, stCfg.climbVy / 30);

        assert.ok(Math.abs(cEnt.renderZ - sBody.renderZ) < 0.01,
            `${stCfg.label}: Mid-stair 144Hz vs 30Hz renderZ drift must be < 0.01 (${cEnt.renderZ} vs ${sBody.renderZ})`);
        assert.ok(cEnt.renderZ > 0.1 && cEnt.renderZ < 0.95,
            `${stCfg.label}: Entity at 0.5s must be smoothly mid-stair, got renderZ=${cEnt.renderZ}`);

        // Attempt to walk sideways off the stair rail mid-climb -> MUST be contained inside stair corridor!
        const preRailX = sBody.x, preRailY = sBody.y;
        for (let i = 0; i < 10; i++) CliffNav.stepSweptAABB(serverNav, sBody, stCfg.sideVx / 30, stCfg.sideVy / 30);
        if (stCfg.sideVx !== 0) assert.ok(Math.abs(sBody.x - preRailX) <= 16, `${stCfg.label}: Side rail must block walking East/West off mid-stair`);
        if (stCfg.sideVy !== 0) assert.ok(Math.abs(sBody.y - preRailY) <= 16, `${stCfg.label}: Side rail must block walking North/South off mid-stair`);
        // Restore aligned coordinate before completing climb
        sBody.x = cEnt.body.x;
        sBody.y = cEnt.body.y;

        // Step 2: Finish climbing (`1.0s` more) -> BOTH reach `Z = 1` plateau cleanly!
        for (let i = 0; i < 144; i++) stepPhaserArcadeClientFrame(cliffRuntime, cEnt, stCfg.climbVx, stCfg.climbVy, 1 / 144);
        for (let i = 0; i < 30; i++) CliffNav.stepSweptAABB(serverNav, sBody, stCfg.climbVx / 30, stCfg.climbVy / 30);
        assert.strictEqual(cEnt.z, 1, `${stCfg.label}: 144Hz client must reach Z=1 plateau`);
        assert.strictEqual(sBody.z, 1, `${stCfg.label}: 30Hz server must reach Z=1 plateau`);

        // Step 3: Turn 180 degrees and descend all the way back to `Z = 0` (verifies zero 2x2 AABB entrapment!)
        for (let i = 0; i < 216; i++) stepPhaserArcadeClientFrame(cliffRuntime, cEnt, -stCfg.climbVx, -stCfg.climbVy, 1 / 144);
        for (let i = 0; i < 45; i++) CliffNav.stepSweptAABB(serverNav, sBody, -stCfg.climbVx / 30, -stCfg.climbVy / 30);
        assert.strictEqual(cEnt.z, 0, `${stCfg.label}: 144Hz client must descend back to Z=0`);
        assert.strictEqual(sBody.z, 0, `${stCfg.label}: 30Hz server must descend back to Z=0`);
    }

    // 7D. One-Way Ballistic Jump Ledges (South, East, West + Blocked-Landing Safety Check)
    {
        // South Jump Ledge at `(col=7, row=9, dy=0)` (`sx=14, sy=18`)
        const jumper = { x: 7 * 32 + 6, y: 9 * 32 + 2, width: 20, height: 12, z: 1 };
        assert.strictEqual(CliffNav.evaluateLedgeHopTrigger(serverNav, jumper, 0, 1, 60), null, '60ms < 120ms hold must not hop prematurely');
        let hopArc = CliffNav.evaluateLedgeHopTrigger(serverNav, jumper, 0, 1, 70);
        assert.ok(hopArc && hopArc.dir === 'south' && hopArc.targetZ === 0, '130ms press against South Ledge must trigger hop to Z=0');

        const midArc = CliffNav.stepLedgeHopArc(hopArc, 140);
        assert.ok(midArc.arcOffsetY < -10, 'Mid-flight hop must apply upward parabolic arcOffsetY');
        assert.strictEqual(midArc.completed, false);
        const endArc = CliffNav.stepLedgeHopArc(hopArc, 160);
        assert.strictEqual(endArc.completed, true);
        assert.strictEqual(endArc.z, 0);

        // East Jump Ledge at `(col=11, row=7, dx=0)` & West Jump Ledge at `(col=5, row=7, dx=1)`
        const eastJumper = { x: 11 * 32 + 1, y: 7 * 32 + 8, width: 14, height: 12, z: 1 };
        const eastHop = CliffNav.evaluateLedgeHopTrigger(serverNav, eastJumper, 1, 0, 150);
        assert.ok(eastHop && eastHop.dir === 'east' && eastHop.targetZ === 0, 'East Jump Ledge must trigger hop to Z=0');

        const westJumper = { x: 5 * 32 + 17, y: 7 * 32 + 8, width: 14, height: 12, z: 1 };
        const westHop = CliffNav.evaluateLedgeHopTrigger(serverNav, westJumper, -1, 0, 150);
        assert.ok(westHop && westHop.dir === 'west' && westHop.targetZ === 0, 'West Jump Ledge must trigger hop to Z=0');

        // Blocked-Landing Guard: Mark South Ledge (`col=7, row=11..12`) & East Ledge (`col=11..12, row=7`) landing zones Solid (2) -> hop MUST refuse!
        state.passabilityGrid[11][7] = 2;
        state.passabilityGrid[12][7] = 2;
        state.passabilityGrid[7][12] = 2;
        const blockedNav = cliffNavCompiler.compileMapCliffNav16();
        const blockedJumper = { x: 7 * 32 + 6, y: 9 * 32 + 2, width: 20, height: 12, z: 1 };
        assert.strictEqual(CliffNav.evaluateLedgeHopTrigger(blockedNav, blockedJumper, 0, 1, 250), null,
            'South Jump Ledge MUST refuse to hop when landing zone at cliff foot is blocked!');
        const blockedEastJumper = { x: 11 * 32 + 1, y: 7 * 32 + 8, width: 20, height: 12, z: 1 };
        assert.strictEqual(CliffNav.evaluateLedgeHopTrigger(blockedNav, blockedEastJumper, 1, 0, 250), null,
            'East Jump Ledge MUST refuse to hop when adjacent lowland landing is blocked!');
    }

    // 7E. Cross-Z Spatial-Hash Guard (`[P0-7]` "Wolf on Z=1 Rim vs. Bunny in Z=0 Overhang Pocket at Same (X,Y)")
    {
        const predatorOnRim = { x: 300, y: 120, z: 1, renderZ: 1.0 };
        const preyUnderOverhang = { x: 300, y: 120, z: 0, renderZ: 0.0 };
        const stairClimberMid = { x: 260, y: 310, z: 0, renderZ: 0.48 };
        const stairDefenderTop = { x: 260, y: 300, z: 1, renderZ: 0.92 };

        assert.strictEqual(CliffNav.canEntitiesInteractAcrossZ(predatorOnRim, preyUnderOverhang), false,
            'Predator at Z=1 rim MUST NOT interact with prey at Z=0 in overhang pocket directly below!');
        assert.strictEqual(CliffNav.canEntitiesInteractAcrossZ(predatorOnRim, stairDefenderTop), true,
            'Entities within |ΔrenderZ| <= 0.55 on upper stairs must be allowed to interact');
        assert.strictEqual(CliffNav.canEntitiesInteractAcrossZ(stairClimberMid, stairDefenderTop), true,
            'Adjacent fighters on the same staircase (|0.92 - 0.48| = 0.44 <= 0.55) must be allowed to interact');
    }
    console.log('  ✔ 144Hz vs 30Hz physics parity, 720px/s anti-tunneling, S/E/W stairs, ballistic ledges, and Cross-Z guard verified!\n');

    // =========================================================================
    // TEST 8: Red-Team Adversarial Regressions (Portal Anti-Lock, Sheer Z>=2,
    //         West FlipH SubMap, Companion Hydration, Multi-Tier Stairs & Extruder)
    // =========================================================================
    console.log('▶ TEST 8: Red-Team Adversarial Regressions (Portal Anti-Softlock, Sheer Z>=2, FlipH SubMap & Chained Stairs)');

    // 8A. Stair Portal Corner Parapet End-Post Anti-Softlock (144Hz Client + 30Hz Server + Spawn-Straddle Escape)
    {
        // East Stairs in `simTmj` span `col=11..13, row=5` (`sx=23..26, sy=10..11`, `x=368..432, y=160..192`).
        // Approach Westward straddling the North parapet rail (`y = 154..166` overlaps `sy=9` AND `sy=10`):
        const offAxisServer = { x: 436, y: 154, width: 20, height: 12, z: 0 };
        const offAxisClient = { z: 0, renderZ: 0, depth: 0, setDepth(d) { this.depth = d; }, body: { x: 436, y: 154, width: 20, height: 12 } };
        for (let i = 0; i < 15; i++) CliffNav.stepSweptAABB(serverNav, offAxisServer, -4, 0);
        for (let i = 0; i < 60; i++) stepPhaserArcadeClientFrame(cliffRuntime, offAxisClient, -120, 0, 1 / 144);
        assert.ok(Math.abs(offAxisServer.x - 432) < 0.5, `30Hz off-axis stair approach must stop cleanly at x=432 parapet post, got ${offAxisServer.x}`);
        assert.ok(Math.abs(offAxisClient.body.x - 432) < 0.5, `144Hz off-axis stair approach must stop cleanly at x=432 parapet post, got ${offAxisClient.body.x}`);

        // Verify ZERO soft-lock: can walk freely East, North, or slide South into `[160..192]` and climb to Z=1!
        CliffNav.stepSweptAABB(serverNav, offAxisServer, 8, 0);
        assert.ok(offAxisServer.x > 438, 'Off-axis entity at stair corner must NEVER soft-lock when reversing East');
        for (let i = 0; i < 5; i++) CliffNav.stepSweptAABB(serverNav, offAxisServer, 0, 4); // y -> 174 (inside corridor)
        for (let i = 0; i < 30; i++) CliffNav.stepSweptAABB(serverNav, offAxisServer, -4, 0);
        assert.strictEqual(offAxisServer.z, 1, 'After sliding inside [160..192] corridor, entity must climb smoothly to Z=1');

        // Verify rare spawn-straddle at `(430, 154)` escapes cleanly instead of freezing
        const straddleBody = { x: 430, y: 154, width: 20, height: 12, z: 0 };
        for (let i = 0; i < 5; i++) CliffNav.stepSweptAABB(serverNav, straddleBody, 4, 0);
        assert.ok(straddleBody.x >= 448, `Spawn-straddled body must escape cleanly East, got x=${straddleBody.x}`);
    }

    // 8B. Adjacent Different-Tier & Staggered Staircase Isolation (Zero Side-Stringer Crossover)
    {
        const adjData = new Uint16Array(20 * 20);
        // Col 4 (`sx=8..9, sy=8..11`): Z=0 -> Z=1 South Stairs
        // Col 5 (`sx=10..11, sy=8..11`): Z=2 -> Z=3 South Stairs
        // Col 3 (`sx=6..7, sy=10..13`): Staggered Z=0 -> Z=1 South Stairs
        for (let sy = 8; sy <= 11; sy++) {
            adjData[sy * 20 + 8] = adjData[sy * 20 + 9] = cliffNavCompiler.packNav16Word(1, 0, 0, 0, 1, 0);
            adjData[sy * 20 + 10] = adjData[sy * 20 + 11] = cliffNavCompiler.packNav16Word(3, 2, 0, 0, 1, 0);
        }
        for (let sy = 10; sy <= 13; sy++) {
            adjData[sy * 20 + 6] = adjData[sy * 20 + 7] = cliffNavCompiler.packNav16Word(1, 0, 0, 0, 1, 0);
        }
        const adjNav = { width: 20, height: 20, subTileSize: 16, data: adjData };
        const climber = { x: 8 * 16 + 4, y: 10 * 16 + 2, width: 18, height: 10, z: 0 };
        for (let i = 0; i < 15; i++) CliffNav.stepSweptAABB(adjNav, climber, 4, 0);
        assert.ok(climber.x + climber.width <= 10 * 16 + 0.01,
            'Z=0->1 stair climber MUST NOT cross sideways through stone stringer onto adjacent Z=2->3 staircase!');
        assert.strictEqual(climber.z, 0);
        for (let i = 0; i < 15; i++) CliffNav.stepSweptAABB(adjNav, climber, -4, 0);
        assert.ok(climber.x >= 8 * 16 - 0.01,
            'Stair climber MUST NOT cross sideways onto vertically staggered adjacent staircase!');
    }

    // 8C. Multi-Tier Terraced Staircase Chaining (`Z = 0 -> Z = 1 -> Z = 2`) & Sheer `Z = 0 -> Z = 2` Cutline Depth
    {
        resetCliffWorld(18, 22);
        cliffHud.setCliffBrushHeight(1); // 1x cliff -> exposes 1-row sheer wall_mid decapitation hazard if unfixed!
        // Sculpt Z=1 terrace (`vy=4..12, vx=4..13`) + Z=2 upper plateau (`vy=4..8, vx=5..12`)
        for (let vy = 4; vy <= 12; vy++) {
            for (let vx = 4; vx <= 13; vx++) {
                state.mapLayers[0].elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
            }
        }
        for (let vy = 4; vy <= 8; vy++) {
            for (let vx = 5; vx <= 12; vx++) {
                state.mapLayers[0].elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 2);
            }
        }
        // Also sculpt a SHEER Z=0 -> Z=2 cliff on `vx=14..16, vy=5..7` (`z=2` bordering `z=0` directly!)
        for (let vy = 5; vy <= 7; vy++) {
            for (let vx = 14; vx <= 16; vx++) {
                state.mapLayers[0].elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 2);
            }
        }
        cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

        // Place Z=0->Z=1 South Stairs at `(col=8, row=12)` AND Z=1->Z=2 South Stairs at `(col=8, row=8)`!
        cliffTransitions.placeOrToggleCliffTransition(0, 8, 12, 'stairs');
        cliffTransitions.placeOrToggleCliffTransition(0, 8, 8, 'stairs');
        cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

        downloads.length = 0;
        exportImport.exportPreExpandedTMJ('terrace_and_sheer.tmj');
        const tsPre = JSON.parse(downloads[0].content);
        const tsNav = CliffNav.decodeNav16(tsPre);

        // Climb Z=0 (`row=14`) -> Z=1 terrace (`row=10`) -> Z=2 summit (`row=6`) on both 144Hz client & 30Hz server!
        const chainRt = TileWeaverPhaser.createCliffCollider({ cache: { tilemap: { get: () => ({ data: tsPre }) } } }, { key: 'ts' }, []);
        const cChain = { z: 0, renderZ: 0, depth: 0, setDepth(d) { this.depth = d; }, body: { x: 8 * 32 + 6, y: 14 * 32 + 4, width: 20, height: 12 } };
        const sChain = { x: 8 * 32 + 6, y: 14 * 32 + 4, width: 20, height: 12, z: 0 };
        for (let i = 0; i < 360; i++) stepPhaserArcadeClientFrame(chainRt, cChain, 0, -120, 1 / 144);
        for (let i = 0; i < 75; i++) CliffNav.stepSweptAABB(tsNav, sChain, 0, -120 / 30);
        assert.strictEqual(cChain.z, 2, '144Hz client must chain Z=0 -> Z=1 -> Z=2 staircases to summit Z=2');
        assert.strictEqual(sChain.z, 2, '30Hz server must chain Z=0 -> Z=1 -> Z=2 staircases to summit Z=2');

        // Verify Sheer Z=0 -> Z=2 (`col=15, lipRow=7`, `1x` wall at `row=8..9`, East side rim at `col=16, row=6`):
        // Front `walls`, front `lips` (`row=7`), and East side rim (`col=16, row=6`) border `Z=0` -> MUST emit into `__tw_z1_*` (`depth < 20`), NOT `__tw_z2_*` (`depth > 100`)!
        const z1Walls = tsPre.layers.find(l => l.name.endsWith('__tw_z1_walls'));
        const z1Lips  = tsPre.layers.find(l => l.name.endsWith('__tw_z1_lips'));
        const z2Walls = tsPre.layers.find(l => l.name.endsWith('__tw_z2_walls'));
        const z2Lips  = tsPre.layers.find(l => l.name.endsWith('__tw_z2_lips'));
        const z2Tops  = tsPre.layers.find(l => l.name.endsWith('__tw_z2_tops'));
        assert.ok(z1Walls.data[(8 * 2) * tsPre.width + (15 * 2)] > 0,
            'Sheer Z=0->Z=2 front wall_mid MUST route to __tw_z1_walls (depth 10 < Z=0 entities 20..55, zero decapitation!)');
        assert.strictEqual(z2Walls ? z2Walls.data[(8 * 2) * tsPre.width + (15 * 2)] : 0, 0,
            'Sheer Z=0->Z=2 front wall_mid MUST NOT land in __tw_z2_walls (depth 110)');
        assert.ok(z1Lips.data[(6 * 2) * tsPre.width + (16 * 2)] > 0,
            'Sheer Z=0->Z=2 East side rim MUST route to __tw_z1_lips (depth 15 < Z=0 quadrupeds 20..55, zero tail guillotine!)');
        assert.strictEqual(z2Lips ? z2Lips.data[(6 * 2) * tsPre.width + (16 * 2)] : 0, 0);
        assert.ok(z2Tops.data[(4 * 2 + 1) * tsPre.width + (15 * 2)] > 0,
            'Sheer Z=0->Z=2 north overhang rim MUST stay in __tw_z2_tops (depth 160) to occlude behind-cliff walkers');
    }

    // 8D. Thin-Ridge South Stair Pocket Clamping & Jump-Ledge Overhang Occlusion
    {
        resetCliffWorld(14, 14);
        cliffHud.setCliffBrushHeight(2);
        for (let vx = 3; vx <= 10; vx++) {
            state.mapLayers[0].elevationVertices[4][vx] = cliffElevation.packElevationVertex(0, 1);
        }
        cliffTransitions.placeOrToggleCliffTransition(0, 5, 4, 'stairs'); // South Stairs on 1-vertex ridge
        cliffTransitions.placeOrToggleCliffTransition(0, 8, 4, 'ledge');  // South Jump Ledge on 1-vertex ridge
        cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

        const ridgeNav = cliffNavCompiler.compileMapCliffNav16();
        // Behind South Stairs at `(col=5, row=4)`: `sy=7` is `16px` pocket, `sy=8` (`stair_s_top` in `lips`) MUST block Z=0!
        assert.strictEqual(CliffNav.isSubCellBlocked(ridgeNav, 10, 7, 0), false, 'sy=7 north of ridge stair remains walkable 16px Z=0 pocket');
        assert.strictEqual(CliffNav.isSubCellBlocked(ridgeNav, 10, 8, 0), true, 'sy=8 (stair_s_top in lips +15) MUST block behind-cliff Z=0 walkers!');

        // Behind South Jump Ledge at `(col=8, row=4)`: full 48px pocket (`sy=7,8,9`) stays walkable at Z=0 AND `ledge_s` routes to `__tw_z1_tops`!
        assert.strictEqual(CliffNav.isSubCellBlocked(ridgeNav, 16, 7, 0), false);
        assert.strictEqual(CliffNav.isSubCellBlocked(ridgeNav, 16, 8, 0), false, 'Jump ledge rim inside 48px pocket must preserve Z=0 lower walkability');
        assert.strictEqual(CliffNav.isSubCellBlocked(ridgeNav, 16, 9, 0), false);
        downloads.length = 0;
        exportImport.exportPreExpandedTMJ('ridge_ledge.tmj');
        const rlPre = JSON.parse(downloads[0].content);
        const rlTops = rlPre.layers.find(l => l.name.endsWith('__tw_z1_tops'));
        assert.ok(rlTops.data[8 * rlPre.width + 16] > 0,
            'Jump ledge sub-quadrant inside active overhang pocket MUST route to __tw_z1_tops (+60) so behind-cliff Z=0 body stays occluded!');
    }

    // 8E. `TileWeaverPhaser.createDualGridLayer` on 32x32 `.tmj` WITH S/E/W Stairs (`flipX`), Companion Auto-Hydration,
    //     Extruded Tileset (`margin=2, spacing=4`), Non-DualGrid `"Details Layer"`, and Standalone ESM `_TW_CLIFF_NAV`!
    {
        resetCliffWorld(16, 16);
        cliffHud.setCliffBrushHeight(2);
        for (let vy = 4; vy <= 8; vy++) {
            for (let vx = 5; vx <= 10; vx++) {
                state.mapLayers[0].elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
            }
        }
        assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 4, 5, 'stairs').mutated, true);  // West Stairs (`col=4` West Rim -> `flipH: true`!)
        assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 10, 5, 'stairs').mutated, true); // East Stairs (`col=10` East Rim)
        assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 7, 8, 'stairs').mutated, true);  // South Stairs (`row=8` South Lip)
        cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

        // Also sculpt a Z=1 cliff on Layer 1 (`Details Layer`, non-DualGrid `!terrainVertices`!)
        state.activeLayerIndex = 1;
        viewport.applyCliffSculptPoints([{ col: 2, row: 2 }, { col: 3, row: 2 }], true, false);
        state.activeLayerIndex = 0;

        downloads.length = 0;
        exportImport.exportTiledTMJ('phaser_stairs_32.tmj');
        const stairs32Tmj = JSON.parse(downloads[0].content);

        const texStore = new Map();
        const mockStairsScene = {
            cache: { tilemap: { get: () => ({ data: stairs32Tmj }) } },
            textures: {
                exists: (k) => texStore.has(k),
                get: (k) => texStore.get(k),
                createCanvas: (k, w, h) => {
                    const c = createCanvas(w, h);
                    const texObj = {
                        key: k,
                        context: c.getContext('2d'),
                        canvas: c,
                        refreshed: 0,
                        getSourceImage: () => c,
                        refresh() { this.refreshed++; }
                    };
                    texStore.set(k, texObj);
                    return texObj;
                }
            },
            make: {
                tilemap: (cfg) => {
                    const tileObjs = cfg.data.map((row, gy) => row.map((gid, gx) => (
                        gid > 0 ? { x: gx, y: gy, index: gid, flipX: false, flipY: false, rotation: 0 } : null
                    )));
                    return {
                        addTilesetImage: (name, texKey, tw, th, m, s, fg) => ({ name, texKey, tw, th, firstgid: fg }),
                        createLayer: () => ({
                            depth: 0,
                            rawGrid: cfg.data,
                            layer: { data: tileObjs },
                            getTileAt(gx, gy) { return (tileObjs[gy] && tileObjs[gy][gx]) || null; },
                            setDepth(d) { this.depth = d; },
                            setScale() {}
                        })
                    };
                }
            }
        };
        const mockMapStairs = {
            key: 'stairs32',
            width: 16,
            height: 16,
            tileWidth: 32,
            tileHeight: 32,
            createLayer: (name) => ({ name, depth: 0, setDepth(d) { this.depth = d; }, setScale() {} })
        };

        // Pass ONLY `[highland_world]` — omitting the procedural companion tileset!
        const mountedGround = TileWeaverPhaser.createDualGridLayer(
            mockStairsScene,
            mockMapStairs,
            stairs32Tmj.layers[0].name,
            [{ name: 'highland_world', id: 'ts_world', columns: 8, tilecount: 48, firstgid: 1 }],
            { depth: 0, elevationDepthStep: 100 }
        );

        // 1. Companion transition texture MUST be auto-hydrated into `scene.textures` with real rendered pixels!
        await new Promise(resolve => setTimeout(resolve, 15));
        const compTexEntry = Array.from(texStore.values()).find(t => t.key.includes('Transitions'));
        assert.ok(compTexEntry && compTexEntry.canvas.width === 256 && compTexEntry.canvas.height === 64,
            'TileWeaverPhaser must auto-hydrate embedded 256x64 __twCompanionTransitionTs canvas texture');
        const compStepAlpha = compTexEntry.context.getImageData(1 * 32 + 16, 16, 1, 1).data[3];
        assert.strictEqual(compStepAlpha, 255, 'Auto-hydrated companion texture must decode base64 PNG stone pixels');

        // 2. West Stairs at `(col=4, row=5)` (`gx=8, gy=10` in `__tw_z1_lips`) MUST reference companion `subFirstGid >= 193` AND set `tile.flipX === true`!
        const lipsSubLayer = mountedGround.companionCliffLayers.find(l => l.cliffPass === 'lips');
        assert.ok(lipsSubLayer, 'Mounted 32x32 .tmj must include 16x16 lips sub-layer');
        const westStairTile = lipsSubLayer.getTileAt(4 * 2, 5 * 2);
        assert.ok(westStairTile && westStairTile.index >= 193,
            `West Stair 16x16 sub-tile must resolve to companion subFirstGid >= 193 (never fallback to world 1..192), got ${westStairTile && westStairTile.index}`);
        assert.strictEqual(westStairTile.flipX, true,
            'West Stair 16x16 sub-tile on Phaser Parse2DArray subMap MUST set tile.flipX = true!');

        // 3. Non-DualGrid upper `"Details Layer"` (`!terrainVertices`) MUST ALSO expand into 16x16 companion sub-layers!
        const detailsName = state.mapLayers[1].name;
        const mountedDetails = TileWeaverPhaser.createDualGridLayer(
            mockStairsScene,
            mockMapStairs,
            detailsName,
            [{ name: 'highland_world', id: 'ts_world', columns: 8, tilecount: 48, firstgid: 1 }],
            { depth: 200, elevationDepthStep: 100 }
        );
        assert.ok(mountedDetails.companionCliffLayers.some(l => l.cliffPass === 'lips') &&
                  mountedDetails.companionCliffLayers.some(l => l.cliffPass === 'tops'),
            'Non-DualGrid upper Details Layer with cliffs must also expand into 16x16 lips + tops subMap layers');

        // 4. Extruded Tileset (`margin=2, spacing=4`, Phaser `Texture` with `getSourceImage()` and `tilecount=48` without `.rows`)
        const extCanvas = createCanvas(2 + 8 * (32 + 4) - 4 + 2, 2 + 6 * (32 + 4) - 4 + 2);
        const extCtx = extCanvas.getContext('2d');
        extCtx.fillStyle = 'rgb(220, 38, 38)';
        extCtx.fillRect(2 + 3 * 36, 2 + 5 * 36, 32, 32); // Row 5 Col 3 tile in extruded coordinates!
        texStore.set('extruded_world', { getSourceImage: () => extCanvas });
        const extMeta = TileWeaverPhaser._buildTilesetMetaMap([{
            name: 'extruded_world',
            columns: 8,
            tilecount: 48,
            tileMargin: 2,
            tileSpacing: 4,
            firstgid: 1,
            image: { getSourceImage: () => extCanvas } // Real Phaser Texture shape (no `.width` on `ts.image`, no `.rows`!)
        }], 16, 32, null, mockStairsScene);
        assert.strictEqual(extMeta.list[0].baseRows, 6, 'Extruded Phaser Texture tileset without .rows must compute baseRows = 6 (not 1!)');
        assert.strictEqual(extMeta.list[0].textureKey, 'extruded_world__tw_clean16');
        const cleanTex = texStore.get('extruded_world__tw_clean16');
        const cleanR5C3 = cleanTex.context.getImageData(3 * 32 + 16, 5 * 32 + 16, 1, 1).data;
        assert.strictEqual(cleanR5C3[0], 220, 'Gutterless __tw_clean16 texture must strip margin=2, spacing=4 accurately through Row 5');

        // 5. Standalone Browser ESM `TileWeaverPhaser` (no `global.TileWeaverCliffNav`, no `require`) parity check!
        const savedGlobalCN = global.TileWeaverCliffNav;
        delete global.TileWeaverCliffNav;
        if (global.window) delete global.window.TileWeaverCliffNav;
        const esmMod = { exports: {} };
        new Function('module', 'exports', phaserPluginSrc)(esmMod, esmMod.exports);
        global.TileWeaverCliffNav = savedGlobalCN;
        const StandalonePhaser = esmMod.exports.TileWeaverPhaser;
        const stNav = StandalonePhaser.decodeCliffNav(stairs32Tmj);
        // 32x64 Tree with `topleft` origin at `(7*32, 3*32 + 16)` (origin is in Z=0 air at y=112-? wait: y=96+16=112, foot at y=174 on Z=1 plateau!)
        const dynTree = { x: 7 * 32, y: 3 * 32, width: 32, height: 64 }; // origin at y=96 (Z=0 air!), foot at y=158 (Z=1 plateau!)
        assert.strictEqual(StandalonePhaser.resolveObjectElevationZ(stNav, dynTree), 1,
            'Standalone ESM TileWeaverPhaser.resolveObjectElevationZ must sample aligned bottom-center footpoint (Z=1, not top-left Z=0!)');
    }

    // 8F. Zero-GC Sub-Grid Cache Identity & Companion Matrix Completeness
    {
        assert.strictEqual(constants.CLIFF_TRANSITION_COMPANION_MATRIX[1][4], 'stair_e_curb_half',
            'CLIFF_TRANSITION_COMPANION_MATRIX must document stair_e_curb_half at (4,1)');
        const cachedA = cliffNavCompiler.getCachedLayerCliffSubGrid(state.mapLayers[0], state.mapWidth, state.mapHeight, state.cliffBrushHeight);
        const cachedB = cliffNavCompiler.getCachedLayerCliffSubGrid(state.mapLayers[0], state.mapWidth, state.mapHeight, state.cliffBrushHeight);
        assert.strictEqual(cachedA, cachedB, 'getCachedLayerCliffSubGrid must return identical cached TypedArrays across idle hover frames');
        cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);
        const cachedC = cliffNavCompiler.getCachedLayerCliffSubGrid(state.mapLayers[0], state.mapWidth, state.mapHeight, state.cliffBrushHeight);
        assert.notStrictEqual(cachedA, cachedC, 'refreshLayerElevationCells must increment revision and invalidate sub-grid cache');
    }
    console.log('  ✔ All 6 red-team adversarial regressions (portal anti-lock, sheer Z>=2, West flipX, companion hydration, multi-tier stairs & zero-GC cache) verified!\n');

    // =========================================================================
    // TEST 9: `test/alpha_map.json` Horizontal Pocket Exit, Stepped Slope
    //         Traversal, Manual `*` Override & 32x32 Derived `*` Sync
    // =========================================================================
    console.log('▶ TEST 9: `test/alpha_map.json` Horizontal Pocket Exit, Stepped Slope Seam, Manual `*` & Sunlit Rim Shadow');
    {
        // 9A. Verify 3x plateau derived passability (`*` on pocketed side rims, `X` south of pocket), sunlit Z=1 shadow, and manual `*` override
        resetCliffWorld(16, 18);
        cliffHud.setCliffBrushHeight(3);
        const pts3x = [];
        for (let r = 4; r <= 7; r++) {
            for (let c = 4; c <= 7; c++) pts3x.push({ col: c, row: r });
        }
        viewport.applyCliffSculptPoints(pts3x, true, false);

        // `vy=4..8, vx=4..8` @ 3x (`syRim=7`, 5 pocket sub-rows `sy=7..11` = `row=3(dy=1), row=4, row=5`):
        assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(3, 4), 3, '3x West side-rim (3,4) inside 80px pocket must derive Overhang (* = 3)');
        assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(3, 5), 3, '3x West side-rim (3,5) inside 80px pocket must derive Overhang (* = 3)');
        assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(8, 4), 3, '3x East side-rim (8,4) inside 80px pocket must derive Overhang (* = 3)');
        assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(3, 6), 2, '3x West side-rim (3,6) south of pocket must derive Solid (X = 2)');
        assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(8, 6), 2, '3x East side-rim (8,6) south of pocket must derive Solid (X = 2)');
        assert.strictEqual(cliffElevation.getDerivedCliffPassabilityAt(5, 5), 1, '3x Plateau interior (5,5) must still derive Passable (O = 1)');

        const nav3x = cliffNavCompiler.compileMapCliffNav16();
        const sunlitTop = CliffNav.resolveEntityElevation(nav3x, 5 * 32 + 8, 4 * 32 + 8, 1, 36);
        const shadedBehind = CliffNav.resolveEntityElevation(nav3x, 5 * 32 + 8, 4 * 32 + 8, 0, 36);
        assert.strictEqual(sunlitTop.z, 1);
        assert.strictEqual(sunlitTop.isBehindOverhang, false);
        assert.strictEqual(sunlitTop.inShadow, false, 'Z=1 walker on sunlit northern plateau rim must NOT be tinted inShadow=true');
        assert.strictEqual(shadedBehind.z, 0);
        assert.strictEqual(shadedBehind.isBehindOverhang, true);
        assert.strictEqual(shadedBehind.inShadow, true, 'Z=0 walker tucked behind cliff in pocket MUST receive inShadow=true');

        // Paint manual `*` (`3`) on solid West side-rim `(col=3, row=6)` (`sx=7, sy=12..13`) -> must become `(upperZ=1, lowerZ=0)`!
        state.passabilityGrid[6][3] = 3;
        const navManual = cliffNavCompiler.compileMapCliffNav16();
        const manualWord = CliffNav.unpackNav16Word(navManual.data[12 * navManual.width + 7]);
        assert.strictEqual(manualWord.upperZ, 1, 'Manual * on Z=1 cell must keep upperZ=1 (never shift to 2)');
        assert.strictEqual(manualWord.lowerZ, 0, 'Manual * on Z=1 cell must lower lowerZ to 0');
        assert.strictEqual(CliffNav.isSubCellBlocked(navManual, 7, 12, 0), false, 'Manual * on Z=1 side-rim must unblock Z=0');

        // 9B. Real `test/alpha_map.json` 144Hz Phaser Client + 30Hz `server-loop.js` Horizontal Pocket Exit Verification
        const alphaPath = path.join(ROOT_DIR, 'test/alpha_map.json');
        if (fs.existsSync(alphaPath)) {
            const alphaJson = JSON.parse(fs.readFileSync(alphaPath, 'utf8'));
            assert.strictEqual(alphaJson.passabilityGrid[115][142], 0, 'alpha_map.json manual test override at [115][142] must be cleared to 0');
            const alphaNav = CliffNav.decodeNav16(alphaJson);
            const alphaRt = TileWeaverPhaser.createCliffCollider({ cache: { tilemap: { get: () => ({ data: alphaJson }) } } }, { key: 'alpha' }, []);

            // Upper pocket (`sr = 232`, `y = 232*16 + 2 = 3714`): walk straight WEST (`vy = 0`) from `sc=292` out past `sc=285 -> 282`!
            const westClient = { z: 0, renderZ: 0, depth: 0, setDepth(d) { this.depth = d; }, body: { x: 292 * 16, y: 232 * 16 + 2, width: 20, height: 12 } };
            const westServer = { x: 292 * 16, y: 232 * 16 + 2, width: 20, height: 12, z: 0 };
            for (let i = 0; i < 144; i++) stepPhaserArcadeClientFrame(alphaRt, westClient, -180, 0, 1 / 144);
            for (let i = 0; i < 30; i++) CliffNav.stepSweptAABB(alphaNav, westServer, -180 / 30, 0);
            assert.ok(westClient.body.x < 283 * 16 && westServer.x < 283 * 16,
                `Z=0 player in alpha_map upper pocket must exit straight West without moving up (client x=${westClient.body.x}, server x=${westServer.x})`);
            assert.strictEqual(westServer.isBehindOverhang, false);

            // Upper pocket (`sr = 232`): walk straight EAST (`vy = 0`) from `sc=292` across stepped seam `sc=300->301` and out past `sc=308 -> 310`!
            const eastClient = { z: 0, renderZ: 0, depth: 0, setDepth(d) { this.depth = d; }, body: { x: 292 * 16, y: 232 * 16 + 2, width: 20, height: 12 } };
            const eastServer = { x: 292 * 16, y: 232 * 16 + 2, width: 20, height: 12, z: 0 };
            for (let i = 0; i < 288; i++) stepPhaserArcadeClientFrame(alphaRt, eastClient, 180, 0, 1 / 144);
            for (let i = 0; i < 60; i++) CliffNav.stepSweptAABB(alphaNav, eastServer, 180 / 30, 0);
            assert.ok(eastClient.body.x > 310 * 16 && eastServer.x > 310 * 16,
                `Z=0 player in alpha_map upper pocket must cross stepped seam & exit straight East (client x=${eastClient.body.x}, server x=${eastServer.x})`);

            // Lower-East pocket (`sr = 245` or `247` if no East Staircase is placed at `sc = 323`): walk straight EAST (`vy = 0`) out past `sc = 323`!
            const hasStairAt247 = ((alphaNav.data[247 * alphaNav.width + 323] >>> 10) & 7) !== 0;
            const lowEastPocketSr = hasStairAt247 ? 245 : 247;
            const lowEastServer = { x: 321 * 16, y: lowEastPocketSr * 16 + 2, width: 20, height: 12, z: 0 };
            for (let i = 0; i < 20; i++) CliffNav.stepSweptAABB(alphaNav, lowEastServer, 6, 0);
            assert.ok(lowEastServer.x > 324 * 16, `Z=0 player in lower-east pocket (sr=${lowEastPocketSr}) must exit straight East, got x=${lowEastServer.x}`);

            // Solid West (`sr = 243, sc = 281`) & Solid East (`sr = 251, sc = 322`) sides south of pockets MUST STILL BLOCK Z=0!
            const blockWest = { x: 278 * 16, y: 243 * 16 + 2, width: 20, height: 12, z: 0 };
            for (let i = 0; i < 20; i++) CliffNav.stepSweptAABB(alphaNav, blockWest, 6, 0);
            assert.ok(blockWest.x + blockWest.width <= 281 * 16 + 0.01, `West cliff side south of pocket MUST block Z=0, got right=${blockWest.x + blockWest.width}`);

            const blockEast = { x: 325 * 16, y: 251 * 16 + 2, width: 20, height: 12, z: 0 };
            for (let i = 0; i < 20; i++) CliffNav.stepSweptAABB(alphaNav, blockEast, -6, 0);
            assert.ok(blockEast.x >= 323 * 16 - 0.01, `East cliff side south of pocket MUST block Z=0, got x=${blockEast.x}`);
        }
    }
    console.log('  ✔ alpha_map.json horizontal West/East pocket exits, stepped slope seams, solid side blocking, manual `*`, and sunlit rim shadow verified!\n');

    // =========================================================================
    // TEST 10: Full 1x..6x Stairs (South, East, West + Multi-Row Grand Stairs)
    //          & Jump Ledges (Including 2-Tier 6x = 12-Tile Sheer Ledge Hop)
    // =========================================================================
    console.log('▶ TEST 10: Full 1x..6x Stairs (S/E/W + Grand Double-Wide) & Jump Ledges (Including 12-Tile Sheer Drop)');
    {
        for (let unitH = 1; unitH <= 6; unitH++) {
            resetCliffWorld(28, 28);
            cliffHud.setCliffBrushHeight(unitH);

            // Sculpt a 6x6 Z=1 plateau at `c=9..14, r=5..10` (`vy=5..11, vx=9..15`)
            const mesaPts = [];
            for (let r = 5; r <= 10; r++) {
                for (let c = 9; c <= 14; c++) mesaPts.push({ col: c, row: r });
            }
            viewport.applyCliffSculptPoints(mesaPts, true, false);

            // Place South Stairs `(11, 11)`, 2-Row Grand East Stairs `(15, 7)` + `(15, 8)`, West Stairs `(8, 8)`,
            // and South/East/West Jump Ledges `(13, 11)`, `(15, 5)`, `(8, 5)` (north of stair side-walls for all 1x..6x)!
            assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 11, 11, 'stairs').mutated, true, `H=${unitH}: South Stairs`);
            assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 15, 7, 'stairs').mutated, true, `H=${unitH}: East Stairs row 7`);
            assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 15, 8, 'stairs').mutated, true, `H=${unitH}: East Stairs row 8 (Grand Stair)`);
            assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 8, 8, 'stairs').mutated, true, `H=${unitH}: West Stairs`);
            assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 13, 11, 'ledge').mutated, true, `H=${unitH}: South Ledge`);
            assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 15, 5, 'ledge').mutated, true, `H=${unitH}: East Ledge`);
            assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 8, 5, 'ledge').mutated, true, `H=${unitH}: West Ledge`);
            cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);

            // Verify overlay extents at `unitH` (`stair_s_base` at `11 + unitH`, `stair_e_bot` at `15 + unitH`, no wall overdraw on `(16, 8)`)!
            assert.ok(state.mapLayers[0].data[11 + unitH][11].overlays.some(o => o.slotKey === 'stair_s_base'),
                `H=${unitH}: South Stairs must stretch stair_s_base down to row ${11 + unitH}`);
            assert.ok(state.mapLayers[0].data[7][15 + unitH].overlays.some(o => o.slotKey === 'stair_e_bot'),
                `H=${unitH}: East Stairs must stretch stair_e_bot out to col ${15 + unitH}`);
            const grandRow8Ovs = state.mapLayers[0].data[8][15 + Math.min(1, unitH)].overlays;
            assert.strictEqual(grandRow8Ovs.some(o => o.slotKey && o.slotKey.startsWith('stair_e_wall')), false,
                `H=${unitH}: Northern stair in a 2-row Grand East Staircase must NOT overdraw stair_e_wall onto southern stair tread!`);

            downloads.length = 0;
            exportImport.exportPreExpandedTMJ(`sim_${unitH}x.tmj`);
            const hTmj = JSON.parse(downloads[0].content);
            const hNav = CliffNav.decodeNav16(hTmj);
            const hRt = TileWeaverPhaser.createCliffCollider({ cache: { tilemap: { get: () => ({ data: hTmj }) } } }, { key: `h${unitH}` }, []);

            // Climb & descend South, East, and West Stairs at `unitH` (`1x..6x`) on BOTH 144Hz Client & 30Hz Server!
            const climbTicks30 = 30 + unitH * 12;
            const climbFrames144 = climbTicks30 * 5;
            const stairRuns = [
                { name: 'South', sx: 11 * 32 + 6, sy: (12 + unitH) * 32 + 4, vx: 0, vy: -140 },
                { name: 'East',  sx: (16 + unitH) * 32 + 4, sy: 8 * 32 + 10, vx: -140, vy: 0 },
                { name: 'West',  sx: (7 - unitH) * 32 + 8,  sy: 8 * 32 + 10, vx: 140,  vy: 0 }
            ];
            for (const sr of stairRuns) {
                const cEnt = { z: 0, renderZ: 0, depth: 0, setDepth(d) { this.depth = d; }, body: { x: sr.sx, y: sr.sy, width: 20, height: 12 } };
                const sEnt = { x: sr.sx, y: sr.sy, width: 20, height: 12, z: 0 };
                for (let i = 0; i < climbFrames144; i++) stepPhaserArcadeClientFrame(hRt, cEnt, sr.vx, sr.vy, 1 / 144);
                for (let i = 0; i < climbTicks30; i++) CliffNav.stepSweptAABB(hNav, sEnt, sr.vx / 30, sr.vy / 30);
                assert.strictEqual(cEnt.z, 1, `H=${unitH}x ${sr.name} Stairs: 144Hz client must climb Z=0 -> Z=1`);
                assert.strictEqual(sEnt.z, 1, `H=${unitH}x ${sr.name} Stairs: 30Hz server must climb Z=0 -> Z=1`);

                for (let i = 0; i < climbFrames144 + 60; i++) stepPhaserArcadeClientFrame(hRt, cEnt, -sr.vx, -sr.vy, 1 / 144);
                for (let i = 0; i < climbTicks30 + 15; i++) CliffNav.stepSweptAABB(hNav, sEnt, -sr.vx / 30, -sr.vy / 30);
                assert.strictEqual(cEnt.z, 0, `H=${unitH}x ${sr.name} Stairs: 144Hz client must descend Z=1 -> Z=0`);
                assert.strictEqual(sEnt.z, 0, `H=${unitH}x ${sr.name} Stairs: 30Hz server must descend Z=1 -> Z=0`);
            }

            // Trigger South, East, and West Jump Ledges at `unitH` (`1x..6x`)!
            const sJump = { x: 13 * 32 + 6, y: 11 * 32 + 2, width: 20, height: 12, z: 1 };
            const sHop = CliffNav.evaluateLedgeHopTrigger(hNav, sJump, 0, 1, 150);
            assert.ok(sHop && sHop.targetZ === 0 && sHop.targetY > (11 + unitH) * 32,
                `H=${unitH}x South Ledge must hop past ${unitH}-tile rock wall onto cliff foot (got targetY=${sHop && sHop.targetY})`);
            const sDone = CliffNav.stepLedgeHopArc(sHop, sHop.durationMs + 10);
            assert.strictEqual(sDone.completed, true);
            assert.strictEqual(sDone.z, 0);

            const eJump = { x: 15 * 32 + 1, y: 5 * 32 + 8, width: 14, height: 12, z: 1 };
            assert.ok(CliffNav.evaluateLedgeHopTrigger(hNav, eJump, 1, 0, 150)?.targetZ === 0, `H=${unitH}x East Ledge must hop to Z=0`);
            const wJump = { x: 8 * 32 + 17, y: 5 * 32 + 8, width: 14, height: 12, z: 1 };
            assert.ok(CliffNav.evaluateLedgeHopTrigger(hNav, wJump, -1, 0, 150)?.targetZ === 0, `H=${unitH}x West Ledge must hop to Z=0`);
        }

        // Verify 2-Tier Sheer `6x` Cliff (`Z = 2 -> Z = 0`, 12 tiles = 384px / 24 sub-rows drop!) South Jump Ledge!
        resetCliffWorld(20, 32);
        cliffHud.setCliffBrushHeight(6);
        for (let vy = 3; vy <= 6; vy++) {
            for (let vx = 6; vx <= 11; vx++) {
                state.mapLayers[0].elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 2);
            }
        }
        assert.strictEqual(cliffTransitions.placeOrToggleCliffTransition(0, 8, 6, 'ledge').mutated, true);
        cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);
        const sheer6xNav = cliffNavCompiler.compileMapCliffNav16();
        const sheerRt = TileWeaverPhaser.createCliffCollider({}, null, [], { nav: sheer6xNav });
        const sheerJumper = { x: 8 * 32 + 6, y: 6 * 32 + 2, width: 20, height: 12, z: 2, body: { x: 8 * 32 + 6, y: 6 * 32 + 2, width: 20, height: 12 } };
        const sheerHopServer = CliffNav.evaluateLedgeHopTrigger(sheer6xNav, sheerJumper, 0, 1, 160);
        sheerJumper._ledgeHoldMs = 0;
        const sheerHopClient = sheerRt.evaluateLedgeHop(sheerJumper, 0, 1, 160);
        assert.ok(sheerHopServer && sheerHopServer.targetZ === 0 && sheerHopServer.targetY > (6 + 12) * 32,
            `2-tier 6x sheer South Ledge (12 tiles / 24 sub-rows) must scan to Z=0 foot, got ${JSON.stringify(sheerHopServer)}`);
        assert.strictEqual(sheerHopClient && sheerHopClient.targetY, sheerHopServer.targetY,
            'TileWeaverPhaser embedded evaluateLedgeHop must match TileWeaverCliffNav on 12-tile sheer drops');
    }
    console.log('  ✔ Full 1x..6x S/E/W stairs, 2-row grand stairs, 1x..6x ledges, and 12-tile sheer 6x ledge hops verified!\n');

    console.log('===============================================================');
    console.log('🎉 ALL 10/10 CLIFF NAV16, STAIRS & HYBRID PHYSICS SUITES PASSED!');
    console.log('===============================================================');
})().catch(err => {
    console.error('❌ Cliff Nav16 & Hybrid Physics Suite Failed:', err);
    process.exit(1);
});

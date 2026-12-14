/**
 * @fileoverview Comprehensive End-to-End & Red-Team Adversarial Test Suite for Option #2:
 *               `32x32` Dual-Grid Turf + Auto-Scattered `64x112` Tall Foliage Clumps (`160px+` Sprite Occlusion)
 * @subsystem foliageClumpScatter, highGrassEngine, materialClumpScatterUI, materialProperties, horizonPreviewWidget,
 *            tileProperties, terrainSwatches, tilesetManager, rendering, walkDummyPreview, exportImport,
 *            TileWeaverHighGrass & TileWeaverPhaser
 *
 * Exercises all 15 Red-Team Adversarial Scenarios (`RT2-01` – `RT2-15`) + Boundary/Malformed Edge Cases:
 *  - RT2-01: Zero Ghost-Clone Double-Draw (Editor Clean Micro-AOI Re-Composite & Phaser Single-Draw Camera Pool)
 *  - RT2-02: `512x512` Chunk Seam Bleed (`40x40` cached map across `row = 15/16` `y = 512px` seam + erase cleanup)
 *  - RT2-03: `syncMaterialsFromAutotiles()` & `duplicateMaterial()` whitelist preservation of `scatterClumps`
 *  - RT2-04: Dynamic `canopyHeightPx` (`<= 252px`) lifting `#mat-prop-bush-depth` above `32px`
 *  - RT2-05: `.tmj` / Pre-Expanded `.tmj` `tilesetId` & `imageId` remapping + asset deletion pruning hygiene
 *  - RT2-06: Dual Clump Sources (Horizontal Strip Slicer + Collection PNGs) & Single Packed `__tw_clump_atlas`
 *  - RT2-07: 2.5D Cliff Overhang Pocket Suppression/Clamp & South Cliff-Base Tapering (`< tops = 60` brow) + `step = 100`
 *  - RT2-08: Neighbor-Repelling Safe Jitter & `0.0px` Upper-Layer Road / Stair / Solid-X Invasion
 *  - RT2-09: `1-Tile` (`32px`) Narrow Strip Full-Height `>= 96px` Core Clumps + `0.60x` Outer-Corner Feathers
 *  - RT2-10: Headless Node `resolveFoliageCoverAt` (`>= 50%` cover inside grass AND `1` row north on bare dirt)
 *  - RT2-11: `exportPNG()` Y-Interleaving with `objectgroup` + `32px` `.tmj` vs Pre-Expanded `16px` `.tmj` 1:1 Lattice Parity
 *  - RT2-12: Pure-JSON `state.materials` (`Ctrl+Z` `history.undo()` zero `{}` DOM Image corruption)
 *  - RT2-13: `TastyTails (64x160)` Fox-Eared Walk-Dummy (`-80px` golden belt) + `64x64` Right Inspector `160px` Horizon Drag
 *  - RT2-14: Backward compatibility with all Phase 1 CI contracts
 *  - RT2-15: Brick-Staggered Macro-Lattice Fill-Rate Cap (`~1` Core Clump / `32x32` cell + `Sparse`/`Normal`/`Lush`)
 */

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage } = require('@napi-rs/canvas');

console.log('===============================================================');
console.log('🌾 STARTING TALL FOLIAGE CLUMP SCATTER (160px+) TEST SUITE');
console.log('===============================================================\n');

const ROOT_DIR = path.resolve(__dirname, '..');

// -----------------------------------------------------------------------------
// Headless DOM + Real `@napi-rs/canvas` Harness
// -----------------------------------------------------------------------------
const domElements = new Map();
const windowListeners = {};
const downloads = [];
const pngAnchorDownloads = [];

function createMockElement(id = '', tagName = 'DIV') {
    const tag = String(tagName || 'DIV').toUpperCase();
    if (tag === 'CANVAS') {
        const isMini64 = id === 'live-prop-preview-canvas' || id === 'mat-prop-clump-horizon-canvas';
        const w = isMini64 ? 64 : 384;
        const h = isMini64 ? 64 : 384;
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
        c.getBoundingClientRect = () => ({
            left: 0,
            top: 0,
            right: c.width || w,
            bottom: c.height || h,
            width: c.width || w,
            height: c.height || h
        });
        c.toBlob = undefined; // Force synchronous `toDataURL('image/png')` path in `downloadCanvasPng` without 1s revoke timer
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
        href: '',
        download: '',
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
            if (tag === 'A' && el.href && String(el.href).startsWith('data:image/png;base64,')) {
                pngAnchorDownloads.push({ filename: el.download || 'export.png', dataUrl: el.href });
            }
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
        clientWidth: 1280,
        clientHeight: 1280,
        focus: () => {},
        select: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0, right: 1280, bottom: 1280, width: 1280, height: 1280 })
    };
    return el;
}

[
    'map-canvas', 'grid-canvas', 'tileset-canvas', 'dock-tileset-canvas',
    'live-prop-preview-canvas', 'mat-prop-clump-horizon-canvas',
    'mat-props-preview-canvas', 'trans-matrix-canvas',
    'terrain-tileset-canvas', 'terrain-preview-canvas'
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
            const tag = id.includes('canvas')
                ? 'CANVAS'
                : (id.includes('input') || id.includes('chk') || id.includes('depth') || id.includes('frame-') ? 'INPUT' : 'DIV');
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
                if (typeof c.onload === 'function') c.onload();
            } else if (typeof val === 'string' && val.startsWith('data:image/png;base64,')) {
                const pngBuf = Buffer.from(val.slice('data:image/png;base64,'.length), 'base64');
                loadImage(pngBuf).then(decoded => {
                    c.width = decoded.width;
                    c.height = decoded.height;
                    c.naturalWidth = decoded.width;
                    c.naturalHeight = decoded.height;
                    const ctx = c.getContext('2d');
                    ctx.clearRect(0, 0, c.width, c.height);
                    ctx.drawImage(decoded, 0, 0);
                    if (typeof c.onload === 'function') c.onload();
                }).catch(() => {
                    if (typeof c.onload === 'function') c.onload();
                });
            } else if (typeof c.onload === 'function') {
                c.onload();
            }
        }
    });
    return c;
};

// Load production modules in exact `index.html` script order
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
    'js/ui/assetManager.js',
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

const { state, initMapData } = window.TileWeaver.stateModule;
const history = window.TileWeaver.history;
const hge = window.TileWeaver.highGrassEngine;
const fcs = window.TileWeaver.foliageClumpScatter;
const cliffElevation = window.TileWeaver.cliffElevation;
const cliffNavCompiler = window.TileWeaver.cliffNavCompiler;
const autotile = window.TileWeaver.autotile;
const rendering = window.TileWeaver.rendering;
const exportImport = window.TileWeaver.exportImport;
const terrainSwatches = window.TileWeaver.terrainSwatches;
const tilesetManager = window.TileWeaver.tilesetManager;
const materialClumpUI = window.TileWeaver.materialClumpScatterUI;
const materialProperties = window.TileWeaver.materialProperties;
const tileProperties = window.TileWeaver.tileProperties;
const horizonWidget = window.TileWeaver.horizonPreviewWidget;
const walkDummy = window.TileWeaver.walkDummyPreview;

const TileWeaverHighGrass = require('../plugins/phaser/TileWeaverHighGrass.js');
const TileWeaverCliffNav = require('../plugins/phaser/TileWeaverCliffNav.js');
global.window.TileWeaverCliffNav = TileWeaverCliffNav;

const phaserCode = fs.readFileSync(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverPhaser.js'), 'utf8');
const phaserCjs = phaserCode.replace('export class TileWeaverPhaser', 'class TileWeaverPhaser') + '\nmodule.exports = { TileWeaverPhaser };';
const phaserMod = { exports: {} };
new Function('module', 'exports', phaserCjs)(phaserMod, phaserMod.exports);
const { TileWeaverPhaser } = phaserMod.exports;

const { createTallGrassOverlay6x3Canvas } = require('./generate_tall_grass_6x3_tileset.js');
const { createTallGrassClumpsStripCanvas, verifyTallGrassClumpsStripCanvas } = require('./generate_tall_grass_clumps_strip.js');
const { createHighlandCliff6x5Canvas } = require('./generate_cliff_6x5_tileset.js');

let passedCount = 0;
function logPass(label) {
    passedCount++;
    console.log(`  ✅ PASS: ${label}`);
}

function registerCanvasWithDataUrl(canvas) {
    canvas.naturalWidth = canvas.width;
    canvas.naturalHeight = canvas.height;
    const dataUrl = canvas.toDataURL('image/png');
    dataUrlCanvasRegistry.set(dataUrl, canvas);
    return { canvas, dataUrl };
}

function setupCleanMapWithTurfAndClumps(mapW = 16, mapH = 16) {
    state.mapWidth = mapW;
    state.mapHeight = mapH;
    state.TILE_SIZE = 32;
    state.zoomLevel = 1.0;
    state.panX = 0;
    state.panY = 0;
    state.tilesets = [];
    state.assets = [];
    state.autotiles = [];
    state.materials = [];
    state.animatedTiles = [];
    state.selectedObjectId = null;
    state.currentTool = 'terrain';
    state.showHighGrass = false;
    state.dimInactiveLayers = false;
    initMapData();
    history.clearHistory();
    hge.invalidateHighGrassCaches();
    fcs.invalidateClumpFrameCache();
    autotile.invalidateAutotileCaches();
    rendering.initRenderingElements();
    rendering.markAllChunksDirty();

    // 1. Load 32x32 Dual-Grid Tall Grass Turf (`192x96` 6x3 sheet)
    const turfAsset = registerCanvasWithDataUrl(createTallGrassOverlay6x3Canvas());
    const turfTs = {
        id: 'ts_turf_6x3',
        name: 'tall_grass_overlay_6x3',
        filename: 'tall_grass_overlay_6x3.png',
        isCollection: false,
        image: turfAsset.canvas,
        dataUrl: turfAsset.dataUrl,
        imagewidth: 192,
        imageheight: 96,
        tilewidth: 32,
        tileheight: 32,
        margin: 0,
        spacing: 0,
        columns: 6,
        tilecount: 18,
        firstgid: 1,
        tileProperties: {}
    };

    // 2. Load 256x112 4-Clump Strip Sheet (`4 x 64x112`)
    const clumpAsset = registerCanvasWithDataUrl(createTallGrassClumpsStripCanvas());
    const clumpStripTs = {
        id: 'ts_clumps_strip',
        name: 'tall_grass_clumps_64x112',
        filename: 'tall_grass_clumps_64x112.png',
        isCollection: false,
        image: clumpAsset.canvas,
        dataUrl: clumpAsset.dataUrl,
        imagewidth: 256,
        imageheight: 112,
        tilewidth: 32,
        tileheight: 32,
        margin: 0,
        spacing: 0,
        columns: 8,
        tilecount: 24,
        firstgid: 19,
        tileProperties: {}
    };

    state.tilesets.push(turfTs, clumpStripTs);

    // Build 15-tile Dual-Grid mapping (`DUALGRID_6X3_MATRIX` stores `'grid_0'..'grid_15'` slot strings)
    const matrix6x3 = window.TileWeaver.constants.DUALGRID_6X3_MATRIX;
    const dgMapping = {};
    for (let ry = 0; ry < 3; ry++) {
        for (let cx = 0; cx < 6; cx++) {
            const slotKey = matrix6x3[ry][cx];
            if (typeof slotKey === 'string' && slotKey.startsWith('grid_')) {
                dgMapping[slotKey] = [{ tx: cx, ty: ry, weight: 100 }];
            }
        }
    }

    state.autotiles.push({
        id: 'at_turf_dg',
        name: 'Short Turf to Tall Grass',
        mode: 'overlay_dualgrid',
        isOverlayMode: true,
        tilesetId: turfTs.id,
        mat1Name: 'Short Turf',
        mat2Name: 'Tall Grass',
        mapping: dgMapping
    });

    terrainSwatches.syncMaterialsFromAutotiles();

    // Fill layer 0 base cells with Short Turf `(1, 1)`
    state.mapLayers[0].isDualGrid = true;
    for (let r = 0; r < mapH; r++) {
        for (let c = 0; c < mapW; c++) {
            state.mapLayers[0].data[r][c] = {
                tx: 1,
                ty: 1,
                tilesetId: turfTs.id,
                autotileId: 'at_turf_dg',
                isDualGridComposite: true
            };
        }
    }

    const tallMat = state.materials.find(m => m.name === 'Tall Grass');
    return { turfTs, clumpStripTs, tallMat };
}

function paintDualGridPatch(layerIdx, minVx, minVy, maxVx, maxVy, vertexVal) {
    const layer = state.mapLayers[layerIdx];
    for (let vy = minVy; vy <= maxVy; vy++) {
        for (let vx = minVx; vx <= maxVx; vx++) {
            layer.terrainVertices[vy][vx] = vertexVal;
        }
    }
    const r0 = Math.max(0, minVy - 1);
    const r1 = Math.min(state.mapHeight - 1, maxVy);
    const c0 = Math.max(0, minVx - 1);
    const c1 = Math.min(state.mapWidth - 1, maxVx);
    for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
            layer.data[r][c] = autotile.getDualGridTileForCell(layerIdx, c, r, 'at_turf_dg');
            rendering.markLayerChunkDirty(layerIdx, c, r);
        }
    }
    state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
}

(async function runAllClumpScatterSuites() {
    try {
        // =====================================================================
        // GROUP 1: Sample `assets/tall_grass_clumps_64x112.png` & 1-Click Strip Slicer (`RT2-06`)
        // =====================================================================
        console.log('--- Group 1: Sample 256x112 Clump Strip Asset & 1-Click Strip Slicer ---');
        {
            const assetPath = path.join(ROOT_DIR, 'assets', 'tall_grass_clumps_64x112.png');
            assert.strictEqual(fs.existsSync(assetPath), true, 'assets/tall_grass_clumps_64x112.png must exist on disk');
            const diskImg = await loadImage(assetPath);
            assert.strictEqual(diskImg.width, 256);
            assert.strictEqual(diskImg.height, 112);

            const checkCanvas = createCanvas(256, 112);
            checkCanvas.getContext('2d').drawImage(diskImg, 0, 0);
            verifyTallGrassClumpsStripCanvas(checkCanvas);

            const { clumpStripTs, tallMat: meadowSampleMat } = setupCleanMapWithTurfAndClumps(10, 10);
            const sliced = fcs.sliceTilesetIntoStripClumps(clumpStripTs, 64, 112, 100);
            assert.strictEqual(sliced.length, 4, '256x112 strip must slice into 4 non-empty 64x112 clump descriptors');
            for (let i = 0; i < 4; i++) {
                assert.strictEqual(sliced[i].kind, 'strip');
                assert.strictEqual(sliced[i].sx, i * 64);
                assert.strictEqual(sliced[i].sy, 0);
                assert.strictEqual(sliced[i].sw, 64);
                assert.strictEqual(sliced[i].sh, 112);
                assert.strictEqual(sliced[i].image, undefined, 'ClumpRef must contain 0 DOM image references (RT2-12)');
            }

            // Scattered Meadow Seed-Plume Pixel Density Proof: render a full 8x8 scattered meadow and verify
            // Frame 3 wheat/foxtail panicles remain slender 1-3px grain accents across the composited canvas (0 thick yellow blobs)
            meadowSampleMat.isBush = true;
            meadowSampleMat.scatterClumps = sliced;
            meadowSampleMat.canopyHeightPx = 112;
            meadowSampleMat.bushDepthPx = 92;
            paintDualGridPatch(0, 1, 2, 9, 9, meadowSampleMat.vertexVal);
            state.highGrassRevision++;
            rendering.resizeCanvases();
            rendering.drawMap();
            const meadowImg = document.getElementById('map-canvas').getContext('2d').getImageData(0, 0, 320, 320).data;
            let meadowPlumePx = 0;
            let meadowMaxPlumeRun = 0;
            for (let y = 0; y < 320; y++) {
                let run = 0;
                for (let x = 0; x < 320; x++) {
                    const p = (y * 320 + x) * 4;
                    const isPlumeCol = meadowImg[p + 3] === 255 && (
                        (meadowImg[p] === 161 && meadowImg[p + 1] === 98 && meadowImg[p + 2] === 20) ||
                        (meadowImg[p] === 230 && meadowImg[p + 1] === 170 && meadowImg[p + 2] === 44) ||
                        (meadowImg[p] === 253 && meadowImg[p + 1] === 226 && meadowImg[p + 2] === 108)
                    );
                    if (isPlumeCol) {
                        meadowPlumePx++;
                        run++;
                        if (run > meadowMaxPlumeRun) meadowMaxPlumeRun = run;
                    } else {
                        run = 0;
                    }
                }
            }
            assert.ok(meadowPlumePx >= 300, `Scattered meadow must exhibit visible Frame 3 golden panicle accents (got ${meadowPlumePx} px)`);
            assert.ok(meadowMaxPlumeRun <= 5, `Composited scattered meadow panicle runs must stay slender (<= 5px, got ${meadowMaxPlumeRun}px — zero yellow blobs)`);

            // Nearest-neighbor smoothing guard + 0.50x cliff-foot tapered & +/-10-deg parted Frame 3 panicle connectivity proof:
            // Even when a caller passes a fresh default Canvas2D context (`imageSmoothingEnabled === true`), `renderScatteredClumpsForLayer`
            // must enforce nearest-neighbor crispness (0 bilinear intermediate-alpha blur, 0 floating panicle specks) and restore caller state.
            const freshPartCanvas = createCanvas(96, 128);
            const freshPartCtx = freshPartCanvas.getContext('2d');
            freshPartCtx.imageSmoothingEnabled = true;
            const singleCliffFootPartedClump = [{
                subX: 4,
                subY: 6,
                macroCol: 2,
                macroRow: 3,
                xRoot: 48,
                yRoot: 118,
                drawW: 40,
                drawH: 54,
                tierZ: 0,
                isCore: true,
                flipH: true,
                clumpIndex: 3,
                clumpRef: sliced[3],
                materialId: meadowSampleMat.id,
                vertexVal: meadowSampleMat.vertexVal
            }];
            const drawnParted = fcs.renderScatteredClumpsForLayer(
                freshPartCtx, 0, state.mapLayers[0], 0, 0, 4, 4, 0, 0, null,
                {
                    preCollectedClumps: singleCliffFootPartedClump,
                    partingTarget: { x: 34, y: 112, tierZ: 0 }
                }
            );
            assert.strictEqual(drawnParted, 1);
            assert.strictEqual(freshPartCtx.imageSmoothingEnabled, true, 'renderScatteredClumpsForLayer must restore caller imageSmoothingEnabled state');
            const partedData = freshPartCtx.getImageData(0, 0, 96, 128).data;
            let partedPlumePx = 0;
            let bilinearBlurredEdgePx = 0;
            const pVis8 = new Uint8Array(96 * 128);
            const pQ8 = [];
            for (let y = 104; y < 124; y++) {
                for (let x = 16; x < 80; x++) {
                    const pos = y * 96 + x;
                    if (partedData[pos * 4 + 3] >= 180) {
                        pVis8[pos] = 1;
                        pQ8.push(pos);
                    }
                }
            }
            while (pQ8.length > 0) {
                const cur = pQ8.pop();
                const cx = cur % 96;
                const cy = (cur / 96) | 0;
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        if (dx === 0 && dy === 0) continue;
                        const nx = cx + dx;
                        const ny = cy + dy;
                        if (nx < 0 || nx >= 96 || ny < 0 || ny >= 128) continue;
                        const nPos = ny * 96 + nx;
                        if (!pVis8[nPos] && partedData[nPos * 4 + 3] >= 180) {
                            pVis8[nPos] = 1;
                            pQ8.push(nPos);
                        }
                    }
                }
            }
            let partedFloatingPlumePx = 0;
            for (let y = 0; y < 104; y++) {
                for (let x = 0; x < 96; x++) {
                    const pos = y * 96 + x;
                    const off = pos * 4;
                    const a = partedData[off + 3];
                    if (a > 0 && a < 255) bilinearBlurredEdgePx++;
                    const isPlume = a === 255 && (
                        (partedData[off] === 161 && partedData[off + 1] === 98 && partedData[off + 2] === 20) ||
                        (partedData[off] === 230 && partedData[off + 1] === 170 && partedData[off + 2] === 44) ||
                        (partedData[off] === 253 && partedData[off + 1] === 226 && partedData[off + 2] === 108)
                    );
                    if (isPlume) {
                        partedPlumePx++;
                        if (!pVis8[pos]) partedFloatingPlumePx++;
                    }
                }
            }
            assert.ok(partedPlumePx >= 20, `0.50x cliff-foot parted Frame 3 clump must retain visible panicle pixels (got ${partedPlumePx})`);
            assert.strictEqual(bilinearBlurredEdgePx, 0, `Upper canopy must render 100% nearest-neighbor crisp without bilinear alpha fringes (got ${bilinearBlurredEdgePx})`);
            assert.strictEqual(partedFloatingPlumePx, 0, `0.50x cliff-foot + 10-deg parted Frame 3 panicles must remain 100% connected to grass cushion (got ${partedFloatingPlumePx} floating px)`);

            // Blank transparent frame skipping verification
            const sparseStrip = createCanvas(192, 112);
            const sCtx = sparseStrip.getContext('2d');
            sCtx.fillStyle = '#24904c';
            sCtx.fillRect(16, 16, 32, 90); // Frame 0 painted; Frame 1 empty transparent; Frame 2 painted
            sCtx.fillRect(128 + 16, 16, 32, 90);
            const sparseSliced = fcs.sliceTilesetIntoStripClumps({ id: 'ts_sp', name: 'sp', isCollection: false, image: sparseStrip }, 64, 112);
            assert.strictEqual(sparseSliced.length, 2, 'Empty transparent frames in strip sheet must be skipped automatically');
            assert.strictEqual(sparseSliced[0].sx, 0);
            assert.strictEqual(sparseSliced[1].sx, 128);
            logPass('1.1 assets/tall_grass_clumps_64x112.png verified (4 x 64x112 frames >= 94px) & 1-click slicer skips blank frames');
        }

        // =====================================================================
        // GROUP 2: Material UI `252px` Unlock, Whitelist Persistence, Undo/Redo & Deletion Hygiene (`RT2-03/04/05/12/13`)
        // =====================================================================
        console.log('\n--- Group 2: Material Properties UI, Whitelist Persistence, Undo/Redo & Deletion Hygiene ---');
        {
            const { turfTs, clumpStripTs, tallMat } = setupCleanMapWithTurfAndClumps(10, 10);
            materialProperties.initMaterialPropertiesUI();
            tileProperties.initTilePropertiesUI();
            horizonWidget.initHorizonPreviewWidgetUI();

            // Open Material Properties for `Tall Grass` -> before clumps, max depth is 32px
            materialProperties.openMaterialPropertiesModal(tallMat.id);
            const chkBush = document.getElementById('mat-prop-chk-bush');
            const depthInput = document.getElementById('mat-prop-bush-depth');
            chkBush.checked = true;
            chkBush.dispatchEvent('change');
            assert.strictEqual(depthInput.max, '32', 'Before attaching tall clumps, 32px turf swatch clamps slider max to 32px');

            // Select `tall_grass_clumps_64x112` in `#mat-prop-clump-source-ts` and click `+ Slice Strip` (`RT2-04`)
            const tsSel = document.getElementById('mat-prop-clump-source-ts');
            tsSel.value = clumpStripTs.id;
            tsSel.dispatchEvent('change');
            assert.strictEqual(document.getElementById('mat-prop-clump-frame-w').value, '64');
            assert.strictEqual(document.getElementById('mat-prop-clump-frame-h').value, '112');

            document.getElementById('btn-mat-prop-slice-strip').click();
            assert.strictEqual(Array.isArray(tallMat.scatterClumps) && tallMat.scatterClumps.length, 4);
            assert.strictEqual(tallMat.canopyHeightPx, 112);
            assert.strictEqual(depthInput.max, '112', 'Attaching 64x112 clumps MUST dynamically unlock Wading Depth slider max to 112px (RT2-04)!');
            assert.ok(tallMat.bushDepthPx >= 88 && tallMat.bushDepthPx <= 96, `Default clump wading depth should auto-set ~82% (~92px), got ${tallMat.bushDepthPx}px`);

            // Set custom 94px depth + Lush density and close modal (commits 1 coalesced history snapshot)
            depthInput.value = '94';
            depthInput.dispatchEvent('change');
            const densitySel = document.getElementById('mat-prop-clump-density');
            densitySel.value = 'lush';
            densitySel.dispatchEvent('change');
            materialProperties.closeMaterialPropertiesModal();

            // `RT2-03`: `syncMaterialsFromAutotiles()` & `duplicateMaterial()` MUST NOT wipe `scatterClumps`!
            terrainSwatches.syncMaterialsFromAutotiles();
            const syncedMat = state.materials.find(m => m.name === 'Tall Grass');
            assert.strictEqual(syncedMat.scatterClumps.length, 4, 'syncMaterialsFromAutotiles MUST preserve scatterClumps (RT2-03)');
            assert.strictEqual(syncedMat.canopyHeightPx, 112);
            assert.strictEqual(syncedMat.bushDepthPx, 94);
            assert.strictEqual(syncedMat.scatterDensity, 'lush');

            terrainSwatches.duplicateMaterial(syncedMat.id);
            const copyMat = state.materials.find(m => m.name === 'Tall Grass (Copy)');
            assert.ok(copyMat && Array.isArray(copyMat.scatterClumps) && copyMat.scatterClumps.length === 4, 'duplicateMaterial MUST deep-clone scatterClumps (RT2-03)');
            assert.notStrictEqual(copyMat.scatterClumps, syncedMat.scatterClumps, 'Duplicated scatterClumps array must not alias original');

            // `RT2-12`: `Ctrl+Z` (`history.undo()`) -> `Ctrl+Y` (`history.redo()`) MUST NOT corrupt `scatterClumps` or crash `drawMap()`!
            history.undo(); // undoes duplicateMaterial
            assert.strictEqual(state.materials.some(m => m.name === 'Tall Grass (Copy)'), false);
            history.undo(); // undoes Material Properties modal session
            const preModalMat = state.materials.find(m => m.name === 'Tall Grass');
            assert.strictEqual(preModalMat.scatterClumps, undefined, 'Undo must revert modal clump attachment cleanly');
            history.redo(); // redoes Material Properties modal session
            const redoneMat = state.materials.find(m => m.name === 'Tall Grass');
            assert.strictEqual(redoneMat.scatterClumps.length, 4, 'Redo must restore all 4 pure-JSON scatterClumps cleanly (RT2-12)');
            assert.strictEqual(redoneMat.bushDepthPx, 94);
            paintDualGridPatch(0, 2, 2, 5, 5, redoneMat.vertexVal);
            rendering.drawMap(); // Must draw resolved frames without `{}` TypeError!

            // Locked User Directive #2: Right Inspector 64x64 preview (`#live-prop-preview-canvas`) interactive horizon drag on clump-backed anchor tile `(5, 0)`!
            state.activeTilesetIndex = 0; // `turfTs`
            state.selectedStamp = { startCol: 5, startRow: 0, col: 5, row: 0, cols: 1, rows: 1 };
            tileProperties.updateLiveTilePropertiesPanel();
            assert.strictEqual(document.getElementById('live-prop-bush-depth').max, '112', 'Right Inspector must unlock 112px max depth on clump-backed anchor tile');
            const liveCanvas = document.getElementById('live-prop-preview-canvas');
            (liveCanvas.listeners.mousedown || []).forEach(fn => fn({ button: 0, clientY: 28, preventDefault: () => {} }));
            (windowListeners.mouseup || []).forEach(fn => fn({}));
            assert.ok(redoneMat.bushDepthPx >= 85 && redoneMat.bushDepthPx <= 102, `Dragging Right Inspector 160px horizon at Y=28 updates material depth (${redoneMat.bushDepthPx}px)`);
            logPass('2.1 Material UI 112px unlock, syncMaterials/duplicate preservation, Ctrl+Z/Y pure-JSON safety & Right Inspector 64x64 160px horizon drag');

            // `RT2-05`: Collection Clump Attachment + Collection Image Deletion & Tileset Deletion Pruning Hygiene
            const collTs = window.TileWeaver.stateModule.createNewCollectionTileset('Custom Flora Clumps');
            const cImg1 = registerCanvasWithDataUrl(createCanvas(64, 110));
            const cImg2 = registerCanvasWithDataUrl(createCanvas(64, 100));
            const imObj1 = window.TileWeaver.stateModule.addCollectionImage(collTs, 'Clump A', 'clump_a.png', cImg1.canvas, cImg1.dataUrl, 'bottom-center');
            const imObj2 = window.TileWeaver.stateModule.addCollectionImage(collTs, 'Clump B', 'clump_b.png', cImg2.canvas, cImg2.dataUrl, 'bottom-center');
            state.tilesets.push(collTs);

            redoneMat.scatterClumps = [];
            delete redoneMat.canopyHeightPx;
            materialProperties.openMaterialPropertiesModal(redoneMat.id);
            tsSel.value = collTs.id;
            tsSel.dispatchEvent('change');
            document.getElementById('btn-mat-prop-add-collection').click();
            materialProperties.closeMaterialPropertiesModal();
            assert.strictEqual(redoneMat.scatterClumps.length, 2);
            assert.strictEqual(redoneMat.canopyHeightPx, 110);

            // Delete `imObj1` (`110px`) via `handleDeleteCollectionImage(..., true)` -> `scatterClumps` shrinks to 1 (`100px`)
            tilesetManager.handleDeleteCollectionImage(collTs, imObj1.id, true);
            assert.strictEqual(redoneMat.scatterClumps.length, 1, 'Deleting Collection image 1 must prune its clump reference (RT2-05)');
            assert.strictEqual(redoneMat.canopyHeightPx, 100, 'canopyHeightPx must recompute down to surviving 100px clump');

            // Delete entire `collTs` Collection Tileset -> `scatterClumps` emptied and `bushDepthPx` clamped back <= 32px!
            state.activeTilesetIndex = state.tilesets.indexOf(collTs);
            tilesetManager.handleDeleteTileset();
            assert.strictEqual(redoneMat.scatterClumps, undefined, 'Deleting last clump tileset must clear orphaned scatterClumps (RT2-05)');
            assert.ok(redoneMat.bushDepthPx <= 32, `Orphaned bushDepthPx must clamp back <= 32px so invisible 96px grass never lingers (got ${redoneMat.bushDepthPx}px)`);
            logPass('2.2 Collection clump attachment & automatic orphan pruning on Collection image / tileset deletion (RT2-05)');
        }

        // =====================================================================
        // GROUP 3: `1-Tile` Narrow Strips, Road-Safe Jitter, Overdraw Cap & 2.5D Cliff Tapering (`RT2-07/08/09/15`)
        // =====================================================================
        console.log('\n--- Group 3: 1-Tile Narrow Strips, Road-Safe Jitter, Fill-Rate Cap & 2.5D Cliff Envelope ---');
        {
            const { clumpStripTs, tallMat } = setupCleanMapWithTurfAndClumps(16, 16);
            tallMat.isBush = true;
            tallMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(clumpStripTs, 64, 112, 100);
            tallMat.canopyHeightPx = 112;
            tallMat.bushDepthPx = 92;
            tallMat.scatterDensity = 'normal';
            tallMat.edgeTaper = true;

            // 3.1 `1-Tile` (`32px`) Horizontal Strip (`vy = 6..7`, `vx = 3..11` -> cell row `r = 6` has all 4 sub-cells active;
            //     border rows `r = 5` and `r = 7` have 2 sub-cells active; outer 4 corner cells `(2,5),(11,5),(2,7),(11,7)` have 1 sub-cell active!)
            paintDualGridPatch(0, 3, 6, 11, 7, tallMat.vertexVal);
            state.highGrassRevision++;

            const stripClumps = fcs.collectScatteredClumpsInRect({
                state,
                layer: state.mapLayers[0],
                layerIndex: 0,
                minCol: 0,
                minRow: 0,
                maxCol: 15,
                maxRow: 15
            });
            assert.ok(stripClumps.length > 0, '1-tile strip must spawn scattered clumps');

            const coreStripClumps = stripClumps.filter(c => c.macroRow === 6 && c.macroCol >= 3 && c.macroCol <= 10);
            assert.strictEqual(coreStripClumps.length, 8, 'Every 32x32 cell along a 1-tile strip must spawn 1 Core Hero Clump (RT2-09)');
            for (const cc of coreStripClumps) {
                assert.strictEqual(cc.isCore, true);
                assert.ok(cc.drawH >= 100, `1-tile strip Core Clump height (${cc.drawH}px) must stay >= 100px (>= 62% of 160px sprite! RT2-09)`);
            }

            const cornerFeathers = stripClumps.filter(c => !c.isCore);
            assert.strictEqual(cornerFeathers.length, 4, '4 outer single-vertex Dual-Grid corners must spawn 4 Feather Tufts');
            for (const ft of cornerFeathers) {
                assert.ok(ft.drawH >= 60 && ft.drawH <= 72, `Outer single-corner feather tuft must taper to ~67px (got ${ft.drawH}px)`);
            }

            // Verify 'sparse' density STILL keeps 100% of clumps on narrow 1-tile strips (`RT2-09`)
            tallMat.scatterDensity = 'sparse';
            const sparseOnNarrowStrip = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 });
            assert.strictEqual(
                sparseOnNarrowStrip.filter(c => c.macroRow === 6 && c.macroCol >= 3 && c.macroCol <= 10).length,
                8,
                'Sparse density must never punch bald holes into narrow 1-tile stealth strips'
            );
            tallMat.scatterDensity = 'normal';
            logPass('3.1 1-tile (32px) strip spawns full >= 100px Core Hero Clumps while outer single corners taper to ~67px feathers (RT2-09)');

            // 3.2 Fill-Rate Overdraw Cap (`RT2-15`) & Sparse < Normal < Lush monotonicity on a `10x10` (`100`-cell) meadow
            setupCleanMapWithTurfAndClumps(14, 14);
            const meadowMat = state.materials.find(m => m.name === 'Tall Grass');
            meadowMat.isBush = true;
            meadowMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(state.tilesets[1], 64, 112, 100);
            meadowMat.canopyHeightPx = 112;
            meadowMat.bushDepthPx = 92;
            paintDualGridPatch(0, 2, 2, 11, 11, meadowMat.vertexVal); // 10x10 vertices -> 11x11 = 121 Dual-Grid cells (400 active 16px sub-cells)
            state.highGrassRevision++;

            meadowMat.scatterDensity = 'sparse';
            const countSparse = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 }).length;
            meadowMat.scatterDensity = 'normal';
            const countNormal = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 }).length;
            meadowMat.scatterDensity = 'lush';
            const countLush = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 }).length;

            assert.ok(countSparse < countNormal && countNormal < countLush, `Density counts must satisfy Sparse (${countSparse}) < Normal (${countNormal}) < Lush (${countLush})`);
            assert.ok(countNormal <= 130, `Normal density on 10x10 patch must spawn ~1 clump/tile (${countNormal} <= 130, preventing 28x overdraw bomb! RT2-15)`);
            meadowMat.scatterDensity = 'normal';
            logPass(`3.2 Brick-staggered macro-lattice caps overdraw (Sparse=${countSparse} < Normal=${countNormal} < Lush=${countLush}, RT2-15)`);

            // 3.3 Upper-Layer Cobblestone Road & `Solid (X)` Containment (`0.0px` lateral or south road invasion! `RT2-08`)
            const roadLayer = window.TileWeaver.stateModule.createNewLayerObject('Cobblestone Road', 'tilelayer');
            state.mapLayers.push(roadLayer);
            // Carve a vertical North-South cobblestone road down `col = 6` (`x = 192 .. 224px`) across the meadow!
            for (let r = 0; r < 14; r++) {
                roadLayer.data[r][6] = { tx: 1, ty: 1, tilesetId: state.tilesets[0].id };
            }
            // Also block `(col = 9, row = 6)` via `passabilityGrid = 2` (`Solid X`)
            state.passabilityGrid[6][9] = 2;
            state.structureRevision++;
            state.highGrassRevision++;

            const roadSafeClumps = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 });
            const roadLeftPx = 6 * 32;  // 192px
            const roadRightPx = 7 * 32; // 224px
            for (const cl of roadSafeClumps) {
                assert.notStrictEqual(cl.macroCol, 6, 'Zero clumps may spawn on road-cancelled column 6 (RT2-08)');
                assert.strictEqual(cl.macroCol === 9 && cl.macroRow === 6, false, 'Zero clumps may spawn on Solid-X cell (9, 6)');
                const leftEdge = cl.xRoot - cl.drawW * 0.5;
                const rightEdge = cl.xRoot + cl.drawW * 0.5;
                if (cl.macroCol < 6) {
                    assert.ok(rightEdge <= roadLeftPx + 0.5, `West clump [${leftEdge}..${rightEdge}] must NOT invade road [192..224] (RT2-08)`);
                } else if (cl.macroCol > 6) {
                    assert.ok(leftEdge >= roadRightPx - 0.5, `East clump [${leftEdge}..${rightEdge}] must NOT invade road [192..224] (RT2-08)`);
                }
            }
            logPass('3.3 Neighbor-repelling safe jitter guarantees 0.0px clump invasion onto upper-layer roads & Solid-X cells (RT2-08)');

            // 3.4 2.5D Cliff Overhang Pocket Suppression/Clamp & South Cliff-Base Brow Tapering (`RT2-07`)
            setupCleanMapWithTurfAndClumps(16, 16);
            const cliffAsset = registerCanvasWithDataUrl(createHighlandCliff6x5Canvas());
            const cliffTs = {
                id: 'ts_cliff_6x5',
                name: 'highland_cliff_6x5',
                filename: 'highland_cliff_6x5.png',
                isCollection: false,
                image: cliffAsset.canvas,
                dataUrl: cliffAsset.dataUrl,
                imagewidth: 192,
                imageheight: 160,
                tilewidth: 32,
                tileheight: 32,
                margin: 0,
                spacing: 0,
                columns: 6,
                tilecount: 30,
                firstgid: 43,
                tileProperties: {}
            };
            state.tilesets.push(cliffTs);
            const cliffMapping = {};
            const cliffMatrix = window.TileWeaver.constants.CLIFF_DIORAMA_6X5_MATRIX;
            for (let ry = 0; ry < 5; ry++) {
                for (let cx = 0; cx < 6; cx++) {
                    const slotName = cliffMatrix[ry][cx];
                    if (slotName) cliffMapping[slotName] = [{ tx: cx, ty: ry, weight: 100 }];
                }
            }
            state.autotiles.push({
                id: 'at_cliff',
                name: 'Highland Cliff',
                mode: 'cliff_6x5',
                isCliff: true,
                tilesetId: cliffTs.id,
                mat1Name: 'Short Turf',
                mat2Name: 'Highland Cliff',
                mapping: cliffMapping
            });
            terrainSwatches.syncMaterialsFromAutotiles();

            const cliffGrassMat = state.materials.find(m => m.name === 'Tall Grass');
            cliffGrassMat.isBush = true;
            cliffGrassMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(state.tilesets[1], 64, 112, 100);
            cliffGrassMat.canopyHeightPx = 112;
            cliffGrassMat.bushDepthPx = 92;

            // Paint Tall Grass across the whole central region `vx = 2..13, vy = 2..14`
            paintDualGridPatch(0, 2, 2, 13, 14, cliffGrassMat.vertexVal);

            // Raise a `2x` (`64px`) `Z = 1` cliff plateau across `col = 3..9, row = 4..6` (`vx = 3..10, vy = 4..7`)
            state.cliffBrushHeight = 2;
            const plateauPts = [];
            for (let r = 4; r <= 6; r++) {
                for (let c = 3; c <= 9; c++) {
                    plateauPts.push({ col: c, row: r });
                }
            }
            cliffElevation.applyElevationSculptStroke(0, plateauPts, { isStrokeStart: true, modeOverride: 'raise' });
            state.highGrassRevision++;

            const navCliff = cliffNavCompiler.compileMapCliffNav16();
            const cliffClumps = fcs.collectScatteredClumpsInRect({
                state,
                layer: state.mapLayers[0],
                layerIndex: 0,
                nav: navCliff
            });

            // Check clumps on `Z = 0` immediately south of the cliff foot (`IN_SHADOW_BIT = 1 << 13` at `macroRow = 9`)
            // vs >= 2 rows south (`macroRow >= 11`) in open lowland!
            const IN_SHADOW_BIT = window.TileWeaver.constants.NAV16_SCHEMA.IN_SHADOW_BIT;
            const southCliffFootClumps = cliffClumps.filter(c => {
                if (c.tierZ !== 0 || c.macroCol < 4 || c.macroCol > 8) return false;
                const nwHere = navCliff.data[c.subY * navCliff.width + c.subX] || 0;
                return (nwHere & IN_SHADOW_BIT) !== 0;
            });
            const openSouthMeadowClumps = cliffClumps.filter(c => c.tierZ === 0 && c.macroRow >= 11 && c.macroRow <= 13 && c.macroCol >= 4 && c.macroCol <= 8);

            assert.ok(southCliffFootClumps.length > 0, 'Grass at south foot of Z=1 cliff must spawn nestled base tufts');
            for (const baseC of southCliffFootClumps) {
                assert.ok(baseC.drawH <= 56, `South cliff-foot Z=0 clump (${baseC.drawH}px) MUST auto-taper <= 56px below Z=1 tops=60 brow (RT2-07)`);
            }
            assert.ok(openSouthMeadowClumps.length > 0 && openSouthMeadowClumps.every(c => c.drawH >= 100), 'Clumps >= 2 rows south of cliff rise to full >= 100px height');

            // Behind-cliff northern overhang pocket (`upZ > lowZ` at `tierZ = 0`): any surviving pocket clump must never stab above rim!
            for (const pc of cliffClumps) {
                if (pc.tierZ === 0) {
                    const sx = Math.min(navCliff.width - 1, Math.max(0, Math.floor(pc.xRoot / 16)));
                    const sy = Math.min(navCliff.height - 1, Math.max(0, Math.floor((pc.yRoot - 1) / 16)));
                    const nw = navCliff.data[sy * navCliff.width + sx] || 0;
                    if ((nw & 0x0F) > ((nw & 0xF0) >>> 4)) {
                        let rimSy = sy;
                        while (rimSy > 0 && ((navCliff.data[(rimSy - 1) * navCliff.width + sx] & 0x0F) > ((navCliff.data[(rimSy - 1) * navCliff.width + sx] & 0xF0) >>> 4))) {
                            rimSy--;
                        }
                        assert.ok(pc.yRoot - pc.drawH >= rimSy * 16, 'Behind-cliff pocket grass must NEVER stab upward above northern cliff rim (RT2-07)');
                    }
                }
            }
            logPass('3.4 2.5D Cliff overhang pocket clearance & south cliff-base tapering (<= 56px below Z=1 brow) verified (RT2-07)');
        }

        // =====================================================================
        // GROUP 4: Real `@napi-rs/canvas` Pixel Proofs (`512x512` Chunk Seam, `160px` Walk-Dummy Zero-Ghost Parting, `exportPNG`)
        // =====================================================================
        console.log('\n--- Group 4: Real @napi-rs/canvas Pixel Proofs (512px Chunk Seam, 160px Walk-Dummy & exportPNG) ---');
        {
            // 4.1 `512x512` Offscreen Chunk Seam Guillotine & Erase Invalidation Proof (`40x40 = 1600` cells -> `canUseChunkCache() === true`, `RT2-02`)
            const { tallMat } = setupCleanMapWithTurfAndClumps(40, 40);
            // Replace `turfTs` with a distinct flat tan dirt sheet so emerald clump blades crossing into `Chunk cy=0` are 100% unambiguous!
            const tanSheet = createCanvas(192, 96);
            const tanCtx = tanSheet.getContext('2d');
            tanCtx.fillStyle = '#c2a378'; // warm tan ground (`R=194, G=163, B=120`)
            tanCtx.fillRect(0, 0, 192, 96);
            state.tilesets[0].image = tanSheet;

            tallMat.isBush = true;
            tallMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(state.tilesets[1], 64, 112, 100);
            tallMat.canopyHeightPx = 112;
            tallMat.bushDepthPx = 96;

            // Prime `Chunk(0, 0)` (`rows 0..15`, `y = 0..511`) and `Chunk(0, 1)` (`rows 16..31`, `y = 512..1023`) BEFORE painting grass!
            rendering.resizeCanvases();
            rendering.drawMap();

            // Now paint Tall Grass strictly at `vy = 17..19, vx = 4..8` (clumps rooted at `row = 16..18`, `yRoot >= 520px` inside `Chunk cy=1`!)
            paintDualGridPatch(0, 4, 17, 8, 19, tallMat.vertexVal);
            state.highGrassRevision++;
            rendering.drawMap();

            const mapCanvas = document.getElementById('map-canvas');
            const mapCtx = mapCanvas.getContext('2d');
            // Sample `Chunk(0, 0)` right ABOVE the `y = 512` chunk boundary (`x = 128..256, y = 445..510`)!
            const seamBand = mapCtx.getImageData(128, 445, 128, 65).data;
            let emeraldPixelsAcrossChunkSeam = 0;
            for (let i = 0; i < seamBand.length; i += 4) {
                if (seamBand[i + 3] > 200 && seamBand[i + 1] > seamBand[i] + 25) {
                    emeraldPixelsAcrossChunkSeam++;
                }
            }
            assert.ok(
                emeraldPixelsAcrossChunkSeam >= 250,
                `112px clumps rooted in Chunk(cy=1, y>=520) MUST paint their upper 75px canopies across y=512 into cached Chunk(cy=0) (found ${emeraldPixelsAcrossChunkSeam} emerald px, RT2-02)!`
            );

            // Now ERASE `vy = 17..19` back to `0` (Dirt) -> `Chunk(0, 0)` MUST automatically invalidate and clear all overhanging blade tips!
            paintDualGridPatch(0, 4, 17, 8, 19, 0);
            state.highGrassRevision++;
            rendering.drawMap();

            const afterEraseBand = mapCtx.getImageData(128, 445, 128, 65).data;
            let lingeringEmeraldAfterErase = 0;
            for (let i = 0; i < afterEraseBand.length; i += 4) {
                if (afterEraseBand[i + 3] > 200 && afterEraseBand[i + 1] > afterEraseBand[i] + 25) {
                    lingeringEmeraldAfterErase++;
                }
            }
            assert.strictEqual(
                lingeringEmeraldAfterErase,
                0,
                `Erasing row 16..18 in Chunk(cy=1) MUST leave 0 severed blade pixels in neighbor Chunk(cy=0) (got ${lingeringEmeraldAfterErase}, RT2-02)!`
            );
            logPass(`4.1 512x512 chunk cache kept ON: ${emeraldPixelsAcrossChunkSeam} blade px cross y=512 seam & 0 severed tips remain after erase (RT2-02)`);

            // 4.2 `64x160` TastyTails Walk-Dummy `>= 80px` Half-Body Occlusion + Bare-Dirt North Occlusion + Zero-Ghost `±10°` Parting (`RT2-01/13`)
            setupCleanMapWithTurfAndClumps(14, 14);
            const tanBg2 = createCanvas(192, 96);
            tanBg2.getContext('2d').fillStyle = '#c2a378';
            tanBg2.getContext('2d').fillRect(0, 0, 192, 96);
            state.tilesets[0].image = tanBg2;

            const dummyMat = state.materials.find(m => m.name === 'Tall Grass');
            dummyMat.isBush = true;
            dummyMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(state.tilesets[1], 64, 112, 100);
            dummyMat.canopyHeightPx = 112;
            dummyMat.bushDepthPx = 96;

            state.currentTool = 'walkDummy';
            walkDummy.initWalkDummyPreviewUI();
            state.walkDummy.preset = 'tastytails_64x160';
            state.walkDummy.x = 192;
            state.walkDummy.y = 256;

            // Step A: On bare tan dirt (before painting grass), count visible crimson lower-body trouser pixels (`R > 200, G < 50`)
            rendering.resizeCanvases();
            rendering.drawMap();
            const countCrimsonLegs = () => {
                const d = mapCanvas.getContext('2d').getImageData(160, 176, 64, 80).data; // [footY - 80 .. footY]
                let n = 0;
                for (let i = 0; i < d.length; i += 4) {
                    if (d[i] > 200 && d[i + 1] < 45 && d[i + 2] > 50 && d[i + 2] < 110) n++;
                }
                return n;
            };
            const countVisibleFoxEarsAndHead = () => {
                const d = mapCanvas.getContext('2d').getImageData(160, 96, 64, 52).data; // [footY - 160 .. footY - 108]
                let n = 0;
                for (let i = 0; i < d.length; i += 4) {
                    // Fox ear orange `#f97316` or head gold `#fde68a`
                    if (d[i] > 235 && d[i + 1] > 105 && d[i + 2] < 160) n++;
                }
                return n;
            };
            const bareLegsPx = countCrimsonLegs();
            const bareHeadPx = countVisibleFoxEarsAndHead();
            assert.ok(bareLegsPx >= 900, `Bare-ground 64x160 TastyTails dummy must render >= 900 crimson lower-leg pixels (got ${bareLegsPx})`);
            assert.ok(bareHeadPx >= 800, `Bare-ground 64x160 TastyTails dummy must render >= 800 fox-ear/head pixels (got ${bareHeadPx})`);

            // Step B: Paint Tall Grass meadow across `vy = 7..12, vx = 3..10` (`y >= 208px`) -> dummy at `(192, 256)` wades inside grass!
            paintDualGridPatch(0, 3, 7, 10, 12, dummyMat.vertexVal);
            state.highGrassRevision++;
            rendering.drawMap();
            const grassLegsPx = countCrimsonLegs();
            const grassHeadPx = countVisibleFoxEarsAndHead();
            assert.ok(
                grassLegsPx < bareLegsPx * 0.45,
                `Tall Grass clumps MUST occlude majority of 64x160 dummy's lower 80px legs (bare=${bareLegsPx} -> inGrass=${grassLegsPx}, RT2-13)!`
            );
            assert.ok(
                grassHeadPx >= bareHeadPx * 0.85,
                `Upper 160px fox ears & head MUST stay crisp & unoccluded above 104px clumps (bare=${bareHeadPx} -> inGrass=${grassHeadPx})!`
            );

            // Step C: Move 160px dummy onto BARE DIRT 10px NORTH of the Dual-Grid grass edge (`y = 198px < 208px`) -> southern clumps MUST STILL occlude lower legs!
            state.walkDummy.y = 198;
            rendering.drawMap();
            const northDirtLegsSample = (() => {
                const d = mapCanvas.getContext('2d').getImageData(160, 118, 64, 80).data; // [198 - 80 .. 198]
                let crimson = 0;
                let emerald = 0;
                for (let i = 0; i < d.length; i += 4) {
                    if (d[i] > 200 && d[i + 1] < 45) crimson++;
                    if (d[i + 1] > d[i] + 25) emerald++;
                }
                return { crimson, emerald };
            })();
            assert.ok(
                northDirtLegsSample.emerald >= 350 && northDirtLegsSample.crimson < bareLegsPx * 0.65,
                `160px dummy standing on bare dirt 10px north of grass MUST still have lower legs occluded by southern clumps (emerald=${northDirtLegsSample.emerald}, crimson=${northDirtLegsSample.crimson}, RT2-06/13)!`
            );

            // Step D: Adversarial Zero-Ghost Parting Proof (`RT2-01`)!
            // Swap clump graphic to a crisp 6px-wide bright magenta vertical test post (`x = 29..34, y = 4..111`)
            const postSheet = createCanvas(64, 112);
            const pCtx = postSheet.getContext('2d');
            pCtx.fillStyle = '#ff00ff'; // R=255, G=0, B=255
            pCtx.fillRect(29, 4, 6, 108);
            const postTs = {
                id: 'ts_magenta_post',
                name: 'magenta_post',
                isCollection: false,
                image: postSheet,
                imagewidth: 64,
                imageheight: 112,
                tilewidth: 32,
                tileheight: 32
            };
            state.tilesets.push(postTs);
            dummyMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(postTs, 64, 112, 100);
            fcs.invalidateClumpFrameCache();
            rendering.markAllChunksDirty();

            // Pick a specific foreground clump in front of the dummy and position dummy 10px left of `clump.xRoot` and 12px north of `clump.yRoot`
            const allPostClumps = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 });
            const targetClump = allPostClumps.find(c => c.macroRow === 9 && c.macroCol === 6);
            assert.ok(targetClump, 'Target macro-cell (6, 9) clump must exist');

            // First render WITHOUT Walk Dummy (`currentTool = 'terrain'`) -> upright `0°` post sits at `(targetClump.xRoot, targetClump.yRoot - 92)`!
            state.currentTool = 'terrain';
            rendering.drawMap();
            const sampleTipY = targetClump.yRoot - 92;
            const pxStatic = mapCanvas.getContext('2d').getImageData(targetClump.xRoot, sampleTipY, 1, 1).data;
            assert.ok(pxStatic[0] > 220 && pxStatic[2] > 220 && pxStatic[1] < 30, 'Static chunk renders upright 0-deg magenta tip at xRoot');

            // Now activate `walkDummy` at `(targetClump.xRoot - 10, targetClump.yRoot - 12)` so `targetClump` parts RIGHTWARD (`+angleRad > 0.10`)!
            state.currentTool = 'walkDummy';
            state.walkDummy.x = targetClump.xRoot - 10;
            state.walkDummy.y = targetClump.yRoot - 12;
            rendering.drawMap();

            // At `sampleTipY` (`92px` above pivot), a `+8°..10°` rotation swings the 6px post `~14..18px` RIGHTWARD!
            // If static chunk + foreground clump double-drew (`RT2-01` bug!), `(targetClump.xRoot, sampleTipY)` would STILL be magenta `#ff00ff`!
            const pxAtUnrotatedCenter = mapCanvas.getContext('2d').getImageData(targetClump.xRoot, sampleTipY, 1, 1).data;
            const isStillMagentaGhost = pxAtUnrotatedCenter[0] > 220 && pxAtUnrotatedCenter[2] > 220 && pxAtUnrotatedCenter[1] < 30;
            assert.strictEqual(
                isStillMagentaGhost,
                false,
                `ZERO-GHOST PROOF (RT2-01): Unrotated 0-deg static clump copy at (${targetClump.xRoot}, ${sampleTipY}) MUST be wiped cleanly when clump parts!`
            );
            let rotatedMagentaFoundRight = false;
            const swingScan = mapCanvas.getContext('2d').getImageData(targetClump.xRoot + 6, sampleTipY, 24, 1).data;
            for (let i = 0; i < swingScan.length; i += 4) {
                if (swingScan[i] > 200 && swingScan[i + 2] > 200 && swingScan[i + 1] < 50) {
                    rotatedMagentaFoundRight = true;
                    break;
                }
            }
            assert.strictEqual(rotatedMagentaFoundRight, true, 'Parted foreground clump tip must swing cleanly to the right of dummy');
            logPass('4.2 64x160 TastyTails Walk-Dummy >=80px occlusion, north bare-dirt occlusion & 0-ghost ±10-deg radial parting proven at pixel level (RT2-01/13)');

            // 4.3 `exportPNG()` Clump Rendering & Y-Interleaving with `objectgroup` (`RT2-11`)
            setupCleanMapWithTurfAndClumps(10, 10);
            const pngTan = createCanvas(192, 96);
            pngTan.getContext('2d').fillStyle = '#c2a378';
            pngTan.getContext('2d').fillRect(0, 0, 192, 96);
            state.tilesets[0].image = pngTan;
            const pngMat = state.materials.find(m => m.name === 'Tall Grass');
            pngMat.isBush = true;
            pngMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(state.tilesets[1], 64, 112, 100);
            pngMat.canopyHeightPx = 112;
            pngMat.bushDepthPx = 92;
            paintDualGridPatch(0, 2, 3, 8, 8, pngMat.vertexVal);

            // Add a bright red `32x128` pillar object in an `objectgroup` layer standing in the middle of the meadow `(x=160, y=192)`
            const propColl = window.TileWeaver.stateModule.createNewCollectionTileset('Red Pillar');
            const redPillarCanvas = createCanvas(32, 128);
            redPillarCanvas.getContext('2d').fillStyle = '#ef4444';
            redPillarCanvas.getContext('2d').fillRect(0, 0, 32, 128);
            const redPillarAsset = registerCanvasWithDataUrl(redPillarCanvas);
            const pillarImgObj = window.TileWeaver.stateModule.addCollectionImage(propColl, 'Pillar', 'pillar.png', redPillarCanvas, redPillarAsset.dataUrl, 'bottom-left');
            propColl.firstgid = 100;
            state.tilesets.push(propColl);

            const objLayer = window.TileWeaver.stateModule.createNewLayerObject('Entities', 'objectgroup');
            objLayer.objects.push({
                id: 1,
                name: 'Hero Pillar',
                gid: 100,
                tilesetId: propColl.id,
                imageId: pillarImgObj.id,
                x: 144,
                y: 192,
                width: 32,
                height: 128,
                visible: true
            });
            state.mapLayers.push(objLayer);

            pngAnchorDownloads.length = 0;
            exportImport.exportPNG();
            assert.strictEqual(pngAnchorDownloads.length, 1, 'exportPNG must emit map_render.png data URL');
            const exportedPngImg = await loadImage(Buffer.from(pngAnchorDownloads[0].dataUrl.slice('data:image/png;base64,'.length), 'base64'));
            const expCheck = createCanvas(exportedPngImg.width, exportedPngImg.height);
            const expCtx = expCheck.getContext('2d');
            expCtx.drawImage(exportedPngImg, 0, 0);

            // Check lower half of red pillar (`x = 148..172, y = 140..190`): southern clumps (`yRoot > 192`) MUST paint emerald blades OVER the red pillar!
            const lowerPillarData = expCtx.getImageData(148, 140, 24, 50).data;
            let emeraldOverPillar = 0;
            for (let i = 0; i < lowerPillarData.length; i += 4) {
                if (lowerPillarData[i + 1] > lowerPillarData[i] + 25) emeraldOverPillar++;
            }
            // Check top of red pillar (`x = 148..172, y = 66..90`, above northern clumps' `yRoot - 104` or where pillar is in front of northern clumps): red MUST remain visible!
            const upperPillarData = expCtx.getImageData(148, 66, 24, 24).data;
            let redTopVisible = 0;
            for (let i = 0; i < upperPillarData.length; i += 4) {
                if (upperPillarData[i] > 200 && upperPillarData[i + 1] < 90) redTopVisible++;
            }
            assert.ok(emeraldOverPillar >= 120, `exportPNG MUST render southern clumps OVER objectgroup prop's lower body (got ${emeraldOverPillar} emerald px, RT2-11)`);
            assert.ok(redTopVisible >= 300, `exportPNG Y-interleaving MUST keep upper pillar visible in front of northern clumps (got ${redTopVisible} red px, RT2-11)`);
            logPass(`4.3 exportPNG renders scattered clumps & Y-interleaves them with objectgroup props (${emeraldOverPillar} fg blade px / ${redTopVisible} upper prop px, RT2-11)`);
        }

        // =====================================================================
        // GROUP 5: 3-Format Lossless Round-Trips (`Native`, `32px .tmj`, `16px Pre-Expanded .tmj`) & Phaser 3 Camera Pool (`RT2-01/05/06/07/11`)
        // =====================================================================
        console.log('\n--- Group 5: 3-Format Export/Import Round-Trips & Phaser 3 Single-Draw Camera-Frustum Clump Pool ---');
        {
            setupCleanMapWithTurfAndClumps(12, 12);
            // Attach BOTH Strip Clumps AND a Collection Clump to `Tall Grass` to test dual-source round-trip remapping (`RT2-05/06`)!
            const extraColl = window.TileWeaver.stateModule.createNewCollectionTileset('Hero Fern Collection');
            const fernCanvas = createCanvas(64, 108);
            const fCtx = fernCanvas.getContext('2d');
            fCtx.fillStyle = '#24904c';
            fCtx.fillRect(16, 8, 32, 100);
            const fernAsset = registerCanvasWithDataUrl(fernCanvas);
            const fernImg = window.TileWeaver.stateModule.addCollectionImage(extraColl, 'Tall Fern', 'tall_fern.png', fernCanvas, fernAsset.dataUrl, 'bottom-center');
            extraColl.firstgid = 60;
            state.tilesets.push(extraColl);

            const rtMat = state.materials.find(m => m.name === 'Tall Grass');
            rtMat.isBush = true;
            rtMat.bushDepthPx = 94;
            rtMat.canopyHeightPx = 112;
            rtMat.scatterDensity = 'normal';
            rtMat.edgeTaper = true;
            rtMat.scatterClumps = [
                ...fcs.sliceTilesetIntoStripClumps(state.tilesets[1], 64, 112, 100).slice(0, 2),
                fcs.sanitizeClumpRef({
                    kind: 'collection',
                    tilesetId: extraColl.id,
                    imageId: fernImg.id,
                    width: 64,
                    height: 108,
                    weight: 80
                })
            ];

            paintDualGridPatch(0, 3, 4, 9, 9, rtMat.vertexVal);
            state.highGrassRevision++;

            const baselineClumps = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 })
                .map(c => ({ mc: c.macroCol, mr: c.macroRow, x: c.xRoot, y: c.yRoot, w: c.drawW, h: c.drawH, idx: c.clumpIndex }));
            assert.ok(baselineClumps.length >= 25, 'Baseline meadow must generate >= 25 clumps');

            downloads.length = 0;
            exportImport.exportNativeJSON();
            const nativePayload = JSON.parse(downloads.pop().content);

            exportImport.exportTiledTMJ();
            const tmj32Payload = JSON.parse(downloads.pop().content);

            exportImport.exportPreExpandedTMJ();
            const tmj16Payload = JSON.parse(downloads.pop().content);

            // Verify `256x112` strip tileset in `exportPreExpandedTMJ` was NOT cropped to `256x96`!
            const preStripTs = tmj16Payload.tilesets.find(t => t.name === 'tall_grass_clumps_64x112');
            assert.ok(preStripTs, 'Strip tileset must be exported in Pre-Expanded 16px .tmj');
            assert.strictEqual(preStripTs.imageheight, 112, '256x112 strip tileset imageheight MUST stay 112px (never truncated to 96px!) in Pre-Expanded .tmj');

            // Re-import ALL THREE formats into wiped states (clear `state.assets` so fresh `ts_N` & `img_N` IDs are minted -> tests `RT2-05` remapping!)
            for (const [fmtName, payload] of [['Native v3.3', nativePayload], ['32px Tiled .tmj', tmj32Payload], ['16px Pre-Expanded .tmj', tmj16Payload]]) {
                state.assets = [];
                state.tilesets = [];
                await exportImport.importMapJSON(JSON.parse(JSON.stringify(payload)));
                const restoredMat = state.materials.find(m => m.name === 'Tall Grass');
                assert.ok(restoredMat && Array.isArray(restoredMat.scatterClumps) && restoredMat.scatterClumps.length === 3, `${fmtName} round-trip must preserve all 3 scatterClumps (RT2-03/05)`);
                assert.strictEqual(restoredMat.bushDepthPx, 94, `${fmtName} round-trip must preserve 94px bushDepthPx`);
                assert.strictEqual(restoredMat.canopyHeightPx, 112, `${fmtName} round-trip must preserve 112px canopyHeightPx`);

                // Verify every remapped `clumpRef` resolves to a live drawable image (`RT2-05`)!
                for (let ci = 0; ci < restoredMat.scatterClumps.length; ci++) {
                    const frame = fcs.resolveClumpDrawableFrame(restoredMat.scatterClumps[ci], null, state.tilesets);
                    assert.ok(frame && frame.image && frame.sw === 64 && frame.sh >= 108, `${fmtName} clump #${ci} must resolve live drawable 64x108+ image after ID remapping`);
                }

                const afterClumps = fcs.collectScatteredClumpsInRect({ state, layer: state.mapLayers[0], layerIndex: 0 })
                    .map(c => ({ mc: c.macroCol, mr: c.macroRow, x: c.xRoot, y: c.yRoot, w: c.drawW, h: c.drawH, idx: c.clumpIndex }));
                assert.deepStrictEqual(afterClumps, baselineClumps, `${fmtName} round-trip must reproduce 100% identical deterministic clump lattice`);
            }
            logPass('5.1 Native v3.3, 32px .tmj & Pre-Expanded 16px .tmj round-trips remap tilesetId/imageId & preserve 1:1 clump lattice (RT2-05/11)');

            // 5.2 Phaser 3 Single-Draw Camera-Frustum Pool, 1 Packed `__tw_clump_atlas`, 32px vs 16px Parity, Pan Recycling & Multiplayer Depth (`RT2-01/06/07/11`)
            function createMockPhaserScene(mapData, cameraRect) {
                const textures = new Map();
                const spawnedImages = [];
                let nowMs = 100;
                const scene = {
                    time: { get now() { return nowMs; }, advance(dt) { nowMs += dt; } },
                    cache: { tilemap: { get: () => ({ data: mapData }) } },
                    cameras: { main: { worldView: cameraRect } },
                    textures: {
                        exists: (k) => textures.has(k),
                        get: (k) => textures.get(k) || { key: '__MISSING' },
                        remove: (k) => textures.delete(k),
                        createCanvas: (k, w, h) => {
                            const c = createCanvas(Math.max(1, w), Math.max(1, h));
                            const frames = {};
                            const texObj = {
                                key: k,
                                canvas: c,
                                context: c.getContext('2d'),
                                frames,
                                has: (fn) => Boolean(frames[fn]),
                                add: (fn, sIdx, x, y, fw, fh) => { frames[fn] = { x, y, width: fw, height: fh }; },
                                getSourceImage: () => c,
                                refresh: () => {}
                            };
                            textures.set(k, texObj);
                            return texObj;
                        }
                    },
                    add: {
                        image: (x, y, texKey, frameName) => {
                            const spr = {
                                x,
                                y,
                                texKey,
                                frameName,
                                visible: true,
                                depth: 0,
                                rotation: 0,
                                flipX: false,
                                displayWidth: 64,
                                displayHeight: 112,
                                setOrigin() { return this; },
                                setVisible(v) { this.visible = v; return this; },
                                setTexture(tk, fn) { this.texKey = tk; this.frameName = fn; return this; },
                                setPosition(nx, ny) { this.x = nx; this.y = ny; return this; },
                                setDepth(d) { this.depth = d; return this; },
                                setRotation(r) { this.rotation = r; return this; },
                                setFlipX(f) { this.flipX = f; return this; },
                                setDisplaySize(dw, dh) { this.displayWidth = dw; this.displayHeight = dh; return this; },
                                destroy() { this.destroyed = true; }
                            };
                            spawnedImages.push(spr);
                            return spr;
                        }
                    }
                };
                return { scene, textures, spawnedImages };
            }

            const fullView = { x: 0, y: 0, width: 384, height: 384 };
            const ph32 = createMockPhaserScene(tmj32Payload, fullView);
            const ph16 = createMockPhaserScene(tmj16Payload, fullView);

            const ctrl32 = TileWeaverPhaser.createCliffCollider(ph32.scene, tmj32Payload, null);
            const ctrl16 = TileWeaverPhaser.createCliffCollider(ph16.scene, tmj16Payload, null);

            const ov32 = ctrl32.highGrassOverlay;
            const ov16 = ctrl16.highGrassOverlay;
            assert.ok(ov32.clumpAtlasKey && ov32.clumpAtlasKey.startsWith('__tw_clump_atlas_'), 'Phaser must create 1 shared __tw_clump_atlas texture');
            assert.strictEqual(ov32.activeCameraClumps.size, baselineClumps.length, '32px .tmj Phaser Camera Pool must spawn exact clump count as Editor');
            assert.strictEqual(ov16.activeCameraClumps.size, baselineClumps.length, 'Pre-Expanded 16px .tmj Phaser Camera Pool must spawn exact clump count as 32px .tmj (RT2-11)');

            // Verify EVERY visible clump sprite shares the SINGLE packed `clumpAtlasKey` (`1` WebGL batch! `RT2-06`)
            const visible32 = ov32.cameraPool.filter(s => s.visible).map(s => ({ x: s.x, y: s.y, w: s.displayWidth, h: s.displayHeight, d: Number(s.depth.toFixed(6)), tex: s.texKey }));
            const visible16 = ov16.cameraPool.filter(s => s.visible).map(s => ({ x: s.x, y: s.y, w: s.displayWidth, h: s.displayHeight, d: Number(s.depth.toFixed(6)), tex: s.texKey }));
            assert.strictEqual(new Set(visible32.map(s => s.tex)).size, 1, 'All visible clumps MUST share 1 single packed WebGL texture binding (RT2-06)');
            assert.deepStrictEqual(
                visible16.map(({ x, y, w, h, d }) => ({ x, y, w, h, d })),
                visible32.map(({ x, y, w, h, d }) => ({ x, y, w, h, d })),
                '32px .tmj and Pre-Expanded 16px .tmj MUST produce 100% identical clump world positions, sizes & depths in Phaser (RT2-11)!'
            );

            // Multiplayer True-Depth Interleaving & Dirt-Road Behind-Grass Occlusion (`PlayerNorth < Clump < PlayerSouth`, `RT2-01` & `RT2-06`)!
            const sampleClumpSpr = ov32.cameraPool.find(s => s.visible && s.y >= 170 && s.y <= 210);
            assert.ok(sampleClumpSpr, 'Sample mid-meadow clump sprite must exist');

            // Player A stands on bare dirt NORTH of grass (`y = 108px < 112px`); Player B stands SOUTH of `sampleClumpSpr` (`y = sampleClumpSpr.y + 24`)
            const playerNorthOnDirt = { x: sampleClumpSpr.x - 8, y: 108, width: 64, height: 160, depth: 0, setDepth(d) { this.depth = d; } };
            const playerNearbyParting = { x: sampleClumpSpr.x - 10, y: sampleClumpSpr.y - 12, width: 64, height: 160, depth: 0, setDepth(d) { this.depth = d; } };
            const playerSouth = { x: sampleClumpSpr.x + 8, y: sampleClumpSpr.y + 24, width: 64, height: 160, depth: 0, setDepth(d) { this.depth = d; } };

            ph32.scene.time.advance(16);
            ctrl32.updateEntity(playerNorthOnDirt, { spriteWidth: 64, spriteHeight: 160 });
            ctrl32.updateEntity(playerNearbyParting, { spriteWidth: 64, spriteHeight: 160 });
            ctrl32.updateEntity(playerSouth, { spriteWidth: 64, spriteHeight: 160 });

            assert.strictEqual(playerNorthOnDirt.inHighGrass, false, 'Player A at y=108 stands on bare dirt north of grass');
            assert.ok(playerNorthOnDirt.depth < sampleClumpSpr.depth && sampleClumpSpr.depth < playerSouth.depth,
                `True world Y-sort depth MUST interleave PlayerNorth (${playerNorthOnDirt.depth.toFixed(3)}) < Clump (${sampleClumpSpr.depth.toFixed(3)}) < PlayerSouth (${playerSouth.depth.toFixed(3)})!`);
            assert.ok(sampleClumpSpr.rotation > 0.08, `Clump right of playerNearbyParting MUST part smoothly (+rotation=${sampleClumpSpr.rotation.toFixed(3)} rad)`);
            assert.strictEqual(ov32.pool.length, 0, 'Clump-scattered material must NOT allocate redundant 16x16 ankle crowns (0 double-draw!)');

            // Camera Pan Recycling Test: pan a `128x128` camera across 40 steps -> `cameraPool.length` MUST recycle with ZERO unbounded leaks!
            ph32.scene.cameras.main.worldView = { x: 0, y: 0, width: 128, height: 128 };
            ov32.updateCamera();
            const peakAfterFirstSubView = ov32.cameraPool.length;
            for (let step = 0; step < 40; step++) {
                ph32.scene.cameras.main.worldView = { x: (step * 7) % 240, y: (step * 9) % 240, width: 128, height: 128 };
                ov32.updateCamera();
            }
            assert.strictEqual(ov32.cameraPool.length, peakAfterFirstSubView, '40 camera pan steps MUST recycle existing pool slots with 0 leaks!');
            ov32.destroy();
            assert.strictEqual(ph32.textures.has(ov32.clumpAtlasKey), false, 'destroy() must remove dynamic __tw_clump_atlas texture');
            logPass('5.2 Phaser 3 Single-Draw Camera Pool: 1 packed __tw_clump_atlas, 32px==16px parity, PlayerA < Clump < PlayerB & 0 pan leaks (RT2-01/06/11)');

            // 5.3 Verify `TileWeaverPhaser.createDualGridLayer` auto-selects `elevationDepthStep = 100` when `twHighGrass16` is present (`RT2-07`)
            const cliffGrassMap = {
                width: 8,
                height: 8,
                tilewidth: 16,
                tileheight: 16,
                properties: [
                    { name: 'isPreExpandedSubGrid', type: 'bool', value: true },
                    { name: 'twHighGrass16', type: 'string', value: JSON.stringify({ version: 1, width: 8, height: 8, subTileSize: 16, runs: [64, 14] }) }
                ],
                layers: [
                    { name: 'Ground', type: 'tilelayer', width: 8, height: 8, data: new Array(64).fill(1) },
                    {
                        name: 'Ground__tw_z1_tops',
                        type: 'tilelayer',
                        width: 8,
                        height: 8,
                        data: new Array(64).fill(1),
                        properties: [
                            { name: '__twSynthesizedSubLayer', type: 'bool', value: true },
                            { name: '__twParentLayerName', type: 'string', value: 'Ground' },
                            { name: 'elevationZ', type: 'int', value: 1 },
                            { name: 'cliffPass', type: 'string', value: 'tops' }
                        ]
                    }
                ]
            };
            const mockPhMap = {
                key: 'cg',
                width: 8,
                height: 8,
                tileWidth: 16,
                tileHeight: 16,
                createLayer: (name) => ({ name, depth: 0, setDepth(d) { this.depth = d; }, setScale() {} })
            };
            const mountedGround = TileWeaverPhaser.createDualGridLayer(
                { cache: { tilemap: { get: () => ({ data: cliffGrassMap }) } } },
                mockPhMap,
                'Ground',
                [],
                { depth: 0 } // Notice caller did NOT pass `elevationDepthStep: 100`!
            );
            assert.ok(
                mountedGround.companionCliffLayers[0].depth >= 60,
                `createDualGridLayer on a twHighGrass16 map MUST auto-unify elevationDepthStep=100 so Z=1 tops>=60 (got ${mountedGround.companionCliffLayers[0].depth}, RT2-07)`
            );
            logPass('5.3 TileWeaverPhaser.createDualGridLayer auto-unifies elevationDepthStep=100 on twHighGrass16 maps (RT2-07)');
        }

        // =====================================================================
        // GROUP 6: Empty, Null, Out-of-Bounds & Malformed Boundary Resilience
        // =====================================================================
        console.log('\n--- Group 6: Empty, Null, Out-of-Bounds & Malformed Boundary Resilience ---');
        {
            assert.deepStrictEqual(fcs.cloneMaterialScatterConfig(null), {});
            assert.deepStrictEqual(fcs.cloneMaterialScatterConfig({ scatterClumps: [] }), {});
            assert.strictEqual(fcs.sanitizeClumpRef(null), null);
            assert.strictEqual(fcs.resolveMaterialMaxCanopyPx(null, null, 32), 32);
            assert.deepStrictEqual(fcs.pruneDeletedClumpRefs(null, () => true), { prunedCount: 0, affectedMaterials: 0 });
            assert.deepStrictEqual(fcs.sliceTilesetIntoStripClumps(null), []);
            assert.deepStrictEqual(fcs.collectScatteredClumpsInRect({ minCol: 10, maxCol: 2 }), []);
            assert.strictEqual(fcs.renderScatteredClumpsForLayer(null, 0, null, 0, 0, 1, 1), 0);
            logPass('6.1 All empty, null, inverted-rect & missing-asset boundary inputs degrade safely without throwing');
        }

        // =====================================================================
        // GROUP 7: Adversarial Review Regressions (200x200 Perf, Virtual Windowing, Horizon Drag, AOI Clip, Cliff Z=1, Phaser Parity & exportPNG Bridge)
        // =====================================================================
        console.log('\n--- Group 7: Adversarial Review Regressions & Edge-Case Hardening ---');
        {
            // 7.1 200x200 (6400x6400px > 4096px MAX_BACKING_PX) Virtual Canvas Windowing & <500ms Cached Chunk Bake
            setupCleanMapWithTurfAndClumps(200, 200);
            const perfMat = state.materials.find(m => m.name === 'Tall Grass');
            perfMat.isBush = true;
            perfMat.bushDepthPx = 96;
            perfMat.canopyHeightPx = 112;
            perfMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(
                state.tilesets.find(t => t.id === 'ts_clumps_strip'), 64, 112, 100
            );
            paintDualGridPatch(0, 20, 20, 90, 90, perfMat.vertexVal);

            // Zoom/pan so virtual window shifts (`canvasOriginX > 0, canvasOriginY > 0` via `mapCanvas.style.transform`)
            state.zoomLevel = 0.75;
            state.panX = -300;
            state.panY = -300;
            rendering.resizeCanvases();
            const mapCvsEl = document.getElementById('map-canvas');
            const trMatch075 = String(mapCvsEl.style.transform || '').match(/translate\((\d+)px,\s*(\d+)px\)/);
            assert.ok(trMatch075 && Number(trMatch075[1]) > 0 && Number(trMatch075[2]) > 0, `200x200 map @ 0.75x must activate virtual windowing (${mapCvsEl.style.transform})`);

            const tBake0 = Date.now();
            rendering.drawMap();
            const bakeElapsedMs = Date.now() - tBake0;
            assert.ok(bakeElapsedMs < 800, `200x200 chunked drawMap() MUST reuse cached highGrass16 (<800ms, got ${bakeElapsedMs}ms)`);

            // Switch to 1.0x panned virtual window (`4096x4096` backing over `6400x6400` world) for exact 1:1 pixel probe
            state.zoomLevel = 1.0;
            state.panX = -400;
            state.panY = -400;
            rendering.resizeCanvases();
            const trMatch10 = String(mapCvsEl.style.transform || '').match(/translate\((\d+)px,\s*(\d+)px\)/);
            assert.ok(trMatch10, '200x200 @ 1.0x must shift virtual window');
            const vOriginX = Number(trMatch10[1]);
            const vOriginY = Number(trMatch10[2]);
            assert.ok(vOriginX > 0 && vOriginY > 0, `Virtual origin must be > 0 (${vOriginX},${vOriginY})`);

            // Walk-Dummy parting inside virtual-windowed 200x200 canvas (`vOriginX > 0`)
            const magentaCanvas = createCanvas(64, 112);
            const mgCtx = magentaCanvas.getContext('2d');
            mgCtx.fillStyle = '#ff00ff';
            mgCtx.fillRect(30, 8, 4, 104);
            const mgAsset = registerCanvasWithDataUrl(magentaCanvas);
            const mgTs = {
                id: 'ts_mg_200',
                name: 'mg_200',
                filename: 'mg_200.png',
                isCollection: false,
                image: mgAsset.canvas,
                dataUrl: mgAsset.dataUrl,
                imagewidth: 64,
                imageheight: 112,
                tilewidth: 32,
                tileheight: 32,
                columns: 2,
                tilecount: 6,
                firstgid: 200,
                tileProperties: {}
            };
            state.tilesets.push(mgTs);
            perfMat.scatterClumps = [{
                id: 'mg_post_200',
                kind: 'strip',
                tilesetId: mgTs.id,
                sx: 0, sy: 0, sw: 64, sh: 112,
                canopyHeightPx: 104,
                weight: 100
            }];
            fcs.invalidateClumpFrameCache();
            hge.invalidateHighGrassCaches();
            rendering.markAllChunksDirty();

            const winClumps = fcs.collectScatteredClumpsInRect({
                layer: state.mapLayers[0],
                layerIndex: 0,
                minCol: 60, minRow: 60, maxCol: 75, maxRow: 75
            });
            const winTarget = winClumps.find(c =>
                c.drawH >= 100 &&
                (c.xRoot - vOriginX) > 120 &&
                (c.xRoot - vOriginX) < (mapCvsEl.width - 120) &&
                (c.yRoot - vOriginY) > 160 &&
                (c.yRoot - vOriginY) < (mapCvsEl.height - 120)
            );
            assert.ok(winTarget, 'Target clump inside 200x200 virtual window must exist');

            state.currentTool = 'walkDummy';
            walkDummy.initWalkDummyPreviewUI();
            state.walkDummy.preset = 'tastytails_64x160';
            state.walkDummy.x = winTarget.xRoot - 12;
            state.walkDummy.y = winTarget.yRoot - 12;
            state.walkDummy.z = 0;
            state.walkDummy.renderZ = 0;
            rendering.drawMap();

            const mapBacking = mapCvsEl.getContext('2d');
            const bx = Math.round(winTarget.xRoot - vOriginX);
            const by = Math.round(winTarget.yRoot - 84 - vOriginY);
            const unrotPx = mapBacking.getImageData(bx, by, 1, 1).data;
            const rotScan = mapBacking.getImageData(bx + 4, by, 18, 1).data;
            let foundRot = false;
            for (let i = 0; i < rotScan.length; i += 4) {
                if (rotScan[i] > 210 && rotScan[i + 2] > 210 && rotScan[i + 1] < 60) foundRot = true;
            }
            assert.ok(!(unrotPx[0] > 210 && unrotPx[2] > 210 && unrotPx[1] < 60), 'Virtual-windowed Walk-Dummy MUST erase unrotated 0-deg ghost post');
            assert.strictEqual(foundRot, true, 'Virtual-windowed Walk-Dummy MUST paint rotated +10-deg post at shifted backing coords');
            state.currentTool = 'terrain';
            logPass(`7.1 200x200 (6400x6400px) virtual-windowed drawMap() bakes in ${bakeElapsedMs}ms & parts clumps with 0 ghost pixels`);

            // 7.2 Interactive `#mat-prop-clump-horizon-canvas` Drag (High-DPR CSS scaling) & Baseline Fit Alignment
            const { clumpStripTs: uiStripTs, tallMat: uiMat } = setupCleanMapWithTurfAndClumps(10, 10);
            materialProperties.openMaterialPropertiesModal(uiMat.id);
            const chkMatBush = document.getElementById('mat-prop-chk-bush');
            chkMatBush.checked = true;
            chkMatBush.dispatchEvent('change');
            const tsSelMat = document.getElementById('mat-prop-clump-source-ts');
            tsSelMat.value = uiStripTs.id;
            tsSelMat.dispatchEvent('change');
            document.getElementById('btn-mat-prop-slice-strip').click();

            const clumpHorizCanvas = document.getElementById('mat-prop-clump-horizon-canvas');
            assert.ok(
                Array.isArray(clumpHorizCanvas.listeners.mousedown) && clumpHorizCanvas.listeners.mousedown.length > 0,
                '#mat-prop-clump-horizon-canvas MUST bind interactive mousedown horizon drag listener'
            );
            // Simulate High-DPR CSS display rect (`128x128` CSS px over `64x64` backing canvas): clientY=64 -> canvasY=32 -> 80px depth on 160px ref!
            const origRectFn = clumpHorizCanvas.getBoundingClientRect;
            clumpHorizCanvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 128, bottom: 128, width: 128, height: 128 });
            clumpHorizCanvas.listeners.mousedown.forEach(fn => fn({ button: 0, clientX: 64, clientY: 64, preventDefault: () => {} }));
            (windowListeners.mousemove || []).forEach(fn => fn({ clientX: 64, clientY: 40 })); // canvasY = 20 -> (44/64)*160 = 110px!
            (windowListeners.mouseup || []).forEach(fn => fn({ clientX: 64, clientY: 40 }));
            clumpHorizCanvas.getBoundingClientRect = origRectFn;
            assert.ok(uiMat.bushDepthPx >= 106 && uiMat.bushDepthPx <= 112, `Dragging #mat-prop-clump-horizon-canvas must update mat.bushDepthPx (~110px, got ${uiMat.bushDepthPx}px)`);
            assert.strictEqual(document.getElementById('mat-prop-bush-depth').value, String(uiMat.bushDepthPx));
            materialProperties.closeMaterialPropertiesModal();
            logPass(`7.2 Interactive #mat-prop-clump-horizon-canvas High-DPR drag updates Wading Depth (${uiMat.bushDepthPx}px) cleanly`);

            // 7.3 Walk-Dummy Full Parting Clip Envelope (`Hero 32x48` & `dy=+28` South Root) + `Z=1` Cliff Plateau Over `Z=0` Pocket Clumps
            setupCleanMapWithTurfAndClumps(10, 10);
            const postCanvas = createCanvas(64, 112);
            postCanvas.getContext('2d').fillStyle = '#ff00ff';
            postCanvas.getContext('2d').fillRect(30, 4, 4, 108);
            const postAsset = registerCanvasWithDataUrl(postCanvas);
            const postTs = {
                id: 'ts_post_clip', name: 'post_clip', filename: 'post_clip.png',
                isCollection: false, image: postAsset.canvas, dataUrl: postAsset.dataUrl,
                imagewidth: 64, imageheight: 112, tilewidth: 32, tileheight: 32,
                columns: 2, tilecount: 6, firstgid: 90, tileProperties: {}
            };
            state.tilesets.push(postTs);
            const clipMat = state.materials.find(m => m.name === 'Tall Grass');
            clipMat.isBush = true;
            clipMat.bushDepthPx = 96;
            clipMat.canopyHeightPx = 112;
            clipMat.scatterClumps = [{
                id: 'post_clip_0', kind: 'strip', tilesetId: postTs.id,
                sx: 0, sy: 0, sw: 64, sh: 112, canopyHeightPx: 108, weight: 100
            }];
            paintDualGridPatch(0, 3, 6, 8, 7, clipMat.vertexVal); // 1-tile row so no northern/southern clump posts overlap `clipClump`!
            const clipClump = fcs.collectScatteredClumpsInRect({
                layer: state.mapLayers[0], layerIndex: 0, minCol: 3, minRow: 5, maxCol: 7, maxRow: 7
            }).find(c => c.drawH >= 100);
            assert.ok(clipClump, '112px magenta post clump must exist');

            // (a) Short `Hero (32x48)` parting a `112px` tall clump -> top 44px (`yRoot - 96`) MUST NOT leave an unrotated ghost!
            state.currentTool = 'walkDummy';
            walkDummy.initWalkDummyPreviewUI();
            state.walkDummy.preset = 'hero_32x48';
            state.walkDummy.x = clipClump.xRoot - 10;
            state.walkDummy.y = clipClump.yRoot - 12;
            state.walkDummy.z = 0;
            state.walkDummy.renderZ = 0;
            rendering.resizeCanvases();
            rendering.drawMap();
            const mCtx = document.getElementById('map-canvas').getContext('2d');
            const topTipPx = mCtx.getImageData(Math.round(clipClump.xRoot), Math.round(clipClump.yRoot - 96), 1, 1).data;
            assert.ok(!(topTipPx[0] > 210 && topTipPx[2] > 210 && topTipPx[1] < 60), 'Short Hero (32x48) AOI clip MUST enclose full 112px clump top (0 severed top tip)');

            // (b) `TastyTails (64x160)` standing `28px` north of clump (`dy = +28 > 20`) -> `y = yRoot - 6` (`visualFootY + 22`, below old `+20` cutoff) MUST vacate left edge `xRoot - 2`!
            state.walkDummy.preset = 'tastytails_64x160';
            state.walkDummy.x = clipClump.xRoot - 10;
            state.walkDummy.y = clipClump.yRoot - 28;
            rendering.drawMap();
            const southRootPx = mCtx.getImageData(Math.round(clipClump.xRoot - 2), Math.round(clipClump.yRoot - 6), 1, 1).data;
            assert.ok(!(southRootPx[0] > 210 && southRootPx[2] > 210 && southRootPx[1] < 60), 'Walk-Dummy at dy=+28 AOI clip MUST enclose full southReachPx=44 root below visualFootY+20 (0 severed base)');

            // (c) Walk-Dummy on `Z = 1` solid blue cliff plateau above `Z = 0` magenta pocket grass -> `0` magenta pixels over blue plateau!
            const solidBlueCliff = createCanvas(192, 160);
            solidBlueCliff.getContext('2d').fillStyle = '#1d4ed8';
            solidBlueCliff.getContext('2d').fillRect(0, 0, 192, 160);
            const blueCliffAsset = registerCanvasWithDataUrl(solidBlueCliff);
            const blueCliffTs = {
                id: 'ts_blue_cliff', name: 'blue_cliff', filename: 'blue_cliff.png',
                isCollection: false, image: blueCliffAsset.canvas, dataUrl: blueCliffAsset.dataUrl,
                imagewidth: 192, imageheight: 160, tilewidth: 32, tileheight: 32,
                columns: 6, tilecount: 30, firstgid: 120, tileProperties: {}
            };
            state.tilesets.push(blueCliffTs);
            const cliffMap = {};
            const cliffMat6x5 = window.TileWeaver.constants.CLIFF_DIORAMA_6X5_MATRIX;
            for (let ry = 0; ry < 5; ry++) {
                for (let cx = 0; cx < 6; cx++) {
                    const sk = cliffMat6x5[ry][cx];
                    if (sk) cliffMap[sk] = [{ tx: cx, ty: ry, weight: 100 }];
                }
            }
            state.autotiles.push({
                id: 'at_blue_cliff', name: 'Blue Cliff', mode: 'cliff_6x5', isCliff: true,
                tilesetId: blueCliffTs.id, mat1Name: 'Short Turf', mat2Name: 'Blue Cliff', mapping: cliffMap
            });
            state.cliffBrushHeight = 2;
            // (c) Single-layer `Layer 0`: `56px`-wide `Z = 0` magenta bushes (`vx = 1..2, vy = 4..8`) immediately beside a
            // `Z = 1` solid blue cliff plateau (`vy = 4..7, vx = 3..8` -> `Z = 1` solid blue `tops` across `x = 112..224, y = 160..192`)!
            const wideBushCvs = createCanvas(64, 112);
            wideBushCvs.getContext('2d').fillStyle = '#ff00ff';
            wideBushCvs.getContext('2d').fillRect(4, 8, 56, 104);
            const wideBushAsset = registerCanvasWithDataUrl(wideBushCvs);
            const wideBushTs = {
                id: 'ts_wide_bush', name: 'wide_bush', filename: 'wide_bush.png',
                isCollection: false, image: wideBushAsset.canvas, dataUrl: wideBushAsset.dataUrl,
                imagewidth: 64, imageheight: 112, tilewidth: 32, tileheight: 32,
                columns: 2, tilecount: 6, firstgid: 150, tileProperties: {}
            };
            state.tilesets.push(wideBushTs);
            clipMat.scatterClumps = [{
                id: 'wide_bush_0', kind: 'strip', tilesetId: wideBushTs.id,
                sx: 0, sy: 0, sw: 64, sh: 112, canopyHeightPx: 104, weight: 100
            }];
            fcs.invalidateClumpFrameCache();

            paintDualGridPatch(0, 0, 0, 9, 9, 0); // Reset turf to Short Turf (0)
            paintDualGridPatch(0, 1, 4, 2, 8, clipMat.vertexVal); // Z=0 valley magenta bushes west of cliff
            cliffElevation.ensureLayerElevationVertices(state.mapLayers[0]);
            for (let vy = 4; vy <= 7; vy++) {
                for (let vx = 3; vx <= 8; vx++) {
                    state.mapLayers[0].elevationVertices[vy][vx] = cliffElevation.packElevationVertex(0, 1);
                }
            }
            cliffElevation.refreshLayerElevationCells(state.mapLayers[0], 0);
            state.elevationVerticesRevision = (state.elevationVerticesRevision || 0) + 1;
            state.highGrassRevision = (state.highGrassRevision || 0) + 1;
            hge.invalidateHighGrassCaches();
            rendering.markAllChunksDirty();

            state.walkDummy.x = 160;
            state.walkDummy.y = 176; // Standing on Z=1 plateau interior (`col 5, row 5`)!
            state.walkDummy.z = 1;
            state.walkDummy.renderZ = 1;
            rendering.drawMap();
            assert.strictEqual(state.walkDummy.z, 1, 'Walk-Dummy at (160, 176) must resolve onto Z=1 plateau');
            const plateauStrip = mCtx.getImageData(112, 160, 112, 32).data; // Z=1 solid blue plateau interior (`x=112..224, y=160..192`)
            let magentaBleedOverPlateau = 0;
            for (let i = 0; i < plateauStrip.length; i += 4) {
                if (plateauStrip[i] > 210 && plateauStrip[i + 2] > 210 && plateauStrip[i + 1] < 60) magentaBleedOverPlateau++;
            }
            assert.strictEqual(magentaBleedOverPlateau, 0, 'Z=0 valley clumps MUST NEVER bleed onto Z=1 cliff plateau top when Walk-Dummy is at Z=1');
            state.currentTool = 'terrain';
            logPass('7.3 Walk-Dummy AOI clip encloses 112px canopy/44px south root & preserves Z=1 cliff plateau occlusion over Z=0 clumps');

            // 7.4 Editor == Phaser Upper-Layer Road Containment Parity (`0.0px` difference) & Multi-Material Seam Single-Core Dithering
            setupCleanMapWithTurfAndClumps(14, 14);
            const parityMatA = state.materials.find(m => m.name === 'Tall Grass');
            parityMatA.isBush = true;
            parityMatA.bushDepthPx = 94;
            parityMatA.canopyHeightPx = 112;
            parityMatA.scatterClumps = fcs.sliceTilesetIntoStripClumps(state.tilesets.find(t => t.id === 'ts_clumps_strip'), 64, 112, 100);
            paintDualGridPatch(0, 3, 3, 9, 10, parityMatA.vertexVal);

            // Paint a hard upper-layer road on Layer 1 at `col = 10` (`x = 320..352`)
            const roadCvs = createCanvas(32, 32);
            roadCvs.getContext('2d').fillStyle = '#94a3b8';
            roadCvs.getContext('2d').fillRect(0, 0, 32, 32);
            const roadAsset = registerCanvasWithDataUrl(roadCvs);
            const roadTsP = {
                id: 'ts_road_p', name: 'road_p', filename: 'road_p.png',
                isCollection: false, image: roadAsset.canvas, dataUrl: roadAsset.dataUrl,
                imagewidth: 32, imageheight: 32, tilewidth: 32, tileheight: 32,
                columns: 1, tilecount: 1, firstgid: 160, tileProperties: {}
            };
            state.tilesets.push(roadTsP);
            for (let r = 2; r <= 11; r++) {
                state.mapLayers[1].data[r][10] = { tx: 0, ty: 0, tilesetId: roadTsP.id };
            }
            state.structureRevision = (state.structureRevision || 0) + 1;
            hge.invalidateHighGrassCaches();

            const edRoadClumps = fcs.collectScatteredClumpsInRect({
                layer: state.mapLayers[0], layerIndex: 0, minCol: 0, minRow: 0, maxCol: 13, maxRow: 13
            }).map(c => ({ x: c.xRoot, y: c.yRoot, w: c.drawW, h: c.drawH })).sort((a, b) => (a.y - b.y) || (a.x - b.x));

            downloads.length = 0;
            exportImport.exportTiledTMJ('road_parity_32.tmj');
            const roadTmj32 = JSON.parse(downloads[downloads.length - 1].content);
            const phRoadTextures = new Map();
            state.tilesets.forEach(t => {
                phRoadTextures.set(t.name, { key: t.name, getSourceImage: () => t.image, has: () => false, add: () => {} });
            });
            const phRoadScene = {
                time: { now: 16 },
                cameras: { main: { worldView: { x: 0, y: 0, width: 448, height: 448 } } },
                textures: {
                    exists: k => phRoadTextures.has(k),
                    get: k => phRoadTextures.get(k) || { key: '__MISSING' },
                    remove: k => phRoadTextures.delete(k),
                    createCanvas: (k, w, h) => {
                        const c = createCanvas(Math.max(1, w), Math.max(1, h));
                        const frames = {};
                        const tObj = { key: k, canvas: c, context: c.getContext('2d'), frames, has: fn => !!frames[fn], add: (fn, s, x, y, fw, fh) => { frames[fn] = { x, y, width: fw, height: fh }; }, getSourceImage: () => c, refresh: () => {} };
                        phRoadTextures.set(k, tObj);
                        return tObj;
                    }
                },
                add: {
                    image: (x, y, tk, fn) => ({
                        x, y, texKey: tk, frameName: fn, visible: true, depth: 0, rotation: 0, flipX: false, displayWidth: 64, displayHeight: 112,
                        setOrigin() { return this; }, setVisible(v) { this.visible = v; return this; }, setTexture(k, f) { this.texKey = k; this.frameName = f; return this; },
                        setPosition(nx, ny) { this.x = nx; this.y = ny; return this; }, setDepth(d) { this.depth = d; return this; },
                        setRotation(r) { this.rotation = r; return this; }, setFlipX(f) { this.flipX = f; return this; },
                        setDisplaySize(dw, dh) { this.displayWidth = dw; this.displayHeight = dh; return this; }, destroy() {}
                    })
                }
            };
            const roadCtrl = TileWeaverPhaser.createCliffCollider(phRoadScene, roadTmj32, null);
            const phRoadClumps = roadCtrl.highGrassOverlay.cameraPool
                .filter(s => s.visible)
                .map(s => ({ x: s.x, y: s.y, w: s.displayWidth, h: s.displayHeight }))
                .sort((a, b) => (a.y - b.y) || (a.x - b.x));
            assert.deepStrictEqual(phRoadClumps, edRoadClumps, 'Editor and Phaser MUST compute 100% identical road-repelled clump positions & sizes!');
            roadCtrl.highGrassOverlay.destroy();

            // Multi-material biome seam: duplicate `Tall Grass` -> `Tall Grass (Copy)` adjacent along `vx = 6`, verify strictly `<= 1` Core Clump per `32x32` macro-cell!
            terrainSwatches.duplicateMaterial(parityMatA.id);
            const wildRye = state.materials.find(m => m.name === 'Tall Grass (Copy)');
            assert.ok(wildRye && Array.isArray(wildRye.scatterClumps) && wildRye.scatterClumps.length === 4);
            paintDualGridPatch(0, 6, 3, 9, 10, wildRye.vertexVal);
            hge.invalidateHighGrassCaches();
            const seamClumps = fcs.collectScatteredClumpsInRect({
                layer: state.mapLayers[0], layerIndex: 0, minCol: 5, minRow: 4, maxCol: 6, maxRow: 9
            });
            const corePerMacroCell = new Map();
            seamClumps.forEach(c => {
                if (c.isCore) {
                    const key = `${c.macroCol},${c.macroRow}`;
                    corePerMacroCell.set(key, (corePerMacroCell.get(key) || 0) + 1);
                }
            });
            for (const [cellKey, cnt] of corePerMacroCell.entries()) {
                assert.ok(cnt <= 1, `Multi-material biome seam cell (${cellKey}) MUST spawn <= 1 Core Clump (got ${cnt}, RT2-15)`);
            }
            logPass('7.4 Editor == Phaser upper-layer road containment matches 100% & multi-material seams cap at 1 Core Clump/32x32 cell');

            // 7.5 Phaser `releaseEntity()` / `active=false` Un-Parting, Async Base64 Hydration `displaySize` & Standalone==Unified Source Parity
            const releaseOverlay = TileWeaverHighGrass.createHighGrassOverlay(phRoadScene, roadTmj32, { nav: roadCtrl.nav });
            const bendClump = releaseOverlay.cameraPool.find(s => s.visible);
            assert.ok(bendClump, 'Visible clump must exist for releaseEntity un-parting test');
            const actor = { x: bendClump.x - 10, y: bendClump.y - 10, width: 64, height: 160, active: true, setDepth() {} };
            releaseOverlay.updateEntity(actor, { spriteWidth: 64, spriteHeight: 160 });
            assert.ok(bendClump.rotation > 0.05, 'Clump must bend while actor stands adjacent');
            releaseOverlay.releaseEntity(actor);
            assert.strictEqual(bendClump.rotation, 0, 'releaseEntity(actor) MUST immediately restore bent clump rotation to 0');

            actor.active = true;
            releaseOverlay.updateEntity(actor, { spriteWidth: 64, spriteHeight: 160 });
            assert.ok(bendClump.rotation > 0.05, 'Clump bends again when actor re-enters');
            actor.active = false;
            releaseOverlay.updateEntity(actor, { spriteWidth: 64, spriteHeight: 160 });
            assert.strictEqual(bendClump.rotation, 0, 'Deactivating actor (actor.active = false) MUST restore bent clump rotation to 0');
            releaseOverlay.destroy();

            // Deferred async `Image.onload` hydration on Collection `__imageData` MUST preserve tapered `0.60x` `displaySize`
            const SavedImgCtor = global.Image;
            const deferredImgs = [];
            global.Image = function() {
                const c = createCanvas(64, 112);
                c.naturalWidth = 64;
                c.naturalHeight = 112;
                let _s = '';
                Object.defineProperty(c, 'src', {
                    get() { return _s; },
                    set(v) { _s = v; deferredImgs.push(c); }
                });
                return c;
            };
            try {
                const asyncCollCvs = createCanvas(64, 112);
                asyncCollCvs.getContext('2d').fillStyle = '#22c55e';
                asyncCollCvs.getContext('2d').fillRect(12, 8, 40, 104);
                const asyncDataUrl = asyncCollCvs.toDataURL('image/png');
                const asyncMap = JSON.parse(JSON.stringify(roadTmj32));
                asyncMap.tilesets.push({
                    firstgid: 500,
                    name: 'AsyncColl',
                    columns: 0,
                    tilecount: 1,
                    tiles: [{ id: 0, image: 'async_fern.png', imagewidth: 64, imageheight: 112, properties: [{ name: '__imageData', type: 'string', value: asyncDataUrl }] }]
                });
                const matsProp = asyncMap.properties.find(p => p.name === 'materials');
                const parsedMats = JSON.parse(matsProp.value);
                const tMat = parsedMats.find(m => m.name === 'Tall Grass');
                tMat.scatterClumps = [{
                    id: 'async_c0', kind: 'collection', tilesetId: 'AsyncColl', tilesetName: 'AsyncColl',
                    imageId: '0', tileId: 0, filename: 'async_fern.png', width: 64, height: 112, canopyHeightPx: 104, weight: 100
                }];
                matsProp.value = JSON.stringify(parsedMats);

                let refreshCalls = 0;
                const filterModesApplied = [];
                let capturedAtlasTex = null;
                const origCreateCanvas = phRoadScene.textures.createCanvas;
                phRoadScene.textures.createCanvas = (k, w, h) => {
                    const t = origCreateCanvas(k, w, h);
                    if (t.context) t.context.imageSmoothingEnabled = true;
                    t.setFilter = (fm) => { filterModesApplied.push(fm); };
                    t.refresh = () => { refreshCalls++; };
                    if (String(k).includes('__tw_clump_atlas')) capturedAtlasTex = t;
                    return t;
                };
                const asyncOv = TileWeaverHighGrass.createHighGrassOverlay(phRoadScene, asyncMap, { nav: roadCtrl.nav });
                phRoadScene.textures.createCanvas = origCreateCanvas;
                assert.ok(capturedAtlasTex && capturedAtlasTex.context, 'Packed __tw_clump_atlas texture context must be created');
                assert.strictEqual(capturedAtlasTex.context.imageSmoothingEnabled, false, '__tw_clump_atlas 2D context must disable bilinear imageSmoothingEnabled');
                assert.ok(filterModesApplied.length >= 1 && filterModesApplied.every(m => m === 1), '__tw_clump_atlas must apply Phaser NEAREST filter mode (1)');

                const taperedBefore = asyncOv.cameraPool.find(s => s.visible && s.displayHeight < 90);
                assert.ok(taperedBefore, 'Tapered 0.60x edge feather clump must exist before async Image.onload');
                const expectedW = taperedBefore.displayWidth;
                const expectedH = taperedBefore.displayHeight;
                // Simulate Phaser resetting displayWidth/Height to raw frame 64x112 inside setTexture unless re-applied!
                taperedBefore.setTexture = function(tk, fn) {
                    this.texKey = tk;
                    this.frameName = fn;
                    this.displayWidth = 64;
                    this.displayHeight = 112;
                    return this;
                };
                assert.ok(deferredImgs.length >= 1, 'Collection __imageData must instantiate deferred Image');
                deferredImgs.forEach(im => { if (typeof im.onload === 'function') im.onload(); });
                assert.ok(refreshCalls >= 1, 'Async Image.onload MUST refresh packed __tw_clump_atlas CanvasTexture');
                assert.strictEqual(taperedBefore.displayWidth, expectedW, 'Async Image.onload MUST preserve tapered displayWidth');
                assert.strictEqual(taperedBefore.displayHeight, expectedH, 'Async Image.onload MUST preserve tapered displayHeight');
                asyncOv.destroy();
            } finally {
                global.Image = SavedImgCtor;
            }

            // Automated verbatim source-code parity guard between `TileWeaverHighGrass.js` and `TileWeaverPhaser.js` `_TW_HIGH_GRASS`
            const standaloneSrc = fs.readFileSync(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverHighGrass.js'), 'utf8').replace(/\r\n/g, '\n');
            const unifiedSrc = fs.readFileSync(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverPhaser.js'), 'utf8').replace(/\r\n/g, '\n');
            const normCode = s => s.match(/const HIGH_GRASS_SCHEMA =[\s\S]*?return Object\.freeze\(\{[\s\S]*?\}\);/)[0]
                .split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*')).join('\n');
            assert.strictEqual(normCode(unifiedSrc), normCode(standaloneSrc), 'TileWeaverPhaser.js _TW_HIGH_GRASS MUST stay 100% code-identical to TileWeaverHighGrass.js');
            logPass('7.5 Phaser releaseEntity/active=false un-parts clumps immediately & TileWeaverPhaser.js matches TileWeaverHighGrass.js 100%');

            // 7.6 `exportPNG()` Layer 1 Bridge Occlusion Over Layer 0 Clumps + `draworder = 'index'` Y-Interleaving
            setupCleanMapWithTurfAndClumps(10, 10);
            const bridgeGrassMat = state.materials.find(m => m.name === 'Tall Grass');
            bridgeGrassMat.isBush = true;
            bridgeGrassMat.bushDepthPx = 94;
            bridgeGrassMat.canopyHeightPx = 112;
            bridgeGrassMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(state.tilesets.find(t => t.id === 'ts_clumps_strip'), 64, 112, 100);
            paintDualGridPatch(0, 2, 4, 8, 9, bridgeGrassMat.vertexVal);

            // Layer 1: Opaque Blue Overhead Bridge at `row = 4, cols = 2..4` (`x = 64..160, y = 128..160`, `passable: 'overhang'`)
            const bridgeCvs = createCanvas(32, 32);
            bridgeCvs.getContext('2d').fillStyle = '#2563eb';
            bridgeCvs.getContext('2d').fillRect(0, 0, 32, 32);
            const bridgeAsset = registerCanvasWithDataUrl(bridgeCvs);
            const bridgeTs = {
                id: 'ts_bridge_png', name: 'bridge_png', filename: 'bridge_png.png',
                isCollection: false, image: bridgeAsset.canvas, dataUrl: bridgeAsset.dataUrl,
                imagewidth: 32, imageheight: 32, tilewidth: 32, tileheight: 32,
                columns: 1, tilecount: 1, firstgid: 180, tileProperties: { '0_0': { passable: 'overhang' } }
            };
            state.tilesets.push(bridgeTs);
            for (let c = 2; c <= 4; c++) {
                state.mapLayers[1].data[4][c] = { tx: 0, ty: 0, tilesetId: bridgeTs.id };
            }

            // Layer 2: `objectgroup` with `draworder = 'index'` and inverted Y order (`obj[0]` at y=300 south, `obj[1]` Red Pillar at x=208, y=224 in open meadow)
            const redPillarCvs2 = createCanvas(32, 128);
            redPillarCvs2.getContext('2d').fillStyle = '#ef4444';
            redPillarCvs2.getContext('2d').fillRect(0, 0, 32, 128);
            const rpAsset2 = registerCanvasWithDataUrl(redPillarCvs2);
            const rpColl2 = window.TileWeaver.stateModule.createNewCollectionTileset('Index Props');
            const rpImg2 = window.TileWeaver.stateModule.addCollectionImage(rpColl2, 'Pillar2', 'pillar2.png', redPillarCvs2, rpAsset2.dataUrl, 'bottom-left');
            rpColl2.firstgid = 220;
            state.tilesets.push(rpColl2);

            const idxObjLayer = window.TileWeaver.stateModule.createNewLayerObject('IndexEntities', 'objectgroup');
            idxObjLayer.draworder = 'index';
            idxObjLayer.objects.push(
                { id: 1, name: 'SouthProp', gid: 220, tilesetId: rpColl2.id, imageId: rpImg2.id, x: 16, y: 300, width: 32, height: 128, visible: true },
                { id: 2, name: 'MeadowPillar', gid: 220, tilesetId: rpColl2.id, imageId: rpImg2.id, x: 208, y: 224, width: 32, height: 128, visible: true }
            );
            state.mapLayers.push(idxObjLayer);

            pngAnchorDownloads.length = 0;
            exportImport.exportPNG();
            const bridgePngImg = await loadImage(Buffer.from(pngAnchorDownloads[0].dataUrl.slice('data:image/png;base64,'.length), 'base64'));
            const bridgeCheckCvs = createCanvas(bridgePngImg.width, bridgePngImg.height);
            const bridgeCheckCtx = bridgeCheckCvs.getContext('2d');
            bridgeCheckCtx.drawImage(bridgePngImg, 0, 0);

            const bridgeRectData = bridgeCheckCtx.getImageData(64, 128, 96, 32).data;
            let greenOverBridge = 0;
            for (let i = 0; i < bridgeRectData.length; i += 4) {
                if (bridgeRectData[i + 1] > bridgeRectData[i + 2] + 20) greenOverBridge++;
            }
            assert.strictEqual(greenOverBridge, 0, 'exportPNG MUST NEVER paint Layer 0 grass over Layer 1 opaque blue bridge (got ' + greenOverBridge + ' green px)');

            const meadowLowerData = bridgeCheckCtx.getImageData(210, 172, 28, 50).data;
            let greenOverIndexPillar = 0;
            for (let i = 0; i < meadowLowerData.length; i += 4) {
                if (meadowLowerData[i + 1] > meadowLowerData[i] + 25) greenOverIndexPillar++;
            }
            assert.ok(greenOverIndexPillar >= 80, `exportPNG MUST still Y-interleave open-meadow clumps over draworder='index' obj[1] (got ${greenOverIndexPillar} px)`);
            logPass(`7.6 exportPNG preserves Layer 1 bridge over Layer 0 grass (0 bleed px) while Y-interleaving draworder='index' props (${greenOverIndexPillar} fg px)`);

            // 7.7 Asset Vault `executeDeleteAsset` Orphan Clump Pruning & `9slice` Single-Material Clump Autotile `Mode A` Cutout
            setupCleanMapWithTurfAndClumps(8, 8);
            const vaultClumpTs = state.tilesets.find(t => t.id === 'ts_clumps_strip');
            const vaultAssetRec = window.TileWeaver.stateModule.createNewAssetRecord(
                'tall_grass_clumps_64x112', 'tall_grass_clumps_64x112.png',
                vaultClumpTs.image, vaultClumpTs.dataUrl, 4096, 'image/png', [], [vaultClumpTs.id]
            );
            vaultClumpTs.assetId = vaultAssetRec.id;
            state.assets.push(vaultAssetRec);

            const vaultMat = state.materials.find(m => m.name === 'Tall Grass');
            vaultMat.isBush = true;
            vaultMat.bushDepthPx = 96;
            vaultMat.canopyHeightPx = 112;
            vaultMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(vaultClumpTs, 64, 112, 100);
            paintDualGridPatch(0, 2, 2, 4, 4, vaultMat.vertexVal);

            const usageBefore = window.TileWeaver.stateModule.getAssetUsage(vaultAssetRec.id);
            assert.ok(usageBefore.isUsed && usageBefore.placedTilesCount >= 9, `getAssetUsage MUST count painted Dual-Grid vertices referencing asset via scatterClumps (placed=${usageBefore.placedTilesCount})`);

            window.TileWeaver.assetManager.openConfirmDeleteAssetModal(vaultAssetRec.id);
            window.TileWeaver.assetManager.executeDeleteAsset();
            assert.strictEqual(vaultMat.scatterClumps, undefined, 'Deleting clump asset via Asset Vault MUST prune orphaned scatterClumps (RT2-05)');
            assert.ok(vaultMat.bushDepthPx <= 32, `Pruning last tall clump via Asset Vault MUST clamp bushDepthPx <= 32 (got ${vaultMat.bushDepthPx})`);

            // Single-material `9slice` opaque turf autotile linked to a clump-scattered material MUST compile as `Mode A` (`upperIsCutout === true`)
            const nineSliceTsCvs = createCanvas(96, 96);
            nineSliceTsCvs.getContext('2d').fillStyle = '#1f7a3e';
            nineSliceTsCvs.getContext('2d').fillRect(0, 0, 96, 96);
            const nsAsset = registerCanvasWithDataUrl(nineSliceTsCvs);
            const nsTs = {
                id: 'ts_9s_turf', name: '9s_turf', filename: '9s_turf.png',
                isCollection: false, image: nsAsset.canvas, dataUrl: nsAsset.dataUrl,
                imagewidth: 96, imageheight: 96, tilewidth: 32, tileheight: 32,
                columns: 3, tilecount: 9, firstgid: 240, tileProperties: {}
            };
            const clumpTs2 = {
                id: 'ts_clumps_9s', name: 'clumps_9s', filename: 'clumps_9s.png',
                isCollection: false, image: createTallGrassClumpsStripCanvas(), dataUrl: '',
                imagewidth: 256, imageheight: 112, tilewidth: 32, tileheight: 32,
                columns: 8, tilecount: 24, firstgid: 260, tileProperties: {}
            };
            state.tilesets.push(nsTs, clumpTs2);
            state.autotiles.push({
                id: 'at_9s_meadow', name: '9Slice Meadow', mode: '9slice',
                tilesetId: nsTs.id, mat1Name: '9Slice Meadow',
                mapping: { center: [{ tx: 1, ty: 1, weight: 100 }] }
            });
            state.materials.push({
                id: 'mat_9s_meadow', name: '9Slice Meadow', color: '#16a34a',
                isStandalone: true, tilesetId: nsTs.id, tx: 1, ty: 1,
                autotileIds: ['at_9s_meadow'], vertexVal: state.materials.length
            });
            terrainSwatches.syncMaterialsFromAutotiles();
            const nsMat = state.materials.find(m => m.name === '9Slice Meadow');
            nsMat.isBush = true;
            nsMat.bushDepthPx = 92;
            nsMat.canopyHeightPx = 112;
            nsMat.scatterClumps = fcs.sliceTilesetIntoStripClumps(clumpTs2, 64, 112, 100);
            state.mapLayers[1].data[3][3] = { tx: 1, ty: 1, tilesetId: nsTs.id, autotileId: 'at_9s_meadow' };
            state.structureRevision = (state.structureRevision || 0) + 1;
            hge.invalidateHighGrassCaches();
            const compiled9s = hge.compileMapHighGrass16();
            const cellWord = hge.unpackHighGrass16Word(compiled9s.data[6 * compiled9s.width + 6], compiled9s.depthScale);
            assert.strictEqual(cellWord.upperDepthPx, 92);
            assert.strictEqual(cellWord.upperIsCutout, true, '9slice opaque turf with scatterClumps MUST set upperIsCutout=true to prevent 16px Mode B crown double-draw');
            logPass('7.7 Asset Vault deletion prunes scatterClumps & 9slice clump autotiles compile as Mode A (upperIsCutout=true)');
        }

        console.log('\n===============================================================');
        console.log(`🎉 ALL ${passedCount}/${passedCount} TALL FOLIAGE CLUMP SCATTER SUITES PASSED!`);
        console.log('===============================================================');
    } catch (err) {
        console.error('\n❌ TALL FOLIAGE CLUMP SCATTER SUITE FAILED:');
        console.error(err);
        process.exit(1);
    }
})();

/**
 * @fileoverview Comprehensive End-to-End Regression Suite for TileWeaver v3.3.3 Audit Fixes
 * Verifies every critical architectural, data-integrity, rendering, export/import, Phaser runtime,
 * UI sanitization, and offline PWA build fix introduced across Milestones 1–6.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createCanvas, Image } = require('@napi-rs/canvas');

const ROOT_DIR = path.join(__dirname, '..');

console.log('===============================================================');
console.log('🧪 STARTING COMPREHENSIVE AUDIT REGRESSION SUITE');
console.log('===============================================================');

// ---------------------------------------------------------------------------
// Headless Browser / Canvas / DOM Environment Setup
// ---------------------------------------------------------------------------
const elementMap = new Map();
const downloads = [];

function createMockElement(id = '', tag = 'DIV') {
    const upperTag = String(tag || 'DIV').toUpperCase();
    const el = {
        id,
        tagName: upperTag,
        width: upperTag === 'CANVAS' ? 256 : undefined,
        height: upperTag === 'CANVAS' ? 256 : undefined,
        value: '',
        checked: false,
        disabled: false,
        textContent: '',
        innerHTML: '',
        className: '',
        dataset: {},
        style: {},
        attributes: {},
        children: [],
        _classes: new Set(),
        _listeners: {},
        classList: {
            add(...cls) { cls.forEach(c => c && el._classes.add(c)); el.className = [...el._classes].join(' '); },
            remove(...cls) { cls.forEach(c => el._classes.delete(c)); el.className = [...el._classes].join(' '); },
            contains(c) { return el._classes.has(c); },
            toggle(c, force) {
                const next = force !== undefined ? !!force : !el._classes.has(c);
                if (next) el._classes.add(c); else el._classes.delete(c);
                el.className = [...el._classes].join(' ');
                return next;
            }
        },
        setAttribute(k, v) { el.attributes[k] = String(v); },
        getAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attributes, k) ? el.attributes[k] : null; },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(el.attributes, k); },
        removeAttribute(k) { delete el.attributes[k]; },
        appendChild(child) { el.children.push(child); return child; },
        remove() {},
        focus() {},
        blur() {},
        select() {},
        click() {
            if (el.tagName === 'A' && el.download) {
                downloads.push({ download: el.download, href: el.href });
            }
            el.dispatchEvent('click', { preventDefault() {}, stopPropagation() {} });
        },
        addEventListener(type, fn) {
            el._listeners[type] = el._listeners[type] || [];
            el._listeners[type].push(fn);
        },
        dispatchEvent(type, evt = {}) {
            (el._listeners[type] || []).forEach(fn => fn({ target: el, preventDefault() {}, stopPropagation() {}, ...evt }));
        },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        getBoundingClientRect() { return { left: 0, top: 0, width: el.width || 320, height: el.height || 320 }; },
        getContext(kind) {
            if (!el._realCanvas) {
                el._realCanvas = createCanvas(Math.max(1, el.width || 320), Math.max(1, el.height || 320));
            }
            return el._realCanvas.getContext(kind);
        },
        toDataURL(mime) {
            if (!el._realCanvas) {
                el._realCanvas = createCanvas(Math.max(1, el.width || 32), Math.max(1, el.height || 32));
            }
            return el._realCanvas.toDataURL(mime || 'image/png');
        },
        toBlob(cb, mime) {
            const dataUrl = el.toDataURL(mime || 'image/png');
            const b64 = dataUrl.split(',')[1] || '';
            cb(Buffer.from(b64, 'base64'));
        }
    };
    return el;
}

global.window = global;
global.Image = Image;
global.Blob = class MockBlob {
    constructor(parts, opts = {}) {
        this.parts = parts;
        this.type = opts.type || '';
        this.textContent = parts.map(p => (Buffer.isBuffer(p) ? p.toString('utf8') : String(p))).join('');
    }
};
global.URL = {
    createObjectURL(blob) {
        downloads.push({ blob });
        return 'blob:mock-' + downloads.length;
    },
    revokeObjectURL() {}
};
global.window.confirm = () => true;

global.document = {
    body: createMockElement('body', 'BODY'),
    activeElement: { tagName: 'BODY' },
    getElementById(id) {
        if (!elementMap.has(id)) {
            const el = createMockElement(id, id.includes('canvas') ? 'CANVAS' : 'DIV');
            if (id === 'map-canvas' || id === 'grid-canvas') {
                el.width = 320;
                el.height = 320;
            }
            elementMap.set(id, el);
        }
        return elementMap.get(id);
    },
    createElement(tag) {
        const upper = String(tag || 'DIV').toUpperCase();
        if (upper === 'CANVAS') {
            const c = createCanvas(32, 32);
            c.style = {};
            c.classList = createMockElement('', 'CANVAS').classList;
            c.getBoundingClientRect = () => ({ left: 0, top: 0, width: c.width || 32, height: c.height || 32 });
            c.toBlob = (cb, mime) => {
                const buf = c.toBuffer(mime || 'image/png');
                cb(buf);
            };
            return c;
        }
        return createMockElement('', upper);
    },
    createDocumentFragment() {
        return createMockElement('', 'FRAGMENT');
    },
    querySelectorAll() { return []; },
    querySelector() { return null; }
};

// Load modular scripts in production order
const scriptOrder = [
    'js/constants.js',
    'js/state.js',
    'js/utils/dom.js',
    'js/utils/toast.js',
    'js/utils/history.js',
    'js/engine/autotile.js',
    'js/engine/rendering.js',
    'js/engine/exportImport.js',
    'js/engine/extruder.js',
    'js/ui/tools.js',
    'js/ui/header.js',
    'js/ui/assetManager.js',
    'js/ui/uploadWizard.js',
    'js/ui/importWizard.js',
    'js/ui/layerManager.js',
    'js/ui/tilesetManager.js',
    'js/ui/terrainSwatches.js',
    'js/ui/autotileWizard.js',
    'js/ui/tileProperties.js',
    'js/ui/objectInspector.js',
    'js/ui/materialProperties.js'
];

for (const rel of scriptOrder) {
    const code = fs.readFileSync(path.join(ROOT_DIR, rel), 'utf8');
    eval(code);
}

const { state, createNewLayerObject } = window.TileWeaver.stateModule;
const dom = window.TileWeaver.dom;
const history = window.TileWeaver.history;

function createEmptyLayer(name, w, h, type = 'tilelayer') {
    state.mapWidth = w;
    state.mapHeight = h;
    return createNewLayerObject(name, type);
}

function makeTestTileset(id, name, colorHex) {
    const c = createCanvas(128, 128);
    const ctx = c.getContext('2d');
    ctx.fillStyle = colorHex;
    ctx.fillRect(0, 0, 128, 128);
    const dataUrl = c.toDataURL('image/png');
    const img = new Image();
    img.src = Buffer.from(dataUrl.split(',')[1], 'base64');
    return {
        id,
        name,
        filename: `${name}.png`,
        image: img,
        dataUrl,
        imagewidth: 128,
        imageheight: 128,
        tilewidth: 32,
        tileheight: 32,
        margin: 0,
        spacing: 0,
        columns: 4,
        tilecount: 16,
        tileProperties: {}
    };
}

async function run() {
    // =========================================================================
    // 1. HTML Escaping & Project Schema Profile Gating
    // =========================================================================
    console.log('\n▶ TEST 1: HTML Escaping & Project Profile Auto-Detection');
    const payload = `<img src=x onerror="alert('xss')">`;
    const escaped = dom.escapeHtml(payload);
    assert(!escaped.includes('<img'), 'escapeHtml must neutralize raw HTML tags');
    assert(escaped.includes('&lt;img') && escaped.includes('&quot;'), 'escapeHtml must encode angle brackets and quotes');

    state.projectProfile = 'standard';
    state.tilesets = [];
    state.materials = [];
    assert.strictEqual(dom.isEcologicalProfileActive(), false, 'Blank projects must default to Standard RPG profile');

    state.tilesets = [{ id: 'ts_eco', name: 'alpha_ground_set', tileProperties: {} }];
    const promoted = dom.autoDetectEcologicalProfile();
    assert.strictEqual(promoted, true, 'alpha_ground_set must auto-promote projectProfile to ecological');
    assert.strictEqual(state.projectProfile, 'ecological');
    console.log('  ✔ XSS escaping & Standard/Ecological profile auto-detection verified!');

    // =========================================================================
    // 2. Pre-Mutation 1-Step Undo/Redo & Stroke Delta Transactions
    // =========================================================================
    console.log('\n▶ TEST 2: Pre-Mutation 1-Step Undo/Redo & Stroke-Delta Transactions');
    history.clearHistory();
    state.mapWidth = 10;
    state.mapHeight = 10;
    state.TILE_SIZE = 32;
    const ts1 = makeTestTileset('ts_1', 'grass_sheet', '#22c55e');
    ts1.tileProperties['0_0'] = { collision: 'solid', customKey: 'castle_wall' };
    state.tilesets = [ts1];

    const l0 = createEmptyLayer('Ground', 10, 10, 'tilelayer');
    l0.data[2][3] = { tilesetId: 'ts_1', tx: 1, ty: 1 };
    const l1 = createEmptyLayer('Cliffs', 10, 10, 'tilelayer');
    l1.data[4][4] = { tilesetId: 'ts_1', tx: 2, ty: 2 };
    state.mapLayers = [l0, l1];
    state.activeLayerIndex = 1;

    window.TileWeaver.layerManager.deleteLayer(1);
    assert.strictEqual(state.mapLayers.length, 1, 'Layer must be deleted');

    // ONE single undo() must restore the deleted layer and its painted tile!
    history.undo();
    assert.strictEqual(state.mapLayers.length, 2, '1-step Undo must immediately restore deleted layer');
    assert.strictEqual(state.mapLayers[1].name, 'Cliffs');
    assert.deepStrictEqual(state.mapLayers[1].data[4][4], { tilesetId: 'ts_1', tx: 2, ty: 2 });
    assert.strictEqual(state.tilesets[0].image, ts1.image, 'Snapshot restore must preserve live HTMLImageElement reference');
    assert.strictEqual(state.tilesets[0].tileProperties['0_0'].customKey, 'castle_wall', 'Snapshot restore must preserve tileProperties');

    // Stroke-delta transaction undo/redo
    history.beginHistoryTransaction('paint');
    history.recordCellDelta(state.mapLayers[0], 1, 1, null, { tilesetId: 'ts_1', tx: 3, ty: 0 });
    state.mapLayers[0].data[1][1] = { tilesetId: 'ts_1', tx: 3, ty: 0 };
    history.commitHistoryTransaction();

    history.undo();
    assert.strictEqual(state.mapLayers[0].data[1][1], null, 'Delta undo must revert painted cell');
    history.redo();
    assert.deepStrictEqual(state.mapLayers[0].data[1][1], { tilesetId: 'ts_1', tx: 3, ty: 0 }, 'Delta redo must re-apply painted cell');
    console.log('  ✔ 1-step pre-mutation Undo/Redo & stroke-delta transactions verified!');

    // =========================================================================
    // 3. Material Deletion vertexVal Compaction & Material Rename Sync
    // =========================================================================
    console.log('\n▶ TEST 3: Material Deletion vertexVal Shift & Rename Autotile Sync');
    state.autotiles = [
        { id: 'at_g_d', name: 'Grass-Dirt', mode: 'dualgrid', tilesetId: 'ts_1', mat1Name: 'Grass', mat2Name: 'Dirt', mapping: { grid_0: { tx: 0, ty: 0 }, grid_15: { tx: 1, ty: 0 } } },
        { id: 'at_g_s', name: 'Grass-Stone', mode: 'dualgrid', tilesetId: 'ts_1', mat1Name: 'Grass', mat2Name: 'Stone', mapping: { grid_0: { tx: 0, ty: 0 }, grid_15: { tx: 2, ty: 0 } } }
    ];
    window.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
    assert.strictEqual(state.materials.length, 3);
    const grassMat = state.materials.find(m => m.name === 'Grass');
    const dirtMat = state.materials.find(m => m.name === 'Dirt');
    const stoneMat = state.materials.find(m => m.name === 'Stone');

    // Ensure Dirt has middle vertexVal (1) and Stone has higher vertexVal (2)
    assert(dirtMat.vertexVal < stoneMat.vertexVal, 'Dirt should precede Stone in vertexVal');
    state.mapLayers[0].terrainVertices[0][0] = grassMat.vertexVal;
    state.mapLayers[0].terrainVertices[1][1] = dirtMat.vertexVal;
    state.mapLayers[0].terrainVertices[2][2] = stoneMat.vertexVal;

    // Delete Dirt (reassigned to Grass) -> Stone's vertex at [2][2] must shift down to Stone's new compacted vertexVal!
    window.TileWeaver.terrainSwatches.deleteMaterial(dirtMat.id, 'reassign', grassMat.id);
    const stoneAfter = state.materials.find(m => m.name === 'Stone');
    assert(stoneAfter, 'Stone material must survive Dirt deletion');
    assert.strictEqual(state.mapLayers[0].terrainVertices[2][2], stoneAfter.vertexVal, 'Vertices > deletedVal must compact downward to match Stone vertexVal');

    // Material Rename inside Material Properties Modal must update linked autotiles AND undo in 1 step
    history.clearHistory();
    window.TileWeaver.materialProperties.openMaterialPropertiesModal(stoneAfter.id);
    document.getElementById('mat-prop-name').value = 'Granite';
    window.TileWeaver.materialProperties.closeMaterialPropertiesModal();

    assert.strictEqual(stoneAfter.name, 'Granite');
    assert.strictEqual(state.autotiles[0].mat2Name, 'Granite', 'commitNameChange must update linked autotile mat2Name');

    history.undo();
    assert.strictEqual(state.autotiles[0].mat2Name, 'Stone', '1-step Undo after closing Material Properties must restore original material & autotile names');
    console.log('  ✔ Material vertexVal compaction and rename autotile synchronization verified!');

    // =========================================================================
    // 4. Autotile Wizard '4x4' & 'rpgmaker' Presets + 47-Tile & Overlay Dual-Grid
    // =========================================================================
    console.log('\n▶ TEST 4: Wizard Presets (4x4 / RPG Maker), 47-Tile Blob & Overlay Dual-Grid');
    window.TileWeaver.autotileWizard.initAutotileWizardUI();
    window.TileWeaver.autotileWizard.openAutotileWizard();
    window.TileWeaver.autotileWizard.applyWizardPreset('4x4');
    assert.strictEqual(Object.keys(state.wizardMapping).length, 16, 'Wizard 4x4 preset must populate all 16 bitmask slots');
    window.TileWeaver.autotileWizard.applyWizardPreset('rpgmaker');
    assert.strictEqual(state.wizardMode, '47tile', 'Wizard rpgmaker preset must switch mode to 47tile');
    assert.strictEqual(Object.keys(state.wizardMapping).length, 13, 'Wizard rpgmaker preset must populate all 13 A2 outer + inner-corner slots');
    window.TileWeaver.autotileWizard.saveWizardAutotile();

    // Verify 47-tile blob autotile evaluation (uses 9-slice + inner-corner mapping synthesized by 47tile engine)
    state.autotiles.push({
        id: 'at_blob47',
        name: 'Blob47',
        mode: '47tile',
        tilesetId: 'ts_1',
        mapping: {
            center: { tx: 1, ty: 1 },
            topLeft: { tx: 0, ty: 0 }, top: { tx: 1, ty: 0 }, topRight: { tx: 2, ty: 0 },
            left: { tx: 0, ty: 1 }, right: { tx: 2, ty: 1 },
            bottomLeft: { tx: 0, ty: 2 }, bottom: { tx: 1, ty: 2 }, bottomRight: { tx: 2, ty: 2 },
            innerTL: { tx: 3, ty: 0 }, innerTR: { tx: 3, ty: 1 }, innerBL: { tx: 3, ty: 2 }, innerBR: { tx: 3, ty: 3 }
        }
    });
    state.structureRevision = (state.structureRevision || 0) + 1;
    const blobLayer = createEmptyLayer('BlobLayer', 3, 3, 'tilelayer');
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
            blobLayer.data[r][c] = { tilesetId: 'ts_1', tx: 0, ty: 0, autotileId: 'at_blob47' };
        }
    }
    state.mapLayers = [blobLayer];
    const solvedBlob = window.TileWeaver.autotile.getAutotileTileForCell(0, 1, 1, 'at_blob47');
    assert(solvedBlob && solvedBlob.tx === 1 && solvedBlob.ty === 1, '47tile fully surrounded center cell must resolve center (1, 1)');
    const subQuadCanvas = createCanvas(32, 32);
    const drewSubQuads = window.TileWeaver.autotile.drawAutotileCellSubQuadrants(subQuadCanvas.getContext('2d'), 0, 0, 0, blobLayer.data[0][0], ts1);
    assert.strictEqual(drewSubQuads, true, '47tile sub-quadrant synthesizer must render corner quadrants');

    // Verify overlay_dualgrid preserves underlying static Ground tile
    state.autotiles = [
        {
            id: 'at_ov',
            name: 'Grass-Path Overlay',
            mode: 'overlay_dualgrid',
            tilesetId: 'ts_1',
            mat1Name: 'Meadow',
            mat2Name: 'Path',
            mapping: {
                grid_0: { tx: 0, ty: 0 },
                grid_1: { tx: 1, ty: 1 },
                grid_15: { tx: 2, ty: 0 }
            }
        }
    ];
    window.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
    const testLayer = createEmptyLayer('Ground', 4, 4, 'tilelayer');
    testLayer.data[0][0] = { tilesetId: 'ts_1', tx: 3, ty: 3 }; // Static tile beneath overlay
    testLayer.terrainVertices[0][0] = 1; // Top-left corner = Path -> bitmask 1
    const dualCell = window.TileWeaver.autotile.getDualGridTileForCell(testLayer, 0, 0, 'at_ov');
    assert(dualCell, 'overlay_dualgrid cell should resolve');
    assert.strictEqual(dualCell.tx, 0, 'overlay_dualgrid must resolve lower-priority base material tile (0, 0)');
    assert(Array.isArray(dualCell.overlays) && dualCell.overlays.length === 1 && dualCell.overlays[0].tx === 1, 'overlay_dualgrid must attach transparent overlay cutout pass');
    state.mapLayers = [testLayer];
    assert.strictEqual(
        window.TileWeaver.autotile.drawDualGridCellSubQuadrants(subQuadCanvas.getContext('2d'), 0, 0, 0, testLayer.data[0][0], 0, 0),
        false,
        'Static hand-painted tile without autotileId must never be hijacked by dual-grid sub-quadrant synthesizer'
    );
    console.log('  ✔ Wizard presets, 47-tile blob evaluator, and overlay_dualgrid static preservation verified!');

    // =========================================================================
    // 5. TMJ Clean-Session Re-Import (__imageData), Pre-Expanded TMJ & Packed Atlas
    // =========================================================================
    console.log('\n▶ TEST 5: Clean-Session TMJ __imageData Re-Import, Pre-Expanded TMJ & Packed Atlas');
    const ts2 = makeTestTileset('ts_2', 'props_sheet', '#3b82f6');
    state.tilesets = [ts1, ts2];
    state.assets = [];
    const expLayer = createEmptyLayer('Ground', 4, 4, 'tilelayer');
    expLayer.data[1][2] = { tilesetId: 'ts_2', tx: 1, ty: 2 };
    expLayer.terrainVertices[0][0] = 1;
    state.mapLayers = [expLayer];

    downloads.length = 0;
    window.TileWeaver.exportImport.exportTiledTMJ();
    const tmjDownload = downloads.find(d => d.blob && d.blob.textContent && d.blob.textContent.includes('"tiledversion"'));
    assert(tmjDownload, 'exportTiledTMJ must emit a TMJ JSON blob');
    const tmjObj = JSON.parse(tmjDownload.blob.textContent);
    assert(tmjObj.tilesets.every(t => Array.isArray(t.properties) && t.properties.some(p => p.name === '__imageData' && p.value.startsWith('data:image/'))),
        'TMJ export must embed __imageData on tilesets');

    // Pre-expanded TMJ export must preserve static cell on Ground layer
    downloads.length = 0;
    window.TileWeaver.exportImport.exportPreExpandedTMJ();
    const preExpBlob = downloads.find(d => d.blob && d.blob.textContent && d.blob.textContent.includes('"tiledversion"'));
    assert(preExpBlob, 'exportPreExpandedTMJ must emit a TMJ JSON blob');
    const preExpJson = JSON.parse(preExpBlob.blob.textContent);
    const groundExported = preExpJson.layers.find(l => l.type === 'tilelayer');
    assert.strictEqual(groundExported.width, 8, 'exportPreExpandedTMJ must double width to 2x sub-grid (4 -> 8)');
    assert(groundExported && groundExported.data[(1 * 2) * 8 + (2 * 2)] > 0, 'exportPreExpandedTMJ must preserve static cell sub-quadrant GID at (2, 1)');

    // Packed Atlas export must emit BOTH PNG and companion JSON manifest
    const collTs = {
        id: 'ts_coll',
        name: 'Trees Collection',
        isCollection: true,
        tileProperties: {},
        images: [
            { id: 'img_oak', name: 'Oak', width: 32, height: 32, image: ts1.image, dataUrl: ts1.dataUrl, tileProperties: {} },
            { id: 'img_pine', name: 'Pine', width: 32, height: 32, image: ts2.image, dataUrl: ts2.dataUrl, tileProperties: {} }
        ]
    };
    state.tilesets.push(collTs);
    downloads.length = 0;
    window.TileWeaver.exportImport.exportPackedAtlas(state.tilesets.length - 1);
    const atlasJsonDownload = downloads.find(d => d.blob && d.blob.textContent && d.blob.textContent.includes('"frames"'));
    assert(atlasJsonDownload, 'exportPackedAtlas must emit companion JSON coordinate manifest alongside PNG');
    state.tilesets.pop();

    // Clean-session TMJ re-import (wipe state.tilesets and state.assets completely!)
    state.tilesets = [];
    state.assets = [];
    await new Promise((resolve) => {
        window.TileWeaver.exportImport.importMapJSON(JSON.stringify(tmjObj), resolve);
    });
    assert.strictEqual(state.tilesets.length, 2, 'Clean-session TMJ import must reconstruct both tilesets');
    assert(state.tilesets.every(t => t.image && !t.isMissing), 'Re-imported TMJ tilesets must decode embedded __imageData with zero missing textures');
    console.log('  ✔ Clean-session TMJ __imageData re-import, pre-expanded TMJ, and packed atlas JSON verified!');

    // =========================================================================
    // 6. Phaser 3 Runtime Plugin (tilesetId Lookup & Non-Destructive Extrusion)
    // =========================================================================
    console.log('\n▶ TEST 6: TileWeaverPhaser Runtime tilesetId Lookup & Extruded Texture Cache');
    const _twPhaserExport = require(path.join(ROOT_DIR, 'plugins/phaser/TileWeaverPhaser.js'));
    const TileWeaverPhaser = _twPhaserExport.TileWeaverPhaser || _twPhaserExport;
    const addedCanvasTextures = {};
    const putTileCalls = [];
    const mockMap = {
        width: 4,
        height: 4,
        tileWidth: 32,
        tileHeight: 32,
        tilesets: [
            { name: 'grass_sheet', tileMargin: 0, tileSpacing: 0, columns: 4, total: 16, firstgid: 1 },
            { name: 'props_sheet', tileMargin: 0, tileSpacing: 0, columns: 4, total: 16, firstgid: 17 }
        ],
        scene: {
            textures: {
                exists(k) { return !!addedCanvasTextures[k]; },
                get(k) {
                    if (addedCanvasTextures[k]) return { getSourceImage: () => addedCanvasTextures[k] };
                    return { getSourceImage: () => ts2.image };
                },
                addCanvas(k, canvas) {
                    addedCanvasTextures[k] = canvas;
                    return { getSourceImage: () => canvas };
                }
            }
        },
        addTilesetImage(name, key, tw, th, margin, spacing) {
            return { name, key, tileWidth: tw, tileHeight: th, tileMargin: margin, tileSpacing: spacing };
        },
        createBlankLayer(name, tileset) {
            return {
                name,
                tileset,
                putTileAt(index, x, y) { putTileCalls.push({ layer: name, tilesetName: tileset.name, index, x, y }); },
                setVisible() {},
                setAlpha() {}
            };
        }
    };

    const phaserJson = {
        properties: [
            {
                name: 'tileweaver_meta',
                type: 'string',
                value: JSON.stringify({
                    materials: [
                        { id: 'm0', name: 'Base', vertexVal: 0, priority: 0, tilesetId: 'ts_2', tx: 0, ty: 0 },
                        { id: 'm1', name: 'Stone', vertexVal: 1, priority: 1, tilesetId: 'ts_2', tx: 1, ty: 0 }
                    ],
                    autotiles: [
                        {
                            id: 'at_2',
                            name: 'Base-Stone',
                            mode: 'dualgrid',
                            tilesetId: 'ts_2',
                            mat1Name: 'Base',
                            mat2Name: 'Stone',
                            mapping: {
                                grid_0: { tx: 0, ty: 0 },
                                grid_15: [
                                    { tx: 1, ty: 0, weight: 50, rate: 50 },
                                    { tx: 2, ty: 0, weight: 50, rate: 50 }
                                ]
                            }
                        }
                    ],
                    tilesetRegistry: [
                        { id: 'ts_1', name: 'grass_sheet' },
                        { id: 'ts_2', name: 'props_sheet' }
                    ]
                })
            }
        ],
        layers: [
            {
                name: 'Terrain',
                type: 'tilelayer',
                visible: true,
                opacity: 1,
                properties: [
                    { name: 'tw_vertices', type: 'string', value: JSON.stringify(Array.from({ length: 5 }, () => [1, 1, 1, 1, 1])) }
                ]
            }
        ]
    };

    TileWeaverPhaser.addDualGridLayer(mockMap, phaserJson, 'Terrain', { extrude: 1 });
    assert(putTileCalls.length > 0, 'TileWeaverPhaser must populate dual-grid tiles');
    assert(putTileCalls[0].tilesetName.includes('props_sheet'), 'TileWeaverPhaser must resolve tilesetId ts_2 -> props_sheet (not tilesets[0])');
    assert.strictEqual(mockMap.tilesets[1].tileMargin, 0, 'Original shared Phaser tileset margin must NOT be mutated in place');
    assert(Object.keys(addedCanvasTextures).some(k => k.includes('__tw_extruded_')), 'Extrusion must register a dedicated cached canvas texture');
    console.log('  ✔ TileWeaverPhaser tilesetId resolution & non-destructive extruded texture cache verified!');

    // =========================================================================
    // 7. Offline Self-Hosted Production Bundle (dist/) Verification
    // =========================================================================
    console.log('\n▶ TEST 7: Self-Hosted Offline PWA Production Bundle (dist/)');
    const distDir = path.join(ROOT_DIR, 'dist');
    if (fs.existsSync(distDir)) {
        const distIndex = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
        const dist404 = fs.readFileSync(path.join(distDir, '404.html'), 'utf8');
        const distHeaders = fs.readFileSync(path.join(distDir, '_headers'), 'utf8');

        assert(!distIndex.includes('cdn.tailwindcss.com'), 'dist/index.html must not reference cdn.tailwindcss.com');
        assert(!distIndex.includes('unpkg.com'), 'dist/index.html must not reference unpkg.com');
        assert(!distIndex.includes('aggregateRating'), 'dist/index.html must not contain fabricated aggregateRating JSON-LD');
        assert(!dist404.includes('cdn.tailwindcss.com') && !dist404.includes('unpkg.com'), 'dist/404.html must be 100% self-hosted');

        assert(fs.existsSync(path.join(distDir, 'css', 'tailwind.min.css')), 'dist/css/tailwind.min.css must exist');
        assert(fs.statSync(path.join(distDir, 'css', 'tailwind.min.css')).size > 10000, 'Compiled tailwind.min.css must be non-trivial');
        assert(fs.existsSync(path.join(distDir, 'assets', 'vendor', 'phosphor', 'regular', 'Phosphor.woff2')), 'Self-hosted Phosphor.woff2 must exist');
        assert(!fs.existsSync(path.join(distDir, 'sample')), 'Unused 17.33 MB sample/ directory must be excluded from dist/');
        assert(fs.existsSync(path.join(distDir, 'plugins', 'phaser', 'TileWeaverPhaser.js')), 'dist/plugins/phaser/TileWeaverPhaser.js must be published');

        const icoBuf = fs.readFileSync(path.join(distDir, 'favicon.ico'));
        assert.strictEqual(icoBuf[0], 0x00);
        assert.strictEqual(icoBuf[1], 0x00);
        assert.strictEqual(icoBuf[2], 0x01);
        assert.strictEqual(icoBuf[3], 0x00);

        assert(distHeaders.includes("Content-Security-Policy:") && distHeaders.includes("script-src 'self'"), 'dist/_headers must enforce self-hosted CSP');
        assert(distHeaders.includes('Cross-Origin-Opener-Policy: same-origin'), 'dist/_headers must enforce COOP');
        console.log('  ✔ Self-hosted dist/ bundle, ICO binary header, CSP/COOP headers, and Phaser plugin verified!');
    } else {
        console.log('  ℹ Skipping dist/ assertions (run npm run build first)');
    }

    console.log('\n===============================================================');
    console.log('🎉 ALL COMPREHENSIVE AUDIT REGRESSION TESTS PASSED (7/7)!');
    console.log('===============================================================');
}

run().catch((err) => {
    console.error('❌ Regression test failed:', err);
    process.exit(1);
});

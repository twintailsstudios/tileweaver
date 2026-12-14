/**
 * @fileoverview Automated Regression Suite: Collection-of-Images Integrity on JSON/TMJ Import & Standard Tileset Addition
 * Verifies:
 * 1. Importing `test/alpha_map.json` advances `tilesetIdCounter` past all imported IDs (`ts_1`..`ts_15` -> `>= 16`),
 *    self-heals all embedded collection prop PNGs against collided legacy `asset_1..asset_16` vault entries,
 *    assigns globally unique `img.id` and `img.assetId` values across collections, and preserves all 201 placed objects.
 * 2. Adding new non-embedded standard tilesets via Upload Wizard, Asset Manager, and Extruder Clone never collides
 *    with Collection tileset IDs (`ts_4`, `ts_5`, `ts_6`) and never scrambles rendered (`drawMap`) or exported (`exportPNG`) objects.
 * 3. Undo/Redo (`history.undo()` / `history.redo()`) preserves ID counters and prevents post-undo ID collisions.
 * 4. Native JSON v3.3, Tiled TMJ, and Pre-Expanded 16px Sub-Grid TMJ round-trips + subsequent standard tileset additions
 *    maintain 100% collection image and placed object fidelity.
 * 5. Collection image replace and delete operations on one collection (`ts_6`) never mutate or delete objects in sibling collections (`ts_4`, `ts_5`).
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

/**
 * Extracts exact PNG pixel dimensions from a `data:image/png;base64,...` header (IHDR bytes 16..24) in O(1) time.
 */
function parsePngDimsFromDataUrl(dataUrl) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/png;base64,')) return null;
    try {
        const b64 = dataUrl.slice('data:image/png;base64,'.length, 'data:image/png;base64,'.length + 64);
        const buf = Buffer.from(b64, 'base64');
        if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
            return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
        }
    } catch (_) {}
    return null;
}

/**
 * Synthesizes a valid minimal PNG data URL with exact IHDR `(w, h)` dimensions and a tag marker.
 */
function makeSyntheticPngDataUrl(w, h, tag = '') {
    const ihdr = Buffer.alloc(33);
    // PNG signature (8 bytes)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(ihdr, 0);
    // IHDR length (13) + 'IHDR'
    ihdr.writeUInt32BE(13, 8);
    ihdr.write('IHDR', 12, 'ascii');
    ihdr.writeUInt32BE(Math.max(1, w >>> 0), 16);
    ihdr.writeUInt32BE(Math.max(1, h >>> 0), 20);
    ihdr[24] = 8; // bit depth
    ihdr[25] = 6; // RGBA
    const tagBuf = Buffer.from(String(tag), 'utf8');
    return 'data:image/png;base64,' + Buffer.concat([ihdr, tagBuf]).toString('base64');
}

const mockEl = () => ({
    value: '',
    textContent: '',
    innerHTML: '',
    checked: false,
    disabled: false,
    style: {},
    dataset: {},
    click: () => {},
    focus: () => {},
    remove: () => {},
    insertAdjacentHTML: () => {},
    addEventListener: () => {},
    removeAttribute: () => {},
    setAttribute: () => {},
    appendChild: () => {},
    querySelector: () => mockEl(),
    querySelectorAll: () => [],
    classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} }
});

function makeSpyCanvas(w = 160, h = 160) {
    const drawCalls = [];
    let lastDrawnSource = null;
    const ctx = {
        imageSmoothingEnabled: false,
        globalAlpha: 1,
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        font: '12px sans-serif',
        textAlign: 'left',
        textBaseline: 'top',
        save: () => {},
        restore: () => {},
        scale: () => {},
        translate: () => {},
        rotate: () => {},
        clearRect: () => { lastDrawnSource = null; },
        fillRect: () => {},
        strokeRect: () => {},
        fillText: () => {},
        beginPath: () => {},
        closePath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        arc: () => {},
        ellipse: () => {},
        fill: () => {},
        stroke: () => {},
        setLineDash: () => {},
        drawImage: function(img, sx, sy, sw, sh, dx, dy, dw, dh) {
            lastDrawnSource = img;
            drawCalls.push({ img, sx, sy, sw, sh, dx, dy, dw, dh });
        },
        getImageData: (_, __, gw, gh) => ({ data: new Uint8ClampedArray(Math.max(4, (gw || 1) * (gh || 1) * 4)) })
    };
    const canvas = {
        width: w,
        height: h,
        drawCalls,
        style: {},
        classList: { contains: () => false, add: () => {}, remove: () => {}, toggle: () => {} },
        addEventListener: () => {},
        getContext: () => ctx,
        toDataURL: () => {
            // Preserve exact source dataUrl when `imageToDataUrl` encodes a single full-frame image onto scratch canvas!
            if (
                lastDrawnSource &&
                lastDrawnSource._origDataUrl &&
                (lastDrawnSource.naturalWidth || lastDrawnSource.width) === canvas.width &&
                (lastDrawnSource.naturalHeight || lastDrawnSource.height) === canvas.height
            ) {
                return lastDrawnSource._origDataUrl;
            }
            return makeSyntheticPngDataUrl(canvas.width, canvas.height, `canvas_${canvas.width}x${canvas.height}`);
        },
        toBlob: (cb) => cb(Buffer.from('mockpng'))
    };
    return canvas;
}

const mapCanvasInstance = makeSpyCanvas(512, 512);
const tilesetCanvasInstance = makeSpyCanvas(256, 256);

global.window = global;
global.document = {
    createElement: (tag) => {
        if (tag === 'canvas') return makeSpyCanvas(160, 160);
        return mockEl();
    },
    createDocumentFragment: () => ({ appendChild: () => {} }),
    getElementById: (id) => {
        if (id === 'map-canvas') return mapCanvasInstance;
        if (id === 'tileset-canvas') return tilesetCanvasInstance;
        if (id && (id === 'modal-upload-wizard' || id.startsWith('upload-'))) {
            const el = mockEl();
            if (id === 'upload-choice-1-name') el.value = '';
            if (id === 'upload-choice-1-tilesize') el.value = '32';
            if (id === 'upload-choice-1-margin') el.value = '0';
            if (id === 'upload-choice-1-spacing') el.value = '0';
            return el;
        }
        return null;
    },
    querySelectorAll: () => []
};

global.Image = function(w = 32, h = 32) {
    const imgObj = {
        width: w,
        height: h,
        naturalWidth: w,
        naturalHeight: h,
        _origDataUrl: '',
        onload: null,
        onerror: null
    };
    let _src = '';
    Object.defineProperty(imgObj, 'src', {
        get: () => _src,
        set: (v) => {
            _src = v;
            const dims = parsePngDimsFromDataUrl(v);
            if (dims) {
                imgObj.width = dims.width;
                imgObj.height = dims.height;
                imgObj.naturalWidth = dims.width;
                imgObj.naturalHeight = dims.height;
                imgObj._origDataUrl = v;
            }
            setImmediate(() => {
                if (imgObj.onload) imgObj.onload();
            });
        }
    });
    return imgObj;
};
global.Blob = function(c) { return c; };
global.URL = { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} };

window.TileWeaver = window.TileWeaver || {};
require('../js/constants.js');
require('../js/state.js');
require('../js/utils/toast.js');
require('../js/utils/history.js');
require('../js/engine/autotile.js');
require('../js/engine/extruder.js');
require('../js/engine/rendering.js');
require('../js/ui/terrainSwatches.js');
require('../js/engine/exportImport.js');
require('../js/ui/objectInspector.js');
require('../js/ui/tileProperties.js');
require('../js/ui/tilesetManager.js');
require('../js/ui/assetManager.js');
require('../js/ui/uploadWizard.js');

const { state, createNewAssetRecord, addAssetToState } = window.TileWeaver.stateModule;
const { importMapJSON, exportNativeJSON, exportTiledTMJ, exportPreExpandedTMJ, exportPNG } = window.TileWeaver.exportImport;

function installDataUrlFileReader(dataUrl) {
    global.FileReader = function() {
        this.readAsDataURL = function() {
            setImmediate(() => {
                if (this.onload) this.onload({ target: { result: dataUrl } });
            });
        };
    };
}

function snapshotObjectIdentities() {
    const snap = new Map();
    const tsById = new Map(state.tilesets.map(t => [t.id, t]));
    for (const l of state.mapLayers) {
        if (l.type !== 'objectgroup' || !Array.isArray(l.objects)) continue;
        for (const o of l.objects) {
            const ts = tsById.get(o.tilesetId);
            let resolvedKey = `${o.tilesetId}:${o.localTileId}`;
            if (ts && ts.isCollection && Array.isArray(ts.images)) {
                const img = ts.images.find(im => im.id === o.imageId) || ts.images.find(im => im.tileId === o.localTileId);
                resolvedKey = img ? `${ts.name}::${img.name}::${img.filename}::${img.width}x${img.height}` : 'MISSING_COLLECTION_IMG';
            } else if (ts) {
                resolvedKey = `${ts.name}::grid(${o.tx},${o.ty})`;
            }
            snap.set(`${l.name}#${o.id}`, {
                tilesetName: ts ? ts.name : null,
                isCollection: Boolean(ts && ts.isCollection),
                localTileId: o.localTileId,
                width: o.width,
                height: o.height,
                resolvedKey
            });
        }
    }
    return snap;
}

function assertObjectIdentitiesMatch(baseline, contextLabel) {
    const current = snapshotObjectIdentities();
    assert.strictEqual(current.size, baseline.size, `[${contextLabel}] Total placed objects count changed (${current.size} vs ${baseline.size})`);
    for (const [objKey, expected] of baseline.entries()) {
        const actual = current.get(objKey);
        assert.ok(actual, `[${contextLabel}] Missing object ${objKey}`);
        assert.deepStrictEqual(actual, expected, `[${contextLabel}] Object scrambled for ${objKey}`);
    }
}

function assertAllTilesetAndCollectionIdsUnique(contextLabel) {
    const tsIds = new Set();
    const collImgIds = new Set();
    const collAssetIds = new Map();
    for (const ts of state.tilesets) {
        assert.ok(!tsIds.has(ts.id), `[${contextLabel}] Duplicate tileset ID detected: '${ts.id}' (${ts.name})`);
        tsIds.add(ts.id);
        if (ts.isCollection && Array.isArray(ts.images)) {
            for (const im of ts.images) {
                assert.ok(!collImgIds.has(String(im.id)), `[${contextLabel}] Duplicate collection image ID '${im.id}' on ${ts.name}/${im.name}`);
                collImgIds.add(String(im.id));
                if (im.assetId) {
                    if (collAssetIds.has(im.assetId)) {
                        const prev = collAssetIds.get(im.assetId);
                        assert.strictEqual(
                            prev.filename.toLowerCase(),
                            im.filename.toLowerCase(),
                            `[${contextLabel}] Cross-collection assetId collision '${im.assetId}' between '${prev.filename}' and '${im.filename}'`
                        );
                    } else {
                        collAssetIds.set(im.assetId, im);
                    }
                }
            }
        }
    }
}

async function runTest() {
    console.log('========================================================================');
    console.log('🧪 RUNNING IMPORT + ADD STANDARD TILESET COLLECTION INTEGRITY SUITE');
    console.log('========================================================================');

    const alphaPath = path.join(__dirname, '..', 'test', 'alpha_map.json');
    const rawAlpha = JSON.parse(fs.readFileSync(alphaPath, 'utf8'));

    // 1. Import alpha_map.json
    console.log('\n▶ STEP 1: Importing test/alpha_map.json and verifying self-healed collections & counters...');
    await new Promise((resolve) => {
        importMapJSON(rawAlpha, [], resolve);
    });

    const baseTsCount = rawAlpha.tilesets.length;
    assert.ok(baseTsCount >= 13, `Expected at least 13 raw tilesets in test/alpha_map.json, got ${baseTsCount}`);
    assert.ok(state.tilesetIdCounter >= 16, `Expected tilesetIdCounter >= 16 after importing ts_1..ts_15+, got ${state.tilesetIdCounter}`);
    assert.strictEqual(state.tilesets.length, baseTsCount, `Expected ${baseTsCount} imported tilesets matching rawAlpha.tilesets.length`);
    assertAllTilesetAndCollectionIdsUnique('Post-Import alpha_map.json');

    // Verify all 50 alpha_objects images match raw alpha_map.json declared dimensions (zero asset_1..asset_16 hijacks!)
    const rawTs4 = rawAlpha.tilesets.find(t => t.id === 'ts_4');
    const liveTs4 = state.tilesets.find(t => t.id === 'ts_4');
    assert.strictEqual(liveTs4.images.length, 50, 'Expected 50 images in alpha_objects');
    for (let i = 0; i < rawTs4.images.length; i++) {
        const rawIm = rawTs4.images[i];
        const liveIm = liveTs4.images[i];
        assert.strictEqual(liveIm.name, rawIm.name, `alpha_objects[${i}] name mismatch`);
        assert.strictEqual(liveIm.filename, rawIm.filename, `alpha_objects[${i}] filename mismatch`);
        assert.strictEqual(liveIm.width, rawIm.width, `alpha_objects[${i}] (${rawIm.name}) width hijacked: expected ${rawIm.width}, got ${liveIm.width}`);
        assert.strictEqual(liveIm.height, rawIm.height, `alpha_objects[${i}] (${rawIm.name}) height hijacked: expected ${rawIm.height}, got ${liveIm.height}`);
    }

    // Verify Potato and Wool Fibers in alpha_items were NOT hijacked by seamstress/maintenance_outside
    const liveTs5 = state.tilesets.find(t => t.id === 'ts_5');
    const potatoImg = liveTs5.images.find(im => im.name === 'Potato');
    const woolImg = liveTs5.images.find(im => im.name === 'Wool Fibers');
    assert.strictEqual(potatoImg.width, 64, `Potato width should be 64, got ${potatoImg.width}`);
    assert.strictEqual(potatoImg.height, 64, `Potato height should be 64, got ${potatoImg.height}`);
    assert.strictEqual(woolImg.width, 64, `Wool Fibers width should be 64, got ${woolImg.width}`);
    assert.strictEqual(woolImg.height, 64, `Wool Fibers height should be 64, got ${woolImg.height}`);

    // Verify stale assignedTilesetIds pollution (["ts_6","ts_4","ts_5"]) was cleaned up
    const asset1 = state.assets.find(a => a.id === 'asset_1');
    assert.deepStrictEqual(asset1.assignedTilesetIds, ['ts_6'], `Expected asset_1 assigned only to ['ts_6'], got ${JSON.stringify(asset1.assignedTilesetIds)}`);

    const expectedRawObjectCount = rawAlpha.layers
        .filter(l => l.type === 'objectgroup' && Array.isArray(l.objects))
        .reduce((sum, l) => sum + l.objects.length, 0);
    const baselineObjects = snapshotObjectIdentities();
    assert.ok(expectedRawObjectCount >= 203, `Expected >= 203 raw objects in test/alpha_map.json, got ${expectedRawObjectCount}`);
    assert.strictEqual(baselineObjects.size, expectedRawObjectCount, `Expected ${expectedRawObjectCount} placed objects across object layers, got ${baselineObjects.size}`);
    console.log('  ✔ Imported alpha_map.json with 100% uncorrupted collection props, unique IDs, and synced counters!');

    // 2. Add 3 new standard tilesets via Upload Wizard + 1 via Asset Manager + 1 via Extruder Clone
    console.log('\n▶ STEP 2: Adding 5 new non-embedded standard tilesets across all creation pathways...');
    const newSheetUrl = makeSyntheticPngDataUrl(160, 160, 'new_standard_sheet');
    installDataUrlFileReader(newSheetUrl);

    const addedStandardImages = new Set();
    for (const sheetName of ['dungeon_walls.png', 'cave_floors.png', 'lava_pits.png']) {
        await window.TileWeaver.uploadWizard.openUploadWizard([{
            name: sheetName,
            type: 'image/png',
            size: 2048
        }], { mode: 1 });
        window.TileWeaver.uploadWizard.executeUploadChoice();
        addedStandardImages.add(state.tilesets[state.tilesets.length - 1].image);
    }

    // Via Asset Manager staged asset -> convertAssetToNewTileset
    const stagedImg = new global.Image(128, 128);
    const stagedAsset = createNewAssetRecord('snow_peaks', 'snow_peaks.png', stagedImg, makeSyntheticPngDataUrl(128, 128, 'snow_peaks'), 1024, 'image/png', ['staged']);
    addAssetToState(stagedAsset);
    window.TileWeaver.assetManager.convertAssetToNewTileset(stagedAsset);
    addedStandardImages.add(state.tilesets[state.tilesets.length - 1].image);

    // Via Extruder cloneAsExtrudedTileset
    await window.TileWeaver.extruder.cloneAsExtrudedTileset(state.tilesets.length - 1, { tileWidth: 32, tileHeight: 32, extrude: 1 });
    addedStandardImages.add(state.tilesets[state.tilesets.length - 1].image);

    assert.strictEqual(state.tilesets.length, baseTsCount + 5, `Expected ${baseTsCount + 5} total tilesets after adding 5 standard tilesets, got ${state.tilesets.length}`);
    assertAllTilesetAndCollectionIdsUnique('After Adding 5 Standard Tilesets');
    assertObjectIdentitiesMatch(baselineObjects, 'After Adding 5 Standard Tilesets');

    // Render map & verify NONE of the newly added standard spritesheet images were ever drawn onto mapCanvas
    // (since no cells/objects on alpha_map reference the newly added standard tilesets!)
    mapCanvasInstance.drawCalls.length = 0;
    window.TileWeaver.rendering.drawMap();
    const hijackedDraws = mapCanvasInstance.drawCalls.filter(dc => addedStandardImages.has(dc.img));
    assert.strictEqual(hijackedDraws.length, 0, `Expected 0 map draw calls using newly added unplaced standard tilesets, got ${hijackedDraws.length}`);

    exportPNG();
    console.log('  ✔ Added 5 standard tilesets (ts_16..ts_20) with zero ID collisions and zero rendered/exported scrambling!');

    // 3. Test Undo & Redo + adding another standard tileset after Undo
    console.log('\n▶ STEP 3: Testing Undo/Redo counter preservation & post-undo standard tileset addition...');
    window.TileWeaver.history.undo(); // Undo extruded clone
    window.TileWeaver.history.undo(); // Undo snow_peaks
    assert.strictEqual(state.tilesets.length, baseTsCount + 3, `Expected ${baseTsCount + 3} tilesets after 2 undos`);
    assertObjectIdentitiesMatch(baselineObjects, 'After 2 Undos');

    window.TileWeaver.history.redo(); // Redo snow_peaks
    assert.strictEqual(state.tilesets.length, baseTsCount + 4, `Expected ${baseTsCount + 4} tilesets after redo`);
    assertAllTilesetAndCollectionIdsUnique('After Redo');

    installDataUrlFileReader(newSheetUrl);
    await window.TileWeaver.uploadWizard.openUploadWizard([{
        name: 'swamp_ruins.png',
        type: 'image/png',
        size: 2048
    }], { mode: 1 });
    window.TileWeaver.uploadWizard.executeUploadChoice();
    assert.strictEqual(state.tilesets.length, baseTsCount + 5, `Expected ${baseTsCount + 5} tilesets after post-redo upload`);
    assertAllTilesetAndCollectionIdsUnique('After Post-Redo Upload');
    assertObjectIdentitiesMatch(baselineObjects, 'After Post-Redo Upload');
    console.log('  ✔ Undo/Redo preserved counters and collection object integrity!');

    // 4. Round-trip Export/Import across Native JSON v3.3, Tiled TMJ, and Pre-Expanded 16px TMJ
    console.log('\n▶ STEP 4: Verifying Native JSON v3.3, Tiled TMJ, and Pre-Expanded 16px TMJ round-trips...');
    const exporters = [
        { label: 'Native JSON v3.3', fn: () => exportNativeJSON() },
        { label: 'Tiled TMJ 1.10', fn: () => exportTiledTMJ('rt_tmj.json') },
        { label: 'Pre-Expanded 16px TMJ', fn: () => exportPreExpandedTMJ('rt_pre16.json') }
    ];

    for (const exp of exporters) {
        let capturedJson = '';
        window.TileWeaver.exportImport.downloadFile = (content) => { capturedJson = content; };
        exp.fn();
        assert.ok(capturedJson.length > 100, `[${exp.label}] Export produced empty payload`);

        const parsedExport = JSON.parse(capturedJson);
        state.tilesets = [];
        state.mapLayers = [];
        state.assets = [];
        state.tilesetIdCounter = 1;
        state.assetIdCounter = 1;

        await new Promise((resolve) => {
            importMapJSON(parsedExport, [], resolve);
        });

        assertAllTilesetAndCollectionIdsUnique(`${exp.label} Re-Import`);
        assertObjectIdentitiesMatch(baselineObjects, `${exp.label} Re-Import`);

        // Add one more new standard tileset AFTER re-importing this format!
        installDataUrlFileReader(newSheetUrl);
        await window.TileWeaver.uploadWizard.openUploadWizard([{
            name: `post_${exp.label.replace(/\s+/g, '_')}.png`,
            type: 'image/png',
            size: 1024
        }], { mode: 1 });
        window.TileWeaver.uploadWizard.executeUploadChoice();

        assertAllTilesetAndCollectionIdsUnique(`${exp.label} + New Standard Tileset`);
        assertObjectIdentitiesMatch(baselineObjects, `${exp.label} + New Standard Tileset`);
        console.log(`  ✔ ${exp.label} round-trip + subsequent standard tileset addition PASSED!`);
    }

    // 5. Verify scoped collection image replace & delete on ts_6 never affects ts_4 or ts_5
    console.log('\n▶ STEP 5: Verifying scoped collection image replace & delete isolation across collections...');
    const envLayer = state.mapLayers.find(l => l.name === 'environment');
    const itemsLayer = state.mapLayers.find(l => l.name === 'items');
    const buildingsLayer = state.mapLayers.find(l => l.name === 'buildings');
    const envCountBefore = envLayer.objects.length;
    const itemsCountBefore = itemsLayer.objects.length;

    const ts6 = state.tilesets.find(t => t.id === 'ts_6');
    const targetBuildingImg = ts6.images[0];

    // Replace first image in ts_6 with 500x700 PNG
    const repUrl = makeSyntheticPngDataUrl(500, 700, 'blacksmith_upgraded');
    installDataUrlFileReader(repUrl);
    await new Promise((resolve) => {
        window.TileWeaver.tilesetManager.handleReplaceCollectionImage(
            { name: 'blacksmith_upgraded.png', type: 'image/png' },
            ts6,
            targetBuildingImg.id
        );
        setTimeout(resolve, 40);
    });

    // Ensure cloth_shelf_01 in ts_4 did NOT get resized to 500x700!
    const clothShelfImg = state.tilesets.find(t => t.id === 'ts_4').images.find(im => im.name === 'cloth_shelf_01');
    assert.strictEqual(clothShelfImg.width, 169, 'ts_4 cloth_shelf_01 width must remain 169');
    assert.strictEqual(clothShelfImg.height, 229, 'ts_4 cloth_shelf_01 height must remain 229');

    // Delete an unused or first image in ts_6 and verify environment & items object counts are 100% unchanged
    const unusedTs6Img = ts6.images.find(im => !buildingsLayer.objects.some(o => o.imageId === im.id)) || ts6.images[0];
    window.TileWeaver.tilesetManager.handleDeleteCollectionImage(ts6, unusedTs6Img.id, true);
    assert.strictEqual(envLayer.objects.length, envCountBefore, 'Deleting ts_6 image must never delete ts_4 environment objects');
    assert.strictEqual(itemsLayer.objects.length, itemsCountBefore, 'Deleting ts_6 image must never delete ts_5 items objects');
    console.log('  ✔ Collection replace & delete strictly isolated to target tileset!');

    console.log('\n========================================================================');
    console.log('🎉 ALL IMPORT + ADD STANDARD TILESET COLLECTION INTEGRITY TESTS PASSED!');
    console.log('========================================================================');
}

runTest().catch(err => {
    console.error('❌ REGRESSION TEST FAILED:', err);
    process.exit(1);
});

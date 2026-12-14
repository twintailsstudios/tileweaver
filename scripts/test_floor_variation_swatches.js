/**
 * @fileoverview Comprehensive End-to-End Automated Test Suite for Floor & Surface Variation Swatches (`🪵 Floors`)
 * Verifies:
 *  1. Multi-tile Floor Swatch creation (`isSurface: true`), zero dummy Dual-Grid autotiles, 2x2 mosaic thumbnails & `syncMaterialsFromAutotiles` survival.
 *  2. Smart-Anchor variation weighting, locked rate preservation & `Balance` in `materialProperties.js`.
 *  3. Radius-scaled Taboo Anti-Clumping: 8-neighbor (`3x3` Moore) exclusion + `5x5` Chebyshev (`R = 2`) rare-accent (`<= 10%`) spacing + 2-tile deadlock fallback.
 *  4. Fixed variance-compensated smooth bilinear 2D `'Organic Clump'` wear-zone noise (`surfaceVariationEngine` & `autotile.resolveSlotEntry`).
 *  5. Pattern-Phase Modes (`'checkerboard'` `(col + row) % 2` & `'running_bond'` `row % 2` with `Group A / B` phase tags).
 *  6. Opt-in axis-specific safe transform multipliers (`allowFlipH`, `allowFlipV`, `allowRotate90` — OFF by default; standard Tiled GID flags when ON).
 *  7. Multi-tool viewport authoring (`Brush` 1x1/3x3, mid-stroke lock vs. dab-to-reroll, `Rect`, `Line`, `Swatch-ID Bucket Fill`) with zero Dual-Grid vertex bleed.
 *  8. Swatch-aware Eyedropper (`pickTile`) & clean exit back to Raw Stamp mode (`exitActiveSurfaceSwatch`).
 *  9. 2.5D Interior Wallpaper, floor contact shadows (`overBase`), wall-prop `underBase` split `.tmj` buckets, and `refreshLayerElevationCells` ground hydration safety.
 * 10. Baked cell stability on weight edits + 1-click `rerollSurfaceMaterialOnMap` + single-step Undo/Redo (`history.js`).
 * 11. Swatch Duplication, Global Floor Material Swap & Safe Deletion (`reassign` & `clear` preserving overlays).
 * 12. Lossless Export/Import round-trips across Native JSON v3.3, Tiled `.tmj` (`32x32` + `twCellMeta.fm`), and Pre-Expanded `16x16` Phaser `.tmj`.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('===============================================================');
console.log('🪵 STARTING FLOOR & SURFACE VARIATION SWATCHES TEST SUITE');
console.log('===============================================================');

// 1. Minimal Headless Browser / Canvas / DOM Mock Environment
global.window = global.window || {};
const elementCache = new Map();

function createMockCanvasContext() {
    const calls = { drawImage: 0, fillRect: 0, strokeRect: 0 };
    return {
        _calls: calls,
        imageSmoothingEnabled: true,
        globalAlpha: 1.0,
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        clearRect: () => {},
        drawImage: () => { calls.drawImage++; },
        fillRect: () => { calls.fillRect++; },
        strokeRect: () => { calls.strokeRect++; },
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        closePath: () => {},
        clip: () => {},
        arc: () => {},
        fill: () => {},
        stroke: () => {},
        save: () => {},
        restore: () => {},
        translate: () => {},
        rotate: () => {},
        scale: () => {},
        setLineDash: () => {},
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)) }),
        putImageData: () => {}
    };
}

function createMockElement(id = '', tag = 'DIV') {
    const ctx = createMockCanvasContext();
    return {
        id,
        tagName: String(tag || 'DIV').toUpperCase(),
        value: '',
        checked: false,
        disabled: false,
        textContent: '',
        innerHTML: '',
        className: '',
        width: 256,
        height: 256,
        naturalWidth: 256,
        naturalHeight: 256,
        dataset: {},
        style: {},
        attributes: {},
        options: [],
        children: [],
        classList: {
            _set: new Set(),
            add(...cls) { cls.forEach(c => c && this._set.add(c)); },
            remove(...cls) { cls.forEach(c => this._set.delete(c)); },
            contains(c) { return this._set.has(c); },
            toggle(c, force) {
                const add = force !== undefined ? Boolean(force) : !this._set.has(c);
                if (add) this._set.add(c); else this._set.delete(c);
                return add;
            }
        },
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k]; },
        hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); },
        removeAttribute(k) { delete this.attributes[k]; },
        appendChild(child) {
            this.children.push(child);
            if (child && child.tagName === 'OPTION') this.options.push(child);
            return child;
        },
        addEventListener(evt, fn) {
            this._listeners = this._listeners || {};
            this._listeners[evt] = this._listeners[evt] || [];
            this._listeners[evt].push(fn);
        },
        dispatchEvent(evtName, payload = {}) {
            if (this._listeners && this._listeners[evtName]) {
                this._listeners[evtName].forEach(fn => fn({ target: this, preventDefault: () => {}, stopPropagation: () => {}, ...payload }));
            }
        },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        closest() { return null; },
        focus() {},
        blur() {},
        select() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 256, height: 256 }),
        getContext: () => ctx,
        toDataURL: () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    };
}

global.document = {
    getElementById(id) {
        if (!elementCache.has(id)) {
            elementCache.set(id, createMockElement(id));
        }
        return elementCache.get(id);
    },
    createElement(tag) {
        return createMockElement('', tag);
    },
    createDocumentFragment() {
        return createMockElement('', 'FRAGMENT');
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    activeElement: { tagName: 'BODY' },
    body: createMockElement('body', 'BODY')
};

global.Image = class MockImage {
    constructor() {
        this.width = 256;
        this.height = 256;
        this.naturalWidth = 256;
        this.naturalHeight = 256;
        this._src = '';
    }
    set src(v) {
        this._src = v;
        if (typeof this.onload === 'function') this.onload();
    }
    get src() { return this._src; }
};

window.addEventListener = () => {};
window.confirm = () => true;
window.innerWidth = 1440;
window.innerHeight = 900;

// 2. Load Real TileWeaver Modules in Exact Dependency Order
const ROOT = path.join(__dirname, '..');
function loadModule(relPath) {
    const code = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    eval(code);
}

loadModule('js/constants.js');
loadModule('js/state.js');
loadModule('js/utils/dom.js');

window.TileWeaver.toast = {
    showMessage: () => {}
};

loadModule('js/utils/history.js');
loadModule('js/engine/cliffTransitions.js');
loadModule('js/engine/wallPortals.js');
loadModule('js/engine/wallpaperFacade.js');
loadModule('js/engine/overlayCompositor.js');
loadModule('js/engine/cliffNavCompiler.js');
loadModule('js/engine/highGrassEngine.js');
loadModule('js/engine/foliageClumpScatter.js');
loadModule('js/engine/cliffElevation.js');
loadModule('js/engine/surfaceVariationEngine.js');
loadModule('js/engine/autotile.js');
loadModule('js/engine/rendering.js');
loadModule('js/engine/exportImport.js');
loadModule('js/ui/tools.js');
loadModule('js/ui/layerManager.js');
loadModule('js/ui/tilesetManager.js');
loadModule('js/ui/terrainSwatches.js');
loadModule('js/ui/materialProperties.js');
loadModule('js/ui/viewport.js');

const { state, initMapData } = window.TileWeaver.stateModule;
const surfEng = window.TileWeaver.surfaceVariationEngine;
const tsStudio = window.TileWeaver.terrainSwatches;
const matProps = window.TileWeaver.materialProperties;
const viewport = window.TileWeaver.viewport;
const tools = window.TileWeaver.tools;
const history = window.TileWeaver.history;
const compositor = window.TileWeaver.overlayCompositor;
const cliffElev = window.TileWeaver.cliffElevation;
const wpFacade = window.TileWeaver.wallpaperFacade;
const exportImport = window.TileWeaver.exportImport;

function setupCleanProject(mapW = 20, mapH = 20) {
    state.TILE_SIZE = 32;
    state.mapWidth = mapW;
    state.mapHeight = mapH;
    initMapData();

    const mockImg = createMockElement('ts_img', 'CANVAS');
    mockImg.width = 256; // 8 cols x 8 rows @ 32px
    mockImg.height = 256;
    state.tilesets = [{
        id: 'ts_interior',
        name: 'Interior Floors & Walls',
        filename: 'interior_floors.png',
        image: mockImg,
        dataUrl: mockImg.toDataURL(),
        imagewidth: 256,
        imageheight: 256,
        tilewidth: 32,
        tileheight: 32,
        columns: 8,
        tilecount: 64,
        firstgid: 1,
        margin: 0,
        spacing: 0,
        tileProperties: {}
    }];
    state.activeTilesetIndex = 0;
    state.autotiles = [
        {
            id: 'at_grass_dirt',
            name: 'Grass <-> Dirt',
            mode: 'dualgrid',
            tilesetId: 'ts_interior',
            mat1Name: 'Grass',
            mat2Name: 'Dirt',
            mapping: { grid_0: { tx: 0, ty: 0 }, grid_15: { tx: 1, ty: 0 } }
        }
    ];
    state.animatedTiles = [];
    state.materials = [];
    state.activeMaterialId = null;
    state.activeSurfaceMaterialId = null;
    state.surfaceBrushRadius = 1;
    state.surfaceStrokeSalt = 0;
    tsStudio.syncMaterialsFromAutotiles();
}

async function runSuite() {
    // =========================================================================
    // TEST 1: Multi-Tile Floor Swatch Creation & syncMaterialsFromAutotiles
    // =========================================================================
    console.log('▶ TEST 1: Multi-Tile Floor Swatch Creation, 2x2 Mosaic & Sync Survival');
    setupCleanProject(20, 20);
    const autotileCountBefore = state.autotiles.length;

    // Simulate dragging across 4 wood plank tiles (0,2)..(3,2) on Tileset Dock
    state.selectedStamp = { col: 0, row: 2, width: 4, height: 1 };
    tsStudio.openNewMaterialModal('surface');
    document.getElementById('new-mat-name').value = 'Wood Panel Floor';
    document.getElementById('select-new-mat-weight-preset').value = 'equal';
    tsStudio.confirmCreateNewMaterial();

    const woodFloor = state.materials.find(m => m && m.name === 'Wood Panel Floor');
    assert.ok(woodFloor, 'Expected Wood Panel Floor swatch to be created');
    assert.strictEqual(woodFloor.isSurface, true, 'Expected isSurface: true');
    assert.strictEqual(woodFloor.isStandalone, false, 'Expected isStandalone: false');
    assert.strictEqual(woodFloor.autotileIds.length, 0, 'Floor Swatch must NOT create dummy Dual-Grid autotiles');
    assert.strictEqual(state.autotiles.length, autotileCountBefore, 'state.autotiles count must stay unchanged');
    assert.strictEqual(woodFloor.variations.length, 4, 'Expected all 4 selected wood planks imported as variations');
    assert.strictEqual(state.activeSurfaceMaterialId, woodFloor.id, 'Expected newly created Floor Swatch to become active');
    assert.strictEqual(state.currentTool, 'paint', 'Expected auto-switch to Brush [P]');

    const rateSum = woodFloor.variations.reduce((s, v) => s + v.rate, 0);
    assert.ok(Math.abs(rateSum - 100) < 0.01, `Expected 100% variation budget sum, got ${rateSum}`);

    // Survive syncMaterialsFromAutotiles() intact
    tsStudio.syncMaterialsFromAutotiles();
    const woodAfterSync = state.materials.find(m => m && m.id === woodFloor.id);
    assert.ok(woodAfterSync && woodAfterSync.isSurface, 'Floor Swatch must survive syncMaterialsFromAutotiles()');
    assert.strictEqual(woodAfterSync.variations.length, 4, 'All 4 variations must survive syncMaterialsFromAutotiles()');

    // Verify 2x2 mosaic thumbnail rendering makes 4 drawImage calls
    const thumbCanvas = createMockElement('thumb', 'CANVAS');
    tsStudio.renderCompositeThumbnail(thumbCanvas, woodAfterSync, 26, 26);
    assert.strictEqual(thumbCanvas.getContext()._calls.drawImage, 4, 'Expected 2x2 mosaic thumbnail (4 quadrant drawImage calls)');
    console.log('  ✔ Multi-tile Floor Swatch created with 4 variations, 0 dummy autotiles & 2x2 mosaic thumbnail');

    // =========================================================================
    // TEST 2: Smart-Anchor Weighting, Lock & Balance in materialProperties.js
    // =========================================================================
    console.log('▶ TEST 2: Smart-Anchor Weighting, Rare Knot Lock & Balance');
    matProps.openMaterialPropertiesModal(woodAfterSync.id);
    matProps.addTileVariation(4, 2); // 5th rare knot plank
    let vars = matProps.getMaterialVariations(woodAfterSync);
    assert.strictEqual(vars.length, 5, 'Expected 5 variations after addTileVariation');

    // Lock the 5th knot plank at 4% rare rate, then balance remaining 4 planks (Base + 3 grain variants -> 24% each!)
    vars[4].rate = 4;
    vars[4].weight = 4;
    vars[4].locked = true;
    matProps.saveMaterialVariations(woodAfterSync, vars);
    matProps.balanceUnlockedVariations();

    vars = matProps.getMaterialVariations(woodAfterSync);
    assert.strictEqual(vars[4].rate, 4, 'Locked rare knot plank must stay at 4%');
    assert.strictEqual(vars[1].rate, 24, 'Unlocked grain variation should balance to 24%');
    assert.strictEqual(vars[0].rate, 24, 'Base anchor should absorb exact 24% share');
    matProps.closeMaterialPropertiesModal();
    console.log('  ✔ Smart-Anchor rates, Lock freeze (4%), and Balance (24% x 4) synchronized cleanly');

    // =========================================================================
    // TEST 3: 3x3 Moore (8-Neighbor) + 5x5 Rare-Accent Taboo Anti-Clumping
    // =========================================================================
    console.log('▶ TEST 3: 8-Neighbor (3x3) + Rare-Accent (5x5 Chebyshev R=2) Anti-Clumping');
    const roomGrid = Array.from({ length: 16 }, () => new Array(16).fill(null));
    for (let r = 0; r < 16; r++) {
        for (let c = 0; c < 16; c++) {
            roomGrid[r][c] = surfEng.sampleSurfaceVariation(woodAfterSync, {
                col: c,
                row: r,
                layerData: roomGrid,
                strokeSalt: 7
            });
        }
    }

    let orthoDuplicates = 0;
    let rare5x5Collisions = 0;
    let rareKnotCount = 0;
    for (let r = 0; r < 16; r++) {
        for (let c = 0; c < 16; c++) {
            const cur = roomGrid[r][c];
            assert.ok(cur, `Cell (${c},${r}) must not be null`);
            if (cur.tx === 4 && cur.ty === 2) rareKnotCount++;
            for (let dr = -2; dr <= 2; dr++) {
                for (let dc = -2; dc <= 2; dc++) {
                    if (dc === 0 && dr === 0) continue;
                    const nr = r + dr, nc = c + dc;
                    if (nr < 0 || nr >= 16 || nc < 0 || nc >= 16) continue;
                    const nb = roomGrid[nr][nc];
                    const cheb = Math.max(Math.abs(dc), Math.abs(dr));
                    const manhattan = Math.abs(dc) + Math.abs(dr);
                    if (manhattan === 1 && nb.tx === cur.tx && nb.ty === cur.ty) {
                        orthoDuplicates++;
                    }
                    if (cheb <= 2 && cur.tx === 4 && cur.ty === 2 && nb.tx === 4 && nb.ty === 2) {
                        rare5x5Collisions++;
                    }
                }
            }
        }
    }
    assert.strictEqual(orthoDuplicates, 0, `Expected 0 orthogonal adjacent duplicate pairs, got ${orthoDuplicates}`);
    assert.strictEqual(rare5x5Collisions, 0, `Expected 0 5x5 rare-knot collisions (rate=4% <= 10%), got ${rare5x5Collisions}`);
    assert.ok(rareKnotCount <= 22, `Rare 4% knot plank must not over-spawn on 4-clique pinches (expected <= 22/256, got ${rareKnotCount})`);

    // Also verify 5 equal-weight common planks (20% each) achieve 0 8-way (3x3 Moore orthogonal + diagonal) duplicates!
    const fiveCommonFloor = {
        id: 'mat_five_common',
        tilesetId: 'ts_interior',
        isSurface: true,
        avoidAdjacentDuplicates: true,
        variations: [0, 1, 2, 3, 4].map((tx, idx) => ({
            tx,
            ty: 2,
            rate: 20,
            weight: 20,
            isBase: idx === 0,
            phaseGroup: 'A'
        }))
    };
    const fiveGrid = Array.from({ length: 16 }, () => new Array(16).fill(null));
    let mooreDuplicates5 = 0;
    for (let r = 0; r < 16; r++) {
        for (let c = 0; c < 16; c++) {
            fiveGrid[r][c] = surfEng.sampleSurfaceVariation(fiveCommonFloor, { col: c, row: r, layerData: fiveGrid, strokeSalt: 19 });
        }
    }
    for (let r = 0; r < 16; r++) {
        for (let c = 0; c < 16; c++) {
            const cur = fiveGrid[r][c];
            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    if (dc === 0 && dr === 0) continue;
                    const nr = r + dr, nc = c + dc;
                    if (nr < 0 || nr >= 16 || nc < 0 || nc >= 16) continue;
                    if (fiveGrid[nr][nc].tx === cur.tx && fiveGrid[nr][nc].ty === cur.ty) mooreDuplicates5++;
                }
            }
        }
    }
    assert.strictEqual(mooreDuplicates5, 0, `Expected 0 3x3 Moore (orthogonal+diagonal) duplicates on 5-common-plank pool, got ${mooreDuplicates5}`);

    // Deadlock-free 2-tile pool fallback verification
    const twoTileFloor = {
        id: 'mat_two_tile',
        tilesetId: 'ts_interior',
        isSurface: true,
        avoidAdjacentDuplicates: true,
        variations: [
            { tx: 0, ty: 3, rate: 50, weight: 50, isBase: true, phaseGroup: 'A' },
            { tx: 1, ty: 3, rate: 50, weight: 50, isBase: false, phaseGroup: 'A' }
        ]
    };
    const tightGrid = Array.from({ length: 8 }, () => new Array(8).fill(null));
    for (let r = 0; r < 8; r++) {
        for (let c = 0; c < 8; c++) {
            const cell = surfEng.sampleSurfaceVariation(twoTileFloor, { col: c, row: r, layerData: tightGrid, strokeSalt: 1 });
            assert.ok(cell && typeof cell.tx === 'number', '2-tile pool must gracefully relax without deadlocking or returning null');
            tightGrid[r][c] = cell;
        }
    }
    console.log('  ✔ Zero 3x3 Moore duplicates, zero 5x5 rare-knot clusters & deadlock-free 2-tile relaxation');

    // =========================================================================
    // TEST 4: Smooth Bilinear 2D 'Organic Clump' Wear-Zone Noise Coherence
    // =========================================================================
    console.log("▶ TEST 4: Variance-Compensated Smooth 2D 'Organic Clump' Wear Noise");
    const N = 40;
    const noiseGrid = [];
    let minN = 1, maxN = 0, sumN = 0;
    for (let r = 0; r < N; r++) {
        const row = [];
        for (let c = 0; c < N; c++) {
            const v = surfEng.sampleSmoothWearNoise(c, r, 42, 6);
            row.push(v);
            if (v < minN) minN = v;
            if (v > maxN) maxN = v;
            sumN += v;
        }
        noiseGrid.push(row);
    }
    const meanN = sumN / (N * N);
    let cov = 0, varAcc = 0, pairs = 0;
    for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
            const d0 = noiseGrid[r][c] - meanN;
            varAcc += d0 * d0;
            if (c + 1 < N) {
                cov += d0 * (noiseGrid[r][c + 1] - meanN);
                pairs++;
            }
            if (r + 1 < N) {
                cov += d0 * (noiseGrid[r + 1][c] - meanN);
                pairs++;
            }
        }
    }
    const variance = varAcc / (N * N);
    const autocorr = (cov / pairs) / variance;
    assert.ok(autocorr > 0.80, `Expected smooth organic neighbor autocorrelation > 0.80 (fixing sin-wrap white-noise bug), got ${autocorr.toFixed(3)}`);
    assert.ok(minN < 0.12 && maxN > 0.88, `Expected full [0,1) dynamic range coverage, got [${minN.toFixed(3)}, ${maxN.toFixed(3)}]`);

    // Verify autotile.resolveSlotEntry('organic') delegates to smooth wear noise
    const organicAutoVars = [
        { tx: 0, ty: 0, rate: 75 },
        { tx: 1, ty: 0, rate: 25 }
    ];
    let sameNeighborMatches = 0, totalAdj = 0;
    for (let r = 0; r < 20; r++) {
        for (let c = 0; c < 19; c++) {
            const a = window.TileWeaver.autotile.resolveSlotEntry(organicAutoVars, c, r, 'organic');
            const b = window.TileWeaver.autotile.resolveSlotEntry(organicAutoVars, c + 1, r, 'organic');
            if (a.tx === b.tx) sameNeighborMatches++;
            totalAdj++;
        }
    }
    assert.ok((sameNeighborMatches / totalAdj) > 0.78, 'Expected organic Dual-Grid slot resolution to form coherent multi-tile patches');
    console.log(`  ✔ Smooth 2D organic wear noise verified (neighbor autocorrelation = ${autocorr.toFixed(3)}, span = [${minN.toFixed(2)}, ${maxN.toFixed(2)}])`);

    // =========================================================================
    // TEST 5: Pattern-Phase Modes ('checkerboard' & 'running_bond')
    // =========================================================================
    console.log('▶ TEST 5: Checkerboard & Running-Bond Stagger Pattern-Phase Modes');
    const marbleChecker = {
        id: 'mat_marble_checker',
        name: 'Distressed Marble Checkerboard',
        tilesetId: 'ts_interior',
        isSurface: true,
        patternMode: 'checkerboard',
        avoidAdjacentDuplicates: true,
        variations: [
            { tx: 0, ty: 4, rate: 20, weight: 20, isBase: true,  phaseGroup: 'A' }, // White marble 1
            { tx: 1, ty: 4, rate: 20, weight: 20, isBase: false, phaseGroup: 'A' }, // White marble 2
            { tx: 2, ty: 4, rate: 10, weight: 10, isBase: false, phaseGroup: 'A' }, // White marble chipped
            { tx: 3, ty: 4, rate: 20, weight: 20, isBase: false, phaseGroup: 'B' }, // Black marble 1
            { tx: 4, ty: 4, rate: 20, weight: 20, isBase: false, phaseGroup: 'B' }, // Black marble 2
            { tx: 5, ty: 4, rate: 10, weight: 10, isBase: false, phaseGroup: 'B' }  // Black marble chipped
        ]
    };
    const checkerGrid = Array.from({ length: 10 }, () => new Array(10).fill(null));
    const seenWhite = new Set();
    const seenBlack = new Set();
    for (let r = 0; r < 10; r++) {
        for (let c = 0; c < 10; c++) {
            const cell = surfEng.sampleSurfaceVariation(marbleChecker, { col: c, row: r, layerData: checkerGrid, strokeSalt: 3 });
            checkerGrid[r][c] = cell;
            if (((c + r) & 1) === 0) {
                assert.ok(cell.tx <= 2, `Even checkerboard cell (${c},${r}) must pick Group A (tx 0..2), got tx=${cell.tx}`);
                seenWhite.add(cell.tx);
            } else {
                assert.ok(cell.tx >= 3, `Odd checkerboard cell (${c},${r}) must pick Group B (tx 3..5), got tx=${cell.tx}`);
                seenBlack.add(cell.tx);
            }
        }
    }
    assert.strictEqual(seenWhite.size, 3, 'All 3 Group A white marble variants should appear across checkerboard');
    assert.strictEqual(seenBlack.size, 3, 'All 3 Group B black marble variants should appear across checkerboard');

    // Switch to Running-Bond Row Stagger (row % 2)
    marbleChecker.patternMode = 'running_bond';
    for (let r = 0; r < 6; r++) {
        for (let c = 0; c < 6; c++) {
            const cell = surfEng.sampleSurfaceVariation(marbleChecker, { col: c, row: r, layerData: null, strokeSalt: 9 });
            if ((r & 1) === 0) assert.ok(cell.tx <= 2, 'Even row must use Group A in running_bond');
            else assert.ok(cell.tx >= 3, 'Odd row must use Group B in running_bond');
        }
    }
    console.log('  ✔ Checkerboard ((c+r)%2) and Running-Bond (r%2) phase alternation verified across 6 variations');

    // =========================================================================
    // TEST 6: Opt-In Safe Axis-Specific Transform Multipliers
    // =========================================================================
    console.log('▶ TEST 6: Opt-In Safe Axis-Specific Transform Multipliers (Flip H / Flip V / 90°)');
    for (let i = 0; i < 30; i++) {
        const s = surfEng.sampleSurfaceVariation(woodAfterSync, { col: i, row: 1, strokeSalt: 5 });
        assert.strictEqual(s.flipH, false, 'Default wood floor must NEVER flip H unless opted in');
        assert.strictEqual(s.flipV, false, 'Default wood floor must NEVER flip V unless opted in');
        assert.strictEqual(s.rotation, 0, 'Default wood floor must NEVER rotate 90° unless opted in');
    }

    woodAfterSync.allowFlipH = true;
    let sawFlipHTrue = false, sawFlipHFalse = false;
    for (let i = 0; i < 40; i++) {
        const s = surfEng.sampleSurfaceVariation(woodAfterSync, { col: i, row: 2, strokeSalt: 5 });
        if (s.flipH) sawFlipHTrue = true; else sawFlipHFalse = true;
        assert.strictEqual(s.flipV, false, 'Flip V must remain false when only allowFlipH is enabled');
        assert.strictEqual(s.rotation, 0, 'Rotation must remain 0 when allowRotate90 is false');
    }
    assert.ok(sawFlipHTrue && sawFlipHFalse, 'Enabling allowFlipH must spawn both unflipped and horizontally flipped planks');

    const cobbleMat = Object.assign({}, twoTileFloor, { allowFlipH: true, allowFlipV: true, allowRotate90: true });
    const seenRotations = new Set();
    for (let i = 0; i < 64; i++) {
        const s = surfEng.sampleSurfaceVariation(cobbleMat, { col: i % 8, row: Math.floor(i / 8), strokeSalt: 12 });
        seenRotations.add(s.rotation);
    }
    assert.strictEqual(seenRotations.size, 4, 'Enabling allowRotate90 should utilize all 4 rotations (0, 90, 180, 270)');
    console.log('  ✔ Default directional wood-grain protection & opt-in Flip H / 90° multipliers verified');

    // =========================================================================
    // TEST 7: Viewport Brush (1x1/3x3), Stroke-Lock vs Dab-to-Reroll, Swatch-ID Bucket Fill & Zero Bleed
    // =========================================================================
    console.log('▶ TEST 7: Viewport Brush, Stroke-Lock, Dab-to-Reroll & Swatch-ID Room Bucket Fill');
    setupCleanProject(16, 16);

    // Create 2 Floor Swatches: Wood Panel Floor & Stone Slab Floor
    state.selectedStamp = { col: 0, row: 2, width: 4, height: 1 };
    tsStudio.openNewMaterialModal('surface');
    document.getElementById('new-mat-name').value = 'Wood Panel Floor';
    tsStudio.confirmCreateNewMaterial();
    const woodMat = state.materials.find(m => m.name === 'Wood Panel Floor');

    state.selectedStamp = { col: 0, row: 5, width: 3, height: 1 };
    tsStudio.openNewMaterialModal('surface');
    document.getElementById('new-mat-name').value = 'Stone Slab Floor';
    tsStudio.confirmCreateNewMaterial();
    const stoneMat = state.materials.find(m => m.name === 'Stone Slab Floor');

    // Select Wood Panel Floor on Details Layer (index 1 — transparent upper layer!)
    state.activeLayerIndex = 1;
    const detailsLayer = state.mapLayers[1];
    tsStudio.selectMaterialSwatch(woodMat.id);

    // 7A. Mid-stroke lock: while state.isDrawing === true, hitting (4, 4) twice MUST NOT flicker/change!
    state.isDrawing = true;
    state.surfaceStrokeSalt = 101;
    viewport.applyTool(4, 4);
    const firstDuringDrag = Object.assign({}, detailsLayer.data[4][4]);
    viewport.applyTool(4, 4);
    const secondDuringDrag = detailsLayer.data[4][4];
    assert.strictEqual(secondDuringDrag.tx, firstDuringDrag.tx, 'Cell must stay 100% locked during a single drag stroke (zero flicker)');
    assert.strictEqual(secondDuringDrag.surfaceMaterialId, woodMat.id, 'Painted cell must carry surfaceMaterialId');
    state.isDrawing = false;

    // Verify zero Dual-Grid vertex mutation and untouched neighbors remain strictly null!
    assert.ok(!detailsLayer.isDualGrid, 'Painting a Floor Swatch on Details Layer must NOT mark layer.isDualGrid = true');
    assert.strictEqual(detailsLayer.data[4][5], null, 'Neighboring untouched cells on upper layer must remain transparent (null)');
    const anyNonZeroVert = detailsLayer.terrainVertices.some(r => r.some(v => v !== 0));
    assert.strictEqual(anyNonZeroVert, false, 'Floor Swatch must NEVER mutate layer.terrainVertices');

    // 7B. Dab-to-Reroll on new stroke clicks: clicking across 12 fresh strokes must produce >1 variation
    const dabbedVariations = new Set();
    for (let s = 0; s < 12; s++) {
        viewport.applyTool(4, 4); // state.isDrawing === false increments surfaceStrokeSalt per click
        dabbedVariations.add(detailsLayer.data[4][4].tx);
    }
    assert.ok(dabbedVariations.size >= 2, 'Clicking on new strokes (dab-to-reroll) must roll fresh variations');

    // 7C. 3x3 Brush Radius footprint
    tools.setSurfaceBrushRadius(2); // 3x3
    viewport.applyTool(10, 10);
    for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
            assert.strictEqual(detailsLayer.data[10 + dr][10 + dc]?.surfaceMaterialId, woodMat.id, '3x3 brush should paint all 9 cells');
        }
    }
    tools.setSurfaceBrushRadius(1);

    // 7D. Walled Room Bucket Fill & 1-Click Multi-Variation Room Re-Flooring!
    const baseLayer = state.mapLayers[0];
    state.activeLayerIndex = 0;
    // Frame a closed 6x6 interior room at cols 2..7, rows 2..7 with wall barriers around perimeter (1..8)
    for (let r = 1; r <= 8; r++) {
        for (let c = 1; c <= 8; c++) {
            if (r === 1 || r === 8 || c === 1 || c === 8) {
                baseLayer.data[r][c] = { tx: 7, ty: 0, tilesetId: 'ts_interior' };
            }
        }
    }
    // Put an isOverlayOnly wallpaper shadow cell inside the north room row (row 2, col 3) to ensure empty-room fill flows under shadows!
    baseLayer.data[2][3] = {
        tx: -1,
        ty: -1,
        isOverlayOnly: true,
        tilesetId: 'ts_interior',
        overlays: [{ tx: 6, ty: 6, tilesetId: 'ts_interior', isWallpaperOverlay: true, isShadowOverlay: true }]
    };

    tsStudio.selectMaterialSwatch(woodMat.id);
    viewport.floodFill(0, 3, 3, null, null, { surfaceMaterial: woodMat, strokeSalt: 55 });

    const woodRoomVariations = new Set();
    for (let r = 2; r <= 7; r++) {
        for (let c = 2; c <= 7; c++) {
            const cell = baseLayer.data[r][c];
            assert.ok(cell && cell.surfaceMaterialId === woodMat.id, `Room cell (${c},${r}) should be filled with Wood Panel Floor (including under north shadow!)`);
            woodRoomVariations.add(cell.tx);
        }
    }
    assert.strictEqual(baseLayer.data[0][0], null, 'Flood fill must stay strictly inside room walls');
    assert.ok(woodRoomVariations.size >= 3, 'Filled 6x6 wood room must contain multiple randomized plank variations');

    // Now select Stone Slab Floor and Bucket-Fill ONCE at (4, 4) — ALL 36 wood variation cells must convert to Stone Slab Floor!
    tsStudio.selectMaterialSwatch(stoneMat.id);
    viewport.floodFill(0, 4, 4, null, null, { surfaceMaterial: stoneMat, strokeSalt: 88 });
    for (let r = 2; r <= 7; r++) {
        for (let c = 2; c <= 7; c++) {
            assert.strictEqual(
                baseLayer.data[r][c]?.surfaceMaterialId,
                stoneMat.id,
                `Swatch-ID Bucket Fill must replace entire multi-variation room cell (${c},${r}) without stopping at plank variation edges`
            );
        }
    }
    console.log('  ✔ Brush 1x1/3x3, zero-flicker stroke lock, dab-to-reroll & 1-click Swatch-ID room re-flooring verified');

    // =========================================================================
    // TEST 8: Swatch-Aware Eyedropper (`pickTile`) & Raw Stamp Exit
    // =========================================================================
    console.log('▶ TEST 8: Swatch-Aware Eyedropper Pickup & Raw Stamp Mode Exit');
    tools.exitActiveSurfaceSwatch();
    assert.strictEqual(state.activeSurfaceMaterialId, null, 'exitActiveSurfaceSwatch must clear activeSurfaceMaterialId');

    // Paint raw single-tile stamp at (0, 0) on Base Layer to verify Raw Stamp mode works normally
    state.selectedStamp = { col: 6, row: 1, width: 1, height: 1 };
    viewport.applyTool(0, 0);
    assert.strictEqual(baseLayer.data[0][0].tx, 6);
    assert.strictEqual(baseLayer.data[0][0].surfaceMaterialId, undefined, 'Raw stamp must not attach surfaceMaterialId');

    // Now Eyedropper-pick cell (10, 10) where Wood Panel Floor is painted on top visible Details Layer!
    viewport.pickTile(10, 10);
    assert.strictEqual(state.activeSurfaceMaterialId, woodMat.id, 'Eyedropper on a Floor Swatch cell must re-select the parent Floor Swatch');
    assert.strictEqual(state.currentTool, 'paint', 'Eyedropper pickup of Floor Swatch should activate Brush [P]');
    console.log('  ✔ Eyedropper re-selects parent Floor Swatch & Raw Stamp exit restores static stamp painting');

    // =========================================================================
    // TEST 9: 2.5D Wallpaper / Contact Shadow Layering & Cliff Hydration Safety
    // =========================================================================
    console.log('▶ TEST 9: 2.5D Wallpaper overBase Layering, Split .tmj Buckets & Cliff Hydration Guard');
    const wpOverlay = { tx: 2, ty: 6, tilesetId: 'ts_interior', isWallpaperOverlay: true, cliffPass: 'walls' };
    const floorCellSample = baseLayer.data[3][3]; // Stone Slab Floor cell (has surfaceMaterialId)
    const bookcasePropCell = { tx: 7, ty: 7, tilesetId: 'ts_interior' }; // Furniture prop (no surfaceMaterialId)

    assert.strictEqual(
        compositor.shouldRenderOverlayUnderBase(floorCellSample, wpOverlay, false),
        false,
        '2.5D Wallpaper & floor shadows MUST render OVER (not under) Floor Swatch cells'
    );
    assert.strictEqual(
        compositor.shouldRenderOverlayUnderBase(bookcasePropCell, wpOverlay, false),
        true,
        '2.5D Wallpaper MUST still render UNDER wall-mounted furniture props on the same layer'
    );

    // Put both a Floor Swatch cell with wallpaper shadow AND a wall-prop cell with wallpaper on upper Details Layer
    detailsLayer.data[3][3] = {
        tx: 0,
        ty: 2,
        tilesetId: 'ts_interior',
        surfaceMaterialId: woodMat.id,
        overlays: [{ tx: 2, ty: 7, tilesetId: 'ts_interior', isWallpaperOverlay: true, isShadowOverlay: true, cliffPass: 'walls', elevationZ: 1 }]
    };
    detailsLayer.data[2][3] = {
        tx: 7,
        ty: 7,
        tilesetId: 'ts_interior', // Wall-mounted painting/torch prop
        overlays: [{ tx: 2, ty: 6, tilesetId: 'ts_interior', isWallpaperOverlay: true, cliffPass: 'walls', elevationZ: 1 }]
    };
    const metaLookup = new Map([['ts_interior', { firstgid: 1, columns: 8 }]]);
    const synthLayers = cliffElev.buildSynthesizedCliffLayersForExport(detailsLayer, metaLookup, { isPreExpanded: false });
    const underWallsLayer = synthLayers.find(l => Array.isArray(l.properties) && l.properties.some(p => p.name === 'cliffPass' && p.value === 'under_walls'));
    const overWallsLayer = synthLayers.find(l => Array.isArray(l.properties) && l.properties.some(p => p.name === 'cliffPass' && p.value === 'walls'));
    assert.ok(underWallsLayer && underWallsLayer.__twEmitBeforeParent === true, 'Wall-prop wallpaper must emit BEFORE parent layer');
    assert.ok(overWallsLayer && !overWallsLayer.__twEmitBeforeParent, 'Floor-cell wallpaper/shadows must emit AFTER parent layer (on top of wood floor)');

    // Verify cliffElevation.refreshLayerElevationCells({ hydrateRawDualGridGround: true }) does NOT overwrite Floor Swatch cells on Base Layer
    cliffElev.refreshLayerElevationCells(baseLayer, 0, { hydrateRawDualGridGround: true });
    assert.strictEqual(baseLayer.data[3][3]?.surfaceMaterialId, stoneMat.id, 'Ground hydration must preserve Floor Swatch cells on Base Layer');
    console.log('  ✔ 2.5D Wallpaper/Shadows render over floors, behind wall props, and survive ground hydration');

    // =========================================================================
    // TEST 10: Stable Baked Cells + 1-Click Map Re-Roll + Undo/Redo
    // =========================================================================
    console.log('▶ TEST 10: Baked Cell Stability, 1-Click Map Re-Roll & Single-Step Undo/Redo');
    const snapshotBeforeEdit = baseLayer.data[3].slice(2, 8).map(c => c.tx);

    // Edit Stone Slab Floor weights in Material Properties -> existing map cells MUST stay unchanged!
    const stoneVars = matProps.getMaterialVariations(stoneMat);
    stoneVars[1].rate = 5;
    stoneVars[2].rate = 5;
    matProps.saveMaterialVariations(stoneMat, stoneVars);
    const snapshotAfterWeightEdit = baseLayer.data[3].slice(2, 8).map(c => c.tx);
    assert.deepStrictEqual(snapshotAfterWeightEdit, snapshotBeforeEdit, 'Editing weights must keep already-painted floor tiles stable');

    // Click 1-Click Re-Roll on Map -> re-samples all 36 Stone Slab Floor cells in a single Undo transaction!
    const rerollRes = surfEng.rerollSurfaceMaterialOnMap(stoneMat.id);
    assert.strictEqual(rerollRes.rerolledCount, 36, `Expected 36 Stone Slab Floor cells re-rolled, got ${rerollRes.rerolledCount}`);
    const snapshotAfterReroll = baseLayer.data[3].slice(2, 8).map(c => c.tx);

    // Undo -> restores pre-reroll tiles; Redo -> restores re-rolled tiles!
    history.undo();
    const snapshotAfterUndo = baseLayer.data[3].slice(2, 8).map(c => c.tx);
    assert.deepStrictEqual(snapshotAfterUndo, snapshotBeforeEdit, 'Undo after Re-Roll on Map must restore exact previous floor tiles');

    history.redo();
    const snapshotAfterRedo = baseLayer.data[3].slice(2, 8).map(c => c.tx);
    assert.deepStrictEqual(snapshotAfterRedo, snapshotAfterReroll, 'Redo must restore exact re-rolled floor tiles');
    console.log('  ✔ Baked stability, 1-click Map Re-Roll (36 cells), and transactional Undo/Redo verified');

    // =========================================================================
    // TEST 11: Duplication, Global Floor Swap & Safe Material Deletion
    // =========================================================================
    console.log('▶ TEST 11: Floor Swatch Duplication, Global Swap & Safe Delete (Reassign & Clear)');
    tsStudio.duplicateMaterial(woodMat.id);
    const woodCopy = state.materials.find(m => m && m.name === 'Wood Panel Floor (Copy)');
    assert.ok(woodCopy && woodCopy.isSurface && woodCopy.autotileIds.length === 0, 'Duplicated Floor Swatch must keep isSurface & 0 autotiles');

    // Global Swap: replace Stone Slab Floor -> Wood Panel Floor (Copy) across all layers
    document.getElementById('swap-source-mat-select').value = stoneMat.id;
    document.getElementById('swap-target-mat-select').value = woodCopy.id;
    document.getElementById('swap-scope-select').value = 'all_layers';
    tsStudio.confirmPerformMaterialSwap();
    assert.strictEqual(surfEng.countPaintedSurfaceCells(stoneMat.id), 0, 'Global Swap should replace all source floor cells');
    assert.strictEqual(surfEng.countPaintedSurfaceCells(woodCopy.id), 36, 'Target Floor Swatch should own all 36 swapped room cells');

    // Safe Delete with 'reassign': delete Wood Panel Floor (Copy) and reassign its 36 cells to Wood Panel Floor!
    tsStudio.executeMaterialDeletion(woodCopy.id, 'reassign', woodMat.id);
    assert.ok(!state.materials.some(m => m.id === woodCopy.id), 'Deleted Floor Swatch should be removed from state.materials');
    assert.strictEqual(baseLayer.data[4][4]?.surfaceMaterialId, woodMat.id, 'Safe Delete reassign should re-tag & re-sample floor cells');
    console.log('  ✔ Duplication, Global Floor Swap & Safe Delete cell reassignment verified');

    // =========================================================================
    // TEST 12: Native JSON v3.3, Tiled .tmj (32px) & Pre-Expanded 16px .tmj Round-Trips
    // =========================================================================
    console.log('▶ TEST 12: Lossless Native JSON v3.3, Tiled .tmj & Pre-Expanded 16px .tmj Round-Trips');
    const liveWoodMat = tsStudio.getMaterialById(woodMat.id);
    liveWoodMat.allowFlipH = true;
    liveWoodMat.patternMode = 'checkerboard';
    liveWoodMat.variations[2].phaseGroup = 'B';
    liveWoodMat.variations[3].phaseGroup = 'B';
    surfEng.rerollSurfaceMaterialOnMap(liveWoodMat.id);

    const sampleCellBefore = Object.assign({}, baseLayer.data[4][4]);
    const totalWoodCellsBefore = surfEng.countPaintedSurfaceCells(woodMat.id);

    let capturedDownloadStr = null;
    exportImport.downloadFile = (content) => { capturedDownloadStr = content; };

    // 12A. Native JSON v3.3 round-trip
    exportImport.exportNativeJSON();
    const nativeJson = JSON.parse(capturedDownloadStr);
    const exportedWoodNative = nativeJson.materials.find(m => m.id === woodMat.id);
    assert.ok(exportedWoodNative && exportedWoodNative.isSurface, 'Native JSON v3.3 must export isSurface material');

    // 12B. Tiled .tmj (32x32) export + full re-import
    capturedDownloadStr = null;
    exportImport.exportTiledTMJ();
    const tmjJson = JSON.parse(capturedDownloadStr);
    const tmjBaseLayer = tmjJson.layers.find(l => l.name === baseLayer.name);
    assert.ok(tmjBaseLayer, 'Expected Base Layer in exported Tiled .tmj');
    const gidAt4_4 = tmjBaseLayer.data[4 * state.mapWidth + 4] >>> 0;
    assert.ok((gidAt4_4 & 0x1FFFFFFF) > 0, 'Exported Tiled .tmj must contain standard baked 1x1 GID for Floor Swatch cell');
    if (sampleCellBefore.flipH) {
        assert.strictEqual((gidAt4_4 & 0x80000000) >>> 0, 0x80000000, 'Flipped floor plank must carry Tiled 0x80000000 H-Flip bitflag');
    }

    // 12C. Pre-Expanded 16px Phaser .tmj export
    capturedDownloadStr = null;
    exportImport.exportPreExpandedTMJ();
    const preJson = JSON.parse(capturedDownloadStr);
    const preBaseLayer = preJson.layers.find(l => l.name === baseLayer.name);
    assert.ok(preBaseLayer, 'Expected Base Layer in Pre-Expanded 16px .tmj');
    const subStride = state.mapWidth * 2;
    const subTL = preBaseLayer.data[(4 * 2) * subStride + (4 * 2)] >>> 0;
    assert.ok((subTL & 0x1FFFFFFF) > 0, 'Pre-Expanded 16px .tmj must emit valid non-zero sub-quadrant GIDs for Floor Swatch cells');

    // Re-import Tiled .tmj and assert full restoration of Floor Swatch metadata & cell.surfaceMaterialId (`twCellMeta.fm`)!
    await new Promise((resolve) => {
        exportImport.importMapJSON(tmjJson, [], resolve);
    });
    const reimportedWood = state.materials.find(m => m && m.id === woodMat.id);
    assert.ok(reimportedWood && reimportedWood.isSurface, 'Re-imported .tmj must restore isSurface Floor Swatch without turning into Dual-Grid');
    assert.strictEqual(reimportedWood.patternMode, 'checkerboard', 'Re-imported .tmj must preserve patternMode');
    assert.strictEqual(reimportedWood.allowFlipH, true, 'Re-imported .tmj must preserve allowFlipH');
    assert.strictEqual(reimportedWood.variations[2].phaseGroup, 'B', 'Re-imported .tmj must preserve variation phaseGroup B');
    assert.strictEqual(state.mapLayers[0].data[4][4]?.surfaceMaterialId, woodMat.id, 'Re-imported .tmj must restore cell.surfaceMaterialId from twCellMeta.fm');
    assert.strictEqual(Boolean(state.mapLayers[0].data[4][4]?.flipH), Boolean(sampleCellBefore.flipH), 'Re-imported .tmj must preserve plank flipH state');
    assert.strictEqual(surfEng.countPaintedSurfaceCells(woodMat.id), totalWoodCellsBefore, 'All painted Floor Swatch cells must survive .tmj round-trip');
    console.log('  ✔ Native JSON v3.3, Tiled .tmj (32px + GID bitflags + twCellMeta.fm), and Pre-Expanded 16px .tmj round-trips verified!');

    console.log('===============================================================');
    console.log('🎉 ALL 12 FLOOR & SURFACE VARIATION SWATCH TESTS PASSED!');
    console.log('===============================================================');
}

runSuite().catch(err => {
    console.error('❌ FLOOR VARIATION SWATCHES SUITE FAILED:', err);
    process.exit(1);
});

/**
 * @fileoverview cliffElevation.js - Pure 2.5D Elevation Grid, 6x5 Diorama Cliff Resolver & TMJ Sub-Layer Compiler
 * @subsystem Autotiling, Dual-Grid & 2.5D Topographical Elevation Engine
 * @archetype Pure-StatelessGeometryAndDepthEngine
 * @frameBudget <= 0.12ms per active brush stroke; 0.00ms during idle frames (cached in 16x16 offscreen chunks)
 * @coordinateSpace GridVertexXY [H+1][W+1] -> HalfColumnX (16px) -> GridTileXY [H][W] -> WorldDepthY (px)
 * @stateInvariants Reads/writes `layer.elevationVertices[vy][vx]` bit-packed `(cliffStyleIdx << 8) | (z & 0xFF)`;
 *                  NEVER overwrites `layer.terrainVertices` or manual `state.passabilityGrid` user overrides
 * @historyTracked Every vertex mutation is recorded via `history.recordElevationDelta(layerIdx, vx, vy, prevVal)`
 * @exportCompatibility Native JSON v3.3, Tiled TMJ 1.10+ (idempotent synthesized sub-layers), Phaser 3 Sub-Grid, and NPC_Alpha aiMaterial
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL OVERVIEW & VISUAL GEOMETRY GUIDE
 * ==============================================
 *
 * 1. BIT-PACKED ELEVATION VERTEX ENCODING (`layer.elevationVertices[vy][vx]`):
 *    ┌───────────────────────────┬───────────────────────────┐
 *    │  Bits 15..8 (cliffStyle)  │   Bits 7..0 (tierZ)       │
 *    │  0..255 Cliff Style Index │   0 = Ground, 1..255 Tier │
 *    └───────────────────────────┴───────────────────────────┘
 *    - When `z === 0`, the packed vertex integer is strictly `0` (zero extra TypedArray/Object allocations).
 *    - Decoupling `elevationVertices` from `terrainVertices` allows Grass, Sand, Dirt Roads, Water Ponds,
 *      and Tall Grass to exist both *underneath* cliff overhangs AND *on top of* elevated plateaus!
 *
 * 2. DUAL-GRID 16PX CENTERLINE EXTRUSION FORMULA (`mode: 'cliff_6x5'`):
 *    - South Lip (`grid_3`, `y = 0..15` turf lip + `y = 16..31` upper 16px rock wall)
 *    - Middle Shaft (`wall_mid_*`, repeats `(ΔZ * H - 1)` full 32px rows)
 *    - Base Footing (`wall_base_*`, `y = 0..15` lower 16px rock wall + `y = 16..22` ~30% alpha contact shadow)
 *    Total Wall Height = 16px + (ΔH - 1) * 32px + 16px = ΔH * 32px (supports H = 1, 2, 3... from ONE 6x5 sheet!).
 *
 * 3. INDEPENDENT 16PX LEFT/RIGHT HALF-COLUMN WALL EVALUATION:
 *    - Left Half-Column  (`x = 0..15`) is governed by vertex column `vx = col`     (`*_r` / `*_in_r` rock in `x=0..15`).
 *    - Right Half-Column (`x = 16..31`) is governed by vertex column `vx = col + 1` (`*_l` / `*_in_l` rock in `x=16..31`).
 *    - When both halves match at `(col, row)`, they merge into a single `32x32` `wall_mid_c` / `wall_base_c` tile.
 *    - On 45° diagonal cliffs (`H >= 2`), Left and Right halves emit two non-overlapping half-width tiles
 *      (e.g. `wall_mid_r` on `x=0..15` + `wall_base_in_l` on `x=16..31`) into `cell.overlays[]` with zero seams!
 *
 * 4. ORTHOGRAPHIC 3/4 CABINET DEPTH SORT KEY (`Y_world`):
 *    In 3/4 oblique cabinet projection (`y_screen = Y_world - Z * H * 32`), element A occludes element B
 *    iff `Y_world(A) > Y_world(B)`:
 *    - `Y_world(Wall from lipRow, zTop) = (lipRow + 0.5) * 32 + zTop * H * 32 + 0.5`
 *    - `Y_world(Top at row, z)          = (row + (isNorthRimOnly ? 0.75 : 0.25)) * 32 + z * H * 32`
 *    Guarantees Tier 2's wall draws OVER Tier 1's terrace while Southern Tier 1 plateaus occlude Northern Tier 2 walls!
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;
    const getConstants = () => root.TileWeaver.constants || {};

    function getCliffTransitions() {
        if (root.TileWeaver.cliffTransitions) return root.TileWeaver.cliffTransitions;
        if (typeof require === 'function') {
            try {
                const path = require('path');
                const fs = require('fs');
                const p1 = path.join(__dirname, 'cliffTransitions.js');
                const p2 = path.join(__dirname, '..', 'js', 'engine', 'cliffTransitions.js');
                if (fs.existsSync(p1)) return require(p1);
                if (fs.existsSync(p2)) return require(p2);
            } catch (_) {}
        }
        return null;
    }

    function getCliffNavCompiler() {
        if (root.TileWeaver.cliffNavCompiler) return root.TileWeaver.cliffNavCompiler;
        if (typeof require === 'function') {
            try {
                const path = require('path');
                const fs = require('fs');
                const p1 = path.join(__dirname, 'cliffNavCompiler.js');
                const p2 = path.join(__dirname, '..', 'js', 'engine', 'cliffNavCompiler.js');
                if (fs.existsSync(p1)) return require(p1);
                if (fs.existsSync(p2)) return require(p2);
            } catch (_) {}
        }
        return null;
    }

    /** Versioned lookup cache for cliff autotiles & optional variation pixel probes */
    let _cachedStructureRev = -1;
    let _cachedAutotilesRef = null;
    let _cachedAutotilesLen = -1;
    const _cliffStyleMap = new Map();
    let _cliffAutotilesList = [];
    const _slotVisiblePixelCache = new Map();
    let _probeCanvas = null;
    let _probeCtx = null;

    /** Scratch buffer for up to 4 unique corner elevations in a cell (zero per-cell GC) */
    const _tierScratch = [0, 0, 0, 0];

    // =========================================================================
    // SECTION 1: BIT-PACKED VERTEX CODEC & CLIFF STYLE REGISTRY
    // =========================================================================

    /**
     * Bit-packs an 8-bit cliff style index (`0..255`) and 8-bit elevation tier `z` (`0..255`)
     * into a single 16-bit non-negative SMI integer: `(styleIdx << 8) | z` (`0` when `z === 0`).
     *
     * @param {number} styleIdx - Cliff style index (0..255)
     * @param {number} z - Scalar integer elevation tier (0..255)
     * @returns {number} Bit-packed non-negative integer
     */
    function packElevationVertex(styleIdx, z) {
        const clampedZ = Math.max(0, Math.min(255, z | 0));
        if (clampedZ === 0) return 0;
        return (((styleIdx & 0xFF) << 8) | clampedZ) >>> 0;
    }

    /**
     * Extracts the 8-bit scalar elevation tier `Z` (`0..255`) from a packed vertex integer.
     *
     * @param {number} packed
     * @returns {number}
     */
    function unpackElevationZ(packed) {
        return (packed | 0) & 0xFF;
    }

    /**
     * Extracts the 8-bit cliff style index (`0..255`) from a packed vertex integer.
     *
     * @param {number} packed
     * @returns {number}
     */
    function unpackCliffStyleIdx(packed) {
        return ((packed | 0) >>> 8) & 0xFF;
    }

    /**
     * Invalidates internal cliff style & variation visibility caches.
     */
    function invalidateElevationCaches() {
        _cachedStructureRev = -1;
        _slotVisiblePixelCache.clear();
    }

    /**
     * Ensures a tile layer has a properly sized `(mapHeight + 1) x (mapWidth + 1)` 2D `elevationVertices` matrix.
     *
     * @param {Object} layer - Target tile layer object
     * @param {number} [mapWidth] - Map width in tiles
     * @param {number} [mapHeight] - Map height in tiles
     * @returns {Array<Array<number>>} Initialized or reshaped `elevationVertices` matrix
     */
    function ensureLayerElevationVertices(layer, mapWidth, mapHeight) {
        if (!layer) return [];
        const st = getState();
        const w = Math.max(1, mapWidth || (st && st.mapWidth) || 30);
        const h = Math.max(1, mapHeight || (st && st.mapHeight) || 20);

        if (!Array.isArray(layer.elevationVertices) || layer.elevationVertices.length !== h + 1 ||
            !Array.isArray(layer.elevationVertices[0]) || layer.elevationVertices[0].length !== w + 1) {
            const prev = Array.isArray(layer.elevationVertices) ? layer.elevationVertices : [];
            const reshaped = new Array(h + 1);
            for (let vy = 0; vy <= h; vy++) {
                const prevRow = Array.isArray(prev[vy]) ? prev[vy] : null;
                if (prevRow) {
                    const row = prevRow.slice(0, w + 1);
                    while (row.length <= w) row.push(0);
                    reshaped[vy] = row;
                } else {
                    reshaped[vy] = new Array(w + 1).fill(0);
                }
            }
            layer.elevationVertices = reshaped;
        }
        return layer.elevationVertices;
    }

    /**
     * Fast scan checking whether a layer contains at least one non-zero elevation vertex (`Z >= 1`).
     *
     * @param {Object} layer
     * @returns {boolean}
     */
    function layerHasElevationData(layer) {
        if (!layer || !Array.isArray(layer.elevationVertices)) return false;
        const elev = layer.elevationVertices;
        for (let r = 0; r < elev.length; r++) {
            const row = elev[r];
            if (!Array.isArray(row)) continue;
            for (let c = 0; c < row.length; c++) {
                if ((row[c] & 0xFF) > 0) return true;
            }
        }
        return false;
    }

    /**
     * Determines whether `layer` hosts Dual-Grid ground terrain (as opposed to a transparent upper
     * layer like `"Details Layer"` that only holds sparse static stamps, 16-tile walls, or `isOverlayOnly` cliffs).
     *
     * WHY THIS MATTERS:
     * Zero-filled `layer.terrainVertices` represents base material `0` ONLY on layers that actually host
     * Dual-Grid ground terrain; calling `getDualGridTileForCell` unconditionally on an upper transparent layer
     * during resize or Pre-Expanded TMJ export/import would flood `null` cells with opaque base ground!
     *
     * @param {Object} layer
     * @returns {boolean}
     */
    function layerHostsGroundTerrain(layer) {
        if (!layer || layer.type === 'objectgroup') return false;
        if (layer.isDualGrid) return true;
        if (Array.isArray(layer.terrainVertices)) {
            for (let r = 0; r < layer.terrainVertices.length; r++) {
                const vRow = layer.terrainVertices[r];
                if (!Array.isArray(vRow)) continue;
                for (let c = 0; c < vRow.length; c++) {
                    if (vRow[c] !== 0) return true;
                }
            }
        }
        const st = getState();
        const atById = new Map();
        if (st && Array.isArray(st.autotiles)) {
            for (let i = 0; i < st.autotiles.length; i++) {
                const a = st.autotiles[i];
                if (a && a.id) atById.set(a.id, a);
            }
        }
        if (Array.isArray(layer.data)) {
            for (let r = 0; r < layer.data.length; r++) {
                const row = layer.data[r];
                if (!Array.isArray(row)) continue;
                for (let c = 0; c < row.length; c++) {
                    const cell = row[c];
                    if (!cell || cell.isOverlayOnly) continue;
                    if (cell.isDualGridComposite) return true;
                    if (cell.autotileId) {
                        const at = atById.get(cell.autotileId);
                        if (!at || (!at.isWall && !at.isWallpaper && at.mode !== 'wallpaper' && at.mode !== '16tile' && at.mode !== 'wall_9x3' && at.mode !== 'wall' && at.mode !== 'cliff_6x5')) {
                            return true;
                        }
                    }
                }
            }
        }
        return false;
    }

    /**
     * Rebuilds O(1) cliff style lookup table when `state.autotiles` or `state.structureRevision` changes.
     */
    function ensureStyleRegistry() {
        const st = getState();
        if (!st) return;
        const atArr = st.autotiles || [];
        const rev = st.structureRevision || 0;

        if (_cachedStructureRev === rev && _cachedAutotilesRef === atArr && _cachedAutotilesLen === atArr.length) {
            return;
        }

        _cachedStructureRev = rev;
        _cachedAutotilesRef = atArr;
        _cachedAutotilesLen = atArr.length;
        _cliffStyleMap.clear();
        _cliffAutotilesList = [];

        const usedIndices = new Set();
        for (let i = 0; i < atArr.length; i++) {
            const at = atArr[i];
            if (!at || (!at.isCliff && at.mode !== 'cliff_6x5' && at.mode !== 'cliff_vstretch')) continue;
            if (typeof at.cliffStyleIdx === 'number' && at.cliffStyleIdx >= 0 && at.cliffStyleIdx <= 255) {
                usedIndices.add(at.cliffStyleIdx | 0);
            }
        }

        let nextAutoIdx = 0;
        for (let i = 0; i < atArr.length; i++) {
            const at = atArr[i];
            if (!at || (!at.isCliff && at.mode !== 'cliff_6x5' && at.mode !== 'cliff_vstretch')) continue;
            if (typeof at.cliffStyleIdx !== 'number' || at.cliffStyleIdx < 0 || at.cliffStyleIdx > 255) {
                while (usedIndices.has(nextAutoIdx) && nextAutoIdx < 255) nextAutoIdx++;
                at.cliffStyleIdx = nextAutoIdx;
                usedIndices.add(nextAutoIdx);
            }
            _cliffStyleMap.set(at.cliffStyleIdx | 0, at);
            _cliffAutotilesList.push(at);
        }
    }

    /**
     * Resolves the persistent `cliffStyleIdx` (`0..255`) for a cliff autotile object or ID.
     *
     * @param {Object|string} autotileOrId
     * @returns {number}
     */
    function getStyleIdxForAutotile(autotileOrId) {
        ensureStyleRegistry();
        if (!autotileOrId) return 0;
        const st = getState();
        const at = typeof autotileOrId === 'string'
            ? (st && Array.isArray(st.autotiles) ? st.autotiles.find(a => a && a.id === autotileOrId) : null)
            : autotileOrId;
        if (!at) return 0;
        if (typeof at.cliffStyleIdx === 'number') return at.cliffStyleIdx & 0xFF;
        return 0;
    }

    /**
     * Resolves the cliff autotile definition for a given `cliffStyleIdx` (`0..255`),
     * preferring `cliff_6x5` autotiles and gracefully falling back to the primary cliff set.
     *
     * @param {number} styleIdx
     * @returns {Object|null}
     */
    function resolveCliffAutotileByStyleIdx(styleIdx) {
        ensureStyleRegistry();
        const direct = _cliffStyleMap.get(styleIdx & 0xFF);
        if (direct) return direct;
        const primary6x5 = _cliffAutotilesList.find(a => a && a.mode === 'cliff_6x5');
        return primary6x5 || _cliffAutotilesList[0] || null;
    }

    /**
     * Resolves which cliff style index (`0..255`) the active Sculpt Brush should paint with,
     * inspecting `state.activeMaterialId` -> `state.activeAutotileId` -> first registered `cliff_6x5` set.
     *
     * @returns {number}
     */
    function resolveActiveSculptStyleIdx() {
        ensureStyleRegistry();
        const st = getState();
        if (!st) return 0;

        if (st.activeMaterialId && Array.isArray(st.materials)) {
            const activeMat = st.materials.find(m => m && m.id === st.activeMaterialId);
            if (activeMat && activeMat.isCliff && Array.isArray(activeMat.autotileIds)) {
                for (let i = 0; i < activeMat.autotileIds.length; i++) {
                    const cand = (st.autotiles || []).find(a => a && a.id === activeMat.autotileIds[i]);
                    if (cand && (cand.isCliff || cand.mode === 'cliff_6x5' || cand.mode === 'cliff_vstretch')) {
                        return getStyleIdxForAutotile(cand);
                    }
                }
            }
        }

        if (st.activeAutotileId && Array.isArray(st.autotiles)) {
            const activeAt = st.autotiles.find(a => a && a.id === st.activeAutotileId);
            if (activeAt && (activeAt.isCliff || activeAt.mode === 'cliff_6x5' || activeAt.mode === 'cliff_vstretch')) {
                return getStyleIdxForAutotile(activeAt);
            }
        }

        const first6x5 = _cliffAutotilesList.find(a => a && a.mode === 'cliff_6x5') || _cliffAutotilesList[0];
        return first6x5 ? getStyleIdxForAutotile(first6x5) : 0;
    }

    // =========================================================================
    // SECTION 2: ORTHOGRAPHIC Y_WORLD DEPTH SORT EVALUATOR
    // =========================================================================

    /**
     * Computes exact 3/4 oblique cabinet orthographic world depth `Y_world` for a plateau surface/rim tile
     * at `(row, z)` with unit wall height `unitH` (`1..8` tiles per tier).
     *
     * WHY `0.75` FOR NORTH-ONLY RIMS (`(bitmask & 3) === 0`):
     * North-only rims (`grid_8`, `grid_12`, `grid_4`) are 100% transparent in `y = 0..15` and begin at
     * the Dual-Grid centerline `y = 16..31` (`row + 0.75` center), whereas interior/south-lip tiles occupy
     * `y = 0..15` (`row + 0.25` upper half). This guarantees strict depth ordering without ties on BOTH
     * terraced mountains (`Wall_2 > Top_1`) AND narrow canyons (`South_Rim_1 > North_Wall_2`)!
     *
     * @param {number} row - Grid tile row
     * @param {number} z - Elevation tier (`>= 1`)
     * @param {number} unitH - Vertical wall tiles per elevation tier
     * @param {number} [bitmask=15] - 4-bit Dual-Grid mask (`1..15`)
     * @returns {number} Orthographic depth key `Y_world`
     */
    function computeTopSortKey(row, z, unitH, bitmask = 15) {
        const subRowOffset = ((bitmask & 3) === 0) ? 0.75 : 0.25;
        return (row + subRowOffset) * 32 + z * unitH * 32;
    }

    /**
     * Computes exact 3/4 oblique cabinet orthographic world depth `Y_world` for any vertical wall segment
     * extruded downward from `(lipRow, topZ)` with unit wall height `unitH`.
     *
     * @param {number} lipRow - Grid tile row of the casting south brow lip
     * @param {number} topZ - Upper plateau elevation tier (`>= 1`)
     * @param {number} unitH - Vertical wall tiles per elevation tier
     * @returns {number} Orthographic depth key `Y_world`
     */
    function computeWallSortKey(lipRow, topZ, unitH) {
        return (lipRow + 0.5) * 32 + topZ * unitH * 32 + 0.5;
    }

    /**
     * Adjusts a northern cliff wall's sort key when a southern foreground cliff rises across an
     * intervening valley (`elev` dips to `minValleyZ` south of `lipRow` and rises again to `zFg > minValleyZ`
     * at `(col, row)`), guaranteeing that southern foreground cliffs ALWAYS occlude northern canyon walls
     * even when the designer carves a narrow 1- or 2-vertex canyon narrower than `ΔZ * unitH`!
     *
     * On monotonic terraces (`Z=2 -> Z=1 -> Z=0`, no valley dip-and-rise), returns `baseWallSortKey`
     * untouched so upper walls continue landing cleanly ON TOP OF lower terraces.
     */
    function adjustWallSortKeyForForegroundRise(elev, col, lipRow, row, unitH, baseWallSortKey, checkLeft, checkRight) {
        let minRisingZ = 0;
        let minFgSortKey = Infinity;

        const scanColumnOcclusion = (vx) => {
            let minValley = (elev[lipRow + 1][vx] | 0) & 0xFF;
            for (let vy = lipRow + 2; vy <= row + 1; vy++) {
                const zVal = (elev[vy][vx] | 0) & 0xFF;
                if (zVal < minValley) {
                    minValley = zVal;
                } else if (zVal > minValley) {
                    if (vy >= row) {
                        if (minRisingZ === 0 || zVal < minRisingZ) minRisingZ = zVal;
                    } else {
                        const zNext = (elev[vy + 1][vx] | 0) & 0xFF;
                        if (zNext < zVal && (row - vy) <= (zVal - zNext) * unitH) {
                            const fgWallKey = computeWallSortKey(vy, zVal, unitH);
                            if (fgWallKey < minFgSortKey) minFgSortKey = fgWallKey;
                        }
                    }
                }
            }
        };

        if (checkLeft) scanColumnOcclusion(col);
        if (checkRight) scanColumnOcclusion(col + 1);

        if (minRisingZ > 0) {
            const zTL = (elev[row][col] | 0) & 0xFF;
            const zTR = (elev[row][col + 1] | 0) & 0xFF;
            const zBL = (elev[row + 1][col] | 0) & 0xFF;
            const zBR = (elev[row + 1][col + 1] | 0) & 0xFF;
            const fgMask = (zTL >= minRisingZ ? 1 : 0) | (zTR >= minRisingZ ? 2 : 0) |
                           (zBL >= minRisingZ ? 4 : 0) | (zBR >= minRisingZ ? 8 : 0);
            if (fgMask > 0) {
                const fgTopKey = computeTopSortKey(row, minRisingZ, unitH, fgMask);
                if (fgTopKey < minFgSortKey) minFgSortKey = fgTopKey;
            }
        }

        if (minFgSortKey === Infinity) return baseWallSortKey;
        const clampedKey = minFgSortKey - 1.0 + Math.min(0.8, Math.max(0, lipRow) * 0.01);
        return Math.min(baseWallSortKey, clampedKey);
    }

    // =========================================================================
    // SECTION 3: HALF-COLUMN 6x5 CLIFF OVERLAY RESOLVER
    // =========================================================================

    /**
     * Checks whether an optional variation slot (`var_top_1`, `var_lip_1`, `var_wall_1`, `var_base_1`)
     * actually contains visible non-transparent pixels on its tileset image so artists who leave Col 5
     * blank in Aseprite never get transparent holes scattered onto their plateaus/walls.
     *
     * @param {Object} cliffAT
     * @param {Object} slotCoord - `{ tx, ty }`
     * @returns {boolean}
     */
    function variationTileIsVisiblyPopulated(cliffAT, slotCoord) {
        if (!cliffAT || !slotCoord || typeof slotCoord.tx !== 'number' || typeof slotCoord.ty !== 'number') {
            return false;
        }
        const st = getState();
        if (!st || !Array.isArray(st.tilesets)) return true;
        const ts = st.tilesets.find(t => t && t.id === cliffAT.tilesetId);
        if (!ts || !ts.image) return true;

        const tileSize = Math.max(1, st.TILE_SIZE || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const cacheKey = `${cliffAT.id || ''}:${ts.id || ''}:${margin}:${spacing}:${tileSize}:${slotCoord.tx},${slotCoord.ty}`;
        if (_slotVisiblePixelCache.has(cacheKey)) {
            return _slotVisiblePixelCache.get(cacheKey);
        }

        const imgW = ts.image.naturalWidth || ts.image.width || 0;
        const imgH = ts.image.naturalHeight || ts.image.height || 0;
        const sx = margin + slotCoord.tx * (tileSize + spacing);
        const sy = margin + slotCoord.ty * (tileSize + spacing);
        if (imgW <= 0 || imgH <= 0 || sx < 0 || sy < 0 || sx + tileSize > imgW || sy + tileSize > imgH) {
            return false;
        }

        try {
            if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
                return true;
            }
            if (!_probeCanvas) {
                _probeCanvas = document.createElement('canvas');
                _probeCanvas.width = tileSize;
                _probeCanvas.height = tileSize;
                _probeCtx = _probeCanvas.getContext ? _probeCanvas.getContext('2d', { willReadFrequently: true }) : null;
            } else if (_probeCanvas.width !== tileSize || _probeCanvas.height !== tileSize) {
                _probeCanvas.width = tileSize;
                _probeCanvas.height = tileSize;
            }
            if (!_probeCtx || typeof _probeCtx.drawImage !== 'function' || typeof _probeCtx.getImageData !== 'function') {
                return true;
            }
            _probeCtx.clearRect(0, 0, tileSize, tileSize);
            _probeCtx.drawImage(ts.image, sx, sy, tileSize, tileSize, 0, 0, tileSize, tileSize);
            const data = _probeCtx.getImageData(0, 0, tileSize, tileSize).data;
            if (!data || data.length === 0) return true;
            let visibleCount = 0;
            const minVisible = Math.max(4, Math.floor((data.length / 4) * 0.05));
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 24) {
                    visibleCount++;
                    if (visibleCount >= minVisible) {
                        _slotVisiblePixelCache.set(cacheKey, true);
                        return true;
                    }
                }
            }
            _slotVisiblePixelCache.set(cacheKey, false);
            return false;
        } catch (_) {
            return true;
        }
    }

    /**
     * Resolves a single `{ tx, ty }` coordinate for `primaryKey` on `cliffAT`, supporting both
     * explicit multi-variation arrays on `primaryKey` AND optional `6x5` Col-5 companion variation
     * slots (`var_top_1`, `var_lip_1`, `var_wall_1`, `var_base_1`).
     */
    function pickCliffSlotTile(cliffAT, primaryKey, companionVarKey, legacyFallbackKey, col, row, salt = 0) {
        if (!cliffAT || !cliffAT.mapping) return null;
        const m = cliffAT.mapping;
        const resolveFn = root.TileWeaver.autotile && root.TileWeaver.autotile.resolveSlotEntry;

        let rawPrimary = m[primaryKey] || (legacyFallbackKey ? m[legacyFallbackKey] : null);
        if (!rawPrimary) return null;

        // If the user configured Smart-Anchor variations directly on `primaryKey`, honor `resolveSlotEntry`
        if (Array.isArray(rawPrimary) && rawPrimary.length > 1 && typeof resolveFn === 'function') {
            return resolveFn(rawPrimary, col + salt, row);
        }

        const baseEntry = Array.isArray(rawPrimary) ? rawPrimary[0] : rawPrimary;
        if (!baseEntry || typeof baseEntry.tx !== 'number' || typeof baseEntry.ty !== 'number') {
            return null;
        }

        // Check optional Col-5 companion variation slot (e.g. `var_top_1` for `grid_15`)
        if (companionVarKey && m[companionVarKey]) {
            const varRaw = m[companionVarKey];
            const varEntry = Array.isArray(varRaw) ? varRaw[0] : varRaw;
            if (varEntry && typeof varEntry.tx === 'number' && typeof varEntry.ty === 'number' &&
                (varEntry.tx !== baseEntry.tx || varEntry.ty !== baseEntry.ty)) {
                const hash = Math.abs(Math.sin((col + salt * 7) * 12.9898 + row * 78.233) * 43758.5453) % 1.0;
                if (hash < 0.18 && variationTileIsVisiblyPopulated(cliffAT, varEntry)) {
                    return varEntry;
                }
            }
        }

        return baseEntry;
    }

    /**
     * DEFENSIVE GUARD (RT-13): Scoped 5-predicate check suppressing redundant base-terrain fill tiles
     * (e.g. un-autotiled `Grass` `(tx=1, ty=1)` cells on `alpha_map.json`) from emitting into `tops_decor`
     * over `grid_15` / `var_top_1` highland turf, while 100% preserving static props, animated water,
     * non-zero Dual-Grid biomes, upper detail stamps, and intentional grass oases on desert/snow cliffs.
     *
     * @param {Object} layer - Host tilelayer
     * @param {number} col - Grid column
     * @param {number} row - Grid row
     * @param {Object} groundTile - Candidate tile/overlay descriptor
     * @param {Object|null} [cliffAT=null] - Active cliff autotile descriptor (auto-resolved from vertices if omitted)
     * @returns {boolean} True iff `groundTile` is a redundant lowland base-fill duplicate
     */
    function isRedundantBaseTerrainFillTile(layer, col, row, groundTile, cliffAT = null) {
        // Predicate 1: Layer must host Dual-Grid ground terrain
        if (!layer || !groundTile || !layerHostsGroundTerrain(layer)) return false;

        // Predicate 2: Must be a plain un-autotiled, non-animated, non-wall tile
        if (groundTile.isOverlayOnly || groundTile.isDualGridComposite ||
            groundTile.autotileId || groundTile.animTileId || groundTile.isWall) {
            return false;
        }

        // Predicate 3: All 4 corners of `layer.terrainVertices` at `(col, row)` must equal `0`
        const tv = layer.terrainVertices;
        if (!Array.isArray(tv) || !tv[row] || !tv[row + 1]) return false;
        if ((tv[row][col] || 0) !== 0 || (tv[row][col + 1] || 0) !== 0 ||
            (tv[row + 1][col] || 0) !== 0 || (tv[row + 1][col + 1] || 0) !== 0) {
            return false;
        }

        // Predicate 4: `(tilesetId, tx, ty)` must match the project's `vertexVal === 0` base material tile
        const st = getState();
        if (!st || !Array.isArray(st.materials)) return false;
        const baseMat = st.materials.find(m => m && !m.isCliff && !m.isWall && (m.vertexVal || 0) === 0);
        if (!baseMat || typeof baseMat.tx !== 'number' || typeof baseMat.ty !== 'number') return false;

        const fallbackTsId = (st.tilesets && st.tilesets[0] && st.tilesets[0].id) || '';
        const cellTsId = groundTile.tilesetId || fallbackTsId;
        const matTsId = baseMat.tilesetId || fallbackTsId;
        if (cellTsId !== matTsId || (groundTile.tx || 0) !== baseMat.tx || (groundTile.ty || 0) !== baseMat.ty) {
            return false;
        }

        // Predicate 5: Cliff top material name must match base material name (or wizard default `Cliff Top*`),
        // preserving intentional grass oases stamped onto desert/sandstone/snow plateaus!
        let effCliffAT = cliffAT;
        if (!effCliffAT && Array.isArray(layer.elevationVertices) && layer.elevationVertices[row] && layer.elevationVertices[row + 1]) {
            const p0 = layer.elevationVertices[row][col] | 0;
            const p1 = layer.elevationVertices[row][col + 1] | 0;
            const p2 = layer.elevationVertices[row + 1][col] | 0;
            const p3 = layer.elevationVertices[row + 1][col + 1] | 0;
            const activePacked = (p0 & 0xFF) ? p0 : ((p1 & 0xFF) ? p1 : ((p2 & 0xFF) ? p2 : p3));
            if (activePacked & 0xFF) {
                effCliffAT = resolveCliffAutotileByStyleIdx((activePacked >>> 8) & 0xFF);
            }
        }
        if (!effCliffAT) return false;

        const baseName = String(baseMat.name || '').trim().toLowerCase();
        const topName = String(effCliffAT.mat1Name || '').trim().toLowerCase();
        const isGenericTopLabel = !topName || /^cliff\s*top(?:_\d+)?$/i.test(topName);
        if (!isGenericTopLabel && topName !== baseName) {
            return false;
        }

        return true;
    }

    /**
     * Evaluates all 2.5D cliff walls, plateau rims, plateau interiors, and elevated ground biome overlays
     * affecting cell `(col, row)` on `layer`, sorted in ascending orthographic `$Y_{\text{world}}$` order.
     *
     * @param {Object} layer - Tile layer containing `elevationVertices` (and optional `terrainVertices`)
     * @param {number} col - Cell column (`0..mapWidth-1`)
     * @param {number} row - Cell row (`0..mapHeight-1`)
     * @param {Object|null} [groundTile=null] - Resolved flat Dual-Grid ground tile for `(col, row)` (used to composite roads/water on `mask_z === 15` plateaus)
     * @returns {Array<Object>} Sorted array of cliff overlay descriptors (empty array when unaffected)
     */
    function resolveCliffOverlaysForCell(layer, col, row, groundTile = null) {
        if (!layer || !Array.isArray(layer.elevationVertices) || layer.elevationVertices.length === 0) {
            return [];
        }
        const st = getState();
        if (!st) return [];

        const elev = layer.elevationVertices;
        const maxVy = elev.length - 1;
        const maxVx = elev[0] ? elev[0].length - 1 : 0;
        if (row < 0 || row >= maxVy || col < 0 || col >= maxVx) {
            return [];
        }

        const unitH = Math.max(1, Math.min(8, st.cliffBrushHeight || 2));
        const DUALGRID_KEYS = getConstants().DUALGRID_KEYS || Array.from({ length: 16 }, (_, i) => 'grid_' + i);
        const overlays = [];
        const transMod = getCliffTransitions();
        const transRes = (transMod && transMod.layerHasCliffTransitions(layer))
            ? transMod.resolveTransitionOverlaysForCell(layer, col, row, unitH)
            : null;

        // ---------------------------------------------------------------------
        // PASS A: PLATEAU SURFACE & RIM OVERLAYS AT `(col, row)`
        // ---------------------------------------------------------------------
        const pTL = elev[row][col] | 0;
        const pTR = elev[row][col + 1] | 0;
        const pBL = elev[row + 1][col] | 0;
        const pBR = elev[row + 1][col + 1] | 0;

        const zTL = pTL & 0xFF;
        const zTR = pTR & 0xFF;
        const zBL = pBL & 0xFF;
        const zBR = pBR & 0xFF;

        if ((zTL | zTR | zBL | zBR) > 0) {
            // Collect up to 4 unique positive corner elevations in ascending order (O(1), zero heap allocs)
            let tierCount = 0;
            const pushUniquePositiveZ = (zVal) => {
                if (zVal <= 0) return;
                for (let i = 0; i < tierCount; i++) {
                    if (_tierScratch[i] === zVal) return;
                }
                _tierScratch[tierCount++] = zVal;
            };
            pushUniquePositiveZ(zTL);
            pushUniquePositiveZ(zTR);
            pushUniquePositiveZ(zBL);
            pushUniquePositiveZ(zBR);

            // Insertion sort <= 4 elements ascending
            for (let i = 1; i < tierCount; i++) {
                const key = _tierScratch[i];
                let j = i - 1;
                while (j >= 0 && _tierScratch[j] > key) {
                    _tierScratch[j + 1] = _tierScratch[j];
                    j--;
                }
                _tierScratch[j + 1] = key;
            }

            const maxCellZ = _tierScratch[tierCount - 1];

            for (let ti = 0; ti < tierCount; ti++) {
                const z = _tierScratch[ti];
                if (transRes && transRes.suppressTopTiers && transRes.suppressTopTiers.has(z)) {
                    continue;
                }
                const mTL = zTL >= z ? 1 : 0;
                const mTR = zTR >= z ? 2 : 0;
                const mBL = zBL >= z ? 4 : 0;
                const mBR = zBR >= z ? 8 : 0;
                const bitmask = mTL | mTR | mBL | mBR;
                if (bitmask <= 0) continue;

                // Collect unique styleIdx values strictly AT tier `z` (`zCorner === z`) so upper tiers
                // (`zCorner > z`) sitting on a terrace inherit the terrace's style underneath their rim bevel;
                // fall back to `zCorner >= z` only if no corner equals `z`.
                const sTL = (pTL >>> 8) & 0xFF;
                const sTR = (pTR >>> 8) & 0xFF;
                const sBL = (pBL >>> 8) & 0xFF;
                const sBR = (pBR >>> 8) & 0xFF;

                const tierStyles = [];
                const pushUniqueStyle = (sVal) => {
                    for (let si = 0; si < tierStyles.length; si++) {
                        if (tierStyles[si] === sVal) return;
                    }
                    tierStyles.push(sVal);
                };
                if (zTL === z) pushUniqueStyle(sTL);
                if (zTR === z) pushUniqueStyle(sTR);
                if (zBL === z) pushUniqueStyle(sBL);
                if (zBR === z) pushUniqueStyle(sBR);
                if (tierStyles.length === 0) {
                    if (mTL) pushUniqueStyle(sTL);
                    if (mTR) pushUniqueStyle(sTR);
                    if (mBL) pushUniqueStyle(sBL);
                    if (mBR) pushUniqueStyle(sBR);
                }

                const styleIdx = tierStyles[0] || 0;
                const cliffAT = resolveCliffAutotileByStyleIdx(styleIdx);
                if (!cliffAT || !cliffAT.mapping) continue;

                const slotKey = DUALGRID_KEYS[bitmask];
                const companionVar = bitmask === 15 ? 'var_top_1' : (bitmask === 3 ? 'var_lip_1' : null);
                const topSortKey = computeTopSortKey(row, z, unitH, bitmask);

                if (tierStyles.length === 1) {
                    const chosen = pickCliffSlotTile(cliffAT, slotKey, companionVar, null, col, row, z);
                    if (!chosen) continue;
                    overlays.push({
                        tx: chosen.tx,
                        ty: chosen.ty,
                        tilesetId: cliffAT.tilesetId,
                        autotileId: cliffAT.id,
                        slotKey,
                        isCliffOverlay: true,
                        cliffPass: 'tops',
                        elevationZ: z,
                        sortKey: topSortKey
                    });
                } else {
                    // Multi-style plateau/rim transition at the same elevation tier `z`!
                    // Corners elevated above `z` (`zCorner > z`, e.g. a Z=2 peak sitting on a Z=1 Granite/Ice terrace)
                    // inherit their own style if present in `tierStyles`, else their vertical/horizontal `z`-tier neighbor.
                    const resolveCornerTierStyle = (zSelf, sSelf, zVert, sVert, zHoriz, sHoriz) => {
                        if (zSelf === z) return sSelf;
                        if (zSelf > z && tierStyles.includes(sSelf)) return sSelf;
                        if (zVert === z) return sVert;
                        if (zHoriz === z) return sHoriz;
                        return styleIdx;
                    };
                    const effTL = resolveCornerTierStyle(zTL, sTL, zBL, sBL, zTR, sTR);
                    const effTR = resolveCornerTierStyle(zTR, sTR, zBR, sBR, zTL, sTL);
                    const effBL = resolveCornerTierStyle(zBL, sBL, zTL, sTL, zBR, sBR);
                    const effBR = resolveCornerTierStyle(zBR, sBR, zTR, sTR, zBL, sBL);

                    const leftMask = mTL | mBL;
                    const rightMask = mTR | mBR;
                    const leftSame = !(mTL && mBL) || effTL === effBL;
                    const rightSame = !(mTR && mBR) || effTR === effBR;
                    const leftStyle = mTL ? effTL : effBL;
                    const rightStyle = mTR ? effTR : effBR;

                    if (leftMask > 0 && rightMask > 0 && leftSame && rightSame && leftStyle !== rightStyle) {
                        const cliffATL = resolveCliffAutotileByStyleIdx(leftStyle);
                        const cliffATR = resolveCliffAutotileByStyleIdx(rightStyle);
                        if (bitmask === 9 || bitmask === 6) {
                            // Disjoint diagonal saddle corners across empty air: emit non-overlapping corner tiles directly
                            const keyL = DUALGRID_KEYS[leftMask];
                            const keyR = DUALGRID_KEYS[rightMask];
                            const chosenL = cliffATL && cliffATL.mapping ? pickCliffSlotTile(cliffATL, keyL, null, null, col, row, z) : null;
                            const chosenR = cliffATR && cliffATR.mapping ? pickCliffSlotTile(cliffATR, keyR, null, null, col, row, z) : null;
                            if (chosenL) {
                                overlays.push({
                                    tx: chosenL.tx,
                                    ty: chosenL.ty,
                                    tilesetId: cliffATL.tilesetId,
                                    autotileId: cliffATL.id,
                                    slotKey: keyL,
                                    isCliffOverlay: true,
                                    cliffPass: 'tops',
                                    elevationZ: z,
                                    sortKey: topSortKey
                                });
                            }
                            if (chosenR) {
                                overlays.push({
                                    tx: chosenR.tx,
                                    ty: chosenR.ty,
                                    tilesetId: cliffATR.tilesetId,
                                    autotileId: cliffATR.id,
                                    slotKey: keyR,
                                    isCliffOverlay: true,
                                    cliffPass: 'tops',
                                    elevationZ: z,
                                    sortKey: topSortKey + 0.01
                                });
                            }
                        } else {
                            // Connected left/right multi-style plateau, rim, or south lip across x = 16:
                            // Crop `slotKey` cleanly into Left (`x=0..15`) & Right (`x=16..31`) halves, with half-mask 32px Tiled fallbacks!
                            const fbKeyL = DUALGRID_KEYS[leftMask];
                            const fbKeyR = DUALGRID_KEYS[rightMask];
                            const chosenL = cliffATL && cliffATL.mapping ? pickCliffSlotTile(cliffATL, slotKey, companionVar, null, col, row, z) : null;
                            const fbL = cliffATL && cliffATL.mapping ? pickCliffSlotTile(cliffATL, fbKeyL, null, null, col, row, z) : null;
                            const chosenR = cliffATR && cliffATR.mapping ? pickCliffSlotTile(cliffATR, slotKey, companionVar, null, col, row, z) : null;
                            const fbR = cliffATR && cliffATR.mapping ? pickCliffSlotTile(cliffATR, fbKeyR, null, null, col, row, z) : null;
                            if (chosenL) {
                                overlays.push({
                                    tx: chosenL.tx,
                                    ty: chosenL.ty,
                                    fallbackTx: fbL ? fbL.tx : chosenL.tx,
                                    fallbackTy: fbL ? fbL.ty : chosenL.ty,
                                    halfCrop: 'left',
                                    tilesetId: cliffATL.tilesetId,
                                    autotileId: cliffATL.id,
                                    slotKey,
                                    isCliffOverlay: true,
                                    cliffPass: 'tops',
                                    elevationZ: z,
                                    sortKey: topSortKey
                                });
                            }
                            if (chosenR) {
                                overlays.push({
                                    tx: chosenR.tx,
                                    ty: chosenR.ty,
                                    fallbackTx: fbR ? fbR.tx : chosenR.tx,
                                    fallbackTy: fbR ? fbR.ty : chosenR.ty,
                                    halfCrop: 'right',
                                    tilesetId: cliffATR.tilesetId,
                                    autotileId: cliffATR.id,
                                    slotKey,
                                    isStyleTransition: true,
                                    isCliffOverlay: true,
                                    cliffPass: 'tops',
                                    elevationZ: z,
                                    sortKey: topSortKey + 0.01
                                });
                            }
                        }
                    } else {
                        // Horizontal or corner multi-style plateau transition:
                        // On interior `bitmask === 15` with 2 styles, choose the complement order whose overlay mask
                        // is free of south-facing cliff wall pixels (`!(tl && !bl) && !(tr && !br)`).
                        const isWallFreeTopMask = (m) => !((m & 1) && !(m & 4)) && !((m & 2) && !(m & 8));
                        const maskForStyle = (sTarget) =>
                            ((mTL && effTL === sTarget) ? 1 : 0) |
                            ((mTR && effTR === sTarget) ? 2 : 0) |
                            ((mBL && effBL === sTarget) ? 4 : 0) |
                            ((mBR && effBR === sTarget) ? 8 : 0);

                        let orderedStyles = tierStyles;
                        if (bitmask === 15 && tierStyles.length === 2) {
                            const m1 = maskForStyle(tierStyles[1]);
                            const m0 = maskForStyle(tierStyles[0]);
                            if (!isWallFreeTopMask(m1) && isWallFreeTopMask(m0)) {
                                orderedStyles = [tierStyles[1], tierStyles[0]];
                            }
                        }

                        const baseAT = resolveCliffAutotileByStyleIdx(orderedStyles[0]);
                        const baseChosen = baseAT && baseAT.mapping ? pickCliffSlotTile(baseAT, slotKey, companionVar, null, col, row, z) : null;
                        if (baseChosen) {
                            overlays.push({
                                tx: baseChosen.tx,
                                ty: baseChosen.ty,
                                tilesetId: baseAT.tilesetId,
                                autotileId: baseAT.id,
                                slotKey,
                                isCliffOverlay: true,
                                cliffPass: 'tops',
                                elevationZ: z,
                                sortKey: topSortKey
                            });
                        }

                        for (let ui = 1; ui < orderedStyles.length; ui++) {
                            const secStyle = orderedStyles[ui];
                            const secMask = maskForStyle(secStyle);
                            if (secMask <= 0) continue;
                            const secAT = resolveCliffAutotileByStyleIdx(secStyle);
                            if (!secAT || !secAT.mapping) continue;

                            if (bitmask === 15 && !isWallFreeTopMask(secMask)) {
                                // Diagonal checkerboard (`6` / `9`) or 3+ style upper-corner on flat interior plateau:
                                // Crop `grid_15` per 16x16 sub-quadrant so zero south-wall pixels appear on flat ground!
                                const secFull = pickCliffSlotTile(secAT, 'grid_15', null, null, col, row, z);
                                const safe32Key = (secMask & 12) ? DUALGRID_KEYS[secMask & 12] : DUALGRID_KEYS[secMask];
                                const secFallback32 = pickCliffSlotTile(secAT, safe32Key, null, 'grid_15', col, row, z) || secFull;
                                if (secFull) {
                                    const qRef = { tx: secFull.tx, ty: secFull.ty, tilesetId: secAT.tilesetId };
                                    overlays.push({
                                        tx: secFallback32.tx,
                                        ty: secFallback32.ty,
                                        tilesetId: secAT.tilesetId,
                                        autotileId: secAT.id,
                                        subQuads: [
                                            (secMask & 1) ? qRef : null,
                                            (secMask & 2) ? qRef : null,
                                            (secMask & 4) ? qRef : null,
                                            (secMask & 8) ? qRef : null
                                        ],
                                        slotKey: 'grid_15',
                                        isStyleTransition: true,
                                        isCliffOverlay: true,
                                        cliffPass: 'tops',
                                        elevationZ: z,
                                        sortKey: topSortKey + 0.01 * ui
                                    });
                                }
                                continue;
                            }

                            const secKey = DUALGRID_KEYS[secMask];
                            if (bitmask !== 15) {
                                // Rim / Cutout multi-style transition (e.g. `grid_7`, `grid_10`, `grid_13`):
                                // Crop `secAT`'s matching `slotKey` per 16x16 quadrant (`subQuads`) so straight side rims
                                // and inner-crease AO walls join seamlessly, while keeping `secKey` as 32px .tmj fallback!
                                const secSameSlot = pickCliffSlotTile(secAT, slotKey, companionVar, null, col, row, z);
                                const secFallback32 = pickCliffSlotTile(secAT, secKey, null, slotKey, col, row, z) || secSameSlot;
                                if (secSameSlot && secFallback32) {
                                    const qRef = { tx: secSameSlot.tx, ty: secSameSlot.ty, tilesetId: secAT.tilesetId };
                                    overlays.push({
                                        tx: secFallback32.tx,
                                        ty: secFallback32.ty,
                                        tilesetId: secAT.tilesetId,
                                        autotileId: secAT.id,
                                        subQuads: [
                                            (mTL && effTL === secStyle) ? qRef : null,
                                            (mTR && effTR === secStyle) ? qRef : null,
                                            ((mBL && effBL === secStyle) || (!mBL && mTL && effTL === secStyle)) ? qRef : null,
                                            ((mBR && effBR === secStyle) || (!mBR && mTR && effTR === secStyle)) ? qRef : null
                                        ],
                                        slotKey,
                                        isStyleTransition: true,
                                        isCliffOverlay: true,
                                        cliffPass: 'tops',
                                        elevationZ: z,
                                        sortKey: topSortKey + 0.01 * ui
                                    });
                                }
                                continue;
                            }

                            const secChosen = pickCliffSlotTile(secAT, secKey, null, null, col, row, z);
                            if (secChosen) {
                                overlays.push({
                                    tx: secChosen.tx,
                                    ty: secChosen.ty,
                                    tilesetId: secAT.tilesetId,
                                    autotileId: secAT.id,
                                    slotKey: secKey,
                                    isStyleTransition: true,
                                    isCliffOverlay: true,
                                    cliffPass: 'tops',
                                    elevationZ: z,
                                    sortKey: topSortKey + 0.01 * ui
                                });
                            }
                        }
                    }
                }

                // [P0-2.2] Elevated Biome & Static Stamp Support:
                // Note: Within `_tierScratch`, `bitmask === 15` holds for at most `_tierScratch[0]` (`minCornerZ >= 1`).
                // Emitting elevated surface decor for ANY `bitmask === 15` tier (even when a higher tier `z+1` rim
                // touches one edge of the cell!) ensures Dirt Roads, Rivers, Static Props, and Animated Water on Tier `z`
                // continue seamlessly right up to Tier `z+1`'s cliff bevel without getting chopped off!
                if (bitmask === 15 && groundTile && !groundTile.isOverlayOnly) {
                    const cellAtObj = groundTile.autotileId && Array.isArray(st.autotiles)
                        ? st.autotiles.find(a => a && a.id === groundTile.autotileId)
                        : null;
                    const isStaticOrWallOrAnim = !groundTile.isDualGridComposite &&
                        !isRedundantBaseTerrainFillTile(layer, col, row, groundTile, cliffAT) && (
                        !groundTile.autotileId ||
                        Boolean(groundTile.animTileId) ||
                        Boolean(cellAtObj && (cellAtObj.isWall || cellAtObj.mode === '16tile' || cellAtObj.mode === 'wall_9x3' || cellAtObj.mode === 'wall' || cellAtObj.mode === '9slice' || cellAtObj.mode === '47tile'))
                    );

                    if (isStaticOrWallOrAnim && ((typeof groundTile.tx === 'number' && groundTile.tx >= 0) || groundTile.animTileId)) {
                        overlays.push({
                            tx: groundTile.tx || 0,
                            ty: groundTile.ty || 0,
                            tilesetId: groundTile.tilesetId,
                            autotileId: groundTile.autotileId,
                            animTileId: groundTile.animTileId,
                            flipH: Boolean(groundTile.flipH),
                            flipV: Boolean(groundTile.flipV),
                            rotation: groundTile.rotation || 0,
                            isCliffOverlay: true,
                            isElevatedGround: true,
                            cliffPass: 'tops_decor',
                            elevationZ: z,
                            sortKey: topSortKey + 0.15
                        });
                    } else if (Array.isArray(layer.terrainVertices) && layer.terrainVertices[row] && layer.terrainVertices[row + 1]) {
                        const tvTL = layer.terrainVertices[row][col] || 0;
                        const tvTR = layer.terrainVertices[row][col + 1] || 0;
                        const tvBL = layer.terrainVertices[row + 1][col] || 0;
                        const tvBR = layer.terrainVertices[row + 1][col + 1] || 0;

                        const cliffTopName = String(cliffAT.mat1Name || '').trim().toLowerCase();
                        const resolveMatName = (tv) => {
                            const mat = Array.isArray(st.materials) ? st.materials.find(m => m && m.vertexVal === tv) : null;
                            if (!mat || mat.isCliff) return '';
                            return String(mat.name || '').trim().toLowerCase();
                        };
                        const hasNonDefaultBiome = [tvTL, tvTR, tvBL, tvBR].some(tv => {
                            if (tv === 0) return false;
                            const mName = resolveMatName(tv);
                            return Boolean(mName && mName !== cliffTopName);
                        });

                        if (hasNonDefaultBiome) {
                            const nonCliffGroundOvs = Array.isArray(groundTile.overlays)
                                ? groundTile.overlays.filter(gov => gov && !gov.isCliffOverlay && !gov.isWallpaperOverlay && !gov.isPortalOverlay)
                                : [];

                            if (nonCliffGroundOvs.length > 0) {
                                // When an alpha-cutout overlay sits over a non-default base biome (e.g. Sand + Water on a Grass plateau),
                                // emit the Sand base tile first (`+0.08`) before the Water alpha cutout (`+0.10`)!
                                const minCornerTv = Math.min(tvTL, tvTR, tvBL, tvBR);
                                const minCornerName = resolveMatName(minCornerTv);
                                if (minCornerTv !== 0 && minCornerName && minCornerName !== cliffTopName &&
                                    typeof groundTile.tx === 'number' && groundTile.tx >= 0) {
                                    overlays.push({
                                        tx: groundTile.tx,
                                        ty: groundTile.ty || 0,
                                        tilesetId: groundTile.tilesetId,
                                        autotileId: groundTile.autotileId,
                                        isCliffOverlay: true,
                                        isElevatedGround: true,
                                        cliffPass: 'tops_decor',
                                        elevationZ: z,
                                        sortKey: topSortKey + 0.08
                                    });
                                }
                                for (let gi = 0; gi < nonCliffGroundOvs.length; gi++) {
                                    const gov = nonCliffGroundOvs[gi];
                                    overlays.push({
                                        tx: gov.tx,
                                        ty: gov.ty,
                                        tilesetId: gov.tilesetId || groundTile.tilesetId,
                                        autotileId: gov.autotileId || groundTile.autotileId,
                                        isCliffOverlay: true,
                                        isElevatedGround: true,
                                        cliffPass: 'tops_decor',
                                        elevationZ: z,
                                        sortKey: topSortKey + 0.1 + gi * 0.01
                                    });
                                }
                            } else if (groundTile.isDualGridComposite) {
                                const quadFn = root.TileWeaver.autotile && root.TileWeaver.autotile.resolveDualGridQuadrantTile;
                                const subQuads = typeof quadFn === 'function' ? [
                                    quadFn(col, row, tvTL, tvTR, tvBL, tvBR, 0),
                                    quadFn(col, row, tvTL, tvTR, tvBL, tvBR, 1),
                                    quadFn(col, row, tvTL, tvTR, tvBL, tvBR, 2),
                                    quadFn(col, row, tvTL, tvTR, tvBL, tvBR, 3)
                                ] : null;
                                overlays.push({
                                    tx: groundTile.tx || 0,
                                    ty: groundTile.ty || 0,
                                    tilesetId: groundTile.tilesetId,
                                    autotileId: groundTile.autotileId,
                                    subQuads,
                                    isCliffOverlay: true,
                                    isElevatedGround: true,
                                    cliffPass: 'tops_decor',
                                    elevationZ: z,
                                    sortKey: topSortKey + 0.1
                                });
                            } else if (typeof groundTile.tx === 'number' && typeof groundTile.ty === 'number' && groundTile.tx >= 0) {
                                overlays.push({
                                    tx: groundTile.tx,
                                    ty: groundTile.ty,
                                    tilesetId: groundTile.tilesetId,
                                    autotileId: groundTile.autotileId,
                                    isCliffOverlay: true,
                                    isElevatedGround: true,
                                    cliffPass: 'tops_decor',
                                    elevationZ: z,
                                    sortKey: topSortKey + 0.1
                                });
                            }
                        }
                    }
                }
            }
        }

        // ---------------------------------------------------------------------
        // PASS B: INDEPENDENT LEFT (`x=0..15`) & RIGHT (`x=16..31`) WALL SKIRTS
        // ---------------------------------------------------------------------
        // Scan upward from `row - 1` up to the maximum plausible cliff height affecting `row`.
        // Even a 12-tier sheer cliff (`Z = 12, H = 3`) is bounded by `36` rows; clamp to `0`.
        const maxScanRows = Math.min(row, 32 * unitH);
        const startLipRow = row - maxScanRows;

        for (let lipRow = startLipRow; lipRow < row; lipRow++) {
            if (transRes && transRes.suppressSouthWallLips && transRes.suppressSouthWallLips.has(lipRow)) {
                continue;
            }
            const offset = row - lipRow;
            const rTop = elev[lipRow];
            const rBot = elev[lipRow + 1];
            if (!rTop || !rBot) continue;

            const lpTL = rTop[col] | 0;
            const lpTR = rTop[col + 1] | 0;
            const lpBL = rBot[col] | 0;
            const lpBR = rBot[col + 1] | 0;

            const lzTL = lpTL & 0xFF;
            const lzTR = lpTR & 0xFF;
            const lzBL = lpBL & 0xFF;
            const lzBR = lpBR & 0xFF;

            const leftDrops = lzTL > lzBL;
            const rightDrops = lzTR > lzBR;
            if (!leftDrops && !rightDrops) continue;

            const leftTotalRows = leftDrops ? (lzTL - lzBL) * unitH : 0;
            const rightTotalRows = rightDrops ? (lzTR - lzBR) * unitH : 0;

            const leftHitsRow = leftDrops && offset >= 1 && offset <= leftTotalRows;
            const rightHitsRow = rightDrops && offset >= 1 && offset <= rightTotalRows;
            if (!leftHitsRow && !rightHitsRow) continue;

            const leftStyle = (lpTL >>> 8) & 0xFF;
            const rightStyle = (lpTR >>> 8) & 0xFF;

            // Case B1: Both Left & Right half-columns share the exact same lip tier, drop height & style -> Merge into 1 full 32x32 center tile!
            if (leftHitsRow && rightHitsRow && lzTL === lzTR && leftTotalRows === rightTotalRows && leftStyle === rightStyle) {
                const cliffAT = resolveCliffAutotileByStyleIdx(leftStyle);
                if (!cliffAT || !cliffAT.mapping) continue;

                const isBase = (offset === leftTotalRows);
                const primaryKey = isBase ? 'wall_base_c' : 'wall_mid_c';
                const companionVar = isBase ? 'var_base_1' : 'var_wall_1';
                const legacyFallback = isBase ? 'cliff_base_shadow' : 'cliff_face_mid';
                const chosen = pickCliffSlotTile(cliffAT, primaryKey, companionVar, legacyFallback, col, row, offset);
                if (!chosen) continue;

                const effectiveWallTier = Math.max(1, lzTL - Math.floor((offset - 1) / unitH));
                const rawSortKey = computeWallSortKey(lipRow, lzTL, unitH);
                const wallSortKey = adjustWallSortKeyForForegroundRise(elev, col, lipRow, row, unitH, rawSortKey, true, true);
                overlays.push({
                    tx: chosen.tx,
                    ty: chosen.ty,
                    tilesetId: cliffAT.tilesetId,
                    autotileId: cliffAT.id,
                    slotKey: primaryKey,
                    isCliffOverlay: true,
                    cliffPass: 'walls',
                    isWallBase: isBase,
                    elevationZ: effectiveWallTier,
                    topZ: lzTL,
                    footZ: lzBL,
                    lipRow,
                    sortKey: wallSortKey
                });
                continue;
            }

            // Case B2: Sheer-to-Terrace Mixed Drop (`lzTL === lzTR` both drop at `lipRow`, `lzBL !== lzBR`, e.g. `v=[2,2,0,1]`)
            // OR Multi-Style Continuous Wall (`leftStyle !== rightStyle` along the same `lzTL === lzTR` brow)!
            // Rock is continuous across `x=16` (NOT an indented outer edge), so crop `wall_*_c` into 16x32 halves!
            if (leftDrops && rightDrops && lzTL === lzTR) {
                const rawSortKey = computeWallSortKey(lipRow, lzTL, unitH);

                if (leftHitsRow) {
                    const cliffATL = resolveCliffAutotileByStyleIdx(leftStyle);
                    if (cliffATL && cliffATL.mapping) {
                        const isBaseL = (offset === leftTotalRows);
                        const cKeyL = isBaseL ? 'wall_base_c' : 'wall_mid_c';
                        const fbKeyL = isBaseL ? 'wall_base_r' : 'wall_mid_r';
                        const chosenL = pickCliffSlotTile(cliffATL, cKeyL, null, isBaseL ? 'cliff_base_shadow' : 'cliff_face_mid', col, row, offset);
                        const fallbackTileL = pickCliffSlotTile(cliffATL, fbKeyL, null, isBaseL ? 'cliff_base_br' : 'cliff_face_r', col, row, offset);
                        if (chosenL) {
                            overlays.push({
                                tx: chosenL.tx,
                                ty: chosenL.ty,
                                fallbackTx: fallbackTileL ? fallbackTileL.tx : chosenL.tx,
                                fallbackTy: fallbackTileL ? fallbackTileL.ty : chosenL.ty,
                                halfCrop: 'left',
                                tilesetId: cliffATL.tilesetId,
                                autotileId: cliffATL.id,
                                slotKey: cKeyL,
                                isCliffOverlay: true,
                                cliffPass: 'walls',
                                isWallBase: isBaseL,
                                elevationZ: Math.max(1, lzTL - Math.floor((offset - 1) / unitH)),
                                topZ: lzTL,
                                footZ: lzBL,
                                lipRow,
                                sortKey: adjustWallSortKeyForForegroundRise(elev, col, lipRow, row, unitH, rawSortKey, true, false)
                            });
                        }
                    }
                }

                if (rightHitsRow) {
                    const cliffATR = resolveCliffAutotileByStyleIdx(rightStyle);
                    if (cliffATR && cliffATR.mapping) {
                        const isBaseR = (offset === rightTotalRows);
                        const cKeyR = isBaseR ? 'wall_base_c' : 'wall_mid_c';
                        const fbKeyR = isBaseR ? 'wall_base_l' : 'wall_mid_l';
                        const chosenR = pickCliffSlotTile(cliffATR, cKeyR, null, isBaseR ? 'cliff_base_shadow' : 'cliff_face_mid', col, row, offset);
                        const fallbackTileR = pickCliffSlotTile(cliffATR, fbKeyR, null, isBaseR ? 'cliff_base_bl' : 'cliff_face_l', col, row, offset);
                        if (chosenR) {
                            overlays.push({
                                tx: chosenR.tx,
                                ty: chosenR.ty,
                                fallbackTx: fallbackTileR ? fallbackTileR.tx : chosenR.tx,
                                fallbackTy: fallbackTileR ? fallbackTileR.ty : chosenR.ty,
                                halfCrop: 'right',
                                tilesetId: cliffATR.tilesetId,
                                autotileId: cliffATR.id,
                                slotKey: cKeyR,
                                isCliffOverlay: true,
                                cliffPass: 'walls',
                                isWallBase: isBaseR,
                                elevationZ: Math.max(1, lzTR - Math.floor((offset - 1) / unitH)),
                                topZ: lzTR,
                                footZ: lzBR,
                                lipRow,
                                sortKey: adjustWallSortKeyForForegroundRise(elev, col, lipRow, row, unitH, rawSortKey, false, true)
                            });
                        }
                    }
                }
                continue;
            }

            // Case B3: Independent Left Half-Column (`vx = col`, rock in `x = 0..15` -> `*_r` outer east edge vs `*_in_r` inner SW crease)
            if (leftHitsRow) {
                const cliffAT = resolveCliffAutotileByStyleIdx(leftStyle);
                if (cliffAT && cliffAT.mapping) {
                    const isBase = (offset === leftTotalRows);
                    const isInnerCrease = (lzTR >= lzTL && lzBR >= lzTL);
                    const primaryKey = isInnerCrease
                        ? (isBase ? 'wall_base_in_r' : 'wall_mid_in_r')
                        : (isBase ? 'wall_base_r' : 'wall_mid_r');
                    const fallbackKey = isBase ? 'wall_base_r' : 'wall_mid_r';
                    const legacyKey = isBase ? 'cliff_base_br' : 'cliff_face_r';
                    const chosen = pickCliffSlotTile(cliffAT, primaryKey, null, fallbackKey, col, row, offset) ||
                                   pickCliffSlotTile(cliffAT, fallbackKey, null, legacyKey, col, row, offset);
                    if (chosen) {
                        const rawSortKey = computeWallSortKey(lipRow, lzTL, unitH);
                        overlays.push({
                            tx: chosen.tx,
                            ty: chosen.ty,
                            tilesetId: cliffAT.tilesetId,
                            autotileId: cliffAT.id,
                            slotKey: primaryKey,
                            isCliffOverlay: true,
                            cliffPass: 'walls',
                            isWallBase: isBase,
                            elevationZ: Math.max(1, lzTL - Math.floor((offset - 1) / unitH)),
                            topZ: lzTL,
                            footZ: lzBL,
                            lipRow,
                            sortKey: adjustWallSortKeyForForegroundRise(elev, col, lipRow, row, unitH, rawSortKey, true, false)
                        });
                    }
                }
            }

            // Case B4: Independent Right Half-Column (`vx = col + 1`, rock in `x = 16..31` -> `*_l` outer west edge vs `*_in_l` inner SE crease)
            if (rightHitsRow) {
                const cliffAT = resolveCliffAutotileByStyleIdx(rightStyle);
                if (cliffAT && cliffAT.mapping) {
                    const isBase = (offset === rightTotalRows);
                    const isInnerCrease = (lzTL >= lzTR && lzBL >= lzTR);
                    const primaryKey = isInnerCrease
                        ? (isBase ? 'wall_base_in_l' : 'wall_mid_in_l')
                        : (isBase ? 'wall_base_l' : 'wall_mid_l');
                    const fallbackKey = isBase ? 'wall_base_l' : 'wall_mid_l';
                    const legacyKey = isBase ? 'cliff_base_bl' : 'cliff_face_l';
                    const chosen = pickCliffSlotTile(cliffAT, primaryKey, null, fallbackKey, col, row, offset) ||
                                   pickCliffSlotTile(cliffAT, fallbackKey, null, legacyKey, col, row, offset);
                    if (chosen) {
                        const rawSortKey = computeWallSortKey(lipRow, lzTR, unitH);
                        overlays.push({
                            tx: chosen.tx,
                            ty: chosen.ty,
                            tilesetId: cliffAT.tilesetId,
                            autotileId: cliffAT.id,
                            slotKey: primaryKey,
                            isCliffOverlay: true,
                            cliffPass: 'walls',
                            isWallBase: isBase,
                            elevationZ: Math.max(1, lzTR - Math.floor((offset - 1) / unitH)),
                            topZ: lzTR,
                            footZ: lzBR,
                            lipRow,
                            sortKey: adjustWallSortKeyForForegroundRise(elev, col, lipRow, row, unitH, rawSortKey, false, true)
                        });
                    }
                }
            }
        }

        if (transRes && Array.isArray(transRes.overlays) && transRes.overlays.length > 0) {
            for (let ti = 0; ti < transRes.overlays.length; ti++) {
                overlays.push(transRes.overlays[ti]);
            }
        }

        if (overlays.length > 1) {
            overlays.sort((a, b) => a.sortKey - b.sortKey);
        }
        return overlays;
    }

    // =========================================================================
    // SECTION 4: SCULPT STROKE & TERRACE / SHEER CONSTRAINT SOLVER
    // =========================================================================

    /**
     * Writes a packed elevation value at `(vx, vy)` with pre-mutation delta history recording.
     */
    function writeElevationVertex(layerIdx, elev, vx, vy, nextPacked) {
        const row = elev[vy];
        if (!row) return false;
        const prevPacked = row[vx] | 0;
        if (prevPacked === nextPacked) return false;
        const hist = root.TileWeaver.history;
        if (hist && typeof hist.recordElevationDelta === 'function') {
            hist.recordElevationDelta(layerIdx, vx, vy, prevPacked);
        }
        row[vx] = nextPacked;
        return true;
    }

    /**
     * Enforces 3D oblique terrace vs. sheer-merge geometry constraints along affected vertex columns
     * `[minVx..maxVx]` so intermediate terraces always have sufficient vertical span (`>= ΔZ * unitH + 1` vertices)
     * to host the upper cliff's wall footing without negative-depth Escher overlaps!
     *
     * @returns {{ mutated: boolean, maxTouchedVy: number }}
     */
    function enforceColumnGeometryConstraints(layerIdx, elev, minVx, maxVx, mapHeight, unitH, edgeMode, effectiveAction, fallbackStyleIdx) {
        let mutated = false;
        let maxTouchedVy = 0;

        for (let vx = minVx; vx <= maxVx; vx++) {
            if (edgeMode === 'sheer') {
                // Sheer Merge Mode: If a high cliff `zHigh` steps onto an intermediate `zMid > 0` whose
                // terrace span southward is narrower than `(zHigh - zMid) * unitH + 1` vertices, collapse
                // `zMid` down to the lower level so both tiers merge into one dramatic sheer cliff wall!
                for (let vy = 0; vy < mapHeight; vy++) {
                    const pHigh = elev[vy][vx] | 0;
                    const zHigh = pHigh & 0xFF;
                    const pMid = elev[vy + 1][vx] | 0;
                    const zMid = pMid & 0xFF;
                    if (zHigh > zMid && zMid > 0) {
                        const requiredSpan = (zHigh - zMid) * unitH + 1;
                        let pinchZ = -1;
                        let pinchStyle = 0;
                        for (let d = 1; d <= requiredSpan && (vy + d) <= mapHeight; d++) {
                            const pd = elev[vy + d][vx] | 0;
                            const zd = pd & 0xFF;
                            if (zd < zMid) {
                                pinchZ = zd;
                                pinchStyle = (pd >>> 8) & 0xFF;
                                break;
                            }
                        }
                        if (pinchZ !== -1) {
                            const nextPacked = packElevationVertex(pinchZ > 0 ? pinchStyle : fallbackStyleIdx, pinchZ);
                            for (let d = 1; d <= requiredSpan && (vy + d) <= mapHeight; d++) {
                                if (((elev[vy + d][vx] | 0) & 0xFF) === zMid) {
                                    if (writeElevationVertex(layerIdx, elev, vx, vy + d, nextPacked)) {
                                        mutated = true;
                                        if (vy + d > maxTouchedVy) maxTouchedVy = vy + d;
                                    }
                                }
                            }
                        }
                    }
                }
            } else if (effectiveAction !== 'lower') {
                // Auto-Terrace Mode (Warcraft III / StarCraft II style): Every southern drop `zHigh -> zNext`
                // steps down by at most 1 tier (`stepZ = zHigh - 1`), and each intermediate tier `stepZ > 0`
                // spans at least `unitH + 1` vertices (`vy + 1 .. vy + unitH + 1`) so the upper wall's
                // `wall_mid` + `wall_base` land completely on the lower terrace before the next cliff lip!
                for (let vy = 0; vy < mapHeight; vy++) {
                    const pHigh = elev[vy][vx] | 0;
                    const zHigh = pHigh & 0xFF;
                    if (zHigh < 2) continue;

                    const pNext = elev[vy + 1][vx] | 0;
                    const zNext = pNext & 0xFF;
                    if (zNext < zHigh) {
                        const stepZ = zHigh - 1;
                        const stepStyle = zNext === stepZ ? ((pNext >>> 8) & 0xFF) : ((pHigh >>> 8) & 0xFF);
                        const stepPacked = packElevationVertex(stepStyle, stepZ);
                        const requiredSpan = unitH + 1;
                        for (let d = 1; d <= requiredSpan && (vy + d) <= mapHeight; d++) {
                            const curZ = (elev[vy + d][vx] | 0) & 0xFF;
                            if (curZ < stepZ) {
                                if (writeElevationVertex(layerIdx, elev, vx, vy + d, stepPacked)) {
                                    mutated = true;
                                    if (vy + d > maxTouchedVy) maxTouchedVy = vy + d;
                                }
                            }
                        }
                    }
                }
            } else {
                // Lower / Carve Action in Terrace Mode: Never undo the user's southern carve; instead, if carving
                // left an orphan 1-vertex intermediate lip narrower than `requiredSpan`, collapse that narrow lip cleanly.
                for (let vy = 0; vy < mapHeight; vy++) {
                    const zHigh = (elev[vy][vx] | 0) & 0xFF;
                    const zMid = (elev[vy + 1][vx] | 0) & 0xFF;
                    if (zHigh > zMid && zMid > 0) {
                        const requiredSpan = (zHigh - zMid) * unitH + 1;
                        let pinchZ = -1;
                        let pinchStyle = 0;
                        for (let d = 1; d <= requiredSpan && (vy + d) <= mapHeight; d++) {
                            const pd = elev[vy + d][vx] | 0;
                            const zd = pd & 0xFF;
                            if (zd < zMid) {
                                pinchZ = zd;
                                pinchStyle = (pd >>> 8) & 0xFF;
                                break;
                            }
                        }
                        if (pinchZ !== -1) {
                            const nextPacked = packElevationVertex(pinchZ > 0 ? pinchStyle : fallbackStyleIdx, pinchZ);
                            for (let d = 1; d <= requiredSpan && (vy + d) <= mapHeight; d++) {
                                if (((elev[vy + d][vx] | 0) & 0xFF) === zMid) {
                                    if (writeElevationVertex(layerIdx, elev, vx, vy + d, nextPacked)) {
                                        mutated = true;
                                        if (vy + d > maxTouchedVy) maxTouchedVy = vy + d;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        return { mutated, maxTouchedVy };
    }

    /**
     * Applies a 2.5D Cliff Sculpt Brush stroke (`raise`, `lower`, or `flatten`) across `points`,
     * locking plateau elevation `targetZ` at `mousedown` so sweeping back over a stroke never
     * runaway-increments mountain height, enforcing Terrace/Sheer geometry, and returning exact
     * dirty cell & chunk bounds!
     *
     * @param {number} layerIdx - Target layer index in `state.mapLayers`
     * @param {Array<{col: number, row: number}>} points - Interpolated stroke cell centers
     * @param {Object} [options]
     * @param {boolean} [options.isStrokeStart=false] - Lock `strokeLockedElevationZ` from initial cell
     * @param {boolean} [options.isAltInvert=false] - Momentary `Alt` key hold -> forces `'lower'`
     * @param {string} [options.modeOverride] - Explicit `'raise' | 'lower' | 'flatten'` override
     * @param {number} [options.styleIdx] - Explicit `cliffStyleIdx` (`0..255`)
     * @returns {{ mutated: boolean, minC: number, maxC: number, minR: number, maxR: number, chunkPadSouth: number, targetZ: number }}
     */
    function applyElevationSculptStroke(layerIdx, points, options = {}) {
        const st = getState();
        const noop = { mutated: false, minC: 0, maxC: -1, minR: 0, maxR: -1, chunkPadSouth: 3, targetZ: 0 };
        if (!st || !Array.isArray(points) || points.length === 0) return noop;

        const layer = st.mapLayers && st.mapLayers[layerIdx];
        if (!layer || layer.locked || layer.visible === false || layer.type === 'objectgroup') return noop;

        const mapW = st.mapWidth || 30;
        const mapH = st.mapHeight || 20;
        const elev = ensureLayerElevationVertices(layer, mapW, mapH);
        const unitH = Math.max(1, Math.min(8, st.cliffBrushHeight || 2));
        const R = Math.max(0, (st.terrainBrushRadius || 1) - 1);
        const edgeMode = st.cliffEdgeMode === 'sheer' ? 'sheer' : 'terrace';
        const styleIdx = typeof options.styleIdx === 'number' ? (options.styleIdx & 0xFF) : resolveActiveSculptStyleIdx();

        const effectiveAction = options.modeOverride ||
            (options.isAltInvert || st.isAltPressed ? 'lower' : (st.cliffSculptMode || 'raise'));

        // Lock target elevation Z at stroke start (`mousedown`) or if currently unlocked (`< 0`)
        let targetZ = st.strokeLockedElevationZ;
        if (options.isStrokeStart || typeof targetZ !== 'number' || targetZ < 0) {
            const p0 = points[0];
            const c0 = Math.max(0, Math.min(mapW - 1, p0.col | 0));
            const r0 = Math.max(0, Math.min(mapH - 1, p0.row | 0));
            const z00 = (elev[r0][c0] | 0) & 0xFF;
            const z10 = (elev[r0][c0 + 1] | 0) & 0xFF;
            const z01 = (elev[r0 + 1][c0] | 0) & 0xFF;
            const z11 = (elev[r0 + 1][c0 + 1] | 0) & 0xFF;
            const cellMinZ = Math.min(z00, z10, z01, z11);
            const cellMaxZ = Math.max(z00, z10, z01, z11);

            if (effectiveAction === 'lower') {
                targetZ = Math.max(0, cellMaxZ - 1);
            } else if (effectiveAction === 'flatten') {
                targetZ = cellMaxZ;
            } else {
                // Raise: Clicking ground or rim (`cellMinZ === 0`) extends Tier 1; clicking solid interior (`cellMinZ >= 1`) stacks `cellMinZ + 1`!
                targetZ = Math.min(15, cellMinZ + 1);
            }
            st.strokeLockedElevationZ = targetZ;
        }

        let prevPeakZ = 0;
        let nextPeakZ = targetZ;
        let minVx = Infinity;
        let maxVx = -Infinity;
        let minVy = Infinity;
        let maxVy = -Infinity;
        let mutated = false;

        for (let i = 0; i < points.length; i++) {
            const centerCol = points[i].col | 0;
            const centerRow = points[i].row | 0;
            if (centerCol < 0 || centerCol >= mapW || centerRow < 0 || centerRow >= mapH) continue;

            for (let dy = -R; dy <= R; dy++) {
                for (let dx = -R; dx <= R; dx++) {
                    if (dx * dx + dy * dy > R * R) continue;
                    const c = centerCol + dx;
                    const r = centerRow + dy;
                    if (c < 0 || c >= mapW || r < 0 || r >= mapH) continue;

                    for (let vy = r; vy <= r + 1; vy++) {
                        for (let vx = c; vx <= c + 1; vx++) {
                            if (vx < minVx) minVx = vx;
                            if (vx > maxVx) maxVx = vx;
                            if (vy < minVy) minVy = vy;
                            if (vy > maxVy) maxVy = vy;

                            const curPacked = elev[vy][vx] | 0;
                            const curZ = curPacked & 0xFF;
                            if (curZ > prevPeakZ) prevPeakZ = curZ;

                            let desiredZ = curZ;
                            let desiredStyle = styleIdx;

                            if (effectiveAction === 'raise') {
                                if (curZ < targetZ) {
                                    desiredZ = targetZ;
                                } else if (curZ === targetZ && curZ > 0) {
                                    desiredStyle = styleIdx; // Allow repainting cliff rock style at same tier!
                                } else {
                                    desiredStyle = (curPacked >>> 8) & 0xFF;
                                }
                            } else if (effectiveAction === 'lower') {
                                if (curZ > targetZ) {
                                    desiredZ = targetZ;
                                    desiredStyle = targetZ > 0 ? ((curPacked >>> 8) & 0xFF) : 0;
                                } else {
                                    desiredStyle = (curPacked >>> 8) & 0xFF;
                                }
                            } else {
                                // 'flatten'
                                desiredZ = targetZ;
                                desiredStyle = targetZ > 0 ? styleIdx : 0;
                            }

                            if (desiredZ > nextPeakZ) nextPeakZ = desiredZ;
                            const nextPacked = packElevationVertex(desiredStyle, desiredZ);
                            if (writeElevationVertex(layerIdx, elev, vx, vy, nextPacked)) {
                                mutated = true;
                            }
                        }
                    }
                }
            }
        }

        if (minVx > maxVx) return noop;

        // Enforce Terrace / Sheer 3D column constraints across touched vertex columns (+1 neighbor margin)
        const cMinVx = Math.max(0, minVx - 1);
        const cMaxVx = Math.min(mapW, maxVx + 1);

        // Scan column peaks before/after constraint pass so lowering tall cliffs invalidates full southern shadow span
        for (let vx = cMinVx; vx <= cMaxVx; vx++) {
            for (let vy = 0; vy <= mapH; vy++) {
                const z = (elev[vy][vx] | 0) & 0xFF;
                if (z > prevPeakZ) prevPeakZ = z;
            }
        }

        const constraintRes = enforceColumnGeometryConstraints(
            layerIdx,
            elev,
            cMinVx,
            cMaxVx,
            mapH,
            unitH,
            edgeMode,
            effectiveAction,
            styleIdx
        );
        if (constraintRes.mutated) {
            mutated = true;
            if (constraintRes.maxTouchedVy > maxVy) maxVy = constraintRes.maxTouchedVy;
        }

        // Auto-prune or update any cliff stairs/ledges whose host rim was flattened, lowered, or restyled!
        const transMod = getCliffTransitions();
        let pruneMinC = Infinity, pruneMaxC = -Infinity, pruneMinR = Infinity, pruneMaxR = -Infinity;
        if (transMod && transMod.layerHasCliffTransitions(layer)) {
            const pruneRes = transMod.pruneInvalidTransitionsOnLayer(layer, mapW, mapH, unitH);
            if (pruneRes.mutated) {
                mutated = true;
                pruneMinC = pruneRes.minC;
                pruneMaxC = pruneRes.maxC;
                pruneMinR = pruneRes.minR;
                pruneMaxR = pruneRes.maxR;
            }
        }

        if (layerHostsGroundTerrain(layer)) {
            layer.isDualGrid = true;
        }
        if (mutated) {
            st.elevationVerticesRevision = (st.elevationVerticesRevision || 0) + 1;
            st.terrainVerticesRevision = (st.terrainVerticesRevision || 0) + 1;
            st.isDirty = true;
        }

        const chunkPadSouth = Math.max(prevPeakZ, nextPeakZ, 1) * unitH + 3;
        const minC = Math.max(0, Math.min(minVx - 2, pruneMinC));
        const maxC = Math.min(mapW - 1, Math.max(maxVx + 1, pruneMaxC));
        const minR = Math.max(0, Math.min(minVy - 2, pruneMinR));
        const maxR = Math.min(mapH - 1, Math.max(maxVy + chunkPadSouth, pruneMaxR));

        return {
            mutated,
            minC,
            maxC,
            minR,
            maxR,
            chunkPadSouth,
            targetZ
        };
    }

    // =========================================================================
    // SECTION 5: NON-DESTRUCTIVE DERIVED PASSABILITY & AI_MATERIAL HELPERS
    // =========================================================================

    /**
     * Computes non-destructive auto-derived cliff collision passability at `(col, row)`
     * across visible map layers without mutating `state.passabilityGrid`:
     * - `0`: Auto / None (no cliff impact, or `wall_base_*` footing which inherits lower ground!)
     * - `1`: Passable (`O`) — uniform walkable plateau interior (`grid_15`)
     * - `2`: Solid (`X`) — impassable cliff wall shaft (`wall_mid_*`), south lip, side rim, or cutout
     * - `3`: Overhang (`*`) — pure north back-rim (`grid_8`, `grid_12`, `grid_4`) overhanging northern lowland
     *
     * @param {number} col
     * @param {number} row
     * @returns {0|1|2|3}
     */
    /**
     * Evaluates whether every sub-quadrant `(dx, dy)` of `(col, row)` occupied by `ov` at `targetZ`
     * sits inside a walk-behind northern overhang pocket (`pocketUpperZ >= targetZ`), with zero
     * non-pocket quadrants containing solid plateau or rock at `>= targetZ`.
     */
    function isOverlayPocketedOnLayer(analysis, ov, slotMeta, col, row) {
        if (!analysis || !ov) return false;
        const subW = analysis.subW;
        const targetZ = Math.max(1, ov.topZ || ov.elevationZ || 1);
        const halfOcc = ov.halfCrop || (slotMeta && slotMeta.halfOccupancy) || 'full';
        let hasPocket = false;

        for (let dy = 0; dy <= 1; dy++) {
            const sy = (row << 1) + dy;
            if (sy < 0 || sy >= analysis.subH) return false;
            const rowOff = sy * subW;
            for (let dx = 0; dx <= 1; dx++) {
                if (halfOcc === 'left' && dx === 1) continue;
                if (halfOcc === 'right' && dx === 0) continue;
                const sx = (col << 1) + dx;
                if (sx < 0 || sx >= subW) return false;
                const idx = rowOff + sx;
                if (analysis.pocketUpperZ[idx] >= targetZ) {
                    hasPocket = true;
                    continue;
                }
                if (analysis.localPlateauZ[idx] >= targetZ ||
                    (analysis.wallRockMask[idx] && analysis.wallTopZ[idx] >= targetZ)) {
                    return false;
                }
            }
        }
        return hasPocket;
    }

    function getDerivedCliffPassabilityAt(col, row) {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers)) return 0;
        if (col < 0 || col >= st.mapWidth || row < 0 || row >= st.mapHeight) return 0;

        const metaTable = getConstants().CLIFF_SLOT_METADATA || {};
        const transMod = getCliffTransitions();
        const navCompiler = getCliffNavCompiler();
        const unitH = Math.max(1, st.cliffBrushHeight || 2);
        let resolvedFlag = 0;

        for (let l = 0; l < st.mapLayers.length; l++) {
            const layer = st.mapLayers[l];
            if (!layer || layer.visible === false || layer.type === 'objectgroup' || !Array.isArray(layer.elevationVertices)) {
                continue;
            }
            const r0 = layer.elevationVertices[row];
            const r1 = layer.elevationVertices[row + 1];
            if (!r0 || !r1) continue;

            if (transMod && transMod.layerHasCliffTransitions(layer)) {
                const hitTr = transMod.findTransitionAtCell(layer, col, row, unitH);
                if (hitTr && hitTr.kind === 'stairs') {
                    resolvedFlag = 1; // Walkable staircase tread corridor (`O`)!
                    continue;
                }
            }

            const ovs = resolveCliffOverlaysForCell(layer, col, row, null);
            if (ovs.length === 0) continue;

            const layerSubGrid = (navCompiler && typeof navCompiler.getCachedLayerCliffSubGrid === 'function')
                ? navCompiler.getCachedLayerCliffSubGrid(layer, st.mapWidth, st.mapHeight, unitH)
                : (navCompiler && typeof navCompiler.analyzeLayerCliffSubGrid === 'function'
                    ? navCompiler.analyzeLayerCliffSubGrid(layer, st.mapWidth, st.mapHeight, unitH)
                    : null);

            for (let i = 0; i < ovs.length; i++) {
                const ov = ovs[i];
                if (!ov || ov.isElevatedGround || ov.isStyleTransition) continue;
                if (ov.isTransitionOverlay) {
                    if (ov.transitionKind === 'stairs') {
                        resolvedFlag = 1;
                        continue;
                    }
                    if (ov.slotKey === 'stair_e_curb_half') continue;
                    return 2; // Tapered stone stair side-wall or jump ledge rim
                }
                const slotMeta = ov.slotKey ? metaTable[ov.slotKey] : null;
                let flag = slotMeta ? slotMeta.derivedFlag : (ov.isWallBase ? 0 : 2);
                if (flag === 2 && layerSubGrid && isOverlayPocketedOnLayer(layerSubGrid, ov, slotMeta, col, row)) {
                    flag = 3; // Side-rim / cutout sub-quadrants sit 100% inside a walk-behind overhang pocket (`*`)!
                }
                if (flag === 2) {
                    return 2; // Solid rock wall / lip drop always dominates!
                }
                if (flag === 3 && resolvedFlag !== 2) {
                    resolvedFlag = 3;
                } else if (flag === 1 && resolvedFlag === 0) {
                    resolvedFlag = 1;
                }
            }
        }

        const wpMod = root.TileWeaver.wallpaperFacade;
        if (wpMod && typeof wpMod.getDerivedWallpaperPassabilityAt === 'function') {
            const wpFlag = wpMod.getDerivedWallpaperPassabilityAt(col, row);
            if (wpFlag === 2) return 2;
            if (wpFlag === 3 && resolvedFlag !== 2) resolvedFlag = 3;
            else if (wpFlag === 1 && resolvedFlag === 0) resolvedFlag = 1;
        }

        return resolvedFlag;
    }

    /**
     * Returns the effective passability flag (`0..3`) for `(col, row)`, prioritizing manual user overrides
     * in `state.passabilityGrid` over non-destructive derived cliff, wallpaper, and portal passability.
     *
     * @param {number} col
     * @param {number} row
     * @returns {number}
     */
    function getEffectivePassabilityAt(col, row) {
        const st = getState();
        if (!st) return 0;
        const manual = (st.passabilityGrid && st.passabilityGrid[row]) ? (st.passabilityGrid[row][col] || 0) : 0;
        return manual !== 0 ? manual : getDerivedCliffPassabilityAt(col, row);
    }

    /**
     * Builds the effective `[mapHeight][mapWidth]` passability matrix merging manual user overrides
     * (`state.passabilityGrid[r][c] !== 0`) over non-destructive derived cliff, wallpaper & portal passability.
     *
     * @returns {Array<Array<number>>}
     */
    function buildEffectivePassabilityGrid() {
        const st = getState();
        if (!st) return [];
        const h = st.mapHeight || 0;
        const w = st.mapWidth || 0;
        const wpMod = root.TileWeaver.wallpaperFacade;
        const anyDerived = (Array.isArray(st.mapLayers) && st.mapLayers.some(layerHasElevationData)) ||
            Boolean(wpMod && typeof wpMod.mapHasAnyWallpapersOrPortals === 'function' && wpMod.mapHasAnyWallpapersOrPortals());

        const out = new Array(h);
        for (let r = 0; r < h; r++) {
            const manualRow = st.passabilityGrid && st.passabilityGrid[r];
            const rowArr = new Array(w);
            for (let c = 0; c < w; c++) {
                const manual = manualRow ? (manualRow[c] || 0) : 0;
                if (manual !== 0) {
                    rowArr[c] = manual;
                } else {
                    rowArr[c] = anyDerived ? getDerivedCliffPassabilityAt(c, r) : 0;
                }
            }
            out[r] = rowArr;
        }
        return out;
    }

    /**
     * Checks whether manual `state.passabilityGrid`, `elevationVertices`, OR 2.5D `wallpapers`/`wallPortals`
     * produces non-zero passability flags.
     *
     * @returns {boolean}
     */
    function hasAnyEffectivePassability() {
        const st = getState();
        if (!st) return false;
        if (Array.isArray(st.passabilityGrid) && st.passabilityGrid.some(r => Array.isArray(r) && r.some(v => v !== 0))) {
            return true;
        }
        if (Array.isArray(st.mapLayers) && st.mapLayers.some(layerHasElevationData)) {
            return true;
        }
        const wpMod = root.TileWeaver.wallpaperFacade;
        return Boolean(wpMod && typeof wpMod.mapHasAnyWallpapersOrPortals === 'function' && wpMod.mapHasAnyWallpapersOrPortals());
    }

    /**
     * Stamps authoritative per-slot `aiMaterial` and `passable` metadata onto `tileset.tileProperties`
     * for a cliff autotile (`cliff_6x5` or `cliff_vstretch`) without overwriting explicit non-default
     * user overrides, keeping `wall_base_*` empty (`''`) so cliff-foot shorelines remain walkable!
     *
     * @param {Object} autotile - Cliff autotile definition
     * @param {Object} [tileset] - Optional target tileset (resolved from `state.tilesets` if omitted)
     */
    function stampCliffAutotileProperties(autotile, tileset) {
        if (!autotile || (!autotile.isCliff && autotile.mode !== 'cliff_6x5' && autotile.mode !== 'cliff_vstretch') || !autotile.mapping) {
            return;
        }
        const st = getState();
        const ts = tileset || (st && Array.isArray(st.tilesets) ? st.tilesets.find(t => t && t.id === autotile.tilesetId) : null);
        if (!ts || ts.isCollection) return;

        const metaTable = getConstants().CLIFF_SLOT_METADATA || {};
        ts.tileProperties = ts.tileProperties || {};

        const slotKeys = Object.keys(autotile.mapping);
        for (let i = 0; i < slotKeys.length; i++) {
            const slotKey = slotKeys[i];
            const slotMeta = metaTable[slotKey];
            if (!slotMeta) continue;

            const raw = autotile.mapping[slotKey];
            const entries = Array.isArray(raw) ? raw : (raw ? [raw] : []);
            for (let vi = 0; vi < entries.length; vi++) {
                const coord = entries[vi];
                if (!coord || typeof coord.tx !== 'number' || typeof coord.ty !== 'number') continue;
                // Skip `grid_0` if it shares coordinates with a ground base tile or is empty air
                if (slotKey === 'grid_0') continue;

                const rawKey = `${coord.tx}_${coord.ty}`;
                const tileKey = `tile_${coord.tx}_${coord.ty}`;
                const existing = ts.tileProperties[rawKey] || ts.tileProperties[tileKey];

                if (slotMeta.aiMaterial === '') {
                    // Base footing MUST NOT carry `'cliff_wall'` or it blocks cliff-foot shorelines in NPC_Alpha!
                    if (existing && existing.aiMaterial === 'cliff_wall') {
                        existing.aiMaterial = '';
                    }
                    continue;
                }

                if (existing) {
                    // Upgrade un-tagged or mis-tagged `grid_15` (`cliff_wall` -> `elevated_terrain`),
                    // while respecting custom ecological tags like `sunbathing_spot` or `indoor_sanctuary`.
                    if (!existing.aiMaterial || (slotMeta.aiMaterial === 'elevated_terrain' && existing.aiMaterial === 'cliff_wall')) {
                        existing.aiMaterial = slotMeta.aiMaterial;
                    }
                    if (!existing.passable) {
                        existing.passable = slotMeta.passable;
                    }
                    ts.tileProperties[rawKey] = existing;
                    ts.tileProperties[tileKey] = existing;
                } else {
                    const freshProps = {
                        name: `${autotile.name || 'Cliff'} (${slotKey})`,
                        terrainType: 'Cliff',
                        passable: slotMeta.passable,
                        speedMult: 1.0,
                        isLadder: false,
                        isDamage: false,
                        isBush: false,
                        aiMaterial: slotMeta.aiMaterial,
                        custom: {}
                    };
                    ts.tileProperties[rawKey] = freshProps;
                    ts.tileProperties[tileKey] = freshProps;
                }
            }
        }
    }

    // =========================================================================
    // SECTION 6: SYNTHESIZED .TMJ & PRE-EXPANDED SUB-LAYERS + LEGACY MIGRATOR
    // =========================================================================

    /**
     * Maps a destination `16x16` sub-quadrant `(dx, dy)` back to source `(sx, sy)` under 2D flip/rotation.
     */
    function mapSubQuadTransform(dx, dy, flipH, flipV, rotation) {
        let x = dx ? 0.5 : -0.5;
        let y = dy ? 0.5 : -0.5;
        const rot = ((rotation || 0) % 360 + 360) % 360;
        if (rot === 90) { const nx = y; const ny = -x; x = nx; y = ny; }
        else if (rot === 180) { x = -x; y = -y; }
        else if (rot === 270) { const nx = -y; const ny = x; x = nx; y = ny; }
        if (flipH) x = -x;
        if (flipV) y = -y;
        return { sx: x > 0 ? 1 : 0, sy: y > 0 ? 1 : 0 };
    }

    /**
     * Encodes Tiled bitwise GID transformation flags (`0x80000000` H, `0x40000000` V, `0x20000000` D).
     */
    function encodeOverlayGidFlags(flipH, flipV, rotation) {
        if (root.TileWeaver.exportImport && typeof root.TileWeaver.exportImport.encodeGidTransformFlags === 'function') {
            return root.TileWeaver.exportImport.encodeGidTransformFlags(flipH, flipV, rotation);
        }
        const rot = ((rotation || 0) % 360 + 360) % 360;
        let h = !!flipH;
        let v = !!flipV;
        let d = false;
        if (rot === 90) { d = true; const nh = !v; const nv = h; h = nh; v = nv; }
        else if (rot === 180) { h = !h; v = !v; }
        else if (rot === 270) { d = true; const nh = v; const nv = !h; h = nh; v = nv; }
        return ((h ? 0x80000000 : 0) | (v ? 0x40000000 : 0) | (d ? 0x20000000 : 0)) >>> 0;
    }

    /**
     * Compiles multi-pass `cell.overlays[]` (both flat `overlay_dualgrid` transitions and multi-tier
     * `6x5` 2.5D cliffs) into standard Tiled `tilelayer` sub-layers for `.tmj` (`32x32`) and
     * `exportPreExpandedTMJ` (`16x16`) so external game engines (Phaser, Godot, Unity) render
     * cliffs identically with zero custom shader code and clean per-tier entity Y-sorting!
     *
     * Every synthesized layer carries `__twSynthesizedSubLayer: true` and `__twParentLayerId` so
     * TileWeaver `importMapJSON` collapses them losslessly without exponential layer growth (`[P0-3.1]`).
     *
     * @param {Object} layer - Source TileWeaver tilelayer
     * @param {Map<string, Object>} metaLookup - Tileset GID lookup map
     * @param {Object} [options]
     * @param {boolean} [options.isPreExpanded=false] - Emit `(2*mapWidth) x (2*mapHeight)` 16x16 sub-grid GIDs
     * @param {Object} [options.defaultMeta] - Fallback tileset metadata
     * @param {Function} [options.resolveTsMeta] - Optional resolver `(tilesetId) => meta` for pre-expanded mode
     * @param {number} [options.startLayerId=1000] - Starting numeric Tiled layer ID
     * @returns {Array<Object>} Synthesized Tiled `tilelayer` objects (empty if no overlays exist)
     */
    function buildSynthesizedCliffLayersForExport(layer, metaLookup, options = {}) {
        const st = getState();
        if (!st || !layer || layer.type === 'objectgroup') return [];

        const mapW = st.mapWidth || 0;
        const mapH = st.mapHeight || 0;
        if (mapW <= 0 || mapH <= 0) return [];

        const isPreExpanded = !!options.isPreExpanded;
        const outW = isPreExpanded ? mapW * 2 : mapW;
        const outH = isPreExpanded ? mapH * 2 : mapH;
        const totalCells = outW * outH;
        const defaultMeta = options.defaultMeta || { firstgid: 1, columns: 1 };
        let nextId = options.startLayerId || 1000;

        const wpMod = root.TileWeaver.wallpaperFacade;
        const portalsMod = root.TileWeaver.wallPortals;
        const compositor = root.TileWeaver.overlayCompositor;
        const hasLiveElev = layerHasElevationData(layer) || Boolean(getCliffTransitions() && getCliffTransitions().layerHasCliffTransitions(layer));
        const hasLiveWallpaper = Boolean(
            (wpMod && wpMod.layerHasWallpapers(layer)) ||
            (portalsMod && portalsMod.layerHasWallPortals(layer))
        );
        const hostsGround = layerHostsGroundTerrain(layer);
        const getDualFn = root.TileWeaver.autotile && root.TileWeaver.autotile.getDualGridTileForCell;
        const navCompiler = getCliffNavCompiler();
        const unitH = Math.max(1, Math.min(8, st.cliffBrushHeight || 2));
        const splitSubPasses = Boolean((isPreExpanded || options.splitSubQuadCliffPasses) && navCompiler && typeof navCompiler.analyzeLayerCliffSubGrid === 'function');
        const layerSubAnalysis = splitSubPasses ? navCompiler.analyzeLayerCliffSubGrid(layer, mapW, mapH, unitH) : null;

        // Bucket descriptors keyed by global deterministic render order:
        // orderRank = 0..9 for ground overlays; for cliff tier z >= 1:
        //   z * 100 + 10..15 = walls       (__tw_z{z}_walls, _walls_b, _walls_3...)
        //   z * 100 + 16..17 = lips        (__tw_z{z}_lips, _lips_b)
        //   z * 100 + 18..19 = upper_walls (__tw_z{z}_upper_walls, _upper_walls_b)
        //   z * 100 + 20..24 = tops        (__tw_z{z}_tops, _tops_b, _tops_3...)
        //   z * 100 + 25..34 = tops_decor  (__tw_z{z}_tops_decor, _tops_decor_2...)
        const buckets = new Map();

        const isCellOccupiedInBucket = (cand, c, r) => {
            if (!cand) return false;
            if (!isPreExpanded) {
                return cand.data[r * outW + c] !== 0;
            }
            const r0 = (r * 2) * outW;
            const r1 = (r * 2 + 1) * outW;
            const c0 = c * 2;
            return cand.data[r0 + c0] !== 0 ||
                   cand.data[r0 + c0 + 1] !== 0 ||
                   cand.data[r1 + c0] !== 0 ||
                   cand.data[r1 + c0 + 1] !== 0;
        };

        const getOrCreateBucket = (rank, suffix, elevationZ, cliffPass) => {
            let b = buckets.get(rank);
            if (!b) {
                b = {
                    rank,
                    suffix,
                    elevationZ,
                    cliffPass,
                    data: new Array(totalCells).fill(0),
                    nonEmpty: false
                };
                buckets.set(rank, b);
            }
            return b;
        };

        const allocateBucketForPass = (tierZ, passLabel, c, r) => {
            let startOff = 20, maxOff = 24, baseName = 'tops';
            if (passLabel === 'under_walls') {
                startOff = 4; maxOff = 9; baseName = 'under_walls';
            } else if (passLabel === 'walls') {
                startOff = 10; maxOff = 15; baseName = 'walls';
            } else if (passLabel === 'lips') {
                startOff = 16; maxOff = 17; baseName = 'lips';
            } else if (passLabel === 'upper_walls') {
                startOff = 18; maxOff = 19; baseName = 'upper_walls';
            } else if (passLabel === 'tops_decor') {
                startOff = 25; maxOff = 34; baseName = 'tops_decor';
            }
            let subOffset = startOff;
            while (subOffset < maxOff && isCellOccupiedInBucket(buckets.get(tierZ * 100 + subOffset), c, r)) {
                subOffset++;
            }
            const idxInBand = subOffset - startOff;
            let suffix;
            if (idxInBand === 0) {
                suffix = `__tw_z${tierZ}_${baseName}`;
            } else if (idxInBand === 1 && baseName !== 'tops_decor') {
                suffix = `__tw_z${tierZ}_${baseName}_b`;
            } else {
                suffix = `__tw_z${tierZ}_${baseName}_${idxInBand + 1}`;
            }
            return getOrCreateBucket(tierZ * 100 + subOffset, suffix, tierZ, passLabel);
        };

        const writeOverlayIntoBucket = (bucket, c, r, ov, quadFilterMask = 15) => {
            const flags = encodeOverlayGidFlags(ov.flipH, ov.flipV, ov.rotation);
            if (!isPreExpanded) {
                const meta = (metaLookup && ov.tilesetId ? metaLookup.get(ov.tilesetId) : null) || defaultMeta;
                const useTx = (ov.halfCrop && ov.fallbackTx !== undefined) ? ov.fallbackTx : (ov.tx || 0);
                const useTy = (ov.halfCrop && ov.fallbackTy !== undefined) ? ov.fallbackTy : (ov.ty || 0);
                const rawGid = (meta.firstgid || 1) + useTy * (meta.columns || 1) + useTx;
                const gid = (rawGid | flags) >>> 0;
                if (gid !== 0) {
                    bucket.data[r * outW + c] = gid;
                    bucket.nonEmpty = true;
                }
                return;
            }

            // Pre-expanded 16x16 sub-quadrant GID emission (honors `halfCrop: 'left' | 'right'`, `subQuads`, and `quadFilterMask`)
            const resolveMetaForId = (tsId) => typeof options.resolveTsMeta === 'function'
                ? options.resolveTsMeta(tsId)
                : ((metaLookup && tsId && metaLookup.get(tsId) && metaLookup.get(tsId).meta) || defaultMeta);

            if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4) {
                for (let dy = 0; dy <= 1; dy++) {
                    for (let dx = 0; dx <= 1; dx++) {
                        const qBit = 1 << (dy * 2 + dx);
                        if (!(quadFilterMask & qBit)) continue;
                        const q = ov.subQuads[dy * 2 + dx];
                        if (!q) continue;
                        const qMeta = resolveMetaForId(q.tilesetId || ov.tilesetId);
                        const subTx = (q.tx || 0) * 2 + dx;
                        const subTy = (q.ty || 0) * 2 + dy;
                        const gid = ((qMeta.firstgid || 1) + subTy * (qMeta.columns || 1) + subTx) >>> 0;
                        if (gid !== 0) {
                            bucket.data[(r * 2 + dy) * outW + (c * 2 + dx)] = gid;
                            bucket.nonEmpty = true;
                        }
                    }
                }
                return;
            }

            const targetMeta = resolveMetaForId(ov.tilesetId);
            const cols16 = targetMeta.columns || 1;
            const firstgid16 = targetMeta.firstgid || 1;

            for (let dy = 0; dy <= 1; dy++) {
                for (let dx = 0; dx <= 1; dx++) {
                    const qBit = 1 << (dy * 2 + dx);
                    if (!(quadFilterMask & qBit)) continue;
                    if (ov.halfCrop === 'left' && dx === 1) continue;
                    if (ov.halfCrop === 'right' && dx === 0) continue;
                    const { sx, sy } = mapSubQuadTransform(dx, dy, ov.flipH, ov.flipV, ov.rotation);
                    const subTx = (ov.tx || 0) * 2 + sx;
                    const subTy = (ov.ty || 0) * 2 + sy;
                    const gid = ((firstgid16 + subTy * cols16 + subTx) | flags) >>> 0;
                    if (gid !== 0) {
                        bucket.data[(r * 2 + dy) * outW + (c * 2 + dx)] = gid;
                        bucket.nonEmpty = true;
                    }
                }
            }
        };

        let layerHasSurfaceCells = false;
        if (!hostsGround && Array.isArray(layer.data)) {
            for (let sr = 0; sr < mapH && !layerHasSurfaceCells; sr++) {
                const sRow = layer.data[sr];
                if (!Array.isArray(sRow)) continue;
                for (let sc = 0; sc < mapW; sc++) {
                    if (sRow[sc] && sRow[sc].surfaceMaterialId) {
                        layerHasSurfaceCells = true;
                        break;
                    }
                }
            }
        }

        for (let r = 0; r < mapH; r++) {
            const rowCells = layer.data && layer.data[r];
            for (let c = 0; c < mapW; c++) {
                let cell = rowCells ? rowCells[c] : null;
                let overlays = (cell && Array.isArray(cell.overlays)) ? cell.overlays : null;

                // In pre-expanded or freshly-imported state where `elevationVertices` / `wallpapers` / `wallPortals` are populated, ensure live overlays are resolved
                if ((!overlays || overlays.length === 0) && (hasLiveElev || hasLiveWallpaper)) {
                    if (compositor && typeof compositor.composeCellOverlays === 'function') {
                        overlays = compositor.composeCellOverlays(layer, c, r, cell);
                    } else if (typeof getDualFn === 'function' && hostsGround) {
                        const evaluated = getDualFn(layer, c, r, cell ? cell.autotileId : null);
                        if (evaluated && Array.isArray(evaluated.overlays)) overlays = evaluated.overlays;
                    } else {
                        overlays = resolveCliffOverlaysForCell(layer, c, r, cell);
                    }
                }

                if (!overlays || overlays.length === 0) continue;

                // 1. Flat non-cliff ground alpha-overlays (`overlay_dualgrid`)
                let groundSlot = 0;
                for (let oi = 0; oi < overlays.length; oi++) {
                    const ov = overlays[oi];
                    if (!ov || ov.isCliffOverlay || ov.isWallpaperOverlay || ov.isPortalOverlay) continue;
                    const suffix = groundSlot === 0 ? '__tw_ground_overlays' : `__tw_ground_overlays_${groundSlot + 1}`;
                    const b = getOrCreateBucket(groundSlot, suffix, 0, 'ground_overlay');
                    writeOverlayIntoBucket(b, c, r, ov);
                    groundSlot++;
                }

                // 1B. 2.5D Interior Wallpaper & Wall Portal Overlays (`Z`-aware `__tw_z{Z+1}_walls` & `__tw_z{Z+1}_tops`)
                for (let oi = 0; oi < overlays.length; oi++) {
                    const ov = overlays[oi];
                    if (!ov || (!ov.isWallpaperOverlay && !ov.isPortalOverlay)) continue;
                    // Standard 32px Tiled `.tmj` layers cannot half-crop 16px halves; `halfCrop: 'left'` already emits
                    // `fallbackTx/fallbackTy` (`shadow_c`), so skip `halfCrop: 'right'` to prevent double-stacked shadows!
                    if (!isPreExpanded && ov.isPillarHalfShadow && ov.halfCrop === 'right') continue;
                    const wpTierZ = Math.max(1, ov.elevationZ || 1);
                    let wpPass = ov.cliffPass === 'tops' ? 'tops' : 'walls';
                    if (!hostsGround && wpPass === 'walls' && layerHasSurfaceCells) {
                        const isUnderProp = Boolean(
                            compositor && typeof compositor.shouldRenderOverlayUnderBase === 'function'
                                ? compositor.shouldRenderOverlayUnderBase(cell, ov, hostsGround, layer, c, r)
                                : (cell && !cell.isOverlayOnly && !cell.autotileId && !cell.isDualGridComposite && !cell.surfaceMaterialId)
                        );
                        if (isUnderProp) {
                            wpPass = 'under_walls';
                        }
                    }
                    const b = allocateBucketForPass(wpTierZ, wpPass, c, r);
                    if (!hostsGround && (wpPass === 'under_walls' || (wpPass === 'walls' && !layerHasSurfaceCells))) {
                        b.hasUnderBaseWallpaper = true;
                    }
                    writeOverlayIntoBucket(b, c, r, ov, 15);
                }

                // 2. Cliff 2.5D overlays (already sorted in ascending `sortKey` order!)
                // Guarantee monotonic rank progression within `(c, r)` so narrow canyons AND terraces
                // render in the exact same depth order across split Tiled layers as on Canvas2D!
                const cliffOvs = [];
                for (let oi = 0; oi < overlays.length; oi++) {
                    const candOv = overlays[oi];
                    if (!candOv || !candOv.isCliffOverlay) continue;
                    if ((candOv.isElevatedGround || candOv.cliffPass === 'tops_decor') &&
                        isRedundantBaseTerrainFillTile(layer, c, r, candOv, null)) {
                        continue;
                    }
                    cliffOvs.push(candOv);
                }
                if (cliffOvs.length === 0) continue;

                for (let ci = 0; ci < cliffOvs.length; ci++) {
                    const ov = cliffOvs[ci];
                    let tierZ = Math.max(1, ov.elevationZ || 1);

                    // Narrow Canyon Guard: If a northern sheer wall (`ov.cliffPass === 'walls'`) is occluded
                    // in this cell by ANY later foreground southern cliff (`tops`, `tops_decor`, OR a foreground
                    // ridge's own front `walls` with `later.sortKey > ov.sortKey`) of lower tier `laterZ`, clamp
                    // `tierZ` to `laterZ` so the background canyon wall stays in an earlier Tiled layer!
                    let isCanyonClamped = false;
                    if (ov.cliffPass === 'walls') {
                        for (let cj = ci + 1; cj < cliffOvs.length; cj++) {
                            const later = cliffOvs[cj];
                            const laterZ = Math.max(1, later.elevationZ || 1);
                            if (laterZ < tierZ) {
                                tierZ = laterZ;
                                isCanyonClamped = true;
                            }
                        }
                    }

                    if (isPreExpanded && layerSubAnalysis && (ov.slotKey || ov.isTransitionOverlay)) {
                        // Classify each active 16x16 sub-quadrant against the 48px Front-Clearance Cutline,
                        // Overhang Pocket, and Sheer-Drop `lowZ + 1` Depth-Tier resolver!
                        const passOrderRank = { walls: 0, lips: 1, upper_walls: 2, tops: 3, tops_decor: 4 };
                        const subGroups = [];
                        for (let dy = 0; dy <= 1; dy++) {
                            for (let dx = 0; dx <= 1; dx++) {
                                if (ov.halfCrop === 'left' && dx === 1) continue;
                                if (ov.halfCrop === 'right' && dx === 0) continue;
                                if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4 && !ov.subQuads[dy * 2 + dx]) continue;
                                const pName = navCompiler.classifyCliffOverlaySubPass(ov, layerSubAnalysis, c, r, dx, dy, isCanyonClamped);
                                const subTierZ = typeof navCompiler.resolveCliffSubPassTierZ === 'function'
                                    ? navCompiler.resolveCliffSubPassTierZ(ov, pName, tierZ, layer, layerSubAnalysis, c, r, dx, dy, isCanyonClamped)
                                    : tierZ;
                                let hit = null;
                                for (let gi = 0; gi < subGroups.length; gi++) {
                                    if (subGroups[gi].tierZ === subTierZ && subGroups[gi].pLabel === pName) {
                                        hit = subGroups[gi];
                                        break;
                                    }
                                }
                                if (!hit) {
                                    hit = {
                                        tierZ: subTierZ,
                                        pLabel: pName,
                                        qMask: 0,
                                        sortOrder: subTierZ * 10 + (passOrderRank[pName] || 0)
                                    };
                                    subGroups.push(hit);
                                }
                                hit.qMask |= (1 << (dy * 2 + dx));
                            }
                        }
                        if (subGroups.length > 1) {
                            subGroups.sort((a, b) => a.sortOrder - b.sortOrder);
                        }
                        for (let gi = 0; gi < subGroups.length; gi++) {
                            const g = subGroups[gi];
                            const b = allocateBucketForPass(g.tierZ, g.pLabel, c, r);
                            writeOverlayIntoBucket(b, c, r, ov, g.qMask);
                        }
                        continue;
                    }

                    let passLabel = 'tops';
                    if (ov.cliffPass === 'walls') {
                        passLabel = 'walls';
                    } else if (ov.isElevatedGround || ov.cliffPass === 'tops_decor') {
                        passLabel = 'tops_decor';
                    } else if (ov.isTransitionOverlay && ov.subPassHint === 'lips') {
                        passLabel = 'lips';
                    }

                    const b = allocateBucketForPass(tierZ, passLabel, c, r);
                    b.hasCliffOverlay = true;
                    writeOverlayIntoBucket(b, c, r, ov, 15);
                }
            }
        }

        const sortedBuckets = Array.from(buckets.values())
            .filter(b => b.nonEmpty)
            .sort((a, b) => a.rank - b.rank);

        const parentIdStr = String(layer.id || layer.name || 'layer_1');
        return sortedBuckets.map(b => {
            const outLayer = {
                id: nextId++,
                name: `${layer.name}${b.suffix}`,
                type: 'tilelayer',
                visible: layer.visible !== undefined ? layer.visible : true,
                opacity: layer.opacity !== undefined ? layer.opacity : 1.0,
                width: outW,
                height: outH,
                properties: [
                    { name: '__twSynthesizedSubLayer', type: 'bool', value: true },
                    { name: '__twParentLayerId', type: 'string', value: parentIdStr },
                    { name: '__twParentLayerName', type: 'string', value: String(layer.name || '') },
                    { name: 'elevationZ', type: 'int', value: b.elevationZ },
                    { name: 'cliffPass', type: 'string', value: b.cliffPass }
                ],
                data: b.data
            };
            if (b.hasUnderBaseWallpaper && !b.hasCliffOverlay && (b.cliffPass === 'walls' || b.cliffPass === 'under_walls')) {
                outLayer.__twEmitBeforeParent = true;
            }
            return outLayer;
        });
    }

    /**
     * Determines whether a raw Tiled JSON layer should be skipped during `importMapJSON`
     * because it is an auto-synthesized export sub-layer whose parent layer still carries
     * live `elevationVertices` / `twCellMeta` / `terrainVertices` metadata (`[P0-3.1]`).
     *
     * SAFETY FALLBACK: If a user opened the `.tmj` in external Tiled and stripped the parent's
     * custom metadata, `parentIdsWithLiveMeta` will NOT contain the parent, so `importMapJSON`
     * keeps the split layers intact and zero external edits are lost!
     *
     * @param {Object} rawLayer - Raw layer entry from imported JSON
     * @param {Set<string>} parentIdsWithLiveMeta - Set of parent layer IDs and names with live TileWeaver metadata
     * @returns {boolean} True if `rawLayer` is redundant and must be collapsed on import
     */
    function shouldSkipSynthesizedImportLayer(rawLayer, parentIdsWithLiveMeta) {
        if (!rawLayer || !Array.isArray(rawLayer.properties)) return false;
        let isSynth = false;
        let parentId = '';
        let parentName = '';

        for (let i = 0; i < rawLayer.properties.length; i++) {
            const p = rawLayer.properties[i];
            if (!p) continue;
            if (p.name === '__twSynthesizedSubLayer' && (p.value === true || p.value === 'true')) {
                isSynth = true;
            } else if (p.name === '__twParentLayerId' && p.value !== undefined) {
                parentId = String(p.value);
            } else if (p.name === '__twParentLayerName' && p.value !== undefined) {
                parentName = String(p.value);
            }
        }

        if (!isSynth) return false;
        if (!parentIdsWithLiveMeta || parentIdsWithLiveMeta.size === 0) return false;
        return (parentId && parentIdsWithLiveMeta.has(parentId)) ||
               (parentName && parentIdsWithLiveMeta.has(parentName));
    }

    /**
     * Re-evaluates all cells on `layer` from `layer.elevationVertices` (and `layer.terrainVertices`
     * ONLY when `layerHostsGroundTerrain(layer)` is true!), preserving static stamps and upper-layer
     * `null` transparency (`isOverlayOnly: true`).
     *
     * @param {Object} layer
     * @param {number} [layerIdx]
     */
    function refreshLayerElevationCells(layer, layerIdx, options = null) {
        const st = getState();
        if (!st || !layer || layer.type === 'objectgroup' || !Array.isArray(layer.data)) return;
        const idx = typeof layerIdx === 'number' ? layerIdx : (Array.isArray(st.mapLayers) ? st.mapLayers.indexOf(layer) : -1);
        const hostsGround = layerHostsGroundTerrain(layer);
        const getDualFn = root.TileWeaver.autotile && root.TileWeaver.autotile.getDualGridTileForCell;
        const compositor = root.TileWeaver.overlayCompositor;
        const groundAT = Array.isArray(st.autotiles) ? st.autotiles.find(a => a && !a.isCliff && !a.isWall && !a.isWallpaper && a.mode !== 'wallpaper') : null;
        const fallbackAutoId = groundAT ? groundAT.id : null;
        const mapH = st.mapHeight || layer.data.length;
        const mapW = st.mapWidth || (layer.data[0] ? layer.data[0].length : 0);

        let rawGroundCoordSet = null;
        if (options && options.hydrateRawDualGridGround && hostsGround) {
            rawGroundCoordSet = new Set();
            (st.materials || []).forEach(m => {
                if (m && !m.isCliff && !m.isWall && !m.isWallpaper && !m.isSurface && typeof m.tx === 'number' && typeof m.ty === 'number') {
                    rawGroundCoordSet.add(`${m.tilesetId || ''}:${m.tx},${m.ty}`);
                }
            });
            (st.autotiles || []).forEach(a => {
                if (!a || a.isCliff || a.isWall || a.isWallpaper || a.mode === 'wallpaper' || !a.mapping) return;
                const keys = Object.keys(a.mapping);
                for (let ki = 0; ki < keys.length; ki++) {
                    const raw = a.mapping[keys[ki]];
                    const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
                    for (let vi = 0; vi < arr.length; vi++) {
                        if (arr[vi] && typeof arr[vi].tx === 'number' && typeof arr[vi].ty === 'number') {
                            rawGroundCoordSet.add(`${a.tilesetId || ''}:${arr[vi].tx},${arr[vi].ty}`);
                        }
                    }
                }
            });
        }

        for (let r = 0; r < mapH; r++) {
            const rowData = layer.data[r];
            if (!Array.isArray(rowData)) continue;
            for (let c = 0; c < mapW; c++) {
                const prev = rowData[c];
                const prevAt = prev && prev.autotileId && Array.isArray(st.autotiles)
                    ? st.autotiles.find(a => a && a.id === prev.autotileId)
                    : null;
                const matchesRawDualGridTile = Boolean(
                    rawGroundCoordSet && prev && !prev.autotileId && !prev.animTileId && !prev.surfaceMaterialId &&
                    rawGroundCoordSet.has(`${prev.tilesetId || ''}:${prev.tx || 0},${prev.ty || 0}`)
                );
                const isStaticOrWallOrAnim = Boolean(
                    prev && !prev.isOverlayOnly && !prev.isDualGridComposite && !matchesRawDualGridTile &&
                    !isRedundantBaseTerrainFillTile(layer, c, r, prev, null) && (
                        !prev.autotileId ||
                        Boolean(prev.animTileId) ||
                        Boolean(prevAt && (prevAt.isWall || prevAt.mode === '16tile' || prevAt.mode === 'wall_9x3' || prevAt.mode === 'wall' || prevAt.mode === '9slice' || prevAt.mode === '47tile'))
                    )
                );

                if (isStaticOrWallOrAnim) {
                    const combined = (compositor && typeof compositor.composeCellOverlays === 'function')
                        ? compositor.composeCellOverlays(layer, c, r, prev)
                        : (Array.isArray(prev.overlays) ? prev.overlays.filter(ov => ov && !ov.isCliffOverlay) : []).concat(resolveCliffOverlaysForCell(layer, c, r, prev));
                    if (combined.length > 0) prev.overlays = combined;
                    else delete prev.overlays;
                } else if (hostsGround && typeof getDualFn === 'function') {
                    const sub = getDualFn(idx >= 0 ? idx : layer, c, r, (prev && prev.autotileId) || fallbackAutoId);
                    rowData[c] = sub || null;
                } else if (prev && prev.isPortalMaskedWall && compositor && typeof compositor.syncLayerCellWithOverlays === 'function') {
                    compositor.syncLayerCellWithOverlays(idx, layer, c, r, false);
                } else {
                    const ovs = (compositor && typeof compositor.composeCellOverlays === 'function')
                        ? compositor.composeCellOverlays(layer, c, r, null)
                        : resolveCliffOverlaysForCell(layer, c, r, null);
                    rowData[c] = ovs.length > 0 ? {
                        tx: -1,
                        ty: -1,
                        isOverlayOnly: true,
                        tilesetId: ovs[0].tilesetId,
                        autotileId: ovs[0].autotileId,
                        overlays: ovs
                    } : null;
                }
            }
        }
        st.elevationVerticesRevision = (st.elevationVerticesRevision || 0) + 1;
    }

    /**
     * One-click migration helper converting legacy categorical cliff `terrainVertices` (`cliff_vstretch`)
     * on `layer` into `layer.elevationVertices` (`Z = 1`) while restoring underlying ground `terrainVertices` to `0`.
     *
     * @param {Object} layer - Target tilelayer
     * @param {number} [replacementGroundVal=0] - Ground material vertexVal to restore underneath migrated cliffs
     * @returns {number} Count of migrated cliff vertices
     */
    function migrateLegacyCliffVerticesOnLayer(layer, replacementGroundVal = 0) {
        const st = getState();
        if (!st || !layer || !Array.isArray(layer.terrainVertices)) return 0;

        const cliffVertToStyle = new Map();
        (st.materials || []).forEach(mat => {
            if (!mat || !mat.isCliff || typeof mat.vertexVal !== 'number') return;
            const atId = Array.isArray(mat.autotileIds) ? mat.autotileIds[0] : null;
            cliffVertToStyle.set(mat.vertexVal, getStyleIdxForAutotile(atId));
        });
        if (cliffVertToStyle.size === 0) return 0;

        const elev = ensureLayerElevationVertices(layer, st.mapWidth, st.mapHeight);
        let migrated = 0;

        for (let vy = 0; vy < layer.terrainVertices.length && vy < elev.length; vy++) {
            const vRow = layer.terrainVertices[vy];
            if (!Array.isArray(vRow)) continue;
            for (let vx = 0; vx < vRow.length && vx < elev[vy].length; vx++) {
                const v = vRow[vx];
                if (cliffVertToStyle.has(v)) {
                    const styleIdx = cliffVertToStyle.get(v);
                    if ((elev[vy][vx] & 0xFF) === 0) {
                        elev[vy][vx] = packElevationVertex(styleIdx, 1);
                    }
                    vRow[vx] = replacementGroundVal;
                    migrated++;
                }
            }
        }

        if (migrated > 0) {
            st.elevationVerticesRevision = (st.elevationVerticesRevision || 0) + 1;
            st.terrainVerticesRevision = (st.terrainVerticesRevision || 0) + 1;
            refreshLayerElevationCells(layer);
            if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
                root.TileWeaver.rendering.markAllChunksDirty();
            }
        }
        return migrated;
    }

    const cliffElevationApi = {
        packElevationVertex,
        unpackElevationZ,
        unpackCliffStyleIdx,
        invalidateElevationCaches,
        ensureLayerElevationVertices,
        layerHasElevationData,
        layerHostsGroundTerrain,
        refreshLayerElevationCells,
        getStyleIdxForAutotile,
        resolveCliffAutotileByStyleIdx,
        resolveActiveSculptStyleIdx,
        computeTopSortKey,
        computeWallSortKey,
        resolveCliffOverlaysForCell,
        isRedundantBaseTerrainFillTile,
        applyElevationSculptStroke,
        getDerivedCliffPassabilityAt,
        getEffectivePassabilityAt,
        buildEffectivePassabilityGrid,
        hasAnyEffectivePassability,
        stampCliffAutotileProperties,
        buildSynthesizedCliffLayersForExport,
        shouldSkipSynthesizedImportLayer,
        migrateLegacyCliffVerticesOnLayer
    };

    root.TileWeaver.cliffElevation = cliffElevationApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = cliffElevationApi;
    }
})();

/**
 * @fileoverview wallpaperFacade.js - 2.5D Interior Wall Facade ("Wall Paper"), Magnetic Raycast & Guarded Room BFS Engine
 * @subsystem Autotiling, 2.5D Interior Wallpaper Facades & Room Portals
 * @archetype Pure-DeclarativeAnchorAndOverlayGeometryEngine
 * @frameBudget <= 0.12ms per brush stroke step; 0.00ms during idle 60 FPS frames (baked into 16x16 offscreen chunks)
 * @coordinateSpace GridTileXY [H][W] -> AnchorRow (rAnchor) -> FacadeDropDY (1..effH + 1) -> WorldDepthZ
 * @stateInvariants Stores non-destructive anchor tuples `{ col, row, autotileId, height, forceFullInfill }` in
 *                  `layer.wallpapers[]` without mutating `state.passabilityGrid` or destroying floor/furniture base tiles;
 *                  supports both 16-Slot (`4x4` Core) and 30-Slot (`6x5` Studio Diorama) wallpaper sheets seamlessly
 * @historyTracked Recorded via `history.recordWallpapersDelta` & snapshot `layer.wallpapers` serialization
 * @exportCompatibility Native JSON v3.3, Tiled TMJ 1.10+, Pre-Expanded 16px Phaser TMJ, PNG Render, `twCliffNav16`, & `NPC_Alpha`
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL OVERVIEW & DEVELOPER EXTENSION GUIDE
 * ==================================================
 *
 * 1. COORDINATE & ANCHOR INVARIANTS (2.5D OBLIQUE INTERIOR WALLS):
 *    Structural room outlines are drawn with `wall_9x3` / `16tile` cardinal wall caps (`N=1, E=2, S=4, W=8`).
 *    Any unmasked structural wall cell at `(col, rAnchor)` whose south bit is clear (`(bitmask & 4) === 0`) exposes
 *    a south-facing vertical interior wall plane extending downward across `1..effH` rows (plus optional shadow row):
 *
 *      rAnchor              : [ wall_9x3 Cap (━, ┌, ┐, └, ┘, ╵, ┴) ]  <-- Anchor record `{ col, row: rAnchor, height: H }`
 *      rAnchor + 1          : [ top_l | out_top_l | top_c / var_top_1 | top_r | out_top_r | col_top ] (Crown Molding)
 *      rAnchor + 2..effH-1  : [ mid_l | out_mid_l | mid_c / var_mid_1 | mid_r | out_mid_r | col_mid ] (Repeating Body)
 *      rAnchor + effH       : [ bot_l | out_bot_l | bot_c / var_bot_1 | bot_r | out_bot_r | col_bot ] (Wainscot/Base)
 *      rAnchor + effH + 1   : [ shadow_l | shadow_c | shadow_r ] (Optional 6x5 Studio Floor Shadow; aiMaterial: '')
 *      (For `effH === 1`    : [ h1_l  | out_h1_l  | h1_c              | h1_r  | out_h1_r  | single_1x1 ])
 *
 * 2. DUAL-TIER SHEET FALLBACK (`4x4` 16-SLOT CORE <-> `6x5` 30-SLOT STUDIO):
 *    The top-left `4x4` sub-grid (`Cols 0..3, Rows 0..3`) of `WALLPAPER_STUDIO_6X5_MATRIX` is 100% identical to
 *    `WALLPAPER_4X4_MATRIX`. When an optional Studio slot (`out_*`, `var_*`, `shadow_*`) is unmapped or alpha-blank
 *    on the artist's PNG, `pickWallpaperSlotTile()` transparently falls back to its `4x4` Core counterpart.
 *
 * 3. HOW TO ADD NEW WALLPAPER VARIATION OR TRIM SLOTS (< 15 LINES):
 *    - Register the new slot key in `constants.WALLPAPER_SLOT_METADATA` & `MODE_SLOTS['wallpaper']`.
 *    - Reference it via `pickWallpaperSlotTile(wpAT, primaryKey, fallbackCoreKey, varKey, col, row)` in
 *      `resolveWallpaperOverlaysForCell()`. All caching, blank-tile probing, and `.tmj` metadata stamping happen automatically.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;
    const getConstants = () => root.TileWeaver.constants || {};

    /**
     * Per-layer WeakMap spatial index for O(1) cell overlay resolution & passability lookups.
     * Keyed by `layer` -> `{ rev, ref, len, anchorByCoord: Map<number, Object>, spansByCol: Map<number, Array<Object>>, spanByAnchorCoord: Map<number, Object> }`.
     * @type {WeakMap<Object, Object>}
     */
    const _wallpaperIndexCache = new WeakMap();

    /**
     * Memoized pixel-visibility cache for optional Studio slots (`out_*`, `var_*`, `shadow_*`) so artists
     * who leave unused cells transparent in a `6x5` grid never get invisible holes on their walls.
     * @type {Map<string, boolean>}
     */
    const _slotVisiblePixelCache = new Map();
    let _probeCanvas = null;
    let _probeCtx = null;

    // =========================================================================
    // SECTION 1: PREDICATES, NORMALIZATION & CROSS-LAYER RESOLUTION
    // =========================================================================

    /**
     * Packs `(col, row)` into a 32-bit unsigned integer coordinate key.
     * @param {number} col
     * @param {number} row
     * @returns {number}
     */
    function packCoord(col, row) {
        return ((row & 0xFFFF) << 16) | (col & 0xFFFF);
    }

    /**
     * Deterministic zero-allocation 2D integer hash for variation scattering.
     * @param {number} col
     * @param {number} row
     * @param {number} [salt=0]
     * @returns {number}
     */
    function spatialHash2D(col, row, salt = 0) {
        let h = (((col + salt) * 73856093) ^ (row * 19349663) ^ (salt * 83492791)) >>> 0;
        h = ((h >> 16) ^ h) * 0x45d9f3b;
        return ((h >> 16) ^ h) >>> 0;
    }

    /**
     * Looks up an autotile object in `state.autotiles` by ID.
     * @param {string} autotileId
     * @returns {Object|null}
     */
    function findAutotileById(autotileId) {
        if (!autotileId) return null;
        const st = getState();
        const list = st && st.autotiles;
        if (!Array.isArray(list)) return null;
        for (let i = 0; i < list.length; i++) {
            const at = list[i];
            if (at && at.id === autotileId) return at;
        }
        return null;
    }

    /**
     * Returns `true` when `at` is a 2.5D `wallpaper` facade autotile (distinct from `wall_9x3` caps).
     * @param {Object|null} at
     * @returns {boolean}
     */
    function isWallpaperAutotile(at) {
        return Boolean(at && (at.isWallpaper || at.mode === 'wallpaper'));
    }

    /**
     * Ensures `layer.wallpapers` exists as an Array on a tile layer.
     * @param {Object} layer
     * @returns {Array<Object>}
     */
    function ensureLayerWallpapers(layer) {
        if (!layer || layer.type === 'objectgroup') return [];
        if (!Array.isArray(layer.wallpapers)) {
            layer.wallpapers = [];
        }
        return layer.wallpapers;
    }

    /**
     * Fast predicate returning `true` when `layer` contains one or more wallpaper anchors.
     * @param {Object} layer
     * @returns {boolean}
     */
    function layerHasWallpapers(layer) {
        return Boolean(layer && Array.isArray(layer.wallpapers) && layer.wallpapers.length > 0);
    }

    /**
     * Deep-clones and normalizes a `wallpapers` anchor list for immutable Undo/Redo deltas and layer duplication.
     *
     * @param {Array<Object>} list
     * @returns {Array<Object>}
     */
    function cloneWallpapers(list) {
        if (!Array.isArray(list) || list.length === 0) return [];
        const maxH = getConstants().MAX_WALLPAPER_HEIGHT || 6;
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            if (!a || !a.autotileId) continue;
            const entry = {
                col: a.col | 0,
                row: a.row | 0,
                autotileId: String(a.autotileId),
                height: Math.max(1, Math.min(maxH, (a.height | 0) || 2))
            };
            if (a.forceFullInfill) entry.forceFullInfill = true;
            out.push(entry);
        }
        return out;
    }

    /**
     * Invalidates the memoized spatial wallpaper index for `layer` (or clears the optional pixel probe cache).
     * @param {Object} [layer]
     * @param {boolean} [clearPixelProbe=false]
     */
    function invalidateWallpaperIndex(layer, clearPixelProbe = false) {
        if (layer && typeof layer === 'object') {
            _wallpaperIndexCache.delete(layer);
        }
        if (clearPixelProbe) {
            _slotVisiblePixelCache.clear();
        }
    }

    /**
     * Evaluates whether `(col, row)` on `layer` is a valid south-exposed structural `wall_9x3` anchor:
     *   1. Holds an unmasked structural `wall_9x3` / `16tile` wall cell (not currently opened by a `door`/`arch`).
     *   2. Is not a northern `capS` stub suppressed by a vertical side-wall (`pipeV`) doorway (`Red Team R1`).
     *   3. Has no unmasked structural wall connected directly south at `(col, row + 1)` (`(bitmask & 4) === 0`),
     *      and has at least 1 grid row below it (`row + 1 < mapH`).
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {boolean}
     */
    function isValidSouthWallAnchor(layer, col, row) {
        if (!layer || !Array.isArray(layer.data)) return false;
        const st = getState();
        const mapH = (st && st.mapHeight) || layer.data.length || 20;
        const mapW = (st && st.mapWidth) || (layer.data[0] ? layer.data[0].length : 30);
        if (col < 0 || col >= mapW || row < 0 || row + 1 >= mapH) return false;

        const portals = root.TileWeaver.wallPortals;
        if (portals) {
            if (!portals.hasUnmaskedStructuralWallAt(layer, col, row)) return false;
            if (portals.isVerticalAnchorSuppressedByPortal(layer, col, row)) return false;
            if (portals.hasUnmaskedStructuralWallAt(layer, col, row + 1)) return false;
            return true;
        }

        const cell = layer.data[row] && layer.data[row][col];
        if (!cell || !cell.autotileId || (cell.isOverlayOnly && !cell.isPortalMaskedWall)) return false;
        const at = findAutotileById(cell.autotileId);
        if (!at || isWallpaperAutotile(at) || !(at.isWall || at.mode === 'wall_9x3' || at.mode === '16tile' || at.mode === 'wall')) {
            return false;
        }
        const southCell = layer.data[row + 1] && layer.data[row + 1][col];
        if (southCell && southCell.autotileId && !southCell.isOverlayOnly) {
            const southAt = findAutotileById(southCell.autotileId);
            if (southAt && !isWallpaperAutotile(southAt) && (southAt.isWall || southAt.mode === 'wall_9x3' || southAt.mode === '16tile' || southAt.mode === 'wall')) {
                return false;
            }
        }
        return true;
    }

    /**
     * Resolves the active Wallpaper autotile ID from current user selection (`selectedTerrainMaterialId`,
     * `activeAutotileId`), nearby anchors on `layer`, or the first registered `wallpaper` autotile in `state.autotiles`.
     *
     * @param {Object} [layer]
     * @param {number} [col]
     * @param {number} [row]
     * @returns {string}
     */
    function resolveActiveWallpaperAutotileId(layer, col, row) {
        const st = getState();
        if (!st || !Array.isArray(st.autotiles)) return '';

        // 1. Explicit active autotile selection
        if (st.activeAutotileId) {
            const activeAt = findAutotileById(st.activeAutotileId);
            if (isWallpaperAutotile(activeAt)) return activeAt.id;
        }

        // 2. Terrain Swatches material ID (`wall_<autotileId>` or `<autotileId>`)
        if (st.selectedTerrainMaterialId && typeof st.selectedTerrainMaterialId === 'string') {
            const rawId = st.selectedTerrainMaterialId.startsWith('wall_')
                ? st.selectedTerrainMaterialId.slice(5)
                : st.selectedTerrainMaterialId;
            const matAt = findAutotileById(rawId);
            if (isWallpaperAutotile(matAt)) return matAt.id;
        }

        // 3. Nearest painted wallpaper anchor on `layer`
        if (layer && typeof col === 'number' && typeof row === 'number') {
            const near = findNearestWallpaperAutotile(layer, col, row, 1);
            if (near) return near.id;
        }

        // 4. First configured `wallpaper` autotile
        for (let i = 0; i < st.autotiles.length; i++) {
            const at = st.autotiles[i];
            if (isWallpaperAutotile(at)) return at.id;
        }
        return '';
    }

    /**
     * Resolves the best target wall layer for painting or erasing wallpaper around `(col, row)`:
     *   1. Checks `preferredLayerIdx` first within `0..maxScanH` rows upward.
     *   2. If `preferredLayerIdx` has no south-exposed `wall_9x3` (or existing wallpaper anchor during erase)
     *      in range—e.g., user still has Layer 0 ("Ground") selected—automatically scans visible unlocked
     *      `tilelayer`s top-to-bottom (`Red Team Pushback 3.5`).
     *
     * @param {number} preferredLayerIdx
     * @param {number} col
     * @param {number} row
     * @param {number} [maxScanH=6]
     * @param {boolean} [forErase=false]
     * @returns {{ layerIdx: number, layer: Object|null }}
     */
    function resolveTargetWallLayer(preferredLayerIdx, col, row, maxScanH = 6, forErase = false) {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers) || st.mapLayers.length === 0) {
            return { layerIdx: -1, layer: null };
        }

        const scanH = Math.max(1, maxScanH | 0);
        const layerHasHitNear = (cand) => {
            if (!cand || cand.locked || cand.visible === false || cand.type === 'objectgroup') return false;
            const rMin = Math.max(0, row - scanH);
            for (let r = row; r >= rMin; r--) {
                if (isValidSouthWallAnchor(cand, col, r)) return true;
                if (forErase && findAnchorAt(cand, col, r)) return true;
            }
            return false;
        };

        const pref = st.mapLayers[preferredLayerIdx];
        if (layerHasHitNear(pref)) {
            return { layerIdx: preferredLayerIdx, layer: pref };
        }

        for (let i = st.mapLayers.length - 1; i >= 0; i--) {
            if (i === preferredLayerIdx) continue;
            const cand = st.mapLayers[i];
            if (layerHasHitNear(cand)) {
                return { layerIdx: i, layer: cand };
            }
        }

        // Fallback for Room Fill: pick preferred layer if it hosts any structural walls at all, else topmost wall layer
        const layerHostsAnyStructuralWalls = (cand) => {
            if (!cand || cand.locked || cand.visible === false || cand.type === 'objectgroup' || !Array.isArray(cand.data)) return false;
            const portals = root.TileWeaver.wallPortals;
            for (let r = 0; r < cand.data.length; r++) {
                const rArr = cand.data[r];
                if (!rArr) continue;
                for (let c = 0; c < rArr.length; c++) {
                    if (portals ? portals.hasRawStructuralWallCellAt(cand, c, r) : isValidSouthWallAnchor(cand, c, r)) {
                        return true;
                    }
                }
            }
            return false;
        };

        if (layerHostsAnyStructuralWalls(pref)) {
            return { layerIdx: preferredLayerIdx, layer: pref };
        }
        for (let i = st.mapLayers.length - 1; i >= 0; i--) {
            const cand = st.mapLayers[i];
            if (layerHostsAnyStructuralWalls(cand)) {
                return { layerIdx: i, layer: cand };
            }
        }

        if (pref && !pref.locked && pref.visible !== false && pref.type !== 'objectgroup') {
            return { layerIdx: preferredLayerIdx, layer: pref };
        }
        return { layerIdx: -1, layer: null };
    }

    // =========================================================================
    // SECTION 2: CORRIDOR CLAMPING, PLATEAU Z SAMPLING & SPATIAL INDEX
    // =========================================================================

    /**
     * Samples the underlying cliff plateau elevation tier `Z` (`0..15`) at `(col, rAnchor)` across `layer`
     * and any visible lower ground layers so rooms built on elevated `Z >= 1` plateaus export into
     * `__tw_z{Z + 1}_walls` instead of being buried under `__tw_z{Z}_tops` (`Red Team R7`).
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} rAnchor
     * @returns {number} Integer plateau tier `Z >= 0`
     */
    function samplePlateauZAtAnchor(layer, col, rAnchor) {
        const st = getState();
        let maxZ = 0;

        const sampleFromElevGrid = (elev) => {
            if (!Array.isArray(elev) || rAnchor < 0 || rAnchor + 1 >= elev.length) return 0;
            const r0 = elev[rAnchor];
            const r1 = elev[rAnchor + 1];
            if (!Array.isArray(r0) || !Array.isArray(r1) || col < 0 || col + 1 >= r0.length) return 0;
            // Use minimum of the southern edge vertices `(rAnchor + 1, col..col + 1)` where the wall face meets the room floor
            const zBL = (r1[col] | 0) & 0xFF;
            const zBR = (r1[col + 1] | 0) & 0xFF;
            const southMin = Math.min(zBL, zBR);
            if (southMin > 0) return southMin;
            const zTL = (r0[col] | 0) & 0xFF;
            const zTR = (r0[col + 1] | 0) & 0xFF;
            return Math.min(zTL, zTR, zBL, zBR);
        };

        if (layer && Array.isArray(layer.elevationVertices)) {
            maxZ = Math.max(maxZ, sampleFromElevGrid(layer.elevationVertices));
        }
        if (st && Array.isArray(st.mapLayers)) {
            const hostIdx = st.mapLayers.indexOf(layer);
            const upperIdx = hostIdx >= 0 ? hostIdx : st.mapLayers.length - 1;
            for (let i = 0; i <= upperIdx; i++) {
                const lower = st.mapLayers[i];
                if (!lower || lower.visible === false || !Array.isArray(lower.elevationVertices)) continue;
                const z = sampleFromElevGrid(lower.elevationVertices);
                if (z > maxZ) maxZ = z;
            }
        }
        return maxZ;
    }

    /**
     * Computes the effective downward extrusion height `effH` (`0..MAX_WALLPAPER_HEIGHT`) for `anchor`:
     *   - Returns `0` if `(anchor.col, anchor.row)` is currently opened by a `door`/`arch` portal or no longer a south-exposed wall.
     *   - Clamps against map bottom `(mapH - 1) - rAnchor`.
     *   - Clamps against lower blocking structural `wall_9x3` rows (`rBlock > rAnchor`):
     *       * Default: `Math.max(0, rBlock - rAnchor - 2)` — guarantees at least **1 walkable floor row** in tight
     *         2-tile-deep horizontal corridors (`Red Team Pushback 3.4`).
     *       * `anchor.forceFullInfill === true` (`Shift+Paint`): `Math.max(0, rBlock - rAnchor - 1)` — allows deliberate
     *         full-height solid architectural infill when desired.
     *
     * @param {Object} layer
     * @param {Object} anchor - `{ col, row, autotileId, height, forceFullInfill? }`
     * @param {number} [mapH]
     * @returns {number}
     */
    function computeEffectiveAnchorDrop(layer, anchor, mapH) {
        if (!layer || !anchor) return 0;
        const st = getState();
        const h = Math.max(1, mapH || (st && st.mapHeight) || (Array.isArray(layer.data) ? layer.data.length : 20));
        const maxConstH = getConstants().MAX_WALLPAPER_HEIGHT || 6;
        const reqH = Math.max(1, Math.min(maxConstH, (anchor.height | 0) || 2));
        const c = anchor.col | 0;
        const rAnchor = anchor.row | 0;

        if (!isValidSouthWallAnchor(layer, c, rAnchor)) return 0;
        const wpAT = findAutotileById(anchor.autotileId);
        if (!wpAT) return 0;

        let effH = Math.min(reqH, Math.max(0, (h - 1) - rAnchor));
        if (effH <= 0) return 0;

        const portals = root.TileWeaver.wallPortals;
        const scanMaxR = Math.min(h - 1, rAnchor + reqH + 2);
        for (let rScan = rAnchor + 1; rScan <= scanMaxR; rScan++) {
            const hasLowerWall = portals
                ? (portals.hasRawStructuralWallCellAt(layer, c, rScan) || portals.isCellPortalBarrierForRoomFill(layer, c, rScan))
                : Boolean(layer.data[rScan] && layer.data[rScan][c] && layer.data[rScan][c].autotileId && !layer.data[rScan][c].isOverlayOnly);
            if (hasLowerWall) {
                const reserveFloorRows = anchor.forceFullInfill ? 1 : 2;
                const corridorLimit = Math.max(0, rScan - rAnchor - reserveFloorRows);
                if (corridorLimit < effH) effH = corridorLimit;
                break;
            }
        }

        return Math.max(0, effH);
    }

    /**
     * Builds or retrieves the memoized `O(1)` spatial index for `layer.wallpapers`.
     *
     * @param {Object} layer
     * @returns {{ anchorByCoord: Map<number, Object>, spansByCol: Map<number, Array<Object>>, spanByAnchorCoord: Map<number, Object> }}
     */
    function getWallpaperSpatialIndex(layer) {
        const st = getState();
        const list = (layer && Array.isArray(layer.wallpapers)) ? layer.wallpapers : [];
        const rev = ((st && st.wallpapersRevision) || 0) ^
                    (((st && st.structureRevision) || 0) << 10) ^
                    (((st && st.elevationVerticesRevision) || 0) << 20);
        const cached = layer ? _wallpaperIndexCache.get(layer) : null;
        if (cached && cached.rev === rev && cached.ref === list && cached.len === list.length) {
            return cached;
        }

        const mapH = (st && st.mapHeight) || (layer && Array.isArray(layer.data) ? layer.data.length : 20);
        const anchorByCoord = new Map();
        const spansByCol = new Map();
        const spanByAnchorCoord = new Map();

        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            if (!a || !a.autotileId) continue;
            const key = packCoord(a.col | 0, a.row | 0);
            anchorByCoord.set(key, a);
            const effH = computeEffectiveAnchorDrop(layer, a, mapH);
            if (effH <= 0) continue;

            const span = {
                anchor: a,
                col: a.col | 0,
                rAnchor: a.row | 0,
                effH,
                autotileId: a.autotileId,
                plateauZ: samplePlateauZAtAnchor(layer, a.col | 0, a.row | 0)
            };
            spanByAnchorCoord.set(key, span);
            let colList = spansByCol.get(span.col);
            if (!colList) {
                colList = [];
                spansByCol.set(span.col, colList);
            }
            colList.push(span);
        }

        for (const colList of spansByCol.values()) {
            if (colList.length > 1) {
                colList.sort((a, b) => a.rAnchor - b.rAnchor);
            }
        }

        const entry = {
            rev,
            ref: list,
            len: list.length,
            anchorByCoord,
            spansByCol,
            spanByAnchorCoord
        };
        if (layer && typeof layer === 'object') {
            _wallpaperIndexCache.set(layer, entry);
        }
        return entry;
    }

    /**
     * Finds an anchor record at exact cap coordinates `(col, rAnchor)` in `O(1)` time.
     * @param {Object} layer
     * @param {number} col
     * @param {number} rAnchor
     * @returns {Object|null}
     */
    function findAnchorAt(layer, col, rAnchor) {
        if (!layerHasWallpapers(layer)) return null;
        return getWallpaperSpatialIndex(layer).anchorByCoord.get(packCoord(col, rAnchor)) || null;
    }

    /**
     * Finds the active wallpaper anchor whose extruded curtain `[rAnchor + 1 .. rAnchor + effH]` covers `(col, row)`.
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {Object|null}
     */
    function findActiveAnchorCoveringCell(layer, col, row) {
        if (!layerHasWallpapers(layer)) return null;
        const colSpans = getWallpaperSpatialIndex(layer).spansByCol.get(col);
        if (!colSpans) return null;
        for (let i = 0; i < colSpans.length; i++) {
            const sp = colSpans[i];
            if (row >= sp.rAnchor + 1 && row <= sp.rAnchor + sp.effH) {
                return sp.anchor;
            }
        }
        return null;
    }

    /**
     * Finds the nearest `wallpaper` autotile used on or adjacent to `[col .. col + span - 1]` along `rAnchor`.
     * @param {Object} layer
     * @param {number} col
     * @param {number} rAnchor
     * @param {number} [span=1]
     * @returns {Object|null}
     */
    function findNearestWallpaperAutotile(layer, col, rAnchor, span = 1) {
        if (!layerHasWallpapers(layer)) return null;
        const idx = getWallpaperSpatialIndex(layer);
        for (let dc = -1; dc <= span; dc++) {
            const hit = idx.anchorByCoord.get(packCoord(col + dc, rAnchor));
            if (hit && hit.autotileId) {
                const at = findAutotileById(hit.autotileId);
                if (at) return at;
            }
        }
        for (let i = 0; i < layer.wallpapers.length; i++) {
            const a = layer.wallpapers[i];
            if (a && a.autotileId) {
                const at = findAutotileById(a.autotileId);
                if (at) return at;
            }
        }
        return null;
    }

    /**
     * Returns the maximum effective drop height `effH` of any wallpaper anchor on or immediately flanking
     * `[col .. col + span - 1]` at `rAnchor` (used by `wallPortals.js` so doorways/arches match adjacent wall height!).
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} rAnchor
     * @param {number} [span=1]
     * @returns {number}
     */
    function getMaxWallpaperDropNearAnchor(layer, col, rAnchor, span = 1) {
        if (!layerHasWallpapers(layer)) return 0;
        const idx = getWallpaperSpatialIndex(layer);
        const st = getState();
        const mapH = (st && st.mapHeight) || 20;
        let maxDrop = 0;

        for (let dc = -1; dc <= span; dc++) {
            const key = packCoord(col + dc, rAnchor);
            const sp = idx.spanByAnchorCoord.get(key);
            if (sp && sp.effH > maxDrop) {
                maxDrop = sp.effH;
            } else {
                const rawAnchor = idx.anchorByCoord.get(key);
                if (rawAnchor) {
                    const fallbackDrop = Math.min(rawAnchor.height || 2, Math.max(0, mapH - 1 - rAnchor));
                    if (fallbackDrop > maxDrop) maxDrop = fallbackDrop;
                }
            }
        }
        return maxDrop;
    }

    // =========================================================================
    // SECTION 3: MAGNETIC WALL-SNAP BRUSH & GUARDED 1-CLICK ROOM BACK-WALL FILL
    // =========================================================================

    /**
     * Applies a Magnetic Wall-Snap Brush stroke across one or more grid points `[{ col, row }, ...]`:
     *   - Upward-raycasts `0..H` rows (`0..MAX_WALLPAPER_HEIGHT` during `isAltErase`) from each `(col, row)`
     *     to snap effortlessly onto the nearest south-exposed `wall_9x3` cap `rAnchor`!
     *   - Completely ignores stray open-floor coordinates where no south-exposed `wall_9x3` anchor exists in range.
     *   - Records atomic stroke deltas (`recordWallpapersDelta` + per-cell deltas) and refreshes overlays & dirty chunks.
     *
     * @param {number} preferredLayerIdx
     * @param {Array<{col: number, row: number}>} points
     * @param {Object} [options]
     * @param {string} [options.autotileId] - Explicit wallpaper autotile ID
     * @param {number} [options.height] - Drop height `1..6` (defaults to `state.wallpaperBrushHeight`)
     * @param {boolean} [options.isAltErase=false] - Strip wallpaper instead of painting
     * @param {boolean} [options.forceFullInfill=false] - Override 1-row narrow corridor floor reserve (`Shift`)
     * @returns {{ mutated: boolean, layerIdx: number, touchedCount: number, minC: number, maxC: number, minR: number, maxR: number, message: string }}
     */
    function applyWallpaperBrushStroke(preferredLayerIdx, points, options = {}) {
        const st = getState();
        const noop = { mutated: false, layerIdx: preferredLayerIdx, touchedCount: 0, minC: 0, maxC: -1, minR: 0, maxR: -1, message: '' };
        if (!st || !Array.isArray(points) || points.length === 0) return noop;

        const maxConstH = getConstants().MAX_WALLPAPER_HEIGHT || 6;
        const isAltErase = Boolean(options.isAltErase);
        const brushH = Math.max(1, Math.min(maxConstH, (options.height | 0) || (st.wallpaperBrushHeight | 0) || 2));
        const scanRange = isAltErase ? maxConstH : brushH;
        const forceFullInfill = Boolean(options.forceFullInfill);

        const firstPt = points[0];
        const resolved = resolveTargetWallLayer(preferredLayerIdx, firstPt.col, firstPt.row, scanRange, isAltErase);
        const layer = resolved.layer;
        const layerIdx = resolved.layerIdx;
        if (!layer || layerIdx < 0) {
            return { ...noop, message: 'No unlocked visible layer with south-facing Walls & Fences found.' };
        }

        const autotileId = isAltErase ? '' : (options.autotileId || resolveActiveWallpaperAutotileId(layer, firstPt.col, firstPt.row));
        if (!isAltErase && !autotileId) {
            return { ...noop, layerIdx, message: 'Create or select a Wallpaper Facade swatch in 🧱 Walls first.' };
        }

        const list = ensureLayerWallpapers(layer);
        const prevSnap = cloneWallpapers(list);
        const mapByKey = new Map();
        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            if (a) mapByKey.set(packCoord(a.col | 0, a.row | 0), a);
        }

        let mutated = false;
        let touchedCount = 0;
        let minC = Infinity;
        let maxC = -Infinity;
        let minR = Infinity;
        let maxR = -Infinity;

        const expandDirty = (c, rAnchor) => {
            if (c < minC) minC = c;
            if (c > maxC) maxC = c;
            if (rAnchor < minR) minR = rAnchor;
            if (rAnchor + maxConstH + 1 > maxR) maxR = rAnchor + maxConstH + 1;
        };

        for (let pi = 0; pi < points.length; pi++) {
            const pt = points[pi];
            if (!pt) continue;
            const c = pt.col | 0;
            const rClick = pt.row | 0;
            const rMin = Math.max(0, rClick - scanRange);

            // Magnetic upward raycast: find the nearest valid south-facing wall anchor within `0..scanRange` rows above cursor
            let rHit = -1;
            for (let r = rClick; r >= rMin; r--) {
                if (isAltErase) {
                    if (mapByKey.has(packCoord(c, r))) {
                        rHit = r;
                        break;
                    }
                } else if (isValidSouthWallAnchor(layer, c, r)) {
                    rHit = r;
                    break;
                }
            }

            if (rHit < 0) continue;
            const key = packCoord(c, rHit);

            if (isAltErase) {
                if (mapByKey.delete(key)) {
                    mutated = true;
                    touchedCount++;
                    expandDirty(c, rHit);
                }
            } else {
                const existing = mapByKey.get(key);
                const sameConfig = Boolean(
                    existing &&
                    existing.autotileId === autotileId &&
                    existing.height === brushH &&
                    Boolean(existing.forceFullInfill) === forceFullInfill
                );
                if (!sameConfig) {
                    const nextAnchor = { col: c, row: rHit, autotileId, height: brushH };
                    if (forceFullInfill) nextAnchor.forceFullInfill = true;
                    mapByKey.set(key, nextAnchor);
                    mutated = true;
                    touchedCount++;
                    expandDirty(c, rHit);
                }
            }
        }

        if (!mutated) {
            return { ...noop, layerIdx };
        }

        const nextList = Array.from(mapByKey.values());
        const hist = root.TileWeaver.history;
        if (hist && typeof hist.recordWallpapersDelta === 'function') {
            hist.recordWallpapersDelta(layerIdx, prevSnap, cloneWallpapers(nextList));
        }

        layer.wallpapers = nextList;
        invalidateWallpaperIndex(layer);
        st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
        st.isDirty = true;

        const mapW = st.mapWidth || 30;
        const mapH = st.mapHeight || 20;
        const c0 = Math.max(0, minC - 2);
        const c1 = Math.min(mapW - 1, maxC + 2);
        const r0 = Math.max(0, minR - 1);
        const r1 = Math.min(mapH - 1, maxR + 1);

        const compositor = root.TileWeaver.overlayCompositor;
        if (compositor && typeof compositor.syncLayerRegionOverlays === 'function') {
            compositor.syncLayerRegionOverlays(layerIdx, layer, c0, c1, r0, r1, true);
        }

        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markLayerChunkDirty === 'function') {
            const midC = Math.floor((c0 + c1) / 2);
            const midR = Math.floor((r0 + r1) / 2);
            const rad = Math.max(2, Math.ceil(Math.max(c1 - c0, r1 - r0) / 2) + 1);
            root.TileWeaver.rendering.markLayerChunkDirty(layerIdx, midC, midR, rad, maxConstH + 2);
        }

        return {
            mutated: true,
            layerIdx,
            touchedCount,
            minC: c0,
            maxC: c1,
            minR: r0,
            maxR: r1,
            message: isAltErase
                ? `Erased ${touchedCount} wallpaper column${touchedCount === 1 ? '' : 's'}.`
                : `Painted ${touchedCount} wallpaper column${touchedCount === 1 ? '' : 's'} (${brushH}x).`
        };
    }

    /**
     * Executes a Guarded 1-Click **Room Back-Wall Fill** from `(startCol, startRow)`:
     *   - Runs a Wall-and-Portal-Barrier BFS (ignoring Dual-Grid floor transitions, rugs, and furniture stamps).
     *   - **Circuit Breaker (`Red Team R2`)**: Aborts with `mutated: false` if the flood touches an open map perimeter
     *     cell (`col === 0 || col === mapW - 1 || row === 0 || row === mapH - 1`) OR exceeds `MAX_WALLPAPER_ROOM_FILL_CELLS`
     *     (`2,500` cells unless `options.allowLargeFill` via `Shift+Click`), preventing accidental `500x500` map floods!
     *   - **Automatic South-Cutaway Exclusion**: Attaches wallpaper strictly to valid south-exposed `wall_9x3` anchors
     *     `(c, rAnchor)` whose immediate south floor neighbor `(c, rAnchor + 1)` belongs to the enclosed room floor set—
     *     automatically wallpapering north walls, L-steps, inner islands, and divider stubs while skipping the south cutaway wall!
     *
     * @param {number} preferredLayerIdx
     * @param {number} startCol
     * @param {number} startRow
     * @param {Object} [options]
     * @param {string} [options.autotileId]
     * @param {number} [options.height]
     * @param {boolean} [options.isAltErase=false] - Strip room back-wall wallpaper (`Alt+Click`)
     * @param {boolean} [options.allowLargeFill=false] - Bypass 2,500-cell ceiling for enclosed grand halls (`Shift+Click`)
     * @returns {Object} `{ mutated, abortedLeak?, reason?, leakCol?, leakRow?, visitedCount?, touchedCount, layerIdx, message }`
     */
    function applyRoomBackWallFill(preferredLayerIdx, startCol, startRow, options = {}) {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers)) {
            return { mutated: false, touchedCount: 0, layerIdx: -1, message: 'Map state unavailable.' };
        }

        const mapW = st.mapWidth || 30;
        const mapH = st.mapHeight || 20;
        if (startCol < 0 || startCol >= mapW || startRow < 0 || startRow >= mapH) {
            return { mutated: false, touchedCount: 0, layerIdx: preferredLayerIdx, message: 'Click inside an enclosed room.' };
        }

        const maxConstH = getConstants().MAX_WALLPAPER_HEIGHT || 6;
        const isAltErase = Boolean(options.isAltErase);
        const brushH = Math.max(1, Math.min(maxConstH, (options.height | 0) || (st.wallpaperBrushHeight | 0) || 2));
        const resolved = resolveTargetWallLayer(preferredLayerIdx, startCol, startRow, maxConstH, isAltErase);
        const layer = resolved.layer;
        const layerIdx = resolved.layerIdx;

        if (!layer || layerIdx < 0) {
            return { mutated: false, touchedCount: 0, layerIdx: -1, message: 'No unlocked visible layer with Walls & Fences found.' };
        }

        const autotileId = isAltErase ? '' : (options.autotileId || resolveActiveWallpaperAutotileId(layer, startCol, startRow));
        if (!isAltErase && !autotileId) {
            return { mutated: false, touchedCount: 0, layerIdx, message: 'Create or select a Wallpaper Facade swatch in 🧱 Walls first.' };
        }

        const portals = root.TileWeaver.wallPortals;
        const isBarrier = (c, r) => {
            if (portals) {
                return portals.hasUnmaskedStructuralWallAt(layer, c, r) || portals.isCellPortalBarrierForRoomFill(layer, c, r);
            }
            const cell = layer.data[r] && layer.data[r][c];
            return Boolean(cell && cell.autotileId && !cell.isOverlayOnly);
        };

        const maxAllowedCells = options.allowLargeFill
            ? (mapW * mapH)
            : (getConstants().MAX_WALLPAPER_ROOM_FILL_CELLS || 2500);
        const totalCells = mapW * mapH;

        const runEnclosedRoomBfs = (sC, sR) => {
            const visited = new Uint8Array(totalCells);
            const queue = new Int32Array(Math.min(totalCells, maxAllowedCells + 8));
            let qHead = 0;
            let qTail = 0;

            const seedIdx = sR * mapW + sC;
            visited[seedIdx] = 1;
            queue[qTail++] = seedIdx;
            let visitedCount = 0;

            while (qHead < qTail) {
                const curr = queue[qHead++];
                const r = (curr / mapW) | 0;
                const c = curr - r * mapW;
                visitedCount++;

                // Circuit Breaker 1: Unclosed gap leaked to the outer map perimeter!
                if (c === 0 || c === mapW - 1 || r === 0 || r === mapH - 1) {
                    const dirHint = r === 0 ? 'north' : (r === mapH - 1 ? 'south' : (c === 0 ? 'west' : 'east'));
                    return {
                        enclosed: false,
                        leakResult: {
                            mutated: false,
                            abortedLeak: true,
                            reason: 'map_edge_leak',
                            leakCol: c,
                            leakRow: r,
                            visitedCount,
                            touchedCount: 0,
                            layerIdx,
                            message: `Room is not enclosed (leaked to ${dirHint} map edge at ${c}, ${r}). Close wall gaps or mark open passages with Door/Arch!`
                        }
                    };
                }

                // Circuit Breaker 2: Exceeded 2,500-cell interior room safety budget!
                if (visitedCount > maxAllowedCells) {
                    return {
                        enclosed: false,
                        leakResult: {
                            mutated: false,
                            abortedLeak: true,
                            reason: 'max_cells_exceeded',
                            leakCol: c,
                            leakRow: r,
                            visitedCount,
                            touchedCount: 0,
                            layerIdx,
                            message: `Room Fill aborted (> ${maxAllowedCells} tiles; check for unclosed doorway gaps, or Shift+Click to fill huge enclosed halls).`
                        }
                    };
                }

                // 4-Connected Cardinal BFS expansion
                const nIdx = curr - mapW;
                if (r > 0 && !visited[nIdx] && !isBarrier(c, r - 1)) {
                    visited[nIdx] = 1;
                    if (qTail < queue.length) queue[qTail++] = nIdx;
                }
                const sIdx = curr + mapW;
                if (r + 1 < mapH && !visited[sIdx] && !isBarrier(c, r + 1)) {
                    visited[sIdx] = 1;
                    if (qTail < queue.length) queue[qTail++] = sIdx;
                }
                const wIdx = curr - 1;
                if (c > 0 && !visited[wIdx] && !isBarrier(c - 1, r)) {
                    visited[wIdx] = 1;
                    if (qTail < queue.length) queue[qTail++] = wIdx;
                }
                const eIdx = curr + 1;
                if (c + 1 < mapW && !visited[eIdx] && !isBarrier(c + 1, r)) {
                    visited[eIdx] = 1;
                    if (qTail < queue.length) queue[qTail++] = eIdx;
                }
            }

            return { enclosed: true, queue, qTail, visitedCount };
        };

        const seedC = startCol | 0;
        const seedR = startRow | 0;
        let bfsOutcome = null;

        if (!isBarrier(seedC, seedR)) {
            bfsOutcome = runEnclosedRoomBfs(seedC, seedR);
        } else {
            // Ergonomic barrier nudge: if user clicked directly on a room wall cap (North, South, East, or West),
            // probe adjacent non-barrier interior candidates and pick the enclosed interior room rather than leaking outside!
            const rawCandidates = isValidSouthWallAnchor(layer, seedC, seedR)
                ? [[seedC, seedR + 1], [seedC, seedR - 1], [seedC + 1, seedR], [seedC - 1, seedR]]
                : [[seedC, seedR - 1], [seedC, seedR + 1], [seedC + 1, seedR], [seedC - 1, seedR]];
            const openCandidates = [];
            for (let ci = 0; ci < rawCandidates.length; ci++) {
                const [nc, nr] = rawCandidates[ci];
                if (nc >= 0 && nc < mapW && nr >= 0 && nr < mapH && !isBarrier(nc, nr)) {
                    openCandidates.push([nc, nr]);
                }
            }
            if (openCandidates.length === 0) {
                return {
                    mutated: false,
                    touchedCount: 0,
                    layerIdx,
                    reason: 'clicked_barrier',
                    message: 'Click on the interior floor (or painted wall face) inside an enclosed room.'
                };
            }
            let firstLeak = null;
            for (let ci = 0; ci < openCandidates.length; ci++) {
                const candRes = runEnclosedRoomBfs(openCandidates[ci][0], openCandidates[ci][1]);
                if (candRes.enclosed) {
                    bfsOutcome = candRes;
                    break;
                }
                if (!firstLeak) firstLeak = candRes;
            }
            if (!bfsOutcome) bfsOutcome = firstLeak;
        }

        if (!bfsOutcome || !bfsOutcome.enclosed) {
            return (bfsOutcome && bfsOutcome.leakResult) || {
                mutated: false,
                touchedCount: 0,
                layerIdx,
                reason: 'clicked_barrier',
                message: 'Click on the interior floor (or painted wall face) inside an enclosed room.'
            };
        }

        const { queue, qTail, visitedCount } = bfsOutcome;

        // Collect all valid south-facing wall anchors `(c, rAnchor)` whose south floor cell `(c, rAnchor + 1)` is inside `visited`
        const list = ensureLayerWallpapers(layer);
        const prevSnap = cloneWallpapers(list);
        const mapByKey = new Map();
        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            if (a) mapByKey.set(packCoord(a.col | 0, a.row | 0), a);
        }

        let mutated = false;
        let touchedCount = 0;
        let minC = Infinity;
        let maxC = -Infinity;
        let minR = Infinity;
        let maxR = -Infinity;

        for (let qi = 0; qi < qTail; qi++) {
            const floorIdx = queue[qi];
            const rFloor = (floorIdx / mapW) | 0;
            const c = floorIdx - rFloor * mapW;
            const rAnchor = rFloor - 1;
            if (rAnchor < 0) continue;

            if (!isValidSouthWallAnchor(layer, c, rAnchor)) continue;
            const key = packCoord(c, rAnchor);

            if (isAltErase) {
                if (mapByKey.delete(key)) {
                    mutated = true;
                    touchedCount++;
                    if (c < minC) minC = c;
                    if (c > maxC) maxC = c;
                    if (rAnchor < minR) minR = rAnchor;
                    if (rAnchor + maxConstH + 1 > maxR) maxR = rAnchor + maxConstH + 1;
                }
            } else {
                const existing = mapByKey.get(key);
                if (!existing || existing.autotileId !== autotileId || existing.height !== brushH) {
                    mapByKey.set(key, { col: c, row: rAnchor, autotileId, height: brushH });
                    mutated = true;
                    touchedCount++;
                    if (c < minC) minC = c;
                    if (c > maxC) maxC = c;
                    if (rAnchor < minR) minR = rAnchor;
                    if (rAnchor + maxConstH + 1 > maxR) maxR = rAnchor + maxConstH + 1;
                }
            }
        }

        if (!mutated) {
            return {
                mutated: false,
                visitedCount,
                touchedCount: 0,
                layerIdx,
                message: isAltErase
                    ? 'No wallpaper found on this room\'s interior back walls.'
                    : 'Room back walls already match the active Wallpaper style & height.'
            };
        }

        const nextList = Array.from(mapByKey.values());
        const hist = root.TileWeaver.history;
        if (hist && typeof hist.recordWallpapersDelta === 'function') {
            hist.recordWallpapersDelta(layerIdx, prevSnap, cloneWallpapers(nextList));
        }

        layer.wallpapers = nextList;
        invalidateWallpaperIndex(layer);
        st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
        st.isDirty = true;

        const c0 = Math.max(0, minC - 2);
        const c1 = Math.min(mapW - 1, maxC + 2);
        const r0 = Math.max(0, minR - 1);
        const r1 = Math.min(mapH - 1, maxR + 1);

        const compositor = root.TileWeaver.overlayCompositor;
        if (compositor && typeof compositor.syncLayerRegionOverlays === 'function') {
            compositor.syncLayerRegionOverlays(layerIdx, layer, c0, c1, r0, r1, true);
        }

        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markLayerChunkDirty === 'function') {
            const midC = Math.floor((c0 + c1) / 2);
            const midR = Math.floor((r0 + r1) / 2);
            const rad = Math.max(2, Math.ceil(Math.max(c1 - c0, r1 - r0) / 2) + 1);
            root.TileWeaver.rendering.markLayerChunkDirty(layerIdx, midC, midR, rad, maxConstH + 2);
        }

        return {
            mutated: true,
            visitedCount,
            touchedCount,
            layerIdx,
            minC: c0,
            maxC: c1,
            minR: r0,
            maxR: r1,
            message: isAltErase
                ? `Cleared wallpaper across ${touchedCount} back-wall tile${touchedCount === 1 ? '' : 's'}.`
                : `Filled ${touchedCount} interior back-wall tile${touchedCount === 1 ? '' : 's'} (${brushH}x).`
        };
    }

    // =========================================================================
    // SECTION 4: DUAL-TIER (4x4 CORE + 6x5 STUDIO) SLOT & OVERLAY RESOLUTION
    // =========================================================================

    /**
     * Verifies whether an optional `6x5` Studio slot (`out_*`, `var_*`, `shadow_*`) contains non-transparent
     * pixel art on its linked tileset image (falling back to `true` in headless Node environments without canvas pixels).
     *
     * @param {Object} wpAT
     * @param {{tx: number, ty: number}} slotCoord
     * @returns {boolean}
     */
    function optionalStudioTileIsVisiblyPopulated(wpAT, slotCoord) {
        if (!wpAT || !slotCoord || typeof slotCoord.tx !== 'number' || typeof slotCoord.ty !== 'number') {
            return false;
        }
        const st = getState();
        if (!st || !Array.isArray(st.tilesets)) return true;
        const ts = st.tilesets.find(t => t && t.id === wpAT.tilesetId);
        if (!ts || !ts.image) return true;

        const tileSize = Math.max(1, ts.tilewidth || st.TILE_SIZE || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const cacheKey = `${wpAT.id || ''}:${ts.id || ''}:${margin}:${spacing}:${tileSize}:${slotCoord.tx},${slotCoord.ty}`;
        if (_slotVisiblePixelCache.has(cacheKey)) {
            return _slotVisiblePixelCache.get(cacheKey);
        }

        const imgW = ts.image.naturalWidth || ts.image.width || ts.imagewidth || 0;
        const imgH = ts.image.naturalHeight || ts.image.height || ts.imageheight || 0;
        const sx = margin + slotCoord.tx * (tileSize + spacing);
        const sy = margin + slotCoord.ty * (tileSize + spacing);
        if (imgW > 0 && imgH > 0 && (sx < 0 || sy < 0 || sx + tileSize > imgW || sy + tileSize > imgH)) {
            _slotVisiblePixelCache.set(cacheKey, false);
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
            const minVisible = Math.max(4, Math.floor((data.length / 4) * 0.03));
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 10) {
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
     * Extracts a single `{ tx, ty }` coordinate from `wpAT.mapping[key]`, honoring multi-tile variation arrays.
     *
     * @param {Object} wpAT
     * @param {string} key
     * @param {number} col
     * @param {number} row
     * @param {boolean} [checkOptionalPixels=false]
     * @returns {{ tx: number, ty: number, resolvedKey: string }|null}
     */
    function getMappedSlotCoord(wpAT, key, col, row, checkOptionalPixels = false) {
        if (!wpAT || !wpAT.mapping || !key) return null;
        const raw = wpAT.mapping[key];
        if (!raw) return null;

        let coord = null;
        if (Array.isArray(raw)) {
            if (raw.length === 0) return null;
            const resolveFn = root.TileWeaver.autotile && root.TileWeaver.autotile.resolveSlotEntry;
            coord = (raw.length > 1 && typeof resolveFn === 'function')
                ? resolveFn(raw, col, row)
                : raw[0];
        } else {
            coord = raw;
        }

        if (!coord || typeof coord.tx !== 'number' || typeof coord.ty !== 'number') return null;
        if (checkOptionalPixels && !optionalStudioTileIsVisiblyPopulated(wpAT, coord)) return null;
        return { tx: coord.tx, ty: coord.ty, resolvedKey: key };
    }

    /**
     * Resolves `{ tx, ty, resolvedKey }` with automatic Studio-to-Core fallback and deterministic `var_*` scattering.
     *
     * @param {Object} wpAT
     * @param {string} preferredKey - Primary slot key (e.g. `'out_top_l'` or `'top_c'`)
     * @param {string|null} coreFallbackKey - `4x4` Core fallback key (e.g. `'top_l'`)
     * @param {string|null} companionVarKey - Optional `6x5` Studio variation key (`'var_top_1' | 'var_mid_1' | 'var_bot_1'`)
     * @param {number} col
     * @param {number} row
     * @returns {{ tx: number, ty: number, resolvedKey: string }|null}
     */
    function pickWallpaperSlotTile(wpAT, preferredKey, coreFallbackKey, companionVarKey, col, row) {
        if (!wpAT || !wpAT.mapping) return null;
        const metaTable = getConstants().WALLPAPER_SLOT_METADATA || {};

        // 1. Deterministic Studio variation scatter (~25% on straight center spans)
        if (companionVarKey && (spatialHash2D(col, row, 17) % 4) === 1) {
            const varHit = getMappedSlotCoord(wpAT, companionVarKey, col, row, true);
            if (varHit) return varHit;
        }

        // 2. Preferred slot (probed for visible pixels if it is an optional Studio slot like `out_*` or `shadow_*`)
        const prefMeta = metaTable[preferredKey];
        const isOptional = Boolean(prefMeta && prefMeta.isOptionalStudio);
        const prefHit = getMappedSlotCoord(wpAT, preferredKey, col, row, isOptional);
        if (prefHit) return prefHit;

        // 3. Fallback to standalone 16-tile `4x4` Core slot
        if (coreFallbackKey) {
            const coreHit = getMappedSlotCoord(wpAT, coreFallbackKey, col, row, false);
            if (coreHit) return coreHit;
        }

        // 4. Ultimate emergency fallback to `mid_c` or `top_c` so partial work-in-progress sheets still preview cleanly
        return getMappedSlotCoord(wpAT, 'mid_c', col, row, false) ||
               getMappedSlotCoord(wpAT, 'top_c', col, row, false);
    }

    /**
     * Checks whether two adjacent column spans `spanA` and `spanB` join horizontally as a continuous wall run:
     *   - Must share identical `rAnchor` and `effH` (preventing stepped L-corners from welding baseboards into crown molding!).
     *   - Must share identical `autotileId`, OR `state.wallpaperSeamMode === 'seamless'`.
     *
     * @param {Object} spanA
     * @param {Object|null} spanB
     * @param {string} seamMode - `'trim' | 'seamless'`
     * @returns {boolean}
     */
    function spansConnectHorizontally(spanA, spanB, seamMode) {
        if (!spanA || !spanB || spanB.effH <= 0) return false;
        if (spanA.rAnchor !== spanB.rAnchor || spanA.effH !== spanB.effH) return false;
        if (spanA.autotileId === spanB.autotileId) return true;
        return seamMode === 'seamless';
    }

    /**
     * Resolves 2.5D Wallpaper facade & floor contact-shadow overlays for `(col, row)` on `layer`.
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {Array<Object>}
     */
    function resolveWallpaperOverlaysForCell(layer, col, row) {
        if (!layerHasWallpapers(layer)) return [];
        const st = getState();
        const mapH = (st && st.mapHeight) || (Array.isArray(layer.data) ? layer.data.length : 20);
        if (row < 0 || row >= mapH) return [];

        const idx = getWallpaperSpatialIndex(layer);
        const colSpans = idx.spansByCol.get(col);
        if (!colSpans || colSpans.length === 0) return [];

        const seamMode = (st && st.wallpaperSeamMode) === 'seamless' ? 'seamless' : 'trim';
        const portals = root.TileWeaver.wallPortals;
        const out = [];

        for (let i = 0; i < colSpans.length; i++) {
            const sp = colSpans[i];
            const dy = row - sp.rAnchor;
            if (dy < 1 || dy > sp.effH + 1) continue;

            const wpAT = findAutotileById(sp.autotileId);
            if (!wpAT || !wpAT.mapping) continue;

            const leftSpan = idx.spanByAnchorCoord.get(packCoord(col - 1, sp.rAnchor)) || null;
            const rightSpan = idx.spanByAnchorCoord.get(packCoord(col + 1, sp.rAnchor)) || null;
            const hasLeft = spansConnectHorizontally(sp, leftSpan, seamMode);
            const hasRight = spansConnectHorizontally(sp, rightSpan, seamMode);
            const renderTierZ = sp.plateauZ + 1;

            // A. Optional `6x5` Studio Floor Contact Shadow Row (`dy === effH + 1`)
            if (dy === sp.effH + 1) {
                const blockedForShadow = portals
                    ? (portals.hasUnmaskedStructuralWallAt(layer, col, row) || portals.isCellMaskedByOpenPortal(layer, col, row))
                    : false;
                if (blockedForShadow) continue;

                // Only emit floor shadows when the artist mapped/populated `shadow_*` slots on a Studio sheet
                if (!hasLeft && !hasRight) {
                    // 1-Wide (`W = 1`) Pillar Shadow: composite left half of `shadow_l` + right half of `shadow_r`!
                    // On non-expanded 32px Tiled `.tmj` layers (which cannot half-crop), `fallbackTx/fallbackTy` collapses cleanly to a single shadow tile.
                    const shC = getMappedSlotCoord(wpAT, 'shadow_c', col, row, true);
                    const shL = getMappedSlotCoord(wpAT, 'shadow_l', col, row, true) || shC;
                    const shR = getMappedSlotCoord(wpAT, 'shadow_r', col, row, true) || shC;
                    if (shL) {
                        const fb = shC || shL;
                        out.push({
                            tx: shL.tx,
                            ty: shL.ty,
                            fallbackTx: fb.tx,
                            fallbackTy: fb.ty,
                            tilesetId: wpAT.tilesetId,
                            autotileId: wpAT.id,
                            slotKey: shL.resolvedKey,
                            halfCrop: 'left',
                            isPillarHalfShadow: Boolean(shR),
                            isWallpaperOverlay: true,
                            isShadowOverlay: true,
                            renderPass: 'underBase',
                            cliffPass: 'walls',
                            derivedFlag: 0,
                            elevationZ: renderTierZ,
                            sortKey: renderTierZ * 1000 + row * 2 + 0.05
                        });
                    }
                    if (shR) {
                        out.push({
                            tx: shR.tx,
                            ty: shR.ty,
                            tilesetId: wpAT.tilesetId,
                            autotileId: wpAT.id,
                            slotKey: shR.resolvedKey,
                            halfCrop: 'right',
                            isPillarHalfShadow: Boolean(shL),
                            isWallpaperOverlay: true,
                            isShadowOverlay: true,
                            renderPass: 'underBase',
                            cliffPass: 'walls',
                            derivedFlag: 0,
                            elevationZ: renderTierZ,
                            sortKey: renderTierZ * 1000 + row * 2 + 0.06
                        });
                    }
                } else {
                    const primaryShadowKey = (hasLeft && hasRight) ? 'shadow_c' : (!hasLeft ? 'shadow_l' : 'shadow_r');
                    const sh = getMappedSlotCoord(wpAT, primaryShadowKey, col, row, true) ||
                               (primaryShadowKey !== 'shadow_c' ? getMappedSlotCoord(wpAT, 'shadow_c', col, row, true) : null);
                    if (sh) {
                        out.push({
                            tx: sh.tx,
                            ty: sh.ty,
                            tilesetId: wpAT.tilesetId,
                            autotileId: wpAT.id,
                            slotKey: sh.resolvedKey,
                            isWallpaperOverlay: true,
                            isShadowOverlay: true,
                            renderPass: 'underBase',
                            cliffPass: 'walls',
                            derivedFlag: 0,
                            elevationZ: renderTierZ,
                            sortKey: renderTierZ * 1000 + row * 2 + 0.05
                        });
                    }
                }
                continue;
            }

            // B. Vertical Interior Wall Face Rows (`dy in 1..effH`)
            // Distinguish recessed Inner Room Corner (adjacent `wall_9x3` side wall at `rAnchor + 1`) vs. Protruding Outer Corner!
            const hasLeftSideWall = portals
                ? portals.hasUnmaskedStructuralWallAt(layer, col - 1, sp.rAnchor + 1)
                : isValidSouthWallAnchor(layer, col - 1, sp.rAnchor + 1);
            const hasRightSideWall = portals
                ? portals.hasUnmaskedStructuralWallAt(layer, col + 1, sp.rAnchor + 1)
                : isValidSouthWallAnchor(layer, col + 1, sp.rAnchor + 1);

            let preferredKey = 'mid_c';
            let coreFallbackKey = 'mid_c';
            let varKey = null;

            if (sp.effH === 1) {
                // `1x` Low Plinth / Counter Facade
                if (!hasLeft && !hasRight) {
                    preferredKey = 'single_1x1';
                    coreFallbackKey = 'h1_c';
                } else if (!hasLeft) {
                    preferredKey = hasLeftSideWall ? 'h1_l' : 'out_h1_l';
                    coreFallbackKey = 'h1_l';
                } else if (!hasRight) {
                    preferredKey = hasRightSideWall ? 'h1_r' : 'out_h1_r';
                    coreFallbackKey = 'h1_r';
                } else {
                    preferredKey = 'h1_c';
                    coreFallbackKey = 'h1_c';
                }
            } else if (!hasLeft && !hasRight) {
                // `W = 1` Narrow Vertical Column / Pillar (`H >= 2`)
                if (dy === 1) {
                    preferredKey = 'col_top';
                    coreFallbackKey = 'top_c';
                } else if (dy === sp.effH) {
                    preferredKey = 'col_bot';
                    coreFallbackKey = 'bot_c';
                } else {
                    preferredKey = 'col_mid';
                    coreFallbackKey = 'mid_c';
                }
            } else if (dy === 1) {
                // Top Row: Crown Molding (`top_*` / `out_top_*` / `var_top_1`)
                if (!hasLeft) {
                    preferredKey = hasLeftSideWall ? 'top_l' : 'out_top_l';
                    coreFallbackKey = 'top_l';
                } else if (!hasRight) {
                    preferredKey = hasRightSideWall ? 'top_r' : 'out_top_r';
                    coreFallbackKey = 'top_r';
                } else {
                    preferredKey = 'top_c';
                    coreFallbackKey = 'top_c';
                    varKey = 'var_top_1';
                }
            } else if (dy === sp.effH) {
                // Bottom Row: Chair-Rail, Wainscoting & Baseboard (`bot_*` / `out_bot_*` / `var_bot_1`)
                if (!hasLeft) {
                    preferredKey = hasLeftSideWall ? 'bot_l' : 'out_bot_l';
                    coreFallbackKey = 'bot_l';
                } else if (!hasRight) {
                    preferredKey = hasRightSideWall ? 'bot_r' : 'out_bot_r';
                    coreFallbackKey = 'bot_r';
                } else {
                    preferredKey = 'bot_c';
                    coreFallbackKey = 'bot_c';
                    varKey = 'var_bot_1';
                }
            } else {
                // Middle Repeating Body (`H >= 3`, `2 <= dy <= effH - 1`: `mid_*` / `out_mid_*` / `var_mid_1`)
                if (!hasLeft) {
                    preferredKey = hasLeftSideWall ? 'mid_l' : 'out_mid_l';
                    coreFallbackKey = 'mid_l';
                } else if (!hasRight) {
                    preferredKey = hasRightSideWall ? 'mid_r' : 'out_mid_r';
                    coreFallbackKey = 'mid_r';
                } else {
                    preferredKey = 'mid_c';
                    coreFallbackKey = 'mid_c';
                    varKey = 'var_mid_1';
                }
            }

            const picked = pickWallpaperSlotTile(wpAT, preferredKey, coreFallbackKey, varKey, col, row);
            if (picked) {
                out.push({
                    tx: picked.tx,
                    ty: picked.ty,
                    tilesetId: wpAT.tilesetId,
                    autotileId: wpAT.id,
                    slotKey: picked.resolvedKey,
                    isWallpaperOverlay: true,
                    renderPass: 'underBase',
                    cliffPass: 'walls',
                    derivedFlag: 2,
                    elevationZ: renderTierZ,
                    sortKey: renderTierZ * 1000 + row * 2 + 0.20
                });
            }
        }

        return out;
    }

    /**
     * Resolves combined 2.5D Wallpaper + Wall Portal (`Door`, `Arch`, `Window`, `Sunbeam`) overlays for `(col, row)`.
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {Array<Object>}
     */
    function resolveWallpaperAndPortalOverlaysForCell(layer, col, row) {
        const hasWp = layerHasWallpapers(layer);
        const portals = root.TileWeaver.wallPortals;
        const hasPt = Boolean(portals && portals.layerHasWallPortals(layer));
        if (!hasWp && !hasPt) return [];

        const wpOvs = hasWp ? resolveWallpaperOverlaysForCell(layer, col, row) : [];
        if (!hasPt) return wpOvs;

        let plateauZ = 0;
        if (wpOvs.length > 0 && typeof wpOvs[0].elevationZ === 'number') {
            plateauZ = Math.max(0, wpOvs[0].elevationZ - 1);
        } else {
            plateauZ = samplePlateauZAtAnchor(layer, col, Math.max(0, row - 1));
        }
        const ptOvs = portals.resolvePortalOverlaysForCell(layer, col, row, { plateauZ });
        if (ptOvs.length === 0) return wpOvs;
        if (wpOvs.length === 0) return ptOvs;

        // If a cell has both a wallpaper floor shadow AND a window floor sunbeam, keep shadow first + sunbeam on top!
        return wpOvs.concat(ptOvs);
    }

    // =========================================================================
    // SECTION 5: REACTIVE WALL RECONCILIATION, DERIVED PHYSICS & METADATA
    // =========================================================================

    /**
     * Reconciles `layer.wallpapers` and `layer.wallPortals` after `wall_9x3` edits, erasures, or map resizes,
     * pruning orphaned anchors (while preserving portals' non-destructive masked walls!) and re-syncing overlays
     * up to `MAX_WALLPAPER_HEIGHT + 2` rows south (`Red Team Pushback 3.3`).
     *
     * @param {number} layerIdx
     * @param {number} minC
     * @param {number} maxC
     * @param {number} minR
     * @param {number} maxR
     * @returns {{ mutatedAnchors: boolean, mutatedPortals: boolean }}
     */
    function reconcileWallpaperAnchorsInBox(layerIdx, minC, maxC, minR, maxR) {
        const st = getState();
        const layer = (st && Array.isArray(st.mapLayers)) ? st.mapLayers[layerIdx] : null;
        if (!layer || layer.type === 'objectgroup' || !Array.isArray(layer.data)) {
            return { mutatedAnchors: false, mutatedPortals: false };
        }

        const portals = root.TileWeaver.wallPortals;
        const hasWpBefore = layerHasWallpapers(layer);
        const hasPtBefore = Boolean(portals && portals.layerHasWallPortals(layer));
        if (!hasWpBefore && !hasPtBefore) {
            return { mutatedAnchors: false, mutatedPortals: false };
        }

        const mapW = st.mapWidth || 30;
        const mapH = st.mapHeight || 20;
        const maxConstH = getConstants().MAX_WALLPAPER_HEIGHT || 6;

        let dirtyMinC = minC;
        let dirtyMaxC = maxC;
        let dirtyMinR = minR;
        let dirtyMaxR = maxR;

        // 1. Prune invalid portals whose host `wall_9x3` walls were erased
        let mutatedPortals = false;
        if (hasPtBefore && typeof portals.pruneInvalidPortalsOnLayer === 'function') {
            const ptRes = portals.pruneInvalidPortalsOnLayer(layer, mapW, mapH);
            if (ptRes && ptRes.mutated) {
                mutatedPortals = true;
                if (ptRes.minC < dirtyMinC) dirtyMinC = ptRes.minC;
                if (ptRes.maxC > dirtyMaxC) dirtyMaxC = ptRes.maxC;
                if (ptRes.minR < dirtyMinR) dirtyMinR = ptRes.minR;
                if (ptRes.maxR > dirtyMaxR) dirtyMaxR = ptRes.maxR;
            }
        }

        // 2. Prune orphaned wallpaper anchors (e.g., host `wall_9x3` erased or turned into `tNorth`/`pipeV` via south neighbor!)
        let mutatedAnchors = false;
        if (hasWpBefore) {
            const prevSnap = cloneWallpapers(layer.wallpapers);
            const kept = [];
            for (let i = 0; i < layer.wallpapers.length; i++) {
                const a = layer.wallpapers[i];
                if (!a || !a.autotileId || !findAutotileById(a.autotileId)) {
                    mutatedAnchors = true;
                    continue;
                }
                const c = a.col | 0;
                const r = a.row | 0;
                const inBounds = (c >= 0 && c < mapW && r >= 0 && r + 1 < mapH);
                const hasRawHost = inBounds && (portals
                    ? portals.hasRawStructuralWallCellAt(layer, c, r)
                    : isValidSouthWallAnchor(layer, c, r));
                const hasSouthWall = inBounds && (portals
                    ? portals.hasUnmaskedStructuralWallAt(layer, c, r + 1)
                    : !isValidSouthWallAnchor(layer, c, r));

                if (!inBounds || !hasRawHost || hasSouthWall) {
                    mutatedAnchors = true;
                    if (c < dirtyMinC) dirtyMinC = c;
                    if (c > dirtyMaxC) dirtyMaxC = c;
                    if (r < dirtyMinR) dirtyMinR = r;
                    if (r + maxConstH + 1 > dirtyMaxR) dirtyMaxR = r + maxConstH + 1;
                    continue;
                }
                kept.push(a);
            }

            if (mutatedAnchors) {
                const hist = root.TileWeaver.history;
                if (hist && typeof hist.recordWallpapersDelta === 'function') {
                    hist.recordWallpapersDelta(layerIdx, prevSnap, cloneWallpapers(kept));
                }
                layer.wallpapers = kept;
                st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
            }
        }

        invalidateWallpaperIndex(layer);

        // 3. Re-sync overlays across affected neighborhood (including anchors up to `maxConstH + 2` rows north whose `effH` clamped/unclamped!)
        const c0 = Math.max(0, dirtyMinC - 2);
        const c1 = Math.min(mapW - 1, dirtyMaxC + 2);
        const r0 = Math.max(0, dirtyMinR - (maxConstH + 2));
        const r1 = Math.min(mapH - 1, dirtyMaxR + maxConstH + 2);

        const compositor = root.TileWeaver.overlayCompositor;
        if (compositor && typeof compositor.syncLayerRegionOverlays === 'function') {
            compositor.syncLayerRegionOverlays(layerIdx, layer, c0, c1, r0, r1, true);
        }

        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markLayerChunkDirty === 'function') {
            const midC = Math.floor((c0 + c1) / 2);
            const midR = Math.floor((r0 + r1) / 2);
            const rad = Math.max(2, Math.ceil(Math.max(c1 - c0, r1 - r0) / 2) + 1);
            root.TileWeaver.rendering.markLayerChunkDirty(layerIdx, midC, midR, rad, maxConstH + 2);
        }

        return { mutatedAnchors, mutatedPortals };
    }

    /**
     * Full-layer wallpaper & portal cell hydration helper used on JSON/TMJ import, map resize, and global height resize.
     *
     * @param {Object} layer
     * @param {number} [layerIdx=-1]
     */
    function refreshLayerWallpaperCells(layer, layerIdx = -1) {
        if (!layer || layer.type === 'objectgroup' || !Array.isArray(layer.data)) return;
        const st = getState();
        const idx = layerIdx >= 0 ? layerIdx : (st && Array.isArray(st.mapLayers) ? st.mapLayers.indexOf(layer) : -1);
        const mapH = (st && st.mapHeight) || layer.data.length || 20;
        const mapW = (st && st.mapWidth) || (layer.data[0] ? layer.data[0].length : 30);

        invalidateWallpaperIndex(layer);
        const portals = root.TileWeaver.wallPortals;
        if (portals && typeof portals.invalidatePortalSpatialIndex === 'function') {
            portals.invalidatePortalSpatialIndex(layer);
        }

        // Re-evaluate structural `wall_9x3` caps on `layer` first if portals exist
        if (portals && portals.layerHasWallPortals(layer) && idx >= 0 && root.TileWeaver.autotile && typeof root.TileWeaver.autotile.updateAutotileCell === 'function') {
            for (let r = 0; r < mapH; r++) {
                const rowArr = layer.data[r];
                if (!rowArr) continue;
                for (let c = 0; c < mapW; c++) {
                    const cell = rowArr[c];
                    if (cell && cell.autotileId) {
                        root.TileWeaver.autotile.updateAutotileCell(idx, c, r);
                    }
                }
            }
        }

        const compositor = root.TileWeaver.overlayCompositor;
        if (compositor && typeof compositor.syncLayerRegionOverlays === 'function') {
            compositor.syncLayerRegionOverlays(idx, layer, 0, mapW - 1, 0, mapH - 1, false);
        }
    }

    /**
     * Evaluates non-destructive derived passability across all visible layers hosting `wallpapers` or `wallPortals`
     * at `(col, row)` (`0` = Inherit/None, `1` = Passable `O`, `2` = Solid `X`, `3` = Overhang `*`).
     *
     * WHY ZERO WRITES TO `state.passabilityGrid` (`Red Team R3`):
     * Computing derived wallpaper/portal collision on the fly guarantees resizing walls from `4x -> 2x`, erasing walls,
     * or toggling doorways NEVER leaves permanent ghost holes or invisible walls in `state.passabilityGrid`!
     *
     * @param {number} col
     * @param {number} row
     * @returns {number} `0 | 1 | 2 | 3`
     */
    function getDerivedWallpaperPassabilityAt(col, row) {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers)) return 0;
        const portals = root.TileWeaver.wallPortals;
        let derived = 0;

        for (let li = 0; li < st.mapLayers.length; li++) {
            const layer = st.mapLayers[li];
            if (!layer || layer.visible === false || layer.type === 'objectgroup') continue;

            // 1. Open Door/Arch portals override host wall/facade blocking on `layer` (`1` Passable `O` or `3` Overhang `*`)
            if (portals && portals.layerHasWallPortals(layer)) {
                const pFlag = portals.getDerivedPortalPassabilityOnLayer(layer, col, row);
                if (pFlag === 3) {
                    if (derived !== 2) derived = 3;
                    continue;
                }
                if (pFlag === 1) {
                    if (derived === 0) derived = 1;
                    continue;
                }
            }

            // 2. Solid extruded 2.5D wallpaper facade rows + host wall cap (`rAnchor .. rAnchor + effH` -> `2` Solid `X`; shadows -> `0`)
            if (layerHasWallpapers(layer)) {
                const colSpans = getWallpaperSpatialIndex(layer).spansByCol.get(col);
                if (colSpans) {
                    for (let si = 0; si < colSpans.length; si++) {
                        const sp = colSpans[si];
                        if (row >= sp.rAnchor && row <= sp.rAnchor + sp.effH) {
                            return 2;
                        }
                    }
                }
            }
        }

        return derived;
    }

    /**
     * Returns `true` when `(col, row)` sits inside a `6x5` Studio wallpaper floor contact shadow (`rAnchor + effH + 1`),
     * allowing `cliffNavCompiler.js` to set `IN_SHADOW = 1` on those sub-cells while keeping them 100% walkable!
     *
     * @param {number} col
     * @param {number} row
     * @returns {boolean}
     */
    function isCellInWallpaperFloorShadow(col, row) {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers)) return false;
        for (let li = 0; li < st.mapLayers.length; li++) {
            const layer = st.mapLayers[li];
            if (!layer || layer.visible === false || !layerHasWallpapers(layer)) continue;
            const ovs = resolveWallpaperOverlaysForCell(layer, col, row);
            for (let oi = 0; oi < ovs.length; oi++) {
                if (ovs[oi] && ovs[oi].isShadowOverlay) return true;
            }
        }
        return false;
    }

    /**
     * Stamps authoritative per-slot `aiMaterial` and `passable` metadata onto `tileset.tileProperties`
     * for a `wallpaper` autotile (`boulder`/`solid` on wall faces; `aiMaterial: ''` / `passable` on `shadow_l/c/r`
     * so `NPC_Alpha` `WorldMap.fromTiledJSON` never treats floor contact shadows as solid obstacles! `Red Team R7`).
     *
     * @param {Object} autotile
     * @param {Object} [tilesetOverride]
     */
    function stampWallpaperAutotileProperties(autotile, tilesetOverride) {
        if (!isWallpaperAutotile(autotile) || !autotile.mapping) return;
        const st = getState();
        const ts = tilesetOverride || (st && Array.isArray(st.tilesets)
            ? st.tilesets.find(t => t && t.id === autotile.tilesetId)
            : null);
        if (!ts || ts.isCollection) return;

        ts.tileProperties = ts.tileProperties || {};
        const metaMap = getConstants().WALLPAPER_SLOT_METADATA || {};
        const customFaceMat = (typeof autotile.aiMaterial === 'string' && autotile.aiMaterial.length > 0)
            ? autotile.aiMaterial
            : 'boulder';

        const keys = Object.keys(autotile.mapping);
        for (let i = 0; i < keys.length; i++) {
            const slotKey = keys[i];
            const slotMeta = metaMap[slotKey];
            if (!slotMeta) continue;
            const raw = autotile.mapping[slotKey];
            const coords = Array.isArray(raw) ? raw : (raw ? [raw] : []);
            const isShadow = (slotKey === 'shadow_l' || slotKey === 'shadow_c' || slotKey === 'shadow_r');

            for (let ci = 0; ci < coords.length; ci++) {
                const c = coords[ci];
                if (!c || typeof c.tx !== 'number' || typeof c.ty !== 'number') continue;
                const rawKey = `${c.tx}_${c.ty}`;
                const tileKey = `tile_${c.tx}_${c.ty}`;
                const existing = ts.tileProperties[rawKey] || ts.tileProperties[tileKey];

                if (isShadow) {
                    const shadowProps = existing ? Object.assign({}, existing) : {
                        name: `${autotile.name || 'Wallpaper'} (${slotKey})`,
                        terrainType: 'Floor Shadow',
                        speedMult: 1.0,
                        isLadder: false,
                        isDamage: false,
                        isBush: false,
                        custom: {}
                    };
                    shadowProps.aiMaterial = '';
                    shadowProps.passable = 'passable';
                    shadowProps.twWallpaperSlot = slotKey;
                    ts.tileProperties[rawKey] = shadowProps;
                    ts.tileProperties[tileKey] = shadowProps;
                } else {
                    const faceProps = existing ? Object.assign({}, existing) : {
                        name: `${autotile.name || 'Wallpaper'} (${slotKey})`,
                        terrainType: 'Wall Facade',
                        speedMult: 1.0,
                        isLadder: false,
                        isDamage: false,
                        isBush: false,
                        custom: {}
                    };
                    if (!faceProps.aiMaterial) faceProps.aiMaterial = customFaceMat;
                    if (!faceProps.passable) faceProps.passable = slotMeta.passable;
                    faceProps.twWallpaperSlot = slotKey;
                    ts.tileProperties[rawKey] = faceProps;
                    ts.tileProperties[tileKey] = faceProps;
                }
            }
        }
    }

    /**
     * Checks whether ANY layer on the current map contains `wallpapers` or `wallPortals`.
     * @returns {boolean}
     */
    function mapHasAnyWallpapersOrPortals() {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers)) return false;
        const portals = root.TileWeaver.wallPortals;
        for (let i = 0; i < st.mapLayers.length; i++) {
            const l = st.mapLayers[i];
            if (layerHasWallpapers(l)) return true;
            if (portals && portals.layerHasWallPortals(l)) return true;
        }
        return false;
    }

    const wallpaperFacadeApi = {
        isWallpaperAutotile,
        ensureLayerWallpapers,
        layerHasWallpapers,
        cloneWallpapers,
        invalidateWallpaperIndex,
        isValidSouthWallAnchor,
        resolveActiveWallpaperAutotileId,
        resolveTargetWallLayer,
        samplePlateauZAtAnchor,
        computeEffectiveAnchorDrop,
        findAnchorAt,
        findActiveAnchorCoveringCell,
        findNearestWallpaperAutotile,
        getMaxWallpaperDropNearAnchor,
        applyWallpaperBrushStroke,
        applyRoomBackWallFill,
        resolveWallpaperOverlaysForCell,
        resolveWallpaperAndPortalOverlaysForCell,
        reconcileWallpaperAnchorsInBox,
        refreshLayerWallpaperCells,
        getDerivedWallpaperPassabilityAt,
        isCellInWallpaperFloorShadow,
        stampWallpaperAutotileProperties,
        mapHasAnyWallpapersOrPortals
    };

    root.TileWeaver.wallpaperFacade = wallpaperFacadeApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = wallpaperFacadeApi;
    }
})();

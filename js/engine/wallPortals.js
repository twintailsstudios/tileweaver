/**
 * @fileoverview wallPortals.js - Non-Destructive 2.5D Wall Portals (Doors, Arches, Windows & Floor Sunbeams)
 * @subsystem Autotiling, 2.5D Interior Wallpaper Facades & Room Portals
 * @archetype Pure-GeometryAndProceduralCompanionEngine
 * @frameBudget <= 0.05ms per discrete click; 0.00ms during idle 60 FPS frames (baked into 16x16 offscreen chunks)
 * @coordinateSpace GridTileXY [H][W] -> FacadeDropDY (rAnchor .. rAnchor + effH + 1) -> WorldDepthZ
 * @stateInvariants Stores non-destructive portal records in `layer.wallPortals[]` without deleting `wall_9x3`
 *                  autotile cells or writing destructive overrides into `state.passabilityGrid`; suppresses
 *                  side-wall `capS` self-bricking extrusion and seals 2.5D portal spans for Room Fill BFS
 * @historyTracked Recorded via `history.recordWallPortalsDelta` & snapshot `layer.wallPortals` serialization
 * @exportCompatibility Native JSON v3.3, Tiled TMJ 1.10+, Pre-Expanded 16px Phaser TMJ, PNG Render, and `twCliffNav16`
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL OVERVIEW & DEVELOPER EXTENSION GUIDE
 * ==================================================
 *
 * 1. WHY PORTALS ARE NON-DESTRUCTIVE (`layer.wallPortals[]`):
 *    In 2.5D oblique projection with wall drop height `H in [1..6]`, naively erasing a `wall_9x3` tile causes two bugs:
 *      a) Side-Wall (`pipeV`) Self-Bricking: Erasing `(c, r)` heals `(c, r - 1)` into `capS` (`╵`, south-exposed),
 *         which immediately extrudes `H` rows of solid wallpaper downward—bricking shut the doorway!
 *      b) 2.5D Room-Fill Leaks: Horizontal and vertical doorways span multiple 2.5D rows; storing `{ id, kind, axis,
 *         col, row, span, autotileId, castSunbeam }` declaratively lets `autotile.js` heal neighboring caps into
 *         `capE` / `capW` / `capS` / `capN`, seals the full portal barrier during Room Back-Wall Fill BFS, and lets
 *         `Alt+Click` heal both the `wall_9x3` cap and continuous wallpaper in one click!
 *
 * 2. ASCII 2.5D PORTAL GEOMETRY:
 *
 *    Horizontal Door / Arch (`axis: 'h'`, anchored at `rAnchor`):
 *      rAnchor         : ╴ [ door_sill (O) ] ╶   (wall_9x3 cap masked via `isPortalMaskedWall: true`; BFS sealed!)
 *      rAnchor + 1     : WP│ arch_top / jamb │WP  (`arch` emits `cliffPass: 'tops'`, `derivedFlag: 3` Overhang `*`)
 *      rAnchor + 2..H  : WP│ open passage(O) │WP  (solid wallpaper suppressed; jamb trims hug inner left/right edges)
 *
 *    Vertical Side-Wall Door (`axis: 'v'`, anchored at `col`, `[row .. row + span - 1]`):
 *      row - 1         : ╵ (`capS` — `isVerticalAnchorSuppressedByPortal` suppresses downward wallpaper extrusion!)
 *      row .. row+span : ░ [ side_door_top / side_door_threshold (O) ] (Walkable `O`, sealed for Room Fill BFS!)
 *      row + span      : ╷ (`capN`)
 *
 *    Height-Adaptive Window (`kind: 'window'`, `axis: 'h'`, anchored at `rAnchor`):
 *      rAnchor + 1..H  : Auto-centers `window_1x1` (`H = 1..2`) or `window_tall_top/bot` (`H >= 3`) above baseboard!
 *      rAnchor + H + 1 : Optional translucent `sunbeam_floor` tile overlay (`derivedFlag: 0`, `aiMaterial: ''`).
 *
 * 3. HOW TO ADD A NEW PORTAL KIND OR CUSTOM ARTIST SLOT (< 15 LINES):
 *    - Add the slot key to `constants.WALL_PORTAL_SLOT_KEYS` & `COMPANION_PORTAL_SLOT_COORDS`.
 *    - Artists can map custom tiles directly onto `wallpaperAT.mapping[slotKey]`; `resolvePortalSlotTile()` prefers
 *      artist-mapped coordinates automatically and falls back to the cached `6x2` palette-matched companion canvas.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;
    const getConstants = () => root.TileWeaver.constants || {};

    /** Monotonic sequence for unique portal IDs */
    let _portalSeq = 1;

    /**
     * Per-layer WeakMap spatial lookup cache for O(1) hot-loop portal queries during autotiling & BFS.
     * Keyed by `layer` -> `{ rev, len, ref, openMaskSet, bfsBarrierSet, suppressedVertAnchors, byColMap }`.
     * @type {WeakMap<Object, Object>}
     */
    const _portalIndexCache = new WeakMap();

    /**
     * Cached palette-matched `6x2` procedural companion tilesets keyed by `${atId}:${tsId}:${tileSize}:${rev}`.
     * Kept out of `state.tilesets` so internal companion sheets never clutter user dropdowns.
     * @type {Map<string, Object>}
     */
    const _companionByCacheKey = new Map();
    const _companionById = new Map();

    /** Authoritative `{ tx, ty }` coordinates on the `6x2` procedural companion portal sheet */
    const COMPANION_PORTAL_SLOT_COORDS = Object.freeze({
        door_frame_l:        Object.freeze({ tx: 0, ty: 0 }),
        door_frame_r:        Object.freeze({ tx: 1, ty: 0 }),
        door_sill:           Object.freeze({ tx: 2, ty: 0 }),
        arch_top_l:          Object.freeze({ tx: 3, ty: 0 }),
        arch_top_r:          Object.freeze({ tx: 4, ty: 0 }),
        arch_top_single:     Object.freeze({ tx: 5, ty: 0 }),
        window_1x1:          Object.freeze({ tx: 0, ty: 1 }),
        window_tall_top:     Object.freeze({ tx: 1, ty: 1 }),
        window_tall_bot:     Object.freeze({ tx: 2, ty: 1 }),
        sunbeam_floor:       Object.freeze({ tx: 3, ty: 1 }),
        side_door_top:       Object.freeze({ tx: 4, ty: 1 }),
        side_door_threshold: Object.freeze({ tx: 5, ty: 1 })
    });

    // =========================================================================
    // SECTION 1: AUTOTILE CLASSIFICATION & SPATIAL PORTAL INDEX
    // =========================================================================

    /**
     * Packs `(col, row)` grid coordinates into a 32-bit integer key (`0 <= col, row < 65536`).
     * @param {number} col
     * @param {number} row
     * @returns {number}
     */
    function packCoord(col, row) {
        return ((row & 0xFFFF) << 16) | (col & 0xFFFF);
    }

    /**
     * Resolves an autotile definition by ID from `state.autotiles`.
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
     * Checks whether `at` is a structural cardinal wall/fence autotile (`wall_9x3` / `16tile`)
     * as opposed to a `wallpaper` facade autotile.
     *
     * @param {Object|null} at
     * @returns {boolean}
     */
    function isStructuralWallAutotile(at) {
        if (!at || at.isWallpaper || at.mode === 'wallpaper') return false;
        return Boolean(at.isWall || at.mode === 'wall_9x3' || at.mode === '16tile' || at.mode === 'wall');
    }

    /**
     * Checks whether `layer.data[row][col]` holds a structural `wall_9x3` cell (including cells
     * currently non-destructively masked by an open `door` or `arch` portal).
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {boolean}
     */
    function hasRawStructuralWallCellAt(layer, col, row) {
        if (!layer || !Array.isArray(layer.data) || row < 0 || row >= layer.data.length) return false;
        const rArr = layer.data[row];
        if (!Array.isArray(rArr) || col < 0 || col >= rArr.length) return false;
        const cell = rArr[col];
        if (!cell || !cell.autotileId) return false;
        if (cell.isOverlayOnly && !cell.isPortalMaskedWall) return false;
        return isStructuralWallAutotile(findAutotileById(cell.autotileId));
    }

    /**
     * Ensures `layer.wallPortals` exists as an Array on a tile layer.
     *
     * @param {Object} layer
     * @returns {Array<Object>}
     */
    function ensureLayerWallPortals(layer) {
        if (!layer || layer.type === 'objectgroup') return [];
        if (!Array.isArray(layer.wallPortals)) {
            layer.wallPortals = [];
        }
        return layer.wallPortals;
    }

    /**
     * Fast predicate returning `true` when `layer` hosts one or more wall portals.
     *
     * @param {Object} layer
     * @returns {boolean}
     */
    function layerHasWallPortals(layer) {
        return Boolean(layer && Array.isArray(layer.wallPortals) && layer.wallPortals.length > 0);
    }

    /**
     * Normalizes and deep-clones a `wallPortals` array for immutable history deltas and layer duplication.
     *
     * @param {Array<Object>} list
     * @returns {Array<Object>}
     */
    function cloneWallPortals(list) {
        if (!Array.isArray(list) || list.length === 0) return [];
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!p) continue;
            const kind = (p.kind === 'arch' || p.kind === 'window') ? p.kind : 'door';
            const axis = (kind !== 'window' && p.axis === 'v') ? 'v' : 'h';
            out.push({
                id: String(p.id || ('wp_' + (_portalSeq++))),
                kind,
                axis,
                col: p.col | 0,
                row: p.row | 0,
                span: Math.max(1, Math.min(8, (p.span | 0) || 1)),
                autotileId: p.autotileId ? String(p.autotileId) : '',
                castSunbeam: p.castSunbeam !== undefined ? Boolean(p.castSunbeam) : (kind === 'window')
            });
        }
        return out;
    }

    /**
     * Builds or returns the memoized `O(1)` spatial portal index for `layer`.
     *
     * @param {Object} layer
     * @returns {{ openMaskSet: Set<number>, bfsBarrierSet: Set<number>, suppressedVertAnchors: Set<number>, portals: Array<Object> }}
     */
    function getPortalSpatialIndex(layer) {
        const st = getState();
        const list = (layer && Array.isArray(layer.wallPortals)) ? layer.wallPortals : [];
        const rev = ((st && st.wallpapersRevision) || 0) ^ (((st && st.structureRevision) || 0) << 12);
        const cached = layer ? _portalIndexCache.get(layer) : null;
        if (cached && cached.rev === rev && cached.ref === list && cached.len === list.length) {
            return cached;
        }

        const openMaskSet = new Set();
        const bfsBarrierSet = new Set();
        const suppressedVertAnchors = new Set();

        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!p) continue;
            const span = Math.max(1, p.span | 0);
            if (p.kind === 'door' || p.kind === 'arch') {
                if (p.axis === 'v') {
                    // Seal every vertical gap cell `[row .. row + span - 1]` and suppress `capS` at `row - 1`
                    if (p.row - 1 >= 0) {
                        suppressedVertAnchors.add(packCoord(p.col, p.row - 1));
                    }
                    for (let dr = 0; dr < span; dr++) {
                        const key = packCoord(p.col, p.row + dr);
                        openMaskSet.add(key);
                        bfsBarrierSet.add(key);
                        suppressedVertAnchors.add(key);
                    }
                } else {
                    for (let dc = 0; dc < span; dc++) {
                        const key = packCoord(p.col + dc, p.row);
                        openMaskSet.add(key);
                        bfsBarrierSet.add(key);
                    }
                }
            }
        }

        const entry = {
            rev,
            ref: list,
            len: list.length,
            openMaskSet,
            bfsBarrierSet,
            suppressedVertAnchors,
            portals: list
        };
        if (layer && typeof layer === 'object') {
            _portalIndexCache.set(layer, entry);
        }
        return entry;
    }

    /**
     * Explicit cache invalidator called whenever `layer.wallPortals` mutates in place.
     * @param {Object} [layer]
     */
    function invalidatePortalSpatialIndex(layer) {
        if (layer && typeof layer === 'object') {
            _portalIndexCache.delete(layer);
        }
    }

    /**
     * Returns `true` when `(col, row)` is non-destructively opened by a `'door'` or `'arch'` portal.
     * WHY: Allows `autotile.js` (`getAutotileTileForCell`) to break cardinal neighbor continuity so adjacent
     * `wall_9x3` tiles heal into clean `capE` / `capW` / `capS` / `capN` end-caps without deleting `layer.data[row][col]`.
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {boolean}
     */
    function isCellMaskedByOpenPortal(layer, col, row) {
        if (!layerHasWallPortals(layer)) return false;
        return getPortalSpatialIndex(layer).openMaskSet.has(packCoord(col, row));
    }

    /**
     * Returns `true` when `(col, row)` acts as a closed doorway/archway room boundary during
     * 1-Click **Room Back-Wall Fill** BFS, preventing interior flood-fills from leaking out through open doors!
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {boolean}
     */
    function isCellPortalBarrierForRoomFill(layer, col, row) {
        if (!layerHasWallPortals(layer)) return false;
        return getPortalSpatialIndex(layer).bfsBarrierSet.has(packCoord(col, row));
    }

    /**
     * Returns `true` when `(col, rAnchor)` is a northern stub (`capS` `╵`) directly above a vertical
     * side-wall (`axis === 'v'`) doorway/archway whose downward wallpaper extrusion MUST be suppressed
     * so the side-wall doorway never bricks itself shut (`Red Team R1`).
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} rAnchor
     * @returns {boolean}
     */
    function isVerticalAnchorSuppressedByPortal(layer, col, rAnchor) {
        if (!layerHasWallPortals(layer)) return false;
        return getPortalSpatialIndex(layer).suppressedVertAnchors.has(packCoord(col, rAnchor));
    }

    /**
     * Checks whether `(col, row)` has an unmasked structural `wall_9x3` cell (i.e. a physical wall barrier).
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {boolean}
     */
    function hasUnmaskedStructuralWallAt(layer, col, row) {
        if (!hasRawStructuralWallCellAt(layer, col, row)) return false;
        return !isCellMaskedByOpenPortal(layer, col, row);
    }

    // =========================================================================
    // SECTION 2: PORTAL SITE DETECTION, PLACEMENT, MERGING & PRUNING
    // =========================================================================

    /**
     * Resolves the effective 2.5D vertical facade drop height (`0..MAX_WALLPAPER_HEIGHT`) for a horizontal
     * portal `p` anchored at `p.row`:
     *   - When `p` sits on or adjacent to painted wallpaper (`near > 0`), adopts that wallpaper's effective drop `effH`.
     *   - When `p` sits on an un-wallpapered cutaway `wall_9x3` cap (`near === 0`, e.g. a South cutaway room wall):
     *       * `'door'` -> `0` (renders only the 1-tile `door_sill` threshold at `p.row`, preventing floating door jambs
     *         and `Passable O` collision overrides from leaking southward outside the room, and staying 100% deterministic
     *         regardless of mutable `state.wallpaperBrushHeight`!).
     *       * `'arch'` / `'window'` -> `Math.min(1, Math.max(0, mapH - 1 - p.row))` (deterministic 1-tile overhead arch
     *         lintel or `1x1` window until wallpaper of height `1..6` is painted on or next to the wall).
     *
     * @param {Object} layer
     * @param {Object} p
     * @param {number} [mapH=20]
     * @param {number} [sampleCol]
     * @returns {number}
     */
    function resolveEffectivePortalDrop(layer, p, mapH = 20, sampleCol) {
        if (!p || p.axis === 'v') return 0;
        const span = Math.max(1, p.span | 0);
        const wpMod = root.TileWeaver.wallpaperFacade;
        const availRows = Math.max(0, mapH - 1 - (p.row | 0));
        if (availRows <= 0) return 0;

        if (wpMod) {
            if (p.kind === 'window' && typeof wpMod.findAnchorAt === 'function') {
                const cQuery = typeof sampleCol === 'number' ? sampleCol : (p.col | 0);
                const hostAnchor = wpMod.findAnchorAt(layer, cQuery, p.row);
                if (hostAnchor && typeof wpMod.computeEffectiveAnchorDrop === 'function') {
                    return wpMod.computeEffectiveAnchorDrop(layer, hostAnchor, mapH);
                }
            }
            if (typeof wpMod.getMaxWallpaperDropNearAnchor === 'function') {
                const near = wpMod.getMaxWallpaperDropNearAnchor(layer, p.col, p.row, span);
                if (near > 0) return Math.min(near, availRows);
            }
        }

        if (p.kind === 'door') return 0;
        return Math.min(1, availRows);
    }

    /**
     * Computes the interactive bounding box `[minC..maxC, minR..maxR]` of an existing portal `p`
     * (including its 2.5D vertical facade/sunbeam span) for hit-testing and chunk invalidation.
     *
     * @param {Object} layer
     * @param {Object} p
     * @param {number} [defaultH=2]
     * @param {number} [mapW=30]
     * @param {number} [mapH=20]
     * @returns {{ minC: number, maxC: number, minR: number, maxR: number }}
     */
    function computePortalFootprint(layer, p, defaultH = 2, mapW = 30, mapH = 20) {
        const span = Math.max(1, p.span | 0);
        if (p.axis === 'v') {
            return {
                minC: Math.max(0, p.col),
                maxC: Math.min(mapW - 1, p.col),
                minR: Math.max(0, p.row),
                maxR: Math.min(mapH - 1, p.row + span - 1)
            };
        }

        const dropH = resolveEffectivePortalDrop(layer, p, mapH);
        const extraSunbeam = (p.kind === 'window' && p.castSunbeam !== false && dropH > 0) ? 1 : 0;
        return {
            minC: Math.max(0, p.col),
            maxC: Math.min(mapW - 1, p.col + span - 1),
            minR: Math.max(0, p.row),
            maxR: Math.min(mapH - 1, p.row + dropH + extraSunbeam)
        };
    }

    /**
     * Hit-tests `layer.wallPortals` at `(col, row)`, preferring exact cap anchor matches before vertical facade spans.
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {Object|null}
     */
    function findPortalAtCell(layer, col, row) {
        if (!layerHasWallPortals(layer)) return null;
        const st = getState();
        const mapW = (st && st.mapWidth) || 30;
        const mapH = (st && st.mapHeight) || 20;
        const defH = Math.max(1, (st && st.wallpaperBrushHeight) || 2);
        const list = layer.wallPortals;

        // Pass 1: Exact anchor span match
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!p) continue;
            const span = Math.max(1, p.span | 0);
            if (p.axis === 'v') {
                if (col === p.col && row >= p.row && row < p.row + span) return p;
            } else if (row === p.row && col >= p.col && col < p.col + span) {
                return p;
            }
        }

        // Pass 2: 2.5D extruded facade / window / arch lintel span match
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!p || p.axis === 'v') continue;
            const fp = computePortalFootprint(layer, p, defH, mapW, mapH);
            const maxHitR = (p.kind === 'window' && p.castSunbeam !== false) ? Math.max(fp.minR, fp.maxR - 1) : fp.maxR;
            if (col >= fp.minC && col <= fp.maxC && row >= fp.minR && row <= maxHitR) {
                return p;
            }
        }

        return null;
    }

    /**
     * Inspects `layer` around `(col, row)` to detect a valid anchor site for `'door'`, `'arch'`, or `'window'`:
     *   1. Direct click on a structural `wall_9x3` cell (determines `'h'` vs `'v'` axis automatically).
     *   2. Click on an active painted 2.5D wallpaper face (`rAnchor + 1 .. rAnchor + H`), snapping upward to `rAnchor`.
     *   3. For `'door'` / `'arch'`: click inside an already-erased gap between two collinear `wall_9x3` stubs!
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @param {'door'|'arch'|'window'} [kind='door']
     * @returns {Object} `{ valid: boolean, kind, axis?, col?, row?, span?, reason?, message? }`
     */
    function detectWallPortalSite(layer, col, row, kind = 'door') {
        const st = getState();
        const normKind = (kind === 'arch' || kind === 'window') ? kind : 'door';
        if (!layer || layer.type === 'objectgroup' || !Array.isArray(layer.data)) {
            return { valid: false, kind: normKind, reason: 'no_layer', message: 'Select a visible tile layer with walls.' };
        }

        const mapH = (st && st.mapHeight) || layer.data.length || 20;
        const mapW = (st && st.mapWidth) || (layer.data[0] ? layer.data[0].length : 30);
        if (col < 0 || col >= mapW || row < 0 || row >= mapH) {
            return { valid: false, kind: normKind, reason: 'out_of_bounds', message: 'Target cell is outside map bounds.' };
        }

        const maxH = getConstants().MAX_WALLPAPER_HEIGHT || 6;

        // Case 1: Window placement — requires a horizontal south-exposed `wall_9x3` anchor within `0..maxH` rows above `(col, row)`
        if (normKind === 'window') {
            const scanLimit = Math.max(0, row - maxH);
            for (let r = row; r >= scanLimit; r--) {
                if (hasRawStructuralWallCellAt(layer, col, r)) {
                    if (isCellMaskedByOpenPortal(layer, col, r)) {
                        return { valid: false, kind: normKind, reason: 'on_open_door', message: 'Cannot place a Window inside an open Doorway or Archway.' };
                    }
                    if (hasUnmaskedStructuralWallAt(layer, col, r + 1)) {
                        return { valid: false, kind: normKind, reason: 'not_south_exposed', message: 'Windows attach to south-facing horizontal walls.' };
                    }
                    if (r + 1 >= mapH) {
                        return { valid: false, kind: normKind, reason: 'bottom_edge', message: 'Not enough rows below south border wall for a Window face.' };
                    }
                    return { valid: true, kind: 'window', axis: 'h', col, row: r, span: 1 };
                }
            }
            return {
                valid: false,
                kind: 'window',
                reason: 'no_wall_anchor',
                message: 'Click a south-facing Wall or Wallpaper facade to mount a Window.'
            };
        }

        // Case 2: Door or Archway clicked directly on a `wall_9x3` cell
        if (hasRawStructuralWallCellAt(layer, col, row)) {
            const hasN = hasRawStructuralWallCellAt(layer, col, row - 1);
            const hasS = hasRawStructuralWallCellAt(layer, col, row + 1);
            const hasW = hasRawStructuralWallCellAt(layer, col - 1, row);
            const hasE = hasRawStructuralWallCellAt(layer, col + 1, row);
            const isVerticalSideWall = (hasN || hasS) && !hasW && !hasE;
            return {
                valid: true,
                kind: normKind,
                axis: isVerticalSideWall ? 'v' : 'h',
                col,
                row,
                span: 1
            };
        }

        // Case 2.5: Door or Archway clicked on an active painted wallpaper curtain (`1..effH` rows below `rAnchor`)
        const wpMod = root.TileWeaver.wallpaperFacade;
        if (wpMod && typeof wpMod.findActiveAnchorCoveringCell === 'function') {
            const hitAnchor = wpMod.findActiveAnchorCoveringCell(layer, col, row);
            if (hitAnchor && hasRawStructuralWallCellAt(layer, col, hitAnchor.row)) {
                return {
                    valid: true,
                    kind: normKind,
                    axis: 'h',
                    col,
                    row: hitAnchor.row,
                    span: 1
                };
            }
        }

        // Helper predicates preventing parallel corridor/room walls from being mistaken for collinear doorway stubs
        const isPureVertThru = (c, r) =>
            hasRawStructuralWallCellAt(layer, c, r - 1) &&
            hasRawStructuralWallCellAt(layer, c, r + 1) &&
            !hasRawStructuralWallCellAt(layer, c - 1, r) &&
            !hasRawStructuralWallCellAt(layer, c + 1, r);

        const isPureHorizThru = (c, r) =>
            hasRawStructuralWallCellAt(layer, c - 1, r) &&
            hasRawStructuralWallCellAt(layer, c + 1, r) &&
            !hasRawStructuralWallCellAt(layer, c, r - 1) &&
            !hasRawStructuralWallCellAt(layer, c, r + 1);

        // Case 3: Door or Archway clicked inside an already-open gap between two collinear `wall_9x3` stubs!
        // 3A: Horizontal gap (`[cLeft + 1 .. cRight - 1]` up to 4 tiles wide along `row`)
        let cLeft = -1;
        for (let c = col - 1; c >= Math.max(0, col - 4); c--) {
            if (hasRawStructuralWallCellAt(layer, c, row)) { cLeft = c; break; }
        }
        let cRight = -1;
        for (let c = col + 1; c <= Math.min(mapW - 1, col + 4); c++) {
            if (hasRawStructuralWallCellAt(layer, c, row)) { cRight = c; break; }
        }
        if (
            cLeft !== -1 &&
            cRight !== -1 &&
            (cRight - cLeft - 1) >= 1 &&
            (cRight - cLeft - 1) <= 4 &&
            !(isPureVertThru(cLeft, row) && isPureVertThru(cRight, row))
        ) {
            return {
                valid: true,
                kind: normKind,
                axis: 'h',
                col: cLeft + 1,
                row,
                span: cRight - cLeft - 1
            };
        }

        // 3B: Vertical side-wall gap (`[rTop + 1 .. rBot - 1]` up to 4 tiles tall along `col`)
        let rTop = -1;
        for (let r = row - 1; r >= Math.max(0, row - 4); r--) {
            if (hasRawStructuralWallCellAt(layer, col, r)) { rTop = r; break; }
        }
        let rBot = -1;
        for (let r = row + 1; r <= Math.min(mapH - 1, row + 4); r++) {
            if (hasRawStructuralWallCellAt(layer, col, r)) { rBot = r; break; }
        }
        if (
            rTop !== -1 &&
            rBot !== -1 &&
            (rBot - rTop - 1) >= 1 &&
            (rBot - rTop - 1) <= 4 &&
            !(isPureHorizThru(col, rTop) && isPureHorizThru(col, rBot))
        ) {
            return {
                valid: true,
                kind: normKind,
                axis: 'v',
                col,
                row: rTop + 1,
                span: rBot - rTop - 1
            };
        }

        return {
            valid: false,
            kind: normKind,
            reason: 'no_wall_or_gap',
            message: 'Click a Wall, painted Wallpaper face, or open doorway gap between two walls.'
        };
    }

    /**
     * Refreshes `wall_9x3` autotile neighbors and recomposes 2.5D wallpaper/portal overlays across
     * `[minC..maxC, minR..maxR]`, recording pre-mutation cell deltas when a history transaction is active.
     *
     * @param {number} layerIdx
     * @param {Object} layer
     * @param {number} minC
     * @param {number} maxC
     * @param {number} minR
     * @param {number} maxR
     */
    function refreshWallAndPortalRegion(layerIdx, layer, minC, maxC, minR, maxR) {
        const st = getState();
        if (!st || !layer || !Array.isArray(layer.data)) return;
        const mapW = st.mapWidth || 30;
        const mapH = st.mapHeight || 20;
        const maxDrop = (getConstants().MAX_WALLPAPER_HEIGHT || 6) + 2;

        const c0 = Math.max(0, minC - 2);
        const c1 = Math.min(mapW - 1, maxC + 2);
        const r0 = Math.max(0, minR - 2);
        const r1 = Math.min(mapH - 1, maxR + maxDrop);

        const hist = root.TileWeaver.history;
        const recordCell = hist && hist.recordCellDelta;
        const autotileMod = root.TileWeaver.autotile;
        const compositor = root.TileWeaver.overlayCompositor;
        const wpMod = root.TileWeaver.wallpaperFacade;

        if (wpMod && typeof wpMod.invalidateWallpaperIndex === 'function') {
            wpMod.invalidateWallpaperIndex(layer);
        }

        // 1. Re-evaluate structural `wall_9x3` caps (heals `capE/capW/capS/capN` or restores `pipeH/pipeV`)
        if (autotileMod && typeof autotileMod.updateAutotileCell === 'function' && layerIdx >= 0) {
            for (let r = r0; r <= Math.min(mapH - 1, maxR + 2); r++) {
                const rowData = layer.data[r];
                if (!rowData) continue;
                for (let c = c0; c <= c1; c++) {
                    const existing = rowData[c];
                    if (existing && existing.autotileId) {
                        if (typeof recordCell === 'function') recordCell(layerIdx, c, r, existing);
                        autotileMod.updateAutotileCell(layerIdx, c, r);
                    }
                }
            }
        }

        // 2. Re-synchronize cell overlays (wallpaper curtains, door jambs, archways, windows, sunbeams)
        if (compositor && typeof compositor.syncLayerRegionOverlays === 'function') {
            compositor.syncLayerRegionOverlays(layerIdx, layer, c0, c1, r0, r1, true);
        }

        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markLayerChunkDirty === 'function' && layerIdx >= 0) {
            const midC = Math.floor((c0 + c1) / 2);
            const midR = Math.floor((r0 + r1) / 2);
            const rad = Math.max(2, Math.ceil(Math.max(c1 - c0, r1 - r0) / 2) + 1);
            root.TileWeaver.rendering.markLayerChunkDirty(layerIdx, midC, midR, rad, maxDrop);
        }
    }

    /**
     * Places, merges, replaces, or toggles off a Wall Portal (`'door' | 'arch' | 'window'`) at `(col, row)`.
     * Automatically resolves cross-layer `wall_9x3` hosts if the currently selected layer is Layer 0 ("Ground").
     *
     * @param {number|Object} preferredLayerOrIdx - Active layer index or layer object
     * @param {number} col - Clicked grid column
     * @param {number} row - Clicked grid row
     * @param {'door'|'arch'|'window'} [kind='door'] - Portal kind
     * @param {Object} [options]
     * @param {boolean} [options.removeOnly=false] - Force portal removal (`Alt+Click`)
     * @param {string} [options.autotileId] - Optional active wallpaper autotile ID
     * @param {boolean} [options.castSunbeam] - Explicit floor sunbeam override for `'window'`
     * @returns {{ mutated: boolean, action: 'added'|'merged'|'removed'|'replaced'|'invalid', layerIdx: number, portal: Object|null, minC: number, maxC: number, minR: number, maxR: number, message: string }}
     */
    function placeOrToggleWallPortal(preferredLayerOrIdx, col, row, kind = 'door', options = {}) {
        const st = getState();
        const normKind = (kind === 'arch' || kind === 'window') ? kind : 'door';
        const removeOnly = Boolean(options.removeOnly);

        let layer = null;
        let layerIdx = -1;
        if (typeof preferredLayerOrIdx === 'number') {
            layerIdx = preferredLayerOrIdx;
            layer = (st && Array.isArray(st.mapLayers)) ? st.mapLayers[layerIdx] : null;
        } else if (preferredLayerOrIdx && typeof preferredLayerOrIdx === 'object') {
            layer = preferredLayerOrIdx;
            layerIdx = (st && Array.isArray(st.mapLayers)) ? st.mapLayers.indexOf(layer) : -1;
        }

        // Cross-Layer Smart Resolution: if preferred layer has neither an existing portal nor a valid wall site at (col, row),
        // scan visible unlocked tilelayers top-to-bottom so designers can place Doors/Windows while on Layer 0!
        const hasHitOnPreferred = Boolean(
            layer && !layer.locked && layer.visible !== false && layer.type !== 'objectgroup' && (
                findPortalAtCell(layer, col, row) ||
                (!removeOnly && detectWallPortalSite(layer, col, row, normKind).valid)
            )
        );
        if (!hasHitOnPreferred && st && Array.isArray(st.mapLayers)) {
            for (let i = st.mapLayers.length - 1; i >= 0; i--) {
                const cand = st.mapLayers[i];
                if (!cand || cand.locked || cand.visible === false || cand.type === 'objectgroup') continue;
                if (findPortalAtCell(cand, col, row) || (!removeOnly && detectWallPortalSite(cand, col, row, normKind).valid)) {
                    layer = cand;
                    layerIdx = i;
                    break;
                }
            }
        }

        if (!layer || layer.locked || layer.visible === false || layer.type === 'objectgroup') {
            return {
                mutated: false,
                action: 'invalid',
                layerIdx,
                portal: null,
                minC: 0,
                maxC: -1,
                minR: 0,
                maxR: -1,
                message: 'Active layer is locked or unavailable.'
            };
        }

        const mapW = (st && st.mapWidth) || 30;
        const mapH = (st && st.mapHeight) || 20;
        const defH = Math.max(1, (st && st.wallpaperBrushHeight) || 2);
        const list = ensureLayerWallPortals(layer);
        const hist = root.TileWeaver.history;

        // 1. Existing portal hit-test (toggle off or Alt-remove)
        const existingHit = findPortalAtCell(layer, col, row);
        if (existingHit && (removeOnly || existingHit.kind === normKind)) {
            const prevSnap = cloneWallPortals(list);
            const fp = computePortalFootprint(layer, existingHit, defH, mapW, mapH);
            if (hist && typeof hist.recordWallPortalsDelta === 'function') {
                hist.recordWallPortalsDelta(layerIdx >= 0 ? layerIdx : layer, prevSnap);
            }
            layer.wallPortals = list.filter(p => p !== existingHit);
            invalidatePortalSpatialIndex(layer);
            if (st) {
                st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
                st.isDirty = true;
            }
            refreshWallAndPortalRegion(layerIdx, layer, fp.minC, fp.maxC, fp.minR, fp.maxR);
            const labelRemoved = existingHit.kind.charAt(0).toUpperCase() + existingHit.kind.slice(1);
            return {
                mutated: true,
                action: 'removed',
                layerIdx,
                portal: existingHit,
                minC: fp.minC,
                maxC: fp.maxC,
                minR: fp.minR,
                maxR: fp.maxR,
                message: `Removed ${labelRemoved} portal and healed wall.`
            };
        }

        if (removeOnly) {
            return {
                mutated: false,
                action: 'invalid',
                layerIdx,
                portal: null,
                minC: 0,
                maxC: -1,
                minR: 0,
                maxR: -1,
                message: 'No Door, Arch, or Window portal at this tile to remove.'
            };
        }

        // 2. Detect valid portal anchor site
        const site = detectWallPortalSite(layer, col, row, normKind);
        if (!site.valid) {
            return {
                mutated: false,
                action: 'invalid',
                layerIdx,
                portal: null,
                minC: 0,
                maxC: -1,
                minR: 0,
                maxR: -1,
                message: site.message || 'Invalid wall site for portal.'
            };
        }

        const prevSnap = cloneWallPortals(list);
        if (hist && typeof hist.recordWallPortalsDelta === 'function') {
            hist.recordWallPortalsDelta(layerIdx >= 0 ? layerIdx : layer, prevSnap);
        }

        const wpMod = root.TileWeaver.wallpaperFacade;
        const resolvedStyleId = options.autotileId ||
            (wpMod && typeof wpMod.resolveActiveWallpaperAutotileId === 'function' ? wpMod.resolveActiveWallpaperAutotileId(layer, site.col, site.row) : '') ||
            '';
        const castSunbeam = options.castSunbeam !== undefined
            ? Boolean(options.castSunbeam)
            : (normKind === 'window' ? Boolean(!st || st.wallpaperWindowSunbeam !== false) : false);

        // 3. Adjacent Door/Arch Auto-Merge: Clicking 1 tile next to an existing `door`/`arch` of the same kind & axis
        // seamlessly widens it into a double doorway/archway (capped at 4 tiles)!
        if ((normKind === 'door' || normKind === 'arch') && site.span === 1) {
            for (let i = 0; i < list.length; i++) {
                const p = list[i];
                if (!p || p.kind !== normKind || p.axis !== site.axis) continue;
                const curSpan = Math.max(1, p.span | 0);
                if (curSpan >= 4) continue;
                if (site.axis === 'h' && p.row === site.row) {
                    if (site.col === p.col + curSpan) {
                        p.span = curSpan + 1;
                        invalidatePortalSpatialIndex(layer);
                        if (st) { st.wallpapersRevision = (st.wallpapersRevision || 0) + 1; st.isDirty = true; }
                        const fp = computePortalFootprint(layer, p, defH, mapW, mapH);
                        refreshWallAndPortalRegion(layerIdx, layer, fp.minC, fp.maxC, fp.minR, fp.maxR);
                        return {
                            mutated: true,
                            action: 'merged',
                            layerIdx,
                            portal: p,
                            minC: fp.minC,
                            maxC: fp.maxC,
                            minR: fp.minR,
                            maxR: fp.maxR,
                            message: `Widened ${normKind} to ${p.span} tiles.`
                        };
                    }
                    if (site.col === p.col - 1) {
                        p.col = site.col;
                        p.span = curSpan + 1;
                        invalidatePortalSpatialIndex(layer);
                        if (st) { st.wallpapersRevision = (st.wallpapersRevision || 0) + 1; st.isDirty = true; }
                        const fp = computePortalFootprint(layer, p, defH, mapW, mapH);
                        refreshWallAndPortalRegion(layerIdx, layer, fp.minC, fp.maxC, fp.minR, fp.maxR);
                        return {
                            mutated: true,
                            action: 'merged',
                            layerIdx,
                            portal: p,
                            minC: fp.minC,
                            maxC: fp.maxC,
                            minR: fp.minR,
                            maxR: fp.maxR,
                            message: `Widened ${normKind} to ${p.span} tiles.`
                        };
                    }
                } else if (site.axis === 'v' && p.col === site.col) {
                    if (site.row === p.row + curSpan) {
                        p.span = curSpan + 1;
                        invalidatePortalSpatialIndex(layer);
                        if (st) { st.wallpapersRevision = (st.wallpapersRevision || 0) + 1; st.isDirty = true; }
                        const fp = computePortalFootprint(layer, p, defH, mapW, mapH);
                        refreshWallAndPortalRegion(layerIdx, layer, fp.minC, fp.maxC, fp.minR, fp.maxR);
                        return {
                            mutated: true,
                            action: 'merged',
                            layerIdx,
                            portal: p,
                            minC: fp.minC,
                            maxC: fp.maxC,
                            minR: fp.minR,
                            maxR: fp.maxR,
                            message: `Extended side-wall ${normKind} to ${p.span} tiles.`
                        };
                    }
                    if (site.row === p.row - 1) {
                        p.row = site.row;
                        p.span = curSpan + 1;
                        invalidatePortalSpatialIndex(layer);
                        if (st) { st.wallpapersRevision = (st.wallpapersRevision || 0) + 1; st.isDirty = true; }
                        const fp = computePortalFootprint(layer, p, defH, mapW, mapH);
                        refreshWallAndPortalRegion(layerIdx, layer, fp.minC, fp.maxC, fp.minR, fp.maxR);
                        return {
                            mutated: true,
                            action: 'merged',
                            layerIdx,
                            portal: p,
                            minC: fp.minC,
                            maxC: fp.maxC,
                            minR: fp.minR,
                            maxR: fp.maxR,
                            message: `Extended side-wall ${normKind} to ${p.span} tiles.`
                        };
                    }
                }
            }
        }

        // 4. Replace any overlapping portal on the same anchor cell(s), then insert new portal
        let minC = site.col;
        let maxC = site.axis === 'h' ? (site.col + site.span - 1) : site.col;
        let minR = site.row;
        let maxR = site.axis === 'v' ? (site.row + site.span - 1) : site.row;
        let replaced = false;

        const nextList = [];
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!p) continue;
            const pSpan = Math.max(1, p.span | 0);
            const pMinC = p.col;
            const pMaxC = p.axis === 'h' ? (p.col + pSpan - 1) : p.col;
            const pMinR = p.row;
            const pMaxR = p.axis === 'v' ? (p.row + pSpan - 1) : p.row;
            const overlaps = !(maxC < pMinC || minC > pMaxC || maxR < pMinR || minR > pMaxR);
            if (overlaps) {
                const oldFp = computePortalFootprint(layer, p, defH, mapW, mapH);
                if (oldFp.minC < minC) minC = oldFp.minC;
                if (oldFp.maxC > maxC) maxC = oldFp.maxC;
                if (oldFp.minR < minR) minR = oldFp.minR;
                if (oldFp.maxR > maxR) maxR = oldFp.maxR;
                replaced = true;
                continue;
            }
            nextList.push(p);
        }

        const newPortal = {
            id: 'wp_' + (_portalSeq++),
            kind: normKind,
            axis: site.axis,
            col: site.col,
            row: site.row,
            span: site.span,
            autotileId: resolvedStyleId,
            castSunbeam
        };
        nextList.push(newPortal);
        layer.wallPortals = nextList;
        invalidatePortalSpatialIndex(layer);

        if (st) {
            st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
            st.isDirty = true;
        }

        const newFp = computePortalFootprint(layer, newPortal, defH, mapW, mapH);
        if (newFp.minC < minC) minC = newFp.minC;
        if (newFp.maxC > maxC) maxC = newFp.maxC;
        if (newFp.minR < minR) minR = newFp.minR;
        if (newFp.maxR > maxR) maxR = newFp.maxR;

        refreshWallAndPortalRegion(layerIdx, layer, minC, maxC, minR, maxR);

        const kindTitle = normKind === 'arch' ? 'Archway' : (normKind === 'window' ? 'Window' : 'Doorway');
        return {
            mutated: true,
            action: replaced ? 'replaced' : 'added',
            layerIdx,
            portal: newPortal,
            minC,
            maxC,
            minR,
            maxR,
            message: `Placed ${newPortal.axis === 'v' ? 'Side-Wall ' : ''}${kindTitle} (${newPortal.span} tile${newPortal.span > 1 ? 's' : ''}).`
        };
    }

    /**
     * Prunes stale or out-of-bounds portals when structural `wall_9x3` tiles are erased or map dimensions shrink.
     *
     * @param {Object} layer
     * @param {number} [mapW]
     * @param {number} [mapH]
     * @returns {{ mutated: boolean, minC: number, maxC: number, minR: number, maxR: number }}
     */
    function pruneInvalidPortalsOnLayer(layer, mapW, mapH) {
        const noop = { mutated: false, minC: Infinity, maxC: -Infinity, minR: Infinity, maxR: -Infinity };
        if (!layerHasWallPortals(layer)) return noop;

        const st = getState();
        const w = Math.max(1, mapW || (st && st.mapWidth) || 30);
        const h = Math.max(1, mapH || (st && st.mapHeight) || 20);
        const defH = Math.max(1, (st && st.wallpaperBrushHeight) || 2);

        const prevSnap = cloneWallPortals(layer.wallPortals);
        const kept = [];
        let mutated = false;
        let minC = Infinity;
        let maxC = -Infinity;
        let minR = Infinity;
        let maxR = -Infinity;

        const expandDirty = (fp) => {
            if (fp.minC < minC) minC = Math.max(0, fp.minC);
            if (fp.maxC > maxC) maxC = Math.min(w - 1, fp.maxC);
            if (fp.minR < minR) minR = Math.max(0, fp.minR);
            if (fp.maxR > maxR) maxR = Math.min(h - 1, fp.maxR);
        };

        for (let i = 0; i < layer.wallPortals.length; i++) {
            const p = layer.wallPortals[i];
            if (!p) { mutated = true; continue; }
            const span = Math.max(1, p.span | 0);
            const maxSpanC = p.axis === 'h' ? (p.col + span - 1) : p.col;
            const maxSpanR = p.axis === 'v' ? (p.row + span - 1) : p.row;

            let stillValid = (p.col >= 0 && maxSpanC < w && p.row >= 0 && maxSpanR < h);
            if (stillValid) {
                if (p.kind === 'window') {
                    // Window requires a raw structural wall at `(p.col, p.row)` and space below (`p.row + 1 < h`)
                    stillValid = (p.row + 1 < h) && hasRawStructuralWallCellAt(layer, p.col, p.row) && !hasRawStructuralWallCellAt(layer, p.col, p.row + 1);
                } else if (p.axis === 'h') {
                    let hasHostInSpan = false;
                    for (let dc = 0; dc < span; dc++) {
                        if (hasRawStructuralWallCellAt(layer, p.col + dc, p.row)) {
                            hasHostInSpan = true;
                            break;
                        }
                    }
                    const bridgesWallEnds = hasRawStructuralWallCellAt(layer, p.col - 1, p.row) &&
                                            hasRawStructuralWallCellAt(layer, p.col + span, p.row);
                    stillValid = hasHostInSpan || bridgesWallEnds;
                } else {
                    let hasHostInSpan = false;
                    for (let dr = 0; dr < span; dr++) {
                        if (hasRawStructuralWallCellAt(layer, p.col, p.row + dr)) {
                            hasHostInSpan = true;
                            break;
                        }
                    }
                    const bridgesVertEnds = hasRawStructuralWallCellAt(layer, p.col, p.row - 1) &&
                                            hasRawStructuralWallCellAt(layer, p.col, p.row + span);
                    stillValid = hasHostInSpan || bridgesVertEnds;
                }
            }

            if (!stillValid) {
                mutated = true;
                expandDirty(computePortalFootprint(layer, p, defH, w, h));
                continue;
            }
            kept.push(p);
        }

        if (mutated) {
            const hist = root.TileWeaver.history;
            if (hist && typeof hist.recordWallPortalsDelta === 'function') {
                hist.recordWallPortalsDelta(layer, prevSnap, cloneWallPortals(kept));
            }
            layer.wallPortals = kept;
            invalidatePortalSpatialIndex(layer);
            if (st) {
                st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
            }
        }

        return { mutated, minC, maxC, minR, maxR };
    }

    // =========================================================================
    // SECTION 3: PALETTE-MATCHED 6x2 COMPANION PORTAL & SUNBEAM SPRITESHEET
    // =========================================================================

    function rgbCss(r, g, b, mult = 1.0, add = 0) {
        const cr = Math.max(0, Math.min(255, Math.round(r * mult + add)));
        const cg = Math.max(0, Math.min(255, Math.round(g * mult + add)));
        const cb = Math.max(0, Math.min(255, Math.round(b * mult + add)));
        return `rgb(${cr}, ${cg}, ${cb})`;
    }

    /**
     * Samples trim/wainscoting (`bot_c` or `top_c`) and wall body (`mid_c`) colors from `styleAT`'s
     * linked tileset when available, falling back cleanly to warm oak wood (`#92400e`) and plaster (`#cbd5e1`).
     */
    function samplePortalPaletteColors(styleAT, tileSize) {
        let trim = [146, 64, 14];
        let body = [148, 163, 184];

        try {
            const st = getState();
            const ts = st && Array.isArray(st.tilesets)
                ? st.tilesets.find(t => t && t.id === (styleAT && styleAT.tilesetId))
                : null;
            if (!ts || !ts.image || typeof document === 'undefined' || typeof document.createElement !== 'function') {
                return { trim, body };
            }
            const probe = document.createElement('canvas');
            probe.width = 2;
            probe.height = 1;
            const pCtx = probe.getContext ? probe.getContext('2d', { willReadFrequently: true }) : null;
            if (!pCtx || typeof pCtx.drawImage !== 'function' || typeof pCtx.getImageData !== 'function') {
                return { trim, body };
            }

            const margin = ts.margin || 0;
            const spacing = ts.spacing || 0;
            const tw = ts.tilewidth || tileSize;
            const th = ts.tileheight || tileSize;
            const pickSlot = (key) => {
                const raw = styleAT && styleAT.mapping ? styleAT.mapping[key] : null;
                return Array.isArray(raw) ? raw[0] : raw;
            };

            const trimCoord = pickSlot('bot_c') || pickSlot('top_c') || pickSlot('pipeH') || pickSlot('post');
            if (trimCoord && typeof trimCoord.tx === 'number' && typeof trimCoord.ty === 'number') {
                const sx = margin + trimCoord.tx * (tw + spacing) + Math.floor(tw / 2);
                const sy = margin + trimCoord.ty * (th + spacing) + Math.floor(th * 0.75);
                pCtx.clearRect(0, 0, 2, 1);
                pCtx.drawImage(ts.image, sx, sy, 1, 1, 0, 0, 1, 1);
                const d = pCtx.getImageData(0, 0, 1, 1).data;
                if (d && d[3] > 128) trim = [d[0], d[1], d[2]];
            }

            const bodyCoord = pickSlot('mid_c') || pickSlot('top_c') || pickSlot('h1_c');
            if (bodyCoord && typeof bodyCoord.tx === 'number' && typeof bodyCoord.ty === 'number') {
                const sx = margin + bodyCoord.tx * (tw + spacing) + Math.floor(tw / 2);
                const sy = margin + bodyCoord.ty * (th + spacing) + Math.floor(th / 2);
                pCtx.clearRect(0, 0, 2, 1);
                pCtx.drawImage(ts.image, sx, sy, 1, 1, 1, 0, 1, 1);
                const d = pCtx.getImageData(1, 0, 1, 1).data;
                if (d && d[3] > 128) body = [d[0], d[1], d[2]];
            }
        } catch (_) {
            // Headless mock fallback
        }

        return { trim, body };
    }

    /**
     * Generates and caches a crisp `6x2` (`6*tileSize x 2*tileSize`) companion portal spritesheet
     * providing jamb trims, threshold sills, arch lintels, paned windows, and translucent floor sunbeams!
     *
     * @param {Object|null} styleAT
     * @returns {Object|null} Companion tileset descriptor (`__twCompanionWallPortalTs: true`)
     */
    function ensureCompanionPortalTileset(styleAT) {
        const st = getState();
        const tileSize = Math.max(16, (st && st.TILE_SIZE) || 32);
        const atId = (styleAT && styleAT.id) || 'default_wp';
        const tsId = (styleAT && styleAT.tilesetId) || 'default_ts';
        const rev = (st && st.structureRevision) || 0;
        const cacheKey = `${atId}:${tsId}:${tileSize}:${rev}`;

        if (_companionByCacheKey.has(cacheKey)) {
            return _companionByCacheKey.get(cacheKey);
        }

        if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
            return null;
        }

        const cols = 6;
        const rows = 2;
        const canvas = document.createElement('canvas');
        canvas.width = cols * tileSize;
        canvas.height = rows * tileSize;
        canvas.naturalWidth = canvas.width;
        canvas.naturalHeight = canvas.height;
        const ctx = canvas.getContext ? canvas.getContext('2d') : null;

        if (ctx && typeof ctx.fillRect === 'function') {
            ctx.imageSmoothingEnabled = false;
            if (typeof ctx.clearRect === 'function') {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
            }

            const { trim, body } = samplePortalPaletteColors(styleAT, tileSize);
            const tBase = rgbCss(trim[0], trim[1], trim[2], 1.0, 0);
            const tLight = rgbCss(trim[0], trim[1], trim[2], 1.25, 18);
            const tDark = rgbCss(trim[0], trim[1], trim[2], 0.65, -14);
            const bBase = rgbCss(body[0], body[1], body[2], 0.92, 0);
            const bDark = rgbCss(body[0], body[1], body[2], 0.62, -12);

            const jambW = Math.max(3, Math.floor(tileSize * 0.16)); // 5px @ 32px
            const half = Math.floor(tileSize / 2);

            // (0,0) door_frame_l: Left vertical wooden/stone jamb molding
            {
                const ox = 0;
                const oy = 0;
                ctx.fillStyle = tDark;
                ctx.fillRect(ox, oy, jambW + 1, tileSize);
                ctx.fillStyle = tBase;
                ctx.fillRect(ox + 1, oy, jambW - 1, tileSize);
                ctx.fillStyle = tLight;
                ctx.fillRect(ox + jambW - 1, oy, 1, tileSize);
            }

            // (1,0) door_frame_r: Right vertical wooden/stone jamb molding
            {
                const ox = 1 * tileSize;
                const oy = 0;
                ctx.fillStyle = tDark;
                ctx.fillRect(ox + tileSize - jambW - 1, oy, jambW + 1, tileSize);
                ctx.fillStyle = tBase;
                ctx.fillRect(ox + tileSize - jambW, oy, jambW - 1, tileSize);
                ctx.fillStyle = tLight;
                ctx.fillRect(ox + tileSize - jambW, oy, 1, tileSize);
            }

            // (2,0) door_sill: Walkable doorway threshold plank / stone sill at `rAnchor`
            {
                const ox = 2 * tileSize;
                const oy = 0;
                const sillH = Math.max(6, Math.floor(tileSize * 0.28));
                const sillY = oy + tileSize - sillH;
                ctx.fillStyle = 'rgba(15, 23, 42, 0.28)';
                ctx.fillRect(ox, sillY - 1, tileSize, sillH + 1);
                ctx.fillStyle = tDark;
                ctx.fillRect(ox, sillY, tileSize, sillH);
                ctx.fillStyle = tBase;
                ctx.fillRect(ox + 1, sillY + 1, tileSize - 2, Math.max(2, sillH - 3));
                ctx.fillStyle = tLight;
                ctx.fillRect(ox + 2, sillY + 1, tileSize - 4, 1);
            }

            // Helper for overhead curved arch lintels (`arch_top_l`, `arch_top_r`, `arch_top_single`)
            const drawArchTile = (tx, mode) => {
                const ox = tx * tileSize;
                const oy = 0;
                const lintelH = Math.max(8, Math.floor(tileSize * 0.36));
                ctx.fillStyle = bBase;
                ctx.fillRect(ox, oy, tileSize, lintelH);
                ctx.fillStyle = tDark;
                ctx.fillRect(ox, oy + lintelH - 3, tileSize, 3);
                ctx.fillStyle = tLight;
                ctx.fillRect(ox, oy, tileSize, 2);

                // Spandrel curve drop at left and/or right corners
                const cornerDrop = Math.max(8, Math.floor(tileSize * 0.45));
                if (mode === 'left' || mode === 'single') {
                    ctx.fillStyle = tBase;
                    ctx.fillRect(ox, oy + lintelH, jambW + 2, cornerDrop);
                    ctx.fillStyle = bDark;
                    ctx.fillRect(ox + jambW + 2, oy + lintelH, 3, Math.floor(cornerDrop * 0.55));
                }
                if (mode === 'right' || mode === 'single') {
                    ctx.fillStyle = tBase;
                    ctx.fillRect(ox + tileSize - jambW - 2, oy + lintelH, jambW + 2, cornerDrop);
                    ctx.fillStyle = bDark;
                    ctx.fillRect(ox + tileSize - jambW - 5, oy + lintelH, 3, Math.floor(cornerDrop * 0.55));
                }
            };
            drawArchTile(3, 'left');   // (3,0) arch_top_l
            drawArchTile(4, 'right');  // (4,0) arch_top_r
            drawArchTile(5, 'single'); // (5,0) arch_top_single

            // (0,1) window_1x1: Crisp 1-tile paned sunlit window with sill & mullions
            {
                const ox = 0;
                const oy = tileSize;
                const padX = Math.max(4, Math.floor(tileSize * 0.16));
                const padY = Math.max(3, Math.floor(tileSize * 0.13));
                const winW = tileSize - padX * 2;
                const winH = tileSize - padY * 2;

                ctx.fillStyle = 'rgba(15, 23, 42, 0.35)';
                ctx.fillRect(ox + padX - 1, oy + padY + 1, winW + 2, winH + 2);
                ctx.fillStyle = tDark;
                ctx.fillRect(ox + padX - 1, oy + padY - 1, winW + 2, winH + 2);
                ctx.fillStyle = tBase;
                ctx.fillRect(ox + padX, oy + padY, winW, winH);

                // Warm sunlit sky glass panes
                const glassPad = Math.max(2, Math.floor(tileSize * 0.08));
                const gx = ox + padX + glassPad;
                const gy = oy + padY + glassPad;
                const gw = Math.max(4, winW - glassPad * 2);
                const gh = Math.max(4, winH - glassPad * 2);
                ctx.fillStyle = '#bae6fd';
                ctx.fillRect(gx, gy, gw, gh);
                ctx.fillStyle = '#fef08a';
                ctx.fillRect(gx, gy, Math.max(2, Math.floor(gw * 0.45)), gh);

                // Cross mullions & protruding wooden sill
                ctx.fillStyle = tDark;
                ctx.fillRect(ox + half - 1, gy, 2, gh);
                ctx.fillRect(gx, oy + half - 1, gw, 2);
                ctx.fillStyle = tLight;
                ctx.fillRect(ox + padX - 2, oy + padY + winH - 1, winW + 4, 3);
            }

            // (1,1) window_tall_top & (2,1) window_tall_bot: 2-tile tall cathedral/cottage window (`H >= 3`)
            {
                const padX = Math.max(4, Math.floor(tileSize * 0.16));
                const winW = tileSize - padX * 2;
                const glassPad = Math.max(2, Math.floor(tileSize * 0.08));
                const gw = Math.max(4, winW - glassPad * 2);

                // Top half (1,1)
                const oxT = 1 * tileSize;
                const oyT = tileSize;
                const topY = oyT + Math.max(4, Math.floor(tileSize * 0.16));
                const topH = oyT + tileSize - topY;
                ctx.fillStyle = tDark;
                ctx.fillRect(oxT + padX - 1, topY - 1, winW + 2, topH + 1);
                ctx.fillStyle = tBase;
                ctx.fillRect(oxT + padX, topY, winW, topH);
                ctx.fillStyle = '#bae6fd';
                ctx.fillRect(oxT + padX + glassPad, topY + glassPad, gw, Math.max(2, topH - glassPad));
                ctx.fillStyle = '#fef08a';
                ctx.fillRect(oxT + padX + glassPad, topY + glassPad, Math.max(2, Math.floor(gw * 0.5)), Math.max(2, topH - glassPad));
                ctx.fillStyle = tDark;
                ctx.fillRect(oxT + half - 1, topY + glassPad, 2, Math.max(2, topH - glassPad));
                ctx.fillRect(oxT + padX + glassPad, oyT + tileSize - 2, gw, 2);

                // Bottom half (2,1)
                const oxB = 2 * tileSize;
                const oyB = tileSize;
                const botH = Math.floor(tileSize * 0.78);
                ctx.fillStyle = tDark;
                ctx.fillRect(oxB + padX - 1, oyB, winW + 2, botH + 1);
                ctx.fillStyle = tBase;
                ctx.fillRect(oxB + padX, oyB, winW, botH);
                ctx.fillStyle = '#7dd3fc';
                ctx.fillRect(oxB + padX + glassPad, oyB, gw, Math.max(2, botH - glassPad));
                ctx.fillStyle = '#fef08a';
                ctx.fillRect(oxB + padX + glassPad, oyB, Math.max(2, Math.floor(gw * 0.45)), Math.max(2, botH - glassPad));
                ctx.fillStyle = tDark;
                ctx.fillRect(oxB + half - 1, oyB, 2, Math.max(2, botH - glassPad));
                ctx.fillStyle = tLight;
                ctx.fillRect(oxB + padX - 2, oyB + botH - 1, winW + 4, 3);
            }

            // (3,1) sunbeam_floor: Translucent (~22% alpha) warm sunbeam patch projected onto room floor!
            {
                const ox = 3 * tileSize;
                const oy = tileSize;
                const padX = Math.max(3, Math.floor(tileSize * 0.12));
                const beamW = tileSize - padX * 2;
                const beamH = Math.max(10, Math.floor(tileSize * 0.78));
                ctx.fillStyle = 'rgba(254, 240, 138, 0.22)';
                ctx.fillRect(ox + padX, oy + 1, beamW, Math.floor(beamH * 0.55));
                ctx.fillStyle = 'rgba(254, 249, 195, 0.15)';
                ctx.fillRect(ox + padX + 2, oy + Math.floor(beamH * 0.55), beamW, Math.floor(beamH * 0.45));
                // Subtle mullion shadow cross inside sunbeam so it unmistakably reads as window light!
                ctx.fillStyle = 'rgba(15, 23, 42, 0.08)';
                ctx.fillRect(ox + half, oy + 2, 2, beamH - 2);
                ctx.fillRect(ox + padX + 2, oy + Math.floor(beamH * 0.48), beamW - 2, 2);
            }

            // (4,1) side_door_top & (5,1) side_door_threshold for vertical `pipeV` side-wall doorways
            {
                const oxTop = 4 * tileSize;
                const oyTop = tileSize;
                const stripW = Math.max(8, Math.floor(tileSize * 0.38));
                const stripX = oxTop + Math.floor((tileSize - stripW) / 2);
                ctx.fillStyle = tDark;
                ctx.fillRect(stripX - 1, oyTop, stripW + 2, Math.max(5, Math.floor(tileSize * 0.22)));
                ctx.fillStyle = tLight;
                ctx.fillRect(stripX, oyTop + 1, stripW, 2);
                ctx.fillStyle = 'rgba(251, 191, 36, 0.16)';
                ctx.fillRect(stripX, oyTop + Math.floor(tileSize * 0.22), stripW, tileSize - Math.floor(tileSize * 0.22));

                const oxThr = 5 * tileSize;
                const oyThr = tileSize;
                const thrX = oxThr + Math.floor((tileSize - stripW) / 2);
                ctx.fillStyle = 'rgba(15, 23, 42, 0.22)';
                ctx.fillRect(thrX - 1, oyThr, stripW + 2, tileSize);
                ctx.fillStyle = tBase;
                ctx.fillRect(thrX, oyThr, stripW, tileSize);
                ctx.fillStyle = tLight;
                ctx.fillRect(thrX + 1, oyThr, 2, tileSize);
            }
        }

        let dataUrl = '';
        try {
            if (typeof canvas.toDataURL === 'function') {
                dataUrl = canvas.toDataURL('image/png');
            }
        } catch (_) {}

        const compId = `__tw_portal_comp_${atId}`;
        const companionTs = {
            id: compId,
            name: `${(styleAT && styleAT.name) || 'Interior'} Portals`,
            filename: `${compId}.png`,
            imagePath: `assets/${compId}.png`,
            image: canvas,
            dataUrl,
            imagewidth: canvas.width,
            imageheight: canvas.height,
            tilewidth: tileSize,
            tileheight: tileSize,
            margin: 0,
            spacing: 0,
            columns: cols,
            rows,
            tilecount: cols * rows,
            isCollection: false,
            tileProperties: {},
            __twCompanionWallPortalTs: true
        };

        _companionByCacheKey.set(cacheKey, companionTs);
        _companionById.set(compId, companionTs);
        return companionTs;
    }

    /**
     * Resolves a cached procedural companion portal tileset by ID (`__tw_portal_comp_*`) for `rendering.js`.
     *
     * @param {string} tsId
     * @returns {Object|null}
     */
    function getCompanionTilesetById(tsId) {
        if (!tsId || typeof tsId !== 'string') return null;
        if (_companionById.has(tsId)) return _companionById.get(tsId);
        if (!tsId.startsWith('__tw_portal_comp_')) return null;
        const atId = tsId.slice('__tw_portal_comp_'.length);
        const st = getState();
        const at = st && Array.isArray(st.autotiles)
            ? st.autotiles.find(a => a && a.id === atId)
            : null;
        return ensureCompanionPortalTileset(at || null);
    }

    /**
     * Collects all procedural companion portal tilesets actively referenced by visible/present `layer.wallPortals`
     * so `exportTiledTMJ` and `exportPreExpandedTMJ` embed them ONLY when doors/arches/windows actually exist!
     *
     * @returns {Array<Object>}
     */
    function getActiveCompanionTilesetsForMap() {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers)) return [];
        const wpMod = root.TileWeaver.wallpaperFacade;
        const out = [];
        const seenIds = new Set();

        for (let li = 0; li < st.mapLayers.length; li++) {
            const layer = st.mapLayers[li];
            if (!layerHasWallPortals(layer)) continue;
            for (let pi = 0; pi < layer.wallPortals.length; pi++) {
                const p = layer.wallPortals[pi];
                if (!p) continue;
                const styleAT = resolveStyleAutotileForPortal(layer, p, wpMod);
                const comp = ensureCompanionPortalTileset(styleAT);
                if (comp && !seenIds.has(comp.id)) {
                    seenIds.add(comp.id);
                    out.push(comp);
                }
            }
        }
        return out;
    }

    /**
     * Resolves the best palette reference autotile for `portal` (preferring adjacent/host `wallpaper` autotile,
     * then `portal.autotileId`, then underlying `wall_9x3` autotile).
     */
    function resolveStyleAutotileForPortal(layer, portal, wpMod) {
        if (portal && portal.autotileId) {
            const explicit = findAutotileById(portal.autotileId);
            if (explicit) return explicit;
        }
        if (wpMod && typeof wpMod.findNearestWallpaperAutotile === 'function') {
            const nearWp = wpMod.findNearestWallpaperAutotile(layer, portal.col, portal.row, portal.span || 1);
            if (nearWp) return nearWp;
        }
        if (layer && Array.isArray(layer.data) && layer.data[portal.row]) {
            const c0 = layer.data[portal.row][portal.col] ||
                       layer.data[portal.row][portal.col - 1] ||
                       (layer.data[portal.row - 1] && layer.data[portal.row - 1][portal.col]);
            if (c0 && c0.autotileId) {
                const wallAt = findAutotileById(c0.autotileId);
                if (wallAt) return wallAt;
            }
        }
        const st = getState();
        if (st && Array.isArray(st.autotiles)) {
            return st.autotiles.find(a => a && (a.isWallpaper || a.mode === 'wallpaper')) || st.autotiles[0] || null;
        }
        return null;
    }

    /**
     * Resolves `{ tx, ty, tilesetId }` for a portal slot key, preferring artist-mapped coordinates on
     * `styleAT.mapping[slotKey]` and falling back to the cached `6x2` procedural companion sheet.
     *
     * @param {Object|null} styleAT
     * @param {string} slotKey
     * @returns {{ tx: number, ty: number, tilesetId: string }|null}
     */
    function resolvePortalSlotTile(styleAT, slotKey) {
        if (styleAT && styleAT.mapping && styleAT.mapping[slotKey]) {
            const raw = styleAT.mapping[slotKey];
            const coord = Array.isArray(raw) ? raw[0] : raw;
            if (coord && typeof coord.tx === 'number' && typeof coord.ty === 'number') {
                return {
                    tx: coord.tx,
                    ty: coord.ty,
                    tilesetId: styleAT.tilesetId
                };
            }
        }

        const compCoord = COMPANION_PORTAL_SLOT_COORDS[slotKey];
        if (!compCoord) return null;
        const compTs = ensureCompanionPortalTileset(styleAT);
        if (compTs) {
            return {
                tx: compCoord.tx,
                ty: compCoord.ty,
                tilesetId: compTs.id
            };
        }
        // Headless fallback without DOM document
        return {
            tx: compCoord.tx,
            ty: compCoord.ty,
            tilesetId: `__tw_portal_comp_${(styleAT && styleAT.id) || 'default_wp'}`
        };
    }

    // =========================================================================
    // SECTION 4: PER-CELL 2.5D PORTAL OVERLAY & PASSABILITY RESOLVERS
    // =========================================================================

    /**
     * Emits 2.5D portal overlays (`door` jambs/sills, overhead `arch` lintels, height-centered `window` panes,
     * and floor `sunbeam_floor` projections) for `(col, row)` on `layer`.
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @param {Object} [ctxInfo]
     * @param {number} [ctxInfo.plateauZ=0] - Underlying cliff plateau tier `Z` (`0..15`)
     * @param {number} [ctxInfo.defaultHeight=2] - Fallback facade drop height when no adjacent wallpaper exists
     * @returns {Array<Object>}
     */
    function resolvePortalOverlaysForCell(layer, col, row, ctxInfo = {}) {
        if (!layerHasWallPortals(layer)) return [];
        const st = getState();
        const mapH = (st && st.mapHeight) || 20;
        const wpMod = root.TileWeaver.wallpaperFacade;
        const baseZ = Math.max(0, ctxInfo.plateauZ | 0);
        const renderTierZ = baseZ + 1;
        const defH = Math.max(1, ctxInfo.defaultHeight || (st && st.wallpaperBrushHeight) || 2);

        const out = [];
        const list = layer.wallPortals;

        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!p) continue;
            const span = Math.max(1, p.span | 0);

            // 1. Vertical Side-Wall Door / Arch (`axis === 'v'`)
            if (p.axis === 'v') {
                if (col !== p.col || row < p.row || row >= p.row + span) continue;
                const styleAT = resolveStyleAutotileForPortal(layer, p, wpMod);
                const slotKey = (row === p.row) ? 'side_door_top' : 'side_door_threshold';
                const tileRef = resolvePortalSlotTile(styleAT, slotKey);
                if (tileRef) {
                    out.push({
                        tx: tileRef.tx,
                        ty: tileRef.ty,
                        tilesetId: tileRef.tilesetId,
                        autotileId: styleAT ? styleAT.id : undefined,
                        slotKey,
                        portalKind: p.kind,
                        portalAxis: 'v',
                        isPortalOverlay: true,
                        renderPass: (p.kind === 'arch' && row === p.row && span > 1) ? 'overBase' : 'underBase',
                        cliffPass: (p.kind === 'arch' && row === p.row && span > 1) ? 'tops' : 'walls',
                        derivedFlag: (p.kind === 'arch' && row === p.row && span > 1) ? 3 : 1,
                        elevationZ: renderTierZ,
                        sortKey: renderTierZ * 1000 + row * 2 + 0.35
                    });
                }
                continue;
            }

            // 2. Horizontal Door, Arch, or Window (`axis === 'h'`)
            if (col < p.col || col >= p.col + span || row < p.row) continue;

            // Determine effective wall drop height `effH` at this portal from host/adjacent wallpaper anchors
            const effH = resolveEffectivePortalDrop(layer, p, mapH, col);

            const dy = row - p.row;
            if (dy > effH + 1) continue;
            const styleAT = resolveStyleAutotileForPortal(layer, p, wpMod);

            // 2A. Window + Floor Sunbeam (`kind === 'window'`)
            if (p.kind === 'window') {
                if (effH <= 0) continue;
                if (dy >= 1 && dy <= effH) {
                    let winKey = null;
                    if (effH <= 2) {
                        if (dy === 1) winKey = 'window_1x1';
                    } else {
                        // Auto-center 2-tile tall window above wainscoting/baseboard (`dy = effH`)!
                        const topDy = Math.max(1, Math.floor((effH - 1) / 2));
                        if (dy === topDy) winKey = 'window_tall_top';
                        else if (dy === topDy + 1) winKey = 'window_tall_bot';
                    }
                    if (winKey) {
                        const winRef = resolvePortalSlotTile(styleAT, winKey);
                        if (winRef) {
                            out.push({
                                tx: winRef.tx,
                                ty: winRef.ty,
                                tilesetId: winRef.tilesetId,
                                autotileId: styleAT ? styleAT.id : undefined,
                                slotKey: winKey,
                                portalKind: 'window',
                                portalAxis: 'h',
                                isPortalOverlay: true,
                                renderPass: 'underBase',
                                cliffPass: 'walls',
                                derivedFlag: 2,
                                elevationZ: renderTierZ,
                                sortKey: renderTierZ * 1000 + row * 2 + 0.45
                            });
                        }
                    }
                } else if (dy === effH + 1 && p.castSunbeam !== false && row < mapH && !hasUnmaskedStructuralWallAt(layer, col, row)) {
                    const beamRef = resolvePortalSlotTile(styleAT, 'sunbeam_floor');
                    if (beamRef) {
                        out.push({
                            tx: beamRef.tx,
                            ty: beamRef.ty,
                            tilesetId: beamRef.tilesetId,
                            autotileId: styleAT ? styleAT.id : undefined,
                            slotKey: 'sunbeam_floor',
                            portalKind: 'window',
                            portalAxis: 'h',
                            isPortalOverlay: true,
                            isSunbeamOverlay: true,
                            renderPass: 'overBase',
                            cliffPass: 'walls',
                            derivedFlag: 0,
                            elevationZ: renderTierZ,
                            sortKey: renderTierZ * 1000 + row * 2 + 0.12
                        });
                    }
                }
                continue;
            }

            // 2B. Horizontal Doorway or Archway (`kind === 'door' | 'arch'`)
            const isLeftEdge = (col === p.col);
            const isRightEdge = (col === p.col + span - 1);

            if (dy === 0) {
                // Threshold sill along `rAnchor`
                const sillRef = resolvePortalSlotTile(styleAT, 'door_sill');
                if (sillRef) {
                    out.push({
                        tx: sillRef.tx,
                        ty: sillRef.ty,
                        tilesetId: sillRef.tilesetId,
                        autotileId: styleAT ? styleAT.id : undefined,
                        slotKey: 'door_sill',
                        portalKind: p.kind,
                        portalAxis: 'h',
                        isPortalOverlay: true,
                        renderPass: 'underBase',
                        cliffPass: 'walls',
                        derivedFlag: 1,
                        elevationZ: renderTierZ,
                        sortKey: renderTierZ * 1000 + row * 2 + 0.25
                    });
                }
            } else if (dy >= 1 && dy <= effH) {
                // Archway overhead lintel on `dy === 1` (`cliffPass: 'tops'`, `derivedFlag: 3` Overhang `*`)
                if (p.kind === 'arch' && dy === 1) {
                    const archKey = span === 1
                        ? 'arch_top_single'
                        : (isLeftEdge ? 'arch_top_l' : (isRightEdge ? 'arch_top_r' : 'arch_top_l'));
                    const archRef = resolvePortalSlotTile(styleAT, archKey);
                    if (archRef) {
                        out.push({
                            tx: archRef.tx,
                            ty: archRef.ty,
                            tilesetId: archRef.tilesetId,
                            autotileId: styleAT ? styleAT.id : undefined,
                            slotKey: archKey,
                            portalKind: 'arch',
                            portalAxis: 'h',
                            isPortalOverlay: true,
                            renderPass: 'overBase',
                            cliffPass: 'tops',
                            derivedFlag: 3,
                            elevationZ: renderTierZ,
                            sortKey: renderTierZ * 1000 + row * 2 + 0.85
                        });
                    }
                }

                // Left & right doorway/archway jamb moldings along inner passage edges
                if (isLeftEdge && !(p.kind === 'arch' && dy === 1)) {
                    const leftRef = resolvePortalSlotTile(styleAT, 'door_frame_l');
                    if (leftRef) {
                        out.push({
                            tx: leftRef.tx,
                            ty: leftRef.ty,
                            tilesetId: leftRef.tilesetId,
                            autotileId: styleAT ? styleAT.id : undefined,
                            slotKey: 'door_frame_l',
                            portalKind: p.kind,
                            portalAxis: 'h',
                            isPortalOverlay: true,
                            renderPass: 'underBase',
                            cliffPass: 'walls',
                            derivedFlag: 1,
                            elevationZ: renderTierZ,
                            sortKey: renderTierZ * 1000 + row * 2 + 0.30
                        });
                    }
                }
                if (isRightEdge && !(p.kind === 'arch' && dy === 1)) {
                    const rightRef = resolvePortalSlotTile(styleAT, 'door_frame_r');
                    if (rightRef) {
                        out.push({
                            tx: rightRef.tx,
                            ty: rightRef.ty,
                            tilesetId: rightRef.tilesetId,
                            autotileId: styleAT ? styleAT.id : undefined,
                            slotKey: 'door_frame_r',
                            portalKind: p.kind,
                            portalAxis: 'h',
                            isPortalOverlay: true,
                            renderPass: 'underBase',
                            cliffPass: 'walls',
                            derivedFlag: 1,
                            elevationZ: renderTierZ,
                            sortKey: renderTierZ * 1000 + row * 2 + 0.31
                        });
                    }
                }
            }
        }

        return out;
    }

    /**
     * Evaluates non-destructive derived passability for `door` and `arch` portals on `layer` at `(col, row)`:
     *   - `3` (`Overhang *`) on overhead `arch` lintel cells (`rAnchor + 1`)
     *   - `1` (`Passable O`) on open `door`/`arch` thresholds & walkthrough spans
     *   - `0` otherwise (deferring to wallpaper/cliff/floor passability)
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @returns {number} `0 | 1 | 3`
     */
    function getDerivedPortalPassabilityOnLayer(layer, col, row) {
        if (!layerHasWallPortals(layer) || layer.visible === false) return 0;
        const st = getState();
        const mapH = (st && st.mapHeight) || 20;
        const defH = Math.max(1, (st && st.wallpaperBrushHeight) || 2);
        const wpMod = root.TileWeaver.wallpaperFacade;
        const list = layer.wallPortals;

        let flag = 0;
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!p || (p.kind !== 'door' && p.kind !== 'arch')) continue;
            const span = Math.max(1, p.span | 0);
            if (p.axis === 'v') {
                if (col === p.col && row >= p.row && row < p.row + span) {
                    if (p.kind === 'arch' && row === p.row && span > 1) return 3;
                    flag = 1;
                }
            } else if (col >= p.col && col < p.col + span) {
                const effH = resolveEffectivePortalDrop(layer, p, mapH, col);
                const dy = row - p.row;
                if (dy === 1 && p.kind === 'arch' && effH >= 1) {
                    return 3; // Walk-under archway overhang `*`!
                }
                if (dy >= 0 && dy <= effH) {
                    flag = 1; // Walkable doorway threshold `O`!
                }
            }
        }
        return flag;
    }

    const wallPortalsApi = {
        COMPANION_PORTAL_SLOT_COORDS,
        isStructuralWallAutotile,
        hasRawStructuralWallCellAt,
        hasUnmaskedStructuralWallAt,
        ensureLayerWallPortals,
        layerHasWallPortals,
        cloneWallPortals,
        invalidatePortalSpatialIndex,
        isCellMaskedByOpenPortal,
        isCellPortalBarrierForRoomFill,
        isVerticalAnchorSuppressedByPortal,
        computePortalFootprint,
        findPortalAtCell,
        detectWallPortalSite,
        placeOrToggleWallPortal,
        pruneInvalidPortalsOnLayer,
        ensureCompanionPortalTileset,
        getCompanionTilesetById,
        getActiveCompanionTilesetsForMap,
        resolvePortalSlotTile,
        resolvePortalOverlaysForCell,
        getDerivedPortalPassabilityOnLayer
    };

    root.TileWeaver.wallPortals = wallPortalsApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = wallPortalsApi;
    }
})();

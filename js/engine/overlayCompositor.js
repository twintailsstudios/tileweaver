/**
 * @fileoverview overlayCompositor.js - Unified Cell Overlay Composition & Same-Layer `underBase` Ordering Pipeline
 * @subsystem Autotiling, Dual-Grid, 2.5D Cliffs & 2.5D Interior Wallpaper/Portal Compositor
 * @archetype Pure-ZeroAllocationFastPathCompositor
 * @frameBudget <= 0.001ms per cell on non-2.5D layers (4-boolean fast-path); <= 0.05ms per dirty region sync
 * @coordinateSpace GridTileXY [H][W] -> CellOverlayStack [FlatDualGrid -> 2.5D Cliff -> 2.5D Wallpaper -> Portals]
 * @stateInvariants Guarantees Dual-Grid edits, Static Stamps, Eraser, Flood-Fill, Map Resize, and Tileset Deletion
 *                  never clobber co-existing Cliff, Wallpaper, or Portal overlays (`Red Team R4 & R5`)
 * @historyTracked Invokes `history.recordCellDelta` prior to mutating `layer.data[row][col]` when `recordHistory=true`
 * @exportCompatibility Native JSON v3.3, Tiled TMJ 1.10+, Pre-Expanded 16px Phaser TMJ, and Canvas2D PNG Export
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL OVERVIEW & DEVELOPER EXTENSION GUIDE
 * ==================================================
 *
 * 1. WHY THIS MODULE EXISTS (`Red Team R4 & R5`):
 *    Previously, `autotile.js`, `viewport.js`, `cliffElevation.js`, and `tilesetManager.js` each built `cell.overlays`
 *    directly from `cliffElevation.resolveCliffOverlaysForCell()`, assuming 2.5D cliffs were the sole procedural
 *    overlay source. Centralizing overlay assembly here provides two critical guarantees:
 *      a) Overlay Survival: Editing Dual-Grid hardwood floors, painting furniture stamps, or resizing the map
 *         automatically preserves both 2.5D cliffs AND 2.5D interior wallpapers/portals.
 *      b) Same-Layer Furniture Protection (`shouldRenderOverlayUnderBase`):
 *         - On Ground layers (`layerHostsGround === true`), wallpaper renders `overBase` (on top of Dual-Grid floors).
 *         - On upper Decor/Wall layers (`layerHostsGround === false`), wallpaper & window overlays render `underBase`
 *           (BEHIND static bookcases, shelves, paintings, Collection props, and animated wall torches on the same layer!),
 *           while overhead archway lintels (`cliffPass === 'tops'`) still render `overBase`!
 *
 * 2. HOW TO REGISTER A FUTURE PROCEDURAL OVERLAY SOURCE (< 10 LINES):
 *    Add its per-cell resolver call inside `composeCellOverlays()` and tag its overlay items with a boolean discriminator
 *    flag (like `isCliffOverlay`, `isWallpaperOverlay`, `isPortalOverlay`) so `extractFlatDualGridOverlays()` strips stale
 *    procedural items cleanly on recomposition.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const EMPTY_OVERLAYS = Object.freeze([]);

    /**
     * Extracts non-procedural flat overlays (such as 15-tile `overlay_dualgrid` transitions) from `baseCell.overlays`,
     * filtering out synthesized 2.5D cliff, wallpaper, and portal entries prior to recomposition.
     *
     * @param {Object|null} baseCell
     * @returns {Array<Object>}
     */
    function extractFlatDualGridOverlays(baseCell) {
        if (!baseCell || !Array.isArray(baseCell.overlays) || baseCell.overlays.length === 0) {
            return EMPTY_OVERLAYS;
        }
        let hasProcedural = false;
        const src = baseCell.overlays;
        for (let i = 0; i < src.length; i++) {
            const ov = src[i];
            if (!ov || ov.isCliffOverlay || ov.isWallpaperOverlay || ov.isPortalOverlay) {
                hasProcedural = true;
                break;
            }
        }
        if (!hasProcedural) return src;

        const flat = [];
        for (let i = 0; i < src.length; i++) {
            const ov = src[i];
            if (ov && !ov.isCliffOverlay && !ov.isWallpaperOverlay && !ov.isPortalOverlay) {
                flat.push(ov);
            }
        }
        return flat;
    }

    /**
     * Authoritative single-cell overlay compositor combining:
     *   1. Flat Dual-Grid (`overlay_dualgrid`) transitions from `baseCell`
     *   2. 2.5D Cliff & Cliff Transition overlays (`cliffElevation.resolveCliffOverlaysForCell`)
     *   3. 2.5D Interior Wallpaper & Wall Portal overlays (`wallpaperFacade.resolveWallpaperAndPortalOverlaysForCell`)
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @param {Object|null} baseCell
     * @returns {Array<Object>}
     */
    function composeCellOverlays(layer, col, row, baseCell) {
        if (!layer || layer.type === 'objectgroup') return EMPTY_OVERLAYS;

        const flatOvs = extractFlatDualGridOverlays(baseCell);
        const cliffElev = root.TileWeaver.cliffElevation;
        const wpMod = root.TileWeaver.wallpaperFacade;
        const portals = root.TileWeaver.wallPortals;

        const checkCliffs = Boolean(
            cliffElev &&
            typeof cliffElev.resolveCliffOverlaysForCell === 'function' &&
            Array.isArray(layer.elevationVertices) &&
            layer.elevationVertices.length > 0
        );
        const checkWallpapers = Boolean(
            wpMod &&
            typeof wpMod.resolveWallpaperAndPortalOverlaysForCell === 'function' &&
            (wpMod.layerHasWallpapers(layer) || (portals && portals.layerHasWallPortals(layer)))
        );

        if (!checkCliffs && !checkWallpapers) {
            return flatOvs.length > 0 ? flatOvs.slice() : [];
        }

        const cliffOvs = checkCliffs ? cliffElev.resolveCliffOverlaysForCell(layer, col, row, baseCell) : EMPTY_OVERLAYS;
        const wpOvs = checkWallpapers ? wpMod.resolveWallpaperAndPortalOverlaysForCell(layer, col, row) : EMPTY_OVERLAYS;

        const nFlat = flatOvs ? flatOvs.length : 0;
        const nCliff = cliffOvs ? cliffOvs.length : 0;
        const nWp = wpOvs ? wpOvs.length : 0;
        const total = nFlat + nCliff + nWp;

        if (total === 0) return [];
        if (nFlat === total) return flatOvs.slice();
        if (nCliff === total) return cliffOvs;
        if (nWp === total) return wpOvs;

        const merged = new Array(total);
        let k = 0;
        for (let i = 0; i < nFlat; i++) merged[k++] = flatOvs[i];
        for (let i = 0; i < nCliff; i++) merged[k++] = cliffOvs[i];
        for (let i = 0; i < nWp; i++) merged[k++] = wpOvs[i];
        return merged;
    }

    /**
     * Synchronizes `layer.data[row][col]` with its composed procedural overlays:
     *   - Creates or updates `{ tx: -1, ty: -1, isOverlayOnly: true, overlays }` when `row[col]` has no concrete base tile.
     *   - Cleans up stale `isOverlayOnly` cells to `null` when all cliffs, wallpapers, and portals vacate `(col, row)`.
     *   - Preserves `isPortalMaskedWall: true` cells so removing a `door`/`arch` portal heals `wall_9x3` caps losslessly.
     *   - Updates `.overlays` non-destructively on concrete Dual-Grid, `wall_9x3`, static furniture, animated, & Collection cells.
     *
     * @param {number} layerIdx
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @param {boolean} [recordHistory=false]
     */
    function syncLayerCellWithOverlays(layerIdx, layer, col, row, recordHistory = false) {
        if (!layer || !Array.isArray(layer.data) || row < 0 || row >= layer.data.length) return;
        const rowData = layer.data[row];
        if (!Array.isArray(rowData) || col < 0 || col >= rowData.length) return;

        const existing = rowData[col];
        const hist = recordHistory ? root.TileWeaver.history : null;
        const recordCell = hist && hist.recordCellDelta;
        const portals = root.TileWeaver.wallPortals;

        // Case 1: Portal-masked structural `wall_9x3` cell
        if (existing && existing.isPortalMaskedWall) {
            const stillMasked = Boolean(portals && portals.isCellMaskedByOpenPortal(layer, col, row));
            if (!stillMasked && layerIdx >= 0 && root.TileWeaver.autotile && typeof root.TileWeaver.autotile.updateAutotileCell === 'function') {
                if (typeof recordCell === 'function') recordCell(layerIdx, col, row, existing);
                root.TileWeaver.autotile.updateAutotileCell(layerIdx, col, row);
                return;
            }
            const ovs = composeCellOverlays(layer, col, row, null);
            if (typeof recordCell === 'function') recordCell(layerIdx, col, row, existing);
            const maskedCell = {
                tx: -1,
                ty: -1,
                tilesetId: existing.tilesetId,
                autotileId: existing.autotileId,
                isOverlayOnly: true,
                isPortalMaskedWall: true
            };
            if (ovs.length > 0) maskedCell.overlays = ovs;
            rowData[col] = maskedCell;
            return;
        }

        // Case 2: Empty cell or pure `isOverlayOnly` cell
        if (!existing || existing.isOverlayOnly) {
            const ovs = composeCellOverlays(layer, col, row, null);
            if (ovs.length > 0) {
                if (typeof recordCell === 'function') recordCell(layerIdx, col, row, existing);
                rowData[col] = {
                    tx: -1,
                    ty: -1,
                    isOverlayOnly: true,
                    tilesetId: ovs[0].tilesetId || (existing && existing.tilesetId),
                    autotileId: ovs[0].autotileId || (existing && existing.autotileId),
                    overlays: ovs
                };
            } else if (existing) {
                if (typeof recordCell === 'function') recordCell(layerIdx, col, row, existing);
                rowData[col] = null;
            }
            return;
        }

        // Case 3: Concrete cell (Dual-Grid ground, `wall_9x3` cap, static stamp, animated tile, or Collection prop)
        const ovs = composeCellOverlays(layer, col, row, existing);
        const prevLen = Array.isArray(existing.overlays) ? existing.overlays.length : 0;
        if (ovs.length === 0 && prevLen === 0) return;

        if (typeof recordCell === 'function') recordCell(layerIdx, col, row, existing);
        const nextCell = Object.assign({}, existing);
        if (ovs.length > 0) {
            nextCell.overlays = ovs;
        } else {
            delete nextCell.overlays;
        }
        rowData[col] = nextCell;
    }

    /**
     * Batch-synchronizes procedural overlays across `[minC..maxC, minR..maxR]` on `layer`.
     *
     * @param {number} layerIdx
     * @param {Object} layer
     * @param {number} minC
     * @param {number} maxC
     * @param {number} minR
     * @param {number} maxR
     * @param {boolean} [recordHistory=false]
     */
    function syncLayerRegionOverlays(layerIdx, layer, minC, maxC, minR, maxR, recordHistory = false) {
        if (!layer || !Array.isArray(layer.data)) return;
        const rStart = Math.max(0, minR | 0);
        const rEnd = Math.min(layer.data.length - 1, maxR | 0);
        for (let r = rStart; r <= rEnd; r++) {
            const rowData = layer.data[r];
            if (!Array.isArray(rowData)) continue;
            const cStart = Math.max(0, minC | 0);
            const cEnd = Math.min(rowData.length - 1, maxC | 0);
            for (let c = cStart; c <= cEnd; c++) {
                syncLayerCellWithOverlays(layerIdx, layer, c, r, recordHistory);
            }
        }
    }

    /**
     * Determines whether an overlay item `ov` must render **behind** (`underBase`) `cell`'s base sprite
     * to prevent wallpaper from painting over same-layer bookcases, paintings, torches, and Collection furniture (`Red Team R4`).
     *
     * Rule:
     *   - Must be a non-overhang wallpaper or portal overlay (`(ov.isWallpaperOverlay || ov.isPortalOverlay) && ov.cliffPass !== 'tops' && ov.renderPass !== 'overBase'`).
     *   - `cell` must hold a concrete non-autotile prop (`!cell.autotileId && !cell.isDualGridComposite && !cell.isOverlayOnly`,
     *     which matches static tile stamps, animated wall torches `animTileId`, and Collection props `imageId`!).
     *   - On Dual-Grid ground layers (`layerHostsGround === true`), Dual-Grid/autotile floor tiles and redundant lowland
     *     base-fill turf tiles render *beneath* wallpaper (`overBase`), whereas genuine static/animated/Collection props
     *     placed onto opaque wall faces still layer *in front* of wallpaper (`underBase`) even on 1-layer maps!
     *
     * @param {Object|null} cell
     * @param {Object|null} ov
     * @param {boolean} layerHostsGround
     * @param {Object|null} [layer=null]
     * @param {number} [col=-1]
     * @param {number} [row=-1]
     * @returns {boolean}
     */
    function shouldRenderOverlayUnderBase(cell, ov, layerHostsGround, layer = null, col = -1, row = -1) {
        if (!ov || !cell) return false;
        if (!(ov.isWallpaperOverlay || ov.isPortalOverlay)) return false;
        if (ov.cliffPass === 'tops' || ov.renderPass === 'overBase') return false;
        if (cell.isOverlayOnly || cell.autotileId || cell.isDualGridComposite || cell.surfaceMaterialId) return false;
        if (layerHostsGround) {
            if (ov.isShadowOverlay || ov.isSunbeamOverlay) return false;
            if (!layer || col < 0 || row < 0) return false;
            const cliffElev = root.TileWeaver.cliffElevation;
            if (cliffElev && typeof cliffElev.isRedundantBaseTerrainFillTile === 'function' &&
                cliffElev.isRedundantBaseTerrainFillTile(layer, col, row, cell, null)) {
                return false;
            }
        }
        return true;
    }

    /**
     * Fast check returning `true` when `cell.overlays` contains at least one `'underBase'` overlay.
     * Avoids double `drawCellOverlays` calls on 99% of cells where all overlays draw `'overBase'`.
     *
     * @param {Object|null} cell
     * @param {boolean} layerHostsGround
     * @param {Object|null} [layer=null]
     * @param {number} [col=-1]
     * @param {number} [row=-1]
     * @returns {boolean}
     */
    function cellHasUnderBaseOverlays(cell, layerHostsGround, layer = null, col = -1, row = -1) {
        if (!cell || !Array.isArray(cell.overlays) || cell.overlays.length === 0) return false;
        if (cell.isOverlayOnly || cell.autotileId || cell.isDualGridComposite || cell.surfaceMaterialId) return false;
        if (layerHostsGround && (!layer || col < 0 || row < 0)) return false;
        const ovs = cell.overlays;
        for (let i = 0; i < ovs.length; i++) {
            if (shouldRenderOverlayUnderBase(cell, ovs[i], layerHostsGround, layer, col, row)) return true;
        }
        return false;
    }

    const overlayCompositorApi = {
        extractFlatDualGridOverlays,
        composeCellOverlays,
        syncLayerCellWithOverlays,
        syncLayerRegionOverlays,
        shouldRenderOverlayUnderBase,
        cellHasUnderBaseOverlays
    };

    root.TileWeaver.overlayCompositor = overlayCompositorApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = overlayCompositorApi;
    }
})();

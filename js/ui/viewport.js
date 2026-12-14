/**
 * @fileoverview TileWeaver - Viewport Interactions & Drawing Tools Controller
 * @subsystem Canvas Rendering & Viewport Engine / UI Input Controller
 * @frameBudget Sub-millisecond pointer transforms (<0.5ms); coalesced 60 FPS requestRender()
 * @coordinateSpace ScreenPX -> CanvasBoundingRect -> ViewportPanZoom -> WorldMapPX -> GridTileXY (col, row)
 * @stateInvariants Mutates layer.data [H][W], layer.terrainVertices [H+1][W+1], passabilityGrid, regionGrid, objects, zoomLevel, panX, panY
 * @historyTracked Pre-mutation delta transactions on strokes & pre-drag snapshots on object manipulation
 * @exportCompatibility Full compatibility with Native JSON v3.3 and Tiled TMJ 1.10+ GID objects
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};
    if (typeof require === 'function' && !root.TileWeaver.objectInteraction) {
        try {
            const path = require('path');
            const fs = require('fs');
            const p = path.join(__dirname, '..', 'engine', 'objectInteractionEngine.js');
            if (fs.existsSync(p)) require(p);
        } catch (_) {}
    }

    const { state } = root.TileWeaver.stateModule;
    const { showMessage } = root.TileWeaver.toast;

    function getHistoryApi() {
        return root.TileWeaver.history || {};
    }

    function beginStrokeHistory(label) {
        const hist = getHistoryApi();
        if (typeof hist.beginHistoryTransaction === 'function') {
            hist.beginHistoryTransaction(label);
            return 'tx';
        }
        if (typeof hist.pushHistoryState === 'function') {
            hist.pushHistoryState();
        }
        return 'snapshot';
    }

    function commitStrokeHistory(mode) {
        const hist = getHistoryApi();
        if (mode === 'tx' && typeof hist.commitHistoryTransaction === 'function') {
            hist.commitHistoryTransaction();
        }
    }

    function recordCellBeforeWrite(layerIdx, col, row, prevCell) {
        const hist = getHistoryApi();
        if (typeof hist.recordCellDelta === 'function') {
            hist.recordCellDelta(layerIdx, col, row, prevCell);
        }
    }

    function recordVertexBeforeWrite(layerIdx, vx, vy, prevVal) {
        const hist = getHistoryApi();
        if (typeof hist.recordVertexDelta === 'function') {
            hist.recordVertexDelta(layerIdx, vx, vy, prevVal);
        }
    }

    function recordPassabilityBeforeWrite(col, row, prevVal) {
        const hist = getHistoryApi();
        if (typeof hist.recordPassabilityDelta === 'function') {
            hist.recordPassabilityDelta(col, row, prevVal);
        }
    }

    function recordRegionBeforeWrite(col, row, prevVal) {
        const hist = getHistoryApi();
        if (typeof hist.recordRegionDelta === 'function') {
            hist.recordRegionDelta(col, row, prevVal);
        }
    }

    function invalidateLayerChunks(layerIdx, col, row, radius, southExtraTiles) {
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;
        const rend = root.TileWeaver.rendering;
        if (rend && typeof rend.markLayerChunkDirty === 'function') {
            rend.markLayerChunkDirty(layerIdx, col, row, radius, southExtraTiles);
        }
    }

    function scheduleMapRedraw(immediate = false) {
        const rend = root.TileWeaver.rendering;
        if (!rend) return;
        if (immediate || typeof rend.requestRender !== 'function') {
            rend.drawMap();
        } else {
            rend.requestRender();
        }
    }

    /**
     * Resolves effective alignment metadata (`effectiveAlign`, `anchorOffX`, `anchorOffY`,
     * `isGid`, `isPoint`, `isVectorShape`) for an object entity on an Object Layer.
     */
    function resolveObjectAlignmentMeta(obj) {
        const isPoint = Boolean(obj && obj.point);
        const isGid = Boolean(obj && obj.gid && obj.gid > 0);
        if (!obj || !isGid) {
            return {
                effectiveAlign: isPoint ? 'center' : (obj && obj.alignment ? obj.alignment : 'topleft'),
                anchorOffX: 0,
                anchorOffY: 0,
                isGid: false,
                isPoint,
                isVectorShape: !isPoint
            };
        }

        let matchedTs = obj.tilesetId && Array.isArray(state.tilesets)
            ? state.tilesets.find(t => t && t.id === obj.tilesetId)
            : null;
        if (!matchedTs && Array.isArray(state.tilesets)) {
            const cleanGid = (obj.gid >>> 0) & 0x1FFFFFFF;
            for (let i = state.tilesets.length - 1; i >= 0; i--) {
                if (state.tilesets[i] && cleanGid >= (state.tilesets[i].firstgid || 1)) {
                    matchedTs = state.tilesets[i];
                    break;
                }
            }
        }

        let imgAnchor = '';
        let anchorOffX = 0;
        let anchorOffY = 0;
        if (matchedTs && matchedTs.isCollection && Array.isArray(matchedTs.images)) {
            const hasObjImgId = obj.imageId !== undefined && obj.imageId !== null && obj.imageId !== '';
            const imgObj = (hasObjImgId ? matchedTs.images.find(im => im && (im.id === obj.imageId || String(im.id) === String(obj.imageId))) : null) ||
                           (obj.localTileId !== undefined ? matchedTs.images.find(im => im && im.tileId === obj.localTileId) : null);
            if (imgObj) {
                imgAnchor = imgObj.anchor || '';
                anchorOffX = imgObj.anchorOffsetX || 0;
                anchorOffY = imgObj.anchorOffsetY || 0;
            }
        }

        return {
            effectiveAlign: obj.alignment || (matchedTs && matchedTs.objectalignment) || imgAnchor || 'bottomleft',
            anchorOffX,
            anchorOffY,
            isGid: true,
            isPoint: false,
            isVectorShape: false
        };
    }

    /**
     * Evaluates whether object grid snapping is currently active (`state.objectSnapToGrid` or `Shift` key).
     */
    function isObjectSnapActive(shiftOverride = false) {
        const rend = root.TileWeaver.rendering;
        if (rend && typeof rend.isObjectSnapEnabled === 'function') {
            return rend.isObjectSnapEnabled(shiftOverride);
        }
        return Boolean(state.objectSnapToGrid || shiftOverride || state.isShiftPressed);
    }

    /**
     * Resolves active object grid snap step in pixels (`TILE_SIZE` for `'full'`, `TILE_SIZE / 2` for `'half'`).
     */
    function resolveObjectSnapStep() {
        const rend = root.TileWeaver.rendering;
        if (rend && typeof rend.getObjectSnapStep === 'function') {
            return rend.getObjectSnapStep();
        }
        const tileSize = Math.max(1, state.TILE_SIZE || 32);
        return state.objectSnapStepMode === 'half' ? Math.max(1, Math.round(tileSize / 2)) : tileSize;
    }

    /**
     * Snaps an object origin `(rawX, rawY)` using alignment-aware grid rules.
     */
    function snapObjectCoords(rawX, rawY, width, height, rawAlign, options = null) {
        const rend = root.TileWeaver.rendering;
        if (rend && typeof rend.snapObjectOriginToGrid === 'function') {
            return rend.snapObjectOriginToGrid(rawX, rawY, width, height, rawAlign, options);
        }
        const step = resolveObjectSnapStep();
        return {
            x: Math.round(rawX / step) * step,
            y: Math.round(rawY / step) * step
        };
    }

    /**
     * Computes exact visual bounding box `{ x, y, w, h }` of a map object,
     * honoring GID alignment (`bottom-left`, `bottom-center`, `top-left`, etc.) and collection anchor offsets.
     */
    function getObjectVisualBounds(obj) {
        const tileSize = state.TILE_SIZE || 32;
        const objW = obj.width || tileSize;
        const objH = obj.height || tileSize;
        const meta = resolveObjectAlignmentMeta(obj);
        if (!meta.isGid) {
            return { x: obj.x || 0, y: obj.y || 0, w: objW, h: objH };
        }

        const computeAlignedOrigin = root.TileWeaver.rendering && root.TileWeaver.rendering.computeAlignedOrigin;
        if (typeof computeAlignedOrigin === 'function') {
            const aligned = computeAlignedOrigin(obj.x || 0, obj.y || 0, objW, objH, meta.effectiveAlign);
            return { x: aligned.x + meta.anchorOffX, y: aligned.y + meta.anchorOffY, w: objW, h: objH };
        }
        return { x: obj.x || 0, y: (obj.y || 0) - objH, w: objW, h: objH };
    }

    /**
     * Tracks cells already painted during the current drag stroke when a Floor / Surface Variation Swatch
     * is active so cursor micro-movements never flicker mid-stroke, while a new stroke re-rolls cleanly.
     * @type {Set<number>}
     */
    const visitedSurfaceCells = new Set();

    /**
     * Resolves the currently active `isSurface: true` Floor Swatch object, or `null` when in raw stamp mode.
     * @returns {Object|null}
     */
    function resolveActiveSurfaceMaterial() {
        if (typeof state.getActiveSurfaceMaterial === 'function') {
            return state.getActiveSurfaceMaterial();
        }
        if (!state.activeSurfaceMaterialId || !Array.isArray(state.materials)) return null;
        return state.materials.find(m => m && m.isSurface && m.id === state.activeSurfaceMaterialId) || null;
    }

    /**
     * Zero-allocation pointer-indexed FIFO Breadth-First Search (BFS) Flood Fill Algorithm.
     * Supports both static raw tile fills and `isSurface: true` Floor Swatch variation fills,
     * automatically unifying contiguous cells sharing `surfaceMaterialId` or empty/`isOverlayOnly` room interiors.
     *
     * @param {number} layerIndex - Target layer index in `state.mapLayers`.
     * @param {number} startCol - Starting grid column.
     * @param {number} startRow - Starting grid row.
     * @param {Object|null} targetTile - Sampled starting cell (optional; read from `layer.data`).
     * @param {Object|null} fillTile - Static tile object to fill when not using a Floor Swatch.
     * @param {Object|null} [options=null] - Optional `{ surfaceMaterial, strokeSalt }` for Floor Swatch fills.
     */
    function floodFill(layerIndex, startCol, startRow, targetTile, fillTile, options = null) {
        const layer = state.mapLayers[layerIndex];
        if (!layer || layer.locked || layer.visible === false || !layer.data) return;
        if (startRow < 0 || startRow >= state.mapHeight || startCol < 0 || startCol >= state.mapWidth) return;
        if (!layer.data[startRow]) return;

        const surfaceMat = (options && options.surfaceMaterial) || (!fillTile ? resolveActiveSurfaceMaterial() : null);
        const surfEng = root.TileWeaver.surfaceVariationEngine;
        const useSurfaceSampler = Boolean(surfaceMat && surfEng && typeof surfEng.buildSurfaceCellForLayer === 'function');
        const strokeSalt = (options && typeof options.strokeSalt === 'number')
            ? options.strokeSalt
            : (state.surfaceStrokeSalt || 0);

        const isEmptyBaseCell = (t) => !t || Boolean(t.isOverlayOnly || t.tx < 0 || t.ty < 0);

        const isSameTile = (t1, t2) => {
            if (isEmptyBaseCell(t1) && isEmptyBaseCell(t2)) return true;
            if (isEmptyBaseCell(t1) || isEmptyBaseCell(t2)) return false;
            return t1.tx === t2.tx &&
                   t1.ty === t2.ty &&
                   t1.tilesetId === t2.tilesetId &&
                   Boolean(t1.flipH) === Boolean(t2.flipH) &&
                   Boolean(t1.flipV) === Boolean(t2.flipV) &&
                   (t1.rotation || 0) === (t2.rotation || 0);
        };

        const target = layer.data[startRow][startCol];
        const targetIsEmpty = isEmptyBaseCell(target);
        const targetSurfaceId = (!targetIsEmpty && target && target.surfaceMaterialId) ? target.surfaceMaterialId : null;

        if (!useSurfaceSampler && !targetSurfaceId && isSameTile(target, fillTile)) return;

        const matchesTargetRegion = (cand) => {
            if (targetIsEmpty) return isEmptyBaseCell(cand);
            if (targetSurfaceId) {
                return Boolean(cand && !isEmptyBaseCell(cand) && cand.surfaceMaterialId === targetSurfaceId);
            }
            return isSameTile(cand, target);
        };

        const startKey = (startRow << 16) | startCol;
        const queue = [startKey];
        const visited = new Set();
        visited.add(startKey);

        const cliffElev = root.TileWeaver.cliffElevation;
        const compositor = root.TileWeaver.overlayCompositor;
        const hasElev = Boolean(cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices));

        // Pass 1: Discover contiguous target region via pointer-indexed BFS without mutating neighbors mid-search
        let head = 0;
        while (head < queue.length) {
            const key = queue[head++];
            const col = key & 0xFFFF;
            const row = (key >>> 16) & 0xFFFF;

            const nRight = col + 1;
            if (nRight < state.mapWidth && layer.data[row]) {
                const nKey = (row << 16) | nRight;
                if (!visited.has(nKey) && matchesTargetRegion(layer.data[row][nRight])) {
                    visited.add(nKey);
                    queue.push(nKey);
                }
            }
            const nLeft = col - 1;
            if (nLeft >= 0 && layer.data[row]) {
                const nKey = (row << 16) | nLeft;
                if (!visited.has(nKey) && matchesTargetRegion(layer.data[row][nLeft])) {
                    visited.add(nKey);
                    queue.push(nKey);
                }
            }
            const nDown = row + 1;
            if (nDown < state.mapHeight && layer.data[nDown]) {
                const nKey = (nDown << 16) | col;
                if (!visited.has(nKey) && matchesTargetRegion(layer.data[nDown][col])) {
                    visited.add(nKey);
                    queue.push(nKey);
                }
            }
            const nUp = row - 1;
            if (nUp >= 0 && layer.data[nUp]) {
                const nKey = (nUp << 16) | col;
                if (!visited.has(nKey) && matchesTargetRegion(layer.data[nUp][col])) {
                    visited.add(nKey);
                    queue.push(nKey);
                }
            }
        }

        if (queue.length === 0) return;

        // Pass 2: Sort packed `(row << 16) | col` keys in ascending scanline order (top-to-bottom, left-to-right)
        // so 3x3 / 5x5 neighbor anti-clumping and checkerboard / running-bond phases evaluate cleanly!
        queue.sort((a, b) => a - b);

        if (useSurfaceSampler) {
            for (let i = 0; i < queue.length; i++) {
                const k = queue[i];
                const c = k & 0xFFFF;
                const r = (k >>> 16) & 0xFFFF;
                const prev = layer.data[r][c];
                recordCellBeforeWrite(layerIndex, c, r, prev);
                // Sentinel reset prevents unvisited old floor tiles below/right from over-constraining new rolls
                if (prev && !prev.isOverlayOnly) {
                    layer.data[r][c] = Object.assign({}, prev, { tx: -9999, ty: -9999 });
                }
            }
            for (let i = 0; i < queue.length; i++) {
                const k = queue[i];
                const c = k & 0xFFFF;
                const r = (k >>> 16) & 0xFFFF;
                layer.data[r][c] = surfEng.buildSurfaceCellForLayer(layer, c, r, surfaceMat, strokeSalt);
            }
        } else {
            for (let i = 0; i < queue.length; i++) {
                const k = queue[i];
                const col = k & 0xFFFF;
                const row = (k >>> 16) & 0xFFFF;
                const prevCell = layer.data[row][col];
                recordCellBeforeWrite(layerIndex, col, row, prevCell);
                let nextCell = fillTile ? { ...fillTile } : null;
                if (nextCell) {
                    if (compositor && typeof compositor.composeCellOverlays === 'function') {
                        const ovs = compositor.composeCellOverlays(layer, col, row, prevCell || nextCell);
                        if (ovs && ovs.length > 0) nextCell.overlays = ovs;
                    } else if (hasElev) {
                        const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, col, row, nextCell);
                        if (cliffOvs && cliffOvs.length > 0) nextCell.overlays = cliffOvs;
                    }
                } else if (compositor && typeof compositor.composeCellOverlays === 'function') {
                    const remOvs = compositor.composeCellOverlays(layer, col, row, null);
                    if (remOvs && remOvs.length > 0) {
                        nextCell = {
                            tx: -1,
                            ty: -1,
                            isOverlayOnly: true,
                            tilesetId: remOvs[0].tilesetId,
                            autotileId: remOvs[0].autotileId,
                            overlays: remOvs
                        };
                    }
                }
                layer.data[row][col] = nextCell;
            }
        }

        const wpMod = root.TileWeaver.wallpaperFacade;
        if (wpMod && typeof wpMod.reconcileWallpaperAnchorsInBox === 'function') {
            wpMod.reconcileWallpaperAnchorsInBox(layerIndex, 0, state.mapWidth - 1, 0, state.mapHeight - 1);
        }
        state.isDirty = true;
        invalidateLayerChunks(layerIndex);
    }

    /**
     * Eyedropper Tool: Selects tile, Dual-Grid swatch, or object at (col, row).
     */
    function pickTile(col, row) {
        if (col < 0 || col >= state.mapWidth || row < 0 || row >= state.mapHeight) return;

        const tileSize = state.TILE_SIZE || 32;
        const cellX = col * tileSize;
        const cellY = row * tileSize;
        const { drawMap, drawTileset } = root.TileWeaver.rendering;

        for (let l = state.mapLayers.length - 1; l >= 0; l--) {
            const layer = state.mapLayers[l];
            if (!layer || layer.visible === false) continue;

            // 1. Object Group Layer
            if (layer.type === 'objectgroup' && layer.objects && layer.objects.length > 0) {
                let clickedObj = null;
                for (let i = layer.objects.length - 1; i >= 0; i--) {
                    const o = layer.objects[i];
                    if (o.visible === false) continue;

                    const b = getObjectVisualBounds(o);
                    if (cellX < (b.x + b.w) && (cellX + tileSize) > b.x && cellY < (b.y + b.h) && (cellY + tileSize) > b.y) {
                        clickedObj = o;
                        break;
                    }
                }

                if (clickedObj) {
                    state.selectedObjectId = clickedObj.id;
                    state.inspectorTargetMode = 'object';
                    state.activeLayerIndex = l;

                    if (root.TileWeaver.layerManager && root.TileWeaver.layerManager.renderLayersList) {
                        root.TileWeaver.layerManager.renderLayersList();
                    }

                    let matchedTs = null;
                    if (clickedObj.tilesetId) {
                        const tsIdx = state.tilesets.findIndex(t => t.id === clickedObj.tilesetId);
                        if (tsIdx >= 0) {
                            state.activeTilesetIndex = tsIdx;
                            matchedTs = state.tilesets[tsIdx];
                            if (matchedTs.isCollection && clickedObj.imageId !== undefined && clickedObj.imageId !== null && clickedObj.imageId !== '') {
                                matchedTs.activeImageId = clickedObj.imageId;
                            } else if (!matchedTs.isCollection) {
                                const tsCols = matchedTs.columns || Math.max(1, Math.floor((matchedTs.image ? matchedTs.image.width : 160) / (matchedTs.tilewidth || tileSize)));
                                if (clickedObj.tx !== undefined && clickedObj.ty !== undefined) {
                                    state.selectedStamp = { col: clickedObj.tx, row: clickedObj.ty, width: 1, height: 1 };
                                } else if (clickedObj.localTileId !== undefined) {
                                    state.selectedStamp = { col: clickedObj.localTileId % tsCols, row: Math.floor(clickedObj.localTileId / tsCols), width: 1, height: 1 };
                                }
                            }
                        }
                    }

                    if (!matchedTs && clickedObj.gid && clickedObj.gid > 0) {
                        const gid = (clickedObj.gid >>> 0) & 0x1FFFFFFF;
                        for (let tsIdx = state.tilesets.length - 1; tsIdx >= 0; tsIdx--) {
                            if (gid >= (state.tilesets[tsIdx].firstgid || 1)) {
                                matchedTs = state.tilesets[tsIdx];
                                state.activeTilesetIndex = tsIdx;
                                const localId = gid - (matchedTs.firstgid || 1);
                                if (matchedTs.isCollection && matchedTs.images) {
                                    const hasExplicitTileIds = matchedTs.images.some(img => img && typeof img.tileId === 'number');
                                    const imgObj = matchedTs.images.find(img => img && img.tileId === localId) ||
                                                   matchedTs.images.find(img => img && (img.id === localId || String(img.id) === String(localId))) ||
                                                   (!hasExplicitTileIds ? matchedTs.images[localId] : null) ||
                                                   matchedTs.images[0];
                                    if (imgObj) matchedTs.activeImageId = imgObj.id;
                                } else {
                                    const tsCols = matchedTs.columns || Math.max(1, Math.floor((matchedTs.image ? matchedTs.image.width : 160) / tileSize));
                                    const tx = localId % tsCols;
                                    const ty = Math.floor(localId / tsCols);
                                    state.selectedStamp = { col: tx, row: ty, width: 1, height: 1 };
                                }
                                break;
                            }
                        }
                    }

                    if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.renderTilesetSelect) {
                        root.TileWeaver.tilesetManager.renderTilesetSelect();
                    }
                    if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool) {
                        // WHY (RT-08): Only arm `objectPlace` when picking a tile/collection GID prop; vector shapes select `objectSelect`!
                        const isGidOrTileObj = Boolean((clickedObj.gid && clickedObj.gid > 0) || clickedObj.tilesetId);
                        root.TileWeaver.tools.selectTool(isGidOrTileObj ? 'objectPlace' : 'objectSelect');
                    }
                    if (root.TileWeaver.tileProperties) {
                        if (root.TileWeaver.tileProperties.ensureInspectorOpen) {
                            root.TileWeaver.tileProperties.ensureInspectorOpen();
                        }
                        if (root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel) {
                            root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel();
                        }
                    }
                    if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.scrollToSelectedTile) {
                        root.TileWeaver.tilesetManager.scrollToSelectedTile();
                    }

                    drawTileset();
                    drawMap();

                    const objLabel = clickedObj.name || (matchedTs ? matchedTs.name : 'Object');
                    showMessage(`Picked Object ID #${clickedObj.id} ('${objLabel}') from ${layer.name}`, 'info');
                    return;
                }
            }

            const tile = (layer.data && layer.data[row]) ? layer.data[row][col] : null;

            // 1B. 2.5D Elevated Cliff Cell (`layer.elevationVertices`)
            const cliffElev = root.TileWeaver.cliffElevation;
            if (cliffElev && Array.isArray(layer.elevationVertices) && layer.elevationVertices[row] && layer.elevationVertices[row + 1]) {
                const p00 = layer.elevationVertices[row][col] | 0;
                const p10 = layer.elevationVertices[row][col + 1] | 0;
                const p01 = layer.elevationVertices[row + 1][col] | 0;
                const p11 = layer.elevationVertices[row + 1][col + 1] | 0;
                const z00 = p00 & 0xFF;
                const z10 = p10 & 0xFF;
                const z01 = p01 & 0xFF;
                const z11 = p11 & 0xFF;
                const maxZ = Math.max(z00, z10, z01, z11);
                if (maxZ > 0) {
                    const isInterior = (z00 === z10 && z10 === z01 && z01 === z11);
                    const hasPaintedGroundBiome = isInterior &&
                        state.currentTool === 'terrain' &&
                        layer.terrainVertices &&
                        layer.terrainVertices[row] &&
                        (layer.terrainVertices[row][col] || 0) !== 0;

                    if (!hasPaintedGroundBiome) {
                        const domPacked = z00 === maxZ ? p00 : (z10 === maxZ ? p10 : (z01 === maxZ ? p01 : p11));
                        const styleIdx = (domPacked >>> 8) & 0xFF;
                        const cliffAT = typeof cliffElev.resolveCliffAutotileByStyleIdx === 'function'
                            ? cliffElev.resolveCliffAutotileByStyleIdx(styleIdx)
                            : null;
                        const cliffMat = cliffAT && Array.isArray(state.materials)
                            ? state.materials.find(m => m && m.isCliff && (
                                (Array.isArray(m.autotileIds) && m.autotileIds.includes(cliffAT.id)) ||
                                (cliffAT.mat1Name && String(m.name || '').toLowerCase() === String(cliffAT.mat1Name).toLowerCase())
                            ))
                            : null;
                        if (cliffMat && root.TileWeaver.terrainSwatches) {
                            state.activeLayerIndex = l;
                            state.selectedObjectId = null;
                            state.inspectorTargetMode = 'tile';
                            if (root.TileWeaver.layerManager && root.TileWeaver.layerManager.renderLayersList) {
                                root.TileWeaver.layerManager.renderLayersList();
                            }
                            root.TileWeaver.terrainSwatches.selectMaterialSwatch(cliffMat.id);
                            root.TileWeaver.terrainSwatches.setSidebarTab('swatches');
                            if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool && state.currentTool !== 'cliff') {
                                root.TileWeaver.tools.selectTool('cliff');
                            }
                            showMessage(`Picked '${cliffMat.name}' Cliff (Tier Z=${maxZ})!`, 'info');
                            return;
                        }
                    }
                }
            }

            // 1C. 2.5D Interior Wallpaper Curtain Cell (`layer.wallpapers`) — picks Wallpaper Swatch unless covered by a concrete static prop
            const wpModPick = root.TileWeaver.wallpaperFacade;
            const hasConcreteStaticProp = Boolean(tile && !tile.isOverlayOnly && !tile.autotileId && !tile.isDualGridComposite && !tile.surfaceMaterialId);
            if (!hasConcreteStaticProp && wpModPick && typeof wpModPick.findActiveAnchorCoveringCell === 'function') {
                const hitAnchor = wpModPick.findActiveAnchorCoveringCell(layer, col, row);
                if (hitAnchor && hitAnchor.autotileId && root.TileWeaver.terrainSwatches) {
                    const wpMat = Array.isArray(state.materials)
                        ? state.materials.find(m => m && m.isWallpaper && (
                            m.id === `wall_${hitAnchor.autotileId}` ||
                            (Array.isArray(m.autotileIds) && m.autotileIds.includes(hitAnchor.autotileId))
                        ))
                        : null;
                    if (wpMat) {
                        state.activeLayerIndex = l;
                        state.selectedObjectId = null;
                        state.inspectorTargetMode = 'tile';
                        state.wallpaperBrushHeight = hitAnchor.height || state.wallpaperBrushHeight || 2;
                        if (root.TileWeaver.layerManager && root.TileWeaver.layerManager.renderLayersList) {
                            root.TileWeaver.layerManager.renderLayersList();
                        }
                        root.TileWeaver.terrainSwatches.selectMaterialSwatch(wpMat.id);
                        root.TileWeaver.terrainSwatches.setSidebarTab('swatches');
                        if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool && state.currentTool !== 'wallpaper') {
                            root.TileWeaver.tools.selectTool('wallpaper');
                        }
                        if (root.TileWeaver.wallpaperBrushHud && typeof root.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI === 'function') {
                            root.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI();
                        }
                        showMessage(`Picked '${wpMat.name}' Wallpaper (${hitAnchor.height || 2}x)!`, 'info');
                        return;
                    }
                }
            }

            // 2. Dual-Grid Terrain Cell
            if (layer.terrainVertices && layer.terrainVertices[row] && layer.terrainVertices[row][col] !== undefined &&
                tile && (tile.isDualGridComposite || tile.autotileId)) {
                const at = tile.autotileId ? state.autotiles.find(a => a.id === tile.autotileId) : null;
                const isDg = tile.isDualGridComposite || (at && (at.mode === 'dualgrid' || at.mode === 'overlay_dualgrid'));
                if (isDg) {
                    const vertexVal = layer.terrainVertices[row][col];
                    const mat = root.TileWeaver.terrainSwatches ? root.TileWeaver.terrainSwatches.getMaterialByVertexValue(vertexVal) : null;
                    if (mat) {
                        state.activeLayerIndex = l;
                        state.selectedObjectId = null;
                        state.inspectorTargetMode = 'tile';
                        if (root.TileWeaver.layerManager && root.TileWeaver.layerManager.renderLayersList) {
                            root.TileWeaver.layerManager.renderLayersList();
                        }
                        root.TileWeaver.terrainSwatches.selectMaterialSwatch(mat.id);
                        root.TileWeaver.terrainSwatches.setSidebarTab('swatches');
                        if (root.TileWeaver.tileProperties) {
                            if (root.TileWeaver.tileProperties.ensureInspectorOpen) {
                                root.TileWeaver.tileProperties.ensureInspectorOpen();
                            }
                            if (root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel) {
                                root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel(tile.tx || 0, tile.ty || 0);
                            }
                        }
                        return;
                    }
                }
            }

            // 2B. Floor / Surface Variation Swatch Cell (`tile.surfaceMaterialId`)
            if (tile && !tile.isOverlayOnly && tile.surfaceMaterialId && Array.isArray(state.materials)) {
                const surfMat = state.materials.find(m => m && m.isSurface && m.id === tile.surfaceMaterialId);
                if (surfMat && root.TileWeaver.terrainSwatches) {
                    state.activeLayerIndex = l;
                    state.selectedObjectId = null;
                    state.inspectorTargetMode = 'tile';
                    const surfTsIdx = state.tilesets.findIndex(t => t && t.id === surfMat.tilesetId);
                    if (surfTsIdx >= 0) {
                        state.activeTilesetIndex = surfTsIdx;
                        if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.renderTilesetSelect) {
                            root.TileWeaver.tilesetManager.renderTilesetSelect();
                        }
                    }
                    state.selectedStamp = { col: tile.tx || surfMat.tx || 0, row: tile.ty || surfMat.ty || 0, width: 1, height: 1 };
                    if (root.TileWeaver.layerManager && root.TileWeaver.layerManager.renderLayersList) {
                        root.TileWeaver.layerManager.renderLayersList();
                    }
                    root.TileWeaver.terrainSwatches.selectMaterialSwatch(surfMat.id);
                    root.TileWeaver.terrainSwatches.setSidebarTab('swatches');
                    if (root.TileWeaver.tileProperties) {
                        if (root.TileWeaver.tileProperties.ensureInspectorOpen) {
                            root.TileWeaver.tileProperties.ensureInspectorOpen();
                        }
                        if (root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel) {
                            root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel(tile.tx || 0, tile.ty || 0);
                        }
                    }
                    drawTileset();
                    drawMap();
                    showMessage(`Picked Floor Swatch '${surfMat.name}'!`, 'info');
                    return;
                }
            }

            // 3. Standard Grid or Collection Tile Cell
            if (tile && !tile.isOverlayOnly && tile.tx >= 0 && tile.ty >= 0) {
                state.activeLayerIndex = l;
                state.selectedObjectId = null;
                state.inspectorTargetMode = 'tile';
                if (root.TileWeaver.layerManager && root.TileWeaver.layerManager.renderLayersList) {
                    root.TileWeaver.layerManager.renderLayersList();
                }

                const tsIdx = state.tilesets.findIndex(t => t.id === tile.tilesetId);
                if (tsIdx >= 0) {
                    state.activeTilesetIndex = tsIdx;
                    const matchedTs = state.tilesets[tsIdx];
                    if (matchedTs && matchedTs.isCollection) {
                        if (tile.imageId) matchedTs.activeImageId = tile.imageId;
                        if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.renderTilesetSelect) {
                            root.TileWeaver.tilesetManager.renderTilesetSelect();
                        }
                        const imgObj = matchedTs.images ? matchedTs.images.find(img => img.id === tile.imageId) : null;
                        const imgName = imgObj ? imgObj.name : 'Image';
                        if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool) {
                            root.TileWeaver.tools.selectTool('objectPlace');
                        }
                        if (root.TileWeaver.tileProperties) {
                            if (root.TileWeaver.tileProperties.ensureInspectorOpen) {
                                root.TileWeaver.tileProperties.ensureInspectorOpen();
                            }
                            if (root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel) {
                                root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel();
                            }
                        }
                        if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.scrollToSelectedTile) {
                            root.TileWeaver.tilesetManager.scrollToSelectedTile();
                        }
                        drawTileset();
                        showMessage(`Picked Collection Item '${imgName}' from ${layer.name}`, 'info');
                        return;
                    } else if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.renderTilesetSelect) {
                        root.TileWeaver.tilesetManager.renderTilesetSelect();
                    }
                }

                state.selectedStamp = { col: tile.tx || 0, row: tile.ty || 0, width: 1, height: 1 };
                if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool) {
                    root.TileWeaver.tools.selectTool('paint');
                }
                if (root.TileWeaver.tileProperties) {
                    if (root.TileWeaver.tileProperties.ensureInspectorOpen) {
                        root.TileWeaver.tileProperties.ensureInspectorOpen();
                    }
                    if (root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel) {
                        root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel(tile.tx || 0, tile.ty || 0);
                    }
                }
                if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.scrollToSelectedTile) {
                    root.TileWeaver.tilesetManager.scrollToSelectedTile();
                }

                drawTileset();
                showMessage(`Picked Tile (${tile.tx || 0}, ${tile.ty || 0}) from ${layer.name}`, 'info');
                return;
            }
        }
        showMessage('Clicked empty cell.', 'info');
    }

    /**
     * Applies active drawing tool action to cell at (col, row).
     */
    function applyTool(col, row) {
        if (col < 0 || col >= state.mapWidth || row < 0 || row >= state.mapHeight) return;

        const layerIdx = state.activeLayerIndex;
        const layer = state.mapLayers[layerIdx];
        if (!layer || layer.locked || layer.visible === false) return;
        if (layer.type === 'objectgroup' || !layer.data || !layer.data[row]) return;

        const { updateAutotileCell, getAutotileTileForCell } = root.TileWeaver.autotile;
        const activeSurfaceMat = ['paint', 'bucket', 'line', 'rect'].includes(state.currentTool)
            ? resolveActiveSurfaceMaterial()
            : null;
        const ts = activeSurfaceMat
            ? (state.tilesets.find(t => t && t.id === activeSurfaceMat.tilesetId) || state.tilesets[state.activeTilesetIndex])
            : state.tilesets[state.activeTilesetIndex];
        if (!activeSurfaceMat && ts && ts.isCollection && ['paint', 'bucket', 'line', 'rect'].includes(state.currentTool)) {
            if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool) {
                root.TileWeaver.tools.selectTool('objectPlace');
            }
            showMessage("Object items cannot be painted on Tile layers. Switched to 'Place Object' tool.", 'warning');
            return;
        }

        if (state.currentTool === 'erase') {
            recordCellBeforeWrite(layerIdx, col, row, layer.data[row][col]);
            const compositor = root.TileWeaver.overlayCompositor;
            const cliffElev = root.TileWeaver.cliffElevation;
            const remOvs = (compositor && typeof compositor.composeCellOverlays === 'function')
                ? compositor.composeCellOverlays(layer, col, row, null)
                : ((cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices))
                    ? cliffElev.resolveCliffOverlaysForCell(layer, col, row, null)
                    : []);
            layer.data[row][col] = remOvs.length > 0 ? {
                tx: -1,
                ty: -1,
                isOverlayOnly: true,
                tilesetId: remOvs[0].tilesetId,
                autotileId: remOvs[0].autotileId,
                overlays: remOvs
            } : null;
            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    const nc = col + dc;
                    const nr = row + dr;
                    if (nr >= 0 && nr < state.mapHeight && nc >= 0 && nc < state.mapWidth && layer.data[nr]) {
                        const existing = layer.data[nr][nc];
                        if (existing && existing.autotileId) {
                            recordCellBeforeWrite(layerIdx, nc, nr, existing);
                        }
                        updateAutotileCell(layerIdx, nc, nr);
                    }
                }
            }
            const wpMod = root.TileWeaver.wallpaperFacade;
            if (wpMod && typeof wpMod.reconcileWallpaperAnchorsInBox === 'function') {
                wpMod.reconcileWallpaperAnchorsInBox(layerIdx, col - 1, col + 1, row - 1, row + 1);
            }
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, 2, 8);
        } else if (state.currentTool === 'paint' || state.currentTool === 'line' || state.currentTool === 'rect') {
            if (!ts) {
                if (state.isDrawing && state.lastPaintedCol === col && state.lastPaintedRow === row) {
                    showMessage("No tileset loaded — upload a PNG or click 'Load Starter RPG Demo' to start painting.", 'info');
                }
                return;
            }

            // Active Floor / Surface Variation Swatch Placement (Cell-Exact 1x1 / 3x3 / 5x5 with Zero Dual-Grid Bleed)
            const surfEng = root.TileWeaver.surfaceVariationEngine;
            if (activeSurfaceMat && surfEng && typeof surfEng.buildSurfaceCellForLayer === 'function') {
                const R = (state.currentTool === 'paint') ? Math.max(0, (state.surfaceBrushRadius || 1) - 1) : 0;
                if (!state.isDrawing) {
                    state.surfaceStrokeSalt = ((state.surfaceStrokeSalt || 0) + 1) >>> 0;
                }
                const salt = state.surfaceStrokeSalt || 0;
                let anyWritten = false;

                for (let dr = -R; dr <= R; dr++) {
                    const targetR = row + dr;
                    if (targetR < 0 || targetR >= state.mapHeight || !layer.data[targetR]) continue;
                    for (let dc = -R; dc <= R; dc++) {
                        const targetC = col + dc;
                        if (targetC < 0 || targetC >= state.mapWidth) continue;
                        const cellKey = (targetR << 16) | targetC;
                        if (state.isDrawing && visitedSurfaceCells.has(cellKey)) continue;
                        if (state.isDrawing) visitedSurfaceCells.add(cellKey);

                        recordCellBeforeWrite(layerIdx, targetC, targetR, layer.data[targetR][targetC]);
                        const sampledCell = surfEng.buildSurfaceCellForLayer(layer, targetC, targetR, activeSurfaceMat, salt);
                        if (sampledCell) {
                            layer.data[targetR][targetC] = sampledCell;
                            anyWritten = true;
                        }
                    }
                }

                if (anyWritten) {
                    const wpModSurf = root.TileWeaver.wallpaperFacade;
                    if (wpModSurf && typeof wpModSurf.reconcileWallpaperAnchorsInBox === 'function') {
                        wpModSurf.reconcileWallpaperAnchorsInBox(layerIdx, col - R, col + R, row - R, row + R);
                    }
                    state.isDirty = true;
                    invalidateLayerChunks(layerIdx, col, row, Math.max(2, 2 * R + 1), 8);
                }
                return;
            }

            const rawW = Math.max(1, state.selectedStamp.width || 1);
            const rawH = Math.max(1, state.selectedStamp.height || 1);
            const rot = ((state.stampTransform.rotation || 0) % 360 + 360) % 360;
            const swappedAxes = (rot === 90 || rot === 270);
            const outW = swappedAxes ? rawH : rawW;
            const outH = swappedAxes ? rawW : rawH;

            for (let r = 0; r < rawH; r++) {
                for (let c = 0; c < rawW; c++) {
                    let dc = c;
                    let dr = r;
                    if (rawW > 1 || rawH > 1) {
                        if (rot === 90) { dc = rawH - 1 - r; dr = c; }
                        else if (rot === 180) { dc = rawW - 1 - c; dr = rawH - 1 - r; }
                        else if (rot === 270) { dc = r; dr = rawW - 1 - c; }
                        if (state.stampTransform.flipH) dc = outW - 1 - dc;
                        if (state.stampTransform.flipV) dr = outH - 1 - dr;
                    }

                    const targetC = col + dc;
                    const targetR = row + dr;
                    if (targetC >= 0 && targetC < state.mapWidth && targetR >= 0 && targetR < state.mapHeight && layer.data[targetR]) {
                        recordCellBeforeWrite(layerIdx, targetC, targetR, layer.data[targetR][targetC]);
                        const newCell = {
                            tx: state.selectedStamp.col + c,
                            ty: state.selectedStamp.row + r,
                            tilesetId: ts.id,
                            flipH: state.stampTransform.flipH,
                            flipV: state.stampTransform.flipV,
                            rotation: state.stampTransform.rotation
                        };
                        const compositor = root.TileWeaver.overlayCompositor;
                        const cliffElev = root.TileWeaver.cliffElevation;
                        if (compositor && typeof compositor.composeCellOverlays === 'function') {
                            const composed = compositor.composeCellOverlays(layer, targetC, targetR, newCell);
                            if (composed && composed.length > 0) newCell.overlays = composed;
                        } else if (cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices)) {
                            const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, targetC, targetR, newCell);
                            if (cliffOvs && cliffOvs.length > 0) {
                                newCell.overlays = cliffOvs;
                            }
                        }
                        layer.data[targetR][targetC] = newCell;
                    }
                }
            }
            const wpModPaint = root.TileWeaver.wallpaperFacade;
            if (wpModPaint && typeof wpModPaint.reconcileWallpaperAnchorsInBox === 'function') {
                wpModPaint.reconcileWallpaperAnchorsInBox(layerIdx, col, col + outW - 1, row, row + outH - 1);
            }
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, Math.max(2, outW, outH), 8);
        } else if (state.currentTool === 'autotile') {
            if (!state.activeAutotileId) {
                showMessage('No autotile selected. Open the Autotile Wizard or select a ruleset in the HUD.', 'error');
                return;
            }
            const at = state.autotiles.find(a => a.id === state.activeAutotileId);
            if (!at) return;
            if (at.isWallpaper || at.mode === 'wallpaper') {
                applyWallpaperPoints([{ col, row }], false, Boolean(state.isAltPressed), Boolean(state.isShiftPressed));
                return;
            }

            const isStaticOverride = state.isShiftPressed;
            recordCellBeforeWrite(layerIdx, col, row, layer.data[row][col]);

            layer.data[row][col] = {
                tx: 0,
                ty: 0,
                tilesetId: at.tilesetId,
                autotileId: at.id,
                isStaticAutotile: isStaticOverride
            };

            if (isStaticOverride) {
                const sub = getAutotileTileForCell(layerIdx, col, row, at.id);
                if (sub) {
                    layer.data[row][col].tx = sub.tx;
                    layer.data[row][col].ty = sub.ty;
                }
            }

            for (let dr = -1; dr <= 1; dr++) {
                for (let dc = -1; dc <= 1; dc++) {
                    const nc = col + dc;
                    const nr = row + dr;
                    if (nr >= 0 && nr < state.mapHeight && nc >= 0 && nc < state.mapWidth && layer.data[nr]) {
                        if (dc !== 0 || dr !== 0) {
                            const existing = layer.data[nr][nc];
                            if (existing && existing.autotileId) {
                                recordCellBeforeWrite(layerIdx, nc, nr, existing);
                            }
                        }
                        updateAutotileCell(layerIdx, nc, nr);
                    }
                }
            }
            const wpModAuto = root.TileWeaver.wallpaperFacade;
            if (wpModAuto && typeof wpModAuto.reconcileWallpaperAnchorsInBox === 'function') {
                wpModAuto.reconcileWallpaperAnchorsInBox(layerIdx, col - 1, col + 1, row - 1, row + 1);
            }
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, 2, 8);
        } else if (state.currentTool === 'animtile') {
            if (!state.activeAnimTileId) {
                showMessage("No Animated Tile selected. Select tiles in the palette and click 'Make Anim'.", 'error');
                return;
            }
            const anim = state.animatedTiles.find(a => a.id === state.activeAnimTileId);
            if (!anim || !anim.frames || anim.frames.length === 0) return;

            recordCellBeforeWrite(layerIdx, col, row, layer.data[row][col]);
            const animCell = {
                tx: anim.frames[0].tx,
                ty: anim.frames[0].ty,
                tilesetId: anim.tilesetId,
                animTileId: anim.id
            };
            const compositorAnim = root.TileWeaver.overlayCompositor;
            const cliffElev = root.TileWeaver.cliffElevation;
            if (compositorAnim && typeof compositorAnim.composeCellOverlays === 'function') {
                const ovs = compositorAnim.composeCellOverlays(layer, col, row, animCell);
                if (ovs && ovs.length > 0) animCell.overlays = ovs;
            } else if (cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices)) {
                const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, col, row, animCell);
                if (cliffOvs && cliffOvs.length > 0) animCell.overlays = cliffOvs;
            }
            layer.data[row][col] = animCell;
            const wpModAnim = root.TileWeaver.wallpaperFacade;
            if (wpModAnim && typeof wpModAnim.reconcileWallpaperAnchorsInBox === 'function') {
                wpModAnim.reconcileWallpaperAnchorsInBox(layerIdx, col, col, row, row);
            }
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, 1, 8);
            if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.startAnimationLoop === 'function') {
                root.TileWeaver.rendering.startAnimationLoop();
            }
        } else if (state.currentTool === 'passability') {
            if (!state.passabilityGrid || !state.passabilityGrid[row]) return;
            const prev = state.passabilityGrid[row][col] || 0;
            recordPassabilityBeforeWrite(col, row, prev);
            state.passabilityGrid[row][col] = (prev + 1) % 4;
            state.highGrassRevision = (state.highGrassRevision || 0) + 1;
            invalidateLayerChunks(layerIdx, col, row, 1, 8);
            state.isDirty = true;
        } else if (state.currentTool === 'region') {
            if (!state.regionGrid || !state.regionGrid[row]) return;
            const prev = state.regionGrid[row][col] || 0;
            recordRegionBeforeWrite(col, row, prev);
            state.regionGrid[row][col] = Math.max(0, Math.min(255, Number(state.currentRegionId) || 0));
            state.isDirty = true;
        }
    }

    /**
     * Recomputes Dual-Grid cells across `[minR..maxR, minC..maxC]`, preserving overlays,
     * composite flags, and static non-autotile tiles lying outside the direct brush disc (`[P1-4.4]`).
     */
    function refreshDualGridCellBox(layerIndex, layer, minC, maxC, minR, maxR, tsId, autoId, preserveStaticOutsideFn) {
        const { getDualGridTileForCell } = root.TileWeaver.autotile;
        const compositor = root.TileWeaver.overlayCompositor;
        for (let r = minR; r <= maxR; r++) {
            const rowData = layer.data && layer.data[r];
            if (!rowData) continue;
            for (let c = minC; c <= maxC; c++) {
                const prevCell = rowData[c];
                if (prevCell && preserveStaticOutsideFn && preserveStaticOutsideFn(c, r)) {
                    if (prevCell.isPortalMaskedWall && compositor && typeof compositor.syncLayerCellWithOverlays === 'function') {
                        compositor.syncLayerCellWithOverlays(layerIndex, layer, c, r, true);
                        continue;
                    }
                    const prevAt = (prevCell.autotileId && Array.isArray(state.autotiles))
                        ? state.autotiles.find(a => a && a.id === prevCell.autotileId)
                        : null;
                    const isPreservedStructuralOrStatic = !prevCell.isOverlayOnly && !prevCell.isDualGridComposite && (
                        !prevCell.autotileId ||
                        Boolean(prevCell.animTileId) ||
                        Boolean(prevAt && (prevAt.isWall || prevAt.mode === 'wall_9x3' || prevAt.mode === '16tile' || prevAt.mode === 'wall' || prevAt.mode === '9slice' || prevAt.mode === '25tile' || prevAt.mode === '47tile'))
                    );
                    if (isPreservedStructuralOrStatic) {
                        if (compositor && typeof compositor.composeCellOverlays === 'function') {
                            const combined = compositor.composeCellOverlays(layer, c, r, prevCell);
                            const prevLen = Array.isArray(prevCell.overlays) ? prevCell.overlays.length : 0;
                            if (combined.length > 0 || prevLen > 0) {
                                recordCellBeforeWrite(layerIndex, c, r, prevCell);
                                const updatedStatic = Object.assign({}, prevCell);
                                if (combined.length > 0) updatedStatic.overlays = combined;
                                else delete updatedStatic.overlays;
                                rowData[c] = updatedStatic;
                            }
                            continue;
                        }
                        const subForStatic = getDualGridTileForCell(layerIndex, c, r, null);
                        const nextCliffOvs = (subForStatic && Array.isArray(subForStatic.overlays))
                            ? subForStatic.overlays.filter(ov => ov && ov.isCliffOverlay)
                            : [];
                        const prevCliffCount = Array.isArray(prevCell.overlays)
                            ? prevCell.overlays.filter(ov => ov && ov.isCliffOverlay).length
                            : 0;
                        if (nextCliffOvs.length > 0 || prevCliffCount > 0) {
                            recordCellBeforeWrite(layerIndex, c, r, prevCell);
                            const nonCliffOvs = Array.isArray(prevCell.overlays)
                                ? prevCell.overlays.filter(ov => ov && !ov.isCliffOverlay)
                                : [];
                            const combined = nonCliffOvs.concat(nextCliffOvs);
                            const updatedStatic = Object.assign({}, prevCell);
                            if (combined.length > 0) updatedStatic.overlays = combined;
                            else delete updatedStatic.overlays;
                            rowData[c] = updatedStatic;
                        }
                        continue;
                    }
                }
                recordCellBeforeWrite(layerIndex, c, r, prevCell);
                const sub = getDualGridTileForCell(layerIndex, c, r, autoId);
                if (!sub) {
                    rowData[c] = null;
                    continue;
                }
                const nextCell = {
                    tx: sub.tx,
                    ty: sub.ty,
                    tilesetId: sub.tilesetId || tsId,
                    autotileId: sub.autotileId || autoId
                };
                if (sub.isDualGridComposite) nextCell.isDualGridComposite = true;
                if (sub.isOverlayOnly) nextCell.isOverlayOnly = true;
                if (sub.overlays) nextCell.overlays = sub.overlays;
                rowData[c] = nextCell;
            }
        }
    }

    /**
     * Sets Dual-Grid vertex state(s) across all 4 corner vertices of cell(s) within terrainBrushRadius.
     */
    function applyTerrainVertex(centerCol, centerRow, forceValue = null) {
        const targetLayerIndex = state.activeLayerIndex;
        const layer = state.mapLayers[targetLayerIndex];
        if (!layer || layer.locked || layer.visible === false || !layer.terrainVertices) return;
        if (centerRow < 0 || centerRow >= state.mapHeight || centerCol < 0 || centerCol >= state.mapWidth) return;

        const R = Math.max(0, (state.terrainBrushRadius || 1) - 1);
        const targetVal = (forceValue !== null)
            ? forceValue
            : ((state.terrainStrokeValue !== undefined && state.terrainStrokeValue !== null) ? state.terrainStrokeValue : 0);

        const at = state.autotiles.find(a => a.id === state.activeAutotileId);
        const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
        const tsId = at ? at.tilesetId : (activeTs ? activeTs.id : '');
        const autoId = at ? at.id : 'at_dirt_dualgrid';

        let vertexMutated = false;
        for (let dy = -R; dy <= R; dy++) {
            for (let dx = -R; dx <= R; dx++) {
                if (dx * dx + dy * dy <= R * R) {
                    const c = centerCol + dx;
                    const r = centerRow + dy;
                    if (c >= 0 && c < state.mapWidth && r >= 0 && r < state.mapHeight) {
                        for (let vy = r; vy <= r + 1; vy++) {
                            const vRow = layer.terrainVertices[vy];
                            if (!vRow) continue;
                            for (let vx = c; vx <= c + 1; vx++) {
                                if (vx >= 0 && vx <= state.mapWidth) {
                                    if (vRow[vx] !== targetVal) {
                                        recordVertexBeforeWrite(targetLayerIndex, vx, vy, vRow[vx]);
                                        vRow[vx] = targetVal;
                                        vertexMutated = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        layer.isDualGrid = true;
        if (vertexMutated) {
            state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
            state.isDirty = true;
        }

        const hasCliffs = Array.isArray(state.autotiles) && state.autotiles.some(a => a && (a.isCliff || a.mode === 'cliff_6x5'));
        const padX = hasCliffs ? Math.max(3, (state.cliffBrushHeight || 2) + 1) : 1;
        const padBottom = hasCliffs ? Math.max(6, (state.cliffBrushHeight || 2) * 2 + 2) : 1;
        const minC = Math.max(0, centerCol - R - padX);
        const maxC = Math.min(state.mapWidth - 1, centerCol + R + padX);
        const minR = Math.max(0, centerRow - R - 1);
        const maxR = Math.min(state.mapHeight - 1, centerRow + R + padBottom);

        refreshDualGridCellBox(
            targetLayerIndex,
            layer,
            minC,
            maxC,
            minR,
            maxR,
            tsId,
            autoId,
            (c, r) => ((c - centerCol) * (c - centerCol) + (r - centerRow) * (r - centerRow)) > (R * R)
        );
        const wpModTerrain = root.TileWeaver.wallpaperFacade;
        if (wpModTerrain && typeof wpModTerrain.reconcileWallpaperAnchorsInBox === 'function') {
            wpModTerrain.reconcileWallpaperAnchorsInBox(targetLayerIndex, minC, maxC, minR, maxR);
        }
        invalidateLayerChunks(targetLayerIndex, centerCol, centerRow, R + 6, Math.max(padBottom, 8));
    }

    /**
     * Batched multi-point Bresenham terrain stroke: writes all brush vertices first and runs ONE union
     * Dual-Grid bounding-box cell pass (eliminating 90%+ redundant recalculations on 3x3/5x5 brushes).
     */
    function applyTerrainVerticesStroke(points, forceValue = null) {
        if (!Array.isArray(points) || points.length === 0) return;
        if (points.length === 1) {
            applyTerrainVertex(points[0].col, points[0].row, forceValue);
            return;
        }

        const targetLayerIndex = state.activeLayerIndex;
        const layer = state.mapLayers[targetLayerIndex];
        if (!layer || layer.locked || layer.visible === false || !layer.terrainVertices) return;

        const R = Math.max(0, (state.terrainBrushRadius || 1) - 1);
        const targetVal = (forceValue !== null)
            ? forceValue
            : ((state.terrainStrokeValue !== undefined && state.terrainStrokeValue !== null) ? state.terrainStrokeValue : 0);

        const at = state.autotiles.find(a => a.id === state.activeAutotileId);
        const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
        const tsId = at ? at.tilesetId : (activeTs ? activeTs.id : '');
        const autoId = at ? at.id : 'at_dirt_dualgrid';

        let minCenterC = Infinity;
        let maxCenterC = -Infinity;
        let minCenterR = Infinity;
        let maxCenterR = -Infinity;
        let vertexMutated = false;
        const paintedCells = new Set();

        for (let i = 0; i < points.length; i++) {
            const centerCol = points[i].col;
            const centerRow = points[i].row;
            if (centerCol < 0 || centerCol >= state.mapWidth || centerRow < 0 || centerRow >= state.mapHeight) continue;

            if (centerCol < minCenterC) minCenterC = centerCol;
            if (centerCol > maxCenterC) maxCenterC = centerCol;
            if (centerRow < minCenterR) minCenterR = centerRow;
            if (centerRow > maxCenterR) maxCenterR = centerRow;

            for (let dy = -R; dy <= R; dy++) {
                for (let dx = -R; dx <= R; dx++) {
                    if (dx * dx + dy * dy <= R * R) {
                        const c = centerCol + dx;
                        const r = centerRow + dy;
                        if (c >= 0 && c < state.mapWidth && r >= 0 && r < state.mapHeight) {
                            paintedCells.add((r << 16) | c);
                            for (let vy = r; vy <= r + 1; vy++) {
                                const vRow = layer.terrainVertices[vy];
                                if (!vRow) continue;
                                for (let vx = c; vx <= c + 1; vx++) {
                                    if (vx >= 0 && vx <= state.mapWidth && vRow[vx] !== targetVal) {
                                        recordVertexBeforeWrite(targetLayerIndex, vx, vy, vRow[vx]);
                                        vRow[vx] = targetVal;
                                        vertexMutated = true;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if (minCenterC > maxCenterC) return;

        layer.isDualGrid = true;
        if (vertexMutated) {
            state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
            state.isDirty = true;
        }

        const hasCliffs = Array.isArray(state.autotiles) && state.autotiles.some(a => a && (a.isCliff || a.mode === 'cliff_6x5'));
        const padX = hasCliffs ? Math.max(3, (state.cliffBrushHeight || 2) + 1) : 1;
        const padBottom = hasCliffs ? Math.max(6, (state.cliffBrushHeight || 2) * 2 + 2) : 1;
        const minC = Math.max(0, minCenterC - R - padX);
        const maxC = Math.min(state.mapWidth - 1, maxCenterC + R + padX);
        const minR = Math.max(0, minCenterR - R - 1);
        const maxR = Math.min(state.mapHeight - 1, maxCenterR + R + padBottom);

        refreshDualGridCellBox(
            targetLayerIndex,
            layer,
            minC,
            maxC,
            minR,
            maxR,
            tsId,
            autoId,
            (c, r) => !paintedCells.has((r << 16) | c)
        );
        const wpModStroke = root.TileWeaver.wallpaperFacade;
        if (wpModStroke && typeof wpModStroke.reconcileWallpaperAnchorsInBox === 'function') {
            wpModStroke.reconcileWallpaperAnchorsInBox(targetLayerIndex, minC, maxC, minR, maxR);
        }
        invalidateLayerChunks(targetLayerIndex);
    }

    /**
     * Executes a 2.5D Cliff Elevation Sculpt stroke (`raise`, `lower`, or `flatten`) on `layer.elevationVertices`
     * without overwriting underlying ground `layer.terrainVertices` or static hand-painted tiles!
     */
    function applyCliffSculptPoints(points, isStrokeStart = false, eventAltKey = false) {
        if (!Array.isArray(points) || points.length === 0) return;
        const targetLayerIndex = state.activeLayerIndex;
        const layer = state.mapLayers && state.mapLayers[targetLayerIndex];
        if (!layer || layer.locked || layer.visible === false || layer.type === 'objectgroup') return;

        const cliffElev = root.TileWeaver.cliffElevation;
        if (!cliffElev || typeof cliffElev.applyElevationSculptStroke !== 'function') return;

        // Ensure a cliff_6x5 autotile exists or warn helpfully if no cliff autotile has been created yet
        const anyCliffAT = (state.autotiles || []).find(a => a && (a.mode === 'cliff_6x5' || a.isCliff));
        if (!anyCliffAT) {
            if (isStrokeStart) {
                showMessage("No Cliff Set configured yet — open Terrain Wizard -> Cliffside Set -> 'Auto 6x5 Diorama' first!", 'info');
            }
            return;
        }

        const rawSculptMode = state.cliffSculptMode || 'raise';
        if (rawSculptMode === 'stairs' || rawSculptMode === 'ledge') {
            if (!isStrokeStart) return; // Discrete click placement so dragging never double-toggles a staircase
            const cliffTrans = root.TileWeaver.cliffTransitions;
            if (!cliffTrans || typeof cliffTrans.placeOrToggleCliffTransition !== 'function') return;
            const p0 = points[0];
            const transRes = cliffTrans.placeOrToggleCliffTransition(
                targetLayerIndex,
                p0.col,
                p0.row,
                rawSculptMode,
                { removeOnly: Boolean(eventAltKey || state.isAltPressed) }
            );
            if (!transRes.mutated) {
                if (transRes.message) showMessage(transRes.message, 'warning');
                return;
            }
            if (transRes.message) {
                showMessage(transRes.message, transRes.action === 'removed' ? 'info' : 'success');
            }

            const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
            const tsId = anyCliffAT.tilesetId || (activeTs ? activeTs.id : '');
            const groundAT = (state.autotiles || []).find(a => a && !a.isCliff && !a.isWall);
            const autoId = groundAT ? groundAT.id : anyCliffAT.id;
            const hostsGround = typeof cliffElev.layerHostsGroundTerrain === 'function'
                ? cliffElev.layerHostsGroundTerrain(layer)
                : Boolean(layer.isDualGrid);

            if (hostsGround) {
                refreshDualGridCellBox(
                    targetLayerIndex,
                    layer,
                    transRes.minC,
                    transRes.maxC,
                    transRes.minR,
                    transRes.maxR,
                    tsId,
                    autoId,
                    () => true
                );
            } else if (root.TileWeaver.overlayCompositor && typeof root.TileWeaver.overlayCompositor.syncLayerRegionOverlays === 'function') {
                root.TileWeaver.overlayCompositor.syncLayerRegionOverlays(targetLayerIndex, layer, transRes.minC, transRes.maxC, transRes.minR, transRes.maxR, true);
            } else {
                for (let r = transRes.minR; r <= transRes.maxR; r++) {
                    const rowData = layer.data && layer.data[r];
                    if (!rowData) continue;
                    for (let c = transRes.minC; c <= transRes.maxC; c++) {
                        const prevCell = rowData[c];
                        recordCellBeforeWrite(targetLayerIndex, c, r, prevCell);
                        if (prevCell && !prevCell.autotileId && !prevCell.isDualGridComposite && !prevCell.isOverlayOnly) {
                            const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, c, r, prevCell);
                            const nonCliff = Array.isArray(prevCell.overlays) ? prevCell.overlays.filter(ov => ov && !ov.isCliffOverlay) : [];
                            const combined = nonCliff.concat(cliffOvs);
                            const updated = Object.assign({}, prevCell);
                            if (combined.length > 0) updated.overlays = combined;
                            else delete updated.overlays;
                            rowData[c] = updated;
                        } else {
                            const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, c, r, null);
                            rowData[c] = cliffOvs.length > 0 ? {
                                tx: -1,
                                ty: -1,
                                isOverlayOnly: true,
                                tilesetId: cliffOvs[0].tilesetId || tsId,
                                autotileId: cliffOvs[0].autotileId || anyCliffAT.id,
                                overlays: cliffOvs
                            } : null;
                        }
                    }
                }
            }

            const midC = Math.floor((transRes.minC + transRes.maxC) / 2);
            const midR = Math.floor((transRes.minR + transRes.maxR) / 2);
            const spanR = Math.max(2, Math.ceil(Math.max(transRes.maxC - transRes.minC, transRes.maxR - transRes.minR) / 2) + 2);
            invalidateLayerChunks(targetLayerIndex, midC, midR, spanR, (state.cliffBrushHeight || 2) + 2);
            return;
        }

        const res = cliffElev.applyElevationSculptStroke(targetLayerIndex, points, {
            isStrokeStart,
            isAltInvert: Boolean(eventAltKey || state.isAltPressed)
        });
        if (!res || res.minC > res.maxC) return;

        const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
        const tsId = anyCliffAT.tilesetId || (activeTs ? activeTs.id : '');
        const groundAT = (state.autotiles || []).find(a => a && !a.isCliff && !a.isWall && !a.isWallpaper && a.mode !== 'wallpaper');
        const autoId = groundAT ? groundAT.id : anyCliffAT.id;

        // Detect whether `layer` actually hosts Dual-Grid ground terrain vs being a transparent upper layer
        // (e.g. "Details Layer") where empty cells around the cliff MUST remain transparent (`null`)!
        const layerHostsGroundTerrain = typeof cliffElev.layerHostsGroundTerrain === 'function'
            ? cliffElev.layerHostsGroundTerrain(layer)
            : Boolean(layer.isDualGrid);

        if (layerHostsGroundTerrain) {
            refreshDualGridCellBox(
                targetLayerIndex,
                layer,
                res.minC,
                res.maxC,
                res.minR,
                res.maxR,
                tsId,
                autoId,
                () => true
            );
        } else if (root.TileWeaver.overlayCompositor && typeof root.TileWeaver.overlayCompositor.syncLayerRegionOverlays === 'function') {
            root.TileWeaver.overlayCompositor.syncLayerRegionOverlays(targetLayerIndex, layer, res.minC, res.maxC, res.minR, res.maxR, true);
        } else {
            for (let r = res.minR; r <= res.maxR; r++) {
                const rowData = layer.data && layer.data[r];
                if (!rowData) continue;
                for (let c = res.minC; c <= res.maxC; c++) {
                    const prevCell = rowData[c];
                    if (prevCell && !prevCell.autotileId && !prevCell.isDualGridComposite && !prevCell.isOverlayOnly) {
                        const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, c, r, prevCell);
                        const prevCliffCount = Array.isArray(prevCell.overlays)
                            ? prevCell.overlays.filter(ov => ov && ov.isCliffOverlay).length
                            : 0;
                        if (cliffOvs.length > 0 || prevCliffCount > 0) {
                            recordCellBeforeWrite(targetLayerIndex, c, r, prevCell);
                            const nonCliff = Array.isArray(prevCell.overlays)
                                ? prevCell.overlays.filter(ov => ov && !ov.isCliffOverlay)
                                : [];
                            const combined = nonCliff.concat(cliffOvs);
                            const updated = Object.assign({}, prevCell);
                            if (combined.length > 0) updated.overlays = combined;
                            else delete updated.overlays;
                            rowData[c] = updated;
                        }
                        continue;
                    }
                    recordCellBeforeWrite(targetLayerIndex, c, r, prevCell);
                    const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, c, r, null);
                    if (cliffOvs.length > 0) {
                        rowData[c] = {
                            tx: -1,
                            ty: -1,
                            isOverlayOnly: true,
                            tilesetId: cliffOvs[0].tilesetId || tsId,
                            autotileId: cliffOvs[0].autotileId || anyCliffAT.id,
                            overlays: cliffOvs
                        };
                    } else {
                        rowData[c] = null;
                    }
                }
            }
        }

        const midC = Math.floor((res.minC + res.maxC) / 2);
        const midR = Math.floor((res.minR + res.maxR) / 2);
        const spanRadius = Math.max(2, Math.ceil(Math.max(res.maxC - res.minC, res.maxR - res.minR) / 2) + 2);
        invalidateLayerChunks(targetLayerIndex, midC, midR, spanRadius, res.chunkPadSouth);
    }

    /**
     * Dispatches 2.5D Interior Wallpaper (`brush` | `roomFill`) and Wall Portal (`door` | `arch` | `window`)
     * interactions with magnetic upward snapping, cross-layer wall detection, and atomic stroke history.
     */
    function applyWallpaperPoints(points, isStrokeStart = false, eventAltKey = false, eventShiftKey = false) {
        if (!Array.isArray(points) || points.length === 0) return;
        const wpMod = root.TileWeaver.wallpaperFacade;
        const portals = root.TileWeaver.wallPortals;
        if (!wpMod) return;

        const wpMode = state.wallpaperToolMode || 'brush';
        const isAlt = Boolean(eventAltKey || state.isAltPressed);
        const isShift = Boolean(eventShiftKey || state.isShiftPressed);
        const p0 = points[0];

        if (wpMode === 'door' || wpMode === 'arch' || wpMode === 'window') {
            if (!isStrokeStart || !portals || typeof portals.placeOrToggleWallPortal !== 'function') return;
            const res = portals.placeOrToggleWallPortal(state.activeLayerIndex, p0.col, p0.row, wpMode, {
                removeOnly: isAlt
            });
            if (res && res.message) {
                const level = !res.mutated ? 'warning' : (res.action === 'removed' ? 'info' : 'success');
                showMessage(res.message, level);
            }
            return;
        }

        if (wpMode === 'roomFill') {
            if (!isStrokeStart || typeof wpMod.applyRoomBackWallFill !== 'function') return;
            const res = wpMod.applyRoomBackWallFill(state.activeLayerIndex, p0.col, p0.row, {
                isAltErase: isAlt,
                allowLargeFill: isShift
            });
            if (res && res.message) {
                const level = res.abortedLeak ? 'warning' : (res.mutated ? (isAlt ? 'info' : 'success') : 'info');
                showMessage(res.message, level);
            }
            return;
        }

        const res = wpMod.applyWallpaperBrushStroke(state.activeLayerIndex, points, {
            isAltErase: isAlt,
            forceFullInfill: isShift
        });
        if (isStrokeStart && res && !res.mutated && res.message) {
            showMessage(res.message, 'info');
        }
    }

    /**
     * Executes O(N) pointer-indexed BFS terrain flood fill on 2D vertex array layer.terrainVertices.
     */
    function executeTerrainFloodFill(startVx, startVy, targetVal) {
        const layerIdx = state.activeLayerIndex;
        const layer = state.mapLayers[layerIdx];
        if (!layer || layer.locked || layer.visible === false || !layer.terrainVertices) return;
        if (startVy < 0 || startVy > state.mapHeight || startVx < 0 || startVx > state.mapWidth) return;

        const verts = layer.terrainVertices;
        if (!verts[startVy] || verts[startVy][startVx] === undefined) return;
        const startVal = verts[startVy][startVx];
        if (startVal === targetVal) return;

        const startKey = (startVy << 16) | startVx;
        const queue = [startKey];
        const visited = new Set();
        visited.add(startKey);

        const at = state.autotiles.find(a => a.id === state.activeAutotileId);
        const tsId = at ? at.tilesetId : (state.tilesets[0] ? state.tilesets[0].id : '');
        const autoId = at ? at.id : 'at_dirt_dualgrid';

        let minVx = startVx;
        let maxVx = startVx;
        let minVy = startVy;
        let maxVy = startVy;

        let head = 0;
        while (head < queue.length) {
            const key = queue[head++];
            const vx = key & 0xFFFF;
            const vy = (key >>> 16) & 0xFFFF;

            if (vy >= 0 && vy <= state.mapHeight && vx >= 0 && vx <= state.mapWidth && verts[vy]) {
                recordVertexBeforeWrite(layerIdx, vx, vy, verts[vy][vx]);
                verts[vy][vx] = targetVal;
                if (vx < minVx) minVx = vx;
                if (vx > maxVx) maxVx = vx;
                if (vy < minVy) minVy = vy;
                if (vy > maxVy) maxVy = vy;

                if (vx + 1 <= state.mapWidth) {
                    const nKey = (vy << 16) | (vx + 1);
                    if (!visited.has(nKey) && verts[vy][vx + 1] === startVal) { visited.add(nKey); queue.push(nKey); }
                }
                if (vx - 1 >= 0) {
                    const nKey = (vy << 16) | (vx - 1);
                    if (!visited.has(nKey) && verts[vy][vx - 1] === startVal) { visited.add(nKey); queue.push(nKey); }
                }
                if (vy + 1 <= state.mapHeight && verts[vy + 1]) {
                    const nKey = ((vy + 1) << 16) | vx;
                    if (!visited.has(nKey) && verts[vy + 1][vx] === startVal) { visited.add(nKey); queue.push(nKey); }
                }
                if (vy - 1 >= 0 && verts[vy - 1]) {
                    const nKey = ((vy - 1) << 16) | vx;
                    if (!visited.has(nKey) && verts[vy - 1][vx] === startVal) { visited.add(nKey); queue.push(nKey); }
                }
            }
        }

        layer.isDualGrid = true;
        state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
        state.isDirty = true;

        const minC = Math.max(0, minVx - 3);
        const maxC = Math.min(state.mapWidth - 1, maxVx + 2);
        const minR = Math.max(0, minVy - 2);
        const maxR = Math.min(state.mapHeight - 1, maxVy + 5);

        refreshDualGridCellBox(
            layerIdx,
            layer,
            minC,
            maxC,
            minR,
            maxR,
            tsId,
            autoId,
            (c, r) => !(visited.has((r << 16) | c) || visited.has((r << 16) | (c + 1)) || visited.has(((r + 1) << 16) | c) || visited.has(((r + 1) << 16) | (c + 1)))
        );
        const wpModFill = root.TileWeaver.wallpaperFacade;
        if (wpModFill && typeof wpModFill.reconcileWallpaperAnchorsInBox === 'function') {
            wpModFill.reconcileWallpaperAnchorsInBox(layerIdx, minC, maxC, minR, maxR);
        }
        invalidateLayerChunks(layerIdx);
    }

    /** Synchronizes Region ID badge preview inside `#hud-region-panel` */
    function syncRegionHudBadge() {
        if (typeof document === 'undefined') return;
        const input = document.getElementById('region-id-input');
        const swatch = document.getElementById('region-color-swatch');
        const eraseBtn = document.getElementById('btn-region-erase');
        const rId = Math.max(0, Math.min(255, Number(state.currentRegionId) || 0));
        if (input && document.activeElement !== input) {
            input.value = String(rId);
        }
        if (swatch) {
            const colors = (root.TileWeaver.constants && root.TileWeaver.constants.REGION_HSLA) || [];
            swatch.style.backgroundColor = rId > 0
                ? (colors[rId & 255] || `hsla(${(rId * 45) % 360}, 80%, 50%, 0.65)`)
                : 'rgba(239, 68, 68, 0.35)';
        }
        if (eraseBtn) {
            if (rId === 0) {
                eraseBtn.classList.add('bg-red-600', 'text-white');
                eraseBtn.classList.remove('bg-slate-800', 'text-slate-300');
            } else {
                eraseBtn.classList.remove('bg-red-600', 'text-white');
                eraseBtn.classList.add('bg-slate-800', 'text-slate-300');
            }
        }
    }

    /** Synchronizes active Floor / Surface Variation Swatch details inside `#hud-surface-panel` */
    function syncSurfaceHudPanel(surfaceMat, toolName) {
        if (typeof document === 'undefined' || !surfaceMat) return;
        const nameEl = document.getElementById('hud-surface-swatch-name');
        const countEl = document.getElementById('hud-surface-var-count');
        const radiusGroup = document.getElementById('hud-surface-radius-group');
        const varCount = Array.isArray(surfaceMat.variations) && surfaceMat.variations.length > 0
            ? surfaceMat.variations.length
            : 1;

        if (nameEl) nameEl.textContent = surfaceMat.name || 'Floor Swatch';
        if (countEl) countEl.textContent = `${varCount} ${varCount === 1 ? 'Tile' : 'Vars'}`;
        if (radiusGroup) {
            if (toolName === 'paint') radiusGroup.classList.remove('hidden');
            else radiusGroup.classList.add('hidden');
        }

        const activeR = Math.max(1, Math.min(3, state.surfaceBrushRadius || 1));
        [1, 2, 3].forEach(r => {
            const btn = document.getElementById(`btn-surface-radius-${r}`);
            if (btn) {
                btn.className = (r === activeR)
                    ? 'px-2 py-0.5 rounded bg-amber-600 text-white font-bold text-[11px] transition-colors shadow'
                    : 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';
            }
        });
    }

    /** Updates visibility of Viewport Contextual HUD panels based on active tool */
    /**
     * Synchronizes all Object Snap to Grid HUD & Sidebar controls with `state.objectSnapToGrid`,
     * `state.objectSnapStepMode`, and momentary `state.isShiftPressed` status.
     */
    function syncObjectSnapHudUI() {
        if (typeof document === 'undefined') return;
        const isOn = Boolean(state.objectSnapToGrid);
        const isShift = Boolean(state.isShiftPressed);
        const stepMode = state.objectSnapStepMode === 'half' ? 'half' : 'full';
        const stepPx = resolveObjectSnapStep();

        const hudBtn = document.getElementById('btn-hud-object-snap');
        const hudLabel = document.getElementById('label-hud-object-snap');
        if (hudBtn) {
            hudBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
            if (isOn) {
                hudBtn.className = 'px-2.5 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 border border-emerald-400 text-white text-[11px] font-bold transition-colors flex items-center gap-1 shadow';
            } else if (isShift) {
                hudBtn.className = 'px-2.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/80 text-emerald-300 text-[11px] font-semibold transition-colors flex items-center gap-1';
            } else {
                hudBtn.className = 'px-2.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-[11px] font-semibold transition-colors flex items-center gap-1';
            }
        }
        if (hudLabel) {
            hudLabel.textContent = isOn ? 'Snap: On [G]' : (isShift ? 'Snap: Shift' : 'Snap: Off [G]');
        }

        const sidebarBtn = document.getElementById('btn-sidebar-object-snap');
        const sidebarLabel = document.getElementById('label-sidebar-object-snap');
        if (sidebarBtn) {
            sidebarBtn.setAttribute('aria-pressed', isOn ? 'true' : 'false');
            sidebarBtn.className = isOn
                ? 'flex items-center justify-center gap-1 bg-emerald-600 hover:bg-emerald-500 border border-emerald-400 text-white font-bold py-1.5 rounded transition-colors col-span-2 shadow'
                : 'flex items-center justify-center gap-1 bg-slate-800 hover:bg-slate-700 border border-emerald-500/40 text-slate-200 py-1.5 rounded transition-colors col-span-2';
        }
        if (sidebarLabel) {
            sidebarLabel.textContent = isOn ? 'Snap: On [G]' : 'Snap [G]';
        }

        const btnFull = document.getElementById('btn-object-snap-full');
        const btnHalf = document.getElementById('btn-object-snap-half');
        const tileSize = Math.max(1, state.TILE_SIZE || 32);
        const halfSize = Math.max(1, Math.round(tileSize / 2));
        if (btnFull) {
            btnFull.className = stepMode === 'full'
                ? 'px-1.5 py-0.5 rounded bg-emerald-600 text-white font-bold text-[11px] transition-colors shadow'
                : 'px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';
            btnFull.title = `Snap to Full Tile Grid (1x = ${tileSize}px)`;
        }
        if (btnHalf) {
            btnHalf.className = stepMode === 'half'
                ? 'px-1.5 py-0.5 rounded bg-emerald-600 text-white font-bold text-[11px] transition-colors shadow'
                : 'px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';
            btnHalf.title = `Snap to Half-Tile Sub-Grid (½x = ${halfSize}px)`;
        }

        const hintBadge = document.getElementById('badge-object-snap-hint');
        if (hintBadge) {
            if (isOn) {
                hintBadge.className = 'text-[10px] text-emerald-300 bg-emerald-950/70 border border-emerald-700/60 rounded px-1.5 py-0.5 hidden sm:inline-flex items-center gap-1 font-semibold';
                hintBadge.textContent = `Grid Snap (${stepPx}px)`;
            } else if (isShift) {
                hintBadge.className = 'text-[10px] text-emerald-300 bg-emerald-950/70 border border-emerald-700/60 rounded px-1.5 py-0.5 hidden sm:inline-flex items-center gap-1 font-semibold';
                hintBadge.textContent = `[Shift] Snapping (${stepPx}px)`;
            } else {
                hintBadge.className = 'text-[10px] text-slate-400 bg-slate-800/80 border border-slate-700/60 rounded px-1.5 py-0.5 hidden sm:inline-flex items-center gap-1 font-medium';
                hintBadge.textContent = '[Shift] Hold to Snap';
            }
        }
    }

    /**
     * Toggles persistent Object Snap to Grid (`state.objectSnapToGrid`) and refreshes HUD & viewport preview.
     *
     * @param {boolean} [explicitValue] - Optional explicit boolean state; toggles current value when omitted.
     * @param {{ silent?: boolean }} [options] - Suppress toast notification when `silent: true`.
     * @returns {boolean} New `state.objectSnapToGrid` boolean value.
     */
    function toggleObjectSnapToGrid(explicitValue, options = null) {
        const nextVal = typeof explicitValue === 'boolean' ? explicitValue : !state.objectSnapToGrid;
        state.objectSnapToGrid = nextVal;
        syncObjectSnapHudUI();
        updateContextualHUD(state.currentTool);
        if (typeof activeDragReapplyFn === 'function') {
            activeDragReapplyFn();
        }
        scheduleMapRedraw(true);
        if (!(options && options.silent) && typeof showMessage === 'function') {
            const stepPx = resolveObjectSnapStep();
            showMessage(nextVal ? `Object Grid Snap enabled (${stepPx}px grid)` : 'Object Grid Snap disabled (Hold Shift to snap)', 'info');
        }
        return nextVal;
    }

    /**
     * Sets Object Grid Snap step granularity (`'full'` = 1x TILE_SIZE, `'half'` = 0.5x TILE_SIZE).
     *
     * @param {'full'|'half'} mode - Target step mode.
     * @param {{ silent?: boolean }} [options] - Suppress toast notification when `silent: true`.
     */
    function setObjectSnapStepMode(mode, options = null) {
        state.objectSnapStepMode = (mode === 'half') ? 'half' : 'full';
        syncObjectSnapHudUI();
        if (typeof activeDragReapplyFn === 'function') {
            activeDragReapplyFn();
        }
        scheduleMapRedraw(true);
        if (!(options && options.silent) && typeof showMessage === 'function') {
            const stepPx = resolveObjectSnapStep();
            showMessage(`Object snap grid set to ${state.objectSnapStepMode === 'half' ? '½x Half-Tile' : '1x Full-Tile'} (${stepPx}px)`, 'info');
        }
    }

    /**
     * Invoked when `Shift` modifier key state changes so live placement previews and active object drags
     * immediately snap or unsnap without requiring extra mouse movement.
     */
    function onSnapModifierChanged() {
        syncObjectSnapHudUI();
        if (typeof activeDragReapplyFn === 'function') {
            activeDragReapplyFn();
        }
        scheduleMapRedraw(true);
    }

    let activeDragReapplyFn = null;

    function updateContextualHUD(toolName = state.currentTool) {
        if (typeof document === 'undefined') return;
        const hud = document.getElementById('contextual-viewport-hud');
        if (!hud) return;

        const stampPanel = document.getElementById('hud-stamp-panel');
        const stampCtrlHint = document.getElementById('hud-stamp-ctrl-hint');
        const surfacePanel = document.getElementById('hud-surface-panel');
        const autotilePanel = document.getElementById('hud-autotile-panel');
        const animPanel = document.getElementById('hud-anim-panel');
        const terrainPanel = document.getElementById('hud-terrain-panel');
        const cliffPanel = document.getElementById('hud-cliff-panel');
        const wallpaperPanel = document.getElementById('hud-wallpaper-panel');
        const passabilityPanel = document.getElementById('hud-passability-panel');
        const regionPanel = document.getElementById('hud-region-panel');
        const walkDummyPanel = document.getElementById('hud-walk-dummy-panel');
        const objectSnapPanel = document.getElementById('hud-object-snap-panel');

        [stampPanel, surfacePanel, autotilePanel, animPanel, terrainPanel, cliffPanel, wallpaperPanel, passabilityPanel, regionPanel, walkDummyPanel, objectSnapPanel].forEach(p => {
            if (p) p.classList.add('hidden');
        });
        if (stampCtrlHint && stampCtrlHint.style) {
            stampCtrlHint.style.display = (toolName === 'objectPlace') ? 'none' : '';
        }

        const isObjectOrShapeTool = (toolName === 'objectPlace' || toolName === 'objectSelect' || (typeof toolName === 'string' && toolName.startsWith('shape')));

        let hasVisiblePanel = false;
        if (toolName === 'paint' || toolName === 'line' || toolName === 'rect' || toolName === 'bucket') {
            const activeSurf = resolveActiveSurfaceMaterial();
            if (activeSurf && surfacePanel) {
                surfacePanel.classList.remove('hidden');
                syncSurfaceHudPanel(activeSurf, toolName);
                hasVisiblePanel = true;
            } else if (stampPanel) {
                stampPanel.classList.remove('hidden');
                hasVisiblePanel = true;
            }
        } else if (toolName === 'autotile') {
            if (autotilePanel) { autotilePanel.classList.remove('hidden'); hasVisiblePanel = true; }
            if (stampPanel) { stampPanel.classList.remove('hidden'); hasVisiblePanel = true; }
        } else if (toolName === 'animtile') {
            if (animPanel) { animPanel.classList.remove('hidden'); hasVisiblePanel = true; }
            else if (stampPanel) { stampPanel.classList.remove('hidden'); hasVisiblePanel = true; }
        } else if (toolName === 'cliff') {
            if (cliffPanel) {
                cliffPanel.classList.remove('hidden');
                if (root.TileWeaver.cliffBrushHud && typeof root.TileWeaver.cliffBrushHud.syncCliffBrushHudUI === 'function') {
                    root.TileWeaver.cliffBrushHud.syncCliffBrushHudUI();
                }
                hasVisiblePanel = true;
            } else if (terrainPanel) {
                terrainPanel.classList.remove('hidden');
                hasVisiblePanel = true;
            }
        } else if (toolName === 'wallpaper') {
            if (wallpaperPanel) {
                wallpaperPanel.classList.remove('hidden');
                if (root.TileWeaver.wallpaperBrushHud && typeof root.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI === 'function') {
                    root.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI();
                }
                hasVisiblePanel = true;
            }
        } else if (toolName === 'terrain' || toolName === 'terrainBucket') {
            if (terrainPanel) { terrainPanel.classList.remove('hidden'); hasVisiblePanel = true; }
        } else if (toolName === 'passability') {
            if (passabilityPanel) { passabilityPanel.classList.remove('hidden'); hasVisiblePanel = true; }
        } else if (toolName === 'region') {
            if (regionPanel) {
                regionPanel.classList.remove('hidden');
                syncRegionHudBadge();
                hasVisiblePanel = true;
            } else if (stampPanel) {
                stampPanel.classList.remove('hidden');
                hasVisiblePanel = true;
            }
        } else if (isObjectOrShapeTool) {
            const isArmedForHud = root.TileWeaver.objectInteraction && typeof root.TileWeaver.objectInteraction.isObjectStampArmed === 'function'
                ? root.TileWeaver.objectInteraction.isObjectStampArmed(state)
                : true;
            if (toolName === 'objectPlace' && isArmedForHud && stampPanel) {
                stampPanel.classList.remove('hidden');
                hasVisiblePanel = true;
            }
            if (objectSnapPanel) {
                objectSnapPanel.classList.remove('hidden');
                syncObjectSnapHudUI();
                hasVisiblePanel = true;
            }
        } else if (toolName === 'walkDummy') {
            if (walkDummyPanel) {
                walkDummyPanel.classList.remove('hidden');
                if (root.TileWeaver.walkDummyPreview && typeof root.TileWeaver.walkDummyPreview.syncWalkDummyHudUI === 'function') {
                    root.TileWeaver.walkDummyPreview.syncWalkDummyHudUI();
                }
                hasVisiblePanel = true;
            }
        }

        if (hasVisiblePanel) {
            hud.classList.remove('opacity-0', 'pointer-events-none');
        } else {
            hud.classList.add('opacity-0', 'pointer-events-none');
        }
    }

    /**
     * Synchronizes zoom percentage label and canvas-wrapper CSS transform.
     */
    function updateZoomUI() {
        if (typeof document === 'undefined') return;
        const zoomLabel = document.getElementById('zoom-label');
        if (zoomLabel) zoomLabel.textContent = `${Math.round(state.zoomLevel * 100)}%`;

        const wrapper = document.getElementById('canvas-wrapper');
        if (wrapper) {
            wrapper.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoomLevel})`;
        }
    }

    /**
     * Updates viewport zoom level while keeping the center of the viewport window
     * locked onto the current map coordinates being viewed.
     * INVARIANT: zoomLevel is clamped strictly within [0.25, 4.0].
     */
    function setZoomLevel(newZoom) {
        const oldZoom = state.zoomLevel || 1.0;
        const clampedZoom = Math.min(4.0, Math.max(0.25, Math.round(newZoom * 100) / 100));
        if (clampedZoom === oldZoom) return;

        const zoomRatio = clampedZoom / oldZoom;
        state.panX = Math.round(state.panX * zoomRatio * 100) / 100;
        state.panY = Math.round(state.panY * zoomRatio * 100) / 100;
        state.zoomLevel = clampedZoom;

        updateZoomUI();
        root.TileWeaver.rendering.drawMap();
    }

    /**
     * Cursor-centric zoom used by mouse wheel scrolling so the exact world pixel beneath
     * `(clientX, clientY)` remains stationary on screen.
     */
    function setZoomLevelAtPoint(newZoom, clientX, clientY) {
        const mapContainer = typeof document !== 'undefined' ? document.getElementById('map-container') : null;
        if (!mapContainer || typeof mapContainer.getBoundingClientRect !== 'function' ||
            typeof clientX !== 'number' || typeof clientY !== 'number') {
            setZoomLevel(newZoom);
            return;
        }

        const rect = mapContainer.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) {
            setZoomLevel(newZoom);
            return;
        }

        const oldZoom = state.zoomLevel || 1.0;
        const clampedZoom = Math.min(4.0, Math.max(0.25, Math.round(newZoom * 100) / 100));
        if (clampedZoom === oldZoom) return;

        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        const dxScreen = clientX - centerX;
        const dyScreen = clientY - centerY;
        const zoomRatio = clampedZoom / oldZoom;

        state.panX = Math.round((dxScreen - (dxScreen - state.panX) * zoomRatio) * 100) / 100;
        state.panY = Math.round((dyScreen - (dyScreen - state.panY) * zoomRatio) * 100) / 100;
        state.zoomLevel = clampedZoom;

        updateZoomUI();
        scheduleMapRedraw();
    }

    /**
     * Resets viewport zoom to 1.0 (100%) and centers pan at (0, 0).
     */
    function resetZoom() {
        state.zoomLevel = 1.0;
        state.panX = 0;
        state.panY = 0;
        updateZoomUI();
        root.TileWeaver.rendering.drawMap();
    }

    /**
     * Initializes viewport canvas mouse, wheel, object manipulation, contextual HUD, and sidebar resize listeners.
     */
    function initViewportUI() {
        if (typeof document === 'undefined') return;
        const mapContainer = document.getElementById('map-container');
        const mapCanvas = document.getElementById('map-canvas');
        if (!mapCanvas || !mapContainer) return;

        const { getGridCoordinates, getLinePoints } = root.TileWeaver.rendering;

        // Wire Region HUD controls if present
        const regionInput = document.getElementById('region-id-input');
        const regionEraseBtn = document.getElementById('btn-region-erase');
        let lastNonZeroRegionId = state.currentRegionId || 1;

        if (regionInput && !regionInput._twWired) {
            regionInput._twWired = true;
            regionInput.addEventListener('input', () => {
                const parsed = Math.max(0, Math.min(255, parseInt(regionInput.value, 10) || 0));
                state.currentRegionId = parsed;
                if (parsed > 0) lastNonZeroRegionId = parsed;
                state.showRegions = true;
                const toggleBtn = document.getElementById('btn-toggle-regions');
                if (toggleBtn) toggleBtn.classList.add('text-amber-400', 'bg-slate-800');
                syncRegionHudBadge();
                scheduleMapRedraw();
            });
        }
        if (regionEraseBtn && !regionEraseBtn._twWired) {
            regionEraseBtn._twWired = true;
            regionEraseBtn.addEventListener('click', () => {
                if (state.currentRegionId === 0) {
                    state.currentRegionId = lastNonZeroRegionId || 1;
                } else {
                    lastNonZeroRegionId = state.currentRegionId || 1;
                    state.currentRegionId = 0;
                }
                syncRegionHudBadge();
                scheduleMapRedraw();
            });
        }
        if (typeof document.querySelectorAll === 'function') {
            document.querySelectorAll('[data-region-preset]').forEach(btn => {
                if (btn._twWired) return;
                btn._twWired = true;
                btn.addEventListener('click', () => {
                    const val = Math.max(0, Math.min(255, parseInt(btn.getAttribute('data-region-preset'), 10) || 1));
                    state.currentRegionId = val;
                    if (val > 0) lastNonZeroRegionId = val;
                    state.showRegions = true;
                    syncRegionHudBadge();
                    scheduleMapRedraw();
                });
            });
        }

        // Wire Object Grid Snap HUD & Sidebar controls if present
        ['btn-hud-object-snap', 'btn-sidebar-object-snap'].forEach(btnId => {
            const snapBtn = document.getElementById(btnId);
            if (snapBtn && !snapBtn._twWired) {
                snapBtn._twWired = true;
                snapBtn.addEventListener('click', () => toggleObjectSnapToGrid());
            }
        });
        const snapFullBtn = document.getElementById('btn-object-snap-full');
        if (snapFullBtn && !snapFullBtn._twWired) {
            snapFullBtn._twWired = true;
            snapFullBtn.addEventListener('click', () => setObjectSnapStepMode('full'));
        }
        const snapHalfBtn = document.getElementById('btn-object-snap-half');
        if (snapHalfBtn && !snapHalfBtn._twWired) {
            snapHalfBtn._twWired = true;
            snapHalfBtn.addEventListener('click', () => setObjectSnapStepMode('half'));
        }
        syncObjectSnapHudUI();

        // Guard against duplicate listener attachment on bootstrapApp({ force: true })
        if (mapCanvas.dataset && mapCanvas.dataset.twViewportWired === '1') {
            return;
        }
        if (mapCanvas.dataset) {
            mapCanvas.dataset.twViewportWired = '1';
        }

        let activeStrokeHistoryMode = null;
        let strokeTouchedTerrain = false;

        // Cursor-centric Viewport Wheel Zoom (0.25x to 4.0x)
        mapContainer.addEventListener('wheel', (e) => {
            if (e.target && e.target.closest && (e.target.closest('#dock-tileset-panel') || e.target.closest('#contextual-viewport-hud'))) {
                return;
            }
            e.preventDefault();
            const zoomDelta = e.deltaY < 0 ? 0.1 : -0.1;
            setZoomLevelAtPoint(state.zoomLevel + zoomDelta, e.clientX, e.clientY);
        }, { passive: false });

        // Helper: Hit-test 8 resize handles of currently selected object (zoom-scaled hit radius)
        function findResizeHandleAt(obj, pixelX, pixelY) {
            if (!obj) return null;
            const b = getObjectVisualBounds(obj);
            const hSize = Math.max(4, 8 / (state.zoomLevel || 1));

            const handles = [
                { id: 'tl', x: b.x, y: b.y, cursor: 'nwse-resize' },
                { id: 'tr', x: b.x + b.w, y: b.y, cursor: 'nesw-resize' },
                { id: 'bl', x: b.x, y: b.y + b.h, cursor: 'nesw-resize' },
                { id: 'br', x: b.x + b.w, y: b.y + b.h, cursor: 'nwse-resize' },
                { id: 't',  x: b.x + b.w / 2, y: b.y, cursor: 'ns-resize' },
                { id: 'b',  x: b.x + b.w / 2, y: b.y + b.h, cursor: 'ns-resize' },
                { id: 'l',  x: b.x, y: b.y + b.h / 2, cursor: 'ew-resize' },
                { id: 'r',  x: b.x + b.w, y: b.y + b.h / 2, cursor: 'ew-resize' }
            ];

            for (let i = 0; i < handles.length; i++) {
                const h = handles[i];
                if (Math.abs(pixelX - h.x) <= hSize && Math.abs(pixelY - h.y) <= hSize) {
                    return h;
                }
            }
            return null;
        }

        // Helper: Hit-test objects on active or visible object layers (Y-sort-consistent + WeakMap 1-bit alpha click-through)
        function findObjectAtPixel(pixelX, pixelY, options = null) {
            if (root.TileWeaver.objectInteraction && typeof root.TileWeaver.objectInteraction.findTopObjectAtPixel === 'function') {
                return root.TileWeaver.objectInteraction.findTopObjectAtPixel(state, pixelX, pixelY, options);
            }
            const activeLayerOnly = Boolean(options && options.activeLayerOnly);
            const excludeLocked = Boolean(options && options.excludeLocked);
            const layersToSearch = [];
            const activeLayer = state.mapLayers[state.activeLayerIndex];
            if (activeLayer && activeLayer.type === 'objectgroup' && activeLayer.visible !== false && !(excludeLocked && activeLayer.locked)) {
                layersToSearch.push(activeLayer);
            }
            if (!activeLayerOnly) {
                state.mapLayers.forEach(l => {
                    if (l.type === 'objectgroup' && l !== activeLayer && l.visible !== false && !(excludeLocked && l.locked)) {
                        layersToSearch.push(l);
                    }
                });
            }

            for (let li = 0; li < layersToSearch.length; li++) {
                const layer = layersToSearch[li];
                if (!layer.objects) continue;
                for (let i = layer.objects.length - 1; i >= 0; i--) {
                    const o = layer.objects[i];
                    if (o.visible === false) continue;
                    const b = getObjectVisualBounds(o);
                    if (pixelX >= b.x && pixelX <= (b.x + b.w) && pixelY >= b.y && pixelY <= (b.y + b.h)) {
                        return { obj: o, layer };
                    }
                }
            }
            return null;
        }

        function startPanning(e) {
            if (state.isSpacePressed || e.button === 1) {
                e.preventDefault();
                state.isPanning = true;
                state.panStartX = e.clientX - state.panX;
                state.panStartY = e.clientY - state.panY;
                mapContainer.classList.add('cursor-grabbing');
                return true;
            }
            return false;
        }

        function applyObjectDragStep(e) {
            if (!state.objectDragState) return;
            const coords = (e && root.TileWeaver.rendering.getCanvasPixelCoordinates)
                ? root.TileWeaver.rendering.getCanvasPixelCoordinates(mapCanvas, e)
                : (e ? getGridCoordinates(mapCanvas, e) : { x: state.hoverPixelX, y: state.hoverPixelY });
            const pixelX = coords.x !== undefined ? coords.x : ((coords.col || 0) * state.TILE_SIZE);
            const pixelY = coords.y !== undefined ? coords.y : ((coords.row || 0) * state.TILE_SIZE);
            const ds = state.objectDragState;
            const dx = pixelX - ds.startX;
            const dy = pixelY - ds.startY;
            const isSnap = isObjectSnapActive(Boolean(e && e.shiftKey));
            const snapStep = resolveObjectSnapStep();

            if (ds.mode === 'translate') {
                const rawX = ds.origX + dx;
                const rawY = ds.origY + dy;
                let newX;
                let newY;
                if (isSnap) {
                    const meta = resolveObjectAlignmentMeta(ds.obj);
                    const snapped = snapObjectCoords(
                        rawX,
                        rawY,
                        ds.obj.width || state.TILE_SIZE,
                        ds.obj.height || state.TILE_SIZE,
                        meta.effectiveAlign,
                        {
                            mode: 'translate',
                            step: snapStep,
                            anchorOffsetX: meta.anchorOffX,
                            anchorOffsetY: meta.anchorOffY,
                            isPoint: meta.isPoint,
                            isVectorShape: meta.isVectorShape
                        }
                    );
                    newX = snapped.x;
                    newY = snapped.y;
                } else {
                    newX = Math.round(rawX);
                    newY = Math.round(rawY);
                }
                ds.obj.x = newX;
                ds.obj.y = newY;
                state.highGrassRevision = (state.highGrassRevision || 0) + 1;
            } else if (ds.mode === 'resize') {
                const handle = ds.handle || 'br';
                const meta = resolveObjectAlignmentMeta(ds.obj);
                const ob = ds.origBounds || getObjectVisualBounds({
                    ...ds.obj,
                    x: ds.origX,
                    y: ds.origY,
                    width: ds.origW,
                    height: ds.origH
                });
                const minSize = isSnap ? snapStep : 8;
                let left = ob.x;
                let right = ob.x + ob.w;
                let top = ob.y;
                let bottom = ob.y + ob.h;

                if (handle.includes('r')) {
                    let candR = (ds.isNewShape && isSnap)
                        ? ((Math.floor(pixelX / snapStep) + 1) * snapStep)
                        : (ob.x + ob.w + dx);
                    if (isSnap && !ds.isNewShape) candR = Math.round(candR / snapStep) * snapStep;
                    right = Math.max(left + minSize, Math.round(candR));
                }
                if (handle.includes('l')) {
                    let candL = ob.x + dx;
                    if (isSnap) candL = Math.round(candL / snapStep) * snapStep;
                    left = Math.min(right - minSize, Math.round(candL));
                }
                if (handle.includes('b')) {
                    let candB = (ds.isNewShape && isSnap)
                        ? ((Math.floor(pixelY / snapStep) + 1) * snapStep)
                        : (ob.y + ob.h + dy);
                    if (isSnap && !ds.isNewShape) candB = Math.round(candB / snapStep) * snapStep;
                    bottom = Math.max(top + minSize, Math.round(candB));
                }
                if (handle.includes('t')) {
                    let candT = ob.y + dy;
                    if (isSnap) candT = Math.round(candT / snapStep) * snapStep;
                    top = Math.min(bottom - minSize, Math.round(candT));
                }

                const newW = Math.max(minSize, Math.round(right - left));
                const newH = Math.max(minSize, Math.round(bottom - top));
                let newX = left;
                let newY = top;

                if (meta.isGid) {
                    const computeAlignedOrigin = root.TileWeaver.rendering && root.TileWeaver.rendering.computeAlignedOrigin;
                    const off = (typeof computeAlignedOrigin === 'function')
                        ? computeAlignedOrigin(0, 0, newW, newH, meta.effectiveAlign)
                        : { x: 0, y: -newH };
                    newX = Math.round(left - off.x - meta.anchorOffX);
                    newY = Math.round(top - off.y - meta.anchorOffY);
                }

                ds.obj.x = newX;
                ds.obj.y = newY;
                ds.obj.width = newW;
                ds.obj.height = newH;
                state.highGrassRevision = (state.highGrassRevision || 0) + 1;
            }
        }

        mapContainer.addEventListener('mousedown', (e) => {
            if (e.target && e.target.closest && (e.target.closest('#dock-tileset-panel') || e.target.closest('#contextual-viewport-hud'))) {
                return;
            }
            if (startPanning(e)) return;
        });

        mapContainer.addEventListener('auxclick', (e) => {
            if (e.button === 1) e.preventDefault();
        });

        // Viewport Mouse Down
        mapCanvas.addEventListener('mousedown', (e) => {
            if (startPanning(e)) return;

            if (e.button === 2) {
                // WHY (RT-08): Right-clicking while an unplaced object stamp ghost is armed acts as an instant
                // cancel/disarm escape hatch (Tiled/Figma convention) rather than eyedropper-picking another prop.
                const objEngRight = root.TileWeaver.objectInteraction;
                if (objEngRight && objEngRight.isObjectStampArmed(state)) {
                    if (root.TileWeaver.tilesetManager && typeof root.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                        root.TileWeaver.tilesetManager.disarmCollectionSelection({ skipRedraw: true });
                    }
                    if (root.TileWeaver.tools && typeof root.TileWeaver.tools.selectTool === 'function') {
                        root.TileWeaver.tools.selectTool('objectSelect');
                    }
                    scheduleMapRedraw(true);
                    return;
                }
                const { col, row } = getGridCoordinates(mapCanvas, e);
                pickTile(col, row);
                return;
            }
            if (e.button !== 0) return;

            const activeLayer = state.mapLayers[state.activeLayerIndex];
            const coords = (root.TileWeaver.rendering.getCanvasPixelCoordinates)
                ? root.TileWeaver.rendering.getCanvasPixelCoordinates(mapCanvas, e)
                : getGridCoordinates(mapCanvas, e);

            const pixelX = coords.x !== undefined ? coords.x : (coords.col * state.TILE_SIZE);
            const pixelY = coords.y !== undefined ? coords.y : (coords.row * state.TILE_SIZE);
            const { col, row } = coords;

            // Eyedropper tool never mutates state or pushes history
            if (state.currentTool === 'picker') {
                pickTile(col, row);
                state.isDrawing = false;
                return;
            }

            // Interactive Walk-Dummy Preview tool never mutates map authoring state or pushes history
            if (state.currentTool === 'walkDummy') {
                if (root.TileWeaver.walkDummyPreview && typeof root.TileWeaver.walkDummyPreview.handlePointerDown === 'function') {
                    root.TileWeaver.walkDummyPreview.handlePointerDown(pixelX, pixelY, e);
                }
                state.isDrawing = false;
                scheduleMapRedraw(true);
                return;
            }

            // Object Layer & Object Tool Interactions (exempt `wallpaper` so cross-layer snapping works even while an Object Layer is selected!)
            if (state.currentTool !== 'wallpaper' && ((activeLayer && activeLayer.type === 'objectgroup') || state.currentTool.startsWith('object') || state.currentTool.startsWith('shape'))) {
                const hist = getHistoryApi();
                const objEng = root.TileWeaver.objectInteraction;
                const isStampArmed = objEng && typeof objEng.isObjectStampArmed === 'function'
                    ? objEng.isObjectStampArmed(state)
                    : false;

                // WHY (RT-08 / RT-10): Skip resize-handle hit-testing while an unplaced stamp ghost is armed OR while holding `Alt` (quick-clone gesture) so adjacent multi-stamping and Alt+Drag cloning never grab a corner handle.
                if (state.selectedObjectId && !isStampArmed && !e.altKey) {
                    const selRef = root.TileWeaver.objectInspector ? root.TileWeaver.objectInspector.getSelectedObjectRef() : null;
                    if (selRef && selRef.obj && (!selRef.layer || !selRef.layer.locked)) {
                        const hitHandle = findResizeHandleAt(selRef.obj, pixelX, pixelY);
                        if (hitHandle) {
                            if (root.TileWeaver.tilesetManager && typeof root.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                                root.TileWeaver.tilesetManager.disarmCollectionSelection({ skipInspector: true, skipRedraw: true });
                            }
                            if (state.currentTool === 'objectPlace' && root.TileWeaver.tools && typeof root.TileWeaver.tools.selectTool === 'function') {
                                root.TileWeaver.tools.selectTool('objectSelect');
                            }
                            const origBounds = getObjectVisualBounds(selRef.obj);
                            state.objectDragState = {
                                mode: 'resize',
                                handle: hitHandle.id,
                                obj: selRef.obj,
                                startX: pixelX,
                                startY: pixelY,
                                origX: selRef.obj.x,
                                origY: selRef.obj.y,
                                origW: selRef.obj.width || state.TILE_SIZE,
                                origH: selRef.obj.height || state.TILE_SIZE,
                                origBounds,
                                preDragSnapshot: typeof hist.captureStateSnapshot === 'function' ? hist.captureStateSnapshot() : null
                            };
                            return;
                        }
                    }
                }

                // WHY (RT-04): While an `objectPlace` stamp is armed, scope hit-testing strictly to the active unlocked Object Layer
                // so placing items inside a background building (`alpha_map.json`) never hijacks the background layer!
                // Holding `Ctrl` / `Cmd` while armed bypasses hit-testing to force-stamp onto an overlapping same-layer floor rug/table.
                const forceStampOver = isStampArmed && Boolean(e.ctrlKey || e.metaKey);
                const hitObjRef = forceStampOver
                    ? null
                    : findObjectAtPixel(pixelX, pixelY, isStampArmed ? { activeLayerOnly: true, excludeLocked: true } : null);

                if (hitObjRef) {
                    if (root.TileWeaver.tilesetManager && typeof root.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                        root.TileWeaver.tilesetManager.disarmCollectionSelection({ skipInspector: true, skipRedraw: true });
                    }
                    const hitLayerIdx = state.mapLayers.findIndex(l => l === hitObjRef.layer);
                    if (hitLayerIdx >= 0) state.activeLayerIndex = hitLayerIdx;

                    // Transition out of `objectPlace` into `objectSelect` so the ghost disappears immediately and stays disarmed on release
                    if (state.currentTool === 'objectPlace' && root.TileWeaver.tools && typeof root.TileWeaver.tools.selectTool === 'function') {
                        root.TileWeaver.tools.selectTool('objectSelect');
                    }

                    let targetDragObj = hitObjRef.obj;
                    let isAltClone = false;
                    const preDragSnapshot = (!hitObjRef.layer.locked && typeof hist.captureStateSnapshot === 'function')
                        ? hist.captureStateSnapshot()
                        : null;

                    // WHY (RT-10): `Alt + Drag` in `objectSelect` quick-clones the clicked object in one 1-step-undoable drag gesture!
                    if (!isStampArmed && state.currentTool === 'objectSelect' && Boolean(e.altKey) && !hitObjRef.layer.locked &&
                        root.TileWeaver.objectInspector &&
                        typeof root.TileWeaver.objectInspector.deepClonePropertyObject === 'function' &&
                        typeof root.TileWeaver.objectInspector.getNextObjectId === 'function') {
                        const nextId = root.TileWeaver.objectInspector.getNextObjectId();
                        const clonedObj = Object.assign(
                            {},
                            root.TileWeaver.objectInspector.deepClonePropertyObject(hitObjRef.obj),
                            {
                                id: nextId,
                                name: hitObjRef.obj.name ? `${hitObjRef.obj.name} (Copy)` : `Object #${nextId}`
                            }
                        );
                        if (typeof root.TileWeaver.objectInspector.syncObjectProperties === 'function') {
                            root.TileWeaver.objectInspector.syncObjectProperties(clonedObj);
                        }
                        hitObjRef.layer.objects.push(clonedObj);
                        targetDragObj = clonedObj;
                        isAltClone = true;
                        state.highGrassRevision = (state.highGrassRevision || 0) + 1;
                    }

                    state.selectedObjectId = targetDragObj.id;
                    state.inspectorTargetMode = 'object';

                    if (root.TileWeaver.layerManager && root.TileWeaver.layerManager.renderLayersList) {
                        root.TileWeaver.layerManager.renderLayersList();
                    }
                    if (root.TileWeaver.tileProperties) {
                        if (root.TileWeaver.tileProperties.ensureInspectorOpen) {
                            root.TileWeaver.tileProperties.ensureInspectorOpen();
                        }
                        if (root.TileWeaver.tileProperties.renderTilePropertiesForm) {
                            root.TileWeaver.tileProperties.renderTilePropertiesForm();
                        }
                    }

                    if (!hitObjRef.layer.locked) {
                        state.objectDragState = {
                            mode: 'translate',
                            obj: targetDragObj,
                            startX: pixelX,
                            startY: pixelY,
                            origX: targetDragObj.x,
                            origY: targetDragObj.y,
                            isAltClone,
                            preDragSnapshot
                        };
                    }

                    scheduleMapRedraw();
                    return;
                }

                // Clicked empty space in Object Place / Shape tools (createObjectOnActiveLayer handles pre-mutation history!)
                if (state.currentTool === 'objectPlace') {
                    const ts = state.tilesets[state.activeTilesetIndex];
                    if (ts) {
                        let gidVal;
                        let tileW = state.TILE_SIZE;
                        let tileH = state.TILE_SIZE;
                        let objName = `${ts.name} Object`;
                        let objType = '';
                        let alignment = ts.objectalignment || undefined;
                        const inheritedCustom = {};
                        let imgObj = null;

                        const metaKeys = new Set(['imageId', 'name', 'anchor', '__imageData', 'filename', 'imagePath', 'type', 'class', 'isBush', 'bushDepthPx', 'custom']);
                        const tileKnownKeys = new Set(['name', 'terrainType', 'passable', 'speedMult', 'isLadder', 'isDamage', 'isBush', 'bushDepthPx', '_bushExplicitlySet', 'custom']);

                        if (ts.isCollection && ts.images && ts.images.length > 0) {
                            // INVARIANT (RT-01 / RT-07): Require an explicitly armed collection card (never fall back to `ts.images[0]`)!
                            imgObj = objEng && typeof objEng.resolveArmedCollectionImage === 'function'
                                ? objEng.resolveArmedCollectionImage(ts)
                                : ((ts.activeImageId !== null && ts.activeImageId !== undefined && ts.activeImageId !== '')
                                    ? (ts.images.find(img => img && (img.id === ts.activeImageId || String(img.id) === String(ts.activeImageId))) || null)
                                    : null);
                            if (!imgObj) {
                                showMessage('Choose an object from the Collection Dock to place it on the map.', 'info');
                                return;
                            }
                            if (imgObj) {
                                tileW = imgObj.width || state.TILE_SIZE;
                                tileH = imgObj.height || state.TILE_SIZE;
                                gidVal = (ts.firstgid || 1) + (imgObj.tileId !== undefined ? imgObj.tileId : 0);
                                objName = imgObj.name || `${ts.name} Object`;
                                alignment = imgObj.anchor || ts.objectalignment || undefined;

                                const sourceProps = imgObj.tileProperties || (ts.tileProperties ? ts.tileProperties[imgObj.id] : null) || {};
                                if (sourceProps.custom && typeof sourceProps.custom === 'object') {
                                    Object.entries(sourceProps.custom).forEach(([k, v]) => {
                                        if (!metaKeys.has(k) && v !== undefined && !(k === 'aiMaterial' && !v)) {
                                            inheritedCustom[k] = v;
                                        }
                                    });
                                }
                                Object.entries(sourceProps).forEach(([k, v]) => {
                                    if (!metaKeys.has(k) && v !== undefined && typeof v !== 'object' && inheritedCustom[k] === undefined && !(k === 'aiMaterial' && !v)) {
                                        inheritedCustom[k] = v;
                                    }
                                });
                                // Sparse inheritance (`RT-08`): propagate `isBush` & `bushDepthPx` onto Placed Objects ONLY when enabled!
                                if (imgObj.isBush === true || sourceProps.isBush === true || (sourceProps.custom && sourceProps.custom.isBush === true)) {
                                    inheritedCustom.isBush = true;
                                    inheritedCustom.bushDepthPx = Number(imgObj.bushDepthPx || sourceProps.bushDepthPx || (sourceProps.custom && sourceProps.custom.bushDepthPx)) ||
                                        Math.max(1, Math.min(63, Math.round((tileH || 32) * 0.375)));
                                }
                                objType = sourceProps.type || sourceProps.class || (sourceProps.terrainType && sourceProps.terrainType !== 'Meadow' && sourceProps.terrainType !== 'Props' ? sourceProps.terrainType : '');
                            }
                        } else {
                            gidVal = (ts.firstgid || 1) + (state.selectedStamp.row * (ts.columns || 1) + state.selectedStamp.col);
                            const sCol = state.selectedStamp.col;
                            const sRow = state.selectedStamp.row;
                            const rawKey = `${sCol}_${sRow}`;
                            const tileKey = `tile_${sCol}_${sRow}`;
                            const sourceProps = (ts.tileProperties ? (ts.tileProperties[rawKey] || ts.tileProperties[tileKey]) : null) || {};

                            if (sourceProps.custom && typeof sourceProps.custom === 'object') {
                                Object.entries(sourceProps.custom).forEach(([k, v]) => {
                                    if (k !== 'isBush' && k !== 'bushDepthPx' && v !== undefined && !(k === 'aiMaterial' && !v)) {
                                        inheritedCustom[k] = v;
                                    }
                                });
                            }
                            Object.entries(sourceProps).forEach(([k, v]) => {
                                if (!tileKnownKeys.has(k) && v !== undefined && typeof v !== 'object' && inheritedCustom[k] === undefined && !(k === 'aiMaterial' && !v)) {
                                    inheritedCustom[k] = v;
                                }
                            });
                            // Sparse inheritance (`RT-08`): preserve `isBush` & `bushDepthPx` when stamping a High Grass Grid Tile as an Object!
                            if (sourceProps.isBush === true || (sourceProps.custom && sourceProps.custom.isBush === true)) {
                                inheritedCustom.isBush = true;
                                inheritedCustom.bushDepthPx = Number(sourceProps.bushDepthPx || (sourceProps.custom && sourceProps.custom.bushDepthPx)) ||
                                    Math.max(1, Math.min(63, Math.round((tileH || 32) * 0.375)));
                            }
                            objName = sourceProps.name || `${ts.name} Tile`;
                            objType = sourceProps.terrainType || '';
                        }

                        if (gidVal) {
                            const isColl = Boolean(ts.isCollection && imgObj);
                            const stampCol = state.selectedStamp ? state.selectedStamp.col : 0;
                            const stampRow = state.selectedStamp ? state.selectedStamp.row : 0;
                            const tsCols = ts.columns || (ts.image ? Math.max(1, Math.floor((ts.image.width - 2 * (ts.margin || 0) + (ts.spacing || 0)) / ((ts.tilewidth || state.TILE_SIZE) + (ts.spacing || 0)))) : 1);
                            const localTileId = isColl ? (imgObj.tileId !== undefined ? imgObj.tileId : 0) : (stampRow * tsCols + stampCol);

                            const isSnap = isObjectSnapActive(Boolean(e && e.shiftKey));
                            const effectiveAlign = alignment || 'bottomleft';
                            const placeCoords = isSnap
                                ? snapObjectCoords(pixelX, pixelY, tileW, tileH, effectiveAlign, {
                                    mode: 'place',
                                    step: resolveObjectSnapStep(),
                                    anchorOffsetX: (isColl && imgObj.anchorOffsetX) || 0,
                                    anchorOffsetY: (isColl && imgObj.anchorOffsetY) || 0
                                })
                                : { x: pixelX, y: pixelY };

                            // WHY (RT-12): Persist active HUD `state.stampTransform` (`flipH`, `flipV`, `rotation`) onto the placed object
                            // using unsigned 32-bit `>>> 0` bitflags so the placed prop matches its live hover ghost 1:1!
                            const encodedXform = objEng && typeof objEng.encodeObjectGidTransform === 'function'
                                ? objEng.encodeObjectGidTransform(gidVal, state.stampTransform, 0)
                                : {
                                    gid: (((gidVal >>> 0) & 0x1FFFFFFF) |
                                          ((state.stampTransform && state.stampTransform.flipH) ? 0x80000000 : 0) |
                                          ((state.stampTransform && state.stampTransform.flipV) ? 0x40000000 : 0)) >>> 0,
                                    rotation: (state.stampTransform && state.stampTransform.rotation) || 0
                                };

                            root.TileWeaver.objectInspector.createObjectOnActiveLayer({
                                name: objName,
                                type: objType,
                                x: placeCoords.x,
                                y: placeCoords.y,
                                width: tileW,
                                height: tileH,
                                gid: encodedXform.gid,
                                rotation: encodedXform.rotation,
                                alignment: alignment,
                                tilesetId: ts.id,
                                imageId: isColl ? imgObj.id : undefined,
                                tx: !isColl ? stampCol : undefined,
                                ty: !isColl ? stampRow : undefined,
                                localTileId: localTileId,
                                custom: inheritedCustom
                            });
                            return;
                        }
                    }
                } else if (state.currentTool === 'shapeRect' || state.currentTool === 'shapeEllipse' || state.currentTool === 'shapeText') {
                    const isSnap = isObjectSnapActive(Boolean(e && e.shiftKey));
                    const snapStep = resolveObjectSnapStep();
                    const placeCoords = isSnap
                        ? snapObjectCoords(pixelX, pixelY, state.TILE_SIZE, state.TILE_SIZE, 'topleft', {
                            mode: 'place',
                            step: snapStep,
                            isVectorShape: true
                        })
                        : { x: pixelX, y: pixelY };

                    const newObj = root.TileWeaver.objectInspector.createObjectOnActiveLayer({
                        name: state.currentTool === 'shapeText' ? 'Text Label' : 'New Shape',
                        x: placeCoords.x,
                        y: placeCoords.y,
                        width: state.TILE_SIZE,
                        height: state.TILE_SIZE,
                        ellipse: state.currentTool === 'shapeEllipse' ? true : undefined,
                        text: state.currentTool === 'shapeText' ? { text: 'Text Label', fontfamily: 'sans-serif', pixelsize: 16, color: '#ffffff' } : undefined
                    });

                    if (newObj) {
                        state.objectDragState = {
                            mode: 'resize',
                            handle: 'br',
                            obj: newObj,
                            startX: pixelX,
                            startY: pixelY,
                            origX: newObj.x,
                            origY: newObj.y,
                            origW: state.TILE_SIZE,
                            origH: state.TILE_SIZE,
                            origBounds: { x: newObj.x, y: newObj.y, w: state.TILE_SIZE, h: state.TILE_SIZE },
                            isNewShape: true
                        };
                    }
                    return;
                } else if (state.currentTool === 'shapePoint') {
                    const isSnap = isObjectSnapActive(Boolean(e && e.shiftKey));
                    const placeCoords = isSnap
                        ? snapObjectCoords(pixelX, pixelY, 16, 16, 'center', {
                            mode: 'place',
                            step: resolveObjectSnapStep(),
                            isPoint: true
                        })
                        : { x: pixelX, y: pixelY };

                    root.TileWeaver.objectInspector.createObjectOnActiveLayer({
                        name: 'WayPoint',
                        x: placeCoords.x,
                        y: placeCoords.y,
                        width: 16,
                        height: 16,
                        point: true
                    });
                    return;
                }

                state.selectedObjectId = null;
                if (root.TileWeaver.tileProperties && root.TileWeaver.tileProperties.renderTilePropertiesForm) {
                    root.TileWeaver.tileProperties.renderTilePropertiesForm();
                }
                scheduleMapRedraw();
                return;
            }

            // Guard locked or hidden tile layers before beginning history stroke (Wallpaper supports cross-layer snapping)
            if (state.currentTool !== 'wallpaper' && (!activeLayer || activeLayer.locked || activeLayer.visible === false)) {
                showMessage('Active layer is locked or hidden.', 'warning');
                return;
            }

            if (state.currentTool === 'bucket') {
                const activeSurf = resolveActiveSurfaceMaterial();
                if (activeSurf) {
                    const surfTs = state.tilesets.find(t => t && t.id === activeSurf.tilesetId);
                    if (!surfTs) {
                        showMessage('Tileset for active Floor Swatch is missing.', 'warning');
                        return;
                    }
                    state.surfaceStrokeSalt = ((state.surfaceStrokeSalt || 0) + 1) >>> 0;
                    const mode = beginStrokeHistory('bucket');
                    floodFill(state.activeLayerIndex, col, row, activeLayer.data[row][col], null, {
                        surfaceMaterial: activeSurf,
                        strokeSalt: state.surfaceStrokeSalt
                    });
                    commitStrokeHistory(mode);
                    state.isDrawing = false;
                    scheduleMapRedraw();
                    return;
                }
                const ts = state.tilesets[state.activeTilesetIndex];
                if (!ts) {
                    showMessage("No tileset loaded — upload a PNG or click 'Load Starter RPG Demo' first.", 'info');
                    return;
                }
                if (ts.isCollection) {
                    applyTool(col, row);
                    return;
                }
                const fillTile = {
                    tx: state.selectedStamp.col,
                    ty: state.selectedStamp.row,
                    tilesetId: ts.id,
                    flipH: state.stampTransform.flipH,
                    flipV: state.stampTransform.flipV,
                    rotation: state.stampTransform.rotation
                };
                const mode = beginStrokeHistory('bucket');
                floodFill(state.activeLayerIndex, col, row, activeLayer.data[row][col], fillTile);
                commitStrokeHistory(mode);
                state.isDrawing = false;
                scheduleMapRedraw();
                return;
            }

            if (state.currentTool === 'terrainBucket') {
                if (activeLayer.terrainVertices && row >= 0 && row < state.mapHeight && col >= 0 && col < state.mapWidth) {
                    const activeVal = (state.terrainStrokeValue !== undefined && state.terrainStrokeValue !== null) ? state.terrainStrokeValue : 0;
                    const sampleVx = Math.min(state.mapWidth, Math.max(0, col));
                    const sampleVy = Math.min(state.mapHeight, Math.max(0, row));
                    const mode = beginStrokeHistory('terrainBucket');
                    executeTerrainFloodFill(sampleVx, sampleVy, activeVal);
                    commitStrokeHistory(mode);
                    state.isDrawing = false;
                    if (root.TileWeaver.terrainSwatches) {
                        if (typeof root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI === 'function') {
                            root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
                        }
                        if (typeof root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD === 'function') {
                            root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD();
                        }
                    }
                    scheduleMapRedraw();
                }
                return;
            }

            state.isDrawing = true;
            visitedSurfaceCells.clear();
            if (['paint', 'line', 'rect'].includes(state.currentTool) && resolveActiveSurfaceMaterial()) {
                state.surfaceStrokeSalt = ((state.surfaceStrokeSalt || 0) + 1) >>> 0;
            }
            state.strokeAnchorCol = col;
            state.strokeAnchorRow = row;
            state.lastPaintedCol = col;
            state.lastPaintedRow = row;
            state.strokeAxisLock = null;
            strokeTouchedTerrain = false;
            activeStrokeHistoryMode = beginStrokeHistory(state.currentTool);

            if (root.TileWeaver.terrainSwatches && typeof root.TileWeaver.terrainSwatches.setRibbonDrawingFade === 'function') {
                root.TileWeaver.terrainSwatches.setRibbonDrawingFade(true);
            }

            if (state.currentTool === 'line' || state.currentTool === 'rect') {
                state.shapeStartCol = col;
                state.shapeStartRow = row;
                scheduleMapRedraw();
                return;
            }

            if (state.currentTool === 'cliff') {
                if (row >= 0 && row < state.mapHeight && col >= 0 && col < state.mapWidth) {
                    applyCliffSculptPoints([{ col, row }], true, Boolean(e.altKey));
                    strokeTouchedTerrain = true;
                    state.lastTerrainCol = col;
                    state.lastTerrainRow = row;
                    state.lastPaintedCol = col;
                    state.lastPaintedRow = row;
                }
                scheduleMapRedraw();
            } else if (state.currentTool === 'wallpaper') {
                if (row >= 0 && row < state.mapHeight && col >= 0 && col < state.mapWidth) {
                    applyWallpaperPoints([{ col, row }], true, Boolean(e.altKey), Boolean(e.shiftKey));
                    strokeTouchedTerrain = true;
                    state.lastTerrainCol = col;
                    state.lastTerrainRow = row;
                    state.lastPaintedCol = col;
                    state.lastPaintedRow = row;
                }
                scheduleMapRedraw();
            } else if (state.currentTool === 'terrain') {
                if (activeLayer.terrainVertices && row >= 0 && row < state.mapHeight && col >= 0 && col < state.mapWidth) {
                    const strokeVal = (state.terrainStrokeValue !== undefined && state.terrainStrokeValue !== null) ? state.terrainStrokeValue : 0;
                    state.currentTerrainPaintValue = strokeVal;
                    applyTerrainVertex(col, row, strokeVal);
                    strokeTouchedTerrain = true;
                    state.lastTerrainCol = col;
                    state.lastTerrainRow = row;
                    state.lastPaintedCol = col;
                    state.lastPaintedRow = row;
                }
                scheduleMapRedraw();
            } else {
                applyTool(col, row);
                state.lastPaintedCol = col;
                state.lastPaintedRow = row;
                scheduleMapRedraw();
            }
        });

        // Viewport Mouse Move (Unified RAF-Gated Dispatcher)
        let isPanMovePending = false;
        let isMouseMovePending = false;
        let lastMoveEvent = null;

        activeDragReapplyFn = () => {
            if (!state.objectDragState) return;
            applyObjectDragStep(lastMoveEvent || null);
            if (root.TileWeaver.tileProperties && root.TileWeaver.tileProperties.renderTilePropertiesForm) {
                root.TileWeaver.tileProperties.renderTilePropertiesForm();
            }
        };

        root.addEventListener('mousemove', (e) => {
            if (state.isPanning) {
                state.panX = e.clientX - state.panStartX;
                state.panY = e.clientY - state.panStartY;
                if (!isPanMovePending) {
                    isPanMovePending = true;
                    requestAnimationFrame(() => {
                        isPanMovePending = false;
                        const wrapper = document.getElementById('canvas-wrapper');
                        if (wrapper) {
                            wrapper.style.transform = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoomLevel})`;
                        }
                        // Re-cull frustum & virtual backing-store window while panning so zero blank edges appear!
                        scheduleMapRedraw(true);
                    });
                }
                return;
            }

            lastMoveEvent = e;
            if (isMouseMovePending) return;
            isMouseMovePending = true;

            requestAnimationFrame(() => {
                isMouseMovePending = false;
                const evt = lastMoveEvent || e;
                if (!evt) return;

                if (state.currentTool === 'walkDummy' && state.walkDummy && state.walkDummy.isDragging) {
                    const dummyCoords = (root.TileWeaver.rendering.getCanvasPixelCoordinates)
                        ? root.TileWeaver.rendering.getCanvasPixelCoordinates(mapCanvas, evt)
                        : getGridCoordinates(mapCanvas, evt);
                    const dPx = dummyCoords.x !== undefined ? dummyCoords.x : (dummyCoords.col * state.TILE_SIZE);
                    const dPy = dummyCoords.y !== undefined ? dummyCoords.y : (dummyCoords.row * state.TILE_SIZE);
                    if (root.TileWeaver.walkDummyPreview && typeof root.TileWeaver.walkDummyPreview.handlePointerMove === 'function') {
                        root.TileWeaver.walkDummyPreview.handlePointerMove(dPx, dPy, evt);
                    }
                    scheduleMapRedraw(true);
                    return;
                }

                if (state.objectDragState) {
                    applyObjectDragStep(evt);
                    if (root.TileWeaver.tileProperties && root.TileWeaver.tileProperties.renderTilePropertiesForm) {
                        root.TileWeaver.tileProperties.renderTilePropertiesForm();
                    }
                    scheduleMapRedraw(true);
                    return;
                }

                const coords = (root.TileWeaver.rendering.getCanvasPixelCoordinates)
                    ? root.TileWeaver.rendering.getCanvasPixelCoordinates(mapCanvas, evt)
                    : getGridCoordinates(mapCanvas, evt);

                const pixelX = coords.x !== undefined ? coords.x : (coords.col * state.TILE_SIZE);
                const pixelY = coords.y !== undefined ? coords.y : (coords.row * state.TILE_SIZE);
                const { col, row } = coords;

                const isAxisLockModifier = !!(evt.ctrlKey || evt.metaKey || state.isCtrlPressed);
                let targetCol = col;
                let targetRow = row;

                if (state.isDrawing && isAxisLockModifier) {
                    if (state.strokeAnchorCol === -1 || state.strokeAnchorRow === -1) {
                        state.strokeAnchorCol = (state.lastPaintedCol !== -1) ? state.lastPaintedCol : col;
                        state.strokeAnchorRow = (state.lastPaintedRow !== -1) ? state.lastPaintedRow : row;
                    }
                    const dx = col - state.strokeAnchorCol;
                    const dy = row - state.strokeAnchorRow;

                    if (state.strokeAxisLock === null && (dx !== 0 || dy !== 0)) {
                        state.strokeAxisLock = (Math.abs(dx) >= Math.abs(dy)) ? 'x' : 'y';
                    }

                    if (state.strokeAxisLock === 'x') {
                        targetCol = col;
                        targetRow = state.strokeAnchorRow;
                    } else if (state.strokeAxisLock === 'y') {
                        targetCol = state.strokeAnchorCol;
                        targetRow = row;
                    }
                } else if (state.isDrawing && !isAxisLockModifier) {
                    state.strokeAxisLock = null;
                    state.strokeAnchorCol = (state.lastPaintedCol !== -1) ? state.lastPaintedCol : col;
                    state.strokeAnchorRow = (state.lastPaintedRow !== -1) ? state.lastPaintedRow : row;
                }

                const activeLayer = state.mapLayers[state.activeLayerIndex];
                const activeTs = state.tilesets && state.tilesets[state.activeTilesetIndex];
                const isObjectContext = (activeLayer && activeLayer.type === 'objectgroup') || Boolean(activeTs && activeTs.isCollection) || state.currentTool.startsWith('object') || state.currentTool.startsWith('shape');

                const pixelChanged = (pixelX !== state.hoverPixelX || pixelY !== state.hoverPixelY);
                const cellChanged = (targetCol !== state.hoverCol || targetRow !== state.hoverRow);

                state.hoverPixelX = pixelX;
                state.hoverPixelY = pixelY;

                const isArmedForHover = root.TileWeaver.objectInteraction && typeof root.TileWeaver.objectInteraction.isObjectStampArmed === 'function'
                    ? root.TileWeaver.objectInteraction.isObjectStampArmed(state)
                    : false;
                if (state.selectedObjectId && !isArmedForHover) {
                    const selRef = root.TileWeaver.objectInspector ? root.TileWeaver.objectInspector.getSelectedObjectRef() : null;
                    if (selRef && selRef.obj) {
                        const hHit = findResizeHandleAt(selRef.obj, pixelX, pixelY);
                        state.hoveredResizeHandle = hHit ? hHit.id : null;
                        mapCanvas.style.cursor = hHit ? hHit.cursor : '';
                    }
                } else {
                    state.hoveredResizeHandle = null;
                    if (mapCanvas.style.cursor) mapCanvas.style.cursor = '';
                }

                if (state.isDrawing && (state.currentTool === 'terrain' || state.currentTool === 'cliff' || state.currentTool === 'wallpaper')) {
                    if (cellChanged || (state.lastPaintedCol !== targetCol || state.lastPaintedRow !== targetRow)) {
                        const fromC = (state.lastPaintedCol !== -1) ? state.lastPaintedCol : targetCol;
                        const fromR = (state.lastPaintedRow !== -1) ? state.lastPaintedRow : targetRow;
                        const points = getLinePoints(fromC, fromR, targetCol, targetRow);

                        if (state.currentTool === 'cliff') {
                            applyCliffSculptPoints(points, false, Boolean(evt.altKey));
                        } else if (state.currentTool === 'wallpaper') {
                            applyWallpaperPoints(points, false, Boolean(evt.altKey), Boolean(evt.shiftKey));
                        } else {
                            const dragVal = (state.currentTerrainPaintValue !== undefined && state.currentTerrainPaintValue !== null)
                                ? state.currentTerrainPaintValue
                                : ((state.terrainStrokeValue !== undefined && state.terrainStrokeValue !== null) ? state.terrainStrokeValue : 0);
                            applyTerrainVerticesStroke(points, dragVal);
                        }
                        strokeTouchedTerrain = true;

                        state.lastTerrainCol = targetCol;
                        state.lastTerrainRow = targetRow;
                        state.lastPaintedCol = targetCol;
                        state.lastPaintedRow = targetRow;
                        state.hoverCol = targetCol;
                        state.hoverRow = targetRow;
                        scheduleMapRedraw(true);
                    }
                }

                if (cellChanged || (isObjectContext && pixelChanged)) {
                    state.hoverCol = targetCol;
                    state.hoverRow = targetRow;

                    if (state.isDrawing && state.currentTool !== 'line' && state.currentTool !== 'rect' && state.currentTool !== 'bucket' && state.currentTool !== 'terrain' && state.currentTool !== 'cliff' && state.currentTool !== 'wallpaper' && state.currentTool !== 'terrainBucket') {
                        const fromC = (state.lastPaintedCol !== -1) ? state.lastPaintedCol : targetCol;
                        const fromR = (state.lastPaintedRow !== -1) ? state.lastPaintedRow : targetRow;
                        const points = getLinePoints(fromC, fromR, targetCol, targetRow);
                        for (let i = 0; i < points.length; i++) {
                            const pt = points[i];
                            if (pt.col >= 0 && pt.col < state.mapWidth && pt.row >= 0 && pt.row < state.mapHeight) {
                                applyTool(pt.col, pt.row);
                            }
                        }
                        state.lastPaintedCol = targetCol;
                        state.lastPaintedRow = targetRow;
                    }
                    scheduleMapRedraw(true);
                }
            });
        });

        // Viewport Mouse Up
        root.addEventListener('mouseup', (e) => {
            if (state.isPanning) {
                state.isPanning = false;
                mapContainer.classList.remove('cursor-grabbing');
                scheduleMapRedraw();
            }

            if (state.walkDummy && state.walkDummy.isDragging) {
                if (root.TileWeaver.walkDummyPreview && typeof root.TileWeaver.walkDummyPreview.handlePointerUp === 'function') {
                    root.TileWeaver.walkDummyPreview.handlePointerUp(e);
                }
                scheduleMapRedraw();
            }

            if (state.objectDragState) {
                const ds = state.objectDragState;
                applyObjectDragStep(e);
                state.objectDragState = null;

                const changed = ds.obj && (
                    Boolean(ds.isAltClone) ||
                    ds.obj.x !== ds.origX ||
                    ds.obj.y !== ds.origY ||
                    (ds.origW !== undefined && ds.obj.width !== ds.origW) ||
                    (ds.origH !== undefined && ds.obj.height !== ds.origH)
                );

                if (changed) {
                    state.isDirty = true;
                    if (!ds.isNewShape) {
                        const hist = getHistoryApi();
                        if (typeof hist.pushHistoryState === 'function') {
                            hist.pushHistoryState(ds.preDragSnapshot || undefined);
                        }
                    }
                }

                if (root.TileWeaver.tileProperties && root.TileWeaver.tileProperties.renderTilePropertiesForm) {
                    root.TileWeaver.tileProperties.renderTilePropertiesForm();
                }
                scheduleMapRedraw();
            }

            if (state.isDrawing) {
                if (state.currentTool === 'line') {
                    const { col, row } = getGridCoordinates(mapCanvas, e);
                    const points = getLinePoints(state.shapeStartCol, state.shapeStartRow, col, row);
                    for (let i = 0; i < points.length; i++) {
                        applyTool(points[i].col, points[i].row);
                    }
                } else if (state.currentTool === 'rect') {
                    const { col, row } = getGridCoordinates(mapCanvas, e);
                    const minC = Math.min(state.shapeStartCol, col);
                    const maxC = Math.max(state.shapeStartCol, col);
                    const minR = Math.min(state.shapeStartRow, row);
                    const maxR = Math.max(state.shapeStartRow, row);
                    for (let r = minR; r <= maxR; r++) {
                        for (let c = minC; c <= maxC; c++) {
                            applyTool(c, r);
                        }
                    }
                }

                commitStrokeHistory(activeStrokeHistoryMode);
                activeStrokeHistoryMode = null;
                visitedSurfaceCells.clear();

                state.isDrawing = false;
                state.strokeLockedElevationZ = -1;
                state.strokeAxisLock = null;
                state.strokeAnchorCol = -1;
                state.strokeAnchorRow = -1;
                state.lastPaintedCol = -1;
                state.lastPaintedRow = -1;

                if (root.TileWeaver.terrainSwatches) {
                    if (typeof root.TileWeaver.terrainSwatches.setRibbonDrawingFade === 'function') {
                        root.TileWeaver.terrainSwatches.setRibbonDrawingFade(false);
                    }
                    if (strokeTouchedTerrain) {
                        if (typeof root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI === 'function') {
                            root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
                        }
                        if (typeof root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD === 'function') {
                            root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD();
                        }
                    }
                }
                strokeTouchedTerrain = false;
                scheduleMapRedraw();
            }
        });

        // Sidebar Resizer Drag & Drop Listener (RAF Throttled)
        const resizer = document.getElementById('sidebar-resizer');
        const sidebar = document.getElementById('sidebar-container');
        const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');

        if (resizer && sidebar) {
            let isResizing = false;
            let startX = 0;
            let startWidth = 0;
            let isResizePending = false;
            let lastClientX = 0;

            resizer.addEventListener('mousedown', (e) => {
                isResizing = true;
                startX = e.clientX;
                startWidth = sidebar.getBoundingClientRect().width;
                resizer.classList.add('is-resizing');
                if (document.body && document.body.style) {
                    document.body.style.cursor = 'col-resize';
                    document.body.style.userSelect = 'none';
                }
            });

            root.addEventListener('mousemove', (e) => {
                if (!isResizing) return;
                lastClientX = e.clientX;
                if (!isResizePending) {
                    isResizePending = true;
                    requestAnimationFrame(() => {
                        isResizePending = false;
                        if (!isResizing) return;
                        const newWidth = Math.min(540, Math.max(300, startWidth + (lastClientX - startX)));
                        sidebar.style.width = `${newWidth}px`;
                        scheduleMapRedraw();
                    });
                }
            });

            root.addEventListener('mouseup', () => {
                if (isResizing) {
                    isResizing = false;
                    isResizePending = false;
                    resizer.classList.remove('is-resizing');
                    if (document.body && document.body.style) {
                        document.body.style.cursor = '';
                        document.body.style.userSelect = '';
                    }
                }
            });
        }

        if (btnToggleSidebar && sidebar) {
            btnToggleSidebar.addEventListener('click', () => {
                sidebar.classList.toggle('sidebar-collapsed');
                scheduleMapRedraw();
            });
        }

        mapCanvas.addEventListener('contextmenu', e => e.preventDefault());
    }

    root.TileWeaver.viewport = {
        floodFill,
        pickTile,
        applyTool,
        applyTerrainVertex,
        applyTerrainVerticesStroke,
        applyCliffSculptPoints,
        executeTerrainFloodFill,
        getObjectVisualBounds,
        resolveObjectAlignmentMeta,
        toggleObjectSnapToGrid,
        setObjectSnapStepMode,
        syncObjectSnapHudUI,
        onSnapModifierChanged,
        syncRegionHudBadge,
        updateContextualHUD,
        setZoomLevel,
        setZoomLevelAtPoint,
        resetZoom,
        updateZoomUI,
        initViewportUI
    };
})();

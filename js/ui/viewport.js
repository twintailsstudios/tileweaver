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
     * Computes exact visual bounding box `{ x, y, w, h }` of a map object,
     * honoring GID alignment (`bottom-left`, `bottom-center`, `top-left`, etc.) and collection anchor offsets.
     */
    function getObjectVisualBounds(obj) {
        const tileSize = state.TILE_SIZE || 32;
        const objW = obj.width || tileSize;
        const objH = obj.height || tileSize;
        const isGid = Boolean(obj.gid && obj.gid > 0);
        if (!isGid) {
            return { x: obj.x || 0, y: obj.y || 0, w: objW, h: objH };
        }

        let matchedTs = obj.tilesetId && Array.isArray(state.tilesets)
            ? state.tilesets.find(t => t.id === obj.tilesetId)
            : null;
        if (!matchedTs && Array.isArray(state.tilesets)) {
            const cleanGid = (obj.gid >>> 0) & 0x1FFFFFFF;
            for (let i = state.tilesets.length - 1; i >= 0; i--) {
                if (cleanGid >= (state.tilesets[i].firstgid || 1)) {
                    matchedTs = state.tilesets[i];
                    break;
                }
            }
        }

        let imgAnchor = '';
        let anchorOffX = 0;
        let anchorOffY = 0;
        if (matchedTs && matchedTs.isCollection && Array.isArray(matchedTs.images)) {
            const imgObj = (obj.imageId ? matchedTs.images.find(im => im.id === obj.imageId) : null) ||
                           (obj.localTileId !== undefined ? matchedTs.images.find(im => im.tileId === obj.localTileId) : null);
            if (imgObj) {
                imgAnchor = imgObj.anchor || '';
                anchorOffX = imgObj.anchorOffsetX || 0;
                anchorOffY = imgObj.anchorOffsetY || 0;
            }
        }

        const effectiveAlign = obj.alignment || (matchedTs && matchedTs.objectalignment) || imgAnchor || 'bottomleft';
        const computeAlignedOrigin = root.TileWeaver.rendering && root.TileWeaver.rendering.computeAlignedOrigin;
        if (typeof computeAlignedOrigin === 'function') {
            const aligned = computeAlignedOrigin(obj.x || 0, obj.y || 0, objW, objH, effectiveAlign);
            return { x: aligned.x + anchorOffX, y: aligned.y + anchorOffY, w: objW, h: objH };
        }
        return { x: obj.x || 0, y: (obj.y || 0) - objH, w: objW, h: objH };
    }

    /**
     * Zero-allocation pointer-indexed FIFO Breadth-First Search (BFS) Flood Fill Algorithm.
     */
    function floodFill(layerIndex, startCol, startRow, targetTile, fillTile) {
        const layer = state.mapLayers[layerIndex];
        if (!layer || layer.locked || layer.visible === false || !layer.data) return;
        if (startRow < 0 || startRow >= state.mapHeight || startCol < 0 || startCol >= state.mapWidth) return;
        if (!layer.data[startRow]) return;

        const isSameTile = (t1, t2) => {
            if (!t1 && !t2) return true;
            if (!t1 || !t2) return false;
            return t1.tx === t2.tx &&
                   t1.ty === t2.ty &&
                   t1.tilesetId === t2.tilesetId &&
                   Boolean(t1.flipH) === Boolean(t2.flipH) &&
                   Boolean(t1.flipV) === Boolean(t2.flipV) &&
                   (t1.rotation || 0) === (t2.rotation || 0);
        };

        const target = layer.data[startRow][startCol];
        if (isSameTile(target, fillTile)) return;

        const startKey = (startRow << 16) | startCol;
        const queue = [startKey];
        const visited = new Set();
        visited.add(startKey);

        const cliffElev = root.TileWeaver.cliffElevation;
        const hasElev = Boolean(cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices));
        let head = 0;
        let mutated = false;
        while (head < queue.length) {
            const key = queue[head++];
            const col = key & 0xFFFF;
            const row = (key >>> 16) & 0xFFFF;

            if (row >= 0 && row < state.mapHeight && col >= 0 && col < state.mapWidth && layer.data[row]) {
                recordCellBeforeWrite(layerIndex, col, row, layer.data[row][col]);
                const nextCell = fillTile ? { ...fillTile } : null;
                if (nextCell && hasElev) {
                    const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, col, row, nextCell);
                    if (cliffOvs && cliffOvs.length > 0) nextCell.overlays = cliffOvs;
                }
                layer.data[row][col] = nextCell;
                mutated = true;

                const nRight = col + 1;
                if (nRight < state.mapWidth) {
                    const nKey = (row << 16) | nRight;
                    if (!visited.has(nKey) && isSameTile(layer.data[row][nRight], target)) {
                        visited.add(nKey);
                        queue.push(nKey);
                    }
                }
                const nLeft = col - 1;
                if (nLeft >= 0) {
                    const nKey = (row << 16) | nLeft;
                    if (!visited.has(nKey) && isSameTile(layer.data[row][nLeft], target)) {
                        visited.add(nKey);
                        queue.push(nKey);
                    }
                }
                const nDown = row + 1;
                if (nDown < state.mapHeight && layer.data[nDown]) {
                    const nKey = (nDown << 16) | col;
                    if (!visited.has(nKey) && isSameTile(layer.data[nDown][col], target)) {
                        visited.add(nKey);
                        queue.push(nKey);
                    }
                }
                const nUp = row - 1;
                if (nUp >= 0 && layer.data[nUp]) {
                    const nKey = (nUp << 16) | col;
                    if (!visited.has(nKey) && isSameTile(layer.data[nUp][col], target)) {
                        visited.add(nKey);
                        queue.push(nKey);
                    }
                }
            }
        }

        if (mutated) {
            state.isDirty = true;
            invalidateLayerChunks(layerIndex);
        }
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
                            if (matchedTs.isCollection && clickedObj.imageId) {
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
                                    const imgObj = matchedTs.images.find(img => img.tileId === localId) ||
                                                   matchedTs.images.find(img => img.id === localId) ||
                                                   matchedTs.images[localId] ||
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

            // 3. Standard Grid or Collection Tile Cell
            if (tile) {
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
        const ts = state.tilesets[state.activeTilesetIndex];
        if (ts && ts.isCollection && ['paint', 'bucket', 'line', 'rect'].includes(state.currentTool)) {
            if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool) {
                root.TileWeaver.tools.selectTool('objectPlace');
            }
            showMessage("Object items cannot be painted on Tile layers. Switched to 'Place Object' tool.", 'warning');
            return;
        }

        if (state.currentTool === 'erase') {
            recordCellBeforeWrite(layerIdx, col, row, layer.data[row][col]);
            const cliffElev = root.TileWeaver.cliffElevation;
            const cliffOvs = (cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices))
                ? cliffElev.resolveCliffOverlaysForCell(layer, col, row, null)
                : [];
            layer.data[row][col] = cliffOvs.length > 0 ? {
                tx: -1,
                ty: -1,
                isOverlayOnly: true,
                tilesetId: cliffOvs[0].tilesetId,
                autotileId: cliffOvs[0].autotileId,
                overlays: cliffOvs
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
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, 2);
        } else if (state.currentTool === 'paint' || state.currentTool === 'line' || state.currentTool === 'rect') {
            if (!ts) {
                if (state.isDrawing && state.lastPaintedCol === col && state.lastPaintedRow === row) {
                    showMessage("No tileset loaded — upload a PNG or click 'Load Starter RPG Demo' to start painting.", 'info');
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
                        const cliffElev = root.TileWeaver.cliffElevation;
                        if (cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices)) {
                            const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, targetC, targetR, newCell);
                            if (cliffOvs && cliffOvs.length > 0) {
                                newCell.overlays = cliffOvs;
                            }
                        }
                        layer.data[targetR][targetC] = newCell;
                    }
                }
            }
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, Math.max(2, outW, outH));
        } else if (state.currentTool === 'autotile') {
            if (!state.activeAutotileId) {
                showMessage('No autotile selected. Open the Autotile Wizard or select a ruleset in the HUD.', 'error');
                return;
            }
            const at = state.autotiles.find(a => a.id === state.activeAutotileId);
            if (!at) return;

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
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, 2);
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
            const cliffElev = root.TileWeaver.cliffElevation;
            if (cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices)) {
                const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, col, row, animCell);
                if (cliffOvs && cliffOvs.length > 0) animCell.overlays = cliffOvs;
            }
            layer.data[row][col] = animCell;
            state.isDirty = true;
            invalidateLayerChunks(layerIdx, col, row, 1);
            if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.startAnimationLoop === 'function') {
                root.TileWeaver.rendering.startAnimationLoop();
            }
        } else if (state.currentTool === 'passability') {
            if (!state.passabilityGrid || !state.passabilityGrid[row]) return;
            const prev = state.passabilityGrid[row][col] || 0;
            recordPassabilityBeforeWrite(col, row, prev);
            state.passabilityGrid[row][col] = (prev + 1) % 4;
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
        for (let r = minR; r <= maxR; r++) {
            const rowData = layer.data && layer.data[r];
            if (!rowData) continue;
            for (let c = minC; c <= maxC; c++) {
                const prevCell = rowData[c];
                if (prevCell && !prevCell.autotileId && !prevCell.isDualGridComposite && !prevCell.isOverlayOnly) {
                    if (preserveStaticOutsideFn && preserveStaticOutsideFn(c, r)) {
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
        const padX = hasCliffs ? 3 : 1;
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
        invalidateLayerChunks(targetLayerIndex, centerCol, centerRow, R + 6);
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
        const padX = hasCliffs ? 3 : 1;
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

        const res = cliffElev.applyElevationSculptStroke(targetLayerIndex, points, {
            isStrokeStart,
            isAltInvert: Boolean(eventAltKey || state.isAltPressed)
        });
        if (!res || res.minC > res.maxC) return;

        const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
        const tsId = anyCliffAT.tilesetId || (activeTs ? activeTs.id : '');
        const groundAT = (state.autotiles || []).find(a => a && !a.isCliff && !a.isWall);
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

    /** Updates visibility of Viewport Contextual HUD panels based on active tool */
    function updateContextualHUD(toolName) {
        if (typeof document === 'undefined') return;
        const hud = document.getElementById('contextual-viewport-hud');
        if (!hud) return;

        const stampPanel = document.getElementById('hud-stamp-panel');
        const autotilePanel = document.getElementById('hud-autotile-panel');
        const animPanel = document.getElementById('hud-anim-panel');
        const terrainPanel = document.getElementById('hud-terrain-panel');
        const cliffPanel = document.getElementById('hud-cliff-panel');
        const passabilityPanel = document.getElementById('hud-passability-panel');
        const regionPanel = document.getElementById('hud-region-panel');

        [stampPanel, autotilePanel, animPanel, terrainPanel, cliffPanel, passabilityPanel, regionPanel].forEach(p => {
            if (p) p.classList.add('hidden');
        });

        let hasVisiblePanel = false;
        if (toolName === 'paint' || toolName === 'line' || toolName === 'rect' || toolName === 'bucket') {
            if (stampPanel) { stampPanel.classList.remove('hidden'); hasVisiblePanel = true; }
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
        } else if (toolName === 'objectPlace') {
            if (stampPanel) { stampPanel.classList.remove('hidden'); hasVisiblePanel = true; }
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

        // Helper: Hit-test objects on active or visible object layers
        function findObjectAtPixel(pixelX, pixelY) {
            const layersToSearch = [];
            const activeLayer = state.mapLayers[state.activeLayerIndex];
            if (activeLayer && activeLayer.type === 'objectgroup' && activeLayer.visible !== false) {
                layersToSearch.push(activeLayer);
            }
            state.mapLayers.forEach(l => {
                if (l.type === 'objectgroup' && l !== activeLayer && l.visible !== false) {
                    layersToSearch.push(l);
                }
            });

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
            const coords = (root.TileWeaver.rendering.getCanvasPixelCoordinates)
                ? root.TileWeaver.rendering.getCanvasPixelCoordinates(mapCanvas, e)
                : getGridCoordinates(mapCanvas, e);
            const pixelX = coords.x !== undefined ? coords.x : (coords.col * state.TILE_SIZE);
            const pixelY = coords.y !== undefined ? coords.y : (coords.row * state.TILE_SIZE);
            const ds = state.objectDragState;
            const dx = pixelX - ds.startX;
            const dy = pixelY - ds.startY;
            const isSnap = state.isShiftPressed;

            if (ds.mode === 'translate') {
                let newX = ds.origX + dx;
                let newY = ds.origY + dy;
                if (isSnap) {
                    newX = Math.round(newX / state.TILE_SIZE) * state.TILE_SIZE;
                    newY = Math.round(newY / state.TILE_SIZE) * state.TILE_SIZE;
                } else {
                    newX = Math.round(newX);
                    newY = Math.round(newY);
                }
                ds.obj.x = newX;
                ds.obj.y = newY;
            } else if (ds.mode === 'resize') {
                const handle = ds.handle;
                let newX = ds.origX;
                let newY = ds.origY;
                let newW = ds.origW;
                let newH = ds.origH;

                if (handle.includes('r')) newW = Math.max(8, ds.origW + dx);
                if (handle.includes('l')) {
                    const potentialW = ds.origW - dx;
                    if (potentialW >= 8) {
                        newX = ds.origX + dx;
                        newW = potentialW;
                    }
                }
                if (handle.includes('b')) newH = Math.max(8, ds.origH + dy);
                if (handle.includes('t')) {
                    const potentialH = ds.origH - dy;
                    if (potentialH >= 8) {
                        newY = ds.origY + dy;
                        newH = potentialH;
                    }
                }

                if (isSnap) {
                    newX = Math.round(newX / state.TILE_SIZE) * state.TILE_SIZE;
                    newY = Math.round(newY / state.TILE_SIZE) * state.TILE_SIZE;
                    newW = Math.max(state.TILE_SIZE, Math.round(newW / state.TILE_SIZE) * state.TILE_SIZE);
                    newH = Math.max(state.TILE_SIZE, Math.round(newH / state.TILE_SIZE) * state.TILE_SIZE);
                } else {
                    newX = Math.round(newX);
                    newY = Math.round(newY);
                    newW = Math.round(newW);
                    newH = Math.round(newH);
                }

                ds.obj.x = newX;
                ds.obj.y = newY;
                ds.obj.width = newW;
                ds.obj.height = newH;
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

            // Object Layer & Object Tool Interactions
            if ((activeLayer && activeLayer.type === 'objectgroup') || state.currentTool.startsWith('object') || state.currentTool.startsWith('shape')) {
                const hist = getHistoryApi();
                if (state.selectedObjectId) {
                    const selRef = root.TileWeaver.objectInspector ? root.TileWeaver.objectInspector.getSelectedObjectRef() : null;
                    if (selRef && selRef.obj && (!selRef.layer || !selRef.layer.locked)) {
                        const hitHandle = findResizeHandleAt(selRef.obj, pixelX, pixelY);
                        if (hitHandle) {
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
                                preDragSnapshot: typeof hist.captureStateSnapshot === 'function' ? hist.captureStateSnapshot() : null
                            };
                            return;
                        }
                    }
                }

                const hitObjRef = findObjectAtPixel(pixelX, pixelY);
                if (hitObjRef) {
                    state.selectedObjectId = hitObjRef.obj.id;
                    state.inspectorTargetMode = 'object';
                    const hitLayerIdx = state.mapLayers.findIndex(l => l === hitObjRef.layer);
                    if (hitLayerIdx >= 0) state.activeLayerIndex = hitLayerIdx;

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
                            obj: hitObjRef.obj,
                            startX: pixelX,
                            startY: pixelY,
                            origX: hitObjRef.obj.x,
                            origY: hitObjRef.obj.y,
                            preDragSnapshot: typeof hist.captureStateSnapshot === 'function' ? hist.captureStateSnapshot() : null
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

                        const metaKeys = new Set(['imageId', 'name', 'anchor', '__imageData', 'filename', 'imagePath']);

                        if (ts.isCollection && ts.images && ts.images.length > 0) {
                            imgObj = ts.images.find(img => img.id === ts.activeImageId) || ts.images[0];
                            if (imgObj) {
                                tileW = imgObj.width || state.TILE_SIZE;
                                tileH = imgObj.height || state.TILE_SIZE;
                                gidVal = (ts.firstgid || 1) + (imgObj.tileId !== undefined ? imgObj.tileId : 0);
                                objName = imgObj.name || `${ts.name} Object`;
                                alignment = imgObj.anchor || ts.objectalignment || undefined;

                                const sourceProps = imgObj.tileProperties || (ts.tileProperties ? ts.tileProperties[imgObj.id] : null) || {};
                                if (sourceProps.custom && typeof sourceProps.custom === 'object') {
                                    Object.entries(sourceProps.custom).forEach(([k, v]) => {
                                        if (!metaKeys.has(k)) inheritedCustom[k] = v;
                                    });
                                }
                                Object.entries(sourceProps).forEach(([k, v]) => {
                                    if (k !== 'custom' && !metaKeys.has(k) && typeof v !== 'object') {
                                        inheritedCustom[k] = v;
                                    }
                                });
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
                                Object.assign(inheritedCustom, sourceProps.custom);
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

                            root.TileWeaver.objectInspector.createObjectOnActiveLayer({
                                name: objName,
                                type: objType,
                                x: pixelX,
                                y: pixelY,
                                width: tileW,
                                height: tileH,
                                gid: gidVal,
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
                    const newObj = root.TileWeaver.objectInspector.createObjectOnActiveLayer({
                        name: state.currentTool === 'shapeText' ? 'Text Label' : 'New Shape',
                        x: pixelX,
                        y: pixelY,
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
                            origX: pixelX,
                            origY: pixelY,
                            origW: state.TILE_SIZE,
                            origH: state.TILE_SIZE,
                            isNewShape: true
                        };
                    }
                    return;
                } else if (state.currentTool === 'shapePoint') {
                    root.TileWeaver.objectInspector.createObjectOnActiveLayer({
                        name: 'WayPoint',
                        x: pixelX,
                        y: pixelY,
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

            // Guard locked or hidden tile layers before beginning history stroke
            if (!activeLayer || activeLayer.locked || activeLayer.visible === false) {
                showMessage('Active layer is locked or hidden.', 'warning');
                return;
            }

            if (state.currentTool === 'bucket') {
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
                const isObjectContext = (activeLayer && activeLayer.type === 'objectgroup') || state.currentTool.startsWith('object') || state.currentTool.startsWith('shape');

                const pixelChanged = (pixelX !== state.hoverPixelX || pixelY !== state.hoverPixelY);
                const cellChanged = (targetCol !== state.hoverCol || targetRow !== state.hoverRow);

                state.hoverPixelX = pixelX;
                state.hoverPixelY = pixelY;

                if (state.selectedObjectId) {
                    const selRef = root.TileWeaver.objectInspector ? root.TileWeaver.objectInspector.getSelectedObjectRef() : null;
                    if (selRef && selRef.obj) {
                        const hHit = findResizeHandleAt(selRef.obj, pixelX, pixelY);
                        state.hoveredResizeHandle = hHit ? hHit.id : null;
                        mapCanvas.style.cursor = hHit ? hHit.cursor : '';
                    }
                } else if (mapCanvas.style.cursor) {
                    mapCanvas.style.cursor = '';
                }

                if (state.isDrawing && (state.currentTool === 'terrain' || state.currentTool === 'cliff')) {
                    if (cellChanged || (state.lastPaintedCol !== targetCol || state.lastPaintedRow !== targetRow)) {
                        const fromC = (state.lastPaintedCol !== -1) ? state.lastPaintedCol : targetCol;
                        const fromR = (state.lastPaintedRow !== -1) ? state.lastPaintedRow : targetRow;
                        const points = getLinePoints(fromC, fromR, targetCol, targetRow);

                        if (state.currentTool === 'cliff') {
                            applyCliffSculptPoints(points, false, Boolean(evt.altKey));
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

                    if (state.isDrawing && state.currentTool !== 'line' && state.currentTool !== 'rect' && state.currentTool !== 'bucket' && state.currentTool !== 'terrain' && state.currentTool !== 'cliff' && state.currentTool !== 'terrainBucket') {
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

            if (state.objectDragState) {
                const ds = state.objectDragState;
                applyObjectDragStep(e);
                state.objectDragState = null;

                const changed = ds.obj && (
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
        syncRegionHudBadge,
        updateContextualHUD,
        setZoomLevel,
        setZoomLevelAtPoint,
        resetZoom,
        updateZoomUI,
        initViewportUI
    };
})();

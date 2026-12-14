/**
 * @fileoverview TileWeaver - Transactional Snapshot & Stroke-Delta History Stack Manager
 * @subsystem Core State & Bootstrapper / Transactional History Stack
 * @archetype Hybrid-DeltaAndSnapshotHistoryManager
 * @tickBudget <= 0.05ms per stroke-delta commit; zero JSON.stringify heap inflation
 * --------------------------------------------------------------------------------------
 * Supports two lossless undo/redo entry kinds bounded by `MAX_HISTORY = 50`:
 * 1. `'delta'` transactions (`beginHistoryTransaction` -> `record*Delta` -> `commitHistoryTransaction`)
 *    storing only modified cells/vertices (`< 4 KB` per stroke even on `500x500` maps).
 * 2. `'snapshot'` entries (`pushHistoryState()`) storing structured in-memory clones of layers,
 *    tilesets (preserving live `HTMLImageElement` references + `tileProperties`), materials,
 *    autotiles, animatedTiles, passability, and region grids without double-`JSON.stringify` stalls.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getMaxHistory = () => (root.TileWeaver.constants && root.TileWeaver.constants.MAX_HISTORY) || 50;
    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;
    const notifyToast = (msg, type) => {
        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
            root.TileWeaver.toast.showMessage(msg, type);
        }
    };

    /** Stack of past history entries (`snapshot` or `delta`) */
    let historyStack = [];
    /** Stack of future history entries for Redo */
    let redoStack = [];
    /** Post-restore UI/canvas callback registered by `app.js` */
    let onRestoreCallback = null;
    /** Active coalesced stroke delta transaction */
    let activeTransaction = null;

    /**
     * Fast structural deep clone for plain metadata objects/arrays without touching DOM/Canvas nodes.
     */
    function clonePlainData(val) {
        if (val === null || typeof val !== 'object') return val;
        if (Array.isArray(val)) {
            const out = new Array(val.length);
            for (let i = 0; i < val.length; i++) out[i] = clonePlainData(val[i]);
            return out;
        }
        const out = {};
        const keys = Object.keys(val);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            out[k] = clonePlainData(val[k]);
        }
        return out;
    }

    function cloneCell(cell) {
        if (!cell) return null;
        const copy = { ...cell };
        if (Array.isArray(cell.overlays)) {
            copy.overlays = cell.overlays.map(ov => {
                if (!ov) return ov;
                const ovCopy = { ...ov };
                if (Array.isArray(ov.subQuads)) {
                    ovCopy.subQuads = ov.subQuads.map(q => (q ? { ...q } : q));
                }
                return ovCopy;
            });
        }
        return copy;
    }

    function cloneTilesetSnapshot(ts) {
        if (!ts) return null;
        const cloned = {
            id: ts.id,
            name: ts.name,
            filename: ts.filename,
            imagePath: ts.imagePath,
            assetId: ts.assetId || null,
            isMissing: !!ts.isMissing,
            image: ts.image || null, // Preserves live HTMLImageElement/Canvas reference!
            dataUrl: ts.dataUrl || '',
            margin: ts.margin || 0,
            spacing: ts.spacing || 0,
            tilewidth: ts.tilewidth,
            tileheight: ts.tileheight,
            imagewidth: ts.imagewidth,
            imageheight: ts.imageheight,
            columns: ts.columns,
            rawColumns: ts.rawColumns,
            tilecount: ts.tilecount,
            firstgid: ts.firstgid,
            isSubQuadrant16: !!ts.isSubQuadrant16,
            objectalignment: ts.objectalignment,
            fillmode: ts.fillmode,
            tilerendersize: ts.tilerendersize,
            grid: ts.grid ? clonePlainData(ts.grid) : undefined,
            tiles: ts.tiles ? clonePlainData(ts.tiles) : undefined,
            isCollection: !!ts.isCollection,
            activeImageId: ts.activeImageId || null,
            tileProperties: ts.tileProperties ? clonePlainData(ts.tileProperties) : {}
        };
        if (ts.isCollection && Array.isArray(ts.images)) {
            cloned.images = ts.images.map(img => ({
                ...img,
                image: img.image || null,
                tileProperties: img.tileProperties ? clonePlainData(img.tileProperties) : {}
            }));
        }
        return cloned;
    }

    /**
     * Registers a callback function to be called after undo/redo state restoration.
     * @param {Function} callback
     */
    function setHistoryRestoreCallback(callback) {
        onRestoreCallback = callback;
    }

    /**
     * Captures a compact in-memory snapshot of current project state (zero JSON stringification).
     */
    function captureStateSnapshot() {
        const state = getState();
        if (!state) return null;

        return {
            kind: 'snapshot',
            mapWidth: state.mapWidth,
            mapHeight: state.mapHeight,
            TILE_SIZE: state.TILE_SIZE,
            activeLayerIndex: state.activeLayerIndex,
            activeTilesetIndex: state.activeTilesetIndex,
            projectProfile: state.projectProfile || 'standard',
            dimInactiveLayers: !!state.dimInactiveLayers,
            cliffBrushHeight: state.cliffBrushHeight || 2,
            cliffEdgeMode: state.cliffEdgeMode || 'terrace',
            wallpaperBrushHeight: state.wallpaperBrushHeight || 2,
            wallpaperSeamMode: state.wallpaperSeamMode || 'trim',
            wallpaperWindowSunbeam: state.wallpaperWindowSunbeam !== false,
            nextlayerid: state.nextlayerid || 1,
            nextobjectid: state.nextobjectid || 1,
            tilesetIdCounter: state.tilesetIdCounter || 1,
            assetIdCounter: state.assetIdCounter || 1,
            layerIdCounter: state.layerIdCounter || 1,
            autotileCounter: state.autotileCounter || 1,
            animCounter: state.animCounter || 1,
            tilesets: Array.isArray(state.tilesets) ? state.tilesets.map(cloneTilesetSnapshot) : undefined,
            materials: Array.isArray(state.materials) ? clonePlainData(state.materials) : undefined,
            autotiles: Array.isArray(state.autotiles) ? clonePlainData(state.autotiles) : undefined,
            animatedTiles: Array.isArray(state.animatedTiles) ? clonePlainData(state.animatedTiles) : undefined,
            layers: (state.mapLayers || []).map(l => {
                const compactData = [];
                if (l.data) {
                    for (let r = 0; r < state.mapHeight; r++) {
                        const row = l.data[r];
                        if (!row) continue;
                        for (let c = 0; c < state.mapWidth; c++) {
                            const cell = row[c];
                            if (cell) {
                                compactData.push({ r, c, cell: cloneCell(cell) });
                            }
                        }
                    }
                }
                const compactVertices = [];
                if (l.terrainVertices) {
                    for (let r = 0; r <= state.mapHeight; r++) {
                        const vRow = l.terrainVertices[r];
                        if (!vRow) continue;
                        for (let c = 0; c <= state.mapWidth; c++) {
                            const v = vRow[c];
                            if (v) compactVertices.push({ r, c, v });
                        }
                    }
                }
                const compactElevationVertices = [];
                if (l.elevationVertices) {
                    for (let r = 0; r <= state.mapHeight; r++) {
                        const eRow = l.elevationVertices[r];
                        if (!eRow) continue;
                        for (let c = 0; c <= state.mapWidth; c++) {
                            const v = eRow[c];
                            if (v) compactElevationVertices.push({ r, c, v });
                        }
                    }
                }
                const cliffTransitions = Array.isArray(l.cliffTransitions) ? clonePlainData(l.cliffTransitions) : [];
                const wallpapers = Array.isArray(l.wallpapers) ? clonePlainData(l.wallpapers) : [];
                const wallPortals = Array.isArray(l.wallPortals) ? clonePlainData(l.wallPortals) : [];
                const objects = Array.isArray(l.objects) ? clonePlainData(l.objects) : [];
                return {
                    id: l.id,
                    name: l.name,
                    type: l.type || (objects.length > 0 ? 'objectgroup' : 'tilelayer'),
                    draworder: l.draworder || 'topdown',
                    visible: l.visible !== undefined ? l.visible : true,
                    locked: l.locked !== undefined ? l.locked : false,
                    opacity: l.opacity !== undefined ? l.opacity : 1.0,
                    isDualGrid: !!l.isDualGrid,
                    mode: l.mode,
                    offsetx: l.offsetx,
                    offsety: l.offsety,
                    parallaxx: l.parallaxx,
                    parallaxy: l.parallaxy,
                    tintcolor: l.tintcolor,
                    class: l.class,
                    properties: l.properties ? clonePlainData(l.properties) : undefined,
                    compactData,
                    compactVertices,
                    compactElevationVertices,
                    cliffTransitions,
                    wallpapers,
                    wallPortals,
                    objects
                };
            }),
            compactPassability: (() => {
                const arr = [];
                if (state.passabilityGrid) {
                    for (let r = 0; r < state.mapHeight; r++) {
                        const row = state.passabilityGrid[r];
                        if (!row) continue;
                        for (let c = 0; c < state.mapWidth; c++) {
                            const v = row[c];
                            if (v) arr.push({ r, c, v });
                        }
                    }
                }
                return arr;
            })(),
            compactRegion: (() => {
                const arr = [];
                if (state.regionGrid) {
                    for (let r = 0; r < state.mapHeight; r++) {
                        const row = state.regionGrid[r];
                        if (!row) continue;
                        for (let c = 0; c < state.mapWidth; c++) {
                            const v = row[c];
                            if (v) arr.push({ r, c, v });
                        }
                    }
                }
                return arr;
            })()
        };
    }

    /**
     * Pushes a pre-mutation state snapshot onto `historyStack` and clears `redoStack`.
     * @param {Object} [explicitSnapshot] - Optional pre-captured snapshot object.
     */
    function pushHistoryState(explicitSnapshot) {
        const state = getState();
        const snapshot = (explicitSnapshot && typeof explicitSnapshot === 'object' && explicitSnapshot.kind === 'snapshot')
            ? explicitSnapshot
            : captureStateSnapshot();
        if (!snapshot) return;

        historyStack.push(snapshot);
        const maxHist = getMaxHistory();
        if (historyStack.length > maxHist) historyStack.shift();
        redoStack = [];
        if (state) state.isDirty = true;
        updateHistoryButtons();
    }

    // -------------------------------------------------------------------------
    // Stroke-Delta Transaction API (O(modified cells) memory for brush strokes)
    // -------------------------------------------------------------------------

    /**
     * Resolves a layer reference whether callers pass a numeric layer index (including `0`!)
     * or a direct layer object reference.
     * WHY: Fixes live Layer-0 undo bug where `!0 === true` previously dropped Base Layer stroke deltas.
     * @param {Object|number} layerOrIdx
     * @returns {Object|null}
     */
    function resolveHistoryLayer(layerOrIdx) {
        if (layerOrIdx && typeof layerOrIdx === 'object') return layerOrIdx;
        const st = getState();
        if (typeof layerOrIdx === 'number' && st && Array.isArray(st.mapLayers)) {
            return st.mapLayers[layerOrIdx] || null;
        }
        return null;
    }

    function beginHistoryTransaction(label = 'stroke') {
        activeTransaction = {
            kind: 'delta',
            label,
            cells: new Map(),             // key: `${layerId}:${r}:${c}` -> { layerId, r, c, prev, next }
            vertices: new Map(),          // key: `${layerId}:${r}:${c}` -> { layerId, r, c, prev, next }
            elevationVertices: new Map(), // key: `${layerId}:${r}:${c}` -> { layerId, r, c, prev, next }
            cliffTransitions: new Map(),  // key: `${layerId}` -> { layerId, prev, next }
            wallpapers: new Map(),        // key: `${layerId}` -> { layerId, prev, next }
            wallPortals: new Map(),       // key: `${layerId}` -> { layerId, prev, next }
            passability: new Map(),       // key: `${r}:${c}` -> { r, c, prev, next }
            region: new Map(),            // key: `${r}:${c}` -> { r, c, prev, next }
            layerFlags: new Map()         // key: `${layerId}` -> { layerId, prevDual, nextDual }
        };
        return activeTransaction;
    }

    /**
     * Records a cell mutation inside the active stroke transaction.
     * Parameter order `(layerOrIdx, col, row, prevCell, nextCell)` matches `viewport.js` `(col, row)`
     * conventions; if `nextCell` is omitted (`undefined`), `commitHistoryTransaction()` snapshots
     * the final post-stroke `layer.data[row][col]` automatically!
     */
    function recordCellDelta(layerOrIdx, col, row, prevCell, nextCell) {
        const layer = resolveHistoryLayer(layerOrIdx);
        if (!activeTransaction || !layer) return;
        const key = `${layer.id}:${row}:${col}`;
        const existing = activeTransaction.cells.get(key);
        if (existing) {
            if (nextCell !== undefined) existing.next = cloneCell(nextCell);
        } else {
            activeTransaction.cells.set(key, {
                layerId: layer.id,
                r: row,
                c: col,
                prev: cloneCell(prevCell),
                next: nextCell !== undefined ? cloneCell(nextCell) : undefined
            });
        }
    }

    /**
     * Records a Dual-Grid `terrainVertices[vy][vx]` mutation inside the active stroke transaction.
     */
    function recordVertexDelta(layerOrIdx, vx, vy, prevVal, nextVal) {
        const layer = resolveHistoryLayer(layerOrIdx);
        if (!activeTransaction || !layer) return;
        if (nextVal !== undefined && prevVal === nextVal) return;
        const key = `${layer.id}:${vy}:${vx}`;
        const existing = activeTransaction.vertices.get(key);
        if (existing) {
            if (nextVal !== undefined) existing.next = nextVal;
        } else {
            activeTransaction.vertices.set(key, {
                layerId: layer.id,
                r: vy,
                c: vx,
                prev: prevVal,
                next: nextVal
            });
        }
        if (!activeTransaction.layerFlags.has(layer.id)) {
            activeTransaction.layerFlags.set(layer.id, {
                layerId: layer.id,
                prevDual: !!layer.isDualGrid,
                nextDual: true
            });
        }
    }

    /**
     * Records a 2.5D Cliff `elevationVertices[vy][vx]` mutation inside the active stroke transaction.
     */
    function recordElevationDelta(layerOrIdx, vx, vy, prevVal, nextVal) {
        const layer = resolveHistoryLayer(layerOrIdx);
        if (!activeTransaction || !layer) return;
        if (nextVal !== undefined && prevVal === nextVal) return;
        const key = `${layer.id}:${vy}:${vx}`;
        const existing = activeTransaction.elevationVertices.get(key);
        if (existing) {
            if (nextVal !== undefined) existing.next = nextVal;
        } else {
            activeTransaction.elevationVertices.set(key, {
                layerId: layer.id,
                r: vy,
                c: vx,
                prev: prevVal,
                next: nextVal
            });
        }
        if (!activeTransaction.layerFlags.has(layer.id)) {
            activeTransaction.layerFlags.set(layer.id, {
                layerId: layer.id,
                prevDual: !!layer.isDualGrid,
                nextDual: !!layer.isDualGrid
            });
        }
    }

    /**
     * Records a `layer.cliffTransitions` array mutation inside the active stroke transaction.
     */
    function recordCliffTransitionsDelta(layerOrIdx, prevList, nextList) {
        const layer = resolveHistoryLayer(layerOrIdx);
        if (!activeTransaction || !layer) return;
        const existing = activeTransaction.cliffTransitions.get(layer.id);
        if (existing) {
            if (nextList !== undefined) existing.next = clonePlainData(nextList);
        } else {
            activeTransaction.cliffTransitions.set(layer.id, {
                layerId: layer.id,
                prev: clonePlainData(Array.isArray(prevList) ? prevList : (layer.cliffTransitions || [])),
                next: nextList !== undefined ? clonePlainData(nextList) : undefined
            });
        }
    }

    /**
     * Records a `layer.wallpapers` anchor list mutation inside the active stroke transaction.
     */
    function recordWallpapersDelta(layerOrIdx, prevList, nextList) {
        const layer = resolveHistoryLayer(layerOrIdx);
        if (!activeTransaction || !layer) return;
        const existing = activeTransaction.wallpapers.get(layer.id);
        if (existing) {
            if (nextList !== undefined) existing.next = clonePlainData(nextList);
        } else {
            activeTransaction.wallpapers.set(layer.id, {
                layerId: layer.id,
                prev: clonePlainData(Array.isArray(prevList) ? prevList : (layer.wallpapers || [])),
                next: nextList !== undefined ? clonePlainData(nextList) : undefined
            });
        }
    }

    /**
     * Records a `layer.wallPortals` array mutation inside the active stroke transaction.
     */
    function recordWallPortalsDelta(layerOrIdx, prevList, nextList) {
        const layer = resolveHistoryLayer(layerOrIdx);
        if (!activeTransaction || !layer) return;
        const existing = activeTransaction.wallPortals.get(layer.id);
        if (existing) {
            if (nextList !== undefined) existing.next = clonePlainData(nextList);
        } else {
            activeTransaction.wallPortals.set(layer.id, {
                layerId: layer.id,
                prev: clonePlainData(Array.isArray(prevList) ? prevList : (layer.wallPortals || [])),
                next: nextList !== undefined ? clonePlainData(nextList) : undefined
            });
        }
    }

    function recordPassabilityDelta(col, row, prevVal, nextVal) {
        if (!activeTransaction) return;
        if (nextVal !== undefined && prevVal === nextVal) return;
        const key = `${row}:${col}`;
        const existing = activeTransaction.passability.get(key);
        if (existing) {
            if (nextVal !== undefined) existing.next = nextVal;
        } else {
            activeTransaction.passability.set(key, { r: row, c: col, prev: prevVal, next: nextVal });
        }
    }

    function recordRegionDelta(col, row, prevVal, nextVal) {
        if (!activeTransaction) return;
        if (nextVal !== undefined && prevVal === nextVal) return;
        const key = `${row}:${col}`;
        const existing = activeTransaction.region.get(key);
        if (existing) {
            if (nextVal !== undefined) existing.next = nextVal;
        } else {
            activeTransaction.region.set(key, { r: row, c: col, prev: prevVal, next: nextVal });
        }
    }

    function commitHistoryTransaction() {
        if (!activeTransaction) return false;
        const tx = activeTransaction;
        activeTransaction = null;

        const state = getState();
        const layerById = new Map();
        if (state && Array.isArray(state.mapLayers)) {
            for (let i = 0; i < state.mapLayers.length; i++) {
                const l = state.mapLayers[i];
                if (l && l.id) layerById.set(l.id, l);
            }
        }

        // Populate any `next === undefined` delta values directly from live post-stroke arrays!
        const finalCells = [];
        tx.cells.forEach(cd => {
            if (cd.next === undefined) {
                const l = layerById.get(cd.layerId);
                const liveCell = (l && l.data && l.data[cd.r]) ? l.data[cd.r][cd.c] : null;
                cd.next = cloneCell(liveCell);
            }
            finalCells.push(cd);
        });

        const finalVertices = [];
        tx.vertices.forEach(vd => {
            if (vd.next === undefined) {
                const l = layerById.get(vd.layerId);
                vd.next = (l && l.terrainVertices && l.terrainVertices[vd.r]) ? (l.terrainVertices[vd.r][vd.c] || 0) : 0;
            }
            if (vd.prev !== vd.next) finalVertices.push(vd);
        });

        const finalElevVertices = [];
        tx.elevationVertices.forEach(ed => {
            if (ed.next === undefined) {
                const l = layerById.get(ed.layerId);
                ed.next = (l && l.elevationVertices && l.elevationVertices[ed.r]) ? (l.elevationVertices[ed.r][ed.c] || 0) : 0;
            }
            if (ed.prev !== ed.next) finalElevVertices.push(ed);
        });

        const finalCliffTransitions = [];
        tx.cliffTransitions.forEach(td => {
            if (td.next === undefined) {
                const l = layerById.get(td.layerId);
                td.next = clonePlainData((l && Array.isArray(l.cliffTransitions)) ? l.cliffTransitions : []);
            }
            if (JSON.stringify(td.prev) !== JSON.stringify(td.next)) {
                finalCliffTransitions.push(td);
            }
        });

        const finalWallpapers = [];
        tx.wallpapers.forEach(wd => {
            if (wd.next === undefined) {
                const l = layerById.get(wd.layerId);
                wd.next = clonePlainData((l && Array.isArray(l.wallpapers)) ? l.wallpapers : []);
            }
            if (JSON.stringify(wd.prev) !== JSON.stringify(wd.next)) {
                finalWallpapers.push(wd);
            }
        });

        const finalWallPortals = [];
        tx.wallPortals.forEach(pd => {
            if (pd.next === undefined) {
                const l = layerById.get(pd.layerId);
                pd.next = clonePlainData((l && Array.isArray(l.wallPortals)) ? l.wallPortals : []);
            }
            if (JSON.stringify(pd.prev) !== JSON.stringify(pd.next)) {
                finalWallPortals.push(pd);
            }
        });

        const finalPassability = [];
        tx.passability.forEach(pd => {
            if (pd.next === undefined) {
                pd.next = (state && state.passabilityGrid && state.passabilityGrid[pd.r]) ? (state.passabilityGrid[pd.r][pd.c] || 0) : 0;
            }
            if (pd.prev !== pd.next) finalPassability.push(pd);
        });

        const finalRegion = [];
        tx.region.forEach(rd => {
            if (rd.next === undefined) {
                rd.next = (state && state.regionGrid && state.regionGrid[rd.r]) ? (state.regionGrid[rd.r][rd.c] || 0) : 0;
            }
            if (rd.prev !== rd.next) finalRegion.push(rd);
        });

        const hasChanges = finalCells.length > 0 || finalVertices.length > 0 || finalElevVertices.length > 0 || finalCliffTransitions.length > 0 || finalWallpapers.length > 0 || finalWallPortals.length > 0 || finalPassability.length > 0 || finalRegion.length > 0;
        if (!hasChanges) return false;

        const entry = {
            kind: 'delta',
            label: tx.label,
            cells: finalCells,
            vertices: finalVertices,
            elevationVertices: finalElevVertices,
            cliffTransitions: finalCliffTransitions,
            wallpapers: finalWallpapers,
            wallPortals: finalWallPortals,
            passability: finalPassability,
            region: finalRegion,
            layerFlags: Array.from(tx.layerFlags.values())
        };

        historyStack.push(entry);
        const maxHist = getMaxHistory();
        if (historyStack.length > maxHist) historyStack.shift();
        redoStack = [];
        if (state) state.isDirty = true;
        updateHistoryButtons();
        return true;
    }

    function cancelHistoryTransaction() {
        activeTransaction = null;
    }

    function applyDeltaEntry(entry, direction) {
        const state = getState();
        if (!state || !entry) return;
        const isUndo = direction === 'undo';

        const layerById = new Map();
        const layerIdxById = new Map();
        (state.mapLayers || []).forEach((l, idx) => {
            if (l) {
                layerById.set(l.id, l);
                layerIdxById.set(l.id, idx);
            }
        });

        const markChunk = root.TileWeaver.rendering && root.TileWeaver.rendering.markLayerChunkDirty;

        if (Array.isArray(entry.layerFlags)) {
            for (let i = 0; i < entry.layerFlags.length; i++) {
                const lf = entry.layerFlags[i];
                const layer = layerById.get(lf.layerId);
                if (layer) layer.isDualGrid = isUndo ? lf.prevDual : lf.nextDual;
            }
        }

        if (Array.isArray(entry.vertices) && entry.vertices.length > 0) {
            for (let i = 0; i < entry.vertices.length; i++) {
                const vd = entry.vertices[i];
                const layer = layerById.get(vd.layerId);
                if (layer && layer.terrainVertices && layer.terrainVertices[vd.r]) {
                    layer.terrainVertices[vd.r][vd.c] = isUndo ? vd.prev : vd.next;
                }
            }
            state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
        }

        if (Array.isArray(entry.elevationVertices) && entry.elevationVertices.length > 0) {
            for (let i = 0; i < entry.elevationVertices.length; i++) {
                const ed = entry.elevationVertices[i];
                const layer = layerById.get(ed.layerId);
                if (layer) {
                    if (!Array.isArray(layer.elevationVertices) || layer.elevationVertices.length === 0) {
                        layer.elevationVertices = Array.from({ length: state.mapHeight + 1 }, () => new Array(state.mapWidth + 1).fill(0));
                    }
                    if (layer.elevationVertices[ed.r]) {
                        layer.elevationVertices[ed.r][ed.c] = isUndo ? ed.prev : ed.next;
                    }
                }
            }
            state.elevationVerticesRevision = (state.elevationVerticesRevision || 0) + 1;
        }

        if (Array.isArray(entry.cliffTransitions) && entry.cliffTransitions.length > 0) {
            for (let i = 0; i < entry.cliffTransitions.length; i++) {
                const td = entry.cliffTransitions[i];
                const layer = layerById.get(td.layerId);
                if (layer) {
                    layer.cliffTransitions = clonePlainData(isUndo ? td.prev : td.next) || [];
                }
            }
            state.elevationVerticesRevision = (state.elevationVerticesRevision || 0) + 1;
        }

        let mutatedWallpapersOrPortals = false;
        if (Array.isArray(entry.wallpapers) && entry.wallpapers.length > 0) {
            for (let i = 0; i < entry.wallpapers.length; i++) {
                const wd = entry.wallpapers[i];
                const layer = layerById.get(wd.layerId);
                if (layer) {
                    layer.wallpapers = clonePlainData(isUndo ? wd.prev : wd.next) || [];
                    mutatedWallpapersOrPortals = true;
                }
            }
        }

        if (Array.isArray(entry.wallPortals) && entry.wallPortals.length > 0) {
            for (let i = 0; i < entry.wallPortals.length; i++) {
                const pd = entry.wallPortals[i];
                const layer = layerById.get(pd.layerId);
                if (layer) {
                    layer.wallPortals = clonePlainData(isUndo ? pd.prev : pd.next) || [];
                    mutatedWallpapersOrPortals = true;
                }
            }
        }

        if (mutatedWallpapersOrPortals) {
            state.wallpapersRevision = (state.wallpapersRevision || 0) + 1;
            if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
                root.TileWeaver.rendering.markAllChunksDirty();
            }
        }

        if (Array.isArray(entry.cells)) {
            for (let i = 0; i < entry.cells.length; i++) {
                const cd = entry.cells[i];
                const layer = layerById.get(cd.layerId);
                if (layer && layer.data && layer.data[cd.r]) {
                    layer.data[cd.r][cd.c] = cloneCell(isUndo ? cd.prev : cd.next);
                    if (typeof markChunk === 'function') {
                        markChunk(layerIdxById.get(cd.layerId), cd.c, cd.r);
                    }
                }
            }
        }

        if (Array.isArray(entry.passability)) {
            for (let i = 0; i < entry.passability.length; i++) {
                const pd = entry.passability[i];
                if (state.passabilityGrid && state.passabilityGrid[pd.r]) {
                    state.passabilityGrid[pd.r][pd.c] = isUndo ? pd.prev : pd.next;
                }
            }
        }

        if (Array.isArray(entry.region)) {
            for (let i = 0; i < entry.region.length; i++) {
                const rd = entry.region[i];
                if (state.regionGrid && state.regionGrid[rd.r]) {
                    state.regionGrid[rd.r][rd.c] = isUndo ? rd.prev : rd.next;
                }
            }
        }

        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        if (onRestoreCallback) {
            onRestoreCallback();
        } else if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
            root.TileWeaver.rendering.drawMap();
        }
    }

    /**
     * Performs an Undo operation by popping the top entry from `historyStack`.
     */
    function undo() {
        if (activeTransaction) commitHistoryTransaction();
        if (historyStack.length === 0) return;

        const entry = historyStack.pop();
        if (entry && entry.kind === 'delta') {
            redoStack.push(entry);
            applyDeltaEntry(entry, 'undo');
        } else {
            const currentState = captureStateSnapshot();
            if (currentState) redoStack.push(currentState);
            const parsed = typeof entry === 'string' ? JSON.parse(entry) : entry;
            restoreState(parsed);
        }

        notifyToast("Undo performed", "info");
        updateHistoryButtons();
    }

    /**
     * Performs a Redo operation by popping the next entry from `redoStack`.
     */
    function redo() {
        if (redoStack.length === 0) return;

        const entry = redoStack.pop();
        if (entry && entry.kind === 'delta') {
            historyStack.push(entry);
            applyDeltaEntry(entry, 'redo');
        } else {
            const currentState = captureStateSnapshot();
            if (currentState) historyStack.push(currentState);
            const parsed = typeof entry === 'string' ? JSON.parse(entry) : entry;
            restoreState(parsed);
        }

        notifyToast("Redo performed", "info");
        updateHistoryButtons();
    }

    /**
     * Restores project state from a snapshot object and synchronizes UI & render caches.
     * @param {Object|string} rawSavedState
     */
    function restoreState(rawSavedState) {
        const state = getState();
        if (!state || !rawSavedState) return;
        const savedState = typeof rawSavedState === 'string' ? JSON.parse(rawSavedState) : rawSavedState;

        state.mapWidth = savedState.mapWidth;
        state.mapHeight = savedState.mapHeight;
        state.TILE_SIZE = savedState.TILE_SIZE;
        if (savedState.nextlayerid !== undefined) state.nextlayerid = savedState.nextlayerid;
        if (savedState.nextobjectid !== undefined) state.nextobjectid = savedState.nextobjectid;
        if (savedState.tilesetIdCounter !== undefined) state.tilesetIdCounter = savedState.tilesetIdCounter;
        if (savedState.assetIdCounter !== undefined) state.assetIdCounter = savedState.assetIdCounter;
        if (savedState.layerIdCounter !== undefined) state.layerIdCounter = savedState.layerIdCounter;
        if (savedState.autotileCounter !== undefined) state.autotileCounter = savedState.autotileCounter;
        if (savedState.animCounter !== undefined) state.animCounter = savedState.animCounter;
        if (savedState.projectProfile !== undefined) state.projectProfile = savedState.projectProfile;
        if (savedState.dimInactiveLayers !== undefined) state.dimInactiveLayers = savedState.dimInactiveLayers;
        if (savedState.cliffBrushHeight !== undefined) {
            state.cliffBrushHeight = savedState.cliffBrushHeight;
            state.cliffPreviewHeight = Math.min(6, savedState.cliffBrushHeight);
        }
        if (savedState.cliffEdgeMode !== undefined) state.cliffEdgeMode = savedState.cliffEdgeMode;
        if (savedState.wallpaperBrushHeight !== undefined) {
            state.wallpaperBrushHeight = savedState.wallpaperBrushHeight;
            state.wallpaperPreviewHeight = Math.min(6, savedState.wallpaperBrushHeight);
        }
        if (savedState.wallpaperSeamMode !== undefined) state.wallpaperSeamMode = savedState.wallpaperSeamMode;
        if (savedState.wallpaperWindowSunbeam !== undefined) state.wallpaperWindowSunbeam = savedState.wallpaperWindowSunbeam;

        if (Array.isArray(savedState.tilesets)) {
            state.tilesets = savedState.tilesets.map(cloneTilesetSnapshot);
        }
        if (Array.isArray(savedState.animatedTiles)) {
            state.animatedTiles = clonePlainData(savedState.animatedTiles);
        }
        if (Array.isArray(savedState.autotiles)) {
            state.autotiles = clonePlainData(savedState.autotiles);
        }
        if (Array.isArray(savedState.materials)) {
            state.materials = clonePlainData(savedState.materials);
            if (root.TileWeaver.terrainSwatches && typeof root.TileWeaver.terrainSwatches.syncMaterialAnchorTileAiProperty === 'function') {
                state.materials.forEach(m => root.TileWeaver.terrainSwatches.syncMaterialAnchorTileAiProperty(m));
            }
        }

        // Restore layers
        if (savedState.layers) {
            state.mapLayers = savedState.layers.map(l => {
                const objects = l.objects ? clonePlainData(l.objects) : [];

                // Backward-compatible full 2D data array support
                if (l.data && Array.isArray(l.data) && Array.isArray(l.data[0])) {
                    return {
                        ...l,
                        type: l.type || (objects.length > 0 ? 'objectgroup' : 'tilelayer'),
                        draworder: l.draworder || 'topdown',
                        wallpapers: Array.isArray(l.wallpapers) ? clonePlainData(l.wallpapers) : [],
                        wallPortals: Array.isArray(l.wallPortals) ? clonePlainData(l.wallPortals) : [],
                        objects
                    };
                }

                const data = new Array(state.mapHeight);
                for (let y = 0; y < state.mapHeight; y++) {
                    data[y] = new Array(state.mapWidth).fill(null);
                }
                if (l.compactData) {
                    for (let i = 0; i < l.compactData.length; i++) {
                        const item = l.compactData[i];
                        if (item.r >= 0 && item.r < state.mapHeight && item.c >= 0 && item.c < state.mapWidth) {
                            data[item.r][item.c] = cloneCell(item.cell);
                        }
                    }
                }

                const terrainVertices = new Array(state.mapHeight + 1);
                for (let y = 0; y <= state.mapHeight; y++) {
                    terrainVertices[y] = new Array(state.mapWidth + 1).fill(0);
                }
                if (l.compactVertices) {
                    for (let i = 0; i < l.compactVertices.length; i++) {
                        const item = l.compactVertices[i];
                        if (item.r >= 0 && item.r <= state.mapHeight && item.c >= 0 && item.c <= state.mapWidth) {
                            terrainVertices[item.r][item.c] = item.v;
                        }
                    }
                }

                const elevationVertices = new Array(state.mapHeight + 1);
                for (let y = 0; y <= state.mapHeight; y++) {
                    elevationVertices[y] = new Array(state.mapWidth + 1).fill(0);
                }
                if (l.compactElevationVertices) {
                    for (let i = 0; i < l.compactElevationVertices.length; i++) {
                        const item = l.compactElevationVertices[i];
                        if (item.r >= 0 && item.r <= state.mapHeight && item.c >= 0 && item.c <= state.mapWidth) {
                            elevationVertices[item.r][item.c] = item.v;
                        }
                    }
                } else if (Array.isArray(l.elevationVertices)) {
                    for (let r = 0; r <= Math.min(state.mapHeight, l.elevationVertices.length - 1); r++) {
                        const eRow = l.elevationVertices[r];
                        if (!Array.isArray(eRow)) continue;
                        for (let c = 0; c <= Math.min(state.mapWidth, eRow.length - 1); c++) {
                            elevationVertices[r][c] = eRow[c] || 0;
                        }
                    }
                }

                const restoredLayer = {
                    id: l.id,
                    name: l.name,
                    type: l.type || (objects.length > 0 ? 'objectgroup' : 'tilelayer'),
                    draworder: l.draworder || 'topdown',
                    visible: l.visible !== undefined ? l.visible : true,
                    locked: l.locked !== undefined ? l.locked : false,
                    opacity: l.opacity !== undefined ? l.opacity : 1.0,
                    isDualGrid: !!l.isDualGrid,
                    data,
                    terrainVertices,
                    elevationVertices,
                    cliffTransitions: Array.isArray(l.cliffTransitions) ? clonePlainData(l.cliffTransitions) : [],
                    wallpapers: Array.isArray(l.wallpapers) ? clonePlainData(l.wallpapers) : [],
                    wallPortals: Array.isArray(l.wallPortals) ? clonePlainData(l.wallPortals) : [],
                    objects
                };
                if (l.mode !== undefined) restoredLayer.mode = l.mode;
                if (l.offsetx !== undefined) restoredLayer.offsetx = l.offsetx;
                if (l.offsety !== undefined) restoredLayer.offsety = l.offsety;
                if (l.parallaxx !== undefined) restoredLayer.parallaxx = l.parallaxx;
                if (l.parallaxy !== undefined) restoredLayer.parallaxy = l.parallaxy;
                if (l.tintcolor !== undefined) restoredLayer.tintcolor = l.tintcolor;
                if (l.class !== undefined) restoredLayer.class = l.class;
                if (l.properties) restoredLayer.properties = clonePlainData(l.properties);
                return restoredLayer;
            });
        }

        // Restore passability grid
        state.passabilityGrid = new Array(state.mapHeight);
        for (let y = 0; y < state.mapHeight; y++) {
            state.passabilityGrid[y] = new Array(state.mapWidth).fill(0);
        }
        if (savedState.compactPassability) {
            for (let i = 0; i < savedState.compactPassability.length; i++) {
                const item = savedState.compactPassability[i];
                if (item.r >= 0 && item.r < state.mapHeight && item.c >= 0 && item.c < state.mapWidth) {
                    state.passabilityGrid[item.r][item.c] = item.v;
                }
            }
        } else if (savedState.passabilityGrid) {
            state.passabilityGrid = clonePlainData(savedState.passabilityGrid);
        }

        // Restore region grid
        state.regionGrid = new Array(state.mapHeight);
        for (let y = 0; y < state.mapHeight; y++) {
            state.regionGrid[y] = new Array(state.mapWidth).fill(0);
        }
        if (savedState.compactRegion) {
            for (let i = 0; i < savedState.compactRegion.length; i++) {
                const item = savedState.compactRegion[i];
                if (item.r >= 0 && item.r < state.mapHeight && item.c >= 0 && item.c < state.mapWidth) {
                    state.regionGrid[item.r][item.c] = item.v;
                }
            }
        } else if (savedState.regionGrid) {
            state.regionGrid = clonePlainData(savedState.regionGrid);
        }

        // Validate & clamp selection pointers so Undo never leaves dangling references
        if (savedState.activeLayerIndex !== undefined) {
            state.activeLayerIndex = savedState.activeLayerIndex;
        }
        if (!state.mapLayers || state.mapLayers.length === 0) {
            state.activeLayerIndex = 0;
        } else {
            state.activeLayerIndex = Math.max(0, Math.min(state.mapLayers.length - 1, state.activeLayerIndex));
        }

        if (savedState.activeTilesetIndex !== undefined) {
            state.activeTilesetIndex = savedState.activeTilesetIndex;
        }
        if (!state.tilesets || state.tilesets.length === 0) {
            state.activeTilesetIndex = 0;
        } else {
            state.activeTilesetIndex = Math.max(0, Math.min(state.tilesets.length - 1, state.activeTilesetIndex));
        }

        if (root.TileWeaver.stateModule && typeof root.TileWeaver.stateModule.syncStateIdCounters === 'function') {
            root.TileWeaver.stateModule.syncStateIdCounters();
        }

        if (state.activeAutotileId && Array.isArray(state.autotiles) && !state.autotiles.some(a => a && a.id === state.activeAutotileId)) {
            state.activeAutotileId = state.autotiles.length > 0 ? state.autotiles[0].id : null;
        }
        if (state.activeAnimTileId && Array.isArray(state.animatedTiles) && !state.animatedTiles.some(a => a && a.id === state.activeAnimTileId)) {
            state.activeAnimTileId = state.animatedTiles.length > 0 ? state.animatedTiles[0].id : null;
        }
        if (Array.isArray(state.materials)) {
            if (state.activeMaterialId && !state.materials.some(m => m && m.id === state.activeMaterialId)) {
                state.activeMaterialId = state.materials.length > 0 ? state.materials[0].id : null;
            }
            const activeMat = state.materials.find(m => m && m.id === state.activeMaterialId) || state.materials[0];
            state.terrainStrokeValue = activeMat && typeof activeMat.vertexVal === 'number' ? activeMat.vertexVal : 0;
        }

        if (state.selectedObjectId) {
            let foundSelectedObj = false;
            for (const layer of state.mapLayers) {
                if (layer.objects && layer.objects.some(o => o.id === state.selectedObjectId)) {
                    foundSelectedObj = true;
                    break;
                }
            }
            if (!foundSelectedObj) {
                state.selectedObjectId = null;
                const tp = root.TileWeaver.tileProperties;
                if (tp && tp.renderTilePropertiesForm) {
                    tp.renderTilePropertiesForm();
                }
            }
        }

        state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
        state.elevationVerticesRevision = (state.elevationVerticesRevision || 0) + 1;
        state.wallpapersRevision = (state.wallpapersRevision || 0) + 1;
        state.structureRevision = (state.structureRevision || 0) + 1;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
            root.TileWeaver.rendering.markAllChunksDirty();
        }
        if (root.TileWeaver.dom && typeof root.TileWeaver.dom.syncProjectProfileUI === 'function') {
            root.TileWeaver.dom.syncProjectProfileUI();
        }

        if (typeof document !== 'undefined') {
            const wInput = document.getElementById('map-width-input');
            const hInput = document.getElementById('map-height-input');
            const sInput = document.getElementById('tile-size-input');
            if (wInput) wInput.value = state.mapWidth;
            if (hInput) hInput.value = state.mapHeight;
            if (sInput) sInput.value = state.TILE_SIZE;
        }

        if (root.TileWeaver.tilesetManager) {
            if (typeof root.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                root.TileWeaver.tilesetManager.renderTilesetSelect();
            }
            if (typeof root.TileWeaver.tilesetManager.renderAutotileSelect === 'function') {
                root.TileWeaver.tilesetManager.renderAutotileSelect();
            }
            if (typeof root.TileWeaver.tilesetManager.renderAnimSelect === 'function') {
                root.TileWeaver.tilesetManager.renderAnimSelect();
            }
        }

        if (onRestoreCallback) {
            onRestoreCallback();
            if (root.TileWeaver.terrainSwatches && typeof root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD === 'function') {
                root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD();
            }
        } else if (root.TileWeaver.terrainSwatches) {
            if (typeof root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI === 'function') {
                root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
            }
            if (typeof root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD === 'function') {
                root.TileWeaver.terrainSwatches.renderSwatchRibbonHUD();
            }
        }
    }

    /**
     * Resets both undo and redo stacks (e.g. on clean project reset).
     */
    function clearHistory() {
        historyStack = [];
        redoStack = [];
        activeTransaction = null;
        updateHistoryButtons();
    }

    /**
     * Enables or disables Undo/Redo toolbar buttons based on stack lengths.
     */
    function updateHistoryButtons() {
        if (typeof document === 'undefined') return;
        const btnUndo = document.getElementById('btn-undo');
        const btnRedo = document.getElementById('btn-redo');
        if (btnUndo) btnUndo.disabled = historyStack.length === 0;
        if (btnRedo) btnRedo.disabled = redoStack.length === 0;
    }

    root.TileWeaver.history = {
        setHistoryRestoreCallback,
        captureStateSnapshot,
        pushHistoryState,
        beginHistoryTransaction,
        resolveHistoryLayer,
        recordCellDelta,
        recordVertexDelta,
        recordElevationDelta,
        recordCliffTransitionsDelta,
        recordWallpapersDelta,
        recordWallPortalsDelta,
        recordPassabilityDelta,
        recordRegionDelta,
        commitHistoryTransaction,
        cancelHistoryTransaction,
        clearHistory,
        undo,
        redo,
        restoreState,
        updateHistoryButtons
    };
})();

/**
 * @fileoverview autotile.js - TileWeaver Autotiling & Dual-Grid Bitmask Engine
 * @subsystem Autotiling, Dual-Grid & Bitmask Math Engine
 * @frameBudget <0.15ms (Zero-GC versioned lookup Maps & hoisted pure bitmask evaluators)
 * @coordinateSpace ScreenPX -> CanvasDPR -> ViewportPanZoom -> GridTileXY (col, row)
 * @stateInvariants Single-source-of-truth reactive state mutations on state.mapLayers[l].data
 * @exportCompatibility Native JSON v3.3 / Tiled TMJ 1.10+
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};
    if (!root.TileWeaver.cliffElevation && typeof require === 'function') {
        try { require('./cliffElevation.js'); } catch (_) {}
    }
    if (!root.TileWeaver.wallPortals && typeof require === 'function') {
        try { require('./wallPortals.js'); } catch (_) {}
    }
    if (!root.TileWeaver.wallpaperFacade && typeof require === 'function') {
        try { require('./wallpaperFacade.js'); } catch (_) {}
    }
    if (!root.TileWeaver.overlayCompositor && typeof require === 'function') {
        try { require('./overlayCompositor.js'); } catch (_) {}
    }

    const constants = root.TileWeaver.constants || {};
    const DUALGRID_KEYS = constants.DUALGRID_KEYS || Object.freeze(Array.from({ length: 16 }, (_, i) => 'grid_' + i));
    const { state } = root.TileWeaver.stateModule;

    /**
     * Immutable 16-Tile Cardinal Bitmask Key Table.
     * Bit 0: North (1), Bit 1: East (2), Bit 2: South (4), Bit 3: West (8).
     */
    const BITMASK_16_KEYS = Object.freeze([
        'post',     // 0: 0000
        'capS',     // 1: 0001 (connected North -> Bottom cap)
        'capW',     // 2: 0010 (connected East -> Left cap)
        'cornerBL', // 3: 0011 (connected North + East: └)
        'capN',     // 4: 0100 (connected South -> Top cap)
        'pipeV',    // 5: 0101 (connected North + South: ┃)
        'cornerTL', // 6: 0110 (connected South + East: ┌)
        'tWest',    // 7: 0111 (connected North + South + East: ├)
        'capE',     // 8: 1000 (connected West -> Right cap)
        'cornerBR', // 9: 1001 (connected North + West: ┘)
        'pipeH',    // 10: 1010 (connected East + West: ━)
        'tSouth',   // 11: 1011 (connected North + East + West: ┴)
        'cornerTR', // 12: 1100 (connected South + West: ┐)
        'tEast',    // 13: 1101 (connected North + South + West: ┤)
        'tNorth',   // 14: 1110 (connected South + East + West: ┬)
        'cross'     // 15: 1111 (connected all 4: ┼)
    ]);

    // Reusable 4-element scratch buffer eliminating per-cell `new Set()` / `Array.from()` allocations
    const _quadUniqueBuf = [0, 0, 0, 0];
    const _materialsScratch = [];

    // Versioned O(1) lookup caches invalidated automatically on state/array changes
    let _cacheRev = -1;
    let _cachedAutotilesRef = null;
    let _cachedAutotilesLen = -1;
    let _cachedMaterialsRef = null;
    let _cachedMaterialsLen = -1;
    let _cachedTilesetsRef = null;
    let _cachedTilesetsLen = -1;

    const _autotileById = new Map();
    const _tilesetById = new Map();
    const _materialByVertexVal = new Map();
    const _overlayAlphaCutoutCache = new Map();
    let _alphaProbeCanvas = null;
    let _alphaProbeCtx = null;

    function invalidateAutotileCaches() {
        _cacheRev = -1;
        _overlayAlphaCutoutCache.clear();
        if (root.TileWeaver.cliffElevation && typeof root.TileWeaver.cliffElevation.invalidateElevationCaches === 'function') {
            root.TileWeaver.cliffElevation.invalidateElevationCaches();
        }
    }

    /**
     * Inspects whether an `overlay_dualgrid` autotile's transition tiles genuinely contain transparent
     * alpha cutouts (`alpha < 240` in >= 10% of pixels) vs 100% opaque Dual-Grid transition tiles
     * (such as `alpha_ground_set.png`). Stacking an opaque `Grass ↔ Sand` tile in `Sub-case 2B`
     * over `Water` or `Dirt` would overwrite non-Sand corners with opaque Grass pixels!
     */
    function autotileHasTransparentCutout(at) {
        if (!at || !at.mapping) return false;
        const m = at.mapping;
        const probeRaw = m.grid_1 || m.grid_8 || m.grid_2 || m.grid_4 || m.grid_3 || m.grid_12;
        const probe = Array.isArray(probeRaw) ? probeRaw[0] : probeRaw;
        if (!probe || typeof probe.tx !== 'number' || typeof probe.ty !== 'number') return true;

        const ts = (at.tilesetId ? _tilesetById.get(at.tilesetId) : null) ||
            (state.tilesets || []).find(t => t && t.id === at.tilesetId);
        if (!ts || !ts.image) return true;

        const tileSize = Math.max(1, state.TILE_SIZE || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const cacheKey = `${at.id}_${ts.id || ''}_${margin}_${spacing}_${tileSize}_${probe.tx}_${probe.ty}`;
        if (_overlayAlphaCutoutCache.has(cacheKey)) {
            return _overlayAlphaCutoutCache.get(cacheKey);
        }

        const imgW = ts.image.naturalWidth || ts.image.width || 0;
        const imgH = ts.image.naturalHeight || ts.image.height || 0;
        const sx = margin + probe.tx * (tileSize + spacing);
        const sy = margin + probe.ty * (tileSize + spacing);
        if (imgW <= 0 || imgH <= 0 || sx < 0 || sy < 0 || sx + tileSize > imgW || sy + tileSize > imgH) {
            return true;
        }

        try {
            if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
                return true;
            }
            if (!_alphaProbeCanvas) {
                _alphaProbeCanvas = document.createElement('canvas');
                _alphaProbeCanvas.width = tileSize;
                _alphaProbeCanvas.height = tileSize;
                _alphaProbeCtx = _alphaProbeCanvas.getContext ? _alphaProbeCanvas.getContext('2d', { willReadFrequently: true }) : null;
            } else if (_alphaProbeCanvas.width !== tileSize || _alphaProbeCanvas.height !== tileSize) {
                _alphaProbeCanvas.width = tileSize;
                _alphaProbeCanvas.height = tileSize;
            }
            if (!_alphaProbeCtx || typeof _alphaProbeCtx.getImageData !== 'function' || typeof _alphaProbeCtx.drawImage !== 'function') {
                return true;
            }
            _alphaProbeCtx.clearRect(0, 0, tileSize, tileSize);
            _alphaProbeCtx.drawImage(ts.image, sx, sy, tileSize, tileSize, 0, 0, tileSize, tileSize);
            const imgData = _alphaProbeCtx.getImageData(0, 0, tileSize, tileSize);
            const data = imgData && imgData.data;
            if (!data || data.length === 0) return true;
            let transparentPixels = 0;
            const threshold = Math.max(1, Math.floor((data.length / 4) * 0.10));
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] < 240) {
                    transparentPixels++;
                    if (transparentPixels >= threshold) {
                        _overlayAlphaCutoutCache.set(cacheKey, true);
                        return true;
                    }
                }
            }
            _overlayAlphaCutoutCache.set(cacheKey, false);
            return false;
        } catch (_) {
            return true;
        }
    }

    /**
     * Inspects whether an `overlay_dualgrid` autotile's interior fill (`grid_15`) ITSELF contains transparent
     * canopy cutouts (`>= 10%` pixels with `alpha < 240`, e.g., Mode A Tall Grass tufts, Wildflowers, Lilypads)
     * as opposed to a 100% opaque interior fill (e.g., Dirt or Cobblestone).
     *
     * WHY: When `grid_15` has transparent gaps between foliage blades, pure interior `bitmask === 15` cells
     * must keep `grid_0` (`mat1` base ground) underneath `grid_15` (via `cell.overlays[]`) just like `grid_1..14`
     * border cells — preventing dark `#1e293b` void holes on Ground Layer 1 and allowing `walkDummyPreview` /
     * `TileWeaverHighGrass` to foreground ONLY the cutout grass blades over wading characters' legs!
     */
    function autotileGrid15HasTransparentCutout(at) {
        if (!at || (!at.isOverlayMode && at.mode !== 'overlay_dualgrid') || !at.mapping || !at.mapping.grid_15) {
            return false;
        }
        const raw15 = at.mapping.grid_15;
        const probe = Array.isArray(raw15) ? raw15[0] : raw15;
        if (!probe || typeof probe.tx !== 'number' || typeof probe.ty !== 'number') return false;

        const ts = (at.tilesetId ? _tilesetById.get(at.tilesetId) : null) ||
            (state.tilesets || []).find(t => t && t.id === at.tilesetId);
        if (!ts || !ts.image) return false;

        const tileSize = Math.max(1, ts.tilewidth || state.TILE_SIZE || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const cacheKey = `g15_${at.id}_${ts.id || ''}_${margin}_${spacing}_${tileSize}_${probe.tx}_${probe.ty}`;
        if (_overlayAlphaCutoutCache.has(cacheKey)) {
            return _overlayAlphaCutoutCache.get(cacheKey);
        }

        const imgW = ts.image.naturalWidth || ts.image.width || 0;
        const imgH = ts.image.naturalHeight || ts.image.height || 0;
        const sx = margin + probe.tx * (tileSize + spacing);
        const sy = margin + probe.ty * (tileSize + spacing);
        if (imgW <= 0 || imgH <= 0 || sx < 0 || sy < 0 || sx + tileSize > imgW || sy + tileSize > imgH) {
            return false;
        }

        try {
            if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                if (!_alphaProbeCanvas) {
                    _alphaProbeCanvas = document.createElement('canvas');
                    _alphaProbeCanvas.width = tileSize;
                    _alphaProbeCanvas.height = tileSize;
                    _alphaProbeCtx = _alphaProbeCanvas.getContext ? _alphaProbeCanvas.getContext('2d', { willReadFrequently: true }) : null;
                } else if (_alphaProbeCanvas.width !== tileSize || _alphaProbeCanvas.height !== tileSize) {
                    _alphaProbeCanvas.width = tileSize;
                    _alphaProbeCanvas.height = tileSize;
                }
                if (_alphaProbeCtx && typeof _alphaProbeCtx.getImageData === 'function' && typeof _alphaProbeCtx.drawImage === 'function') {
                    _alphaProbeCtx.clearRect(0, 0, tileSize, tileSize);
                    _alphaProbeCtx.drawImage(ts.image, sx, sy, tileSize, tileSize, 0, 0, tileSize, tileSize);
                    const imgData = _alphaProbeCtx.getImageData(0, 0, tileSize, tileSize);
                    const data = imgData && imgData.data;
                    if (data && data.length > 0) {
                        let transparentPixels = 0;
                        const threshold = Math.max(1, Math.floor((data.length / 4) * 0.10));
                        for (let i = 3; i < data.length; i += 4) {
                            if (data[i] < 240) {
                                transparentPixels++;
                                if (transparentPixels >= threshold) {
                                    _overlayAlphaCutoutCache.set(cacheKey, true);
                                    return true;
                                }
                            }
                        }
                        _overlayAlphaCutoutCache.set(cacheKey, false);
                        return false;
                    }
                }
            }
            if (root.TileWeaver.highGrassEngine && typeof root.TileWeaver.highGrassEngine.classifyTileCanopyCutout === 'function') {
                const isCut = Boolean(root.TileWeaver.highGrassEngine.classifyTileCanopyCutout(ts, probe.tx, probe.ty, tileSize, tileSize));
                _overlayAlphaCutoutCache.set(cacheKey, isCut);
                return isCut;
            }
        } catch (_) {}

        _overlayAlphaCutoutCache.set(cacheKey, false);
        return false;
    }

    function ensureCaches() {
        const atArr = state.autotiles || [];
        const matArr = state.materials || [];
        const tsArr = state.tilesets || [];
        const rev = state.structureRevision || 0;

        if (
            _cacheRev === rev &&
            _cachedAutotilesRef === atArr &&
            _cachedAutotilesLen === atArr.length &&
            _cachedMaterialsRef === matArr &&
            _cachedMaterialsLen === matArr.length &&
            _cachedTilesetsRef === tsArr &&
            _cachedTilesetsLen === tsArr.length
        ) {
            return;
        }

        _cacheRev = rev;
        _cachedAutotilesRef = atArr;
        _cachedAutotilesLen = atArr.length;
        _cachedMaterialsRef = matArr;
        _cachedMaterialsLen = matArr.length;
        _cachedTilesetsRef = tsArr;
        _cachedTilesetsLen = tsArr.length;

        _autotileById.clear();
        for (let i = 0; i < atArr.length; i++) {
            const a = atArr[i];
            if (!a) continue;
            if (a.id) _autotileById.set(a.id, a);
        }

        _tilesetById.clear();
        for (let i = 0; i < tsArr.length; i++) {
            const t = tsArr[i];
            if (t && t.id) _tilesetById.set(t.id, t);
        }

        _materialByVertexVal.clear();
        for (let i = 0; i < matArr.length; i++) {
            const m = matArr[i];
            if (m && typeof m.vertexVal === 'number') {
                _materialByVertexVal.set(m.vertexVal, m);
            }
        }
    }

    function getMaterialByValFast(val) {
        const swatches = root.TileWeaver.terrainSwatches;
        if (swatches && typeof swatches.getMaterialByVertexValue === 'function') {
            const res = swatches.getMaterialByVertexValue(val);
            if (res) return res;
        }
        ensureCaches();
        return _materialByVertexVal.get(val) || null;
    }

    /** Zero-allocation fallback replacing `Object.values(m)[0]` */
    function firstMappingEntry(m) {
        if (!m) return null;
        if (m.grid_0) return m.grid_0;
        if (m.center) return m.center;
        if (m.post) return m.post;
        if (m.grid_15) return m.grid_15;
        for (const k in m) {
            if (Object.prototype.hasOwnProperty.call(m, k) && m[k]) return m[k];
        }
        return null;
    }

    /** Populates `outBuf` with distinct values among (v0, v1, v2, v3) and returns count (1..4). */
    function fillUniqueQuad(v0, v1, v2, v3, outBuf) {
        outBuf[0] = v0;
        let count = 1;
        if (v1 !== v0) outBuf[count++] = v1;
        if (v2 !== v0 && v2 !== v1) outBuf[count++] = v2;
        if (v3 !== v0 && v3 !== v1 && v3 !== v2) outBuf[count++] = v3;
        return count;
    }

    /**
     * Evaluates neighboring cells around (col, row) and resolves the appropriate autotile slot.
     */
    function getAutotileTileForCell(layerIndex, col, row, autotileId) {
        ensureCaches();
        const at = _autotileById.get(autotileId) || (state.autotiles || []).find(a => a && a.id === autotileId);
        if (!at || !at.mapping) return null;
        const m = at.mapping;
        const mode = at.mode || '9slice';
        const isWallpaper = Boolean(at.isWallpaper || mode === 'wallpaper');
        const isWall = !isWallpaper && (mode === '16tile' || mode === 'wall_9x3' || mode === 'wall' || at.isWall);
        const layer = state.mapLayers[layerIndex];
        if (!layer || !layer.data) return null;
        const portals = root.TileWeaver.wallPortals;

        // Non-destructive open Door / Arch portal mask: breaks wall continuity without deleting `cell.autotileId`
        if (isWall && portals && typeof portals.isCellMaskedByOpenPortal === 'function' && portals.isCellMaskedByOpenPortal(layer, col, row)) {
            return {
                tx: -1,
                ty: -1,
                tilesetId: at.tilesetId,
                autotileId: at.id,
                isOverlayOnly: true,
                isPortalMaskedWall: true
            };
        }

        function sameAT(c, r) {
            if (c < 0 || c >= state.mapWidth || r < 0 || r >= state.mapHeight) {
                return isWall ? false : true;
            }
            if (isWall && portals && typeof portals.isCellMaskedByOpenPortal === 'function' && portals.isCellMaskedByOpenPortal(layer, c, r)) {
                return false;
            }
            const rRow = layer.data[r];
            const cell = rRow ? rRow[c] : null;
            if (!cell || (cell.isOverlayOnly && !cell.isPortalMaskedWall)) return false;
            return cell.autotileId === autotileId;
        }

        const n = sameAT(col, row - 1);
        const s = sameAT(col, row + 1);
        const w = sameAT(col - 1, row);
        const e = sameAT(col + 1, row);

        // 16-Tile Cardinal Wall / Corridor
        if (isWall) {
            const bitmask = (n ? 1 : 0) | (e ? 2 : 0) | (s ? 4 : 0) | (w ? 8 : 0);
            const slotKey = BITMASK_16_KEYS[bitmask];
            let res = m[slotKey];
            if (!res) {
                if (slotKey === 'post') res = m.iso;
                else if (slotKey === 'pipeV') res = m.vertPipe;
                else if (slotKey === 'cross') res = m.horizPipe || m.solid;
            }
            const fallback = res || m.post || m.iso || m.pipeH || m.solid || firstMappingEntry(m);
            return resolveSlotEntry(fallback, col, row);
        }

        // 25-Tile Diagonal Slopes & Inner Corners
        if (mode === '25tile') {
            const nw = sameAT(col - 1, row - 1);
            const ne = sameAT(col + 1, row - 1);
            const sw = sameAT(col - 1, row + 1);
            const se = sameAT(col + 1, row + 1);

            let raw = null;
            if (!n && !s && !w && !e && m.iso) raw = m.iso;
            else if (e && s && !se && !n && !w) raw = m.slopeSE || m.topLeft;
            else if (w && s && !sw && !n && !e) raw = m.slopeSW || m.topRight;
            else if (e && n && !ne && !s && !w) raw = m.slopeNE || m.bottomLeft;
            else if (w && n && !nw && !s && !e) raw = m.slopeNW || m.bottomRight;
            else if (n && s && w && e) {
                if (!ne && m.innerTR) raw = m.innerTR;
                else if (!nw && m.innerTL) raw = m.innerTL;
                else if (!se && m.innerBR) raw = m.innerBR;
                else if (!sw && m.innerBL) raw = m.innerBL;
                else raw = m.center;
            }
            else if (!n && s && w && e) raw = m.top;
            else if (n && !s && w && e) raw = m.bottom;
            else if (n && s && !w && e) raw = m.left;
            else if (n && s && w && !e) raw = m.right;
            else if (!n && s && !w && e) raw = m.topLeft;
            else if (!n && s && w && !e) raw = m.topRight;
            else if (n && !s && !w && e) raw = m.bottomLeft;
            else if (n && !s && w && !e) raw = m.bottomRight;
            else raw = m.center || firstMappingEntry(m);

            return resolveSlotEntry(raw, col, row);
        }

        // 47-Tile RPG Maker Inner-Corner Cutouts
        if (mode === '47tile') {
            const nw = sameAT(col - 1, row - 1);
            const ne = sameAT(col + 1, row - 1);
            const sw = sameAT(col - 1, row + 1);
            const se = sameAT(col + 1, row + 1);

            let raw = null;
            if (n && e && !ne) raw = m.innerTR || m.center;
            else if (n && w && !nw) raw = m.innerTL || m.center;
            else if (s && e && !se) raw = m.innerBR || m.center;
            else if (s && w && !sw) raw = m.innerBL || m.center;
            else if (n && s && w && e) raw = m.center;
            else if (!n && s && w && e) raw = m.top;
            else if (n && !s && w && e) raw = m.bottom;
            else if (n && s && !w && e) raw = m.left;
            else if (n && s && w && !e) raw = m.right;
            else if (!n && s && !w && e) raw = m.topLeft;
            else if (!n && s && w && !e) raw = m.topRight;
            else if (n && !s && !w && e) raw = m.bottomLeft;
            else if (n && !s && w && !e) raw = m.bottomRight;
            else raw = m.center || firstMappingEntry(m);

            return resolveSlotEntry(raw, col, row);
        }

        // Default 9-Slice Outer Block
        let raw9 = null;
        if (n && s && w && e) raw9 = m.center;
        else if (!n && s && w && e) raw9 = m.top;
        else if (n && !s && w && e) raw9 = m.bottom;
        else if (n && s && !w && e) raw9 = m.left;
        else if (n && s && w && !e) raw9 = m.right;
        else if (!n && s && !w && e) raw9 = m.topLeft;
        else if (!n && s && w && !e) raw9 = m.topRight;
        else if (n && !s && !w && e) raw9 = m.bottomLeft;
        else if (n && !s && w && !e) raw9 = m.bottomRight;
        else raw9 = m.center || firstMappingEntry(m);

        return resolveSlotEntry(raw9, col, row);
    }

    /**
     * Resolves flat Dual-Grid 4-corner `terrainVertices` state for cell at `(col, row)`
     * before 2.5D `elevationVertices` cliff overlays are composited.
     */
    function resolveFlatDualGridTile(layer, col, row, at) {
        if (!layer || !layer.terrainVertices) {
            if (!at || !at.mapping) return null;
            const fb = resolveSlotEntry(firstMappingEntry(at.mapping), col, row);
            return fb ? { tx: fb.tx, ty: fb.ty, tilesetId: at.tilesetId, autotileId: at.id } : null;
        }
        const verts = layer.terrainVertices;

        const r0 = verts[row];
        const r1 = verts[row + 1];
        const vTL = (r0 && col < r0.length) ? r0[col] : 0;
        const vTR = (r0 && col + 1 < r0.length) ? r0[col + 1] : 0;
        const vBL = (r1 && col < r1.length) ? r1[col] : 0;
        const vBR = (r1 && col + 1 < r1.length) ? r1[col + 1] : 0;

        const uniqueCount = fillUniqueQuad(vTL, vTR, vBL, vBR, _quadUniqueBuf);

        // Case 1: Pure single-material quad
        if (uniqueCount === 1) {
            const val = _quadUniqueBuf[0];
            const mat = getMaterialByValFast(val);
            if (mat) {
                let slotEntry = null;
                let resolvedAtId = at ? at.id : undefined;
                if (mat.autotileIds && mat.autotileIds.length > 0) {
                    let matAT = null;
                    for (let i = 0; i < mat.autotileIds.length; i++) {
                        const cand = _autotileById.get(mat.autotileIds[i]);
                        if (cand && !cand.isCliff && cand.mode !== 'cliff_6x5') {
                            matAT = cand;
                            break;
                        }
                    }
                    if (!matAT) matAT = _autotileById.get(mat.autotileIds[0]);
                    if (matAT && matAT.mapping) {
                        resolvedAtId = matAT.id;
                        const matNameLower = String(mat.name || '').toLowerCase();
                        const isMat1 = matAT.mat1Name && String(matAT.mat1Name).toLowerCase() === matNameLower;
                        const slotKey = isMat1 ? (matAT.isCliff ? 'grid_15' : 'grid_0') : 'grid_15';
                        const rawEntry = matAT.mapping[slotKey];
                        if (rawEntry) {
                            slotEntry = resolveSlotEntry(rawEntry, col, row);
                        }
                    }
                }
                const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
                const tsId = mat.tilesetId || (at ? at.tilesetId : (activeTs ? activeTs.id : ''));
                const overTx = slotEntry ? slotEntry.tx : (mat.tx || 0);
                const overTy = slotEntry ? slotEntry.ty : (mat.ty || 0);

                // Transparent-canopy 15-Tile Overlay interior (`grid_15` has alpha cutouts, e.g. Mode A Tall Grass):
                // Composite `grid_15` in `overlays[]` over `grid_0` / `mat1` base ground so the base meadow shows
                // between foliage blades (matching `grid_1..14` border cells) while keeping opaque `grid_15` sets flat.
                if (mat.autotileIds && mat.autotileIds.length > 0) {
                    let matAT = null;
                    for (let i = 0; i < mat.autotileIds.length; i++) {
                        const cand = _autotileById.get(mat.autotileIds[i]);
                        if (cand && !cand.isCliff && cand.mode !== 'cliff_6x5') {
                            matAT = cand;
                            break;
                        }
                    }
                    if (matAT && (matAT.mode === 'overlay_dualgrid' || matAT.isOverlayMode) && matAT.mapping) {
                        const matNameLower = String(mat.name || '').toLowerCase();
                        const isMat1 = Boolean(matAT.mat1Name && String(matAT.mat1Name).toLowerCase() === matNameLower);
                        const isGroundBaseLayer = !Array.isArray(state.mapLayers) || state.mapLayers.length === 0 || state.mapLayers[0] === layer;
                        if (!isMat1 && autotileGrid15HasTransparentCutout(matAT)) {
                            const baseRaw = matAT.mapping.grid_0;
                            const baseEntry = baseRaw ? resolveSlotEntry(baseRaw, col, row) : null;
                            const m1Lower = String(matAT.mat1Name || '').toLowerCase();
                            const baseMat = (m1Lower && Array.isArray(state.materials)
                                ? state.materials.find(m => m && m.name && String(m.name).toLowerCase() === m1Lower)
                                : null) || (isGroundBaseLayer ? getMaterialByValFast(0) : null);
                            if (baseEntry || (isGroundBaseLayer && baseMat)) {
                                const baseTsId = (baseMat && baseMat.tilesetId) || matAT.tilesetId || tsId;
                                return {
                                    tx: baseEntry ? baseEntry.tx : ((baseMat && baseMat.tx) || 0),
                                    ty: baseEntry ? baseEntry.ty : ((baseMat && baseMat.ty) || 0),
                                    tilesetId: baseTsId,
                                    autotileId: resolvedAtId,
                                    overlays: [{
                                        tx: overTx,
                                        ty: overTy,
                                        tilesetId: tsId,
                                        autotileId: resolvedAtId
                                    }]
                                };
                            }
                        }
                    }
                }

                return {
                    tx: overTx,
                    ty: overTy,
                    tilesetId: tsId,
                    autotileId: resolvedAtId
                };
            }
        }

        // Case 2: Multi-material quad (2, 3, or 4 distinct materials)
        if (uniqueCount >= 2) {
            _materialsScratch.length = 0;
            for (let i = 0; i < uniqueCount; i++) {
                const mat = getMaterialByValFast(_quadUniqueBuf[i]);
                if (mat) _materialsScratch.push(mat);
            }
            _materialsScratch.sort((a, b) => (a.priority || 0) - (b.priority || 0));

            // Sub-case 2A: Exactly 2 materials with direct pairwise Dual-Grid autotile
            if (uniqueCount === 2 && _materialsScratch.length === 2) {
                const mat1 = _materialsScratch[0];
                const mat2 = _materialsScratch[1];
                const pairwiseAT = findPairwiseAutotile(mat1, mat2);
                if (pairwiseAT && pairwiseAT.mapping) {
                    const name1 = String(mat1.name || '').toLowerCase();
                    let overlayVal = mat2.vertexVal;
                    if (pairwiseAT.mat2Name) {
                        overlayVal = (name1 === String(pairwiseAT.mat2Name).toLowerCase()) ? mat1.vertexVal : mat2.vertexVal;
                    } else if (pairwiseAT.mat1Name) {
                        overlayVal = (name1 === String(pairwiseAT.mat1Name).toLowerCase()) ? mat2.vertexVal : mat1.vertexVal;
                    }

                    const bitmask = (vTL === overlayVal ? 1 : 0) | (vTR === overlayVal ? 2 : 0) | (vBL === overlayVal ? 4 : 0) | (vBR === overlayVal ? 8 : 0);
                    const m = pairwiseAT.mapping;
                    const rawEntry = m[DUALGRID_KEYS[bitmask]] || m.grid_0 || firstMappingEntry(m);
                    const entry = resolveSlotEntry(rawEntry, col, row);
                    if (entry) {
                        return {
                            tx: entry.tx,
                            ty: entry.ty,
                            tilesetId: pairwiseAT.tilesetId,
                            autotileId: pairwiseAT.id
                        };
                    }
                }
            }

            // Sub-case 2A-Overlay: Exactly 2 materials connected by a direct 15-Tile Overlay autotile
            if (uniqueCount === 2 && _materialsScratch.length === 2) {
                const mLow = _materialsScratch[0];
                const mHigh = _materialsScratch[1];
                const nLow = String(mLow.name || '').toLowerCase();
                const nHigh = String(mHigh.name || '').toLowerCase();
                const directOverlayAT = (state.autotiles || []).find(a => {
                    if (!a || (a.mode !== 'overlay_dualgrid' && !a.isOverlayMode)) return false;
                    const am1 = String(a.mat1Name || '').toLowerCase();
                    const am2 = String(a.mat2Name || '').toLowerCase();
                    return (am1 === nLow && am2 === nHigh) || (am1 === nHigh && am2 === nLow);
                });
                if (directOverlayAT && directOverlayAT.mapping) {
                    const am2 = String(directOverlayAT.mat2Name || '').toLowerCase();
                    const baseMat = (am2 === nHigh) ? mLow : mHigh;
                    const overMat = (am2 === nHigh) ? mHigh : mLow;
                    const overVal = overMat.vertexVal;
                    const bitmask = (vTL === overVal ? 1 : 0) | (vTR === overVal ? 2 : 0) | (vBL === overVal ? 4 : 0) | (vBR === overVal ? 8 : 0);
                    const mapObj = directOverlayAT.mapping;
                    const baseRaw = mapObj.grid_0;
                    const baseEntry = baseRaw ? resolveSlotEntry(baseRaw, col, row) : null;
                    const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
                    const baseTsId = (baseMat && baseMat.tilesetId) || directOverlayAT.tilesetId || (activeTs ? activeTs.id : '');
                    const overRaw = mapObj[DUALGRID_KEYS[bitmask]] || mapObj.grid_15 || firstMappingEntry(mapObj);
                    const overEntry = resolveSlotEntry(overRaw, col, row);
                    const res = {
                        tx: baseEntry ? baseEntry.tx : ((baseMat && baseMat.tx) || 0),
                        ty: baseEntry ? baseEntry.ty : ((baseMat && baseMat.ty) || 0),
                        tilesetId: baseTsId,
                        autotileId: directOverlayAT.id,
                        overlays: []
                    };
                    if (overEntry && bitmask > 0) {
                        res.overlays.push({
                            tx: overEntry.tx,
                            ty: overEntry.ty,
                            tilesetId: directOverlayAT.tilesetId,
                            autotileId: directOverlayAT.id
                        });
                    }
                    return res;
                }
            }

            // Check whether ALL higher-priority materials in this multi-material junction have genuine
            // transparent-cutout 15-Tile Alpha Overlay autotiles (`autotileHasTransparentCutout(a) === true`).
            // If an `overlay_dualgrid` autotile uses 100% opaque tiles (e.g. `alpha_ground_set.png`), stacking
            // it over a third material would paint opaque base pixels over neighbors—so fall through to Sub-case 2C
            // (`isDualGridComposite: true` 16x16 sub-quadrant stitching) instead!
            let hasOverlayAutotile = _materialsScratch.length >= 2;
            for (let i = 1; i < _materialsScratch.length; i++) {
                const overMat = _materialsScratch[i];
                const overName = String(overMat.name || '').toLowerCase();
                const hasCutout = (state.autotiles || []).some(a =>
                    a && (a.mode === 'overlay_dualgrid' || a.isOverlayMode) &&
                    ((a.mat2Name && String(a.mat2Name).toLowerCase() === overName) ||
                     a.overlayMaterialId === overMat.id) &&
                    autotileHasTransparentCutout(a)
                );
                if (!hasCutout) {
                    hasOverlayAutotile = false;
                    break;
                }
            }

            // Sub-case 2B: Layered Alpha Overlay Composite System (supports 2, 3, or 4 materials!)
            if (hasOverlayAutotile && _materialsScratch.length >= 2) {
                const baseMat = _materialsScratch[0];
                const baseNameLower = String((baseMat && baseMat.name) || '').toLowerCase();
                const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
                const baseTsId = (baseMat && baseMat.tilesetId) || (at ? at.tilesetId : (activeTs ? activeTs.id : ''));

                let resultTile = {
                    tx: (baseMat && baseMat.tx) || 0,
                    ty: (baseMat && baseMat.ty) || 0,
                    tilesetId: baseTsId,
                    autotileId: at ? at.id : undefined,
                    overlays: []
                };

                for (let i = 1; i < _materialsScratch.length; i++) {
                    const overMat = _materialsScratch[i];
                    const overName = String(overMat.name || '').toLowerCase();
                    const overVal = overMat.vertexVal;

                    const overlayAT = (state.autotiles || []).find(a =>
                        a && (a.mode === 'overlay_dualgrid' || a.isOverlayMode) &&
                        (a.mat1Name && String(a.mat1Name).toLowerCase() === baseNameLower) &&
                        ((a.mat2Name && String(a.mat2Name).toLowerCase() === overName) ||
                         a.overlayMaterialId === overMat.id) &&
                        autotileHasTransparentCutout(a)
                    ) || (state.autotiles || []).find(a =>
                        a && (a.mode === 'overlay_dualgrid' || a.isOverlayMode) &&
                        ((a.mat2Name && String(a.mat2Name).toLowerCase() === overName) ||
                         a.overlayMaterialId === overMat.id) &&
                        autotileHasTransparentCutout(a)
                    );

                    if (overlayAT && overlayAT.mapping) {
                        const bitmask = (vTL === overVal ? 1 : 0) | (vTR === overVal ? 2 : 0) | (vBL === overVal ? 4 : 0) | (vBR === overVal ? 8 : 0);
                        const m = overlayAT.mapping;
                        const rawEntry = m[DUALGRID_KEYS[bitmask]] || m.grid_15 || m.grid_0 || firstMappingEntry(m);
                        const entry = resolveSlotEntry(rawEntry, col, row);

                        if (entry) {
                            if (bitmask === 15 && !autotileGrid15HasTransparentCutout(overlayAT)) {
                                resultTile = {
                                    tx: entry.tx,
                                    ty: entry.ty,
                                    tilesetId: overlayAT.tilesetId,
                                    autotileId: overlayAT.id,
                                    overlays: []
                                };
                            } else if (bitmask > 0) {
                                resultTile.overlays.push({
                                    tx: entry.tx,
                                    ty: entry.ty,
                                    tilesetId: overlayAT.tilesetId,
                                    autotileId: overlayAT.id
                                });
                            }
                        }
                    }
                }
                return resultTile;
            }

            // Sub-case 2C: Multi-material sub-quadrant junction (3/4 materials, or 2 materials without direct pair)
            const domMat = _materialsScratch[_materialsScratch.length - 1] || _materialsScratch[0];
            const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
            const tsId = (domMat && domMat.tilesetId) || (activeTs ? activeTs.id : '');
            return {
                tx: (domMat && domMat.tx) || 0,
                ty: (domMat && domMat.ty) || 0,
                tilesetId: tsId,
                autotileId: at ? at.id : undefined,
                isDualGridComposite: true
            };
        }

        return null;
    }

    /**
     * Resolves Dual-Grid 4-corner vertex state + decoupled 2.5D `elevationVertices` (`cliff_6x5`)
     * depth-sorted overlays for cell at `(col, row)`.
     */
    function getDualGridTileForCell(layerIndex, col, row, autotileId) {
        ensureCaches();
        const at = autotileId ? _autotileById.get(autotileId) : null;
        const layer = (typeof layerIndex === 'object' && layerIndex !== null) ? layerIndex : state.mapLayers[layerIndex];
        if (!layer) return null;

        const groundResult = resolveFlatDualGridTile(layer, col, row, at);
        const compositor = root.TileWeaver.overlayCompositor;
        if (compositor && typeof compositor.composeCellOverlays === 'function') {
            const composedOvs = compositor.composeCellOverlays(layer, col, row, groundResult);
            if (composedOvs && composedOvs.length > 0) {
                if (!groundResult) {
                    return {
                        tx: -1,
                        ty: -1,
                        isOverlayOnly: true,
                        tilesetId: composedOvs[0].tilesetId,
                        autotileId: composedOvs[0].autotileId,
                        overlays: composedOvs
                    };
                }
                return Object.assign({}, groundResult, { overlays: composedOvs });
            }
            return groundResult;
        }

        const cliffElev = root.TileWeaver.cliffElevation;

        if (
            Array.isArray(layer.elevationVertices) &&
            layer.elevationVertices.length > 0 &&
            cliffElev &&
            typeof cliffElev.resolveCliffOverlaysForCell === 'function'
        ) {
            const cliffOverlays = cliffElev.resolveCliffOverlaysForCell(layer, col, row, groundResult);
            if (cliffOverlays && cliffOverlays.length > 0) {
                if (!groundResult) {
                    return {
                        tx: -1,
                        ty: -1,
                        isOverlayOnly: true,
                        tilesetId: cliffOverlays[0].tilesetId,
                        autotileId: cliffOverlays[0].autotileId,
                        overlays: cliffOverlays
                    };
                }
                const mergedOverlays = Array.isArray(groundResult.overlays) && groundResult.overlays.length > 0
                    ? groundResult.overlays.concat(cliffOverlays)
                    : cliffOverlays;
                return Object.assign({}, groundResult, { overlays: mergedOverlays });
            }
        }

        return groundResult;
    }

    /**
     * Selects tile variation from slot entry using Smart-Anchor probability thresholds
     * and deterministic spatial hash.
     */
    function resolveSlotEntry(rawEntry, col, row, distributionMode = 'uniform') {
        if (!rawEntry) return null;
        if (Array.isArray(rawEntry)) {
            if (rawEntry.length === 0) return null;
            if (rawEntry.length === 1) return rawEntry[0];

            let seed;
            if (distributionMode === 'organic') {
                const surfEng = root.TileWeaver.surfaceVariationEngine;
                if (surfEng && typeof surfEng.sampleSmoothWearNoise === 'function') {
                    seed = surfEng.sampleSmoothWearNoise(col, row, 0, 6);
                } else {
                    // Fallback smooth bilinear 2D value noise (avoids high-frequency sin-wrap distortion)
                    const inv = 1.0 / 6.0;
                    const gx = col * inv, gy = row * inv;
                    const x0 = Math.floor(gx), y0 = Math.floor(gy);
                    const fx = gx - x0, fy = gy - y0;
                    const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
                    const h2 = (x, y) => Math.abs(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1.0;
                    const nx0 = h2(x0, y0) + (h2(x0 + 1, y0) - h2(x0, y0)) * ux;
                    const nx1 = h2(x0, y0 + 1) + (h2(x0 + 1, y0 + 1) - h2(x0, y0 + 1)) * ux;
                    seed = Math.min(0.999999, Math.max(0, 0.5 + ((nx0 + (nx1 - nx0) * uy) - 0.5) * 1.35));
                }
            } else {
                seed = Math.abs(Math.sin(col * 12.9898 + row * 78.233) * 43758.5453) % 1.0;
            }

            let hasRates = false;
            for (let i = 0; i < rawEntry.length; i++) {
                if (rawEntry[i] && typeof rawEntry[i].rate === 'number') {
                    hasRates = true;
                    break;
                }
            }

            if (hasRates) {
                let decoratorSum = 0;
                for (let i = 1; i < rawEntry.length; i++) {
                    decoratorSum += Math.max(0, parseFloat(rawEntry[i].rate) || 0);
                }
                const baseThreshold = Math.max(0, 100 - decoratorSum) / 100.0;
                if (seed < baseThreshold) return rawEntry[0];

                let cumulative = baseThreshold;
                for (let i = 1; i < rawEntry.length; i++) {
                    cumulative += Math.max(0, parseFloat(rawEntry[i].rate) || 0) / 100.0;
                    if (seed <= cumulative) return rawEntry[i];
                }
                return rawEntry[0];
            }

            let totalWeight = 0;
            for (let i = 0; i < rawEntry.length; i++) {
                totalWeight += (rawEntry[i] && rawEntry[i].weight) || 100;
            }
            let accum = 0;
            for (let i = 0; i < rawEntry.length; i++) {
                accum += ((rawEntry[i] && rawEntry[i].weight) || 100) / (totalWeight || 1);
                if (seed <= accum) return rawEntry[i];
            }
            return rawEntry[0];
        }
        return rawEntry;
    }

    /**
     * Re-evaluates autotile mapping for cell at (col, row) and updates `{ tx, ty, tilesetId, overlays, isDualGridComposite }`.
     */
    function updateAutotileCell(layerIndex, col, row) {
        if (col < 0 || col >= state.mapWidth || row < 0 || row >= state.mapHeight) return;
        const layer = state.mapLayers[layerIndex];
        if (!layer || !layer.data || !layer.data[row]) return;
        const cell = layer.data[row][col];
        const cliffElev = root.TileWeaver.cliffElevation;
        const compositor = root.TileWeaver.overlayCompositor;

        if (cell && cell.isOverlayOnly && !cell.isPortalMaskedWall) {
            if (compositor && typeof compositor.syncLayerCellWithOverlays === 'function') {
                compositor.syncLayerCellWithOverlays(layerIndex, layer, col, row, false);
                return;
            }
            if (cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function') {
                const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, col, row, null);
                if (cliffOvs && cliffOvs.length > 0) {
                    cell.overlays = cliffOvs;
                    cell.tilesetId = cliffOvs[0].tilesetId || cell.tilesetId;
                    cell.autotileId = cliffOvs[0].autotileId || cell.autotileId;
                } else {
                    layer.data[row][col] = null;
                }
            }
            return;
        }

        if (cell && cell.autotileId && !cell.isStaticAutotile) {
            ensureCaches();
            const at = _autotileById.get(cell.autotileId);
            const isDual = at && (at.mode === 'dualgrid' || at.mode === 'overlay_dualgrid' || at.isOverlayMode);
            const sub = isDual
                ? getDualGridTileForCell(layerIndex, col, row, cell.autotileId)
                : getAutotileTileForCell(layerIndex, col, row, cell.autotileId);

            if (sub) {
                cell.tx = sub.tx;
                cell.ty = sub.ty;
                if (sub.tilesetId) cell.tilesetId = sub.tilesetId;
                if (sub.isDualGridComposite) {
                    cell.isDualGridComposite = true;
                } else {
                    delete cell.isDualGridComposite;
                }
                if (sub.isOverlayOnly) {
                    cell.isOverlayOnly = true;
                } else {
                    delete cell.isOverlayOnly;
                }
                if (sub.isPortalMaskedWall) {
                    cell.isPortalMaskedWall = true;
                } else {
                    delete cell.isPortalMaskedWall;
                }

                if (isDual) {
                    if (sub.overlays && sub.overlays.length > 0) {
                        cell.overlays = sub.overlays;
                    } else {
                        delete cell.overlays;
                    }
                } else if (compositor && typeof compositor.composeCellOverlays === 'function') {
                    const composedOvs = compositor.composeCellOverlays(layer, col, row, sub.isOverlayOnly ? null : cell);
                    if (composedOvs && composedOvs.length > 0) {
                        cell.overlays = composedOvs;
                    } else {
                        delete cell.overlays;
                    }
                } else if (cliffElev && typeof cliffElev.resolveCliffOverlaysForCell === 'function' && Array.isArray(layer.elevationVertices)) {
                    const cliffOvs = cliffElev.resolveCliffOverlaysForCell(layer, col, row, cell);
                    if (cliffOvs && cliffOvs.length > 0) {
                        cell.overlays = cliffOvs;
                    } else {
                        delete cell.overlays;
                    }
                } else if (sub.overlays && sub.overlays.length > 0) {
                    cell.overlays = sub.overlays;
                } else {
                    delete cell.overlays;
                }
            }
        }
    }

    /**
     * Composites a single 47-tile / 9-slice autotile cell using 4 independent sub-quadrants (TL, TR, BL, BR).
     */
    function drawAutotileCellSubQuadrants(ctx, layerIndex, col, row, cell, ts) {
        if (!cell || !cell.autotileId || !ts || !ts.image) return false;
        ensureCaches();
        const at = _autotileById.get(cell.autotileId);
        if (
            !at ||
            !at.mapping ||
            at.mode === 'dualgrid' ||
            at.mode === 'overlay_dualgrid' ||
            at.isOverlayMode ||
            at.mode === 'cliff_6x5' ||
            at.isCliff ||
            at.mode === '16tile' ||
            at.mode === 'wall_9x3' ||
            at.mode === 'wall' ||
            at.isWall ||
            at.mode === '25tile'
        ) {
            return false;
        }

        const half = state.TILE_SIZE / 2;
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const m = at.mapping;
        const layer = state.mapLayers[layerIndex];
        if (!layer || !layer.data) return false;

        function sameAT(c, r) {
            if (c < 0 || c >= state.mapWidth || r < 0 || r >= state.mapHeight) return true;
            const rRow = layer.data[r];
            const targetCell = rRow ? rRow[c] : null;
            return !!(targetCell && targetCell.autotileId === cell.autotileId);
        }

        const n = sameAT(col, row - 1);
        const s = sameAT(col, row + 1);
        const w = sameAT(col - 1, row);
        const e = sameAT(col + 1, row);
        const nw = sameAT(col - 1, row - 1);
        const ne = sameAT(col + 1, row - 1);
        const sw = sameAT(col - 1, row + 1);
        const se = sameAT(col + 1, row + 1);

        const defaultTile = m.center || m.solid || firstMappingEntry(m);
        if (!defaultTile) return false;

        let rawTL = defaultTile;
        if (!n && !w) rawTL = m.topLeft || rawTL;
        else if (!n && w) rawTL = m.top || rawTL;
        else if (n && !w) rawTL = m.left || rawTL;
        else if (n && w && !nw) rawTL = m.innerTL || m.center || rawTL;
        else rawTL = m.center || rawTL;

        let rawTR = defaultTile;
        if (!n && !e) rawTR = m.topRight || rawTR;
        else if (!n && e) rawTR = m.top || rawTR;
        else if (n && !e) rawTR = m.right || rawTR;
        else if (n && e && !ne) rawTR = m.innerTR || m.center || rawTR;
        else rawTR = m.center || rawTR;

        let rawBL = defaultTile;
        if (!s && !w) rawBL = m.bottomLeft || rawBL;
        else if (!s && w) rawBL = m.bottom || rawBL;
        else if (s && !w) rawBL = m.left || rawBL;
        else if (s && w && !sw) rawBL = m.innerBL || m.center || rawBL;
        else rawBL = m.center || rawBL;

        let rawBR = defaultTile;
        if (!s && !e) rawBR = m.bottomRight || rawBR;
        else if (!s && e) rawBR = m.bottom || rawBR;
        else if (s && !e) rawBR = m.right || rawBR;
        else if (s && e && !se) rawBR = m.innerBR || m.center || rawBR;
        else rawBR = m.center || rawBR;

        const qTL = resolveSlotEntry(rawTL, col, row);
        const qTR = resolveSlotEntry(rawTR, col, row);
        const qBL = resolveSlotEntry(rawBL, col, row);
        const qBR = resolveSlotEntry(rawBR, col, row);

        const drawSubQuad = (q, isRight, isBottom) => {
            if (!q || typeof q.tx !== 'number' || typeof q.ty !== 'number') return;
            const srcX = margin + q.tx * (state.TILE_SIZE + spacing) + (isRight ? half : 0);
            const srcY = margin + q.ty * (state.TILE_SIZE + spacing) + (isBottom ? half : 0);
            const destX = col * state.TILE_SIZE + (isRight ? half : 0);
            const destY = row * state.TILE_SIZE + (isBottom ? half : 0);
            ctx.drawImage(ts.image, srcX, srcY, half, half, destX, destY, half, half);
        };

        drawSubQuad(qTL, false, false);
        drawSubQuad(qTR, true, false);
        drawSubQuad(qBL, false, true);
        drawSubQuad(qBR, true, true);
        return true;
    }

    /**
     * Finds the registered pairwise autotile definition connecting matA and matB.
     * @param {Object} matA
     * @param {Object} matB
     * @param {boolean} [includeOverlayPairs=false] - Also match pairwise `overlay_dualgrid` definitions for 16x16 sub-quadrant corner stitching.
     */
    function findPairwiseAutotile(matA, matB, includeOverlayPairs = false) {
        if (!matA || !matB || matA.id === matB.id) return null;
        ensureCaches();
        const nameA = String(matA.name || '').toLowerCase();
        const nameB = String(matB.name || '').toLowerCase();
        if (!nameA || !nameB) return null;

        const matchesPair = (a) => {
            if (!a) return false;
            const m1 = a.mat1Name ? String(a.mat1Name).toLowerCase() : '';
            const m2 = a.mat2Name ? String(a.mat2Name).toLowerCase() : '';
            if (a.mode === 'dualgrid' && !a.isOverlayMode) {
                return (m1 === nameA && m2 === nameB) || (m1 === nameB && m2 === nameA);
            }
            if (includeOverlayPairs && (a.mode === 'overlay_dualgrid' || a.isOverlayMode)) {
                return (m1 === nameA && m2 === nameB) || (m1 === nameB && m2 === nameA);
            }
            return false;
        };

        if (state.activeAutotileId) {
            const activeCand = _autotileById.get(state.activeAutotileId);
            if (matchesPair(activeCand)) return activeCand;
        }

        const atArr = state.autotiles || [];
        for (let i = atArr.length - 1; i >= 0; i--) {
            if (matchesPair(atArr[i])) return atArr[i];
        }
        return null;
    }

    /**
     * Resolves the source tile coordinates and tileset for a single 16x16 quadrant (0=TL, 1=TR, 2=BL, 3=BR).
     */
    function resolveDualGridQuadrantTile(col, row, vTL, vTR, vBL, vBR, quadIndex) {
        const quadAnchorVal = (quadIndex === 0) ? vTL : (quadIndex === 1 ? vTR : (quadIndex === 2 ? vBL : vBR));
        const anchorMat = getMaterialByValFast(quadAnchorVal);
        if (!anchorMat) return null;

        let vHoriz, vVert, vDiag;
        if (quadIndex === 0) {
            vHoriz = vTR; vVert = vBL; vDiag = vBR;
        } else if (quadIndex === 1) {
            vHoriz = vTL; vVert = vBR; vDiag = vBL;
        } else if (quadIndex === 2) {
            vHoriz = vBR; vVert = vTL; vDiag = vTR;
        } else {
            vHoriz = vBL; vVert = vTR; vDiag = vTL;
        }

        let partnerVal = null;
        let isHorizTransition = false;
        let isVertTransition = false;

        if (vHoriz === quadAnchorVal && vVert === quadAnchorVal && vDiag === quadAnchorVal) {
            partnerVal = null;
        } else if (vHoriz === quadAnchorVal && vVert !== quadAnchorVal) {
            partnerVal = vVert;
            isVertTransition = true;
        } else if (vVert === quadAnchorVal && vHoriz !== quadAnchorVal) {
            partnerVal = vHoriz;
            isHorizTransition = true;
        } else if (vHoriz !== quadAnchorVal && vVert !== quadAnchorVal) {
            if (vHoriz === vVert) {
                partnerVal = vHoriz;
            } else if (vVert === vDiag) {
                partnerVal = vHoriz;
                isHorizTransition = true;
            } else if (vHoriz === vDiag) {
                partnerVal = vVert;
                isVertTransition = true;
            } else {
                const matHoriz = getMaterialByValFast(vHoriz);
                const matVert = getMaterialByValFast(vVert);
                const pairHoriz = findPairwiseAutotile(anchorMat, matHoriz, true);
                const pairVert = findPairwiseAutotile(anchorMat, matVert, true);
                if (pairHoriz && !pairVert) {
                    partnerVal = vHoriz;
                    isHorizTransition = true;
                } else if (pairVert && !pairHoriz) {
                    partnerVal = vVert;
                    isVertTransition = true;
                } else {
                    const prioHoriz = matHoriz ? (matHoriz.priority || 0) : 0;
                    const prioVert = matVert ? (matVert.priority || 0) : 0;
                    if (prioHoriz >= prioVert) {
                        partnerVal = vHoriz;
                        isHorizTransition = true;
                    } else {
                        partnerVal = vVert;
                        isVertTransition = true;
                    }
                }
            }
        } else if (vDiag !== quadAnchorVal) {
            partnerVal = vDiag;
        }

        const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];

        if (partnerVal === null) {
            const tsId = anchorMat.tilesetId || (activeTs ? activeTs.id : '');
            return { tx: anchorMat.tx || 0, ty: anchorMat.ty || 0, tilesetId: tsId };
        }

        const partnerMat = getMaterialByValFast(partnerVal);
        if (!partnerMat) {
            return { tx: anchorMat.tx || 0, ty: anchorMat.ty || 0, tilesetId: anchorMat.tilesetId || (activeTs ? activeTs.id : '') };
        }

        const pairAT = findPairwiseAutotile(anchorMat, partnerMat, true);
        if (pairAT && pairAT.mapping) {
            let overlayVal = partnerVal;
            const nameAnchor = String(anchorMat.name || '').toLowerCase();
            if (pairAT.mat2Name) {
                overlayVal = (nameAnchor === String(pairAT.mat2Name).toLowerCase()) ? quadAnchorVal : partnerVal;
            } else if (pairAT.mat1Name) {
                overlayVal = (nameAnchor === String(pairAT.mat1Name).toLowerCase()) ? partnerVal : quadAnchorVal;
            }

            let bitmask = 0;
            if (isHorizTransition) {
                const col0Val = (quadIndex === 0 || quadIndex === 1) ? vTL : vBL;
                const col1Val = (quadIndex === 0 || quadIndex === 1) ? vTR : vBR;
                const isCol0Overlay = (col0Val === overlayVal);
                const isCol1Overlay = (col1Val === overlayVal);
                bitmask = (isCol0Overlay ? 1 : 0) | (isCol1Overlay ? 2 : 0) | (isCol0Overlay ? 4 : 0) | (isCol1Overlay ? 8 : 0);
            } else if (isVertTransition) {
                const row0Val = (quadIndex === 0 || quadIndex === 2) ? vTL : vTR;
                const row1Val = (quadIndex === 0 || quadIndex === 2) ? vBL : vBR;
                const isRow0Overlay = (row0Val === overlayVal);
                const isRow1Overlay = (row1Val === overlayVal);
                bitmask = (isRow0Overlay ? 1 : 0) | (isRow0Overlay ? 2 : 0) | (isRow1Overlay ? 4 : 0) | (isRow1Overlay ? 8 : 0);
            } else {
                bitmask = (vTL === overlayVal ? 1 : 0) | (vTR === overlayVal ? 2 : 0) | (vBL === overlayVal ? 4 : 0) | (vBR === overlayVal ? 8 : 0);
            }

            const m = pairAT.mapping;
            const rawEntry = m[DUALGRID_KEYS[bitmask]] || m.grid_0 || firstMappingEntry(m);
            const entry = resolveSlotEntry(rawEntry, col, row);
            if (entry) {
                return {
                    tx: entry.tx,
                    ty: entry.ty,
                    tilesetId: pairAT.tilesetId || (activeTs ? activeTs.id : '')
                };
            }
        }

        return {
            tx: anchorMat.tx || 0,
            ty: anchorMat.ty || 0,
            tilesetId: anchorMat.tilesetId || (activeTs ? activeTs.id : '')
        };
    }

    /**
     * Composites a Dual-Grid cell using 4 independent 16x16 sub-quadrants (TL, TR, BL, BR).
     * Strictly ignores static painted tiles, alpha-overlay cells, cliff walls, and non-dualgrid autotiles!
     */
    function drawDualGridCellSubQuadrants(ctx, layerIndex, col, row, cell, destOriginX = 0, destOriginY = 0) {
        if (!cell || cell.isOverlayOnly) return false;
        // [P0-2.1] Only block sub-quadrant ground stitching for non-composite flat alpha overlays;
        // allow 3/4-material `isDualGridComposite` ground junctions to render beneath 2.5D cliff overlays!
        if (!cell.isDualGridComposite && Array.isArray(cell.overlays) && cell.overlays.some(ov => ov && !ov.isCliffOverlay)) {
            return false;
        }
        if (cell.isStaticAutotile) return false;

        ensureCaches();

        // Guard: Static hand-painted tiles (no autotileId and no isDualGridComposite) must NEVER be hijacked by terrain!
        if (!cell.isDualGridComposite) {
            if (!cell.autotileId) return false;
            const cellAT = _autotileById.get(cell.autotileId);
            if (cellAT && cellAT.mode !== 'dualgrid' && !cellAT.isDualGrid) {
                return false;
            }
        }

        const layer = state.mapLayers[layerIndex];
        if (!layer || !layer.terrainVertices) return false;

        const vertices = layer.terrainVertices;
        if (row < 0 || row >= vertices.length - 1 || !vertices[0] || col < 0 || col >= vertices[0].length - 1) {
            return false;
        }

        const vTL = vertices[row][col];
        const vTR = vertices[row][col + 1];
        const vBL = vertices[row + 1][col];
        const vBR = vertices[row + 1][col + 1];

        if (vTL === vTR && vTR === vBL && vBL === vBR) {
            return false;
        }

        const uniqueCount = fillUniqueQuad(vTL, vTR, vBL, vBR, _quadUniqueBuf);

        // Guard: Do not overwrite 3D Cliff cells with flat ground sub-quadrants
        for (let i = 0; i < uniqueCount; i++) {
            const m = getMaterialByValFast(_quadUniqueBuf[i]);
            if (m && m.isCliff) return false;
        }

        if (uniqueCount === 2) {
            const mat1 = getMaterialByValFast(_quadUniqueBuf[0]);
            const mat2 = getMaterialByValFast(_quadUniqueBuf[1]);
            if (mat1 && mat2 && findPairwiseAutotile(mat1, mat2)) {
                return false;
            }
        }

        const half = state.TILE_SIZE / 2;
        const q0 = resolveDualGridQuadrantTile(col, row, vTL, vTR, vBL, vBR, 0);
        const q1 = resolveDualGridQuadrantTile(col, row, vTL, vTR, vBL, vBR, 1);
        const q2 = resolveDualGridQuadrantTile(col, row, vTL, vTR, vBL, vBR, 2);
        const q3 = resolveDualGridQuadrantTile(col, row, vTL, vTR, vBL, vBR, 3);

        const defaultTs = state.tilesets[state.activeTilesetIndex] || state.tilesets[0];
        const baseDestX = col * state.TILE_SIZE - destOriginX;
        const baseDestY = row * state.TILE_SIZE - destOriginY;

        const drawQuad = (q, offsetX, offsetY) => {
            if (!q) return;
            const ts = (q.tilesetId ? _tilesetById.get(q.tilesetId) : null) || defaultTs;
            if (!ts || !ts.image) return;

            const margin = ts.margin || 0;
            const spacing = ts.spacing || 0;
            const srcX = margin + q.tx * (state.TILE_SIZE + spacing) + offsetX;
            const srcY = margin + q.ty * (state.TILE_SIZE + spacing) + offsetY;
            ctx.drawImage(ts.image, srcX, srcY, half, half, baseDestX + offsetX, baseDestY + offsetY, half, half);
        };

        drawQuad(q0, 0, 0);
        drawQuad(q1, half, 0);
        drawQuad(q2, 0, half);
        drawQuad(q3, half, half);
        return true;
    }

    function ensureDedicatedCliffLayer() {
        return state.activeLayerIndex;
    }

    root.TileWeaver.autotile = {
        getAutotileTileForCell,
        getDualGridTileForCell,
        ensureDedicatedCliffLayer,
        updateAutotileCell,
        drawAutotileCellSubQuadrants,
        drawDualGridCellSubQuadrants,
        resolveDualGridQuadrantTile,
        findPairwiseAutotile,
        resolveSlotEntry,
        invalidateAutotileCaches
    };
})();

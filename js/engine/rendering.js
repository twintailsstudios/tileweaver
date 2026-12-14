/**
 * @fileoverview TileWeaver - Main Canvas Rendering Engine
 * @subsystem Canvas Rendering & Viewport Engine
 * @frameBudget < 1.5ms via Chunked 16x16 Offscreen Layer Caching, Windowed Backing Store & Event-Driven RAF
 * @coordinateSpace ScreenPX -> CanvasDPR -> ViewportPanZoom -> GridTileXY (col, row)
 * @stateInvariants Pure state reader; draws multi-layer stack from window.TileWeaver.state
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};
    if (typeof require === 'function' && !root.TileWeaver.objectInteraction) {
        try {
            const path = require('path');
            const fs = require('fs');
            const p = path.join(__dirname, 'objectInteractionEngine.js');
            if (fs.existsSync(p)) require(p);
        } catch (_) {}
    }

    const { state } = root.TileWeaver.stateModule;
    const constants = root.TileWeaver.constants || {};
    const REGION_HSLA = constants.REGION_HSLA || Array.from({ length: 256 }, (_, i) => `hsla(${(i * 45) % 360}, 80%, 50%, 0.3)`);

    let mapCanvas, mapCtx, tilesetCanvas, tilesetCtx;

    /** Maximum physical backing-store dimension (4096px = 64MB RGBA cap instead of 1GB+ on 500x500 maps) */
    const MAX_CANVAS_BACKING_PX = 4096;
    /** Chunk size in tiles for offscreen static layer caching (16x16 tiles = 512x512px @ 32px) */
    const CHUNK_TILES = 16;

    /** Virtual viewport window offset & world span when world pixel size exceeds MAX_CANVAS_BACKING_PX */
    let canvasOriginX = 0;
    let canvasOriginY = 0;
    let canvasWorldW = 0;
    let canvasWorldH = 0;
    let canvasRenderScale = 1;

    /** Per-layer chunk cache store: WeakMap<layerObj, { tileSize, mapW, mapH, chunks: Map<chunkKey, { canvas, ctx, dirty, hasAnim }> }> */
    let layerChunkCache = new WeakMap();

    /** RAF-coalesced render scheduler state */
    let isRenderScheduled = false;
    let isLoopRunning = false;
    let animTimerId = null;

    function initRenderingElements() {
        if (typeof document === 'undefined') return;
        mapCanvas = document.getElementById('map-canvas');
        if (mapCanvas) mapCtx = mapCanvas.getContext('2d', { alpha: true });

        tilesetCanvas = document.getElementById('tileset-canvas');
        if (tilesetCanvas) tilesetCtx = tilesetCanvas.getContext('2d', { alpha: true });
    }

    /**
     * Marks a specific 16x16 tile chunk (plus immediate neighbors, vertical cliff drop span, and tall foliage clump bleed) dirty.
     */
    function markLayerChunkDirty(layerIdxOrObj, col, row, radiusTiles = 2, southExtraTiles = 3) {
        const layer = (typeof layerIdxOrObj === 'object' && layerIdxOrObj !== null)
            ? layerIdxOrObj
            : (state.mapLayers && state.mapLayers[layerIdxOrObj]);
        if (!layer) return;

        const fcs = root.TileWeaver.foliageClumpScatter;
        const clumpRows = (fcs && typeof fcs.resolveMaxCanopyRowsAcrossState === 'function')
            ? fcs.resolveMaxCanopyRowsAcrossState(state, state.TILE_SIZE || 32)
            : 0;

        // When tall scattered clumps exist, an upper-layer road/wall edit or passability edit at `(col, row)` can
        // suppress/repel clumps on lower ground layers (`RT2-08`), and clumps rooted at `row` extend `clumpRows`
        // tiles NORTHWARD into `Chunk(cy - 1)` (`RT2-02`)!
        const targetLayers = (clumpRows > 0 && Array.isArray(state.mapLayers)) ? state.mapLayers : [layer];

        if (col === undefined || row === undefined) {
            for (let li = 0; li < targetLayers.length; li++) {
                const entry = targetLayers[li] ? layerChunkCache.get(targetLayers[li]) : null;
                if (entry) entry.chunks.forEach(ch => { ch.dirty = true; });
            }
            return;
        }

        const horizPad = clumpRows > 0 ? Math.max(radiusTiles, 3) : radiusTiles;
        const northPad = clumpRows > 0 ? Math.max(radiusTiles, clumpRows + 1) : radiusTiles;
        const southPad = Math.max(3, southExtraTiles || 3, clumpRows > 0 ? 2 : 0);
        const minCx = Math.max(0, Math.floor((col - horizPad) / CHUNK_TILES));
        const maxCx = Math.floor((col + horizPad) / CHUNK_TILES);
        const minCy = Math.max(0, Math.floor((row - northPad) / CHUNK_TILES));
        const maxCy = Math.floor((row + radiusTiles + southPad) / CHUNK_TILES);

        for (let li = 0; li < targetLayers.length; li++) {
            const entry = targetLayers[li] ? layerChunkCache.get(targetLayers[li]) : null;
            if (!entry) continue;
            for (let cy = minCy; cy <= maxCy; cy++) {
                for (let cx = minCx; cx <= maxCx; cx++) {
                    const ch = entry.chunks.get((cy << 16) | cx);
                    if (ch) ch.dirty = true;
                }
            }
        }
    }

    /**
     * Invalidates all cached offscreen layer chunks (e.g. on map import, undo restore, tileset swap/extrude).
     */
    function markAllChunksDirty() {
        layerChunkCache = new WeakMap();
    }

    /**
     * Updates virtual backing-store origin and zoom-aware world window when map world exceeds 4096px.
     */
    function syncVirtualCanvasWindow() {
        if (!mapCanvas) return;
        const tileSize = Math.max(1, state.TILE_SIZE || 32);
        const worldW = Math.max(1, (state.mapWidth || 1) * tileSize);
        const worldH = Math.max(1, (state.mapHeight || 1) * tileSize);
        const wrapper = typeof document !== 'undefined' ? document.getElementById('canvas-wrapper') : null;

        if (worldW <= MAX_CANVAS_BACKING_PX && worldH <= MAX_CANVAS_BACKING_PX) {
            canvasOriginX = 0;
            canvasOriginY = 0;
            canvasWorldW = worldW;
            canvasWorldH = worldH;
            canvasRenderScale = 1;
            let resized = false;
            if (mapCanvas.width !== worldW) { mapCanvas.width = worldW; resized = true; }
            if (mapCanvas.height !== worldH) { mapCanvas.height = worldH; resized = true; }
            if (resized) {
                mapCtx = mapCanvas.getContext('2d', { alpha: true });
                if (mapCtx) mapCtx.imageSmoothingEnabled = false;
            }
            if (mapCanvas.style) {
                mapCanvas.style.width = '';
                mapCanvas.style.height = '';
                mapCanvas.style.transform = '';
            }
            if (wrapper && wrapper.style) {
                wrapper.style.flexShrink = '0';
                wrapper.style.width = `${worldW}px`;
                wrapper.style.height = `${worldH}px`;
            }
            return;
        }

        // Zoom-aware virtualized backing store for massive maps (240x240 .. 500x500)
        const zoom = Math.max(0.05, state.zoomLevel || 1.0);
        // Quantize render scale so every tile (and half-tile sub-quadrant on even tile sizes) lands on exact integer pixels
        const quantBase = (tileSize % 2 === 0) ? Math.max(1, tileSize / 2) : tileSize;
        const scaleNum = zoom >= 1.0
            ? quantBase
            : Math.max(1, Math.min(quantBase, Math.ceil(zoom * quantBase)));
        canvasRenderScale = scaleNum / quantBase;

        const tileRenderPx = Math.max(1, Math.round(tileSize * canvasRenderScale));
        const maxWindowTiles = Math.max(1, Math.floor(MAX_CANVAS_BACKING_PX / tileRenderPx));
        const maxWindowWorldPx = maxWindowTiles * tileSize;

        canvasWorldW = Math.min(worldW, maxWindowWorldPx);
        canvasWorldH = Math.min(worldH, maxWindowWorldPx);

        const targetW = Math.max(1, Math.round(canvasWorldW * canvasRenderScale));
        const targetH = Math.max(1, Math.round(canvasWorldH * canvasRenderScale));

        let resized = false;
        if (mapCanvas.width !== targetW) { mapCanvas.width = targetW; resized = true; }
        if (mapCanvas.height !== targetH) { mapCanvas.height = targetH; resized = true; }
        if (resized) {
            mapCtx = mapCanvas.getContext('2d', { alpha: true });
            if (mapCtx) mapCtx.imageSmoothingEnabled = false;
        }

        if (wrapper && wrapper.style) {
            wrapper.style.flexShrink = '0';
            wrapper.style.width = `${worldW}px`;
            wrapper.style.height = `${worldH}px`;
        }

        const centerWorldX = (worldW / 2) - ((state.panX || 0) / zoom);
        const centerWorldY = (worldH / 2) - ((state.panY || 0) / zoom);

        const rawOriginX = Math.round((centerWorldX - canvasWorldW / 2) / tileSize) * tileSize;
        const rawOriginY = Math.round((centerWorldY - canvasWorldH / 2) / tileSize) * tileSize;

        canvasOriginX = Math.max(0, Math.min(worldW - canvasWorldW, rawOriginX));
        canvasOriginY = Math.max(0, Math.min(worldH - canvasWorldH, rawOriginY));

        if (mapCanvas.style) {
            mapCanvas.style.width = `${canvasWorldW}px`;
            mapCanvas.style.height = `${canvasWorldH}px`;
            mapCanvas.style.transform = (canvasOriginX !== 0 || canvasOriginY !== 0)
                ? `translate(${canvasOriginX}px, ${canvasOriginY}px)`
                : '';
        }
    }

    /**
     * Resizes map canvas dimensions and resets chunk caches when map dimensions change.
     */
    function resizeCanvases() {
        if (!mapCanvas || !mapCtx) initRenderingElements();
        markAllChunksDirty();
        if (mapCanvas) {
            syncVirtualCanvasWindow();
            if (mapCtx) mapCtx.imageSmoothingEnabled = false;
        }
        if (tilesetCtx) {
            tilesetCtx.imageSmoothingEnabled = false;
        }
    }

    /**
     * Draws a single tile with optional 2D canvas transformations (Flip H, Flip V, Rotation).
     */
    function drawTileTransformed(ctx, img, sourceX, sourceY, sourceW, sourceH, destX, destY, destW, destH, flipH, flipV, rotation) {
        if (!flipH && !flipV && !rotation) {
            ctx.drawImage(img, sourceX, sourceY, sourceW, sourceH, destX, destY, destW, destH);
            return;
        }

        ctx.save();
        const centerX = destX + destW / 2;
        const centerY = destY + destH / 2;
        ctx.translate(centerX, centerY);
        if (rotation) ctx.rotate((rotation * Math.PI) / 180);
        if (flipH || flipV) ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
        ctx.drawImage(img, sourceX, sourceY, sourceW, sourceH, -destW / 2, -destH / 2, destW, destH);
        ctx.restore();
    }

    /**
     * Normalizes Tiled / Collection object alignment strings (`'bottom-center'` -> `'bottomcenter'`)
     * and computes top-left `(drawX, drawY)` from origin `(originX, originY)` and `(destW, destH)`.
     */
    function computeAlignedOrigin(originX, originY, destW, destH, rawAlign) {
        const clean = String(rawAlign || 'bottomleft').toLowerCase().replace(/[-_\s]/g, '');
        if (clean === 'bottom' || clean === 'bottomcenter') {
            return { x: originX - destW / 2, y: originY - destH };
        }
        if (clean === 'bottomright') {
            return { x: originX - destW, y: originY - destH };
        }
        if (clean === 'left' || clean === 'centerleft' || clean === 'middleleft') {
            return { x: originX, y: originY - destH / 2 };
        }
        if (clean === 'center' || clean === 'middle') {
            return { x: originX - destW / 2, y: originY - destH / 2 };
        }
        if (clean === 'right' || clean === 'centerright' || clean === 'middleright') {
            return { x: originX - destW, y: originY - destH / 2 };
        }
        if (clean === 'topleft') {
            return { x: originX, y: originY };
        }
        if (clean === 'top' || clean === 'topcenter') {
            return { x: originX - destW / 2, y: originY };
        }
        if (clean === 'topright') {
            return { x: originX - destW, y: originY };
        }
        // Default Tiled GID origin: bottom-left
        return { x: originX, y: originY - destH };
    }

    /**
     * Returns true when object grid snapping is active either via the persistent
     * `state.objectSnapToGrid` HUD toggle or momentary `Shift` key hold.
     *
     * @param {boolean} [shiftOverride=false] - Optional raw `event.shiftKey` flag.
     * @returns {boolean}
     */
    function isObjectSnapEnabled(shiftOverride = false) {
        return Boolean(state.objectSnapToGrid || shiftOverride || state.isShiftPressed);
    }

    /**
     * Resolves the active pixel step size for object grid snapping (`TILE_SIZE` for `'full'`,
     * or `Math.max(1, Math.round(TILE_SIZE / 2))` for `'half'`).
     *
     * @returns {number}
     */
    function getObjectSnapStep() {
        const tileSize = Math.max(1, state.TILE_SIZE || 32);
        if (state.objectSnapStepMode === 'half') {
            return Math.max(1, Math.round(tileSize / 2));
        }
        return tileSize;
    }

    /**
     * Alignment-aware grid snapping for Collection of Images props, Tile Objects, and Vector Shapes.
     * Ensures objects with `'bottom-center'` or `'center'` anchors snap cleanly into tile cells
     * (odd tile spans anchor at cell centers `col * step + step/2`; even tile spans anchor on grid lines
     * `col * step`) instead of straddling halfway across adjacent columns, while `'bottomleft'` / `'topleft'`
     * objects align their bounding edges directly onto grid cell boundaries.
     *
     * @param {number} rawX - Cursor pixel X (`mode: 'place'`) or translated origin X (`mode: 'translate'`).
     * @param {number} rawY - Cursor pixel Y (`mode: 'place'`) or translated origin Y (`mode: 'translate'`).
     * @param {number} width - Visual width of the object in pixels.
     * @param {number} height - Visual height of the object in pixels.
     * @param {string} [rawAlign='bottomleft'] - Effective alignment string (`'bottom-center'`, `'bottomleft'`, `'topleft'`, etc.).
     * @param {Object} [options=null] - `{ mode: 'place' | 'translate', step, anchorOffsetX, anchorOffsetY, isPoint, isVectorShape }`.
     * @returns {{ x: number, y: number }} Snapped `{ x, y }` object origin in world pixels.
     */
    function snapObjectOriginToGrid(rawX, rawY, width, height, rawAlign, options = null) {
        const opts = options || {};
        const mode = opts.mode || 'translate';
        const step = Math.max(1, Number(opts.step) || getObjectSnapStep());
        const halfStep = Math.round(step / 2);
        const isSubGrid = state.objectSnapStepMode === 'half' && !opts.forceCellParity;
        const anchorOffX = Number(opts.anchorOffsetX) || 0;
        const anchorOffY = Number(opts.anchorOffsetY) || 0;

        if (opts.isPoint) {
            return {
                x: Math.round(rawX / step) * step,
                y: Math.round(rawY / step) * step
            };
        }

        const defaultAlign = opts.isVectorShape ? 'topleft' : 'bottomleft';
        const clean = String(rawAlign || defaultAlign).toLowerCase().replace(/[-_\s]/g, '');

        let hAlign = 'left';
        if (clean === 'bottom' || clean === 'bottomcenter' || clean === 'center' || clean === 'middle' || clean === 'top' || clean === 'topcenter') {
            hAlign = 'center';
        } else if (clean === 'bottomright' || clean === 'right' || clean === 'centerright' || clean === 'middleright' || clean === 'topright') {
            hAlign = 'right';
        }

        let vAlign = 'bottom';
        if (clean === 'topleft' || clean === 'top' || clean === 'topcenter' || clean === 'topright') {
            vAlign = 'top';
        } else if (clean === 'left' || clean === 'centerleft' || clean === 'middleleft' || clean === 'center' || clean === 'middle' || clean === 'right' || clean === 'centerright' || clean === 'middleright') {
            vAlign = 'center';
        }

        const objW = Math.max(1, Number(width) || (state.TILE_SIZE || 32));
        const objH = Math.max(1, Number(height) || (state.TILE_SIZE || 32));

        let snappedX;
        if (hAlign === 'left') {
            snappedX = (mode === 'place')
                ? (Math.floor(rawX / step) * step - anchorOffX)
                : (Math.round((rawX + anchorOffX) / step) * step - anchorOffX);
        } else if (hAlign === 'right') {
            snappedX = (mode === 'place')
                ? ((Math.floor(rawX / step) + 1) * step - anchorOffX)
                : (Math.round((rawX + anchorOffX) / step) * step - anchorOffX);
        } else {
            // Horizontally centered anchor ('bottom-center', 'center', 'top-center')
            const spanCols = Math.max(1, Math.round(objW / step));
            if (isSubGrid || (spanCols % 2 === 0)) {
                snappedX = (mode === 'place')
                    ? (Math.round(rawX / step) * step - anchorOffX)
                    : (Math.round((rawX + anchorOffX) / step) * step - anchorOffX);
            } else {
                snappedX = (mode === 'place')
                    ? (Math.floor(rawX / step) * step + halfStep - anchorOffX)
                    : (Math.round(((rawX + anchorOffX) - halfStep) / step) * step + halfStep - anchorOffX);
            }
        }

        let snappedY;
        if (vAlign === 'top') {
            snappedY = (mode === 'place')
                ? (Math.floor(rawY / step) * step - anchorOffY)
                : (Math.round((rawY + anchorOffY) / step) * step - anchorOffY);
        } else if (vAlign === 'bottom') {
            snappedY = (mode === 'place')
                ? ((Math.floor(rawY / step) + 1) * step - anchorOffY)
                : (Math.round((rawY + anchorOffY) / step) * step - anchorOffY);
        } else {
            // Vertically centered anchor ('center', 'center-left', 'center-right')
            const spanRows = Math.max(1, Math.round(objH / step));
            if (isSubGrid || (spanRows % 2 === 0)) {
                snappedY = (mode === 'place')
                    ? (Math.round(rawY / step) * step - anchorOffY)
                    : (Math.round((rawY + anchorOffY) / step) * step - anchorOffY);
            } else {
                snappedY = (mode === 'place')
                    ? (Math.floor(rawY / step) * step + halfStep - anchorOffY)
                    : (Math.round(((rawY + anchorOffY) - halfStep) / step) * step + halfStep - anchorOffY);
            }
        }

        return {
            x: Math.round(snappedX),
            y: Math.round(snappedY)
        };
    }

    /**
     * Renders a tileset onto a palette canvas without reallocating GPU backing stores on unchanged dimensions.
     */
    function renderTilesetOnCanvas(canvas, ts, zoom = 1.0) {
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: true });
        if (!ctx) return;

        if (!ts || !ts.image) {
            if (canvas.width !== 260) canvas.width = 260;
            if (canvas.height !== 180) canvas.height = 180;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#cbd5e1';
            ctx.font = 'bold 12px sans-serif';
            ctx.textAlign = 'center';
            ctx.fillText('No tileset loaded', 130, 82);
            ctx.font = '11px sans-serif';
            ctx.fillStyle = '#94a3b8';
            ctx.fillText('Upload a PNG or Load Starter Demo', 130, 104);
            return;
        }

        const img = ts.image;
        const scaledW = Math.max(1, Math.round(img.width * zoom));
        const scaledH = Math.max(1, Math.round(img.height * zoom));

        // Guard: Only resize backing store when dimensions actually change (eliminates 250x/sec GPU resets!)
        if (canvas.width !== scaledW) canvas.width = scaledW;
        if (canvas.height !== scaledH) canvas.height = scaledH;
        ctx.imageSmoothingEnabled = false;

        ctx.clearRect(0, 0, scaledW, scaledH);
        ctx.drawImage(img, 0, 0, img.width, img.height, 0, 0, scaledW, scaledH);

        const margin = (ts.margin || 0) * zoom;
        const spacing = (ts.spacing || 0) * zoom;
        const tileSizeScaled = (state.TILE_SIZE || 32) * zoom;
        const step = tileSizeScaled + spacing;

        // Batched single-draw-call grid lines
        if (step > 0.5) {
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.25)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            for (let x = margin; x <= scaledW; x += step) {
                const px = Math.round(x) + 0.5;
                ctx.moveTo(px, 0);
                ctx.lineTo(px, scaledH);
            }
            for (let y = margin; y <= scaledH; y += step) {
                const py = Math.round(y) + 0.5;
                ctx.moveTo(0, py);
                ctx.lineTo(scaledW, py);
            }
            ctx.stroke();
        }

        if (state.tilesetHoverCoord && state.tilesetHoverCoord.col >= 0 && state.tilesetHoverCoord.row >= 0) {
            const hx = margin + state.tilesetHoverCoord.col * step;
            const hy = margin + state.tilesetHoverCoord.row * step;
            ctx.strokeStyle = '#60a5fa';
            ctx.lineWidth = Math.max(1.5, Math.round(1.5 * zoom));
            ctx.strokeRect(hx, hy, tileSizeScaled, tileSizeScaled);
            ctx.fillStyle = 'rgba(96, 165, 250, 0.2)';
            ctx.fillRect(hx, hy, tileSizeScaled, tileSizeScaled);
        }

        if (state.currentTool !== 'erase' && state.currentTool !== 'passability' && state.currentTool !== 'region') {
            const sx = margin + state.selectedStamp.col * step;
            const sy = margin + state.selectedStamp.row * step;
            const sw = state.selectedStamp.width * tileSizeScaled + (state.selectedStamp.width - 1) * spacing;
            const sh = state.selectedStamp.height * tileSizeScaled + (state.selectedStamp.height - 1) * spacing;

            ctx.strokeStyle = '#ef4444';
            ctx.lineWidth = Math.max(2, Math.round(2 * zoom));
            ctx.strokeRect(sx, sy, sw, sh);
            ctx.fillStyle = 'rgba(239, 68, 68, 0.25)';
            ctx.fillRect(sx, sy, sw, sh);
        }
    }

    /**
     * Draws active tileset onto visible palette canvases only (skipping hidden popout/collapsed dock).
     */
    function drawTileset() {
        if (typeof document === 'undefined') return;
        const ts = (state.tilesets && state.tilesets[state.activeTilesetIndex]) || (state.tilesets && state.tilesets[0]) || null;
        const zoom = state.tilesetZoom || 1.0;

        const sidebarCanvas = document.getElementById('tileset-canvas');
        if (sidebarCanvas) renderTilesetOnCanvas(sidebarCanvas, ts, zoom);

        if (state.isTilesetPopoutOpen) {
            const popoutCanvas = document.getElementById('popout-tileset-canvas');
            if (popoutCanvas) renderTilesetOnCanvas(popoutCanvas, ts, zoom);
        }

        if (state.isTilesetDockOpen !== false && !state.isTilesetDockCollapsed) {
            const dockCanvas = document.getElementById('dock-tileset-canvas');
            if (dockCanvas) renderTilesetOnCanvas(dockCanvas, ts, zoom);
        }
    }

    /**
     * Draws depth-sorted `cell.overlays[]` (alpha ground transitions, 2.5D `6x5` cliff walls/rims,
     * `halfCrop: 'left' | 'right'` mixed drops, `subQuads` elevated ground junctions, and animated overlays)
     * using each overlay's own transform flags (`[P0-2.1]`).
     */
    function drawCellOverlays(targetCtx, overlays, destX, destY, tileSize, defaultTs, tilesetMap, animTileMap, now, passFilter = 'all', hostTile = null, layerHostsGround = false, hostLayer = null, col = -1, row = -1) {
        if (!Array.isArray(overlays) || overlays.length === 0) return;
        const halfTile = Math.floor(tileSize / 2);
        const remTile = tileSize - halfTile;
        const cliffTrans = root.TileWeaver.cliffTransitions;
        const wallPortals = root.TileWeaver.wallPortals;
        const compositor = root.TileWeaver.overlayCompositor;
        const resolveOvTs = (tsId) => {
            if (tsId) {
                const hit = tilesetMap ? tilesetMap.get(tsId) : null;
                if (hit) return hit;
                if (cliffTrans && typeof cliffTrans.getCompanionTilesetById === 'function') {
                    const comp = cliffTrans.getCompanionTilesetById(tsId);
                    if (comp) return comp;
                }
                if (wallPortals && typeof wallPortals.getCompanionTilesetById === 'function') {
                    const pComp = wallPortals.getCompanionTilesetById(tsId);
                    if (pComp) return pComp;
                }
            }
            return defaultTs;
        };

        for (let oi = 0; oi < overlays.length; oi++) {
            const ov = overlays[oi];
            if (!ov) continue;
            if (passFilter !== 'all' && compositor && typeof compositor.shouldRenderOverlayUnderBase === 'function') {
                const isUnder = compositor.shouldRenderOverlayUnderBase(hostTile, ov, layerHostsGround, hostLayer, col, row);
                if (passFilter === 'underBase' && !isUnder) continue;
                if (passFilter === 'overBase' && isUnder) continue;
            }

            // Elevated 3/4-material sub-quadrant junction painted on top of a plateau
            if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4) {
                for (let qi = 0; qi < 4; qi++) {
                    const q = ov.subQuads[qi];
                    if (!q) continue;
                    const qTs = resolveOvTs(q.tilesetId);
                    if (!qTs || !qTs.image) continue;
                    const qM = qTs.margin || 0;
                    const qS = qTs.spacing || 0;
                    const qTw = qTs.tilewidth || tileSize;
                    const qTh = qTs.tileheight || tileSize;
                    const halfSrcW = Math.floor(qTw / 2);
                    const halfSrcH = Math.floor(qTh / 2);
                    const isRight = Boolean(qi & 1);
                    const isBottom = Boolean(qi & 2);
                    const offX = isRight ? halfTile : 0;
                    const offY = isBottom ? halfTile : 0;
                    const srcOffX = isRight ? halfSrcW : 0;
                    const srcOffY = isBottom ? halfSrcH : 0;
                    targetCtx.drawImage(
                        qTs.image,
                        qM + (q.tx || 0) * (qTw + qS) + srcOffX,
                        qM + (q.ty || 0) * (qTh + qS) + srcOffY,
                        isRight ? (qTw - halfSrcW) : halfSrcW,
                        isBottom ? (qTh - halfSrcH) : halfSrcH,
                        destX + offX, destY + offY,
                        isRight ? remTile : halfTile,
                        isBottom ? remTile : halfTile
                    );
                }
                continue;
            }

            let ovTx = ov.tx || 0;
            let ovTy = ov.ty || 0;
            let ovTs = resolveOvTs(ov.tilesetId);

            if (ov.animTileId && animTileMap) {
                const anim = animTileMap.get(ov.animTileId);
                if (anim && Array.isArray(anim.frames) && anim.frames.length > 0) {
                    const dur = anim.frameDurationMs || 250;
                    const frameIdx = Math.floor((now || 0) / dur) % anim.frames.length;
                    const activeFrame = anim.frames[frameIdx];
                    if (activeFrame) {
                        ovTx = activeFrame.tx || 0;
                        ovTy = activeFrame.ty || 0;
                    }
                    if (anim.tilesetId && tilesetMap && tilesetMap.get(anim.tilesetId)) {
                        ovTs = tilesetMap.get(anim.tilesetId);
                    }
                }
            }

            if (!ovTs || !ovTs.image) continue;
            const ovMargin = ovTs.margin || 0;
            const ovSpacing = ovTs.spacing || 0;
            const ovTw = ovTs.tilewidth || tileSize;
            const ovTh = ovTs.tileheight || tileSize;
            const ovSrcX = ovMargin + ovTx * (ovTw + ovSpacing);
            const ovSrcY = ovMargin + ovTy * (ovTh + ovSpacing);
            const halfSrcW = Math.floor(ovTw / 2);

            if (ov.halfCrop === 'left') {
                drawTileTransformed(
                    targetCtx, ovTs.image,
                    ovSrcX, ovSrcY, halfSrcW, ovTh,
                    destX, destY, halfTile, tileSize,
                    Boolean(ov.flipH), Boolean(ov.flipV), ov.rotation || 0
                );
            } else if (ov.halfCrop === 'right') {
                drawTileTransformed(
                    targetCtx, ovTs.image,
                    ovSrcX + halfSrcW, ovSrcY, ovTw - halfSrcW, ovTh,
                    destX + halfTile, destY, remTile, tileSize,
                    Boolean(ov.flipH), Boolean(ov.flipV), ov.rotation || 0
                );
            } else {
                drawTileTransformed(
                    targetCtx, ovTs.image,
                    ovSrcX, ovSrcY, ovTw, ovTh,
                    destX, destY, tileSize, tileSize,
                    Boolean(ov.flipH), Boolean(ov.flipV), ov.rotation || 0
                );
            }
        }
    }

    /**
     * Renders a rectangular tile region `[c0..c1, r0..r1]` of a `tilelayer` onto `targetCtx`
     * with pixel origin `(originPxX, originPxY)`.
     */
    function renderTileLayerRegion(targetCtx, layerIndex, layer, c0, r0, c1, r1, originPxX, originPxY, tilesetMap, defaultTileset, animTileMap, now, skipScatteredClumps = false) {
        if (!layer || !layer.data) return;
        const tileSize = state.TILE_SIZE || 32;
        const autotileApi = root.TileWeaver.autotile;
        const drawDualSub = autotileApi && autotileApi.drawDualGridCellSubQuadrants;
        const drawAutoSub = autotileApi && autotileApi.drawAutotileCellSubQuadrants;
        const cliffElev = root.TileWeaver.cliffElevation;
        const compositor = root.TileWeaver.overlayCompositor;
        const layerHostsGround = Boolean(cliffElev && typeof cliffElev.layerHostsGroundTerrain === 'function' && cliffElev.layerHostsGroundTerrain(layer));

        for (let y = r0; y <= r1; y++) {
            const row = layer.data[y];
            if (!row) continue;
            for (let x = c0; x <= c1; x++) {
                const tile = row[x];
                if (!tile) continue;

                const destX = x * tileSize - originPxX;
                const destY = y * tileSize - originPxY;

                // 0. Overlay-only cell (e.g. 2.5D cliff wall/rim cast onto an empty upper-layer cell)
                if (tile.isOverlayOnly || tile.tx < 0 || tile.ty < 0) {
                    if (tile.overlays) {
                        const fbTs = (tile.tilesetId ? tilesetMap.get(tile.tilesetId) : null) || defaultTileset;
                        drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, fbTs, tilesetMap, animTileMap, now);
                    }
                    continue;
                }

                // 1. Animated Tile
                if (tile.animTileId) {
                    const anim = animTileMap.get(tile.animTileId);
                    if (anim && anim.frames && anim.frames.length > 0) {
                        const dur = anim.frameDurationMs || 250;
                        const frameIdx = Math.floor(now / dur) % anim.frames.length;
                        const activeFrame = anim.frames[frameIdx];
                        const ts = (anim.tilesetId ? tilesetMap.get(anim.tilesetId) : null) || defaultTileset;

                        if (ts && ts.image) {
                            const margin = ts.margin || 0;
                            const spacing = ts.spacing || 0;
                            const srcX = margin + activeFrame.tx * (tileSize + spacing);
                            const srcY = margin + activeFrame.ty * (tileSize + spacing);
                            const splitUnder = Boolean(tile.overlays && compositor && compositor.cellHasUnderBaseOverlays(tile, layerHostsGround, layer, x, y));
                            if (splitUnder) {
                                drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now, 'underBase', tile, layerHostsGround, layer, x, y);
                            }
                            drawTileTransformed(
                                targetCtx, ts.image, srcX, srcY, tileSize, tileSize,
                                destX, destY, tileSize, tileSize,
                                tile.flipH, tile.flipV, tile.rotation
                            );
                            if (tile.overlays) {
                                drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now, splitUnder ? 'overBase' : 'all', tile, layerHostsGround, layer, x, y);
                            }
                            continue;
                        }
                    }
                }

                const ts = (tile.tilesetId ? tilesetMap.get(tile.tilesetId) : null) || defaultTileset;
                if (!ts || ts.isMissing) continue;

                // 2. Collection Prop on Tile Layer
                if (ts.isCollection && ts.images) {
                    const imgObj = ts.images.find(img => img && (img.id === tile.imageId || String(img.id) === String(tile.imageId)));
                    if (!imgObj || imgObj.isMissing || !imgObj.image) continue;
                    const imgEl = imgObj.image;
                    if (imgEl && imgEl.width > 0) {
                        const destW = imgObj.width || tileSize;
                        const destH = imgObj.height || tileSize;
                        let drawX = destX;
                        let drawY = destY;
                        const anchor = String(imgObj.anchor || 'bottom-center').toLowerCase().replace(/[-_\s]/g, '');

                        if (anchor === 'bottomcenter' || anchor === 'bottom') {
                            drawX = destX + (tileSize - destW) / 2 + (imgObj.anchorOffsetX || 0);
                            drawY = destY + tileSize - destH + (imgObj.anchorOffsetY || 0);
                        } else if (anchor === 'bottomleft') {
                            drawX = destX + (imgObj.anchorOffsetX || 0);
                            drawY = destY + tileSize - destH + (imgObj.anchorOffsetY || 0);
                        } else if (anchor === 'center' || anchor === 'middle') {
                            drawX = destX + (tileSize - destW) / 2 + (imgObj.anchorOffsetX || 0);
                            drawY = destY + (tileSize - destH) / 2 + (imgObj.anchorOffsetY || 0);
                        } else if (anchor === 'topcenter' || anchor === 'top') {
                            drawX = destX + (tileSize - destW) / 2 + (imgObj.anchorOffsetX || 0);
                            drawY = destY + (imgObj.anchorOffsetY || 0);
                        } else {
                            drawX = destX + (imgObj.anchorOffsetX || 0);
                            drawY = destY + (imgObj.anchorOffsetY || 0);
                        }

                        const splitUnder = Boolean(tile.overlays && compositor && compositor.cellHasUnderBaseOverlays(tile, layerHostsGround, layer, x, y));
                        if (splitUnder) {
                            drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, defaultTileset, tilesetMap, animTileMap, now, 'underBase', tile, layerHostsGround, layer, x, y);
                        }
                        drawTileTransformed(
                            targetCtx, imgEl, 0, 0, imgEl.naturalWidth || imgEl.width, imgEl.naturalHeight || imgEl.height,
                            drawX, drawY, destW, destH,
                            tile.flipH, tile.flipV, tile.rotation
                        );
                        if (tile.overlays) {
                            drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, defaultTileset, tilesetMap, animTileMap, now, splitUnder ? 'overBase' : 'all', tile, layerHostsGround, layer, x, y);
                        }
                        continue;
                    }
                }

                // 3. Standard Grid / Dual-Grid / 47-Tile / Layered Overlay Rendering
                if (ts.image) {
                    if (layer.terrainVertices && typeof drawDualSub === 'function') {
                        if (drawDualSub(targetCtx, layerIndex, x, y, tile, originPxX, originPxY)) {
                            if (tile.overlays) {
                                drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now);
                            }
                            continue;
                        }
                    }

                    // Separate `if` (fixes dead `else if` bug so 47tile sub-quadrants execute!)
                    if (tile.autotileId && !tile.isStaticAutotile && typeof drawAutoSub === 'function') {
                        let handled = false;
                        if (originPxX === 0 && originPxY === 0) {
                            handled = drawAutoSub(targetCtx, layerIndex, x, y, tile, ts);
                        } else {
                            targetCtx.save();
                            targetCtx.translate(-originPxX, -originPxY);
                            handled = drawAutoSub(targetCtx, layerIndex, x, y, tile, ts);
                            targetCtx.restore();
                        }
                        if (handled) {
                            if (tile.overlays) {
                                drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now);
                            }
                            continue;
                        }
                    }

                    const margin = ts.margin || 0;
                    const spacing = ts.spacing || 0;
                    const tw = ts.tilewidth || tileSize;
                    const th = ts.tileheight || tileSize;
                    const srcX = margin + tile.tx * (tw + spacing);
                    const srcY = margin + tile.ty * (th + spacing);

                    const splitUnder = Boolean(tile.overlays && compositor && compositor.cellHasUnderBaseOverlays(tile, layerHostsGround, layer, x, y));
                    if (splitUnder) {
                        drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now, 'underBase', tile, layerHostsGround, layer, x, y);
                    }

                    drawTileTransformed(
                        targetCtx, ts.image, srcX, srcY, tw, th,
                        destX, destY, tileSize, tileSize,
                        tile.flipH, tile.flipV, tile.rotation
                    );

                    if (tile.overlays) {
                        drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now, splitUnder ? 'overBase' : 'all', tile, layerHostsGround, layer, x, y);
                    }
                }
            }
        }

        // Option #2 Bleed-Padded Tall Foliage Clump Scatter Pass (`RT2-02`):
        // Keeps `512x512` chunk caching ON (`0.00ms` idle cost!) while expanding the clump gather window by
        // `(c0 - 2 .. c1 + 2, r0 - 1 .. r1 + clumpRows)` so tall `64x112..252px` clumps rooted in `Chunk(cy + 1)`
        // cleanly render their upper canopies across `512px` seams with zero amputation!
        if (!skipScatteredClumps) {
            const fcs = root.TileWeaver.foliageClumpScatter;
            const clumpRows = (fcs && typeof fcs.resolveMaxCanopyRowsAcrossState === 'function')
                ? fcs.resolveMaxCanopyRowsAcrossState(state, tileSize)
                : 0;
            if (clumpRows > 0 && typeof fcs.renderScatteredClumpsForLayer === 'function') {
                const hasElevClumps = Boolean(cliffElev && typeof cliffElev.layerHasElevationData === 'function' && cliffElev.layerHasElevationData(layer));
                if (!hasElevClumps || typeof fcs.collectScatteredClumpsInRect !== 'function') {
                    fcs.renderScatteredClumpsForLayer(
                        targetCtx,
                        layerIndex,
                        layer,
                        c0 - 2,
                        r0 - 1,
                        c1 + 2,
                        r1 + clumpRows,
                        originPxX,
                        originPxY,
                        tilesetMap
                    );
                } else {
                    const regionClumps = fcs.collectScatteredClumpsInRect({
                        layer,
                        layerIndex,
                        minCol: c0 - 2,
                        minRow: r0 - 1,
                        maxCol: c1 + 2,
                        maxRow: r1 + clumpRows
                    });
                    if (regionClumps.length > 0) {
                        let maxClumpZ = 0;
                        for (let ci = 0; ci < regionClumps.length; ci++) {
                            if (regionClumps[ci].tierZ > maxClumpZ) maxClumpZ = regionClumps[ci].tierZ;
                        }
                        const navCompClump = root.TileWeaver.cliffNavCompiler;
                        const unitHClump = Math.max(1, state.cliffBrushHeight || 2);
                        const analysisClump = (navCompClump && typeof navCompClump.getCachedLayerCliffSubGrid === 'function')
                            ? navCompClump.getCachedLayerCliffSubGrid(layer, state.mapWidth, state.mapHeight, unitHClump)
                            : null;
                        let maxElevZ = maxClumpZ;
                        if (analysisClump && analysisClump.localPlateauZ) {
                            for (let r = r0; r <= r1; r++) {
                                for (let c = c0; c <= c1; c++) {
                                    const zCell = analysisClump.localPlateauZ[((r << 1)) * (state.mapWidth * 2) + (c << 1)] || 0;
                                    if (zCell > maxElevZ) maxElevZ = zCell;
                                }
                            }
                        }
                        const halfTile = Math.floor(tileSize / 2);
                        for (let tz = 0; tz <= maxElevZ; tz++) {
                            fcs.renderScatteredClumpsForLayer(
                                targetCtx,
                                layerIndex,
                                layer,
                                c0 - 2,
                                r0 - 1,
                                c1 + 2,
                                r1 + clumpRows,
                                originPxX,
                                originPxY,
                                tilesetMap,
                                {
                                    preCollectedClumps: regionClumps,
                                    filterFn: (cl) => cl.tierZ === tz
                                }
                            );
                            // Re-blit `(tz + 1)` cliff overhang surfaces (`upper_walls`, `tops`, `tops_decor`) above `tz` lowland clumps (`RT2-07`)
                            if (tz < maxElevZ && layer.data) {
                                const nextZ = tz + 1;
                                for (let ry = r0; ry <= r1; ry++) {
                                    const rArr = layer.data[ry];
                                    if (!rArr) continue;
                                    for (let cx = c0; cx <= c1; cx++) {
                                        const tCell = rArr[cx];
                                        if (!tCell || !Array.isArray(tCell.overlays)) continue;
                                        const cliffOvs = tCell.overlays.filter(o => o && o.cliffPass);
                                        if (cliffOvs.length === 0) continue;
                                        for (let oi = 0; oi < tCell.overlays.length; oi++) {
                                            const ov = tCell.overlays[oi];
                                            if (!ov || !ov.cliffPass) continue;
                                            const ovTs = (ov.tilesetId && tilesetMap && tilesetMap.get(ov.tilesetId)) || defaultTileset;
                                            if (!ovTs || !ovTs.image) continue;
                                            let tierZ = Math.max(1, ov.elevationZ || 1);
                                            let clamped = false;
                                            if (ov.cliffPass === 'walls') {
                                                const idxInCliff = cliffOvs.indexOf(ov);
                                                for (let cj = idxInCliff + 1; cj < cliffOvs.length; cj++) {
                                                    const lz = Math.max(1, cliffOvs[cj].elevationZ || 1);
                                                    if (lz < tierZ) { tierZ = lz; clamped = true; }
                                                }
                                            }
                                            for (let dy = 0; dy <= 1; dy++) {
                                                for (let dx = 0; dx <= 1; dx++) {
                                                    if (ov.halfCrop === 'left' && dx === 1) continue;
                                                    if (ov.halfCrop === 'right' && dx === 0) continue;
                                                    const sq = (Array.isArray(ov.subQuads) && ov.subQuads.length === 4) ? ov.subQuads[dy * 2 + dx] : null;
                                                    if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4 && !sq) continue;
                                                    const subPass = (analysisClump && navCompClump && typeof navCompClump.classifyCliffOverlaySubPass === 'function')
                                                        ? navCompClump.classifyCliffOverlaySubPass(analysisClump, ov, cx, ry, dx, dy, clamped)
                                                        : ov.cliffPass;
                                                    if (subPass !== 'upper_walls' && subPass !== 'tops' && subPass !== 'tops_decor') continue;
                                                    const subTierZ = (analysisClump && navCompClump && typeof navCompClump.resolveCliffSubPassTierZ === 'function')
                                                        ? navCompClump.resolveCliffSubPassTierZ(analysisClump, ov, subPass, tierZ, cx, ry, dx, dy, clamped)
                                                        : tierZ;
                                                    if (subTierZ !== nextZ) continue;
                                                    const useTs = (sq && sq.tilesetId && tilesetMap && tilesetMap.get(sq.tilesetId)) || ovTs;
                                                    if (!useTs || !useTs.image) continue;
                                                    const m = useTs.margin || 0;
                                                    const sp = useTs.spacing || 0;
                                                    const tw = useTs.tilewidth || tileSize;
                                                    const th = useTs.tileheight || tileSize;
                                                    const tx = sq ? (sq.tx || 0) : (ov.tx || 0);
                                                    const ty = sq ? (sq.ty || 0) : (ov.ty || 0);
                                                    const halfSrcW = Math.floor(tw / 2);
                                                    const halfSrcH = Math.floor(th / 2);
                                                    targetCtx.drawImage(
                                                        useTs.image,
                                                        m + tx * (tw + sp) + dx * halfSrcW,
                                                        m + ty * (th + sp) + dy * halfSrcH,
                                                        halfSrcW,
                                                        halfSrcH,
                                                        cx * tileSize + dx * halfTile - originPxX,
                                                        ry * tileSize + dy * halfTile - originPxY,
                                                        halfTile,
                                                        halfTile
                                                    );
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /**
     * Checks if offscreen chunk caching is supported and beneficial (`>= 1600` cells and real canvas factory).
     */
    function canUseChunkCache() {
        if ((state.mapWidth || 0) * (state.mapHeight || 0) < 1600) return false;
        if (typeof document === 'undefined' || typeof document.createElement !== 'function') return false;
        return true;
    }

    function renderLayerWithChunks(mapCtxRef, layerIndex, layer, minCol, minRow, maxCol, maxRow, tilesetMap, defaultTileset, animTileMap, now) {
        const tileSize = state.TILE_SIZE || 32;
        const chunkPx = CHUNK_TILES * tileSize;

        let cacheEntry = layerChunkCache.get(layer);
        if (!cacheEntry || cacheEntry.tileSize !== tileSize || cacheEntry.mapW !== state.mapWidth || cacheEntry.mapH !== state.mapHeight) {
            cacheEntry = {
                tileSize,
                mapW: state.mapWidth,
                mapH: state.mapHeight,
                chunks: new Map()
            };
            layerChunkCache.set(layer, cacheEntry);
        }

        const minCx = Math.max(0, Math.floor(minCol / CHUNK_TILES));
        const maxCx = Math.floor(maxCol / CHUNK_TILES);
        const minCy = Math.max(0, Math.floor(minRow / CHUNK_TILES));
        const maxCy = Math.floor(maxRow / CHUNK_TILES);

        for (let cy = minCy; cy <= maxCy; cy++) {
            for (let cx = minCx; cx <= maxCx; cx++) {
                const c0 = cx * CHUNK_TILES;
                const r0 = cy * CHUNK_TILES;
                const c1 = Math.min(state.mapWidth - 1, c0 + CHUNK_TILES - 1);
                const r1 = Math.min(state.mapHeight - 1, r0 + CHUNK_TILES - 1);
                const key = (cy << 16) | cx;

                let chunk = cacheEntry.chunks.get(key);
                if (!chunk) {
                    const chCanvas = document.createElement('canvas');
                    if (!chCanvas || typeof chCanvas.getContext !== 'function') {
                        // Fallback in synthetic test mocks
                        renderTileLayerRegion(mapCtxRef, layerIndex, layer, minCol, minRow, maxCol, maxRow, canvasOriginX, canvasOriginY, tilesetMap, defaultTileset, animTileMap, now);
                        return;
                    }
                    chCanvas.width = (c1 - c0 + 1) * tileSize;
                    chCanvas.height = (r1 - r0 + 1) * tileSize;
                    const chCtx = chCanvas.getContext('2d', { alpha: true });
                    if (!chCtx) {
                        renderTileLayerRegion(mapCtxRef, layerIndex, layer, minCol, minRow, maxCol, maxRow, canvasOriginX, canvasOriginY, tilesetMap, defaultTileset, animTileMap, now);
                        return;
                    }
                    chCtx.imageSmoothingEnabled = false;
                    chunk = { canvas: chCanvas, ctx: chCtx, dirty: true, hasAnim: false, hasOversizedCollection: false };
                    cacheEntry.chunks.set(key, chunk);
                }

                if (chunk.dirty) {
                    let hasAnim = false;
                    let hasOversized = false;
                    for (let ry = r0; ry <= r1 && (!hasAnim && !hasOversized); ry++) {
                        const row = layer.data[ry];
                        if (!row) continue;
                        for (let rx = c0; rx <= c1; rx++) {
                            const cell = row[rx];
                            if (!cell) continue;
                            if (cell.animTileId || (Array.isArray(cell.overlays) && cell.overlays.some(ov => ov && ov.animTileId))) {
                                hasAnim = true;
                                break;
                            }
                            if (cell.imageId) { hasOversized = true; break; }
                        }
                    }
                    chunk.hasAnim = hasAnim;
                    chunk.hasOversizedCollection = hasOversized;

                    if (!hasAnim && !hasOversized) {
                        chunk.ctx.clearRect(0, 0, chunk.canvas.width, chunk.canvas.height);
                        renderTileLayerRegion(
                            chunk.ctx, layerIndex, layer,
                            c0, r0, c1, r1,
                            c0 * tileSize, r0 * tileSize,
                            tilesetMap, defaultTileset, animTileMap, now
                        );
                    }
                    chunk.dirty = false;
                }

                if (chunk.hasAnim || chunk.hasOversizedCollection) {
                    renderTileLayerRegion(mapCtxRef, layerIndex, layer, c0, r0, c1, r1, canvasOriginX, canvasOriginY, tilesetMap, defaultTileset, animTileMap, now);
                } else {
                    mapCtxRef.drawImage(chunk.canvas, c0 * tileSize - canvasOriginX, r0 * tileSize - canvasOriginY);
                }
            }
        }
    }

    /**
     * Master render function: Redraws map layers, grid lines, collision passability symbols,
     * region heatmaps, and active tool previews onto `mapCanvas`.
     */
    function drawMap() {
        if (!mapCanvas || !mapCtx) initRenderingElements();
        if (!mapCanvas || !mapCtx) return;

        syncVirtualCanvasWindow();
        mapCtx.imageSmoothingEnabled = false;
        mapCtx.clearRect(0, 0, mapCanvas.width, mapCanvas.height);
        const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        const tileSize = state.TILE_SIZE || 32;
        if (tileSize <= 0) return;
        const worldSpanW = canvasWorldW > 0 ? canvasWorldW : mapCanvas.width;
        const worldSpanH = canvasWorldH > 0 ? canvasWorldH : mapCanvas.height;

        const fcsCull = root.TileWeaver.foliageClumpScatter;
        const clumpSouthPad = (fcsCull && typeof fcsCull.resolveMaxCanopyRowsAcrossState === 'function')
            ? fcsCull.resolveMaxCanopyRowsAcrossState(state, tileSize)
            : 0;

        // Calculate visible tile bounds for Viewport Frustum Culling
        const mapContainer = typeof document !== 'undefined' ? document.getElementById('map-container') : null;
        let minCol = Math.max(0, Math.floor(canvasOriginX / tileSize) - (clumpSouthPad > 0 ? 2 : 0));
        let maxCol = Math.max(0, Math.min((state.mapWidth || 1) - 1, Math.ceil((canvasOriginX + worldSpanW) / tileSize) + (clumpSouthPad > 0 ? 2 : 0)));
        let minRow = Math.max(0, Math.floor(canvasOriginY / tileSize));
        let maxRow = Math.max(0, Math.min((state.mapHeight || 1) - 1, Math.ceil((canvasOriginY + worldSpanH) / tileSize) + clumpSouthPad));

        if (mapContainer && mapCanvas && typeof mapContainer.getBoundingClientRect === 'function' && typeof mapCanvas.getBoundingClientRect === 'function') {
            const containerRect = mapContainer.getBoundingClientRect();
            const canvasRect = mapCanvas.getBoundingClientRect();

            if (canvasRect.width > 0 && canvasRect.height > 0 && containerRect.width > 0 && containerRect.height > 0) {
                const visibleLeft = Math.max(0, containerRect.left - canvasRect.left);
                const visibleTop = Math.max(0, containerRect.top - canvasRect.top);
                const visibleRight = Math.min(canvasRect.width, containerRect.right - canvasRect.left);
                const visibleBottom = Math.min(canvasRect.height, containerRect.bottom - canvasRect.top);

                const scaleX = worldSpanW / canvasRect.width;
                const scaleY = worldSpanH / canvasRect.height;

                if (isFinite(scaleX) && isFinite(scaleY) && scaleX > 0 && scaleY > 0) {
                    minCol = Math.max(0, Math.min(state.mapWidth - 1, Math.floor((canvasOriginX + visibleLeft * scaleX) / tileSize) - 4));
                    maxCol = Math.max(0, Math.min(state.mapWidth - 1, Math.ceil((canvasOriginX + visibleRight * scaleX) / tileSize) + 4));
                    minRow = Math.max(0, Math.min(state.mapHeight - 1, Math.floor((canvasOriginY + visibleTop * scaleY) / tileSize) - 4));
                    maxRow = Math.max(0, Math.min(state.mapHeight - 1, Math.ceil((canvasOriginY + visibleBottom * scaleY) / tileSize) + 4 + clumpSouthPad));
                }
            }
        }

        const tilesetMap = new Map();
        if (Array.isArray(state.tilesets)) {
            for (let i = 0; i < state.tilesets.length; i++) {
                const t = state.tilesets[i];
                if (t && t.id && !tilesetMap.has(t.id)) tilesetMap.set(t.id, t);
            }
        }
        const defaultTileset = (state.tilesets && state.tilesets[state.activeTilesetIndex]) || (state.tilesets && state.tilesets[0]) || null;

        const animTileMap = new Map();
        if (Array.isArray(state.animatedTiles)) {
            for (let i = 0; i < state.animatedTiles.length; i++) {
                const a = state.animatedTiles[i];
                if (a && a.id) animTileMap.set(a.id, a);
            }
        }

        const useChunks = canUseChunkCache();

        // Apply zoom-aware backing scale and world-to-canvas translation when virtual window is active
        mapCtx.save();
        if (canvasRenderScale !== 1 && typeof mapCtx.scale === 'function') {
            mapCtx.scale(canvasRenderScale, canvasRenderScale);
        }
        if (canvasOriginX !== 0 || canvasOriginY !== 0) {
            mapCtx.translate(-canvasOriginX, -canvasOriginY);
        }

        // 1. Render Tile & Object Layers Stack
        for (let l = 0; l < state.mapLayers.length; l++) {
            const layer = state.mapLayers[l];
            if (!layer || !layer.visible) continue;

            const layerOpacity = (layer.opacity !== undefined ? layer.opacity : 1.0) *
                (state.dimInactiveLayers && l !== state.activeLayerIndex ? 0.65 : 1.0);
            mapCtx.globalAlpha = layerOpacity;

            // Render Object Group Layer (objectgroup) — non-mutating Y-sort when `draworder !== 'index'`
            if (layer.type === 'objectgroup' && layer.objects) {
                let drawOrderIndices = null;
                if (layer.draworder !== 'index' && layer.objects.length > 1) {
                    const hgeSort = root.TileWeaver.highGrassEngine;
                    drawOrderIndices = new Array(layer.objects.length);
                    for (let idx = 0; idx < layer.objects.length; idx++) drawOrderIndices[idx] = idx;
                    drawOrderIndices.sort((ia, ib) => {
                        const oa = layer.objects[ia];
                        const ob = layer.objects[ib];
                        if (!oa || !ob) return ia - ib;
                        const ya = (hgeSort && typeof hgeSort.computeObjectVisualFootBounds === 'function')
                            ? hgeSort.computeObjectVisualFootBounds(oa, state.tilesets, tileSize).bottomY
                            : ((oa.gid && oa.gid > 0) ? (oa.y || 0) : ((oa.y || 0) + (oa.height || 0)));
                        const yb = (hgeSort && typeof hgeSort.computeObjectVisualFootBounds === 'function')
                            ? hgeSort.computeObjectVisualFootBounds(ob, state.tilesets, tileSize).bottomY
                            : ((ob.gid && ob.gid > 0) ? (ob.y || 0) : ((ob.y || 0) + (ob.height || 0)));
                        return (ya - yb) || (ia - ib);
                    });
                }
                for (let stepIdx = 0; stepIdx < layer.objects.length; stepIdx++) {
                    const oi = drawOrderIndices ? drawOrderIndices[stepIdx] : stepIdx;
                    const obj = layer.objects[oi];
                    if (!obj || obj.visible === false) continue;

                    let renderedTopLeftX = obj.x || 0;
                    let renderedTopLeftY = obj.y || 0;
                    let renderedW = obj.width || tileSize;
                    let renderedH = obj.height || tileSize;

                    if (obj.gid && obj.gid > 0) {
                        const unsignedGid = obj.gid >>> 0;
                        const h = (unsignedGid & 0x80000000) !== 0;
                        const v = (unsignedGid & 0x40000000) !== 0;
                        const d = (unsignedGid & 0x20000000) !== 0;
                        const gid = unsignedGid & 0x1FFFFFFF;

                        let matchedTs = (obj.tilesetId && tilesetMap.has(obj.tilesetId))
                            ? tilesetMap.get(obj.tilesetId)
                            : null;
                        if (!matchedTs && root.TileWeaver.stateModule && root.TileWeaver.stateModule.getTilesetForGid) {
                            matchedTs = root.TileWeaver.stateModule.getTilesetForGid(gid);
                        }

                        if (matchedTs && !matchedTs.isMissing) {
                            let rotation = obj.rotation || 0;
                            let flipH = false;
                            let flipV = false;
                            if (!d) {
                                if (h && v) rotation += 180;
                                else if (h) flipH = true;
                                else if (v) flipV = true;
                            } else {
                                if (h && !v) rotation += 90;
                                else if (!h && v) rotation += 270;
                                else if (!h && !v) { rotation += 90; flipV = true; }
                                else { rotation += 90; flipH = true; }
                            }

                            let drawImg = null;
                            let srcX = 0, srcY = 0, srcW = tileSize, srcH = tileSize;
                            let imgAnchor = null;
                            let anchorOffX = 0, anchorOffY = 0;

                            if (matchedTs.isCollection && matchedTs.images) {
                                const localId = Math.max(0, gid - (matchedTs.firstgid || 1));
                                const hasObjImgId = obj.imageId !== undefined && obj.imageId !== null && obj.imageId !== '';
                                const hasExplicitTileIds = matchedTs.images.some(img => img && typeof img.tileId === 'number');
                                const imgObj = (hasObjImgId ? matchedTs.images.find(img => img && (img.id === obj.imageId || String(img.id) === String(obj.imageId))) : null) ||
                                               (obj.localTileId !== undefined ? matchedTs.images.find(img => img && img.tileId === obj.localTileId) : null) ||
                                               matchedTs.images.find(img => img && img.tileId === localId) ||
                                               (!hasExplicitTileIds ? matchedTs.images[localId] : null) ||
                                               matchedTs.images[0];
                                if (imgObj && !imgObj.isMissing && imgObj.image && imgObj.image.width > 0) {
                                    drawImg = imgObj.image;
                                    srcW = imgObj.image.naturalWidth || imgObj.image.width;
                                    srcH = imgObj.image.naturalHeight || imgObj.image.height;
                                    renderedW = obj.width || imgObj.width || srcW;
                                    renderedH = obj.height || imgObj.height || srcH;
                                    imgAnchor = imgObj.anchor;
                                    anchorOffX = imgObj.anchorOffsetX || 0;
                                    anchorOffY = imgObj.anchorOffsetY || 0;
                                }
                            } else if (matchedTs.image) {
                                drawImg = matchedTs.image;
                                const tw = matchedTs.tilewidth || tileSize;
                                const th = matchedTs.tileheight || tileSize;
                                const margin = matchedTs.margin || 0;
                                const spacing = matchedTs.spacing || 0;
                                const cols = matchedTs.columns || Math.max(1, Math.floor((matchedTs.image.width - 2 * margin + spacing) / (tw + spacing)));
                                const localId = Math.max(0, gid - (matchedTs.firstgid || 1));
                                const tx = obj.tx !== undefined ? obj.tx : (localId % cols);
                                const ty = obj.ty !== undefined ? obj.ty : Math.floor(localId / cols);
                                srcX = margin + tx * (tw + spacing);
                                srcY = margin + ty * (th + spacing);
                                srcW = tw;
                                srcH = th;
                                renderedW = obj.width || tw;
                                renderedH = obj.height || th;
                            }

                            const effectiveAlign = obj.alignment || matchedTs.objectalignment || imgAnchor || 'bottomleft';
                            const aligned = computeAlignedOrigin(obj.x || 0, obj.y || 0, renderedW, renderedH, effectiveAlign);
                            renderedTopLeftX = aligned.x + anchorOffX;
                            renderedTopLeftY = aligned.y + anchorOffY;

                            if (drawImg) {
                                drawTileTransformed(
                                    mapCtx, drawImg, srcX, srcY, srcW, srcH,
                                    renderedTopLeftX, renderedTopLeftY, renderedW, renderedH,
                                    flipH, flipV, rotation
                                );
                            }
                        }
                    } else {
                        // Vector Shape / Point / Polygon / Polyline / Text Object
                        mapCtx.save();
                        const isSelected = (state.selectedObjectId === obj.id);
                        mapCtx.strokeStyle = isSelected ? '#fbbf24' : '#38bdf8';
                        mapCtx.fillStyle = isSelected ? 'rgba(251, 191, 36, 0.22)' : 'rgba(56, 189, 248, 0.16)';
                        mapCtx.lineWidth = isSelected ? 2 : 1.5;

                        if (obj.point) {
                            mapCtx.beginPath();
                            mapCtx.arc(obj.x, obj.y, 6, 0, Math.PI * 2);
                            mapCtx.fill();
                            mapCtx.stroke();
                        } else if (obj.ellipse) {
                            mapCtx.beginPath();
                            mapCtx.ellipse(obj.x + renderedW / 2, obj.y + renderedH / 2, renderedW / 2, renderedH / 2, 0, 0, Math.PI * 2);
                            mapCtx.fill();
                            mapCtx.stroke();
                        } else if (obj.polygon && Array.isArray(obj.polygon) && obj.polygon.length > 0) {
                            mapCtx.beginPath();
                            obj.polygon.forEach((pt, idx) => {
                                if (idx === 0) mapCtx.moveTo(obj.x + pt.x, obj.y + pt.y);
                                else mapCtx.lineTo(obj.x + pt.x, obj.y + pt.y);
                            });
                            mapCtx.closePath();
                            mapCtx.fill();
                            mapCtx.stroke();
                        } else if (obj.polyline && Array.isArray(obj.polyline) && obj.polyline.length > 0) {
                            mapCtx.beginPath();
                            obj.polyline.forEach((pt, idx) => {
                                if (idx === 0) mapCtx.moveTo(obj.x + pt.x, obj.y + pt.y);
                                else mapCtx.lineTo(obj.x + pt.x, obj.y + pt.y);
                            });
                            mapCtx.stroke();
                        } else if (obj.text) {
                            const pxSize = obj.text.pixelsize || 16;
                            const family = obj.text.fontfamily || 'sans-serif';
                            const weight = obj.text.bold ? 'bold ' : '';
                            const italic = obj.text.italic ? 'italic ' : '';
                            mapCtx.font = `${italic}${weight}${pxSize}px ${family}`;
                            mapCtx.fillStyle = obj.text.color || '#ffffff';
                            mapCtx.textBaseline = 'top';
                            mapCtx.textAlign = 'left';
                            mapCtx.fillText(obj.text.text || '', obj.x, obj.y);
                        } else {
                            mapCtx.fillRect(obj.x, obj.y, renderedW, renderedH);
                            mapCtx.strokeRect(obj.x, obj.y, renderedW, renderedH);
                        }
                        mapCtx.restore();
                    }

                    // Single accurate selection bounding box + zoom-scaled 8 resize handles
                    // WHY (RT-08): Hide the 8 corner/edge resize handles while an unplaced stamp ghost is armed
                    // so rapid multi-stamping adjacent props has zero visual handle clutter.
                    if (state.selectedObjectId === obj.id) {
                        const objEngSel = root.TileWeaver.objectInteraction;
                        const showHandles = objEngSel && typeof objEngSel.shouldRenderObjectResizeHandles === 'function'
                            ? objEngSel.shouldRenderObjectResizeHandles(state, obj)
                            : true;
                        mapCtx.save();
                        mapCtx.strokeStyle = '#fbbf24';
                        mapCtx.lineWidth = Math.max(1, 2 / (state.zoomLevel || 1));
                        mapCtx.strokeRect(renderedTopLeftX, renderedTopLeftY, renderedW, renderedH);

                        if (showHandles) {
                            const hHalf = Math.max(2, 4 / (state.zoomLevel || 1));
                            const hPts = [
                                [renderedTopLeftX, renderedTopLeftY],
                                [renderedTopLeftX + renderedW, renderedTopLeftY],
                                [renderedTopLeftX, renderedTopLeftY + renderedH],
                                [renderedTopLeftX + renderedW, renderedTopLeftY + renderedH],
                                [renderedTopLeftX + renderedW / 2, renderedTopLeftY],
                                [renderedTopLeftX + renderedW / 2, renderedTopLeftY + renderedH],
                                [renderedTopLeftX, renderedTopLeftY + renderedH / 2],
                                [renderedTopLeftX + renderedW, renderedTopLeftY + renderedH / 2]
                            ];
                            mapCtx.fillStyle = '#fbbf24';
                            mapCtx.strokeStyle = '#0f172a';
                            for (let hi = 0; hi < hPts.length; hi++) {
                                mapCtx.fillRect(hPts[hi][0] - hHalf, hPts[hi][1] - hHalf, hHalf * 2, hHalf * 2);
                                mapCtx.strokeRect(hPts[hi][0] - hHalf, hPts[hi][1] - hHalf, hHalf * 2, hHalf * 2);
                            }
                        }
                        mapCtx.restore();
                    }
                }
                continue;
            }

            if (!layer.data) continue;

            if (useChunks) {
                mapCtx.save();
                if (canvasOriginX !== 0 || canvasOriginY !== 0) {
                    mapCtx.translate(canvasOriginX, canvasOriginY);
                }
                renderLayerWithChunks(mapCtx, l, layer, minCol, minRow, maxCol, maxRow, tilesetMap, defaultTileset, animTileMap, now);
                mapCtx.restore();
            } else {
                renderTileLayerRegion(mapCtx, l, layer, minCol, minRow, maxCol, maxRow, 0, 0, tilesetMap, defaultTileset, animTileMap, now);
            }
        }

        mapCtx.globalAlpha = 1.0;

        // 1B. Render Interactive Walk-Dummy Wading & 2.5D Cliff Foreground Micro-Overdraw Pass
        if (state.currentTool === 'walkDummy' && root.TileWeaver.walkDummyPreview && typeof root.TileWeaver.walkDummyPreview.renderWalkDummyPass === 'function') {
            root.TileWeaver.walkDummyPreview.renderWalkDummyPass(mapCtx, tilesetMap, defaultTileset);
        }

        // 2. Render Map Grid Overlay (Single batched path, culled to visible bounds)
        if (state.showGrid) {
            const gLeft = minCol * tileSize;
            const gRight = (maxCol + 1) * tileSize;
            const gTop = minRow * tileSize;
            const gBottom = (maxRow + 1) * tileSize;

            mapCtx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
            mapCtx.lineWidth = 1;
            mapCtx.beginPath();
            for (let x = gLeft; x <= gRight; x += tileSize) {
                mapCtx.moveTo(x, gTop);
                mapCtx.lineTo(x, gBottom);
            }
            for (let y = gTop; y <= gBottom; y += tileSize) {
                mapCtx.moveTo(gLeft, y);
                mapCtx.lineTo(gRight, y);
            }
            mapCtx.stroke();
        }

        // 3. Render Collision Passability Overlay (O / X / *) — Manual overrides + Non-Destructive Derived Cliff Flags
        if (state.showPassability && state.passabilityGrid) {
            mapCtx.font = 'bold 14px monospace';
            mapCtx.textAlign = 'center';
            mapCtx.textBaseline = 'middle';

            const cliffElev = root.TileWeaver.cliffElevation;
            const wpMod = root.TileWeaver.wallpaperFacade;
            const anyLayerHasElev = Boolean(
                cliffElev &&
                typeof cliffElev.getDerivedCliffPassabilityAt === 'function' &&
                Array.isArray(state.mapLayers) &&
                state.mapLayers.some(l => cliffElev.layerHasElevationData ? cliffElev.layerHasElevationData(l) : false)
            );
            const anyLayerHasDerivedPass = anyLayerHasElev || Boolean(
                cliffElev &&
                typeof cliffElev.getDerivedCliffPassabilityAt === 'function' &&
                wpMod &&
                typeof wpMod.mapHasAnyWallpapersOrPortals === 'function' &&
                wpMod.mapHasAnyWallpapersOrPortals()
            );

            for (let y = minRow; y <= maxRow; y++) {
                const pRow = state.passabilityGrid[y];
                for (let x = minCol; x <= maxCol; x++) {
                    const manualFlag = pRow ? (pRow[x] || 0) : 0;
                    const flag = manualFlag !== 0
                        ? manualFlag
                        : (anyLayerHasDerivedPass ? cliffElev.getDerivedCliffPassabilityAt(x, y) : 0);
                    if (!flag) continue;

                    const isDerived = manualFlag === 0;
                    const px = x * tileSize;
                    const py = y * tileSize;
                    const cx = px + tileSize / 2;
                    const cy = py + tileSize / 2;

                    if (isDerived) mapCtx.globalAlpha = 0.62;
                    if (flag === 1) {
                        mapCtx.fillStyle = 'rgba(34, 197, 94, 0.2)';
                        mapCtx.fillRect(px, py, tileSize, tileSize);
                        mapCtx.fillStyle = '#22c55e';
                        mapCtx.fillText('O', cx, cy);
                    } else if (flag === 2) {
                        mapCtx.fillStyle = 'rgba(239, 68, 68, 0.2)';
                        mapCtx.fillRect(px, py, tileSize, tileSize);
                        mapCtx.fillStyle = '#ef4444';
                        mapCtx.fillText('X', cx, cy);
                    } else if (flag === 3) {
                        mapCtx.fillStyle = 'rgba(168, 85, 247, 0.2)';
                        mapCtx.fillRect(px, py, tileSize, tileSize);
                        mapCtx.fillStyle = '#a855f7';
                        mapCtx.fillText('*', cx, cy);
                    }
                    if (isDerived && typeof mapCtx.setLineDash === 'function') {
                        mapCtx.save();
                        mapCtx.setLineDash([3, 3]);
                        mapCtx.strokeStyle = flag === 2 ? 'rgba(239, 68, 68, 0.55)' : (flag === 3 ? 'rgba(168, 85, 247, 0.55)' : 'rgba(34, 197, 94, 0.55)');
                        mapCtx.lineWidth = 1;
                        mapCtx.strokeRect(px + 1.5, py + 1.5, Math.max(2, tileSize - 3), Math.max(2, tileSize - 3));
                        mapCtx.restore();
                    }
                    if (isDerived) mapCtx.globalAlpha = 1.0;
                }
            }

            // Sub-grid 16x16 Height-Scaled Overhang Pocket Outline (`16px` @ 1x, `48px` @ 2x, `80px` @ 3x)
            const navComp = root.TileWeaver.cliffNavCompiler;
            if (anyLayerHasElev && navComp && typeof navComp.analyzeLayerCliffSubGrid === 'function') {
                const subSize = Math.max(1, tileSize / 2);
                const unitH = Math.max(1, state.cliffBrushHeight || 2);
                const getSubGridFn = typeof navComp.getCachedLayerCliffSubGrid === 'function'
                    ? navComp.getCachedLayerCliffSubGrid
                    : navComp.analyzeLayerCliffSubGrid;
                mapCtx.save();
                mapCtx.fillStyle = 'rgba(168, 85, 247, 0.14)';
                mapCtx.strokeStyle = 'rgba(192, 132, 252, 0.55)';
                mapCtx.lineWidth = 1;
                if (typeof mapCtx.setLineDash === 'function') mapCtx.setLineDash([2, 2]);
                for (let l = 0; l < state.mapLayers.length; l++) {
                    const lyr = state.mapLayers[l];
                    if (!lyr || lyr.visible === false || lyr.type === 'objectgroup' || !cliffElev.layerHasElevationData(lyr)) continue;
                    const analysis = getSubGridFn(lyr, state.mapWidth, state.mapHeight, unitH);
                    const minSx = Math.max(0, minCol * 2);
                    const maxSx = Math.min(analysis.subW - 1, maxCol * 2 + 1);
                    const minSy = Math.max(0, minRow * 2);
                    const maxSy = Math.min(analysis.subH - 1, maxRow * 2 + 1);
                    for (let sy = minSy; sy <= maxSy; sy++) {
                        for (let sx = minSx; sx <= maxSx; sx++) {
                            if (analysis.pocketUpperZ[sy * analysis.subW + sx] > 0) {
                                const spx = sx * subSize;
                                const spy = sy * subSize;
                                mapCtx.fillRect(spx, spy, subSize, subSize);
                                mapCtx.strokeRect(spx + 0.5, spy + 0.5, Math.max(1, subSize - 1), Math.max(1, subSize - 1));
                            }
                        }
                    }
                }
                mapCtx.restore();
            }
        }

        // 4. Render Region ID Heatmap Overlay (Zero string allocation via REGION_HSLA)
        if (state.showRegions && state.regionGrid) {
            mapCtx.font = '10px monospace';
            mapCtx.textAlign = 'right';
            mapCtx.textBaseline = 'bottom';

            for (let y = minRow; y <= maxRow; y++) {
                const rRow = state.regionGrid[y];
                if (!rRow) continue;
                for (let x = minCol; x <= maxCol; x++) {
                    const rId = rRow[x];
                    if (rId > 0) {
                        mapCtx.fillStyle = REGION_HSLA[rId & 255];
                        mapCtx.fillRect(x * tileSize, y * tileSize, tileSize, tileSize);
                        mapCtx.fillStyle = '#ffffff';
                        mapCtx.fillText(rId, (x + 1) * tileSize - 2, (y + 1) * tileSize - 2);
                    }
                }
            }
        }

        // 4B. Render 16x16 High Grass / Bush Wading Sub-Grid Overlay
        if (state.showHighGrass && root.TileWeaver.walkDummyPreview && typeof root.TileWeaver.walkDummyPreview.renderHighGrassOverlay === 'function') {
            root.TileWeaver.walkDummyPreview.renderHighGrassOverlay(mapCtx, minCol, minRow, maxCol, maxRow, tileSize);
        }

        // 5. Render Mouse Hover Cursor & Active Shape Previews
        if (state.hoverCol >= 0 && state.hoverCol < state.mapWidth && state.hoverRow >= 0 && state.hoverRow < state.mapHeight) {
            if (state.isDrawing && (state.currentTool === 'line' || state.currentTool === 'rect')) {
                const activeSurfPreview = typeof state.getActiveSurfaceMaterial === 'function' ? state.getActiveSurfaceMaterial() : null;
                const surfEngPreview = root.TileWeaver.surfaceVariationEngine;
                const surfTsPreview = activeSurfPreview && Array.isArray(state.tilesets)
                    ? state.tilesets.find(t => t && t.id === activeSurfPreview.tilesetId)
                    : null;
                const activeLayerPreview = state.mapLayers && state.mapLayers[state.activeLayerIndex];

                if (activeSurfPreview && surfEngPreview && surfTsPreview && surfTsPreview.image) {
                    const margin = surfTsPreview.margin || 0;
                    const spacing = surfTsPreview.spacing || 0;
                    const salt = state.surfaceStrokeSalt || 0;
                    mapCtx.globalAlpha = 0.55;
                    if (state.currentTool === 'line') {
                        const points = getLinePoints(state.shapeStartCol, state.shapeStartRow, state.hoverCol, state.hoverRow);
                        for (let i = 0; i < points.length && i < 400; i++) {
                            const pt = points[i];
                            const v = surfEngPreview.sampleSurfaceVariation(activeSurfPreview, {
                                col: pt.col,
                                row: pt.row,
                                layerData: activeLayerPreview ? activeLayerPreview.data : null,
                                strokeSalt: salt
                            });
                            if (v) {
                                const srcX = margin + v.tx * (tileSize + spacing);
                                const srcY = margin + v.ty * (tileSize + spacing);
                                drawTileTransformed(mapCtx, surfTsPreview.image, srcX, srcY, tileSize, tileSize, pt.col * tileSize, pt.row * tileSize, tileSize, tileSize, v.flipH, v.flipV, v.rotation);
                            }
                        }
                    } else {
                        const minC = Math.max(0, Math.min(state.shapeStartCol, state.hoverCol));
                        const maxC = Math.min(state.mapWidth - 1, Math.max(state.shapeStartCol, state.hoverCol));
                        const minR = Math.max(0, Math.min(state.shapeStartRow, state.hoverRow));
                        const maxR = Math.min(state.mapHeight - 1, Math.max(state.shapeStartRow, state.hoverRow));
                        let drawn = 0;
                        for (let r = minR; r <= maxR && drawn < 400; r++) {
                            for (let c = minC; c <= maxC && drawn < 400; c++) {
                                const v = surfEngPreview.sampleSurfaceVariation(activeSurfPreview, {
                                    col: c,
                                    row: r,
                                    layerData: activeLayerPreview ? activeLayerPreview.data : null,
                                    strokeSalt: salt
                                });
                                if (v) {
                                    const srcX = margin + v.tx * (tileSize + spacing);
                                    const srcY = margin + v.ty * (tileSize + spacing);
                                    drawTileTransformed(mapCtx, surfTsPreview.image, srcX, srcY, tileSize, tileSize, c * tileSize, r * tileSize, tileSize, tileSize, v.flipH, v.flipV, v.rotation);
                                }
                                drawn++;
                            }
                        }
                    }
                    mapCtx.globalAlpha = 1.0;
                }

                mapCtx.strokeStyle = activeSurfPreview ? '#f59e0b' : '#60a5fa';
                mapCtx.lineWidth = 2;

                if (state.currentTool === 'line') {
                    const points = getLinePoints(state.shapeStartCol, state.shapeStartRow, state.hoverCol, state.hoverRow);
                    for (let i = 0; i < points.length; i++) {
                        mapCtx.strokeRect(points[i].col * tileSize, points[i].row * tileSize, tileSize, tileSize);
                    }
                } else if (state.currentTool === 'rect') {
                    const minC = Math.min(state.shapeStartCol, state.hoverCol);
                    const maxC = Math.max(state.shapeStartCol, state.hoverCol);
                    const minR = Math.min(state.shapeStartRow, state.hoverRow);
                    const maxR = Math.max(state.shapeStartRow, state.hoverRow);
                    mapCtx.strokeRect(minC * tileSize, minR * tileSize, (maxC - minC + 1) * tileSize, (maxR - minR + 1) * tileSize);
                }
            } else {
                mapCtx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
                mapCtx.lineWidth = 1.5;

                if (state.currentTool === 'erase') {
                    mapCtx.fillStyle = 'rgba(239, 68, 68, 0.4)';
                    mapCtx.fillRect(state.hoverCol * tileSize, state.hoverRow * tileSize, tileSize, tileSize);
                } else if (state.currentTool === 'passability') {
                    mapCtx.strokeRect(state.hoverCol * tileSize, state.hoverRow * tileSize, tileSize, tileSize);
                } else if (state.currentTool === 'region') {
                    const rId = state.currentRegionId || 0;
                    mapCtx.fillStyle = rId > 0 ? REGION_HSLA[rId & 255] : 'rgba(239, 68, 68, 0.35)';
                    mapCtx.fillRect(state.hoverCol * tileSize, state.hoverRow * tileSize, tileSize, tileSize);
                } else if (state.currentTool === 'cliff') {
                    const rawSculptMode = state.cliffSculptMode || 'raise';
                    if (rawSculptMode === 'stairs' || rawSculptMode === 'ledge') {
                        const cliffTrans = root.TileWeaver.cliffTransitions;
                        const activeLayer = state.mapLayers && state.mapLayers[state.activeLayerIndex];
                        const h = Math.max(1, state.cliffBrushHeight || 2);
                        const existingHit = (cliffTrans && activeLayer)
                            ? cliffTrans.findTransitionAtCell(activeLayer, state.hoverCol, state.hoverRow, h)
                            : null;
                        const site = (cliffTrans && activeLayer)
                            ? cliffTrans.detectCliffTransitionSite(activeLayer, state.hoverCol, state.hoverRow, rawSculptMode, h)
                            : { valid: false };

                        if (existingHit && (state.isAltPressed || existingHit.kind === rawSculptMode)) {
                            const fp = cliffTrans.computeTransitionFootprint(existingHit, h, state.mapWidth, state.mapHeight);
                            const fx = fp.minC * tileSize;
                            const fy = fp.minR * tileSize;
                            const fw = (fp.maxC - fp.minC + 1) * tileSize;
                            const fh = (fp.maxR - fp.minR + 1) * tileSize;
                            mapCtx.fillStyle = 'rgba(244, 63, 94, 0.28)';
                            mapCtx.fillRect(fx, fy, fw, fh);
                            mapCtx.strokeStyle = '#f43f5e';
                            mapCtx.lineWidth = 2;
                            mapCtx.strokeRect(fx, fy, fw, fh);
                        } else if (site && site.valid && cliffTrans) {
                            const previewTr = {
                                kind: rawSculptMode,
                                dir: site.dir,
                                col: site.col,
                                row: site.row,
                                upperZ: site.upperZ,
                                lowerZ: site.lowerZ
                            };
                            const fp = cliffTrans.computeTransitionFootprint(previewTr, h, state.mapWidth, state.mapHeight);
                            const strokeHex = rawSculptMode === 'ledge' ? '#06b6d4' : '#10b981';
                            const fillRgba = rawSculptMode === 'ledge' ? 'rgba(6, 182, 212, 0.28)' : 'rgba(16, 185, 129, 0.28)';
                            const fx = fp.minC * tileSize;
                            const fy = fp.minR * tileSize;
                            const fw = (fp.maxC - fp.minC + 1) * tileSize;
                            const fh = (fp.maxR - fp.minR + 1) * tileSize;
                            mapCtx.fillStyle = fillRgba;
                            mapCtx.fillRect(fx, fy, fw, fh);
                            mapCtx.strokeStyle = strokeHex;
                            mapCtx.lineWidth = 2.5;
                            mapCtx.strokeRect(fx, fy, fw, fh);
                        } else {
                            const px = state.hoverCol * tileSize;
                            const py = state.hoverRow * tileSize;
                            mapCtx.fillStyle = 'rgba(148, 163, 184, 0.16)';
                            mapCtx.fillRect(px, py, tileSize, tileSize);
                            mapCtx.strokeStyle = 'rgba(248, 113, 113, 0.75)';
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(px, py, tileSize, tileSize);
                        }
                    } else {
                        const h = Math.max(1, state.cliffBrushHeight || 2);
                        const R = Math.max(0, (state.terrainBrushRadius || 1) - 1);
                        const boxX = (state.hoverCol - R) * tileSize;
                        const boxY = (state.hoverRow - R) * tileSize;
                        const boxSize = (2 * R + 1) * tileSize;
                        const effMode = state.isAltPressed ? 'lower' : rawSculptMode;

                        let strokeHex = '#f59e0b';
                        let fillRgba = 'rgba(245, 158, 11, 0.32)';
                        let wallRgba = 'rgba(245, 158, 11, 0.14)';
                        if (effMode === 'lower') {
                            strokeHex = '#f43f5e';
                            fillRgba = 'rgba(244, 63, 94, 0.30)';
                            wallRgba = 'rgba(244, 63, 94, 0.12)';
                        } else if (effMode === 'flatten') {
                            strokeHex = '#38bdf8';
                            fillRgba = 'rgba(56, 189, 248, 0.30)';
                            wallRgba = 'rgba(56, 189, 248, 0.12)';
                        }

                        // Plateau footprint box
                        mapCtx.fillStyle = fillRgba;
                        mapCtx.fillRect(boxX, boxY, boxSize, boxSize);
                        mapCtx.strokeStyle = strokeHex;
                        mapCtx.lineWidth = 2.5;
                        mapCtx.strokeRect(boxX, boxY, boxSize, boxSize);

                        // Extruded vertical wall drop preview below southern lip
                        const dropH = h * tileSize;
                        mapCtx.fillStyle = wallRgba;
                        mapCtx.fillRect(boxX, boxY + boxSize, boxSize, dropH);
                        if (typeof mapCtx.setLineDash === 'function') {
                            mapCtx.save();
                            mapCtx.setLineDash([4, 4]);
                            mapCtx.strokeStyle = strokeHex;
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(boxX, boxY + boxSize, boxSize, dropH);
                            mapCtx.restore();
                        }
                    }
                } else if (state.currentTool === 'wallpaper') {
                    const wpMod = root.TileWeaver.wallpaperFacade;
                    const portals = root.TileWeaver.wallPortals;
                    const wpMode = state.wallpaperToolMode || 'brush';
                    const wpH = Math.max(1, state.wallpaperBrushHeight || 2);
                    const isErase = Boolean(state.isAltPressed);

                    if (wpMode === 'door' || wpMode === 'arch' || wpMode === 'window') {
                        const resolved = wpMod && typeof wpMod.resolveTargetWallLayer === 'function'
                            ? wpMod.resolveTargetWallLayer(state.activeLayerIndex, state.hoverCol, state.hoverRow, 6, isErase)
                            : { layer: state.mapLayers && state.mapLayers[state.activeLayerIndex] };
                        const hostLayer = resolved.layer;
                        const existingHit = (portals && hostLayer) ? portals.findPortalAtCell(hostLayer, state.hoverCol, state.hoverRow) : null;
                        const site = (portals && hostLayer && !isErase)
                            ? portals.detectWallPortalSite(hostLayer, state.hoverCol, state.hoverRow, wpMode)
                            : { valid: false };

                        if (existingHit && (isErase || existingHit.kind === wpMode)) {
                            const fp = portals.computePortalFootprint(hostLayer, existingHit, wpH, state.mapWidth, state.mapHeight);
                            const fx = fp.minC * tileSize;
                            const fy = fp.minR * tileSize;
                            const fw = (fp.maxC - fp.minC + 1) * tileSize;
                            const fh = (fp.maxR - fp.minR + 1) * tileSize;
                            mapCtx.fillStyle = 'rgba(244, 63, 94, 0.28)';
                            mapCtx.fillRect(fx, fy, fw, fh);
                            mapCtx.strokeStyle = '#f43f5e';
                            mapCtx.lineWidth = 2;
                            mapCtx.strokeRect(fx, fy, fw, fh);
                        } else if (site && site.valid && portals) {
                            const previewPortal = {
                                kind: wpMode,
                                axis: site.axis,
                                col: site.col,
                                row: site.row,
                                span: site.span,
                                castSunbeam: wpMode === 'window' && state.wallpaperWindowSunbeam !== false
                            };
                            const fp = portals.computePortalFootprint(hostLayer, previewPortal, wpH, state.mapWidth, state.mapHeight);
                            const strokeHex = wpMode === 'window' ? '#38bdf8' : (wpMode === 'arch' ? '#a855f7' : '#10b981');
                            const fillRgba = wpMode === 'window' ? 'rgba(56, 189, 248, 0.24)' : (wpMode === 'arch' ? 'rgba(168, 85, 247, 0.24)' : 'rgba(16, 185, 129, 0.24)');
                            const fx = fp.minC * tileSize;
                            const fy = fp.minR * tileSize;
                            const fw = (fp.maxC - fp.minC + 1) * tileSize;
                            const fh = (fp.maxR - fp.minR + 1) * tileSize;
                            mapCtx.fillStyle = fillRgba;
                            mapCtx.fillRect(fx, fy, fw, fh);
                            mapCtx.strokeStyle = strokeHex;
                            mapCtx.lineWidth = 2.5;
                            mapCtx.strokeRect(fx, fy, fw, fh);
                        } else {
                            const px = state.hoverCol * tileSize;
                            const py = state.hoverRow * tileSize;
                            mapCtx.fillStyle = 'rgba(148, 163, 184, 0.16)';
                            mapCtx.fillRect(px, py, tileSize, tileSize);
                            mapCtx.strokeStyle = 'rgba(248, 113, 113, 0.75)';
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(px, py, tileSize, tileSize);
                        }
                    } else if (wpMode === 'roomFill') {
                        const px = state.hoverCol * tileSize;
                        const py = state.hoverRow * tileSize;
                        mapCtx.fillStyle = isErase ? 'rgba(244, 63, 94, 0.28)' : 'rgba(168, 85, 247, 0.26)';
                        mapCtx.fillRect(px, py, tileSize, tileSize);
                        mapCtx.strokeStyle = isErase ? '#f43f5e' : '#c084fc';
                        mapCtx.lineWidth = 2.5;
                        mapCtx.strokeRect(px, py, tileSize, tileSize);
                    } else {
                        // Magnetic Wall-Snap Brush Hover Preview (`0..H` upward raycast)
                        const scanH = isErase ? 6 : wpH;
                        const resolved = wpMod && typeof wpMod.resolveTargetWallLayer === 'function'
                            ? wpMod.resolveTargetWallLayer(state.activeLayerIndex, state.hoverCol, state.hoverRow, scanH, isErase)
                            : { layer: state.mapLayers && state.mapLayers[state.activeLayerIndex] };
                        const hostLayer = resolved.layer;
                        let rHit = -1;
                        if (wpMod && hostLayer) {
                            const rMin = Math.max(0, state.hoverRow - scanH);
                            for (let r = state.hoverRow; r >= rMin; r--) {
                                if (isErase) {
                                    if (wpMod.findAnchorAt(hostLayer, state.hoverCol, r)) { rHit = r; break; }
                                } else if (wpMod.isValidSouthWallAnchor(hostLayer, state.hoverCol, r)) {
                                    rHit = r;
                                    break;
                                }
                            }
                        }

                        if (rHit >= 0 && wpMod && hostLayer) {
                            const existingAnchor = wpMod.findAnchorAt(hostLayer, state.hoverCol, rHit);
                            const previewId = (existingAnchor && isErase)
                                ? existingAnchor.autotileId
                                : (wpMod.resolveActiveWallpaperAutotileId(hostLayer, state.hoverCol, rHit) || '__preview__');
                            const previewDrop = previewId === '__preview__'
                                ? Math.min(wpH, Math.max(0, (state.mapHeight || 20) - 1 - rHit))
                                : Math.max(1, wpMod.computeEffectiveAnchorDrop(
                                    hostLayer,
                                    { col: state.hoverCol, row: rHit, autotileId: previewId, height: isErase && existingAnchor ? existingAnchor.height : wpH, forceFullInfill: Boolean(state.isShiftPressed) },
                                    state.mapHeight
                                ));
                            const strokeHex = isErase ? '#f43f5e' : '#c084fc';
                            const capFill = isErase ? 'rgba(244, 63, 94, 0.34)' : 'rgba(192, 132, 252, 0.34)';
                            const curtainFill = isErase ? 'rgba(244, 63, 94, 0.16)' : 'rgba(192, 132, 252, 0.18)';
                            const ax = state.hoverCol * tileSize;
                            const ay = rHit * tileSize;

                            mapCtx.fillStyle = capFill;
                            mapCtx.fillRect(ax, ay, tileSize, tileSize);
                            mapCtx.strokeStyle = strokeHex;
                            mapCtx.lineWidth = 2;
                            mapCtx.strokeRect(ax, ay, tileSize, tileSize);

                            if (previewDrop > 0) {
                                const dh = previewDrop * tileSize;
                                mapCtx.fillStyle = curtainFill;
                                mapCtx.fillRect(ax, ay + tileSize, tileSize, dh);
                                if (typeof mapCtx.setLineDash === 'function') {
                                    mapCtx.save();
                                    mapCtx.setLineDash([4, 4]);
                                    mapCtx.strokeStyle = strokeHex;
                                    mapCtx.lineWidth = 1.5;
                                    mapCtx.strokeRect(ax, ay + tileSize, tileSize, dh);
                                    mapCtx.restore();
                                }
                            }
                        } else {
                            const px = state.hoverCol * tileSize;
                            const py = state.hoverRow * tileSize;
                            mapCtx.fillStyle = 'rgba(148, 163, 184, 0.12)';
                            mapCtx.fillRect(px, py, tileSize, tileSize);
                            mapCtx.strokeStyle = 'rgba(192, 132, 252, 0.55)';
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(px, py, tileSize, tileSize);
                        }
                    }
                } else if (state.currentTool === 'terrain') {
                    const R = Math.max(0, (state.terrainBrushRadius || 1) - 1);
                    const boxX = (state.hoverCol - R) * tileSize;
                    const boxY = (state.hoverRow - R) * tileSize;
                    const boxSize = (2 * R + 1) * tileSize;
                    mapCtx.fillStyle = 'rgba(20, 184, 166, 0.35)';
                    mapCtx.fillRect(boxX, boxY, boxSize, boxSize);
                    mapCtx.strokeStyle = '#14b8a6';
                    mapCtx.lineWidth = 2;
                    mapCtx.strokeRect(boxX, boxY, boxSize, boxSize);
                } else if (state.currentTool === 'autotile') {
                    mapCtx.fillStyle = 'rgba(16, 185, 129, 0.4)';
                    mapCtx.fillRect(state.hoverCol * tileSize, state.hoverRow * tileSize, tileSize, tileSize);
                } else if (state.currentTool === 'animtile') {
                    mapCtx.fillStyle = 'rgba(168, 85, 247, 0.4)';
                    mapCtx.fillRect(state.hoverCol * tileSize, state.hoverRow * tileSize, tileSize, tileSize);
                } else if (state.currentTool === 'walkDummy') {
                    // Walk-Dummy renders its own live sprite & foot anchor ring in Step 1B
                } else if (['paint', 'bucket', 'line', 'rect'].includes(state.currentTool) &&
                           typeof state.getActiveSurfaceMaterial === 'function' &&
                           state.getActiveSurfaceMaterial()) {
                    const activeSurf = state.getActiveSurfaceMaterial();
                    const surfEng = root.TileWeaver.surfaceVariationEngine;
                    const surfTs = Array.isArray(state.tilesets) ? state.tilesets.find(t => t && t.id === activeSurf.tilesetId) : null;
                    const activeLayer = state.mapLayers && state.mapLayers[state.activeLayerIndex];
                    const R = (state.currentTool === 'paint') ? Math.max(0, (state.surfaceBrushRadius || 1) - 1) : 0;
                    const previewSalt = ((state.surfaceStrokeSalt || 0) + (state.isDrawing ? 0 : 1)) >>> 0;

                    if (surfEng && surfTs && surfTs.image) {
                        const margin = surfTs.margin || 0;
                        const spacing = surfTs.spacing || 0;
                        mapCtx.globalAlpha = 0.55;
                        for (let dr = -R; dr <= R; dr++) {
                            const pr = state.hoverRow + dr;
                            if (pr < 0 || pr >= state.mapHeight) continue;
                            for (let dc = -R; dc <= R; dc++) {
                                const pc = state.hoverCol + dc;
                                if (pc < 0 || pc >= state.mapWidth) continue;
                                const v = surfEng.sampleSurfaceVariation(activeSurf, {
                                    col: pc,
                                    row: pr,
                                    layerData: activeLayer ? activeLayer.data : null,
                                    strokeSalt: previewSalt
                                });
                                if (v) {
                                    const srcX = margin + v.tx * (tileSize + spacing);
                                    const srcY = margin + v.ty * (tileSize + spacing);
                                    drawTileTransformed(
                                        mapCtx, surfTs.image,
                                        srcX, srcY, tileSize, tileSize,
                                        pc * tileSize, pr * tileSize, tileSize, tileSize,
                                        v.flipH, v.flipV, v.rotation
                                    );
                                }
                            }
                        }
                        mapCtx.globalAlpha = 1.0;
                    }

                    const boxX = (state.hoverCol - R) * tileSize;
                    const boxY = (state.hoverRow - R) * tileSize;
                    const boxSize = (2 * R + 1) * tileSize;
                    mapCtx.strokeStyle = '#f59e0b';
                    mapCtx.lineWidth = 2;
                    mapCtx.strokeRect(boxX, boxY, boxSize, boxSize);
                } else if (state.objectDragState || state.currentTool === 'objectSelect' || state.currentTool === 'picker') {
                    // INVARIANT (RT-05): Suppress ALL hover & placement ghosts during active object/shape drag, selection, or picking.
                } else if ((root.TileWeaver.objectInteraction && root.TileWeaver.objectInteraction.isVectorShapeTool(state.currentTool)) ||
                           ['shapeRect', 'shapeEllipse', 'shapePoint', 'shapePolyline', 'shapePolygon', 'shapeText'].includes(state.currentTool)) {
                    const snapActive = isObjectSnapEnabled();
                    const snapStep = getObjectSnapStep();
                    const rawX = (state.hoverPixelX !== undefined) ? state.hoverPixelX : (state.hoverCol * tileSize);
                    const rawY = (state.hoverPixelY !== undefined) ? state.hoverPixelY : (state.hoverRow * tileSize);
                    mapCtx.save();
                    if (state.currentTool === 'shapePoint' || state.currentTool === 'shapePolyline' || state.currentTool === 'shapePolygon') {
                        const ptPos = snapActive
                            ? snapObjectOriginToGrid(rawX, rawY, 16, 16, 'center', { mode: 'place', step: snapStep, isPoint: true })
                            : { x: Math.round(rawX), y: Math.round(rawY) };
                        mapCtx.fillStyle = snapActive ? 'rgba(16, 185, 129, 0.35)' : 'rgba(248, 113, 113, 0.30)';
                        mapCtx.strokeStyle = snapActive ? '#10b981' : '#f87171';
                        mapCtx.lineWidth = 1.5;
                        mapCtx.beginPath();
                        mapCtx.arc(ptPos.x, ptPos.y, 6, 0, Math.PI * 2);
                        mapCtx.fill();
                        mapCtx.stroke();
                    } else {
                        const shapePos = snapActive
                            ? snapObjectOriginToGrid(rawX, rawY, tileSize, tileSize, 'topleft', { mode: 'place', step: snapStep, isVectorShape: true })
                            : { x: Math.round(rawX), y: Math.round(rawY) };
                        mapCtx.fillStyle = snapActive ? 'rgba(16, 185, 129, 0.16)' : 'rgba(56, 189, 248, 0.16)';
                        mapCtx.strokeStyle = snapActive ? '#10b981' : '#38bdf8';
                        mapCtx.lineWidth = 1.5;
                        if (state.currentTool === 'shapeEllipse') {
                            mapCtx.beginPath();
                            mapCtx.ellipse(shapePos.x + tileSize / 2, shapePos.y + tileSize / 2, tileSize / 2, tileSize / 2, 0, 0, Math.PI * 2);
                            mapCtx.fill();
                            mapCtx.stroke();
                        } else {
                            mapCtx.fillRect(shapePos.x, shapePos.y, tileSize, tileSize);
                            mapCtx.strokeRect(shapePos.x, shapePos.y, tileSize, tileSize);
                        }
                    }
                    mapCtx.restore();
                } else if (state.tilesets && state.tilesets[state.activeTilesetIndex] &&
                           (root.TileWeaver.objectInteraction
                               ? root.TileWeaver.objectInteraction.shouldRenderStampGhost(state)
                               : true)) {
                    const ts = state.tilesets[state.activeTilesetIndex];
                    const activeLayer = state.mapLayers[state.activeLayerIndex];
                    const isObjectContext = (activeLayer && activeLayer.type === 'objectgroup') || state.currentTool === 'objectPlace' || ts.isCollection;
                    const snapActive = Boolean(isObjectContext && isObjectSnapEnabled());
                    const snapStep = snapActive ? getObjectSnapStep() : tileSize;

                    if (ts.isCollection && ts.images && ts.images.length > 0) {
                        // INVARIANT (RT-01 / RT-03): Resolve ONLY an explicitly armed dock image (never fall back to `ts.images[0]`).
                        const objEngGhost = root.TileWeaver.objectInteraction;
                        const imgObj = objEngGhost && typeof objEngGhost.resolveArmedCollectionImage === 'function'
                            ? objEngGhost.resolveArmedCollectionImage(ts)
                            : ((ts.activeImageId !== null && ts.activeImageId !== undefined && ts.activeImageId !== '')
                                ? (ts.images.find(img => img && (img.id === ts.activeImageId || String(img.id) === String(ts.activeImageId))) || null)
                                : null);
                        if (imgObj && imgObj.image && imgObj.image.width > 0) {
                            const imgEl = imgObj.image;
                            mapCtx.globalAlpha = 0.55;
                            const destW = imgObj.width || tileSize;
                            const destH = imgObj.height || tileSize;
                            const effectiveAlign = imgObj.anchor || ts.objectalignment || 'bottomleft';
                            const anchorOffX = imgObj.anchorOffsetX || 0;
                            const anchorOffY = imgObj.anchorOffsetY || 0;
                            const rawX = (isObjectContext && state.hoverPixelX !== undefined) ? state.hoverPixelX : (state.hoverCol * tileSize);
                            const rawY = (isObjectContext && state.hoverPixelY !== undefined) ? state.hoverPixelY : (state.hoverRow * tileSize);
                            const snappedPos = snapActive
                                ? snapObjectOriginToGrid(rawX, rawY, destW, destH, effectiveAlign, {
                                    mode: 'place',
                                    step: snapStep,
                                    anchorOffsetX: anchorOffX,
                                    anchorOffsetY: anchorOffY
                                })
                                : { x: rawX, y: rawY };
                            const cellX = snappedPos.x;
                            const cellY = snappedPos.y;

                            const aligned = computeAlignedOrigin(cellX, cellY, destW, destH, effectiveAlign);
                            const drawX = aligned.x + anchorOffX;
                            const drawY = aligned.y + anchorOffY;

                            drawTileTransformed(
                                mapCtx, imgEl, 0, 0, imgEl.naturalWidth || imgEl.width, imgEl.naturalHeight || imgEl.height,
                                drawX, drawY, destW, destH,
                                state.stampTransform.flipH, state.stampTransform.flipV, state.stampTransform.rotation
                            );
                            mapCtx.globalAlpha = 1.0;

                            mapCtx.strokeStyle = snapActive ? '#10b981' : '#6366f1';
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(drawX, drawY, destW, destH);

                            mapCtx.fillStyle = snapActive ? '#10b981' : '#ef4444';
                            mapCtx.strokeStyle = '#ffffff';
                            mapCtx.lineWidth = 1;
                            mapCtx.beginPath();
                            mapCtx.arc(cellX, cellY, 4, 0, Math.PI * 2);
                            mapCtx.fill();
                            mapCtx.stroke();
                        }
                    } else if (ts.image) {
                        mapCtx.globalAlpha = 0.5;
                        const margin = ts.margin || 0;
                        const spacing = ts.spacing || 0;
                        const rawW = state.selectedStamp.width || 1;
                        const rawH = state.selectedStamp.height || 1;
                        const rot = ((state.stampTransform.rotation || 0) % 360 + 360) % 360;
                        const swappedAxes = (rot === 90 || rot === 270);
                        const outW = swappedAxes ? rawH : rawW;
                        const outH = swappedAxes ? rawW : rawH;
                        const destW = outW * tileSize;
                        const destH = outH * tileSize;
                        const effectiveAlign = ts.objectalignment || 'bottomleft';
                        const rawX = (isObjectContext && state.hoverPixelX !== undefined) ? state.hoverPixelX : (state.hoverCol * tileSize);
                        const rawY = (isObjectContext && state.hoverPixelY !== undefined) ? state.hoverPixelY : (state.hoverRow * tileSize);
                        const snappedPos = snapActive
                            ? snapObjectOriginToGrid(rawX, rawY, destW, destH, effectiveAlign, {
                                mode: 'place',
                                step: snapStep
                            })
                            : { x: rawX, y: rawY };
                        const cellX = snappedPos.x;
                        const cellY = snappedPos.y;

                        let baseDrawX = cellX;
                        let baseDrawY = cellY;
                        if (isObjectContext) {
                            const aligned = computeAlignedOrigin(cellX, cellY, destW, destH, effectiveAlign);
                            baseDrawX = aligned.x;
                            baseDrawY = aligned.y;
                        }

                        for (let r = 0; r < rawH; r++) {
                            for (let c = 0; c < rawW; c++) {
                                let dc = c, dr = r;
                                if (rot === 90) { dc = rawH - 1 - r; dr = c; }
                                else if (rot === 180) { dc = rawW - 1 - c; dr = rawH - 1 - r; }
                                else if (rot === 270) { dc = r; dr = rawW - 1 - c; }
                                if (state.stampTransform.flipH) dc = outW - 1 - dc;
                                if (state.stampTransform.flipV) dr = outH - 1 - dr;

                                const srcX = margin + (state.selectedStamp.col + c) * (tileSize + spacing);
                                const srcY = margin + (state.selectedStamp.row + r) * (tileSize + spacing);
                                drawTileTransformed(
                                    mapCtx, ts.image,
                                    srcX, srcY, tileSize, tileSize,
                                    baseDrawX + dc * tileSize, baseDrawY + dr * tileSize, tileSize, tileSize,
                                    state.stampTransform.flipH, state.stampTransform.flipV, rot
                                );
                            }
                        }
                        mapCtx.globalAlpha = 1.0;

                        if (isObjectContext) {
                            mapCtx.strokeStyle = snapActive ? '#10b981' : '#6366f1';
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(baseDrawX, baseDrawY, destW, destH);

                            mapCtx.fillStyle = snapActive ? '#10b981' : '#ef4444';
                            mapCtx.strokeStyle = '#ffffff';
                            mapCtx.lineWidth = 1;
                            mapCtx.beginPath();
                            mapCtx.arc(cellX, cellY, 4, 0, Math.PI * 2);
                            mapCtx.fill();
                            mapCtx.stroke();
                        }
                    }
                }
            }
        }

        // 6. Render Straight-Line Axis Lock Guideline & Length Indicator Overlay
        if (state.isDrawing && state.strokeAxisLock && state.strokeAnchorCol !== -1 && state.strokeAnchorRow !== -1) {
            mapCtx.save();
            mapCtx.setLineDash([6, 4]);
            mapCtx.lineWidth = 1.5;
            mapCtx.strokeStyle = 'rgba(56, 189, 248, 0.75)';

            const mapW = state.mapWidth * tileSize;
            const mapH = state.mapHeight * tileSize;

            mapCtx.beginPath();
            if (state.strokeAxisLock === 'x') {
                const guideY = (state.strokeAnchorRow + 0.5) * tileSize;
                mapCtx.moveTo(0, guideY);
                mapCtx.lineTo(mapW, guideY);
            } else if (state.strokeAxisLock === 'y') {
                const guideX = (state.strokeAnchorCol + 0.5) * tileSize;
                mapCtx.moveTo(guideX, 0);
                mapCtx.lineTo(guideX, mapH);
            }
            mapCtx.stroke();
            mapCtx.restore();

            const lengthTiles = (state.strokeAxisLock === 'x')
                ? Math.abs(state.hoverCol - state.strokeAnchorCol) + 1
                : Math.abs(state.hoverRow - state.strokeAnchorRow) + 1;

            if (lengthTiles > 1) {
                mapCtx.save();
                const distLabel = (state.strokeAxisLock === 'x')
                    ? `⟷ ${lengthTiles} tiles [Ctrl]`
                    : `↕ ${lengthTiles} tiles [Ctrl]`;

                mapCtx.font = 'bold 11px Inter, sans-serif';
                const textWidth = mapCtx.measureText ? mapCtx.measureText(distLabel).width : (distLabel.length * 6.5);
                const pillPadding = 8;
                const pillW = textWidth + pillPadding * 2;
                const pillH = 22;
                const pillX = Math.min(mapW - pillW - 4, Math.max(4, (state.hoverCol + 1) * tileSize + 6));
                const pillY = Math.min(mapH - pillH - 4, Math.max(4, state.hoverRow * tileSize - 6));

                mapCtx.fillStyle = 'rgba(15, 23, 42, 0.88)';
                mapCtx.strokeStyle = 'rgba(56, 189, 248, 0.7)';
                mapCtx.lineWidth = 1;
                mapCtx.beginPath();
                if (typeof mapCtx.roundRect === 'function') {
                    mapCtx.roundRect(pillX, pillY, pillW, pillH, 4);
                } else if (typeof mapCtx.rect === 'function') {
                    mapCtx.rect(pillX, pillY, pillW, pillH);
                }
                mapCtx.fill();
                mapCtx.stroke();

                mapCtx.fillStyle = '#38bdf8';
                mapCtx.textAlign = 'center';
                mapCtx.textBaseline = 'middle';
                mapCtx.fillText(distLabel, pillX + pillW / 2, pillY + pillH / 2);
                mapCtx.restore();
            }
        }

        mapCtx.restore();
    }

    /**
     * Schedules a single coalesced `drawMap()` on the next animation frame.
     */
    function requestRender() {
        if (typeof requestAnimationFrame !== 'function') {
            drawMap();
            return;
        }
        if (isRenderScheduled) return;
        isRenderScheduled = true;
        requestAnimationFrame(() => {
            isRenderScheduled = false;
            drawMap();
        });
    }

    /**
     * Translates a mouse pointer event on a canvas into `{ col, row, x, y }` coordinates.
     */
    function getCanvasPixelCoordinates(canvas, event) {
        if (!canvas || !event) return { x: 0, y: 0, col: 0, row: 0 };
        const rect = canvas.getBoundingClientRect();
        const isMainMap = (canvas.id === 'map-canvas');
        const spanW = (isMainMap && canvasWorldW > 0) ? canvasWorldW : canvas.width;
        const spanH = (isMainMap && canvasWorldH > 0) ? canvasWorldH : canvas.height;
        const scaleX = (rect.width > 0 && spanW > 0) ? (spanW / rect.width) : 1;
        const scaleY = (rect.height > 0 && spanH > 0) ? (spanH / rect.height) : 1;
        const localX = (event.clientX - rect.left) * scaleX;
        const localY = (event.clientY - rect.top) * scaleY;

        const isTilesetCanvas = canvas.id && canvas.id.includes('tileset');
        if (isTilesetCanvas) {
            const zoom = state.tilesetZoom || 1.0;
            const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
            const margin = ts ? (ts.margin || 0) * zoom : 0;
            const spacing = ts ? (ts.spacing || 0) * zoom : 0;
            const step = ((state.TILE_SIZE || 32) * zoom) + spacing;

            return {
                x: Math.round(localX),
                y: Math.round(localY),
                col: Math.floor(Math.max(0, localX - margin) / (step > 0 ? step : 1)),
                row: Math.floor(Math.max(0, localY - margin) / (step > 0 ? step : 1))
            };
        }

        const worldX = localX + (isMainMap ? canvasOriginX : 0);
        const worldY = localY + (isMainMap ? canvasOriginY : 0);
        const tileSize = state.TILE_SIZE || 32;

        return {
            x: Math.round(worldX),
            y: Math.round(worldY),
            col: Math.floor(worldX / (tileSize > 0 ? tileSize : 32)),
            row: Math.floor(worldY / (tileSize > 0 ? tileSize : 32))
        };
    }

    function getGridCoordinates(canvas, event) {
        return getCanvasPixelCoordinates(canvas, event);
    }

    function getLinePoints(x0, y0, x1, y1) {
        const points = [];
        const dx = Math.abs(x1 - x0);
        const dy = Math.abs(y1 - y0);
        const sx = x0 < x1 ? 1 : -1;
        const sy = y0 < y1 ? 1 : -1;
        let err = dx - dy;

        let currX = x0;
        let currY = y0;

        while (true) {
            points.push({ col: currX, row: currY });
            if (currX === x1 && currY === y1) break;
            const e2 = 2 * err;
            if (e2 > -dy) { err -= dy; currX += sx; }
            if (e2 < dx) { err += dx; currY += sy; }
        }
        return points;
    }

    /**
     * Event-driven animation scheduler: sleeps with zero idle CPU usage when no animated tiles exist,
     * and wakes only when an animation frame boundary is crossed!
     */
    function scheduleNextAnimTick() {
        if (animTimerId !== null) {
            clearTimeout(animTimerId);
            animTimerId = null;
        }
        if (!isLoopRunning) return;

        const anims = state.animatedTiles;
        if (!Array.isArray(anims) || anims.length === 0) {
            // Re-check lazily if animations are added later without burning 60 FPS idle loops
            animTimerId = setTimeout(scheduleNextAnimTick, 500);
            if (animTimerId && typeof animTimerId.unref === 'function') animTimerId.unref();
            return;
        }

        let minDur = 250;
        for (let i = 0; i < anims.length; i++) {
            const d = anims[i] && anims[i].frameDurationMs ? anims[i].frameDurationMs : 250;
            if (d > 16 && d < minDur) minDur = d;
        }

        const now = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        const delay = Math.max(16, minDur - (now % minDur) + 2);

        animTimerId = setTimeout(() => {
            animTimerId = null;
            requestRender();
            scheduleNextAnimTick();
        }, delay);
        if (animTimerId && typeof animTimerId.unref === 'function') animTimerId.unref();
    }

    function startAnimationLoop() {
        if (isLoopRunning) return;
        isLoopRunning = true;
        scheduleNextAnimTick();
    }

    root.TileWeaver.rendering = {
        initRenderingElements,
        resizeCanvases,
        drawTileTransformed,
        drawCellOverlays,
        renderTileLayerRegion,
        computeAlignedOrigin,
        isObjectSnapEnabled,
        getObjectSnapStep,
        snapObjectOriginToGrid,
        drawTileset,
        drawMap,
        requestRender,
        markLayerChunkDirty,
        markAllChunksDirty,
        getGridCoordinates,
        getCanvasPixelCoordinates,
        getLinePoints,
        startAnimationLoop
    };
})();

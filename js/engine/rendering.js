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
     * Marks a specific 16x16 tile chunk (plus immediate neighbors and vertical cliff drop span) dirty.
     */
    function markLayerChunkDirty(layerIdxOrObj, col, row, radiusTiles = 2, southExtraTiles = 3) {
        const layer = (typeof layerIdxOrObj === 'object' && layerIdxOrObj !== null)
            ? layerIdxOrObj
            : (state.mapLayers && state.mapLayers[layerIdxOrObj]);
        if (!layer) return;
        const entry = layerChunkCache.get(layer);
        if (!entry) return;

        if (col === undefined || row === undefined) {
            entry.chunks.forEach(ch => { ch.dirty = true; });
            return;
        }

        const southPad = Math.max(3, southExtraTiles || 3);
        const minCx = Math.max(0, Math.floor((col - radiusTiles) / CHUNK_TILES));
        const maxCx = Math.floor((col + radiusTiles) / CHUNK_TILES);
        const minCy = Math.max(0, Math.floor((row - radiusTiles) / CHUNK_TILES));
        const maxCy = Math.floor((row + radiusTiles + southPad) / CHUNK_TILES);

        for (let cy = minCy; cy <= maxCy; cy++) {
            for (let cx = minCx; cx <= maxCx; cx++) {
                const ch = entry.chunks.get((cy << 16) | cx);
                if (ch) ch.dirty = true;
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
    function drawCellOverlays(targetCtx, overlays, destX, destY, tileSize, defaultTs, tilesetMap, animTileMap, now) {
        if (!Array.isArray(overlays) || overlays.length === 0) return;
        const halfTile = Math.floor(tileSize / 2);
        const remTile = tileSize - halfTile;

        for (let oi = 0; oi < overlays.length; oi++) {
            const ov = overlays[oi];
            if (!ov) continue;

            // Elevated 3/4-material sub-quadrant junction painted on top of a plateau
            if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4) {
                for (let qi = 0; qi < 4; qi++) {
                    const q = ov.subQuads[qi];
                    if (!q) continue;
                    const qTs = (q.tilesetId && tilesetMap ? tilesetMap.get(q.tilesetId) : null) || defaultTs;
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
            let ovTs = (ov.tilesetId && tilesetMap ? tilesetMap.get(ov.tilesetId) : null) || defaultTs;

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
    function renderTileLayerRegion(targetCtx, layerIndex, layer, c0, r0, c1, r1, originPxX, originPxY, tilesetMap, defaultTileset, animTileMap, now) {
        if (!layer || !layer.data) return;
        const tileSize = state.TILE_SIZE || 32;
        const autotileApi = root.TileWeaver.autotile;
        const drawDualSub = autotileApi && autotileApi.drawDualGridCellSubQuadrants;
        const drawAutoSub = autotileApi && autotileApi.drawAutotileCellSubQuadrants;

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
                            drawTileTransformed(
                                targetCtx, ts.image, srcX, srcY, tileSize, tileSize,
                                destX, destY, tileSize, tileSize,
                                tile.flipH, tile.flipV, tile.rotation
                            );
                            if (tile.overlays) {
                                drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now);
                            }
                            continue;
                        }
                    }
                }

                const ts = (tile.tilesetId ? tilesetMap.get(tile.tilesetId) : null) || defaultTileset;
                if (!ts || ts.isMissing) continue;

                // 2. Collection Prop on Tile Layer
                if (ts.isCollection && ts.images) {
                    const imgObj = ts.images.find(img => img.id === tile.imageId);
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

                        drawTileTransformed(
                            targetCtx, imgEl, 0, 0, imgEl.naturalWidth || imgEl.width, imgEl.naturalHeight || imgEl.height,
                            drawX, drawY, destW, destH,
                            tile.flipH, tile.flipV, tile.rotation
                        );
                        if (tile.overlays) {
                            drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, defaultTileset, tilesetMap, animTileMap, now);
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

                    drawTileTransformed(
                        targetCtx, ts.image, srcX, srcY, tw, th,
                        destX, destY, tileSize, tileSize,
                        tile.flipH, tile.flipV, tile.rotation
                    );

                    if (tile.overlays) {
                        drawCellOverlays(targetCtx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, now);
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

        // Calculate visible tile bounds for Viewport Frustum Culling
        const mapContainer = typeof document !== 'undefined' ? document.getElementById('map-container') : null;
        let minCol = Math.max(0, Math.floor(canvasOriginX / tileSize));
        let maxCol = Math.max(0, Math.min((state.mapWidth || 1) - 1, Math.ceil((canvasOriginX + worldSpanW) / tileSize)));
        let minRow = Math.max(0, Math.floor(canvasOriginY / tileSize));
        let maxRow = Math.max(0, Math.min((state.mapHeight || 1) - 1, Math.ceil((canvasOriginY + worldSpanH) / tileSize)));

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
                    maxRow = Math.max(0, Math.min(state.mapHeight - 1, Math.ceil((canvasOriginY + visibleBottom * scaleY) / tileSize) + 4));
                }
            }
        }

        const tilesetMap = new Map();
        if (Array.isArray(state.tilesets)) {
            for (let i = 0; i < state.tilesets.length; i++) {
                const t = state.tilesets[i];
                if (t && t.id) tilesetMap.set(t.id, t);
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

            // Render Object Group Layer (objectgroup)
            if (layer.type === 'objectgroup' && layer.objects) {
                for (let oi = 0; oi < layer.objects.length; oi++) {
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
                                const imgObj = (obj.imageId ? matchedTs.images.find(img => img.id === obj.imageId) : null) ||
                                               matchedTs.images.find(img => img.tileId === localId) ||
                                               matchedTs.images[localId] ||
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
                    if (state.selectedObjectId === obj.id) {
                        mapCtx.save();
                        mapCtx.strokeStyle = '#fbbf24';
                        mapCtx.lineWidth = Math.max(1, 2 / (state.zoomLevel || 1));
                        mapCtx.strokeRect(renderedTopLeftX, renderedTopLeftY, renderedW, renderedH);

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
            const anyLayerHasElev = Boolean(
                cliffElev &&
                typeof cliffElev.getDerivedCliffPassabilityAt === 'function' &&
                Array.isArray(state.mapLayers) &&
                state.mapLayers.some(l => cliffElev.layerHasElevationData ? cliffElev.layerHasElevationData(l) : false)
            );

            for (let y = minRow; y <= maxRow; y++) {
                const pRow = state.passabilityGrid[y];
                for (let x = minCol; x <= maxCol; x++) {
                    const manualFlag = pRow ? (pRow[x] || 0) : 0;
                    const flag = manualFlag !== 0
                        ? manualFlag
                        : (anyLayerHasElev ? cliffElev.getDerivedCliffPassabilityAt(x, y) : 0);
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

        // 5. Render Mouse Hover Cursor & Active Shape Previews
        if (state.hoverCol >= 0 && state.hoverCol < state.mapWidth && state.hoverRow >= 0 && state.hoverRow < state.mapHeight) {
            if (state.isDrawing && (state.currentTool === 'line' || state.currentTool === 'rect')) {
                mapCtx.strokeStyle = '#60a5fa';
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
                    const h = Math.max(1, state.cliffBrushHeight || 2);
                    const R = Math.max(0, (state.terrainBrushRadius || 1) - 1);
                    const boxX = (state.hoverCol - R) * tileSize;
                    const boxY = (state.hoverRow - R) * tileSize;
                    const boxSize = (2 * R + 1) * tileSize;
                    const effMode = state.isAltPressed ? 'lower' : (state.cliffSculptMode || 'raise');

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
                } else if (state.tilesets && state.tilesets[state.activeTilesetIndex]) {
                    const ts = state.tilesets[state.activeTilesetIndex];
                    const activeLayer = state.mapLayers[state.activeLayerIndex];
                    const isObjectContext = (activeLayer && activeLayer.type === 'objectgroup') || state.currentTool === 'objectPlace' || ts.isCollection;

                    if (ts.isCollection && ts.images && ts.images.length > 0) {
                        const imgObj = ts.images.find(img => img.id === ts.activeImageId) || ts.images[0];
                        if (imgObj && imgObj.image && imgObj.image.width > 0) {
                            const imgEl = imgObj.image;
                            mapCtx.globalAlpha = 0.55;
                            const destW = imgObj.width || tileSize;
                            const destH = imgObj.height || tileSize;
                            const cellX = (isObjectContext && state.hoverPixelX !== undefined) ? state.hoverPixelX : (state.hoverCol * tileSize);
                            const cellY = (isObjectContext && state.hoverPixelY !== undefined) ? state.hoverPixelY : (state.hoverRow * tileSize);

                            const aligned = computeAlignedOrigin(cellX, cellY, destW, destH, ts.objectalignment || imgObj.anchor || 'bottomleft');
                            const drawX = aligned.x + (imgObj.anchorOffsetX || 0);
                            const drawY = aligned.y + (imgObj.anchorOffsetY || 0);

                            drawTileTransformed(
                                mapCtx, imgEl, 0, 0, imgEl.naturalWidth || imgEl.width, imgEl.naturalHeight || imgEl.height,
                                drawX, drawY, destW, destH,
                                state.stampTransform.flipH, state.stampTransform.flipV, state.stampTransform.rotation
                            );
                            mapCtx.globalAlpha = 1.0;

                            mapCtx.strokeStyle = '#6366f1';
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(drawX, drawY, destW, destH);

                            mapCtx.fillStyle = '#ef4444';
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
                        const cellX = (isObjectContext && state.hoverPixelX !== undefined) ? state.hoverPixelX : (state.hoverCol * tileSize);
                        const cellY = (isObjectContext && state.hoverPixelY !== undefined) ? state.hoverPixelY : (state.hoverRow * tileSize);

                        let baseDrawX = cellX;
                        let baseDrawY = cellY;
                        if (isObjectContext) {
                            const aligned = computeAlignedOrigin(cellX, cellY, destW, destH, ts.objectalignment || 'bottomleft');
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
                            mapCtx.strokeStyle = '#6366f1';
                            mapCtx.lineWidth = 1.5;
                            mapCtx.strokeRect(baseDrawX, baseDrawY, destW, destH);

                            mapCtx.fillStyle = '#ef4444';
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

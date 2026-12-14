/**
 * @fileoverview TileWeaver - Tileset Extruder Engine
 * @subsystem Asset, Tileset & Extrusion Pipeline
 * @frameBudget 0.0 ms (Decoupled from 60 FPS animation loop; user/modal-gated)
 * @coordinateSpace ScreenPX -> CanvasDPR -> ViewportPanZoom -> GridTileXY
 * @stateInvariants Mutates state.tilesets[i].image, margin, spacing, columns, tilecount & linked AssetRecord atomically
 * @historyTracked Pre-mutation snapshots recorded via history.pushHistoryState()
 * @exportCompatibility Native JSON v3.3 / Tiled TMJ 1.10+ (Margin & Spacing compliant)
 * -----------------------------------------------------------------------------------
 * Fixes texture bleeding and tile seams in WebGL/game engines (Phaser, Godot, PixiJS, Unity, etc.)
 * by repeating outer borders and corner pixels around each tile in a tileset.
 *
 * Mathematical formulas:
 *   cols = floor((W - 2 * margin + spacing) / (tileWidth + spacing))
 *   rows = floor((H - 2 * margin + spacing) / (tileHeight + spacing))
 *   newMargin = margin + extrude
 *   newSpacing = spacing + 2 * extrude
 *   newWidth = 2 * newMargin + cols * tileWidth + (cols - 1) * newSpacing
 *   newHeight = 2 * newMargin + rows * tileHeight + (rows - 1) * newSpacing
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));

    function createCanvas(width, height, createCanvasFn) {
        if (createCanvasFn) {
            return createCanvasFn(width, height);
        }
        if (typeof document !== 'undefined' && document.createElement) {
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            return canvas;
        }
        throw new Error("No canvas factory available in this environment.");
    }

    function extrudeTilesetCanvas(sourceImage, options = {}) {
        const tileWidth = Math.max(1, Math.floor(options.tileWidth || 32));
        const tileHeight = Math.max(1, Math.floor(options.tileHeight || 32));
        const margin = Math.max(0, Math.floor(options.margin !== undefined ? options.margin : 0));
        const spacing = Math.max(0, Math.floor(options.spacing !== undefined ? options.spacing : 0));
        const extrude = Math.max(1, Math.floor(options.extrude !== undefined ? options.extrude : 1));

        const srcWidth = sourceImage ? (sourceImage.naturalWidth || sourceImage.width) : 0;
        const srcHeight = sourceImage ? (sourceImage.naturalHeight || sourceImage.height) : 0;

        if (!srcWidth || !srcHeight) {
            throw new Error("Invalid source image dimensions.");
        }

        const cols = Math.floor((srcWidth - 2 * margin + spacing) / (tileWidth + spacing));
        const rows = Math.floor((srcHeight - 2 * margin + spacing) / (tileHeight + spacing));

        if (cols <= 0 || rows <= 0) {
            throw new Error(`Cannot extrude image of size ${srcWidth}x${srcHeight} with tile size ${tileWidth}x${tileHeight}`);
        }

        const newMargin = margin + extrude;
        const newSpacing = spacing + (2 * extrude);
        const newWidth = 2 * newMargin + cols * tileWidth + (cols - 1) * newSpacing;
        const newHeight = 2 * newMargin + rows * tileHeight + (rows - 1) * newSpacing;

        const outCanvas = createCanvas(newWidth, newHeight, options.createCanvasFn);
        const ctx = outCanvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        ctx.clearRect(0, 0, newWidth, newHeight);

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const srcX = margin + c * (tileWidth + spacing);
                const srcY = margin + r * (tileHeight + spacing);

                const destX = newMargin + c * (tileWidth + newSpacing);
                const destY = newMargin + r * (tileHeight + newSpacing);

                ctx.drawImage(sourceImage, srcX, srcY, tileWidth, tileHeight, destX, destY, tileWidth, tileHeight);
                ctx.drawImage(sourceImage, srcX, srcY, tileWidth, 1, destX, destY - extrude, tileWidth, extrude);
                ctx.drawImage(sourceImage, srcX, srcY + tileHeight - 1, tileWidth, 1, destX, destY + tileHeight, tileWidth, extrude);
                ctx.drawImage(sourceImage, srcX, srcY, 1, tileHeight, destX - extrude, destY, extrude, tileHeight);
                ctx.drawImage(sourceImage, srcX + tileWidth - 1, srcY, 1, tileHeight, destX + tileWidth, destY, extrude, tileHeight);
                ctx.drawImage(sourceImage, srcX, srcY, 1, 1, destX - extrude, destY - extrude, extrude, extrude);
                ctx.drawImage(sourceImage, srcX + tileWidth - 1, srcY, 1, 1, destX + tileWidth, destY - extrude, extrude, extrude);
                ctx.drawImage(sourceImage, srcX, srcY + tileHeight - 1, 1, 1, destX - extrude, destY + tileHeight, extrude, extrude);
                ctx.drawImage(sourceImage, srcX + tileWidth - 1, srcY + tileHeight - 1, 1, 1, destX + tileWidth, destY + tileHeight, extrude, extrude);
            }
        }

        let dataUrl = '';
        if (options.includeDataUrl !== false) {
            try {
                if (outCanvas.toDataURL) {
                    dataUrl = outCanvas.toDataURL('image/png');
                }
            } catch (_) {
                dataUrl = '';
            }
        }

        return {
            canvas: outCanvas,
            dataUrl,
            srcWidth,
            srcHeight,
            newWidth,
            newHeight,
            cols,
            rows,
            tileWidth,
            tileHeight,
            oldMargin: margin,
            oldSpacing: spacing,
            newMargin,
            newSpacing,
            extrude
        };
    }

    function loadImageAsync(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            if (typeof window !== 'undefined' && window.location && window.location.protocol.startsWith('http') && typeof src === 'string' && !src.startsWith('data:')) {
                img.crossOrigin = "anonymous";
            }
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error("Failed to load image for extrusion"));
            img.src = src;
            if (img.complete && ((img.naturalWidth || 0) > 0 || (img.width || 0) > 0)) {
                resolve(img);
            }
        });
    }

    async function applyExtrusionToTileset(tilesetIndex, options = {}) {
        const tw = root.TileWeaver || {};
        const stateModule = tw.stateModule;
        if (!stateModule) throw new Error("State module not loaded.");
        const state = stateModule.state;

        const ts = state.tilesets[tilesetIndex];
        if (!ts) throw new Error(`Tileset index ${tilesetIndex} not found.`);
        if (ts.isCollection) throw new Error("Collection tilesets cannot be extruded as a single spritesheet.");

        const tileWidth = Math.max(1, Math.floor(options.tileWidth || ts.tilewidth || state.TILE_SIZE || 32));
        const tileHeight = Math.max(1, Math.floor(options.tileHeight || ts.tileheight || state.TILE_SIZE || 32));
        const extrude = Math.max(1, Math.floor(options.extrude !== undefined ? options.extrude : 1));

        const result = extrudeTilesetCanvas(ts.image, {
            tileWidth,
            tileHeight,
            margin: ts.margin || 0,
            spacing: ts.spacing || 0,
            extrude,
            createCanvasFn: options.createCanvasFn
        });

        let newImg = result.canvas;
        if (result.dataUrl) {
            try {
                newImg = await loadImageAsync(result.dataUrl);
            } catch (_) {
                newImg = result.canvas;
            }
        }

        // Record pre-mutation snapshot BEFORE mutating tileset state
        if (tw.history && typeof tw.history.pushHistoryState === 'function') {
            tw.history.pushHistoryState();
        }

        ts.image = newImg;
        ts.margin = result.newMargin;
        ts.spacing = result.newSpacing;
        ts.columns = result.cols;
        ts.tilecount = result.cols * result.rows;
        ts.imagewidth = result.newWidth;
        ts.imageheight = result.newHeight;
        if (result.dataUrl) ts.dataUrl = result.dataUrl;

        // Keep Asset Vault record in lockstep so syncAssetsFromExistingTilesets never reverts ts.image
        if (ts.assetId && typeof stateModule.updateAssetInState === 'function') {
            stateModule.updateAssetInState(ts.assetId, newImg, result.dataUrl);
        }
        if (typeof stateModule.recomputeTilesetGids === 'function') {
            stateModule.recomputeTilesetGids();
        }
        if (tw.rendering && typeof tw.rendering.markAllChunksDirty === 'function') {
            tw.rendering.markAllChunksDirty();
        }

        if (typeof document !== 'undefined') {
            ['tileset-margin-input', 'tileset-margin-dock', 'tileset-margin-popout'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = ts.margin;
            });
            ['tileset-spacing-input', 'tileset-spacing-dock', 'tileset-spacing-popout'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = ts.spacing;
            });
        }

        if (tw.rendering) {
            if (typeof tw.rendering.drawTileset === 'function') tw.rendering.drawTileset();
            if (typeof tw.rendering.drawMap === 'function') tw.rendering.drawMap();
        }
        if (tw.tilesetManager && typeof tw.tilesetManager.renderTilesetSelect === 'function') {
            tw.tilesetManager.renderTilesetSelect();
        }
        if (tw.toast && typeof tw.toast.showMessage === 'function') {
            tw.toast.showMessage(`Extruded '${ts.name}' (Margin: ${ts.margin}px, Spacing: ${ts.spacing}px)`, "success");
        }

        return result;
    }

    async function cloneAsExtrudedTileset(tilesetIndex, options = {}) {
        const tw = root.TileWeaver || {};
        const stateModule = tw.stateModule;
        if (!stateModule) throw new Error("State module not loaded.");
        const state = stateModule.state;

        const ts = state.tilesets[tilesetIndex];
        if (!ts) throw new Error(`Tileset index ${tilesetIndex} not found.`);
        if (ts.isCollection) throw new Error("Collection tilesets cannot be extruded as a single spritesheet.");

        const tileWidth = Math.max(1, Math.floor(options.tileWidth || ts.tilewidth || state.TILE_SIZE || 32));
        const tileHeight = Math.max(1, Math.floor(options.tileHeight || ts.tileheight || state.TILE_SIZE || 32));
        const extrude = Math.max(1, Math.floor(options.extrude !== undefined ? options.extrude : 1));

        const result = extrudeTilesetCanvas(ts.image, {
            tileWidth,
            tileHeight,
            margin: ts.margin || 0,
            spacing: ts.spacing || 0,
            extrude,
            createCanvasFn: options.createCanvasFn
        });

        let newImg = result.canvas;
        if (result.dataUrl) {
            try {
                newImg = await loadImageAsync(result.dataUrl);
            } catch (_) {
                newImg = result.canvas;
            }
        }

        // Record pre-mutation snapshot BEFORE appending cloned tileset
        if (tw.history && typeof tw.history.pushHistoryState === 'function') {
            tw.history.pushHistoryState();
        }

        const newId = typeof stateModule.generateUniqueTilesetId === 'function'
            ? stateModule.generateUniqueTilesetId('ts_')
            : ('ts_' + (state.tilesetIdCounter++));
        const newFilename = `${ts.name.toLowerCase().replace(/\s+/g, '_')}_extruded.png`;
        let assetId = null;

        if (typeof stateModule.createNewAssetRecord === 'function' && typeof stateModule.addAssetToState === 'function') {
            const assetRec = stateModule.createNewAssetRecord(
                `${ts.name} (Extruded)`,
                newFilename,
                newImg,
                result.dataUrl || '',
                0,
                'image/png',
                ['tileset', 'extruded'],
                [newId]
            );
            stateModule.addAssetToState(assetRec);
            assetId = assetRec.id;
        }

        const newTs = {
            id: newId,
            assetId,
            name: `${ts.name} (Extruded)`,
            filename: newFilename,
            image: newImg,
            dataUrl: result.dataUrl || '',
            margin: result.newMargin,
            spacing: result.newSpacing,
            tilewidth: tileWidth,
            tileheight: tileHeight,
            imagewidth: result.newWidth,
            imageheight: result.newHeight,
            columns: result.cols,
            tilecount: result.cols * result.rows,
            tileProperties: JSON.parse(JSON.stringify(ts.tileProperties || {}))
        };

        state.tilesets.push(newTs);
        state.activeTilesetIndex = state.tilesets.length - 1;

        if (typeof stateModule.recomputeTilesetGids === 'function') {
            stateModule.recomputeTilesetGids();
        }
        if (tw.assetManager && typeof tw.assetManager.updateAssetCountBadge === 'function') {
            tw.assetManager.updateAssetCountBadge();
        }
        if (tw.rendering) {
            if (typeof tw.rendering.drawTileset === 'function') tw.rendering.drawTileset();
            if (typeof tw.rendering.drawMap === 'function') tw.rendering.drawMap();
        }
        if (tw.tilesetManager && typeof tw.tilesetManager.renderTilesetSelect === 'function') {
            tw.tilesetManager.renderTilesetSelect();
        }
        if (tw.toast && typeof tw.toast.showMessage === 'function') {
            tw.toast.showMessage(`Created extruded tileset '${newTs.name}'`, "success");
        }

        return newTs;
    }

    function downloadExtrudedTileset(tilesetIndex, options = {}) {
        const tw = root.TileWeaver || {};
        const stateModule = tw.stateModule;
        if (!stateModule) return;
        const state = stateModule.state;

        const ts = state.tilesets[tilesetIndex];
        if (!ts || !ts.image) return;

        const tileWidth = Math.max(1, Math.floor(options.tileWidth || ts.tilewidth || state.TILE_SIZE || 32));
        const tileHeight = Math.max(1, Math.floor(options.tileHeight || ts.tileheight || state.TILE_SIZE || 32));
        const extrude = Math.max(1, Math.floor(options.extrude !== undefined ? options.extrude : 1));

        const hasAsyncBlob = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
        const result = extrudeTilesetCanvas(ts.image, {
            tileWidth,
            tileHeight,
            margin: ts.margin || 0,
            spacing: ts.spacing || 0,
            extrude,
            includeDataUrl: !hasAsyncBlob,
            createCanvasFn: options.createCanvasFn
        });

        const cleanName = (ts.name || 'tileset').toLowerCase().replace(/\s+/g, '_');
        const filename = `${cleanName}_extruded_${extrude}px.png`;

        if (hasAsyncBlob && result.canvas && typeof result.canvas.toBlob === 'function') {
            try {
                result.canvas.toBlob((blob) => {
                    if (!blob) {
                        if (tw.toast?.showMessage) {
                            tw.toast.showMessage("Direct PNG download is blocked by browser file:// security. Run 'npm start' or use in-editor extrusion.", "error");
                        }
                        return;
                    }
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = filename;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    if (tw.toast?.showMessage) {
                        tw.toast.showMessage(`Downloaded extruded tileset '${filename}'`, "success");
                    }
                }, 'image/png');
                return;
            } catch (_) {}
        }

        if (result.dataUrl) {
            const a = document.createElement('a');
            a.href = result.dataUrl;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            if (tw.toast?.showMessage) {
                tw.toast.showMessage(`Downloaded extruded tileset '${filename}'`, "success");
            }
        } else if (tw.toast?.showMessage) {
            tw.toast.showMessage("Direct PNG download is blocked by browser file:// security. Please run a local web server ('npm start') or use in-editor extrusion.", "error");
        }
    }

    const extruderModule = {
        extrudeTilesetCanvas,
        loadImageAsync,
        applyExtrusionToTileset,
        cloneAsExtrudedTileset,
        downloadExtrudedTileset
    };

    root.TileWeaver = root.TileWeaver || {};
    root.TileWeaver.extruder = extruderModule;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = extruderModule;
    }
})();

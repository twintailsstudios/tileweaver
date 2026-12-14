/**
 * @fileoverview horizonPreviewWidget.js - Interactive 64x64 Wading Horizon & Mini Character Silhouette Widget
 * @subsystem Modals, Wizards & Material Studio / Live Properties Inspector Preview Controller
 * @archetype Interactive-MiniCanvasOverlayController
 * @frameBudget <= 0.05ms per pointer drag update (pure integer `fillRect` pixel blits on a 64x64 canvas)
 * @coordinateSpace ClientPointerXY -> Canvas64x64 -> LetterboxInverseScale -> SourcePixelDepth (`bushDepthPx` 1..63px)
 * @stateInvariants Mutates `bushDepthPx` via `tileProperties.saveCurrentTileProperties(true)` during drag and commits
 *                  1 coalesced undo snapshot on pointer release (`RT-08` / `RT-11`).
 * @exportCompatibility Persists `bushDepthPx` identically across Grid Tiles, Collection Templates, and Placed Objects.
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * COORDINATE MAPPING DIAGRAM (`#live-prop-preview-canvas` 64x64):
 *
 *      y = 0   ┌────────────────────────────────────┐
 *              │         (Letterbox Top Pad)        │
 *    drawY ──► ├────────────────────────────────────┤  ▲
 *              │          [ Head / Torso ]          │  │ Visible Upper Body (Above Grass)
 *              │             ┌────────┐             │  │
 * horizonY ──► ╞═══ grip ════╪════════╪════ grip ═══╡  ▼ ◄── Draggable Wading Horizon Line
 *              │             │░░░░░░░░│             │  ▲
 *              │             │░ Legs ░│             │  │ Occluded Lower Body (`bushDepthPx * scaleY`)
 *  drawY+H ──► ├─────────────┴────────┴─────────────┤  ▼
 *      y = 64  └────────────────────────────────────┘
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined'
        ? window
        : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;

    let isHorizonDragging = false;
    let dragPreSnapshot = null;
    let dragStartDepthPx = -1;
    let activeFitContext = null;

    /**
     * Computes exact letterbox or stretched 64x64 destination metrics matching `tileProperties.js`.
     */
    function computePreviewImageFit(srcW = 32, srcH = 32, stretched = false) {
        const w = Math.max(1, Number(srcW) || 32);
        const h = Math.max(1, Number(srcH) || 32);
        if (stretched) {
            return {
                drawX: 0,
                drawY: 0,
                drawW: 64,
                drawH: 64,
                scaleX: 64 / w,
                scaleY: 64 / h,
                srcW: w,
                srcH: h
            };
        }
        const scale = Math.min(64 / w, 64 / h);
        const drawW = Math.max(1, Math.round(w * scale));
        const drawH = Math.max(1, Math.round(h * scale));
        const drawX = Math.round((64 - drawW) / 2);
        const drawY = Math.round((64 - drawH) / 2);
        return {
            drawX,
            drawY,
            drawW,
            drawH,
            scaleX: drawW / w,
            scaleY: drawH / h,
            srcW: w,
            srcH: h
        };
    }

    /**
     * Maps source `bushDepthPx` (measured upward from bottom root edge) to 64x64 canvas Y.
     * Supports `maxDepthOverride` (`<= 252px`) for `160px+` character clump scatter previews (`RT2-13`).
     */
    function depthPxToCanvasY(bushDepthPx, fit, maxDepthOverride = undefined) {
        const f = fit || computePreviewImageFit(32, 32, false);
        const rawCap = (typeof maxDepthOverride === 'number' && maxDepthOverride > 0)
            ? maxDepthOverride
            : (f.srcH > 64 ? Math.min(252, Math.round(f.srcH)) : Math.min(63, Math.max(1, Math.round(f.srcH))));
        const maxSrcDepth = Math.min(252, Math.max(1, Math.round(rawCap)));
        const d = Math.max(1, Math.min(maxSrcDepth, Math.round(Number(bushDepthPx) || 12)));
        const rawY = Math.round(f.drawY + f.drawH - d * f.scaleY);
        return Math.max(f.drawY, Math.min(f.drawY + f.drawH - 1, rawY));
    }

    /**
     * Inverse-maps a 64x64 canvas Y coordinate back to integer source `bushDepthPx` (`1..63` or `1..252`).
     */
    function canvasYToDepthPx(canvasY, fit, maxDepthOverride = undefined) {
        const f = fit || computePreviewImageFit(32, 32, false);
        const bottomY = f.drawY + f.drawH;
        const distCanvasPx = bottomY - Number(canvasY);
        const rawSrcDepth = Math.round(distCanvasPx / Math.max(0.01, f.scaleY));
        const rawCap = (typeof maxDepthOverride === 'number' && maxDepthOverride > 0)
            ? maxDepthOverride
            : (f.srcH > 64 ? Math.min(252, Math.round(f.srcH)) : Math.min(63, Math.max(1, Math.round(f.srcH))));
        const maxSrcDepth = Math.min(252, Math.max(1, Math.round(rawCap)));
        return Math.max(1, Math.min(maxSrcDepth, rawSrcDepth));
    }

    /**
     * Draws a mock-safe (`ctx.fillRect` ONLY — zero `beginPath`/`setLineDash` calls for `test_tile_properties.js`!)
     * mini character silhouette + emerald/cyan draggable Wading Horizon bar onto `#live-prop-preview-canvas`.
     *
     * @param {CanvasRenderingContext2D} ctx
     * @param {Object} opts
     * @param {boolean} opts.isBush
     * @param {number} opts.bushDepthPx
     * @param {number} [opts.srcW=32]
     * @param {number} [opts.srcH=32]
     * @param {boolean} [opts.stretched=false]
     * @param {boolean} [opts.showDummy=true]
     */
    function renderOverlay(ctx, opts = {}) {
        if (!ctx || typeof ctx.fillRect !== 'function') return;
        const srcW = opts.srcW || 32;
        const srcH = opts.srcH || 32;
        const refDummyH = Number(opts.referenceDummyHeightPx) || (srcH > 64 ? 160 : 0);
        const fit = computePreviewImageFit(srcW, srcH, Boolean(opts.stretched));
        const maxDepthCap = (typeof opts.maxDepthPx === 'number' && opts.maxDepthPx > 0)
            ? opts.maxDepthPx
            : (srcH > 64 ? Math.min(252, Math.round(srcH)) : undefined);
        // Only overwrite `activeFitContext` when painting `#live-prop-preview-canvas` (not secondary modal previews)
        if (!opts.skipActiveContext) {
            activeFitContext = {
                fit,
                maxDepthPx: maxDepthCap,
                isBush: Boolean(opts.isBush),
                bushDepthPx: Number(opts.bushDepthPx) || 12
            };
        }

        if (!opts.isBush) return;

        const st = getState();
        const showDummy = opts.showDummy !== undefined
            ? Boolean(opts.showDummy)
            : (st ? st.showHorizonDummyPreview !== false : true);
        const horizonY = depthPxToCanvasY(opts.bushDepthPx, fit, maxDepthCap);
        const footY = Math.min(63, fit.drawY + fit.drawH);

        // 1. Shaded wading zone tint below horizon line
        const zoneH = Math.max(1, footY - horizonY);
        ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
        ctx.fillRect(fit.drawX, horizonY, fit.drawW, zoneH);

        // 2. Optional Mini Character Silhouette (Proportional 160px TastyTails scale when `refDummyH >= 120`, `RT2-13`!)
        if (showDummy) {
            const isTallRef = refDummyH >= 120;
            const dummyH = isTallRef
                ? Math.max(24, Math.min(60, Math.round(refDummyH * fit.scaleY)))
                : Math.max(18, Math.min(44, Math.round(30 * Math.min(1.5, Math.max(0.75, fit.scaleY * 0.65)))));
            const topY = Math.max(2, footY - dummyH);
            const headH = Math.max(5, Math.round(dummyH * (isTallRef ? 0.24 : 0.34)));
            const torsoH = Math.max(5, Math.round(dummyH * (isTallRef ? 0.28 : 0.34)));
            const cx = 32;

            const fillClippedPart = (rx, ry, rw, rh, aboveColor, belowColor) => {
                const y0 = Math.max(0, Math.round(ry));
                const y1 = Math.min(64, Math.round(ry + rh));
                if (y1 <= y0) return;
                if (y0 < horizonY) {
                    const hAbove = Math.min(y1, horizonY) - y0;
                    ctx.fillStyle = aboveColor;
                    ctx.fillRect(Math.round(rx), y0, Math.round(rw), hAbove);
                }
                if (y1 > horizonY) {
                    const yStart = Math.max(y0, horizonY);
                    const hBelow = y1 - yStart;
                    ctx.fillStyle = belowColor;
                    ctx.fillRect(Math.round(rx), yStart, Math.round(rw), hBelow);
                }
            };

            const headW = isTallRef ? 10 : 10;
            const torsoW = isTallRef ? 12 : 14;
            const legW = 4;
            const headY = topY + (isTallRef ? 3 : 0);
            const torsoY = headY + headH;
            const legsY = torsoY + torsoH;
            const legsH = Math.max(3, footY - legsY);

            // Fox ears on 160px TastyTails reference silhouette (`fillRect` mock-safe!)
            if (isTallRef) {
                fillClippedPart(cx - 5, topY, 3, 4, 'rgba(249, 115, 22, 0.95)', 'rgba(16, 185, 129, 0.32)');
                fillClippedPart(cx + 2, topY, 3, 4, 'rgba(249, 115, 22, 0.95)', 'rgba(16, 185, 129, 0.32)');
            }

            // Dark 1px pixel-art silhouette rim above horizon for crisp contrast against bright tiles
            fillClippedPart(cx - headW / 2 - 1, headY - 1, headW + 2, headH + 2, 'rgba(15, 23, 42, 0.78)', 'rgba(6, 78, 59, 0.25)');
            fillClippedPart(cx - torsoW / 2 - 1, torsoY, torsoW + 2, torsoH + 1, 'rgba(15, 23, 42, 0.78)', 'rgba(6, 78, 59, 0.25)');

            // Upper visible adventurer silhouette vs lower grass-occluded ghosted legs
            fillClippedPart(cx - headW / 2, headY, headW, headH, 'rgba(254, 243, 199, 0.94)', 'rgba(16, 185, 129, 0.32)');
            fillClippedPart(cx - headW / 2, headY, headW, 2, 'rgba(245, 158, 11, 0.95)', 'rgba(16, 185, 129, 0.32)');
            fillClippedPart(cx - torsoW / 2, torsoY, torsoW, torsoH, 'rgba(56, 189, 248, 0.92)', 'rgba(16, 185, 129, 0.30)');
            // Golden 50% waist belt marker (`80px` mark on `160px` TastyTails reference!)
            if (isTallRef) {
                const waistY = Math.round(footY - dummyH * 0.50);
                fillClippedPart(cx - torsoW / 2, waistY, torsoW, 2, 'rgba(250, 204, 21, 0.96)', 'rgba(110, 231, 183, 0.45)');
            }
            fillClippedPart(cx - 5, legsY, legW, legsH, 'rgba(203, 213, 225, 0.90)', 'rgba(16, 185, 129, 0.28)');
            fillClippedPart(cx + 1, legsY, legW, legsH, 'rgba(203, 213, 225, 0.90)', 'rgba(16, 185, 129, 0.28)');
        }

        // 3. Crisp Dashed Wading Horizon Line + Left/Right Grip Handles (100% `fillRect`!)
        ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
        ctx.fillRect(0, Math.min(63, horizonY + 1), 64, 1);

        ctx.fillStyle = '#34d399';
        for (let x = 4; x < 60; x += 6) {
            ctx.fillRect(x, horizonY, 4, 1);
        }

        // Side drag grip tabs
        const gripY = Math.max(0, Math.min(59, horizonY - 2));
        ctx.fillStyle = '#064e3b';
        ctx.fillRect(0, gripY, 4, 5);
        ctx.fillRect(60, gripY, 4, 5);
        ctx.fillStyle = '#6ee7b7';
        ctx.fillRect(1, gripY + 1, 2, 3);
        ctx.fillRect(61, gripY + 1, 2, 3);
    }

    function extractCanvasLocalY(canvas, evt) {
        if (!canvas || !evt) return 32;
        if (typeof canvas.getBoundingClientRect === 'function') {
            const rect = canvas.getBoundingClientRect();
            if (rect && rect.height > 0) {
                const relY = ((evt.clientY - rect.top) / rect.height) * (canvas.height || 64);
                return Math.max(0, Math.min(64, relY));
            }
        }
        return typeof evt.offsetY === 'number' ? evt.offsetY : 32;
    }

    function applyDraggedDepthFromEvent(canvas, evt) {
        if (!activeFitContext || !activeFitContext.isBush) return;
        const localY = extractCanvasLocalY(canvas, evt);
        const nextDepth = canvasYToDepthPx(localY, activeFitContext.fit, activeFitContext.maxDepthPx);
        if (typeof document !== 'undefined') {
            const depthInput = document.getElementById('live-prop-bush-depth');
            if (depthInput && Number(depthInput.value) !== nextDepth) {
                depthInput.value = String(nextDepth);
            }
            const depthLabel = document.getElementById('live-prop-bush-depth-badge');
            if (depthLabel) {
                depthLabel.textContent = `${nextDepth}px`;
            }
        }
        const tp = root.TileWeaver.tileProperties;
        if (tp && typeof tp.saveCurrentTileProperties === 'function') {
            tp.saveCurrentTileProperties(true);
        }
        if (tp && typeof tp.renderTilePropertiesForm === 'function') {
            tp.renderTilePropertiesForm();
        }
    }

    /**
     * Attaches mock-safe pointer drag & dummy-toggle listeners to `#live-prop-preview-canvas`.
     */
    function initHorizonPreviewWidgetUI() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;

        const previewCanvas = document.getElementById('live-prop-preview-canvas');
        if (previewCanvas && typeof previewCanvas.addEventListener === 'function' && !previewCanvas._twHorizonBound) {
            previewCanvas._twHorizonBound = true;

            previewCanvas.addEventListener('mousedown', (e) => {
                if (e && e.button !== undefined && e.button !== 0) return;
                if (!activeFitContext || !activeFitContext.isBush) return;
                if (e && typeof e.preventDefault === 'function') e.preventDefault();

                isHorizonDragging = true;
                dragStartDepthPx = activeFitContext.bushDepthPx;
                dragPreSnapshot = (root.TileWeaver.history && typeof root.TileWeaver.history.captureStateSnapshot === 'function')
                    ? root.TileWeaver.history.captureStateSnapshot()
                    : null;
                applyDraggedDepthFromEvent(previewCanvas, e);
            });

            if (typeof root.addEventListener === 'function') {
                const finishHorizonDrag = () => {
                    if (!isHorizonDragging) return;
                    isHorizonDragging = false;
                    const endDepth = activeFitContext ? activeFitContext.bushDepthPx : dragStartDepthPx;
                    if (endDepth !== dragStartDepthPx && root.TileWeaver.history && typeof root.TileWeaver.history.pushHistoryState === 'function') {
                        root.TileWeaver.history.pushHistoryState(dragPreSnapshot || undefined);
                    }
                    dragPreSnapshot = null;
                };

                root.addEventListener('mousemove', (e) => {
                    if (!isHorizonDragging) return;
                    applyDraggedDepthFromEvent(previewCanvas, e);
                });

                root.addEventListener('mouseup', finishHorizonDrag);
                root.addEventListener('blur', finishHorizonDrag);
            }
        }

        const dummyToggleBtn = document.getElementById('btn-toggle-horizon-dummy');
        if (dummyToggleBtn && typeof dummyToggleBtn.addEventListener === 'function' && !dummyToggleBtn._twHorizonDummyBound) {
            dummyToggleBtn._twHorizonDummyBound = true;
            dummyToggleBtn.addEventListener('click', () => {
                const st = getState();
                if (!st) return;
                st.showHorizonDummyPreview = st.showHorizonDummyPreview === false;
                syncDummyToggleButtonUI();
                const tp = root.TileWeaver.tileProperties;
                if (tp && typeof tp.renderTilePropertiesForm === 'function') {
                    tp.renderTilePropertiesForm();
                }
            });
            syncDummyToggleButtonUI();
        }
    }

    function syncDummyToggleButtonUI() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
        const btn = document.getElementById('btn-toggle-horizon-dummy');
        if (!btn) return;
        const st = getState();
        const active = !st || st.showHorizonDummyPreview !== false;
        btn.className = active
            ? 'px-1.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/70 text-emerald-300 text-[10px] font-semibold transition-colors flex items-center gap-1'
            : 'px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-400 text-[10px] font-medium transition-colors flex items-center gap-1';
    }

    const horizonPreviewWidgetApi = {
        computePreviewImageFit,
        depthPxToCanvasY,
        canvasYToDepthPx,
        renderOverlay,
        initHorizonPreviewWidgetUI,
        syncDummyToggleButtonUI
    };

    root.TileWeaver.horizonPreviewWidget = horizonPreviewWidgetApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = horizonPreviewWidgetApi;
    }
})();

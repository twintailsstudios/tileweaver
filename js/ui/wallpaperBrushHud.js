/**
 * @fileoverview wallpaperBrushHud.js - Contextual 2.5D Wallpaper & Portal HUD Controller + 4x4/6x5 Guide PNG Generator
 * @subsystem Viewport Contextual HUD & Artist Authoring Utilities
 * @archetype EventDriven-UIControllerAndTemplateRenderer
 * @frameBudget < 0.05ms per discrete click or Alt-key state toggle; 0.00ms on idle 60 FPS frames
 * @coordinateSpace ScreenPX (Contextual HUD DOM & Procedural Guide Canvas `128x128` / `192x160` @ 32px)
 * @stateInvariants Synchronizes `state.wallpaperToolMode`, `state.wallpaperBrushHeight`, `state.wallpaperSeamMode`,
 *                  `state.wallpaperWindowSunbeam`, and momentary `state.isAltPressed` visual feedback
 * @historyTracked Invokes `history.pushHistoryState()` when resizing existing layer wallpaper via `Shift+Click` height pills
 * @exportCompatibility Generates standard RGBA PNG guide templates matching `WALLPAPER_4X4_MATRIX` & `WALLPAPER_STUDIO_6X5_MATRIX`
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;
    const getConstants = () => root.TileWeaver.constants || {};

    /**
     * Synchronizes all pill buttons and badges inside `#hud-wallpaper-panel` with live reactive state.
     */
    function syncWallpaperBrushHudUI() {
        if (typeof document === 'undefined') return;
        const st = getState();
        if (!st) return;

        const mode = st.wallpaperToolMode || 'brush';
        const maxH = getConstants().MAX_WALLPAPER_HEIGHT || 6;
        const wallH = Math.max(1, Math.min(maxH, st.wallpaperBrushHeight || 2));
        const seamMode = st.wallpaperSeamMode === 'seamless' ? 'seamless' : 'trim';
        const sunbeamOn = st.wallpaperWindowSunbeam !== false;
        const isErase = Boolean(st.isAltPressed);

        const idlePill = 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';

        const btnBrush = document.getElementById('btn-wp-mode-brush');
        const btnRoomFill = document.getElementById('btn-wp-mode-roomfill');
        const btnDoor = document.getElementById('btn-wp-mode-door');
        const btnArch = document.getElementById('btn-wp-mode-arch');
        const btnWindow = document.getElementById('btn-wp-mode-window');

        if (btnBrush) {
            btnBrush.className = mode === 'brush'
                ? (isErase
                    ? 'px-2 py-0.5 rounded bg-rose-600 text-white font-bold text-[11px] transition-colors shadow'
                    : 'px-2 py-0.5 rounded bg-purple-600 text-white font-bold text-[11px] transition-colors shadow')
                : idlePill;
        }
        if (btnRoomFill) {
            btnRoomFill.className = mode === 'roomFill'
                ? (isErase
                    ? 'px-2 py-0.5 rounded bg-rose-600 text-white font-bold text-[11px] transition-colors shadow'
                    : 'px-2 py-0.5 rounded bg-fuchsia-600 text-white font-bold text-[11px] transition-colors shadow')
                : idlePill;
        }
        if (btnDoor) {
            btnDoor.className = mode === 'door'
                ? 'px-2 py-0.5 rounded bg-emerald-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }
        if (btnArch) {
            btnArch.className = mode === 'arch'
                ? 'px-2 py-0.5 rounded bg-violet-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }
        if (btnWindow) {
            btnWindow.className = mode === 'window'
                ? 'px-2 py-0.5 rounded bg-sky-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }

        const heights = getConstants().WALLPAPER_HEIGHTS || [1, 2, 3, 4, 5, 6];
        heights.forEach(h => {
            const hBtn = document.getElementById(`btn-wp-h${h}`);
            if (hBtn) {
                hBtn.className = (h === wallH)
                    ? 'px-1.5 py-0.5 rounded bg-purple-600 text-white font-bold text-[11px] transition-colors shadow'
                    : 'px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';
            }
        });

        const btnSeam = document.getElementById('btn-wp-seam-mode');
        if (btnSeam) {
            if (seamMode === 'seamless') {
                btnSeam.className = 'px-2 py-0.5 rounded bg-indigo-700 hover:bg-indigo-600 border border-indigo-400/70 text-white font-bold text-[11px] transition-colors shadow';
                btnSeam.textContent = 'Seamless';
            } else {
                btnSeam.className = 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-purple-500/50 text-purple-200 font-semibold text-[11px] transition-colors';
                btnSeam.textContent = 'Trim';
            }
        }

        const btnSunbeam = document.getElementById('btn-wp-sunbeam');
        if (btnSunbeam) {
            btnSunbeam.className = sunbeamOn
                ? 'px-2 py-0.5 rounded bg-amber-600/90 hover:bg-amber-500 text-white font-bold text-[11px] transition-colors shadow'
                : 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-400 text-[11px] transition-colors';
            btnSunbeam.textContent = sunbeamOn ? '☀ Beam' : '☀ Off';
        }

        const altBadge = document.getElementById('hud-wp-alt-badge');
        if (altBadge) {
            altBadge.className = isErase
                ? 'px-1.5 py-0.5 rounded bg-rose-600 text-white font-bold text-[10px] shadow'
                : 'px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-400 text-[10px]';
            altBadge.textContent = isErase ? 'Erasing (Alt)' : '[Alt] Erase';
        }
    }

    /**
     * Sets active Wallpaper tool operation (`'brush' | 'roomFill' | 'door' | 'arch' | 'window'`).
     *
     * @param {'brush'|'roomFill'|'door'|'arch'|'window'} mode
     */
    function setWallpaperToolMode(mode) {
        const st = getState();
        if (!st) return;
        const valid = (mode === 'roomFill' || mode === 'door' || mode === 'arch' || mode === 'window') ? mode : 'brush';
        st.wallpaperToolMode = valid;
        syncWallpaperBrushHudUI();
        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
            root.TileWeaver.rendering.drawMap();
        }
    }

    /**
     * Updates active wallpaper facade height `H` (`1x..6x`).
     * When `resizeExisting` (e.g., `Shift+Click`) is `true`, non-destructively resizes existing wallpaper
     * anchors on the active/host wall layer inside an undoable `pushHistoryState()` snapshot!
     *
     * @param {number} heightTiles
     * @param {boolean} [resizeExisting=false]
     */
    function setWallpaperBrushHeight(heightTiles, resizeExisting = false) {
        const st = getState();
        if (!st) return;
        const maxH = getConstants().MAX_WALLPAPER_HEIGHT || 6;
        const nextH = Math.max(1, Math.min(maxH, parseInt(heightTiles, 10) || 2));
        const wpMod = root.TileWeaver.wallpaperFacade;

        let resizedCount = 0;
        if (resizeExisting && wpMod && Array.isArray(st.mapLayers)) {
            let targetLayer = st.mapLayers[st.activeLayerIndex];
            let targetIdx = st.activeLayerIndex;
            if (!wpMod.layerHasWallpapers(targetLayer)) {
                for (let i = st.mapLayers.length - 1; i >= 0; i--) {
                    const cand = st.mapLayers[i];
                    if (cand && !cand.locked && cand.visible !== false && wpMod.layerHasWallpapers(cand)) {
                        targetLayer = cand;
                        targetIdx = i;
                        break;
                    }
                }
            }
            if (targetLayer && !targetLayer.locked && wpMod.layerHasWallpapers(targetLayer)) {
                const needsResize = targetLayer.wallpapers.some(a => a && a.height !== nextH);
                if (needsResize) {
                    if (root.TileWeaver.history && typeof root.TileWeaver.history.pushHistoryState === 'function') {
                        root.TileWeaver.history.pushHistoryState();
                    }
                    targetLayer.wallpapers.forEach(a => {
                        if (a && a.height !== nextH) {
                            a.height = nextH;
                            resizedCount++;
                        }
                    });
                    st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
                    st.isDirty = true;
                    wpMod.refreshLayerWallpaperCells(targetLayer, targetIdx);
                }
            }
        }

        st.wallpaperBrushHeight = nextH;
        st.wallpaperPreviewHeight = nextH;
        syncWallpaperBrushHudUI();

        if (root.TileWeaver.rendering) {
            if (resizedCount > 0 && typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
                root.TileWeaver.rendering.markAllChunksDirty();
            }
            if (typeof root.TileWeaver.rendering.drawMap === 'function') {
                root.TileWeaver.rendering.drawMap();
            }
        }

        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
            const msg = resizedCount > 0
                ? `Wallpaper height set to ${nextH}x and resized ${resizedCount} wall column${resizedCount === 1 ? '' : 's'}!`
                : `Wallpaper brush height set to ${nextH}x (${nextH * (st.TILE_SIZE || 32)}px; Shift+Click to resize existing walls).`;
            root.TileWeaver.toast.showMessage(msg, 'info');
        }
    }

    /**
     * Toggles horizontal seam behavior where two different wallpaper styles meet (`'trim' | 'seamless'`).
     *
     * @param {'trim'|'seamless'} [explicitMode]
     */
    function toggleWallpaperSeamMode(explicitMode) {
        const st = getState();
        if (!st) return;
        const nextMode = (explicitMode === 'trim' || explicitMode === 'seamless')
            ? explicitMode
            : (st.wallpaperSeamMode === 'seamless' ? 'trim' : 'seamless');
        if (nextMode !== st.wallpaperSeamMode) {
            if (root.TileWeaver.history && typeof root.TileWeaver.history.pushHistoryState === 'function' &&
                root.TileWeaver.wallpaperFacade && root.TileWeaver.wallpaperFacade.mapHasAnyWallpapersOrPortals()) {
                root.TileWeaver.history.pushHistoryState();
            }
            st.wallpaperSeamMode = nextMode;
            st.wallpapersRevision = (st.wallpapersRevision || 0) + 1;
            if (root.TileWeaver.wallpaperFacade && Array.isArray(st.mapLayers)) {
                st.mapLayers.forEach((lyr, idx) => {
                    if (root.TileWeaver.wallpaperFacade.layerHasWallpapers(lyr)) {
                        root.TileWeaver.wallpaperFacade.refreshLayerWallpaperCells(lyr, idx);
                    }
                });
            }
            if (root.TileWeaver.rendering) {
                if (typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
                    root.TileWeaver.rendering.markAllChunksDirty();
                }
                if (typeof root.TileWeaver.rendering.drawMap === 'function') {
                    root.TileWeaver.rendering.drawMap();
                }
            }
        }
        syncWallpaperBrushHudUI();
        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
            const label = st.wallpaperSeamMode === 'seamless' ? 'Seamless Style Join' : 'Vertical Corner Trim';
            root.TileWeaver.toast.showMessage(`Wallpaper style seam: ${label}`, 'info');
        }
    }

    /**
     * Toggles floor sunbeam projection for newly placed `Window` portals.
     *
     * @param {boolean} [explicitVal]
     */
    function toggleWallpaperSunbeam(explicitVal) {
        const st = getState();
        if (!st) return;
        st.wallpaperWindowSunbeam = (typeof explicitVal === 'boolean') ? explicitVal : (st.wallpaperWindowSunbeam === false);
        syncWallpaperBrushHudUI();
        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
            root.TileWeaver.rendering.drawMap();
        }
    }

    /**
     * Procedurally generates a pixel-crisp `4x4` (16-Slot Core) or `6x5` (30-Slot Studio) Interior Wallpaper
     * Template Guide canvas for Aseprite / Pyxel Edit / Photoshop artists!
     *
     * @param {number} [tileSize=32]
     * @param {'4x4'|'6x5'} [layoutMode='6x5']
     * @returns {HTMLCanvasElement|null}
     */
    function generateWallpaperTemplateCanvas(tileSize = 32, layoutMode = '6x5') {
        if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
        const ts = Math.max(16, tileSize | 0);
        const isCore4x4 = layoutMode === '4x4';
        const cols = isCore4x4 ? 4 : 6;
        const rows = isCore4x4 ? 4 : 5;

        const canvas = document.createElement('canvas');
        canvas.width = cols * ts;
        canvas.height = rows * ts;
        const ctx = canvas.getContext('2d');
        if (!ctx) return canvas;
        ctx.imageSmoothingEnabled = false;

        const matrix = isCore4x4
            ? (getConstants().WALLPAPER_4X4_MATRIX || [
                ['top_l', 'top_c', 'top_r', 'col_top'],
                ['mid_l', 'mid_c', 'mid_r', 'col_mid'],
                ['bot_l', 'bot_c', 'bot_r', 'col_bot'],
                ['h1_l',  'h1_c',  'h1_r',  'single_1x1']
            ])
            : (getConstants().WALLPAPER_STUDIO_6X5_MATRIX || [
                ['top_l',    'top_c',    'top_r',    'col_top',    'out_top_l', 'out_top_r'],
                ['mid_l',    'mid_c',    'mid_r',    'col_mid',    'out_mid_l', 'out_mid_r'],
                ['bot_l',    'bot_c',    'bot_r',    'col_bot',    'out_bot_l', 'out_bot_r'],
                ['h1_l',     'h1_c',     'h1_r',     'single_1x1', 'out_h1_l',  'out_h1_r' ],
                ['shadow_l', 'shadow_c', 'shadow_r', 'var_top_1',  'var_mid_1', 'var_bot_1']
            ]);

        // 1. Alpha checkerboard background (visible under Row 4 floor contact shadows)
        const chk = Math.max(4, Math.floor(ts / 4));
        for (let y = 0; y < canvas.height; y += chk) {
            for (let x = 0; x < canvas.width; x += chk) {
                ctx.fillStyle = (((x / chk) + (y / chk)) & 1) ? '#1e293b' : '#0f172a';
                ctx.fillRect(x, y, chk, chk);
            }
        }

        const crownH = Math.max(3, Math.floor(ts * 0.16));
        const wainscotH = Math.max(8, Math.floor(ts * 0.38));
        const baseH = Math.max(3, Math.floor(ts * 0.14));
        const trimW = Math.max(2, Math.floor(ts * 0.10));

        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const key = matrix[r] && matrix[r][c];
                if (!key) continue;
                const ox = c * ts;
                const oy = r * ts;

                if (key.startsWith('shadow_')) {
                    const padL = key === 'shadow_l' ? Math.floor(ts * 0.15) : 0;
                    const padR = key === 'shadow_r' ? Math.floor(ts * 0.15) : 0;
                    ctx.fillStyle = 'rgba(15, 23, 42, 0.32)';
                    ctx.fillRect(ox + padL, oy, ts - padL - padR, Math.max(5, Math.floor(ts * 0.28)));
                    ctx.fillStyle = 'rgba(15, 23, 42, 0.16)';
                    ctx.fillRect(ox + padL + 1, oy + Math.max(5, Math.floor(ts * 0.28)), Math.max(2, ts - padL - padR - 2), Math.max(3, Math.floor(ts * 0.16)));
                } else {
                    // Base interior plaster/wallpaper body
                    const isVar = key.startsWith('var_');
                    ctx.fillStyle = isVar ? '#4c1d95' : '#334155';
                    ctx.fillRect(ox, oy, ts, ts);

                    // Subtle vertical wallpaper stripe pattern
                    ctx.fillStyle = isVar ? 'rgba(192, 132, 252, 0.20)' : 'rgba(148, 163, 184, 0.14)';
                    for (let sx = 4; sx < ts - 3; sx += Math.max(4, Math.floor(ts / 4))) {
                        ctx.fillRect(ox + sx, oy, 2, ts);
                    }

                    const hasCrown = key.startsWith('top_') || key === 'col_top' || key.startsWith('out_top_') || key.startsWith('h1_') || key === 'single_1x1' || key.startsWith('out_h1_') || key === 'var_top_1';
                    const hasBase = key.startsWith('bot_') || key === 'col_bot' || key.startsWith('out_bot_') || key.startsWith('h1_') || key === 'single_1x1' || key.startsWith('out_h1_') || key === 'var_bot_1';

                    if (hasBase) {
                        const wh = (key.startsWith('h1_') || key === 'single_1x1' || key.startsWith('out_h1_'))
                            ? Math.max(5, Math.floor(ts * 0.28))
                            : wainscotH;
                        ctx.fillStyle = '#78350f';
                        ctx.fillRect(ox, oy + ts - wh, ts, wh);
                        ctx.fillStyle = '#b45309';
                        ctx.fillRect(ox, oy + ts - wh, ts, 2);
                        ctx.fillStyle = '#451a03';
                        ctx.fillRect(ox, oy + ts - baseH, ts, baseH);
                    }

                    if (hasCrown) {
                        ctx.fillStyle = '#92400e';
                        ctx.fillRect(ox, oy, ts, crownH);
                        ctx.fillStyle = '#fbbf24';
                        ctx.fillRect(ox, oy + crownH - 1, ts, 1);
                    }

                    // Inner AO shadow crease (`*_l`, `*_r` in Cols 0 & 2) vs. Sunlit Outer Bevel (`out_*` in Cols 4 & 5) vs. Both (`col_*`, `single_1x1`)
                    if (key === 'top_l' || key === 'mid_l' || key === 'bot_l' || key === 'h1_l') {
                        ctx.fillStyle = 'rgba(2, 6, 23, 0.50)';
                        ctx.fillRect(ox, oy, trimW, ts);
                    } else if (key === 'top_r' || key === 'mid_r' || key === 'bot_r' || key === 'h1_r') {
                        ctx.fillStyle = 'rgba(2, 6, 23, 0.50)';
                        ctx.fillRect(ox + ts - trimW, oy, trimW, ts);
                    } else if (key.startsWith('out_') && key.endsWith('_l')) {
                        ctx.fillStyle = '#fde68a';
                        ctx.fillRect(ox, oy, trimW, ts);
                    } else if (key.startsWith('out_') && key.endsWith('_r')) {
                        ctx.fillStyle = '#d97706';
                        ctx.fillRect(ox + ts - trimW, oy, trimW, ts);
                    } else if (key.startsWith('col_') || key === 'single_1x1') {
                        ctx.fillStyle = '#fde68a';
                        ctx.fillRect(ox, oy, trimW, ts);
                        ctx.fillStyle = '#d97706';
                        ctx.fillRect(ox + ts - trimW, oy, trimW, ts);
                    }
                }

                // Crisp tile border & compact coordinate badge
                ctx.strokeStyle = (c < 4 && r < 4) ? 'rgba(192, 132, 252, 0.55)' : 'rgba(56, 189, 248, 0.45)';
                ctx.lineWidth = 1;
                ctx.strokeRect(ox + 0.5, oy + 0.5, ts - 1, ts - 1);

                if (ts >= 24 && typeof ctx.fillText === 'function') {
                    ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
                    ctx.fillRect(ox + 2, oy + Math.floor(ts * 0.34), ts - 4, Math.max(9, Math.floor(ts * 0.30)));
                    ctx.fillStyle = '#f8fafc';
                    ctx.font = `bold ${Math.max(7, Math.floor(ts * 0.22))}px monospace`;
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    const shortLabel = key.replace('single_1x1', '1x1').replace('shadow_', 'sh_').replace('out_', 'o_').replace('var_', 'v_');
                    ctx.fillText(shortLabel, ox + ts / 2, oy + ts / 2);
                }
            }
        }

        return canvas;
    }

    /**
     * Triggers a browser PNG download of the `4x4` Core or `6x5` Studio Wallpaper Template Guide.
     *
     * @param {number} [tileSize]
     * @param {'4x4'|'6x5'} [layoutMode='6x5']
     */
    function downloadWallpaperTemplatePng(tileSize, layoutMode = '6x5') {
        const st = getState();
        const ts = Math.max(16, (tileSize | 0) || (st && st.TILE_SIZE) || 32);
        const normLayout = layoutMode === '4x4' ? '4x4' : '6x5';
        const canvas = generateWallpaperTemplateCanvas(ts, normLayout);
        if (!canvas || typeof document === 'undefined') return;

        const filename = `tileweaver_wallpaper_${normLayout}_guide_${ts}px.png`;
        const triggerDownload = (href) => {
            const a = document.createElement('a');
            a.href = href;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
                root.TileWeaver.toast.showMessage(`Downloaded ${normLayout.toUpperCase()} Wallpaper Guide (${filename})`, 'success');
            }
        };

        if (typeof canvas.toBlob === 'function') {
            canvas.toBlob(blob => {
                if (!blob) return;
                const url = URL.createObjectURL(blob);
                triggerDownload(url);
                setTimeout(() => URL.revokeObjectURL(url), 1500);
            }, 'image/png');
        } else if (typeof canvas.toDataURL === 'function') {
            triggerDownload(canvas.toDataURL('image/png'));
        }
    }

    /**
     * Binds all event listeners inside `#hud-wallpaper-panel`.
     */
    function initWallpaperBrushHudUI() {
        if (typeof document === 'undefined') return;

        const bindMode = (id, mode) => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('click', () => setWallpaperToolMode(mode));
        };
        bindMode('btn-wp-mode-brush', 'brush');
        bindMode('btn-wp-mode-roomfill', 'roomFill');
        bindMode('btn-wp-mode-door', 'door');
        bindMode('btn-wp-mode-arch', 'arch');
        bindMode('btn-wp-mode-window', 'window');

        const heights = getConstants().WALLPAPER_HEIGHTS || [1, 2, 3, 4, 5, 6];
        heights.forEach(h => {
            const hBtn = document.getElementById(`btn-wp-h${h}`);
            if (hBtn) {
                hBtn.addEventListener('click', (e) => {
                    const st = getState();
                    const resizeExisting = Boolean((e && e.shiftKey) || (st && st.isShiftPressed));
                    setWallpaperBrushHeight(h, resizeExisting);
                });
            }
        });

        const btnSeam = document.getElementById('btn-wp-seam-mode');
        if (btnSeam) btnSeam.addEventListener('click', () => toggleWallpaperSeamMode());

        const btnSunbeam = document.getElementById('btn-wp-sunbeam');
        if (btnSunbeam) btnSunbeam.addEventListener('click', () => toggleWallpaperSunbeam());

        syncWallpaperBrushHudUI();
    }

    const wallpaperBrushHudApi = {
        initWallpaperBrushHudUI,
        syncWallpaperBrushHudUI,
        setWallpaperToolMode,
        setWallpaperBrushHeight,
        toggleWallpaperSeamMode,
        toggleWallpaperSunbeam,
        generateWallpaperTemplateCanvas,
        downloadWallpaperTemplatePng
    };

    root.TileWeaver.wallpaperBrushHud = wallpaperBrushHudApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = wallpaperBrushHudApi;
    }
})();

/**
 * @fileoverview cliffBrushHud.js - Contextual 2.5D Cliff Sculpt HUD Controller & 6x5 Aseprite Guide Generator
 * @subsystem Viewport Contextual HUD & Artist Authoring Utilities
 * @archetype EventDriven-UIControllerAndTemplateRenderer
 * @frameBudget < 0.05ms per discrete click or Alt-key state toggle; 0.00ms on idle 60 FPS frames
 * @stateInvariants Synchronizes `state.cliffSculptMode`, `state.cliffBrushHeight`, `state.cliffEdgeMode`,
 *                  `state.terrainBrushRadius`, and momentary `state.isAltPressed` visual feedback
 * @exportCompatibility Generates standard RGBA PNG guide templates (`192x160` @ 32px) matching `CLIFF_DIORAMA_6X5_MATRIX`
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;
    const getConstants = () => root.TileWeaver.constants || {};

    /**
     * Synchronizes all pill buttons in `#hud-cliff-panel` with live reactive state,
     * including momentary `Alt` key inversion (`Raise` -> `Lower` highlight).
     */
    function syncCliffBrushHudUI() {
        if (typeof document === 'undefined') return;
        const st = getState();
        if (!st) return;

        const baseMode = st.cliffSculptMode || 'raise';
        const effectiveMode = (st.isAltPressed && baseMode !== 'stairs' && baseMode !== 'ledge') ? 'lower' : baseMode;
        const maxWallH = getConstants().MAX_CLIFF_WALL_HEIGHT || 6;
        const radius = Math.max(1, Math.min(3, st.terrainBrushRadius || 1));
        const wallH = Math.max(1, Math.min(maxWallH, st.cliffBrushHeight || 2));
        const edgeMode = st.cliffEdgeMode === 'sheer' ? 'sheer' : 'terrace';

        const btnRaise = document.getElementById('btn-cliff-mode-raise');
        const btnLower = document.getElementById('btn-cliff-mode-lower');
        const btnFlatten = document.getElementById('btn-cliff-mode-flatten');
        const btnStairs = document.getElementById('btn-cliff-mode-stairs');
        const btnLedge = document.getElementById('btn-cliff-mode-ledge');

        const idlePill = 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';
        if (btnRaise) {
            btnRaise.className = effectiveMode === 'raise'
                ? 'px-2 py-0.5 rounded bg-amber-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }
        if (btnLower) {
            btnLower.className = effectiveMode === 'lower'
                ? 'px-2 py-0.5 rounded bg-rose-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }
        if (btnFlatten) {
            btnFlatten.className = effectiveMode === 'flatten'
                ? 'px-2 py-0.5 rounded bg-sky-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }
        if (btnStairs) {
            btnStairs.className = effectiveMode === 'stairs'
                ? 'px-2 py-0.5 rounded bg-emerald-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }
        if (btnLedge) {
            btnLedge.className = effectiveMode === 'ledge'
                ? 'px-2 py-0.5 rounded bg-cyan-600 text-white font-bold text-[11px] transition-colors shadow'
                : idlePill;
        }

        [1, 2, 3].forEach(r => {
            const rBtn = document.getElementById(`btn-cliff-radius-${r}`);
            if (rBtn) {
                rBtn.className = (r === radius)
                    ? 'px-2 py-0.5 rounded bg-amber-600 text-white font-bold text-[11px] transition-colors shadow'
                    : idlePill;
            }
        });

        const wallHeights = getConstants().CLIFF_WALL_HEIGHTS || [1, 2, 3, 4, 5, 6];
        wallHeights.forEach(h => {
            const hBtn = document.getElementById(`btn-cliff-h${h}`);
            if (hBtn) {
                hBtn.className = (h === wallH)
                    ? 'px-1.5 py-0.5 rounded bg-amber-600 text-white font-bold text-[11px] transition-colors shadow'
                    : 'px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';
            }
        });

        const btnEdge = document.getElementById('btn-cliff-edge-mode');
        if (btnEdge) {
            if (edgeMode === 'sheer') {
                btnEdge.className = 'px-2 py-0.5 rounded bg-purple-700 hover:bg-purple-600 border border-purple-400/70 text-white font-bold text-[11px] transition-colors shadow';
                btnEdge.textContent = 'Sheer';
                btnEdge.title = 'Sheer Merge Mode: Stacked cliffs collapse narrow lips into tall sheer rock drops (Click for Auto-Terrace)';
            } else {
                btnEdge.className = 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-amber-500/50 text-amber-200 font-semibold text-[11px] transition-colors';
                btnEdge.textContent = 'Terrace';
                btnEdge.title = 'Auto-Terrace Mode: Stacked cliffs automatically widen lower tiers so upper walls land cleanly (Click for Sheer Merge)';
            }
        }
    }

    /**
     * Sets active Cliff Sculpt brush operation (`'raise' | 'lower' | 'flatten' | 'stairs' | 'ledge'`).
     *
     * @param {'raise'|'lower'|'flatten'|'stairs'|'ledge'} mode
     */
    function setCliffSculptMode(mode) {
        const st = getState();
        if (!st) return;
        const valid = (mode === 'lower' || mode === 'flatten' || mode === 'stairs' || mode === 'ledge') ? mode : 'raise';
        st.cliffSculptMode = valid;
        syncCliffBrushHudUI();
        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
            root.TileWeaver.rendering.drawMap();
        }
    }

    /**
     * Updates vertical cliff unit height `H` (`1x`..`6x` tiles per elevation tier `Z`)
     * and refreshes any live elevated cells across map layers so wall shafts, stairs, and ledges resize in real time!
     *
     * @param {number} heightTiles
     */
    function setCliffBrushHeight(heightTiles) {
        const st = getState();
        if (!st) return;
        const maxWallH = getConstants().MAX_CLIFF_WALL_HEIGHT || 6;
        const nextH = Math.max(1, Math.min(maxWallH, parseInt(heightTiles, 10) || 2));
        const prevH = st.cliffBrushHeight || 2;

        const cliffElev = root.TileWeaver.cliffElevation;
        const cliffTrans = root.TileWeaver.cliffTransitions;
        const anyLayerHasElev = Boolean(
            cliffElev &&
            typeof cliffElev.layerHasElevationData === 'function' &&
            Array.isArray(st.mapLayers) &&
            st.mapLayers.some(layer => cliffElev.layerHasElevationData(layer) || (cliffTrans && cliffTrans.layerHasCliffTransitions(layer)))
        );

        // Record pre-mutation history snapshot when resizing existing map cliffs so Undo cleanly removes taller wall rows!
        if (nextH !== prevH && anyLayerHasElev && root.TileWeaver.history && typeof root.TileWeaver.history.pushHistoryState === 'function') {
            root.TileWeaver.history.pushHistoryState();
        }

        st.cliffBrushHeight = nextH;
        st.cliffPreviewHeight = Math.min(maxWallH, nextH);

        if (cliffElev && typeof cliffElev.refreshLayerElevationCells === 'function' && Array.isArray(st.mapLayers)) {
            st.mapLayers.forEach((layer, lIdx) => {
                if (!layer || layer.type === 'objectgroup') return;
                const hasTrans = Boolean(cliffTrans && cliffTrans.layerHasCliffTransitions(layer));
                if (!cliffElev.layerHasElevationData(layer) && !hasTrans) return;
                if (hasTrans && typeof cliffTrans.pruneInvalidTransitionsOnLayer === 'function') {
                    cliffTrans.pruneInvalidTransitionsOnLayer(layer, st.mapWidth, st.mapHeight, nextH);
                }
                cliffElev.refreshLayerElevationCells(layer, lIdx);
            });
            st.elevationVerticesRevision = (st.elevationVerticesRevision || 0) + 1;
        }

        syncCliffBrushHudUI();
        if (root.TileWeaver.rendering) {
            if (typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
                root.TileWeaver.rendering.markAllChunksDirty();
            }
            if (typeof root.TileWeaver.rendering.drawMap === 'function') {
                root.TileWeaver.rendering.drawMap();
            }
        }
        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
            root.TileWeaver.toast.showMessage(`Cliff wall height set to ${nextH}x (${nextH * (st.TILE_SIZE || 32)}px per tier)!`, 'info');
        }
    }

    /**
     * Toggles or sets 3D multi-tier cliff edge solver mode (`'terrace'` vs `'sheer'`).
     *
     * @param {'terrace'|'sheer'} [explicitMode]
     */
    function toggleCliffEdgeMode(explicitMode) {
        const st = getState();
        if (!st) return;
        if (explicitMode === 'terrace' || explicitMode === 'sheer') {
            st.cliffEdgeMode = explicitMode;
        } else {
            st.cliffEdgeMode = st.cliffEdgeMode === 'sheer' ? 'terrace' : 'sheer';
        }
        syncCliffBrushHudUI();
        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
            const label = st.cliffEdgeMode === 'sheer' ? 'Sheer Cliff Merge' : 'Auto-Terrace Stepping';
            root.TileWeaver.toast.showMessage(`Cliff edge solver: ${label}`, 'info');
        }
    }

    /**
     * Procedurally generates a pixel-crisp `6x5` Standing Diorama Cliff Template Guide canvas (`6*tileSize x 5*tileSize`)
     * with connected `3x5` island silhouettes, `16px` Dual-Grid quadrant centerlines, overhang lip guides,
     * `x=16` inner-corner AO crease lines, and slot badges for Aseprite / Pyxel Edit / Photoshop artists!
     *
     * @param {number} [tileSize=32]
     * @returns {HTMLCanvasElement|null}
     */
    function generateCliff6x5TemplateCanvas(tileSize = 32) {
        if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
        const ts = Math.max(16, tileSize | 0);
        const half = Math.floor(ts / 2);
        const cols = 6;
        const rows = 5;

        const canvas = document.createElement('canvas');
        canvas.width = cols * ts;
        canvas.height = rows * ts;
        const ctx = canvas.getContext('2d');
        if (!ctx) return canvas;
        ctx.imageSmoothingEnabled = false;

        const matrix = getConstants().CLIFF_DIORAMA_6X5_MATRIX || [
            ['grid_8',      'grid_12',     'grid_4',      'grid_7',        'grid_11',       'var_top_1' ],
            ['grid_10',     'grid_15',     'grid_5',      'grid_13',       'grid_14',       'var_lip_1' ],
            ['grid_2',      'grid_3',      'grid_1',      'grid_9',        'grid_6',        'grid_0'    ],
            ['wall_mid_l',  'wall_mid_c',  'wall_mid_r',  'wall_mid_in_l', 'wall_mid_in_r', 'var_wall_1'],
            ['wall_base_l', 'wall_base_c', 'wall_base_r', 'wall_base_in_l','wall_base_in_r','var_base_1']
        ];

        const slotLookup = new Map(((getConstants().MODE_SLOTS && getConstants().MODE_SLOTS.cliff_6x5) || []).map(s => [s.key, s]));

        // 1. Subtle 8px alpha checkerboard background so transparent regions are immediately legible
        const chk = Math.max(4, Math.floor(ts / 4));
        for (let y = 0; y < canvas.height; y += chk) {
            for (let x = 0; x < canvas.width; x += chk) {
                ctx.fillStyle = (((x / chk) + (y / chk)) & 1) ? '#1e293b' : '#0f172a';
                ctx.fillRect(x, y, chk, chk);
            }
        }

        // 2. Render anatomical silhouette per slot
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const key = matrix[r] && matrix[r][c];
                if (!key) continue;
                const ox = c * ts;
                const oy = r * ts;
                const meta = slotLookup.get(key);
                const corners = meta && meta.corners;

                const isOptionalVar = key.startsWith('var_') || key === 'wall_base_c_alt';

                // A. Dual-Grid Top / Rim / Cutout / Saddle slots (`grid_1..grid_15`, `var_top_1`, `var_lip_1`)
                if (key === 'var_top_1') {
                    ctx.fillStyle = 'rgba(22, 163, 74, 0.55)';
                    ctx.fillRect(ox, oy, ts, ts);
                } else if (key === 'var_lip_1') {
                    ctx.fillStyle = 'rgba(22, 163, 74, 0.55)';
                    ctx.fillRect(ox, oy, ts, half);
                    ctx.fillStyle = 'rgba(87, 83, 78, 0.65)';
                    ctx.fillRect(ox, oy + half, ts, ts - half);
                    ctx.fillStyle = '#f59e0b';
                    ctx.fillRect(ox, oy + half - 2, ts, 3);
                } else if (corners && key.startsWith('grid_') && key !== 'grid_0') {
                    const [tl, tr, bl, br] = corners;
                    const rem = ts - half;
                    const qCoords = [
                        [ox, oy, half, half, tl],
                        [ox + half, oy, rem, half, tr],
                        [ox, oy + half, half, rem, bl],
                        [ox + half, oy + half, rem, rem, br]
                    ];
                    for (let qi = 0; qi < 4; qi++) {
                        const [qx, qy, qw, qh, active] = qCoords[qi];
                        if (active) {
                            ctx.fillStyle = '#16a34a';
                            ctx.fillRect(qx, qy, qw, qh);
                        }
                    }
                    // South-facing rock lip drop (`tl || tr` elevated while `bl === 0 || br === 0`)
                    if (tl && !bl) {
                        ctx.fillStyle = '#57534e';
                        ctx.fillRect(ox, oy + half, half, ts - half);
                        ctx.fillStyle = '#f59e0b';
                        ctx.fillRect(ox, oy + half - 2, half, 3);
                        if (key === 'grid_11') {
                            ctx.fillStyle = '#0f172a';
                            ctx.fillRect(ox + half - 2, oy + half, 2, ts - half);
                        }
                    }
                    if (tr && !br) {
                        ctx.fillStyle = '#57534e';
                        ctx.fillRect(ox + half, oy + half, ts - half, ts - half);
                        ctx.fillStyle = '#f59e0b';
                        ctx.fillRect(ox + half, oy + half - 2, ts - half, 3);
                        if (key === 'grid_7') {
                            ctx.fillStyle = '#0f172a';
                            ctx.fillRect(ox + half, oy + half, 2, ts - half);
                        }
                    }
                } else if (key.startsWith('wall_mid')) {
                    const isRightHalf = (key === 'wall_mid_l' || key === 'wall_mid_in_l');
                    const isLeftHalf = (key === 'wall_mid_r' || key === 'wall_mid_in_r');
                    const rx = isRightHalf ? ox + half : ox;
                    const rw = isRightHalf ? (ts - half) : (isLeftHalf ? half : ts);
                    ctx.fillStyle = isOptionalVar ? 'rgba(87, 83, 78, 0.65)' : '#57534e';
                    ctx.fillRect(rx, oy, rw, ts);
                    if (key === 'wall_mid_in_l') {
                        // Inner concave corner vertical AO crease inside occupied right half (x = ox + half)
                        ctx.fillStyle = '#0f172a';
                        ctx.fillRect(ox + half, oy, 2, ts);
                    } else if (key === 'wall_mid_in_r') {
                        // Inner concave corner vertical AO crease inside occupied left half (x = ox + half - 2)
                        ctx.fillStyle = '#0f172a';
                        ctx.fillRect(ox + half - 2, oy, 2, ts);
                    }
                } else if (key === 'var_wall_1') {
                    ctx.fillStyle = 'rgba(87, 83, 78, 0.55)';
                    ctx.fillRect(ox, oy, ts, ts);
                } else if (key.startsWith('wall_base') || key === 'var_base_1') {
                    const isRightHalf = (key === 'wall_base_l' || key === 'wall_base_in_l');
                    const isLeftHalf = (key === 'wall_base_r' || key === 'wall_base_in_r');
                    const rx = isRightHalf ? ox + half : ox;
                    const rw = isRightHalf ? (ts - half) : (isLeftHalf ? half : ts);
                    ctx.fillStyle = isOptionalVar ? 'rgba(87, 83, 78, 0.55)' : '#57534e';
                    ctx.fillRect(rx, oy, rw, half);
                    // Semi-transparent contact shadow band (`y = half .. half + 6`)
                    ctx.fillStyle = 'rgba(2, 6, 23, 0.50)';
                    ctx.fillRect(rx, oy + half, rw, Math.max(4, Math.floor(ts * 0.2)));
                    if (key === 'wall_base_in_l') {
                        ctx.fillStyle = '#0f172a';
                        ctx.fillRect(ox + half, oy, 2, half);
                    } else if (key === 'wall_base_in_r') {
                        ctx.fillStyle = '#0f172a';
                        ctx.fillRect(ox + half - 2, oy, 2, half);
                    }
                }

                // 3. Subtle 16px centerline crosshairs
                ctx.fillStyle = 'rgba(255, 255, 255, 0.14)';
                ctx.fillRect(ox + half, oy, 1, ts);
                ctx.fillRect(ox, oy + half, ts, 1);

                // 4. Tile cell border (highlight connected 3x5 standing island in Cols 0..2!)
                ctx.strokeStyle = c < 3 ? 'rgba(251, 191, 36, 0.55)' : (isOptionalVar ? 'rgba(148, 163, 184, 0.45)' : 'rgba(56, 189, 248, 0.45)');
                ctx.lineWidth = 1;
                ctx.strokeRect(ox + 0.5, oy + 0.5, ts - 1, ts - 1);

                // 5. Micro-label in bottom-right of each cell
                if (typeof ctx.fillText === 'function' && ts >= 24) {
                    const shortLabel = key.replace('wall_mid_', 'wm_').replace('wall_base_', 'wb_').replace('grid_', 'g');
                    ctx.fillStyle = 'rgba(2, 6, 23, 0.78)';
                    ctx.fillRect(ox + 1, oy + ts - 9, ts - 2, 8);
                    ctx.font = 'bold 7px monospace';
                    ctx.textAlign = 'center';
                    ctx.textBaseline = 'middle';
                    ctx.fillStyle = isOptionalVar ? '#cbd5e1' : (c < 3 ? '#fde68a' : '#bae6fd');
                    ctx.fillText(shortLabel, ox + half, oy + ts - 5);
                }
            }
        }

        return canvas;
    }

    /**
     * Generates and downloads `cliff_6x5_diorama_template.png` for external pixel-art editors.
     *
     * @param {number} [tileSize]
     */
    function downloadCliff6x5TemplatePng(tileSize) {
        const st = getState();
        const ts = tileSize || (st && st.TILE_SIZE) || 32;
        const canvas = generateCliff6x5TemplateCanvas(ts);
        if (!canvas) return null;

        const filename = `cliff_6x5_diorama_template_${ts}px.png`;
        if (typeof canvas.toBlob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            canvas.toBlob(blob => {
                if (!blob) return;
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = filename;
                if (document.body) document.body.appendChild(a);
                if (typeof a.click === 'function') a.click();
                if (a.parentNode) a.parentNode.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1500);
            }, 'image/png');
        } else if (typeof canvas.toDataURL === 'function') {
            const dataUrl = canvas.toDataURL('image/png');
            const a = document.createElement('a');
            a.href = dataUrl;
            a.download = filename;
            if (document.body) document.body.appendChild(a);
            if (typeof a.click === 'function') a.click();
            if (a.parentNode) a.parentNode.removeChild(a);
        }

        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
            root.TileWeaver.toast.showMessage(`Downloaded 6x5 Standing Diorama Template (${canvas.width}x${canvas.height}px)!`, 'success');
        }
        return canvas;
    }

    /**
     * Initializes event listeners on `#hud-cliff-panel` controls idempotently.
     */
    function initCliffBrushHudUI() {
        if (typeof document === 'undefined') return;

        const bindClick = (id, fn) => {
            const el = document.getElementById(id);
            if (el && !el._twCliffHudBound) {
                el._twCliffHudBound = true;
                el.addEventListener('click', fn);
            }
        };

        bindClick('btn-cliff-mode-raise', () => setCliffSculptMode('raise'));
        bindClick('btn-cliff-mode-lower', () => setCliffSculptMode('lower'));
        bindClick('btn-cliff-mode-flatten', () => setCliffSculptMode('flatten'));
        bindClick('btn-cliff-mode-stairs', () => setCliffSculptMode('stairs'));
        bindClick('btn-cliff-mode-ledge', () => setCliffSculptMode('ledge'));

        [1, 2, 3].forEach(r => {
            bindClick(`btn-cliff-radius-${r}`, () => {
                if (root.TileWeaver.tools && typeof root.TileWeaver.tools.setTerrainBrushRadius === 'function') {
                    root.TileWeaver.tools.setTerrainBrushRadius(r);
                } else {
                    const st = getState();
                    if (st) st.terrainBrushRadius = r;
                }
                syncCliffBrushHudUI();
            });
        });

        const wallHeights = getConstants().CLIFF_WALL_HEIGHTS || [1, 2, 3, 4, 5, 6];
        wallHeights.forEach(h => {
            bindClick(`btn-cliff-h${h}`, () => setCliffBrushHeight(h));
        });

        bindClick('btn-cliff-edge-mode', () => toggleCliffEdgeMode());

        syncCliffBrushHudUI();
    }

    const cliffBrushHudApi = {
        initCliffBrushHudUI,
        syncCliffBrushHudUI,
        setCliffSculptMode,
        setCliffBrushHeight,
        toggleCliffEdgeMode,
        generateCliff6x5TemplateCanvas,
        downloadCliff6x5TemplatePng
    };

    root.TileWeaver.cliffBrushHud = cliffBrushHudApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = cliffBrushHudApi;
    }
})();

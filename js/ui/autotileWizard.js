/**
 * @fileoverview Visual Autotile & Terrain Mapper Wizard Modal Module
 * @subsystem Modals, Wizards & Material Studio
 * @frameBudget 0ms in rAF loop / < 1.5ms per modal interaction
 * @coordinateSpace ScreenPX -> CanvasDPR -> ViewportPanZoom -> GridTileXY
 * @stateInvariants Reads and mutates window.TileWeaver.state (state.autotiles, state.materials, state.terrainMapping, state.wizardMapping)
 * @historyTracked Snapshots recorded via history.pushHistoryState() upon autotile persistence
 * @exportCompatibility Native JSON v3.3 / Tiled TMJ 1.10+ autotile & material schema
 */

(function() {
    window.TileWeaver = window.TileWeaver || {};

    const {
        MODE_SLOTS,
        CLIFF_DIORAMA_6X5_MATRIX,
        DUALGRID_6X3_MATRIX,
        WALL_9X3_MATRIX,
        WALLPAPER_4X4_MATRIX,
        WALLPAPER_STUDIO_6X5_MATRIX
    } = window.TileWeaver.constants;
    const { state } = window.TileWeaver.stateModule;
    const { showMessage } = window.TileWeaver.toast;
    const { getGridCoordinates } = window.TileWeaver.rendering;

    // Multi-Partner Carousel & Interactive Viewport State for Terrain Wizard
    let wizardActiveMaterial = null;
    let wizardPartnerList = [];
    let wizardIncomingAutotiles = [];
    let wizardActivePartnerIndex = 0;
    let stagedPrunedAutotileIds = [];
    let terrainWizardZoom = 1.0;
    let showSiblingPartnerOutlines = true;
    let terrainPreviewMode = 'scene'; // 'scene' (organic assembled island) | 'sheet' (6x3 slot matrix)
    let previewHoveredSlotKey = null;
    let manualMat1Color = null;
    let manualMat2Color = null;
    let isWizardSpaceDown = false;
    let isWizardPanning = false;
    let wizardPanStartX = 0;
    let wizardPanStartY = 0;
    let wizardScrollStartLeft = 0;
    let wizardScrollStartTop = 0;

    // Closed, perimeter-0 vertex-consistent 6x3 Dual-Grid Island & Cove Showcase Matrix
    // (V[0..3][0..6] has 0 on all 4 outer borders so no duplicated/clipped half-island appears on the right edge)
    const PREVIEW_ISLAND_SCENE_MATRIX = [
        ['grid_8',  'grid_12', 'grid_12', 'grid_12', 'grid_4', 'grid_0'],
        ['grid_10', 'grid_15', 'grid_15', 'grid_7',  'grid_1', 'grid_0'],
        ['grid_2',  'grid_3',  'grid_3',  'grid_1',  'grid_0', 'grid_0']
    ];

    function hexToRgba(hex, alpha) {
        const clean = String(hex || '').replace('#', '').trim();
        if (clean.length === 6) {
            const r = parseInt(clean.slice(0, 2), 16);
            const g = parseInt(clean.slice(2, 4), 16);
            const b = parseInt(clean.slice(4, 6), 16);
            if (!isNaN(r) && !isNaN(g) && !isNaN(b)) {
                return `rgba(${r}, ${g}, ${b}, ${alpha})`;
            }
        }
        return `rgba(20, 184, 166, ${alpha})`;
    }

    /** Formats a Dual-Grid slot as a canonical 4-bit binary string (BR, BL, TR, TL -> e.g. '0011', '1011', '1111') */
    function formatDualGridBinaryBadge(slot) {
        if (!slot) return '';
        if (Array.isArray(slot.corners) && slot.corners.length === 4) {
            const [c0, c1, c2, c3] = slot.corners; // TL, TR, BL, BR
            return `${c3}${c2}${c1}${c0}`;
        }
        const rawIdx = parseInt(String(slot.key || '').replace('grid_', ''), 10);
        if (!isNaN(rawIdx) && rawIdx >= 0 && rawIdx <= 15) {
            return rawIdx.toString(2).padStart(4, '0');
        }
        return String(slot.key || '');
    }

    /** Computes exact grid coordinates on #terrain-tileset-canvas independent of global state.tilesetZoom */
    function getWizardTilesetCoords(canvas, event) {
        if (!canvas || !event) return { x: 0, y: 0, col: 0, row: 0 };
        if (typeof event.clientX !== 'number' || typeof event.clientY !== 'number') {
            return getGridCoordinates(canvas, event);
        }
        const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
        if (!rect || !rect.width || !rect.height) {
            return getGridCoordinates(canvas, event);
        }
        const scaleX = canvas.width > 0 ? (canvas.width / rect.width) : 1;
        const scaleY = canvas.height > 0 ? (canvas.height / rect.height) : 1;
        const localX = (event.clientX - rect.left) * scaleX;
        const localY = (event.clientY - rect.top) * scaleY;
        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
        const margin = ts ? (ts.margin || 0) : 0;
        const spacing = ts ? (ts.spacing || 0) : 0;
        const step = Math.max(1, (state.TILE_SIZE || 32) + spacing);
        return {
            x: Math.round(localX),
            y: Math.round(localY),
            col: Math.floor(Math.max(0, localX - margin) / step),
            row: Math.floor(Math.max(0, localY - margin) / step)
        };
    }

    /** Updates Terrain Wizard zoom factor (0.25x .. 4.0x) and refreshes canvas CSS dimensions */
    function setTerrainWizardZoom(nextZoom) {
        terrainWizardZoom = Math.max(0.25, Math.min(4.0, Math.round((nextZoom || 1.0) * 100) / 100));
        const zoomLabel = document.getElementById('terrain-zoom-label');
        if (zoomLabel) zoomLabel.textContent = `${Math.round(terrainWizardZoom * 100)}%`;
        renderTerrainTilesetCanvas();
    }

    /** Fits the active tileset inside #terrain-tileset-container */
    function fitTerrainWizardTileset() {
        const container = document.getElementById('terrain-tileset-container');
        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
        if (!container || !ts || !ts.image) {
            setTerrainWizardZoom(1.0);
            return;
        }
        const rect = container.getBoundingClientRect ? container.getBoundingClientRect() : null;
        const availW = Math.max(120, ((rect && rect.width) || container.clientWidth || 560) - 28);
        const availH = Math.max(120, ((rect && rect.height) || container.clientHeight || 360) - 28);
        const imgW = ts.image.naturalWidth || ts.image.width || 320;
        const imgH = ts.image.naturalHeight || ts.image.height || 320;
        const fitScale = Math.min(2.0, Math.max(0.25, Math.min(availW / imgW, availH / imgH)));
        setTerrainWizardZoom(fitScale);
    }

    /** Updates #terrain-wizard-tileset-select, #terrain-wizard-margin, #terrain-wizard-spacing, #btn-terrain-wizard-extruded, and #btn-terrain-toggle-partner-outlines */
    function syncWizardToolbarInputs() {
        const tsSelect = document.getElementById('terrain-wizard-tileset-select');
        const marginEl = document.getElementById('terrain-wizard-margin');
        const spacingEl = document.getElementById('terrain-wizard-spacing');
        const extrudeBtn = document.getElementById('btn-terrain-wizard-extruded');
        const partnerBtn = document.getElementById('btn-terrain-toggle-partner-outlines');

        if (tsSelect) {
            tsSelect.innerHTML = '';
            const gridSets = [];
            (state.tilesets || []).forEach((t, idx) => {
                if (t && !t.isCollection) gridSets.push({ t, idx });
            });
            if (gridSets.length === 0) {
                const opt = document.createElement('option');
                opt.value = '';
                opt.textContent = 'No Tileset';
                tsSelect.appendChild(opt);
                tsSelect.value = '';
            } else {
                gridSets.forEach(({ t, idx }) => {
                    const opt = document.createElement('option');
                    opt.value = String(idx);
                    opt.textContent = t.name || `Tileset ${idx + 1}`;
                    if (idx === state.activeTilesetIndex) opt.selected = true;
                    tsSelect.appendChild(opt);
                });
                tsSelect.value = gridSets.some(({ idx }) => idx === state.activeTilesetIndex)
                    ? String(state.activeTilesetIndex)
                    : String(gridSets[0].idx);
            }
        }

        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
        const mVal = ts ? (ts.margin || 0) : 0;
        const sVal = ts ? (ts.spacing || 0) : 0;
        if (marginEl) marginEl.value = mVal;
        if (spacingEl) spacingEl.value = sVal;

        if (extrudeBtn) {
            const isExtruded = (mVal > 0 && sVal === mVal * 2);
            extrudeBtn.className = isExtruded
                ? "ml-0.5 px-1.5 py-0.5 rounded bg-emerald-700 hover:bg-emerald-600 border border-emerald-400 text-white font-bold transition-colors whitespace-nowrap shadow-sm"
                : "ml-0.5 px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 font-semibold transition-colors whitespace-nowrap";
        }

        if (partnerBtn) {
            partnerBtn.className = showSiblingPartnerOutlines
                ? "px-1.5 py-0.5 rounded bg-teal-950/90 border border-teal-500/80 text-teal-200 text-[10px] font-bold flex items-center gap-1 transition-colors whitespace-nowrap"
                : "px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-slate-400 text-[10px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap";
            partnerBtn.innerHTML = showSiblingPartnerOutlines
                ? `<i class="ph ph-eye text-xs"></i> <span>Partners</span>`
                : `<i class="ph ph-eye-slash text-xs"></i> <span>Partners</span>`;
        }
    }

    /** Syncs in-wizard Tileset selector, Margin/Spacing spinboxes, Extruded pill, and Partner Outlines button */
    function refreshWizardTilesetMetrics() {
        dominantColorCache.clear();
        syncWizardToolbarInputs();

        const modal = document.getElementById('terrain-wizard-modal');
        if (modal && modal.classList && !modal.classList.contains('hidden')) {
            renderTerrainMaterialHeaderSwatches();
            renderPartnerTabsStrip();
            renderTerrainTilesetCanvas();
            renderTerrainPreview();
        }
    }

    /** Syncs active partner's live mapping & completion count into wizardPartnerList immediately */
    function syncActivePartnerWorkingState() {
        if (!wizardPartnerList || !wizardPartnerList[wizardActivePartnerIndex]) return;
        if (state.terrainWizardMode === 'cliff' || state.terrainWizardMode === 'wall') return;
        const curr = wizardPartnerList[wizardActivePartnerIndex];
        curr.mapping = cloneMapping(state.terrainMapping || {});
        const m2Val = document.getElementById('terrain-mat2-name')?.value.trim();
        if (m2Val) curr.partnerName = m2Val;
        const p2Val = parseInt(document.getElementById('terrain-mat2-priority')?.value, 10);
        if (!isNaN(p2Val)) curr.priority = p2Val;
        curr.isOverlayMode = !!state.isOverlayWizardMode;
        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
        if (ts) curr.tilesetId = ts.id;
    }

    /** Dynamically updates #terrain-autotile-name to 'Mat1 ↔ Mat2' unless manually customized by user */
    function syncAutoGeneratedAutotileName() {
        if (state.terrainWizardMode !== 'ground') return;
        const nameInput = document.getElementById('terrain-autotile-name');
        if (!nameInput || (nameInput.dataset && nameInput.dataset.userEdited === 'true')) return;
        const m1 = document.getElementById('terrain-mat1-name')?.value.trim() || 'Base';
        const m2 = document.getElementById('terrain-mat2-name')?.value.trim() || 'Overlay';
        const generated = `${m1} ↔ ${m2}`;
        nameInput.value = generated;
        if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex] && !wizardPartnerList[wizardActivePartnerIndex].customAutotileName) {
            wizardPartnerList[wizardActivePartnerIndex].autotileName = generated;
        }
    }

    function escapeHtml(val) {
        if (window.TileWeaver.dom && typeof window.TileWeaver.dom.escapeHtml === 'function') {
            return window.TileWeaver.dom.escapeHtml(val);
        }
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // Reusable Offscreen Canvas Buffer & Color Memoization Cache
    let cachedColorCanvas = null;
    let cachedColorCtx = null;
    const dominantColorCache = new Map();

    /**
     * Returns a reusable offscreen 2D canvas rendering context with willReadFrequently optimization.
     * Eliminates temporary DOM element creation during dominant color extraction.
     * @param {number} size - Square dimension in pixels (e.g., TILE_SIZE)
     * @returns {CanvasRenderingContext2D}
     */
    function getOffscreenColorContext(size) {
        if (!cachedColorCanvas) {
            cachedColorCanvas = document.createElement('canvas');
            cachedColorCanvas.width = size;
            cachedColorCanvas.height = size;
            cachedColorCtx = cachedColorCanvas.getContext('2d', { willReadFrequently: true });
        } else if (cachedColorCanvas.width !== size || cachedColorCanvas.height !== size) {
            cachedColorCanvas.width = size;
            cachedColorCanvas.height = size;
        }
        return cachedColorCtx;
    }

    /**
     * Performs an isolated deep copy of an autotile/terrain mapping dictionary.
     * Ensures variation arrays and coordinate objects are completely cloned without JSON serialization overhead.
     * @param {Object} mapping - Source slot mapping dictionary
     * @returns {Object} Deep-cloned mapping dictionary
     */
    function cloneMapping(mapping) {
        if (!mapping || typeof mapping !== 'object') return {};
        const result = {};
        for (const [key, val] of Object.entries(mapping)) {
            if (Array.isArray(val)) {
                result[key] = val.map(v => ({
                    tx: v.tx ?? 0,
                    ty: v.ty ?? 0,
                    rate: v.rate ?? 100,
                    weight: v.weight ?? 100,
                    locked: !!v.locked,
                    isBase: !!v.isBase
                }));
            } else if (val && typeof val === 'object') {
                result[key] = { tx: val.tx ?? 0, ty: val.ty ?? 0 };
            }
        }
        return result;
    }

    /**
     * Registers modal event listeners for both Autotile Wizard and Terrain Wizard.
     */
    function initAutotileWizardUI() {
        // 1. Single-Material Autotile Wizard Listeners
        const btnOpenAutoWiz = document.getElementById('btn-open-autotile-wizard');
        if (btnOpenAutoWiz && !btnOpenAutoWiz._twWizBound) {
            btnOpenAutoWiz._twWizBound = true;
            btnOpenAutoWiz.addEventListener('click', openAutotileWizard);
        }
        document.getElementById('btn-close-wizard')?.addEventListener('click', closeWizard);
        document.getElementById('btn-wizard-cancel')?.addEventListener('click', closeWizard);

        // Mode Selection Tabs (Single-Material modes: 9slice, 16tile, 25tile, 47tile)
        document.getElementById('tab-mode-9slice')?.addEventListener('click', () => setWizardMode('9slice'));
        document.getElementById('tab-mode-16tile')?.addEventListener('click', () => setWizardMode('16tile'));
        document.getElementById('tab-mode-25tile')?.addEventListener('click', () => setWizardMode('25tile'));
        document.getElementById('tab-mode-47tile')?.addEventListener('click', () => setWizardMode('47tile'));

        // Quick Auto-Detect Presets
        document.getElementById('btn-wizard-auto-3x3')?.addEventListener('click', () => applyWizardPreset('3x3'));
        document.getElementById('btn-wizard-auto-4x4')?.addEventListener('click', () => applyWizardPreset('4x4'));
        document.getElementById('btn-wizard-auto-5x5')?.addEventListener('click', () => applyWizardPreset('5x5'));
        document.getElementById('btn-wizard-auto-rpgmaker')?.addEventListener('click', () => applyWizardPreset('rpgmaker'));

        document.getElementById('btn-wizard-save')?.addEventListener('click', saveWizardAutotile);

        // Click tileset canvas in Autotile Wizard
        const wizardTilesetCanvas = document.getElementById('wizard-tileset-canvas');
        if (wizardTilesetCanvas) {
            wizardTilesetCanvas.addEventListener('click', (e) => {
                const { col, row } = getGridCoordinates(wizardTilesetCanvas, e);
                if (state.wizardActiveSlotKey) {
                    state.wizardMapping[state.wizardActiveSlotKey] = { tx: col, ty: row };
                    
                    // Auto-advance to next slot
                    const slots = MODE_SLOTS[state.wizardMode] || [];
                    const currIdx = slots.findIndex(s => s.key === state.wizardActiveSlotKey);
                    if (currIdx >= 0 && currIdx < slots.length - 1) {
                        state.wizardActiveSlotKey = slots[currIdx + 1].key;
                    }

                    renderWizardSlotButtons();
                    renderWizardTilesetCanvas();
                    renderWizardPreview();
                    updateSlotTooltip();
                }
            });
        }

        // 2. Dual-Material Terrain, Cliff & Wall Wizard Listeners
        const btnOpenTerrainWiz = document.getElementById('btn-open-terrain-wizard');
        if (btnOpenTerrainWiz && !btnOpenTerrainWiz._twWizBound) {
            btnOpenTerrainWiz._twWizBound = true;
            btnOpenTerrainWiz.addEventListener('click', openTerrainWizard);
        }
        document.getElementById('btn-close-terrain-wizard')?.addEventListener('click', closeTerrainWizard);
        document.getElementById('btn-terrain-cancel')?.addEventListener('click', closeTerrainWizard);
        document.getElementById('btn-terrain-add-partner')?.addEventListener('click', () => addNewWizardPartnerTransition());
        document.getElementById('btn-terrain-auto-overlay')?.addEventListener('click', () => toggleTerrainPresetPlacement('overlay'));
        document.getElementById('btn-terrain-auto-dualgrid')?.addEventListener('click', () => toggleTerrainPresetPlacement('dualgrid'));
        document.getElementById('btn-terrain-auto-cliff6x5')?.addEventListener('click', () => toggleTerrainPresetPlacement('cliff6x5'));
        document.getElementById('btn-terrain-download-cliff-template')?.addEventListener('click', () => {
            if (window.TileWeaver.cliffBrushHud && typeof window.TileWeaver.cliffBrushHud.downloadCliff6x5TemplatePng === 'function') {
                window.TileWeaver.cliffBrushHud.downloadCliff6x5TemplatePng();
            }
        });
        document.getElementById('btn-terrain-auto-wall9x3')?.addEventListener('click', () => toggleTerrainPresetPlacement('wall9x3'));
        document.getElementById('btn-terrain-auto-wallpaper4x4')?.addEventListener('click', () => toggleTerrainPresetPlacement('wallpaper4x4'));
        document.getElementById('btn-terrain-auto-wallpaper6x5')?.addEventListener('click', () => toggleTerrainPresetPlacement('wallpaper6x5'));
        document.getElementById('btn-terrain-download-wallpaper-template')?.addEventListener('click', () => {
            if (window.TileWeaver.wallpaperBrushHud && typeof window.TileWeaver.wallpaperBrushHud.downloadWallpaperTemplatePng === 'function') {
                const m = state.terrainMapping || {};
                const mappedCount = Object.keys(m).length;
                const hasStudioMapped = Boolean(m.shadow_l || m.shadow_c || m.shadow_r || m.out_top_l || m.out_top_r || m.var_top_1 || m.var_mid_1 || m.var_bot_1);
                const useCore4x4 = state.presetPlacementType === 'wallpaper4x4' || (mappedCount > 0 && !hasStudioMapped);
                window.TileWeaver.wallpaperBrushHud.downloadWallpaperTemplatePng(state.TILE_SIZE || 32, useCore4x4 ? '4x4' : '6x5');
            }
        });
        document.getElementById('btn-wall-submode-9x3')?.addEventListener('click', () => setWallWizardSubMode('wall_9x3'));
        document.getElementById('btn-wall-submode-wallpaper')?.addEventListener('click', () => setWallWizardSubMode('wallpaper'));
        document.getElementById('btn-terrain-save')?.addEventListener('click', () => saveTerrainAutotile());
        document.getElementById('btn-terrain-save-next')?.addEventListener('click', () => saveTerrainAutotile({ keepOpenForNext: true }));

        // Manual Color Picker Overrides on Material 1 & Material 2 Dots
        document.getElementById('terrain-mat1-color-picker')?.addEventListener('input', (e) => {
            manualMat1Color = e.target.value || null;
            renderTerrainMaterialHeaderSwatches();
            renderTerrainTilesetCanvas();
            renderTerrainPreview();
            updateTerrainSlotTooltip();
        });
        document.getElementById('terrain-mat2-color-picker')?.addEventListener('input', (e) => {
            manualMat2Color = e.target.value || null;
            if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex] && manualMat2Color) {
                wizardPartnerList[wizardActivePartnerIndex].partnerColor = manualMat2Color;
            }
            renderTerrainMaterialHeaderSwatches();
            renderPartnerTabsStrip();
            renderTerrainTilesetCanvas();
            renderTerrainPreview();
            updateTerrainSlotTooltip();
        });

        // Track explicit user edits on Autotile Name & Material 2 Priority
        document.getElementById('terrain-autotile-name')?.addEventListener('input', (e) => {
            if (e && e.target && e.target.dataset) e.target.dataset.userEdited = 'true';
        });
        document.getElementById('terrain-mat2-priority')?.addEventListener('input', (e) => {
            if (e && e.target && e.target.dataset) e.target.dataset.userEdited = 'true';
            syncActivePartnerWorkingState();
        });

        // In-Wizard Tileset, Margin/Spacing, Extruded Preset, Sibling Outlines & Zoom Controls
        document.getElementById('terrain-wizard-tileset-select')?.addEventListener('change', (e) => {
            const nextIdx = parseInt(e.target.value, 10);
            if (!isNaN(nextIdx) && state.tilesets && state.tilesets[nextIdx]) {
                state.activeTilesetIndex = nextIdx;
                syncActivePartnerWorkingState();
                if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                    window.TileWeaver.tilesetManager.renderTilesetSelect();
                }
                if (window.TileWeaver.rendering && typeof window.TileWeaver.rendering.drawTileset === 'function') {
                    window.TileWeaver.rendering.drawTileset();
                }
                refreshWizardTilesetMetrics();
            }
        });

        const applyInWizardGridMetric = (nextMargin, nextSpacing) => {
            const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
            if (!ts || ts.isCollection) return;
            ts.margin = Math.max(0, nextMargin || 0);
            ts.spacing = Math.max(0, nextSpacing || 0);
            const imgW = ts.image ? (ts.image.naturalWidth || ts.image.width || 0) : (ts.imagewidth || 0);
            const imgH = ts.image ? (ts.image.naturalHeight || ts.image.height || 0) : (ts.imageheight || 0);
            const tw = ts.tilewidth || state.TILE_SIZE || 32;
            const th = ts.tileheight || state.TILE_SIZE || 32;
            if (imgW > 0 && imgH > 0) {
                ts.columns = Math.max(1, Math.floor(Math.max(0, imgW - 2 * ts.margin + ts.spacing) / Math.max(1, tw + ts.spacing)));
                const rows = Math.max(1, Math.floor(Math.max(0, imgH - 2 * ts.margin + ts.spacing) / Math.max(1, th + ts.spacing)));
                ts.tilecount = ts.columns * rows;
            }
            if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                window.TileWeaver.tilesetManager.renderTilesetSelect();
            }
            if (window.TileWeaver.rendering) {
                if (typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') window.TileWeaver.rendering.markAllChunksDirty();
                if (typeof window.TileWeaver.rendering.drawTileset === 'function') window.TileWeaver.rendering.drawTileset();
                if (typeof window.TileWeaver.rendering.drawMap === 'function') window.TileWeaver.rendering.drawMap();
            }
            refreshWizardTilesetMetrics();
        };

        document.getElementById('terrain-wizard-margin')?.addEventListener('input', (e) => {
            const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
            applyInWizardGridMetric(parseInt(e.target.value, 10) || 0, ts ? (ts.spacing || 0) : 0);
        });
        document.getElementById('terrain-wizard-spacing')?.addEventListener('input', (e) => {
            const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
            applyInWizardGridMetric(ts ? (ts.margin || 0) : 0, parseInt(e.target.value, 10) || 0);
        });
        document.getElementById('btn-terrain-wizard-extruded')?.addEventListener('click', () => {
            const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
            if (!ts) return;
            const isCurrentlyExtruded = (ts.margin === 1 && ts.spacing === 2);
            applyInWizardGridMetric(isCurrentlyExtruded ? 0 : 1, isCurrentlyExtruded ? 0 : 2);
            showMessage(isCurrentlyExtruded ? "Reset tileset grid to unextruded (Margin: 0, Spacing: 0)." : "Applied 1px extruded grid settings (Margin: 1, Spacing: 2)!", "info");
        });

        document.getElementById('btn-terrain-toggle-partner-outlines')?.addEventListener('click', () => {
            showSiblingPartnerOutlines = !showSiblingPartnerOutlines;
            refreshWizardTilesetMetrics();
        });

        document.getElementById('btn-terrain-zoom-out')?.addEventListener('click', () => setTerrainWizardZoom(terrainWizardZoom - 0.25));
        document.getElementById('btn-terrain-zoom-in')?.addEventListener('click', () => setTerrainWizardZoom(terrainWizardZoom + 0.25));
        document.getElementById('btn-terrain-zoom-fit')?.addEventListener('click', () => fitTerrainWizardTileset());

        // Interactive Live Preview Mode Toggles & Hover/Click Slot Selection
        const setPreviewMode = (nextMode) => {
            terrainPreviewMode = nextMode;
            const btnScene = document.getElementById('btn-terrain-preview-scene');
            const btnSheet = document.getElementById('btn-terrain-preview-sheet');
            const activeCls = "px-1.5 py-0.5 bg-teal-600 rounded text-white font-bold transition-colors shadow";
            const idleCls = "px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 rounded text-slate-300 font-bold transition-colors";
            if (btnScene) btnScene.className = nextMode === 'scene' ? activeCls : idleCls;
            if (btnSheet) btnSheet.className = nextMode === 'sheet' ? activeCls : idleCls;
            renderTerrainPreview();
        };
        document.getElementById('btn-terrain-preview-scene')?.addEventListener('click', () => setPreviewMode('scene'));
        document.getElementById('btn-terrain-preview-sheet')?.addEventListener('click', () => setPreviewMode('sheet'));

        const previewCanvas = document.getElementById('terrain-preview-canvas');
        if (previewCanvas) {
            const getPreviewSlotAtEvent = (e) => {
                if (state.terrainWizardMode !== 'ground' || typeof e.clientX !== 'number') return null;
                const rect = previewCanvas.getBoundingClientRect ? previewCanvas.getBoundingClientRect() : null;
                if (!rect || !rect.width || !rect.height) return null;
                const c = Math.floor(((e.clientX - rect.left) / rect.width) * 6);
                const r = Math.floor(((e.clientY - rect.top) / rect.height) * 3);
                if (r < 0 || r >= 3 || c < 0 || c >= 6) return null;
                const mat = terrainPreviewMode === 'scene' ? PREVIEW_ISLAND_SCENE_MATRIX : DUALGRID_6X3_MATRIX;
                return mat[r] ? mat[r][c] : null;
            };
            previewCanvas.addEventListener('mousemove', (e) => {
                const sKey = getPreviewSlotAtEvent(e);
                if (sKey !== previewHoveredSlotKey) {
                    previewHoveredSlotKey = sKey;
                    renderTerrainPreview();
                    renderTerrainTilesetCanvas();
                }
            });
            previewCanvas.addEventListener('mouseleave', () => {
                if (previewHoveredSlotKey !== null) {
                    previewHoveredSlotKey = null;
                    renderTerrainPreview();
                    renderTerrainTilesetCanvas();
                }
            });
            previewCanvas.addEventListener('click', (e) => {
                const sKey = getPreviewSlotAtEvent(e);
                if (sKey) {
                    state.terrainActiveSlotKey = sKey;
                    renderTerrainMaterialHeaderSwatches();
                    renderTerrainSlotButtons();
                    renderTerrainTilesetCanvas();
                    renderTerrainPreview();
                    updateTerrainSlotTooltip();
                }
            });
        }

        // Ctrl+Wheel Zoom & Space+Drag / Middle-Mouse Pan on #terrain-tileset-container
        const terrainContainer = document.getElementById('terrain-tileset-container');
        if (terrainContainer) {
            terrainContainer.addEventListener('wheel', (e) => {
                e.stopPropagation();
                if (e.ctrlKey || e.metaKey) {
                    e.preventDefault();
                    setTerrainWizardZoom(terrainWizardZoom + (e.deltaY < 0 ? 0.25 : -0.25));
                }
            }, { passive: false });

            terrainContainer.addEventListener('mousedown', (e) => {
                if (e.button === 1 || (e.button === 0 && isWizardSpaceDown)) {
                    e.preventDefault();
                    isWizardPanning = true;
                    wizardPanStartX = e.clientX;
                    wizardPanStartY = e.clientY;
                    wizardScrollStartLeft = terrainContainer.scrollLeft || 0;
                    wizardScrollStartTop = terrainContainer.scrollTop || 0;
                    terrainContainer.classList.add('cursor-grabbing');
                }
            });
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('mousemove', (e) => {
                if (!isWizardPanning || !terrainContainer) return;
                terrainContainer.scrollLeft = wizardScrollStartLeft - (e.clientX - wizardPanStartX);
                terrainContainer.scrollTop = wizardScrollStartTop - (e.clientY - wizardPanStartY);
            });
            window.addEventListener('mouseup', () => {
                if (isWizardPanning) {
                    isWizardPanning = false;
                    terrainContainer?.classList.remove('cursor-grabbing');
                }
            });
            window.addEventListener('keydown', (e) => {
                if (e && e.code === 'Space') {
                    const modal = document.getElementById('terrain-wizard-modal');
                    const tag = (document.activeElement && document.activeElement.tagName) ? document.activeElement.tagName.toUpperCase() : '';
                    if (modal && !modal.classList.contains('hidden') && tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
                        isWizardSpaceDown = true;
                        terrainContainer?.classList.add('cursor-grab');
                    }
                }
            });
            window.addEventListener('keyup', (e) => {
                if (e && e.code === 'Space') {
                    isWizardSpaceDown = false;
                    isWizardPanning = false;
                    terrainContainer?.classList.remove('cursor-grab', 'cursor-grabbing');
                }
            });
        }

        // Top Mode Tabs (Ground Terrain vs Cliffside Set vs Wall / Fence Set)
        document.getElementById('tab-terrain-ground')?.addEventListener('click', () => setTerrainWizardMode('ground'));
        document.getElementById('tab-terrain-cliff')?.addEventListener('click', () => setTerrainWizardMode('cliff'));
        document.getElementById('tab-terrain-wall')?.addEventListener('click', () => setTerrainWizardMode('wall'));

        // Live Cliff Preview Wall Height Buttons (1x..6x)
        [1, 2, 3, 4, 5, 6].forEach(h => {
            document.getElementById(`btn-preview-h${h}`)?.addEventListener('click', () => setCliffPreviewHeight(h));
        });

        // Header Material Swatch Card Click Listeners
        document.getElementById('btn-terrain-swatch-mat1')?.addEventListener('click', () => {
            const isWpSub = state.terrainWizardMode === 'wall' && state.wallWizardSubMode === 'wallpaper';
            state.terrainActiveSlotKey = state.terrainWizardMode === 'cliff'
                ? 'grid_15'
                : (state.terrainWizardMode === 'wall' ? (isWpSub ? 'top_c' : 'post') : 'grid_0');
            renderTerrainMaterialHeaderSwatches();
            renderTerrainSlotButtons();
            renderTerrainTilesetCanvas();
            updateTerrainSlotTooltip();
        });

        document.getElementById('btn-terrain-swatch-mat2')?.addEventListener('click', () => {
            state.terrainActiveSlotKey = state.terrainWizardMode === 'cliff' ? 'wall_mid_c' : 'grid_15';
            renderTerrainMaterialHeaderSwatches();
            renderTerrainSlotButtons();
            renderTerrainTilesetCanvas();
            updateTerrainSlotTooltip();
        });

        // Material Select Dropdown Listeners
        document.getElementById('terrain-mat1-select')?.addEventListener('change', handleMaterial1SelectChange);
        document.getElementById('terrain-mat2-select')?.addEventListener('change', handleMaterial2SelectChange);

        // Name input change updates guidance card text, syncs dropdowns, and updates transition slot labels dynamically
        const syncMaterialInputWithSelect = (isMat1) => {
            const inputEl = document.getElementById(isMat1 ? 'terrain-mat1-name' : 'terrain-mat2-name');
            const selectEl = document.getElementById(isMat1 ? 'terrain-mat1-select' : 'terrain-mat2-select');
            if (!inputEl || !selectEl || state.terrainWizardMode !== 'ground') return;
            const typed = inputEl.value.trim().toLowerCase();
            const matched = typed ? (state.materials || []).find(m => m && !m.isCliff && !m.isWall && m.name && m.name.toLowerCase() === typed) : null;
            const prevSelectVal = selectEl.value;
            const nextSelectVal = matched ? matched.id : '__new__';
            if (prevSelectVal !== nextSelectVal) {
                selectEl.value = nextSelectVal;
                const slotKey = isMat1 ? 'grid_0' : 'grid_15';
                if (matched) {
                    state.terrainMapping = state.terrainMapping || {};
                    const vars = getExistingMaterialVariations(matched.name) || [{ tx: matched.tx || 0, ty: matched.ty || 0, weight: 100 }];
                    state.terrainMapping[slotKey] = vars;
                } else if (prevSelectVal !== '__new__' && !wizardActiveMaterial && !state.editingAutotileId) {
                    const prevMat = (state.materials || []).find(m => m && m.id === prevSelectVal);
                    const curVars = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, slotKey);
                    if (prevMat && curVars.length === 1 && curVars[0].tx === (prevMat.tx || 0) && curVars[0].ty === (prevMat.ty || 0)) {
                        delete state.terrainMapping[slotKey];
                    }
                }
                if (!isMat1 && wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
                    const curr = wizardPartnerList[wizardActivePartnerIndex];
                    curr.partnerMatId = nextSelectVal;
                    curr.priority = (matched && typeof matched.priority === 'number')
                        ? matched.priority
                        : getNextDefaultPartnerPriority();
                    const priorityInput = document.getElementById('terrain-mat2-priority');
                    if (priorityInput) priorityInput.value = curr.priority;
                }
                syncActivePartnerWorkingState();
                renderTerrainMaterialHeaderSwatches();
                renderPartnerTabsStrip();
                renderTerrainTilesetCanvas();
                renderTerrainPreview();
            }
        };

        const handleMaterialNameChange = (e) => {
            if (e && e.target && e.target.id === 'terrain-mat1-name') {
                manualMat1Color = null;
                syncMaterialInputWithSelect(true);
            } else if (e && e.target && e.target.id === 'terrain-mat2-name') {
                manualMat2Color = null;
                syncMaterialInputWithSelect(false);
            }
            syncAutoGeneratedAutotileName();
            if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
                wizardPartnerList[wizardActivePartnerIndex].partnerName = document.getElementById('terrain-mat2-name')?.value.trim() || 'Partner';
                renderPartnerTabsStrip();
            }
            renderTerrainMaterialHeaderSwatches();
            updateTerrainSlotTooltip();
            renderTerrainSlotButtons();
        };
        document.getElementById('terrain-mat1-name')?.addEventListener('input', handleMaterialNameChange);
        document.getElementById('terrain-mat2-name')?.addEventListener('input', handleMaterialNameChange);

        // Click tileset canvas in Terrain Wizard
        const terrainTilesetCanvas = document.getElementById('terrain-tileset-canvas');
        if (terrainTilesetCanvas) {
            terrainTilesetCanvas.addEventListener('click', (e) => {
                if (isWizardSpaceDown || isWizardPanning) return;
                const { col, row } = getWizardTilesetCoords(terrainTilesetCanvas, e);

                // Handle Interactive Preset Placement Mode Commitment (Dual-Grid, Overlay, Cliff6x5 Diorama, or Wall9x3)
                if (state.terrainPresetPlacementActive) {
                    const presetType = state.presetPlacementType || 'dualgrid';
                    let overlayBaseStatus = null;
                    if (presetType === 'wallpaper4x4') {
                        applyWallpaper4x4PresetAt(col, row);
                    } else if (presetType === 'wallpaper6x5') {
                        applyWallpaper6x5PresetAt(col, row);
                    } else if (presetType === 'wall9x3' || presetType === 'wall') {
                        applyWall9x3PresetAt(col, row);
                    } else if (presetType === 'cliff6x5') {
                        applyCliff6x5PresetAt(col, row);
                    } else if (presetType === 'overlay') {
                        overlayBaseStatus = applyOverlay15PresetAt(col, row);
                    } else {
                        applyTerrainPresetAt(col, row);
                    }

                    state.terrainPresetPlacementActive = false;
                    state.terrainPresetHoverCol = -1;
                    state.terrainPresetHoverRow = -1;

                    updateTerrainPresetButtonsUI();
                    renderTerrainMaterialHeaderSwatches();
                    syncActivePartnerWorkingState();
                    renderPartnerTabsStrip();
                    renderTerrainSlotButtons();
                    renderTerrainTilesetCanvas();
                    renderTerrainPreview();
                    updateTerrainSlotTooltip();

                    if (presetType === 'overlay' && overlayBaseStatus === 'needs_base') {
                        const m1Label = document.getElementById('terrain-mat1-name')?.value.trim() || 'Material 1 (Base)';
                        const m2Label = document.getElementById('terrain-mat2-name')?.value.trim() || 'Material 2 (Overlay)';
                        showMessage(`Mapped 15 overlay tiles for '${m2Label}'! Now click your solid '${m1Label}' base tile on the tileset.`, "info");
                    } else {
                        const presetName = presetType === 'wallpaper4x4'
                            ? '4x4 Core Wallpaper (16-Slot)'
                            : (presetType === 'wallpaper6x5'
                                ? '6x5 Studio Wallpaper (30-Slot)'
                                : ((presetType === 'wall9x3' || presetType === 'wall')
                                    ? '9x3 Wall Matrix'
                                    : (presetType === 'cliff6x5'
                                        ? '6x5 Standing Diorama Cliff'
                                        : (presetType === 'overlay' ? '15-Tile Overlay' : '6x3 Dual-Grid'))));
                        showMessage(`Assigned ${presetName} preset at (${col}, ${row})!`, "success");
                    }
                    return;
                }

                const key = state.terrainActiveSlotKey;
                if (key) {
                    state.terrainMapping = state.terrainMapping || {};
                    const existing = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, key);

                    if (state.terrainAddVariationMode) {
                        // Append new tile variation
                        existing.push({ tx: col, ty: row, rate: 20, weight: 20, locked: false, isBase: false });
                        window.TileWeaver.stateModule.calculateVariationRates(existing);
                        state.terrainMapping[key] = existing;
                        state.terrainAddVariationMode = false;
                        showMessage(`Added variation tile (${col}, ${row})!`, "info");
                    } else {
                        // Primary tile set
                        state.terrainMapping[key] = [{ tx: col, ty: row, rate: 100, weight: 100, locked: false, isBase: true }];
                        
                        // Auto-advance to next slot in order
                        if (state.terrainWizardMode === 'wall' && state.wallWizardSubMode === 'wallpaper') {
            // Live 2.5D Room Facade Preview (`1x..6x` interactive height + 4-wide main wall + 1-wide pillar + floor shadows!)
            const wpH = Math.max(1, Math.min(6, state.wallpaperPreviewHeight || state.wallpaperBrushHeight || 2));
            const previewRows = Math.max(5, wpH + 3);
            const previewHeightPx = previewRows * 32;
            canvas.width = 192; // 6 tiles wide
            canvas.height = previewHeightPx;
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // Warm interior wood floor checkerboard backdrop
            for (let py = 0; py < previewHeightPx; py += 16) {
                for (let px = 0; px < 192; px += 16) {
                    ctx.fillStyle = (((px / 16) + (py / 16)) & 1) ? '#3f2e21' : '#4a3627';
                    ctx.fillRect(px, py, 16, 16);
                }
            }

            // Row 0: Structural wall cap silhouette along cols 0..3 & col 5 (pillar)
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 12, 4 * 32, 20);
            ctx.fillRect(5 * 32, 12, 32, 20);
            ctx.fillStyle = '#475569';
            ctx.fillRect(2, 14, 4 * 32 - 4, 6);
            ctx.fillRect(5 * 32 + 2, 14, 28, 6);

            const drawSlotWithFallback = (prefKey, fallbackKey, dx, dy) => {
                const hasPref = window.TileWeaver.stateModule.getSlotVariations(m, prefKey).length > 0;
                drawSlot(hasPref ? prefKey : fallbackKey, dx, dy);
            };

            // Rows 1..wpH: Main 4-tile room back wall (Col 0 = Inner L, Cols 1..2 = Center, Col 3 = Outer R) + Col 5 = 1-Wide Pillar
            if (wpH === 1) {
                drawSlot('h1_l', 0 * 32, 32);
                drawSlot('h1_c', 1 * 32, 32);
                drawSlot('h1_c', 2 * 32, 32);
                drawSlotWithFallback('out_h1_r', 'h1_r', 3 * 32, 32);
                drawSlotWithFallback('single_1x1', 'h1_c', 5 * 32, 32);
            } else {
                // Crown row (dy = 1)
                drawSlot('top_l', 0 * 32, 32);
                drawSlot('top_c', 1 * 32, 32);
                drawSlotWithFallback('var_top_1', 'top_c', 2 * 32, 32);
                drawSlotWithFallback('out_top_r', 'top_r', 3 * 32, 32);
                drawSlotWithFallback('col_top', 'top_c', 5 * 32, 32);

                // Repeating body rows (dy = 2 .. wpH - 1)
                for (let dy = 2; dy <= wpH - 1; dy++) {
                    const py = dy * 32;
                    drawSlot('mid_l', 0 * 32, py);
                    drawSlot('mid_c', 1 * 32, py);
                    drawSlot((dy === 2 && window.TileWeaver.stateModule.getSlotVariations(m, 'var_mid_1').length > 0) ? 'var_mid_1' : 'mid_c', 2 * 32, py);
                    drawSlotWithFallback('out_mid_r', 'mid_r', 3 * 32, py);
                    drawSlotWithFallback('col_mid', 'mid_c', 5 * 32, py);
                }

                // Wainscot / baseboard row (dy = wpH)
                const botY = wpH * 32;
                drawSlot('bot_l', 0 * 32, botY);
                drawSlot('bot_c', 1 * 32, botY);
                drawSlotWithFallback('var_bot_1', 'bot_c', 2 * 32, botY);
                drawSlotWithFallback('out_bot_r', 'bot_r', 3 * 32, botY);
                drawSlotWithFallback('col_bot', 'bot_c', 5 * 32, botY);
            }

            // Optional 6x5 Studio Floor Contact Shadow row (`wpH + 1`)
            const shY = (wpH + 1) * 32;
            drawSlot('shadow_l', 0 * 32, shY);
            drawSlot('shadow_c', 1 * 32, shY);
            drawSlot('shadow_c', 2 * 32, shY);
            drawSlot('shadow_r', 3 * 32, shY);
            drawSlot('shadow_c', 5 * 32, shY);

        } else if (state.terrainWizardMode === 'wall') {
                            const wallModeKey = state.wallWizardSubMode === 'wallpaper' ? 'wallpaper' : 'wall_9x3';
                            const wallSlots = MODE_SLOTS[wallModeKey] || [];
                            const currIdx = wallSlots.findIndex(s => s.key === key);
                            if (currIdx >= 0 && currIdx < wallSlots.length - 1) {
                                state.terrainActiveSlotKey = wallSlots[currIdx + 1].key;
                            }
                        } else if (state.terrainWizardMode === 'cliff') {
                            const cliffSlots = MODE_SLOTS['cliff_6x5'] || [];
                            if (key === 'grid_15') {
                                state.terrainActiveSlotKey = 'wall_mid_c';
                            } else if (key === 'wall_mid_c') {
                                state.terrainActiveSlotKey = cliffSlots.length > 0 ? cliffSlots[0].key : 'grid_8';
                            } else {
                                const currIdx = cliffSlots.findIndex(s => s.key === key);
                                if (currIdx >= 0 && currIdx < cliffSlots.length - 1) {
                                    state.terrainActiveSlotKey = cliffSlots[currIdx + 1].key;
                                }
                            }
                        } else {
                            if (key === 'grid_0') {
                                state.terrainActiveSlotKey = 'grid_15';
                            } else if (key === 'grid_15') {
                                const transitionSlots = (MODE_SLOTS['dualgrid'] || []).filter(s => s.key !== 'grid_0' && s.key !== 'grid_15');
                                state.terrainActiveSlotKey = transitionSlots.length > 0 ? transitionSlots[0].key : 'grid_7';
                            } else {
                                const transitionSlots = (MODE_SLOTS['dualgrid'] || []).filter(s => s.key !== 'grid_0' && s.key !== 'grid_15');
                                const currIdx = transitionSlots.findIndex(s => s.key === key);
                                if (currIdx >= 0 && currIdx < transitionSlots.length - 1) {
                                    state.terrainActiveSlotKey = transitionSlots[currIdx + 1].key;
                                }
                            }
                        }
                    }

                    renderTerrainMaterialHeaderSwatches();
                    syncActivePartnerWorkingState();
                    renderPartnerTabsStrip();
                    renderTerrainSlotButtons();
                    scrollToActiveSlotButton();
                    renderTerrainTilesetCanvas();
                    renderTerrainPreview();
                    updateTerrainSlotTooltip();
                }
            });

            // Hover preview for Interactive 6x3 Preset Placement Box
            terrainTilesetCanvas.addEventListener('mousemove', (e) => {
                if (!state.terrainPresetPlacementActive) return;
                const { col, row } = getWizardTilesetCoords(terrainTilesetCanvas, e);
                if (col !== state.terrainPresetHoverCol || row !== state.terrainPresetHoverRow) {
                    state.terrainPresetHoverCol = col;
                    state.terrainPresetHoverRow = row;
                    renderTerrainTilesetCanvas();
                }
            });

            terrainTilesetCanvas.addEventListener('mouseleave', () => {
                if (state.terrainPresetPlacementActive) {
                    state.terrainPresetHoverCol = -1;
                    state.terrainPresetHoverRow = -1;
                    renderTerrainTilesetCanvas();
                }
            });
        }

        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('keydown', (e) => {
                if (!e || e.key !== 'Escape') return;
                const terrainModal = document.getElementById('terrain-wizard-modal');
                if (terrainModal && terrainModal.classList && !terrainModal.classList.contains('hidden')) {
                    if (state.terrainPresetPlacementActive) {
                        state.terrainPresetPlacementActive = false;
                        state.terrainPresetHoverCol = -1;
                        state.terrainPresetHoverRow = -1;
                        updateTerrainPresetButtonsUI();
                        renderTerrainTilesetCanvas();
                    } else {
                        closeTerrainWizard();
                    }
                    return;
                }
                const autoModal = document.getElementById('autotile-wizard-modal');
                if (autoModal && autoModal.classList && !autoModal.classList.contains('hidden')) {
                    closeWizard();
                }
            });
        }
    }

    // =========================================================================
    // 1. Single-Material Autotile Wizard Controllers
    // =========================================================================

    /** Opens single-material Autotile Wizard modal */
    function openAutotileWizard() {
        const modal = document.getElementById('autotile-wizard-modal');
        if (!modal) return;

        // Ensure an image spritesheet tileset is active if current selection is a Collection
        const currentTs = state.tilesets && state.tilesets[state.activeTilesetIndex];
        if ((!currentTs || currentTs.isCollection) && Array.isArray(state.tilesets)) {
            const gridIdx = state.tilesets.findIndex(t => t && !t.isCollection && t.image);
            if (gridIdx >= 0) {
                state.activeTilesetIndex = gridIdx;
                if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                    window.TileWeaver.tilesetManager.renderTilesetSelect();
                }
            }
        }

        modal.classList.remove('hidden');

        state.wizardMapping = {};
        setWizardMode('9slice');
        renderWizardTilesetCanvas();
    }

    /** Closes single-material Autotile Wizard modal */
    function closeWizard() {
        document.getElementById('autotile-wizard-modal')?.classList.add('hidden');
    }

    /** Sets active single-material autotile mode ('9slice', '16tile', '25tile', '47tile') */
    function setWizardMode(mode) {
        state.wizardMode = mode;
        ['9slice', '16tile', '25tile', '47tile'].forEach(m => {
            const tab = document.getElementById(`tab-mode-${m}`);
            if (tab) {
                if (m === mode) {
                    tab.className = "px-3 py-1 rounded bg-emerald-600 border border-emerald-500 text-white font-bold transition-all wizard-tab-active shadow";
                } else {
                    tab.className = "px-3 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 transition-all";
                }
            }
        });

        const slots = MODE_SLOTS[mode] || [];
        state.wizardActiveSlotKey = slots.length > 0 ? slots[0].key : null;
        const slotCountEl = document.getElementById('wizard-slot-count');
        if (slotCountEl) slotCountEl.textContent = `${slots.length} slots`;

        renderWizardSlotButtons();
        renderWizardPreview();
        updateSlotTooltip();
    }

    /** Updates active slot explanation text box in Autotile Wizard */
    function updateSlotTooltip() {
        const tooltipTitle = document.getElementById('tooltip-title');
        const tooltipDesc = document.getElementById('tooltip-desc');
        const activeLabel = document.getElementById('wizard-active-slot-label');

        const slots = MODE_SLOTS[state.wizardMode] || [];
        const activeSlot = slots.find(s => s.key === state.wizardActiveSlotKey);

        if (activeSlot) {
            if (tooltipTitle) tooltipTitle.textContent = activeSlot.label;
            if (tooltipDesc) tooltipDesc.textContent = activeSlot.desc;
            if (activeLabel) activeLabel.textContent = activeSlot.label;
        }
    }

    /** Renders interactive slot buttons for single-material Autotile Wizard */
    function renderWizardSlotButtons() {
        const container = document.getElementById('wizard-slots-grid');
        if (!container) return;
        container.innerHTML = '';

        const slots = MODE_SLOTS[state.wizardMode] || [];
        let currentCategory = '';

        slots.forEach(slot => {
            if (slot.category && slot.category !== currentCategory) {
                currentCategory = slot.category;
                const catHeader = document.createElement('div');
                catHeader.className = "col-span-full text-[10px] font-bold text-slate-400 uppercase tracking-wider mt-1.5 border-b border-slate-800 pb-0.5";
                catHeader.textContent = currentCategory;
                container.appendChild(catHeader);
            }

            const isMapped = !!state.wizardMapping[slot.key];
            const isActive = slot.key === state.wizardActiveSlotKey;

            const btn = document.createElement('button');
            btn.className = `p-2 rounded border text-left flex items-center justify-between transition-all ${
                isActive 
                    ? 'bg-emerald-950 border-emerald-500 text-emerald-200 ring-2 ring-emerald-500/40 font-bold' 
                    : isMapped 
                        ? 'bg-slate-900 border-emerald-800/80 text-emerald-400 hover:bg-slate-850' 
                        : 'bg-slate-900 border-slate-700/80 text-slate-300 hover:bg-slate-850'
            }`;

            const coords = isMapped ? `(${state.wizardMapping[slot.key].tx}, ${state.wizardMapping[slot.key].ty})` : 'Unmapped';

            btn.innerHTML = `
                <div class="flex items-center gap-2 min-w-0">
                    <i class="ph ${slot.icon || 'ph-square'} text-base ${isMapped ? 'text-emerald-400' : 'text-slate-500'}"></i>
                    <span class="text-xs truncate">${slot.label}</span>
                </div>
                <span class="text-[10px] font-mono ${isMapped ? 'text-emerald-400 font-bold' : 'text-slate-500'} ml-1">${coords}</span>
            `;

            btn.addEventListener('click', () => {
                state.wizardActiveSlotKey = slot.key;
                renderWizardSlotButtons();
                renderWizardTilesetCanvas();
                updateSlotTooltip();
            });

            container.appendChild(btn);
        });
    }

    /** Renders clickable tileset viewer canvas inside Autotile Wizard */
    function renderWizardTilesetCanvas() {
        const canvas = document.getElementById('wizard-tileset-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const ts = state.tilesets[state.activeTilesetIndex];
        if (!ts || !ts.image) return;

        canvas.width = ts.image.width;
        canvas.height = ts.image.height;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(ts.image, 0, 0);

        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const step = state.TILE_SIZE + spacing;

        ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
        ctx.lineWidth = 1;
        for (let x = margin; x <= canvas.width; x += step) {
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke();
        }
        for (let y = margin; y <= canvas.height; y += step) {
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke();
        }

        Object.entries(state.wizardMapping).forEach(([key, val]) => {
            if (!val) return;
            const isSelected = key === state.wizardActiveSlotKey;
            const sx = margin + val.tx * step;
            const sy = margin + val.ty * step;

            ctx.fillStyle = isSelected ? 'rgba(16, 185, 129, 0.4)' : 'rgba(59, 130, 246, 0.3)';
            ctx.fillRect(sx, sy, state.TILE_SIZE, state.TILE_SIZE);

            ctx.strokeStyle = isSelected ? '#10b981' : '#3b82f6';
            ctx.lineWidth = isSelected ? 3 : 1.5;
            ctx.strokeRect(sx, sy, state.TILE_SIZE, state.TILE_SIZE);
        });
    }

    /** Renders live composite preview canvas in Autotile Wizard */
    function renderWizardPreview() {
        const canvas = document.getElementById('wizard-preview-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const ts = state.tilesets[state.activeTilesetIndex];
        canvas.width = 96;
        canvas.height = 96;
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        if (!ts || !ts.image) return;

        ctx.imageSmoothingEnabled = false;
        const m = state.wizardMapping;
        const drawSlot = (slotKey, destX, destY) => {
            const slot = m[slotKey];
            if (slot) {
                const margin = ts.margin || 0;
                const spacing = ts.spacing || 0;
                const srcX = margin + slot.tx * (state.TILE_SIZE + spacing);
                const srcY = margin + slot.ty * (state.TILE_SIZE + spacing);
                ctx.drawImage(ts.image, srcX, srcY, state.TILE_SIZE, state.TILE_SIZE, destX, destY, 32, 32);
            }
        };

        drawSlot('topLeft', 0, 0);
        drawSlot('top', 32, 0);
        drawSlot('topRight', 64, 0);
        drawSlot('left', 0, 32);
        drawSlot('center', 32, 32);
        drawSlot('right', 64, 32);
        drawSlot('bottomLeft', 0, 64);
        drawSlot('bottom', 32, 64);
        drawSlot('bottomRight', 64, 64);
    }

    /** Applies preset mappings for single-material Autotile Wizard */
    function applyWizardPreset(presetType) {
        state.wizardMapping = {};
        let startCol = state.selectedStamp ? state.selectedStamp.col : 0;
        let startRow = state.selectedStamp ? state.selectedStamp.row : 0;

        if (presetType === '3x3') {
            setWizardMode('9slice');
            const map = [
                ['topLeft', 'top', 'topRight'],
                ['left', 'center', 'right'],
                ['bottomLeft', 'bottom', 'bottomRight']
            ];
            for (let r = 0; r < 3; r++) {
                for (let c = 0; c < 3; c++) {
                    state.wizardMapping[map[r][c]] = { tx: startCol + c, ty: startRow + r };
                }
            }
        } else if (presetType === '4x4') {
            setWizardMode('16tile');
            const grid4x4 = [
                ['post', 'capE', 'pipeH', 'capW'],
                ['capS', 'cornerTL', 'tNorth', 'cornerTR'],
                ['pipeV', 'tWest', 'cross', 'tEast'],
                ['capN', 'cornerBL', 'tSouth', 'cornerBR']
            ];
            for (let r = 0; r < 4; r++) {
                for (let c = 0; c < 4; c++) {
                    state.wizardMapping[grid4x4[r][c]] = { tx: startCol + c, ty: startRow + r };
                }
            }
        } else if (presetType === '5x5') {
            setWizardMode('25tile');
            state.wizardMapping = {
                topLeft: {tx: startCol, ty: startRow}, top: {tx: startCol+1, ty: startRow}, topRight: {tx: startCol+2, ty: startRow},
                left: {tx: startCol, ty: startRow+1}, center: {tx: startCol+1, ty: startRow+1}, right: {tx: startCol+2, ty: startRow+1},
                bottomLeft: {tx: startCol, ty: startRow+2}, bottom: {tx: startCol+1, ty: startRow+2}, bottomRight: {tx: startCol+2, ty: startRow+2},
                innerTL: {tx: startCol+3, ty: startRow}, innerTR: {tx: startCol+4, ty: startRow},
                innerBL: {tx: startCol+3, ty: startRow+1}, innerBR: {tx: startCol+4, ty: startRow+1},
                slopeNW: {tx: startCol+3, ty: startRow+2}, slopeNE: {tx: startCol+4, ty: startRow+2},
                slopeSW: {tx: startCol+3, ty: startRow+3}, slopeSE: {tx: startCol+4, ty: startRow+3}
            };
        } else if (presetType === 'rpgmaker') {
            setWizardMode('47tile');
            const ts = state.tilesets[state.activeTilesetIndex];
            const tw = (ts && ts.tilewidth) || state.TILE_SIZE || 32;
            const m = (ts && ts.margin) || 0;
            const s = (ts && ts.spacing) || 0;
            const totalCols = (ts && ts.image && ts.image.width)
                ? Math.max(1, Math.floor((ts.image.width - 2 * m + s) / (tw + s)))
                : 5;
            if (totalCols - startCol >= 4) {
                const cInnerR = (startCol + 4 < totalCols) ? (startCol + 4) : (startCol + 3);
                state.wizardMapping = {
                    topLeft: { tx: startCol, ty: startRow }, top: { tx: startCol + 1, ty: startRow }, topRight: { tx: startCol + 2, ty: startRow },
                    left: { tx: startCol, ty: startRow + 1 }, center: { tx: startCol + 1, ty: startRow + 1 }, right: { tx: startCol + 2, ty: startRow + 1 },
                    bottomLeft: { tx: startCol, ty: startRow + 2 }, bottom: { tx: startCol + 1, ty: startRow + 2 }, bottomRight: { tx: startCol + 2, ty: startRow + 2 },
                    innerTL: { tx: startCol + 3, ty: startRow }, innerTR: { tx: cInnerR, ty: startRow },
                    innerBL: { tx: startCol + 3, ty: startRow + 1 }, innerBR: { tx: cInnerR, ty: startRow + 1 }
                };
            } else {
                // Compact 2x3 RPG Maker A2 block layout
                const cRight = (startCol + 1 < totalCols) ? (startCol + 1) : startCol;
                state.wizardMapping = {
                    topLeft: { tx: startCol, ty: startRow + 1 }, top: { tx: startCol, ty: startRow + 1 }, topRight: { tx: cRight, ty: startRow + 1 },
                    left: { tx: startCol, ty: startRow + 1 }, center: { tx: startCol, ty: startRow }, right: { tx: cRight, ty: startRow + 1 },
                    bottomLeft: { tx: startCol, ty: startRow + 2 }, bottom: { tx: startCol, ty: startRow + 2 }, bottomRight: { tx: cRight, ty: startRow + 2 },
                    innerTL: { tx: cRight, ty: startRow }, innerTR: { tx: cRight, ty: startRow },
                    innerBL: { tx: cRight, ty: startRow }, innerBR: { tx: cRight, ty: startRow }
                };
            }
        }

        renderWizardSlotButtons();
        renderWizardTilesetCanvas();
        renderWizardPreview();
        showMessage(`Applied '${presetType}' preset!`, "success");
    }

    /** Saves single-material autotile definition to `state.autotiles` */
    function saveWizardAutotile() {
        const nameInput = document.getElementById('wizard-autotile-name');
        const name = nameInput ? nameInput.value.trim() : 'Custom Autotile';
        const ts = state.tilesets[state.activeTilesetIndex];
        if (!ts) {
            showMessage("Please load or select a tileset before saving an autotile.", "error");
            return;
        }

        if (window.TileWeaver.history && typeof window.TileWeaver.history.pushHistoryState === 'function') {
            window.TileWeaver.history.pushHistoryState();
        }

        const autoId = window.TileWeaver.stateModule ? window.TileWeaver.stateModule.generateUniqueAutotileId() : ('at_' + (state.autotileCounter++));
        const newAutotile = {
            id: autoId,
            name: name || `Autotile ${autoId.replace('at_', '')}`,
            mode: state.wizardMode,
            tilesetId: ts.id,
            mapping: { ...state.wizardMapping }
        };

        state.autotiles.push(newAutotile);
        state.activeAutotileId = newAutotile.id;

        window.TileWeaver.tilesetManager.renderAutotileSelect();
        closeWizard();
        window.TileWeaver.tools.selectTool('autotile');
        showMessage(`Autotile '${newAutotile.name}' saved!`, "success");
    }

    // =========================================================================
    // 2. Dual-Material Terrain Wizard Controllers
    // =========================================================================

    /**
     * Samples the dominant non-transparent hex color from tile `(tx, ty)` on `ts`
     * using 12-bit bucket quantization and margin/spacing-aware memoization.
     */
    function extractTileColorAt(ts, tx, ty, fallbackColor = null) {
        if (!ts || !ts.image || typeof tx !== 'number' || typeof ty !== 'number') {
            return fallbackColor;
        }
        const tileSize = Math.max(1, state.TILE_SIZE || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const cacheKey = `${ts.id || state.activeTilesetIndex}:${margin}:${spacing}:${tileSize}:${tx}:${ty}`;
        if (dominantColorCache.has(cacheKey)) {
            return dominantColorCache.get(cacheKey);
        }

        const step = tileSize + spacing;
        const sx = margin + tx * step;
        const sy = margin + ty * step;

        try {
            const ctx = getOffscreenColorContext(tileSize);
            if (!ctx || typeof ctx.getImageData !== 'function') return fallbackColor;
            ctx.clearRect(0, 0, tileSize, tileSize);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(ts.image, sx, sy, tileSize, tileSize, 0, 0, tileSize, tileSize);

            const imgData = ctx.getImageData(0, 0, tileSize, tileSize);
            const data = imgData && imgData.data;
            if (!data || data.length === 0) return fallbackColor;

            const counts = {};
            const totals = {};

            for (let i = 0; i < data.length; i += 4) {
                const r = data[i];
                const g = data[i + 1];
                const b = data[i + 2];
                const a = data[i + 3];
                if (a < 128) continue;

                const qR = r & 0xf0;
                const qG = g & 0xf0;
                const qB = b & 0xf0;
                const key = `${qR},${qG},${qB}`;

                if (!counts[key]) {
                    counts[key] = 0;
                    totals[key] = { r: 0, g: 0, b: 0 };
                }
                counts[key]++;
                totals[key].r += r;
                totals[key].g += g;
                totals[key].b += b;
            }

            let maxCount = 0;
            let dominantKey = null;
            for (const key of Object.keys(counts)) {
                if (counts[key] > maxCount) {
                    maxCount = counts[key];
                    dominantKey = key;
                }
            }

            if (!dominantKey || maxCount === 0) {
                return fallbackColor;
            }

            const count = counts[dominantKey];
            const avgR = Math.round(totals[dominantKey].r / count);
            const avgG = Math.round(totals[dominantKey].g / count);
            const avgB = Math.round(totals[dominantKey].b / count);

            const toHex = (c) => c.toString(16).padStart(2, '0');
            const resultHex = `#${toHex(avgR)}${toHex(avgG)}${toHex(avgB)}`;
            dominantColorCache.set(cacheKey, resultHex);
            return resultHex;
        } catch (err) {
            console.warn("Could not extract dominant color:", err);
            return fallbackColor;
        }
    }

    /**
     * Extracts the dominant non-transparent hex color from a mapped slot (`grid_0`, `grid_15`, etc.).
     * @param {string} slotKey - Slot key ('grid_0' or 'grid_15')
     * @param {string} [customFallback] - Optional fallback hex color
     * @returns {string} Hex color string
     */
    function extractDominantTileColor(slotKey, customFallback = null) {
        const fallbackColor = customFallback || (slotKey === 'grid_0' ? '#10b981' : '#f59e0b');
        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
        const m = state.terrainMapping || {};
        const vars = window.TileWeaver.stateModule.getSlotVariations(m, slotKey);

        if (!vars || vars.length === 0 || !ts || !ts.image) {
            return fallbackColor;
        }

        const tile = vars[0];
        return extractTileColorAt(ts, tile.tx, tile.ty, fallbackColor) || fallbackColor;
    }

    /** Resolves current hex colors for Material 1 and Material 2 (manual override -> sampled tile -> existing swatch -> fallback) */
    function resolveCurrentWizardMaterialColors() {
        const isCliff = state.terrainWizardMode === 'cliff';
        const isWall = state.terrainWizardMode === 'wall';
        const isWpSub = isWall && state.wallWizardSubMode === 'wallpaper';
        const key1 = isCliff ? 'grid_15' : (isWall ? (isWpSub ? 'top_c' : 'post') : 'grid_0');
        const key2 = isCliff ? 'wall_mid_c' : 'grid_15';

        const sel1 = document.getElementById('terrain-mat1-select')?.value;
        const sel2 = document.getElementById('terrain-mat2-select')?.value;
        const mat1Obj = (sel1 && sel1 !== '__new__') ? (state.materials || []).find(m => m && m.id === sel1) : null;
        const mat2Obj = (sel2 && sel2 !== '__new__') ? (state.materials || []).find(m => m && m.id === sel2) : null;

        const fallback1 = (mat1Obj && mat1Obj.color) ? mat1Obj.color : '#10b981';
        const fallback2 = (mat2Obj && mat2Obj.color) ? mat2Obj.color : '#f59e0b';

        const hex1 = manualMat1Color || extractDominantTileColor(key1, fallback1);
        const hex2 = manualMat2Color || extractDominantTileColor(key2, fallback2);
        return { hex1, hex2, mat1Obj, mat2Obj };
    }

    /**
     * Updates dynamic material colors (--mat1-color and --mat2-color) on #terrain-wizard-modal,
     * header cards, color dots (#terrain-mat1-color-dot & #terrain-mat2-color-dot), priority readout, and active partner tab.
     */
    function updateTerrainMaterialColors() {
        const modal = document.getElementById('terrain-wizard-modal');
        if (!modal) return;

        const { hex1, hex2, mat1Obj } = resolveCurrentWizardMaterialColors();

        modal.style.setProperty('--mat1-color', hex1);
        modal.style.setProperty('--mat2-color', hex2);

        const dot1 = document.getElementById('terrain-mat1-color-dot') || document.querySelector('#material-card-base span.rounded-full');
        const dot2 = document.getElementById('terrain-mat2-color-dot');
        if (dot1) dot1.style.backgroundColor = hex1;
        if (dot2) dot2.style.backgroundColor = hex2;

        const picker1 = document.getElementById('terrain-mat1-color-picker');
        const picker2 = document.getElementById('terrain-mat2-color-picker');
        if (picker1 && /^#[0-9a-f]{6}$/i.test(hex1)) picker1.value = hex1;
        if (picker2 && /^#[0-9a-f]{6}$/i.test(hex2)) picker2.value = hex2;

        const lbl1 = document.getElementById('lbl-mat1-title');
        const lbl2 = document.getElementById('lbl-mat2-title');
        if (lbl1 && lbl1.style) lbl1.style.color = hex1;
        if (lbl2 && lbl2.style) lbl2.style.color = hex2;

        // Update Material 1's actual priority badge instead of hardcoded "Priority: 0 (Base)"
        const prioBadge1 = document.getElementById('lbl-mat1-priority');
        if (prioBadge1) {
            if (state.terrainWizardMode === 'wall' && state.wallWizardSubMode === 'wallpaper') {
                prioBadge1.textContent = '2.5D Facade';
            } else if (state.terrainWizardMode === 'wall') {
                prioBadge1.textContent = '16-Tile Wall';
            } else if (state.terrainWizardMode === 'cliff') {
                prioBadge1.textContent = 'Top Surface';
            } else if (mat1Obj && typeof mat1Obj.priority === 'number') {
                prioBadge1.textContent = mat1Obj.priority === 0 ? 'Priority: 0 (Base)' : `Priority: ${mat1Obj.priority}`;
            } else {
                prioBadge1.textContent = 'Priority: 0 (Base)';
            }
        }

        // Update Partner Strip base label
        const stripLbl = document.getElementById('lbl-partner-strip-base');
        if (stripLbl) {
            const m1Name = document.getElementById('terrain-mat1-name')?.value.trim() || 'Base';
            stripLbl.textContent = `${m1Name} Transitions:`;
        }

        // Sync active partner's sampled color when grid_15 is mapped or customized
        if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex] && state.terrainWizardMode === 'ground') {
            const hasMappedOverlay = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping || {}, 'grid_15').length > 0;
            if (hasMappedOverlay || manualMat2Color) {
                wizardPartnerList[wizardActivePartnerIndex].partnerColor = hex2;
            }
        }
    }

    /**
     * Renders mini canvas swatch previews and updates active selection glow states
     * for Material 1 (Solid Base `grid_0`) and Material 2 (Solid Overlay `grid_15`) header cards.
     */
    /**
     * Renders mini canvas swatch previews and updates active selection glow states
     * for Material 1, Material 2, and Material 3 header cards.
     */
    function renderTerrainMaterialHeaderSwatches() {
        updateTerrainMaterialColors();

        const mat1Card = document.getElementById('material-card-base');
        const mat2Card = document.getElementById('material-card-overlay');

        const canvas1 = document.getElementById('terrain-canvas-mat1');
        const canvas2 = document.getElementById('terrain-canvas-mat2');

        const coords1 = document.getElementById('terrain-mat1-coords');
        const coords2 = document.getElementById('terrain-mat2-coords');

        const ts = state.tilesets[state.activeTilesetIndex];
        const m = state.terrainMapping || {};

        const isCliff = state.terrainWizardMode === 'cliff';
        const isWall = state.terrainWizardMode === 'wall';
        const isWpSub = isWall && state.wallWizardSubMode === 'wallpaper';
        const key1 = isCliff ? 'grid_15' : (isWall ? (isWpSub ? 'top_c' : 'post') : 'grid_0');
        const key2 = isCliff ? 'wall_mid_c' : 'grid_15';

        // Active state card glow rings
        const isMat1Active = state.terrainActiveSlotKey === key1 || (isWall && (state.terrainActiveSlotKey === 'post' || state.terrainActiveSlotKey === 'pipeH' || state.terrainActiveSlotKey === 'top_l' || state.terrainActiveSlotKey === 'top_c'));
        const isMat2Active = !isWall && (state.terrainActiveSlotKey === key2);

        if (mat1Card) {
            mat1Card.classList.remove('hidden');
            mat1Card.classList.toggle('mat1-card-active', isMat1Active);
        }
        if (mat2Card) {
            mat2Card.classList.toggle('hidden', isWall);
            mat2Card.classList.toggle('mat2-card-active', isMat2Active);
        }

        // Helper: Draw pure tile thumbnail onto 32x32 canvas
        const drawSwatchThumbnail = (canvasEl, slotKey, coordsEl) => {
            if (!canvasEl) return;
            const ctx = canvasEl.getContext('2d');
            ctx.clearRect(0, 0, 32, 32);

            let vars = window.TileWeaver.stateModule.getSlotVariations(m, slotKey);
            if ((!vars || vars.length === 0) && isWall) {
                // Fallback to pipeH or first mapped slot in wall mode
                const altKey = Object.keys(m).find(k => window.TileWeaver.stateModule.getSlotVariations(m, k).length > 0);
                if (altKey) vars = window.TileWeaver.stateModule.getSlotVariations(m, altKey);
            }

            if (vars && vars.length > 0 && ts && ts.image) {
                ctx.imageSmoothingEnabled = false;
                const margin = ts.margin || 0;
                const spacing = ts.spacing || 0;
                const step = state.TILE_SIZE + spacing;
                const sx = margin + vars[0].tx * step;
                const sy = margin + vars[0].ty * step;
                ctx.drawImage(ts.image, sx, sy, state.TILE_SIZE, state.TILE_SIZE, 0, 0, 32, 32);
                if (coordsEl) {
                    coordsEl.innerHTML = `<span class="text-emerald-400 font-bold flex items-center gap-0.5"><i class="ph ph-check"></i> (${vars[0].tx}, ${vars[0].ty})</span>`;
                }
            } else {
                if (coordsEl) {
                    coordsEl.innerHTML = `<span class="text-amber-400 font-bold flex items-center gap-0.5 animate-pulse"><i class="ph ph-warning"></i> Unmapped</span>`;
                }
            }
        };

        drawSwatchThumbnail(canvas1, key1, coords1);
        if (!isWall) drawSwatchThumbnail(canvas2, key2, coords2);
    }

    /**
     * Helper: Resolves existing tile variations array for a material if already defined.
     */
    function getExistingMaterialVariations(matName) {
        if (!matName) return null;
        const nameLower = typeof matName === 'string' ? matName.toLowerCase() : (matName.name ? matName.name.toLowerCase() : '');
        if (!nameLower) return null;
        const existingAT = state.autotiles.find(a =>
            (a.mode === 'dualgrid' || a.mode === 'overlay_dualgrid' || a.isCliff || a.mode === 'cliff_6x5' || a.mode === '16tile' || a.mode === 'wall_9x3') && (
                (a.mat1Name && a.mat1Name.toLowerCase() === nameLower) ||
                (a.mat2Name && a.mat2Name.toLowerCase() === nameLower)
            )
        );
        if (existingAT && existingAT.mapping) {
            const isMat1 = existingAT.mat1Name && existingAT.mat1Name.toLowerCase() === nameLower;
            const slotKey = isMat1 ? (existingAT.isCliff ? 'grid_15' : (existingAT.isWall ? 'post' : 'grid_0')) : 'grid_15';
            const vars = window.TileWeaver.stateModule.getSlotVariations(existingAT.mapping, slotKey);
            if (vars.length > 0) return vars;
        }
        return null;
    }

    /** Helper: Generates unique material name like "Cliff Top", "Cliff Top_01", "Cliff Top_02" */
    function generateUniqueMaterialName(baseName, existingMaterials) {
        const names = (existingMaterials || []).map(m => (m.name || '').trim().toLowerCase());
        if (!names.includes(baseName.toLowerCase())) {
            return baseName;
        }
        let counter = 1;
        while (true) {
            const numStr = counter < 10 ? `0${counter}` : `${counter}`;
            const candidate = `${baseName}_${numStr}`;
            if (!names.includes(candidate.toLowerCase())) {
                return candidate;
            }
            counter++;
        }
    }

    /**
     * Rebuilds and populates dropdown options for Material 1, 2, and 3 selects.
     */
    function populateTerrainMaterialSelects() {
        state.terrainMapping = state.terrainMapping || {};

        if (window.TileWeaver.terrainSwatches) {
            window.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
        }

        const select1 = document.getElementById('terrain-mat1-select');
        const select2 = document.getElementById('terrain-mat2-select');
        const input1 = document.getElementById('terrain-mat1-name');
        const input2 = document.getElementById('terrain-mat2-name');

        if (!select1 || !select2) return;

        const materials = state.materials || [];

        // Build HTML options list
        const optionsHTML = `
            <option value="__new__">+ Add New Material...</option>
            ${materials.map(m => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('')}
        `;

        select1.innerHTML = optionsHTML;
        select2.innerHTML = optionsHTML;

        // If editing a material or an existing autotile, hydrate handles the specific assignment
        if (wizardActiveMaterial || state.editingAutotileId) {
            return;
        }

        const isCliffMode = state.terrainWizardMode === 'cliff';
        const isWallMode = state.terrainWizardMode === 'wall';

        if (isWallMode) {
            const isWpSub = state.wallWizardSubMode === 'wallpaper';
            select1.value = '__new__';
            if (input1) input1.value = generateUniqueMaterialName(isWpSub ? 'Wallpaper' : 'Wall', materials);
            if (!isWpSub) {
                delete state.terrainMapping['post'];
            }
        } else if (isCliffMode) {
            // Material 1: Default to "+ Add New Material", name "Cliff Top" (or "Cliff Top_01" if pre-existing) - UNMAPPED by default
            select1.value = '__new__';
            if (input1) input1.value = generateUniqueMaterialName('Cliff Top', materials);
            delete state.terrainMapping['grid_15'];

            // Material 2: Default to "+ Add New Material", name "Cliff Wall" (or "Cliff Wall_01" if pre-existing) - UNMAPPED by default
            select2.value = '__new__';
            if (input2) input2.value = generateUniqueMaterialName('Cliff Wall', materials);
            delete state.terrainMapping['wall_mid_c'];
        } else {
            // Set initial smart defaults in normal ground mode:
            // Default Material 1 to the primary lowest-priority ground material (e.g. 'Grass'),
            // and default Material 2 to '+ Add New Material...' so re-opening Wizard never reverses 'Dirt ↔ Grass'!
            const groundMats = materials.filter(m => m && !m.isCliff && !m.isWall);
            if (groundMats.length > 0) {
                const sortedByPrio = [...groundMats].sort((a, b) => (a.priority || 0) - (b.priority || 0));
                const mat1ToUse = sortedByPrio[0];
                if (mat1ToUse) {
                    select1.value = mat1ToUse.id;
                    if (input1) input1.value = mat1ToUse.name;
                    const vars1 = getExistingMaterialVariations(mat1ToUse.name) || [{ tx: mat1ToUse.tx || 0, ty: mat1ToUse.ty || 0, weight: 100 }];
                    state.terrainMapping['grid_0'] = vars1;
                }

                select2.value = '__new__';
                if (input2) input2.value = generateUniqueMaterialName('Overlay', materials);
                delete state.terrainMapping['grid_15'];
            } else {
                select1.value = '__new__';
                select2.value = '__new__';
                if (input1) input1.value = 'Grass';
                if (input2) input2.value = 'Dirt';
            }
        }
        syncAutoGeneratedAutotileName();
    }

    /** Handles selection change on Material 1 dropdown */
    function handleMaterial1SelectChange() {
        const select1 = document.getElementById('terrain-mat1-select');
        const input1 = document.getElementById('terrain-mat1-name');
        if (!select1 || !input1) return;

        manualMat1Color = null;
        const val = select1.value;
        const materials = state.materials || [];
        const isCliff = state.terrainWizardMode === 'cliff';
        const isWall = state.terrainWizardMode === 'wall';
        const isWpSub = isWall && state.wallWizardSubMode === 'wallpaper';
        let selectedMatName = isCliff
            ? generateUniqueMaterialName('Cliff Top', materials)
            : (isWall ? generateUniqueMaterialName(isWpSub ? 'Wallpaper' : 'Wall', materials) : 'New Base Material');
        const slotKey = isCliff ? 'grid_15' : (isWall ? (isWpSub ? 'top_c' : 'post') : 'grid_0');

        if (val === '__new__') {
            input1.value = selectedMatName;
            if (state.terrainMapping) {
                delete state.terrainMapping[slotKey];
            }
        } else {
            const mat = materials.find(m => m.id === val);
            if (mat) {
                input1.value = mat.name;
                selectedMatName = mat.name;
                state.terrainMapping = state.terrainMapping || {};
                const vars = getExistingMaterialVariations(mat.name) || [{ tx: mat.tx || 0, ty: mat.ty || 0, weight: 100 }];
                state.terrainMapping[slotKey] = vars;
                if (state.terrainWizardMode === 'ground' && state.terrainActiveSlotKey === 'grid_0') {
                    state.terrainActiveSlotKey = 'grid_15';
                }
            }
        }

        syncAutoGeneratedAutotileName();
        syncActivePartnerWorkingState();
        renderTerrainMaterialHeaderSwatches();
        renderPartnerTabsStrip();
        renderTerrainSlotButtons();
        renderTerrainTilesetCanvas();
        renderTerrainPreview();
        updateTerrainSlotTooltip();
    }

    /** Handles selection change on Material 2 dropdown */
    function handleMaterial2SelectChange() {
        const select2 = document.getElementById('terrain-mat2-select');
        const input2 = document.getElementById('terrain-mat2-name');
        if (!select2 || !input2) return;

        manualMat2Color = null;
        const priorityInput = document.getElementById('terrain-mat2-priority');
        if (priorityInput && priorityInput.dataset) delete priorityInput.dataset.userEdited;

        const val = select2.value;
        const materials = state.materials || [];
        let selectedMatName = state.terrainWizardMode === 'cliff' ? generateUniqueMaterialName('Cliff Wall', materials) : generateUniqueMaterialName('Overlay', materials);
        const slotKey = state.terrainWizardMode === 'cliff' ? 'wall_mid_c' : 'grid_15';

        if (val === '__new__') {
            input2.value = selectedMatName;
            if (state.terrainMapping) {
                delete state.terrainMapping[slotKey];
            }
        } else {
            const mat = materials.find(m => m.id === val);
            if (mat) {
                input2.value = mat.name;
                selectedMatName = mat.name;
                state.terrainMapping = state.terrainMapping || {};
                const vars = getExistingMaterialVariations(mat.name) || [{ tx: mat.tx || 0, ty: mat.ty || 0, weight: 100 }];
                state.terrainMapping[slotKey] = vars;
            }
        }

        if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
            const curr = wizardPartnerList[wizardActivePartnerIndex];
            curr.partnerName = selectedMatName;
            curr.partnerMatId = val;
            curr.isNew = (val === '__new__');
            const mat = materials.find(m => m.id === val);
            if (mat) {
                curr.partnerColor = mat.color;
                curr.priority = typeof mat.priority === 'number' ? mat.priority : 1;
                const dot = document.getElementById('terrain-mat2-color-dot');
                if (dot) dot.style.backgroundColor = mat.color;
                if (priorityInput) priorityInput.value = curr.priority;
            } else if (val === '__new__') {
                curr.priority = getNextDefaultPartnerPriority();
                if (priorityInput) priorityInput.value = curr.priority;
            }
        }

        syncAutoGeneratedAutotileName();
        syncActivePartnerWorkingState();
        renderTerrainMaterialHeaderSwatches();
        renderPartnerTabsStrip();
        renderTerrainSlotButtons();
        renderTerrainTilesetCanvas();
        renderTerrainPreview();
        updateTerrainSlotTooltip();
    }

    function getNextDefaultPartnerPriority() {
        let maxPrio = 0;
        for (const m of (state.materials || [])) {
            if (m && typeof m.priority === 'number' && m.priority > maxPrio) {
                maxPrio = m.priority;
            }
        }
        return maxPrio + 1;
    }

    /** Opens dual-material Terrain Wizard modal in creation mode */
    function openTerrainWizard() {
        const modal = document.getElementById('terrain-wizard-modal');
        if (!modal) return;
        modal.classList.remove('hidden');

        wizardActiveMaterial = null;
        wizardPartnerList = [];
        wizardIncomingAutotiles = [];
        wizardActivePartnerIndex = 0;
        stagedPrunedAutotileIds = [];
        manualMat1Color = null;
        manualMat2Color = null;
        previewHoveredSlotKey = null;
        state.editingAutotileId = null;
        state.terrainMapping = {};
        state.terrainPresetPlacementActive = false;
        state.terrainPresetHoverCol = -1;
        state.terrainPresetHoverRow = -1;

        const editBadge = document.getElementById('terrain-wizard-edit-badge');
        if (editBadge) editBadge.classList.add('hidden');

        const saveBtn = document.getElementById('btn-terrain-save');
        if (saveBtn) {
            saveBtn.innerHTML = `Save Terrain Autotile`;
            saveBtn.className = "px-4 py-1.5 bg-teal-600 hover:bg-teal-500 rounded text-xs text-white font-bold shadow transition-colors whitespace-nowrap";
        }
        const saveNextBtn = document.getElementById('btn-terrain-save-next');
        if (saveNextBtn) saveNextBtn.classList.toggle('hidden', (state.terrainWizardMode || 'ground') !== 'ground');

        const nameInput = document.getElementById('terrain-autotile-name');
        if (nameInput) {
            if (nameInput.dataset) delete nameInput.dataset.userEdited;
            nameInput.value = 'Custom Dual-Grid Terrain';
        }
        const priorityInput = document.getElementById('terrain-mat2-priority');
        if (priorityInput && priorityInput.dataset) delete priorityInput.dataset.userEdited;

        state.isOverlayWizardMode = false;
        refreshWizardTilesetMetrics();
        setTerrainWizardMode(state.terrainWizardMode || 'ground');

        const select2 = document.getElementById('terrain-mat2-select');
        const input2 = document.getElementById('terrain-mat2-name');
        const sel2Mat = (select2 && select2.value && select2.value !== '__new__')
            ? (state.materials || []).find(m => m && m.id === select2.value)
            : null;

        // If Material 1 already inherited grid_0 from an existing base material, focus grid_15 so clicks map Material 2
        if (state.terrainWizardMode === 'ground' && window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, 'grid_0').length > 0) {
            state.terrainActiveSlotKey = 'grid_15';
        }

        // Create default partner entry synchronized with live form inputs
        const initialPartnerPrio = (sel2Mat && typeof sel2Mat.priority === 'number')
            ? sel2Mat.priority
            : getNextDefaultPartnerPriority();
        if (priorityInput) priorityInput.value = initialPartnerPrio;
        wizardPartnerList = [{
            autotileId: null,
            autotileName: nameInput ? nameInput.value : 'Custom Dual-Grid Terrain',
            partnerMatId: sel2Mat ? sel2Mat.id : '__new__',
            partnerName: (input2 && input2.value.trim()) ? input2.value.trim() : (sel2Mat ? sel2Mat.name : 'Dirt'),
            partnerColor: sel2Mat ? sel2Mat.color : '#f59e0b',
            priority: initialPartnerPrio,
            tilesetId: state.tilesets[state.activeTilesetIndex]?.id || '',
            mapping: cloneMapping(state.terrainMapping || {}),
            isOverlayMode: false,
            isCliff: state.terrainWizardMode === 'cliff',
            isWall: state.terrainWizardMode === 'wall',
            isNew: !sel2Mat,
            isModified: false
        }];
        wizardActivePartnerIndex = 0;
        renderTerrainMaterialHeaderSwatches();
        renderPartnerTabsStrip();
        renderTerrainSlotButtons();
        renderTerrainTilesetCanvas();
        updateTerrainSlotTooltip();
    }

    /**
     * Opens Terrain Wizard for a base Material Swatch, dynamically gathering all partner autotiles
     * and displaying the Partner Transition Carousel & Tab Strip for multi-transition editing.
     * @param {string} materialId - ID of base material (e.g. Grass)
     */
    function openTerrainWizardForMaterial(materialId) {
        if (!materialId) {
            openTerrainWizard();
            return;
        }

        const mat = (state.materials || []).find(m => m.id === materialId);
        if (!mat) {
            openTerrainWizard();
            return;
        }

        const modal = document.getElementById('terrain-wizard-modal');
        if (!modal) return;
        modal.classList.remove('hidden');

        wizardActiveMaterial = mat;
        wizardPartnerList = [];
        wizardIncomingAutotiles = [];
        wizardActivePartnerIndex = 0;
        stagedPrunedAutotileIds = [];
        manualMat1Color = null;
        manualMat2Color = null;
        previewHoveredSlotKey = null;
        state.terrainPresetPlacementActive = false;
        state.terrainPresetHoverCol = -1;
        state.terrainPresetHoverRow = -1;

        const isCliffMode = !!mat.isCliff;
        const isWallMode = !!(mat.isWall || mat.isWallpaper);
        const isWallpaperMat = !!mat.isWallpaper;
        const targetMode = isCliffMode ? 'cliff' : (isWallMode ? 'wall' : 'ground');
        state.terrainWizardMode = targetMode;
        if (isWallMode) {
            state.wallWizardSubMode = isWallpaperMat ? 'wallpaper' : 'wall_9x3';
        }

        // Separate outgoing autotiles (where `mat` IS Material 1 Base / grid_0) from incoming overlay autotiles
        // (where another material like Grass is Base / grid_0 and `mat` is Material 2 Overlay / grid_15).
        // NEVER load incoming autotiles into `wizardPartnerList` as if `mat` were Material 1, or `grid_0` will
        // display the other material's base tile/color and saving will invert and corrupt the incoming autotile!
        const matNameLower = mat.name.toLowerCase();
        const matAtIdSet = new Set(Array.isArray(mat.autotileIds) ? mat.autotileIds : []);
        const outgoingAutotiles = (isCliffMode || isWallMode) && matAtIdSet.size > 0
            ? (state.autotiles || []).filter(at => at && matAtIdSet.has(at.id))
            : (state.autotiles || []).filter(at =>
                at && at.mat1Name && at.mat1Name.toLowerCase() === matNameLower && !at.isWallpaper
            );
        const incomingAutotiles = (!isCliffMode && !isWallMode)
            ? (state.autotiles || []).filter(at =>
                at &&
                (!at.mat1Name || at.mat1Name.toLowerCase() !== matNameLower) &&
                at.mat2Name && at.mat2Name.toLowerCase() === matNameLower
            )
            : [];
        wizardIncomingAutotiles = incomingAutotiles;

        if (outgoingAutotiles.length > 0 && !isCliffMode && !isWallMode) {
            outgoingAutotiles.forEach(at => {
                const partnerName = at.mat2Name || 'Overlay';
                const partnerMat = (state.materials || []).find(m => m.name.toLowerCase() === (partnerName || '').toLowerCase());
                const partnerTs = (state.tilesets || []).find(t => t && t.id === at.tilesetId) || state.tilesets[state.activeTilesetIndex];
                const pVars = window.TileWeaver.stateModule.getSlotVariations(at.mapping || {}, 'grid_15');
                const sampledPartnerColor = (pVars.length > 0 && partnerTs)
                    ? extractTileColorAt(partnerTs, pVars[0].tx, pVars[0].ty, null)
                    : null;

                wizardPartnerList.push({
                    autotileId: at.id,
                    autotileName: at.name,
                    partnerMatId: partnerMat ? partnerMat.id : '__new__',
                    partnerName: partnerName,
                    partnerColor: sampledPartnerColor || at.mat2Color || (partnerMat ? partnerMat.color : '#f59e0b'),
                    priority: partnerMat ? (typeof partnerMat.priority === 'number' ? partnerMat.priority : 1) : (at.mat2Priority || 1),
                    tilesetId: at.tilesetId || mat.tilesetId || (state.tilesets[state.activeTilesetIndex]?.id || ''),
                    mapping: cloneMapping(at.mapping || {}),
                    isOverlayMode: !!(at.isOverlayMode || at.mode === 'overlay_dualgrid'),
                    isCliff: false,
                    isWall: false,
                    isNew: false,
                    isModified: false
                });
            });
        } else if (outgoingAutotiles.length > 0 && (isCliffMode || isWallMode)) {
            const at = outgoingAutotiles[0];
            wizardPartnerList.push({
                autotileId: at.id,
                autotileName: at.name,
                partnerMatId: '__new__',
                partnerName: at.mat2Name || 'Overlay',
                partnerColor: '#f59e0b',
                priority: 1,
                tilesetId: at.tilesetId || mat.tilesetId || (state.tilesets[state.activeTilesetIndex]?.id || ''),
                mapping: cloneMapping(at.mapping || {}),
                isOverlayMode: !!at.isOverlayMode,
                isCliff: isCliffMode,
                isWall: isWallMode,
                isNew: false,
                isModified: false
            });
        } else {
            // `mat` has no outgoing transitions yet (e.g., `Sand` was created via `Grass ↔ Sand`, and user now wants `Sand ↔ Water`).
            // 1. Seed `grid_0` with `mat`'s OWN solid representation tile so Material 1 displays `Sand`'s tile & color!
            const initialMapping = {};
            if (!isCliffMode && !isWallMode) {
                const ownBaseVars = getExistingMaterialVariations(mat.name) ||
                    ((typeof mat.tx === 'number' && typeof mat.ty === 'number')
                        ? [{ tx: mat.tx, ty: mat.ty, rate: 100, weight: 100, locked: false, isBase: true }]
                        : null);
                if (ownBaseVars && ownBaseVars.length > 0) {
                    initialMapping.grid_0 = cloneMapping({ grid_0: ownBaseVars }).grid_0;
                }
            }

            // 2. Prefer an existing ground material that does NOT already have an incoming/outgoing transition with `mat` (e.g., `Water`).
            const incomingBaseNames = new Set(
                incomingAutotiles.map(a => String(a.mat1Name || '').toLowerCase()).filter(Boolean)
            );
            const defaultPartnerMat = (state.materials || []).find(m =>
                m &&
                m.id !== mat.id &&
                !m.isCliff &&
                !m.isWall &&
                !incomingBaseNames.has(String(m.name || '').toLowerCase())
            ) || null;

            if (defaultPartnerMat && !isCliffMode && !isWallMode) {
                const partnerVars = getExistingMaterialVariations(defaultPartnerMat.name) ||
                    ((typeof defaultPartnerMat.tx === 'number' && typeof defaultPartnerMat.ty === 'number')
                        ? [{ tx: defaultPartnerMat.tx, ty: defaultPartnerMat.ty, rate: 100, weight: 100, locked: false, isBase: true }]
                        : null);
                if (partnerVars && partnerVars.length > 0) {
                    initialMapping.grid_15 = cloneMapping({ grid_15: partnerVars }).grid_15;
                }
            }

            const projectUsesOverlay = !isCliffMode && !isWallMode && (state.autotiles || []).some(a =>
                a && !a.isCliff && !a.isWall && (a.isOverlayMode || a.mode === 'overlay_dualgrid')
            );
            const fallbackNewName = generateUniqueMaterialName('Overlay', state.materials || []);
            const resolvedPartnerName = defaultPartnerMat ? defaultPartnerMat.name : fallbackNewName;

            wizardPartnerList.push({
                autotileId: null,
                autotileName: `${mat.name} ↔ ${resolvedPartnerName}`,
                partnerMatId: defaultPartnerMat ? defaultPartnerMat.id : '__new__',
                partnerName: resolvedPartnerName,
                partnerColor: defaultPartnerMat ? defaultPartnerMat.color : '#f59e0b',
                priority: defaultPartnerMat
                    ? (typeof defaultPartnerMat.priority === 'number' ? defaultPartnerMat.priority : 1)
                    : getNextDefaultPartnerPriority(),
                tilesetId: mat.tilesetId || (incomingAutotiles[0]?.tilesetId) || (state.tilesets[state.activeTilesetIndex]?.id || ''),
                mapping: initialMapping,
                isOverlayMode: projectUsesOverlay,
                isCliff: isCliffMode,
                isWall: isWallMode,
                isNew: !defaultPartnerMat,
                isModified: true
            });
        }

        wizardActivePartnerIndex = 0;

        // UI Header Badges
        const editBadge = document.getElementById('terrain-wizard-edit-badge');
        if (editBadge) {
            const outCount = outgoingAutotiles.length;
            editBadge.textContent = outCount > 0
                ? `EDITING · ${mat.name} (${outCount} Transition${outCount === 1 ? '' : 's'})`
                : `EDITING · ${mat.name} (Add Outgoing Transition)`;
            editBadge.classList.remove('hidden');
        }

        const saveBtn = document.getElementById('btn-terrain-save');
        if (saveBtn) {
            saveBtn.innerHTML = `<i class="ph ph-check-circle text-sm"></i> Update Terrain Autotile(s)`;
            saveBtn.className = "px-4 py-1.5 bg-blue-600 hover:bg-blue-500 rounded text-xs text-white font-bold shadow transition-colors flex items-center gap-1.5 whitespace-nowrap";
        }
        const saveNextBtn = document.getElementById('btn-terrain-save-next');
        if (saveNextBtn) saveNextBtn.classList.toggle('hidden', targetMode !== 'ground');

        state.terrainMapping = cloneMapping(wizardPartnerList[0]?.mapping || {});
        refreshWizardTilesetMetrics();
        populateTerrainMaterialSelects();
        setTerrainWizardMode(targetMode);
        hydrateActivePartnerMapping();
        if (targetMode === 'ground' && window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, 'grid_0').length > 0) {
            state.terrainActiveSlotKey = 'grid_15';
            renderTerrainMaterialHeaderSwatches();
            renderTerrainSlotButtons();
            renderTerrainTilesetCanvas();
            updateTerrainSlotTooltip();
        }
        renderPartnerTabsStrip();

        showMessage(`Loaded '${mat.name}' as Material 1 (Base) in Terrain Wizard.`, "info");
    }

    /**
     * Opens Terrain Wizard pre-hydrated with an existing autotile's mapping, materials, and tileset.
     * Allows in-place editing of misclicked slots, 6x3 preset realignment, and material reassignments.
     * @param {string} autotileId - ID of autotile definition in state.autotiles to edit.
     */
    function openTerrainWizardForAutotile(autotileId) {
        if (!autotileId) return;
        const at = state.autotiles.find(a => a.id === autotileId);
        if (!at) {
            showMessage(`Autotile '${autotileId}' not found.`, "warning");
            return;
        }

        // Find parent material if available (prefer exact `autotileIds` ownership first so Wallpaper/Cliff sets never collide with same-named Wall/Ground materials!)
        const m1 = (state.materials || []).find(m => m && Array.isArray(m.autotileIds) && m.autotileIds.includes(at.id)) ||
                   ((!at.isWallpaper && at.mode !== 'wallpaper' && !at.isCliff && at.mode !== 'cliff_6x5')
                       ? (state.materials || []).find(m => m && !m.isWallpaper && !m.isCliff && at.mat1Name && m.name.toLowerCase() === at.mat1Name.toLowerCase())
                       : null);
        if (m1) {
            openTerrainWizardForMaterial(m1.id);
            // Focus on this specific autotile partner in the carousel
            const pIdx = wizardPartnerList.findIndex(p => p.autotileId === at.id);
            if (pIdx !== -1) {
                switchWizardPartnerTransition(pIdx);
            }
            return;
        }

        // Fallback for single autotile without registered material
        const modal = document.getElementById('terrain-wizard-modal');
        if (!modal) return;
        modal.classList.remove('hidden');

        state.editingAutotileId = autotileId;
        stagedPrunedAutotileIds = [];
        state.terrainPresetPlacementActive = false;
        state.terrainPresetHoverCol = -1;
        state.terrainPresetHoverRow = -1;

        state.terrainMapping = cloneMapping(at.mapping || {});
        state.isOverlayWizardMode = !!at.isOverlayMode;

        let targetMode = 'ground';
        if (at.isCliff || at.mode === 'cliff_6x5') {
            targetMode = 'cliff';
        } else if (at.isWallpaper || at.mode === 'wallpaper') {
            targetMode = 'wall';
            state.wallWizardSubMode = 'wallpaper';
        } else if (at.isWall || at.mode === '16tile' || at.mode === 'wall_9x3' || at.mode === 'wall') {
            targetMode = 'wall';
            state.wallWizardSubMode = 'wall_9x3';
        }
        state.terrainWizardMode = targetMode;

        if (at.tilesetId) {
            const tsIdx = state.tilesets.findIndex(t => t.id === at.tilesetId);
            if (tsIdx !== -1) {
                state.activeTilesetIndex = tsIdx;
                if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                    window.TileWeaver.tilesetManager.renderTilesetSelect();
                }
            }
        }

        syncWizardToolbarInputs();
        populateTerrainMaterialSelects();

        const nameInput = document.getElementById('terrain-autotile-name');
        if (nameInput) nameInput.value = at.name || 'Custom Terrain Autotile';

        const input1 = document.getElementById('terrain-mat1-name');
        const input2 = document.getElementById('terrain-mat2-name');
        const select1 = document.getElementById('terrain-mat1-select');
        const select2 = document.getElementById('terrain-mat2-select');

        if (input1 && at.mat1Name) {
            input1.value = at.mat1Name;
            const mat1Obj = (state.materials || []).find(m => m.name.toLowerCase() === at.mat1Name.toLowerCase());
            if (select1 && mat1Obj) select1.value = mat1Obj.id;
        }
        if (input2 && at.mat2Name) {
            input2.value = at.mat2Name;
            const mat2Obj = (state.materials || []).find(m => m.name.toLowerCase() === at.mat2Name.toLowerCase());
            if (select2 && mat2Obj) select2.value = mat2Obj.id;
        }

        setTerrainWizardMode(targetMode);
        if (nameInput && at.name) {
            nameInput.value = at.name;
        }

        wizardPartnerList = [{
            autotileId: at.id,
            autotileName: at.name,
            partnerMatId: select2 ? select2.value : '__new__',
            partnerName: at.mat2Name || 'Overlay',
            partnerColor: '#f59e0b',
            priority: 1,
            tilesetId: at.tilesetId || '',
            mapping: cloneMapping(at.mapping || {}),
            isOverlayMode: !!at.isOverlayMode,
            isCliff: targetMode === 'cliff',
            isWall: targetMode === 'wall',
            isNew: false,
            isModified: false
        }];
        wizardActivePartnerIndex = 0;
        renderPartnerTabsStrip();

        const editBadge = document.getElementById('terrain-wizard-edit-badge');
        if (editBadge) {
            editBadge.textContent = `EDITING · ${at.name}`;
            editBadge.classList.remove('hidden');
        }

        const saveBtn = document.getElementById('btn-terrain-save');
        if (saveBtn) {
            saveBtn.innerHTML = `<i class="ph ph-check-circle text-sm"></i> Update Autotile`;
            saveBtn.className = "px-5 py-1.5 bg-blue-600 hover:bg-blue-500 rounded text-xs text-white font-bold shadow transition-colors flex items-center gap-1.5";
        }

        showMessage(`Loaded '${at.name}' in Terrain Wizard. Click any slot or 6x3 preset to remap!`, "info");
    }

    /**
     * Renders horizontal pill tabs for all transition partners connected to the active material.
     */
    function renderPartnerTabsStrip() {
        const container = document.getElementById('terrain-partner-tabs');
        const deckContainer = document.getElementById('terrain-partner-tabs-container');
        if (!container || !deckContainer) return;

        const isCliffMode = state.terrainWizardMode === 'cliff';
        const isWallMode = state.terrainWizardMode === 'wall';

        if (isCliffMode || isWallMode) {
            deckContainer.classList.add('hidden');
            return;
        }

        deckContainer.classList.remove('hidden');
        container.innerHTML = '';

        let activeTabEl = null;
        wizardPartnerList.forEach((partner, idx) => {
            const isActive = idx === wizardActivePartnerIndex;
            const effectiveMapping = partner.mapping || {};
            const mappedSlotsCount = Object.keys(effectiveMapping).filter(k => window.TileWeaver.stateModule.getSlotVariations(effectiveMapping, k).length > 0).length;
            const isComplete = mappedSlotsCount >= 16;
            const pColor = partner.partnerColor || '#f59e0b';

            const tabBtn = document.createElement('div');
            tabBtn.className = isActive
                ? "flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 border text-white font-bold text-xs shadow-sm transition-all cursor-pointer shrink-0"
                : "flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-950 hover:bg-slate-900 border border-slate-800 hover:border-slate-700 text-slate-300 text-xs transition-all cursor-pointer shrink-0";
            if (isActive && tabBtn.style) {
                tabBtn.style.borderColor = pColor;
                tabBtn.style.boxShadow = `0 0 0 1px ${hexToRgba(pColor, 0.45)}`;
            }

            tabBtn.innerHTML = `
                <span class="w-2.5 h-2.5 rounded-full shadow-sm shrink-0" style="background-color: ${escapeHtml(pColor)}"></span>
                <span class="truncate max-w-[120px]">${escapeHtml(partner.partnerName)}</span>
                <span class="text-[9px] px-1 py-0.5 rounded font-mono ${isComplete ? 'bg-emerald-950 text-emerald-300 border border-emerald-800' : 'bg-slate-900 text-slate-400 border border-slate-800'}">${mappedSlotsCount}/16</span>
            `;

            if (wizardPartnerList.length > 1) {
                const pruneBtn = document.createElement('button');
                pruneBtn.type = 'button';
                pruneBtn.title = `Remove ${partner.partnerName} transition partner`;
                pruneBtn.className = "hover:text-red-400 text-slate-500 ml-0.5 p-0.5 rounded transition-colors";
                pruneBtn.innerHTML = `<i class="ph ph-x text-[10px]"></i>`;
                pruneBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    pruneWizardPartnerTransition(idx);
                });
                tabBtn.appendChild(pruneBtn);
            }

            tabBtn.addEventListener('click', () => {
                switchWizardPartnerTransition(idx);
            });

            if (isActive) activeTabEl = tabBtn;
            container.appendChild(tabBtn);
        });

        // Show read-only jump pills for incoming transitions where another material is Base (e.g. `Grass → Sand`),
        // so users know that pair is already linked and can jump to it without inverting `Sand`'s Base!
        if (Array.isArray(wizardIncomingAutotiles) && wizardIncomingAutotiles.length > 0) {
            wizardIncomingAutotiles.forEach((inAt) => {
                if (!inAt || !inAt.mat1Name) return;
                const baseMat = (state.materials || []).find(m => m && m.name && m.name.toLowerCase() === inAt.mat1Name.toLowerCase());
                const bColor = inAt.mat1Color || (baseMat ? baseMat.color : '#64748b');
                const linkChip = document.createElement('button');
                linkChip.type = 'button';
                linkChip.title = `Already linked via '${inAt.name || `${inAt.mat1Name} ↔ ${inAt.mat2Name}`}' (${inAt.mat1Name} Base → ${inAt.mat2Name} Overlay). Click to edit that transition.`;
                linkChip.className = "flex items-center gap-1.5 px-2 py-1 rounded-lg bg-slate-950/70 hover:bg-slate-900 border border-dashed border-slate-700 hover:border-slate-500 text-slate-400 hover:text-slate-200 text-[11px] transition-all cursor-pointer shrink-0";
                linkChip.innerHTML = `
                    <i class="ph ph-arrow-elbow-down-right text-[10px] text-slate-400"></i>
                    <span class="w-2 h-2 rounded-full shrink-0" style="background-color: ${escapeHtml(bColor)}"></span>
                    <span class="truncate max-w-[140px]">${escapeHtml(inAt.mat1Name)} → ${escapeHtml(inAt.mat2Name || '')}</span>
                `;
                linkChip.addEventListener('click', () => {
                    openTerrainWizardForAutotile(inAt.id);
                });
                container.appendChild(linkChip);
            });
        }

        if (activeTabEl && typeof activeTabEl.scrollIntoView === 'function') {
            activeTabEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        }
    }

    /**
     * Commits working slot mappings and switches to target transition partner in the carousel.
     * @param {number} targetIndex - Partner index to activate
     */
    function switchWizardPartnerTransition(targetIndex) {
        if (targetIndex === wizardActivePartnerIndex || targetIndex < 0 || targetIndex >= wizardPartnerList.length) return;

        // 1. Commit current working state
        const currentPartner = wizardPartnerList[wizardActivePartnerIndex];
        if (currentPartner) {
            currentPartner.mapping = cloneMapping(state.terrainMapping || {});
            currentPartner.partnerName = document.getElementById('terrain-mat2-name')?.value.trim() || currentPartner.partnerName;
            currentPartner.priority = parseInt(document.getElementById('terrain-mat2-priority')?.value) || currentPartner.priority;
            currentPartner.isOverlayMode = !!state.isOverlayWizardMode;
            currentPartner.isModified = true;
        }

        // 2. Switch active index
        wizardActivePartnerIndex = targetIndex;

        // 3. Hydrate target partner and render updated tabs
        hydrateActivePartnerMapping();
        renderPartnerTabsStrip();
    }

    /**
     * Hydrates wizard slot grid, material inputs, tileset view, and live preview for the active partner.
     */
    function hydrateActivePartnerMapping() {
        const partner = wizardPartnerList[wizardActivePartnerIndex];
        if (!partner) return;

        state.editingAutotileId = partner.autotileId;
        state.terrainMapping = cloneMapping(partner.mapping || {});
        state.isOverlayWizardMode = !!partner.isOverlayMode;

        // Switch tileset if partner specifies one
        if (partner.tilesetId) {
            const tsIdx = state.tilesets.findIndex(t => t.id === partner.tilesetId);
            if (tsIdx !== -1 && tsIdx !== state.activeTilesetIndex) {
                state.activeTilesetIndex = tsIdx;
                if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                    window.TileWeaver.tilesetManager.renderTilesetSelect();
                }
            }
        }
        syncWizardToolbarInputs();

        // Update Material 1 Input & Card
        const input1 = document.getElementById('terrain-mat1-name');
        const select1 = document.getElementById('terrain-mat1-select');
        if (wizardActiveMaterial) {
            if (input1) input1.value = wizardActiveMaterial.name;
            if (select1) select1.value = wizardActiveMaterial.id;
        }

        // Update Material 2 Input & Card
        const input2 = document.getElementById('terrain-mat2-name');
        const select2 = document.getElementById('terrain-mat2-select');
        const priority2 = document.getElementById('terrain-mat2-priority');
        const colorDot2 = document.getElementById('terrain-mat2-color-dot');
        if (input2) input2.value = partner.partnerName;
        if (priority2) priority2.value = partner.priority || 1;
        if (colorDot2) colorDot2.style.backgroundColor = partner.partnerColor || '#f59e0b';
        if (select2) {
            select2.value = partner.partnerMatId || '__new__';
        }

        // Autotile Name
        const nameInput = document.getElementById('terrain-autotile-name');
        if (nameInput) {
            nameInput.value = partner.autotileName || `${wizardActiveMaterial ? wizardActiveMaterial.name : 'Terrain'} ↔ ${partner.partnerName}`;
        }

        renderTerrainMaterialHeaderSwatches();
        renderPartnerTabsStrip();
        renderTerrainSlotButtons();
        renderTerrainTilesetCanvas();
        renderTerrainPreview();
        updateTerrainSlotTooltip();
    }

    /**
     * Adds a new partner transition to the active material and immediately activates it for mapping.
     * @param {string} [customName] - Optional custom name
     */
    function addNewWizardPartnerTransition(customName) {
        // Commit current working state
        const currentPartner = wizardPartnerList[wizardActivePartnerIndex];
        if (currentPartner) {
            currentPartner.mapping = cloneMapping(state.terrainMapping || {});
            currentPartner.partnerName = document.getElementById('terrain-mat2-name')?.value.trim() || currentPartner.partnerName;
            currentPartner.priority = parseInt(document.getElementById('terrain-mat2-priority')?.value) || currentPartner.priority;
            currentPartner.isOverlayMode = !!state.isOverlayWizardMode;
            currentPartner.isModified = true;
        }

        // Find existing materials not yet in partner list (and not already linked via an incoming transition!)
        const existingPartnerNames = wizardPartnerList.map(p => p.partnerName.toLowerCase());
        const baseName = wizardActiveMaterial ? wizardActiveMaterial.name.toLowerCase() : (document.getElementById('terrain-mat1-name')?.value.trim().toLowerCase() || '');
        const incomingPairedNames = new Set(
            (state.autotiles || [])
                .filter(a => a && !a.isCliff && !a.isWall && a.mat2Name && a.mat2Name.toLowerCase() === baseName && a.mat1Name)
                .map(a => a.mat1Name.toLowerCase())
        );
        const unmappedMat = (state.materials || []).find(m => 
            m.name.toLowerCase() !== baseName &&
            !existingPartnerNames.includes(m.name.toLowerCase()) &&
            !incomingPairedNames.has(m.name.toLowerCase()) &&
            !m.isCliff && !m.isWall
        );

        const siblingUsesOverlay = wizardPartnerList.some(p => p && p.isOverlayMode) || !!state.isOverlayWizardMode;
        const newName = customName || (unmappedMat ? unmappedMat.name : `Partner ${wizardPartnerList.length + 1}`);
        const newColor = unmappedMat ? unmappedMat.color : (['#38bdf8', '#a855f7', '#ec4899', '#f97316', '#22c55e'][wizardPartnerList.length % 5]);
        const newPriority = unmappedMat ? unmappedMat.priority : getNextDefaultPartnerPriority();
        const mat1CurrentName = wizardActiveMaterial ? wizardActiveMaterial.name : (document.getElementById('terrain-mat1-name')?.value.trim() || 'Terrain');

        const newPartner = {
            autotileId: null,
            autotileName: `${mat1CurrentName} ↔ ${newName}`,
            partnerMatId: unmappedMat ? unmappedMat.id : '__new__',
            partnerName: newName,
            partnerColor: newColor,
            priority: newPriority,
            tilesetId: state.tilesets[state.activeTilesetIndex]?.id || '',
            mapping: {},
            isOverlayMode: siblingUsesOverlay,
            isCliff: false,
            isWall: false,
            isNew: !unmappedMat,
            isModified: true
        };

        // Seed base solid tile (grid_0) from Material 1 if available so user never has to re-pick Base!
        const existingBaseVars = getExistingMaterialVariations(mat1CurrentName) ||
            window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping || {}, 'grid_0');
        if (existingBaseVars && existingBaseVars.length > 0) {
            newPartner.mapping['grid_0'] = cloneMapping({ grid_0: existingBaseVars }).grid_0;
        }
        if (unmappedMat) {
            const overlayVars = getExistingMaterialVariations(unmappedMat.name);
            if (overlayVars && overlayVars.length > 0) {
                newPartner.mapping['grid_15'] = overlayVars;
            }
        }

        manualMat2Color = null;
        wizardPartnerList.push(newPartner);
        wizardActivePartnerIndex = wizardPartnerList.length - 1;

        hydrateActivePartnerMapping();
        renderPartnerTabsStrip();
        // Focus grid_15 (Solid Overlay) instead of grid_0 so clicks never overwrite Material 1's base tile!
        if (window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, 'grid_0').length > 0) {
            state.terrainActiveSlotKey = 'grid_15';
            renderTerrainMaterialHeaderSwatches();
            renderTerrainSlotButtons();
            renderTerrainTilesetCanvas();
            updateTerrainSlotTooltip();
        }
        const presetHint = siblingUsesOverlay ? 'Auto 15-Tile Overlay Preset' : 'Auto 6x3 Dual-Grid Preset';
        showMessage(`Added partner '${newName}'! Click '${presetHint}' to map on your tileset.`, "info");
    }

    /**
     * Removes a partner transition from the wizard list and stages its autotile for pruning.
     * @param {number} index - Index of partner to prune
     */
    async function pruneWizardPartnerTransition(index) {
        if (wizardPartnerList.length <= 1) {
            showMessage("At least one transition partner is required.", "warning");
            return;
        }

        const partner = wizardPartnerList[index];
        if (!partner) return;

        let confirmPrune = true;
        if (window.TileWeaver.dom && typeof window.TileWeaver.dom.confirmAction === 'function') {
            confirmPrune = await window.TileWeaver.dom.confirmAction({
                title: 'Remove Transition Partner',
                message: `Remove transition partner '${partner.partnerName}' from this terrain swatch? (Changes take effect when you click Save.)`,
                confirmText: 'Remove Partner',
                danger: true
            });
        } else if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
            confirmPrune = window.confirm(`Remove transition partner '${partner.partnerName}' from this terrain swatch?`);
        }
        if (!confirmPrune) return;

        // Stage deletion until Save so Cancel remains 100% non-destructive!
        if (partner.autotileId && !stagedPrunedAutotileIds.includes(partner.autotileId)) {
            stagedPrunedAutotileIds.push(partner.autotileId);
        }

        wizardPartnerList.splice(index, 1);
        if (wizardActivePartnerIndex >= wizardPartnerList.length) {
            wizardActivePartnerIndex = wizardPartnerList.length - 1;
        }

        hydrateActivePartnerMapping();
        renderPartnerTabsStrip();
        showMessage(`Staged removal of transition partner '${partner.partnerName}'.`, "info");
    }

    /** Closes dual-material Terrain Wizard modal */
    function closeTerrainWizard() {
        wizardActiveMaterial = null;
        wizardPartnerList = [];
        wizardIncomingAutotiles = [];
        wizardActivePartnerIndex = 0;
        stagedPrunedAutotileIds = [];
        state.editingAutotileId = null;
        state.terrainPresetPlacementActive = false;
        state.terrainPresetHoverCol = -1;
        state.terrainPresetHoverRow = -1;

        const editBadge = document.getElementById('terrain-wizard-edit-badge');
        if (editBadge) editBadge.classList.add('hidden');

        const saveBtn = document.getElementById('btn-terrain-save');
        if (saveBtn) {
            saveBtn.innerHTML = `Save Terrain Autotile`;
            saveBtn.className = "px-5 py-1.5 bg-teal-600 hover:bg-teal-500 rounded text-xs text-white font-bold shadow transition-colors";
        }

        updateTerrainPresetButtonsUI();
        document.getElementById('terrain-wizard-modal')?.classList.add('hidden');
    }

    /** Helper: Replaces dynamic material name placeholders in text */
    function substituteMaterialNames(text, m1Name, m2Name, m3Name) {
        if (!text) return '';
        const m1 = m1Name || 'Material 1 (Base)';
        const m2 = m2Name || 'Material 2 (Overlay)';
        const m3 = m3Name || 'Material 3 (Lower Ground)';
        return text
            .replace(/\[Material 1 Name\]/g, m1)
            .replace(/\[Material 1\]/g, m1)
            .replace(/\[Material 2 Name\]/g, m2)
            .replace(/\[Material 2\]/g, m2)
            .replace(/\[Material 3 Name\]/g, m3)
            .replace(/\[Material 3\]/g, m3);
    }

    /** Helper: Renders 2x2 color-coded quadrant micro-badge HTML */
    function render2x2QuadrantBadgeHTML(quadrants) {
        if (!quadrants) return '';
        const getMatColorClass = (matId) => {
            if (matId === 1) return 'bg-emerald-500 border-emerald-400';
            if (matId === 2) return 'bg-amber-500 border-amber-400';
            return 'bg-purple-500 border-purple-400';
        };
        const getMatName = (matId) => {
            if (matId === 1) return 'Mat 1 (Cliff Top)';
            if (matId === 2) return 'Mat 2 (Cliff Wall)';
            return 'Mat 3 (Ground)';
        };

        return `
            <div class="grid grid-cols-2 gap-0.5 w-4 h-4 bg-slate-950 p-0.5 rounded border border-slate-700 shrink-0 shadow-inner" title="(0,0): ${getMatName(quadrants.tl)} | (0,1): ${getMatName(quadrants.tr)} | (1,0): ${getMatName(quadrants.bl)} | (1,1): ${getMatName(quadrants.br)}">
                <div class="${getMatColorClass(quadrants.tl)} rounded-[1px] w-full h-full"></div>
                <div class="${getMatColorClass(quadrants.tr)} rounded-[1px] w-full h-full"></div>
                <div class="${getMatColorClass(quadrants.bl)} rounded-[1px] w-full h-full"></div>
                <div class="${getMatColorClass(quadrants.br)} rounded-[1px] w-full h-full"></div>
            </div>
        `;
    }

    /** Formats dynamic slot label with active material names (Base vs Overlay) */
    function getDynamicSlotLabel(slot, mat1Name, mat2Name, mat3Name) {
        if (!slot) return '';
        if (slot.label && slot.label.includes('[Material')) {
            return substituteMaterialNames(slot.label, mat1Name, mat2Name, mat3Name);
        }
        if (!slot.corners || slot.corners.length !== 4) return slot.label || '';
        const [c0, c1, c2, c3] = slot.corners; // TL, TR, BL, BR
        const countOverlay = c0 + c1 + c2 + c3;

        const bitmaskStr = `${c3}${c2}${c1}${c0}`; // Bitmask string (BR, BL, TR, TL)

        if (countOverlay === 0) return `${bitmaskStr} · Solid Base (${mat1Name})`;
        if (countOverlay === 4) return `${bitmaskStr} · Solid Overlay (${mat2Name})`;

        // 1 Overlay Corner (Outer Corner)
        if (countOverlay === 1) {
            let pos = 'TL';
            if (c1) pos = 'TR';
            else if (c2) pos = 'BL';
            else if (c3) pos = 'BR';
            return `${bitmaskStr} · Outer ${pos} (${mat2Name})`;
        }

        // 2 Overlay Corners (Straight Edges or Diagonals)
        if (countOverlay === 2) {
            if (c0 && c1) return `${bitmaskStr} · Top Edge (${mat2Name})`;
            if (c2 && c3) return `${bitmaskStr} · Bottom Edge (${mat2Name})`;
            if (c0 && c2) return `${bitmaskStr} · Left Edge (${mat2Name})`;
            if (c1 && c3) return `${bitmaskStr} · Right Edge (${mat2Name})`;
            if (c0 && c3) return `${bitmaskStr} · Diag TL+BR (${mat2Name})`;
            if (c1 && c2) return `${bitmaskStr} · Diag TR+BL (${mat2Name})`;
        }

        // 3 Overlay Corners (1 Base Corner Cutout)
        if (countOverlay === 3) {
            let cutoutPos = 'BR';
            if (!c0) cutoutPos = 'TL';
            else if (!c1) cutoutPos = 'TR';
            else if (!c2) cutoutPos = 'BL';
            return `${bitmaskStr} · Inner ${cutoutPos} (${mat1Name} Cutout)`;
        }

        return slot.label;
    }

    /** Updates active slot guidance card in Terrain Wizard */
    function updateTerrainSlotTooltip() {
        const titleEl = document.getElementById('terrain-tooltip-title');
        const descEl = document.getElementById('terrain-tooltip-desc');
        const activeLabel = document.getElementById('terrain-active-slot-label');

        const m1Name = document.getElementById('terrain-mat1-name')?.value.trim() || 'Material 1 (Base)';
        const m2Name = document.getElementById('terrain-mat2-name')?.value.trim() || 'Material 2 (Overlay)';

        const isWallpaperSub = state.terrainWizardMode === 'wall' && state.wallWizardSubMode === 'wallpaper';
        const modeKey = state.terrainWizardMode === 'cliff'
            ? 'cliff_6x5'
            : (state.terrainWizardMode === 'wall' ? (isWallpaperSub ? 'wallpaper' : 'wall_9x3') : 'dualgrid');
        const slots = MODE_SLOTS[modeKey] || [];
        const activeSlot = slots.find(s => s.key === state.terrainActiveSlotKey);

        if (activeSlot) {
            const dynamicLabel = getDynamicSlotLabel(activeSlot, m1Name, m2Name, '');
            if (titleEl) titleEl.textContent = dynamicLabel;
            if (activeLabel) activeLabel.textContent = dynamicLabel;

            if (descEl) {
                const variations = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, activeSlot.key);
                window.TileWeaver.stateModule.calculateVariationRates(variations);

                let variationsHTML = '';
                if (variations.length > 0) {
                    const baseRate = variations[0].rate;
                    variationsHTML = `
                        <div class="mt-2 pt-2 border-t border-slate-800 flex flex-col gap-1.5">
                            <div class="flex items-center justify-between">
                                <span class="text-[11px] font-bold text-amber-400 uppercase tracking-wider flex items-center gap-1">
                                    <i class="ph ph-squares-four text-teal-400"></i> Smart Slot Variations (${variations.length}):
                                </span>
                                <button id="btn-add-terrain-variation" class="px-2 py-0.5 bg-amber-900/80 hover:bg-amber-800 border border-amber-600 rounded text-[10px] text-amber-200 font-bold transition-colors">
                                    + Add Variation Tile
                                </button>
                            </div>
                            <div class="flex flex-col gap-1.5 text-[11px]">
                                ${variations.map((v, idx) => {
                                    const isBase = idx === 0;
                                    const currentRate = isBase ? baseRate : (parseFloat(v.rate) || 0);
                                    const currentRatio = currentRate > 0 ? Math.max(1, Math.round(100 / currentRate)) : 99999;
                                    return `
                                        <div class="flex items-center justify-between bg-slate-900 px-2 py-1 rounded border ${isBase ? 'border-teal-500/70' : 'border-slate-800'} gap-2">
                                            <div class="flex items-center gap-1.5 min-w-0">
                                                <span class="font-mono ${isBase ? 'text-teal-300 font-bold' : 'text-slate-300'}">Tile (${v.tx}, ${v.ty})</span>
                                                ${isBase ? `<span class="px-1.5 py-0.2 rounded bg-teal-950 text-teal-300 border border-teal-700 text-[9px] font-bold">⚓ Base Anchor</span>` : ''}
                                            </div>
                                            <div class="flex items-center gap-1.5 shrink-0">
                                                ${isBase ? `
                                                    <span class="font-mono text-teal-300 font-bold text-[10px] bg-slate-950 px-1.5 py-0.5 rounded border border-teal-500/40">${baseRate.toFixed(1)}% (Auto)</span>
                                                ` : `
                                                    <div class="flex items-center gap-1">
                                                        <input type="number" step="0.1" min="0.001" max="100" value="${currentRate}" class="w-14 bg-slate-950 border border-slate-700 rounded px-1 py-0.5 text-center text-xs font-mono font-bold text-amber-400 terrain-var-rate-input" data-var-idx="${idx}">
                                                        <span class="text-amber-400 font-bold text-[10px]">%</span>
                                                        <span class="text-[9px] text-slate-500 font-mono">(1:${currentRatio})</span>
                                                    </div>
                                                    <button class="text-rose-400 hover:text-rose-300 ml-1 btn-delete-terrain-variation p-0.5" data-var-idx="${idx}" title="Delete variation"><i class="ph ph-trash"></i></button>
                                                `}
                                            </div>
                                        </div>
                                    `;
                                }).join('')}
                            </div>
                        </div>
                    `;
                }

                if (state.terrainWizardMode === 'cliff') {
                    const tierClass = activeSlot.tier === 'top' ? 'tier-badge-top' : (activeSlot.tier === 'mid' ? 'tier-badge-mid' : 'tier-badge-base');
                    const descSubstituted = substituteMaterialNames(activeSlot.desc, m1Name, m2Name, 'Transparent (Lower Ground)');

                    const getMatLabelById = (matId) => {
                        if (matId === 1) return `<span class="text-emerald-400 font-bold">${escapeHtml(m1Name)}</span>`;
                        if (matId === 2) return `<span class="text-amber-400 font-bold">${escapeHtml(m2Name)}</span>`;
                        return `<span class="text-slate-400 font-bold">Transparent</span>`;
                    };

                    const q = activeSlot.quadrants || { tl: 1, tr: 1, bl: 1, br: 1 };
                    const quadMicroBadge = render2x2QuadrantBadgeHTML(q);

                    let mirrorLinkHTML = '';
                    if (activeSlot.mirrorKey) {
                        const mirrorSlot = slots.find(s => s.key === activeSlot.mirrorKey);
                        if (mirrorSlot) {
                            const mirrorLabel = getDynamicSlotLabel(mirrorSlot, m1Name, m2Name, '');
                            mirrorLinkHTML = `
                                <button class="btn-jump-mirror px-2 py-0.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded text-[10px] text-amber-300 font-bold transition-colors flex items-center gap-1 shrink-0" data-mirror-key="${mirrorSlot.key}">
                                    <i class="ph ph-arrows-left-right text-xs"></i> ↔️ Mirror Pair: ${mirrorLabel.split('-')[1] || mirrorLabel}
                                </button>
                            `;
                        }
                    }

                    descEl.innerHTML = `
                        <div class="flex flex-col gap-1.5 mt-1">
                            <div class="flex items-center justify-between gap-2">
                                <div class="flex items-center gap-2">
                                    <span class="cliff-anatomical-badge ${tierClass}">${activeSlot.anatomicalBadge || 'Cliff Structural Tile'}</span>
                                    ${quadMicroBadge}
                                </div>
                                ${mirrorLinkHTML}
                            </div>
                            <span class="text-slate-300 leading-tight text-xs">${descSubstituted}</span>

                            <!-- 4-Quadrant Internal Material Matrix Breakdown -->
                            <div class="bg-slate-900/90 p-2 rounded border border-amber-500/40 flex flex-col gap-1 text-[11px] mt-1 shadow">
                                <span class="font-bold text-amber-300 uppercase tracking-wider text-[10px] flex items-center justify-between">
                                    <span class="flex items-center gap-1"><i class="ph ph-grid-four text-xs"></i> Internal 4-Quadrant Material Matrix Breakdown:</span>
                                    <span class="font-mono text-[9px] text-slate-400">(0,0)..(1,1)</span>
                                </span>
                                <div class="grid grid-cols-2 gap-1.5 bg-slate-950 p-1.5 rounded border border-slate-800 font-mono text-[10px]">
                                    <div class="bg-slate-900/80 p-1 rounded border border-slate-850 flex flex-col">
                                        <span class="text-slate-500 text-[8px] font-bold">(0,0) Top-Left:</span>
                                        <div>${getMatLabelById(q.tl)}</div>
                                    </div>
                                    <div class="bg-slate-900/80 p-1 rounded border border-slate-850 flex flex-col">
                                        <span class="text-slate-500 text-[8px] font-bold">(0,1) Top-Right:</span>
                                        <div>${getMatLabelById(q.tr)}</div>
                                    </div>
                                    <div class="bg-slate-900/80 p-1 rounded border border-slate-850 flex flex-col">
                                        <span class="text-slate-500 text-[8px] font-bold">(1,0) Bottom-Left:</span>
                                        <div>${getMatLabelById(q.bl)}</div>
                                    </div>
                                    <div class="bg-slate-900/80 p-1 rounded border border-slate-850 flex flex-col">
                                        <span class="text-slate-500 text-[8px] font-bold">(1,1) Bottom-Right:</span>
                                        <div>${getMatLabelById(q.br)}</div>
                                    </div>
                                </div>
                            </div>

                            ${variationsHTML}
                        </div>
                    `;

                    descEl.querySelector('.btn-jump-mirror')?.addEventListener('click', (e) => {
                        const mirrorKey = e.currentTarget.getAttribute('data-mirror-key');
                        if (mirrorKey) {
                            state.terrainActiveSlotKey = mirrorKey;
                            renderTerrainMaterialHeaderSwatches();
                            renderTerrainSlotButtons();
                            renderTerrainTilesetCanvas();
                            updateTerrainSlotTooltip();
                        }
                    });
                } else if (activeSlot.corners && activeSlot.corners.length === 4) {
                    const c = activeSlot.corners;
                    const { hex1, hex2 } = resolveCurrentWizardMaterialColors();
                    const cText = (val) => val === 1 
                        ? `<span class="font-bold" style="color: ${escapeHtml(hex2)}">${escapeHtml(m2Name)}</span>` 
                        : `<span class="font-bold" style="color: ${escapeHtml(hex1)}">${escapeHtml(m1Name)}</span>`;

                    descEl.innerHTML = `
                        <div class="flex flex-col gap-1 mt-1">
                            <span class="text-slate-300">${escapeHtml(substituteMaterialNames(activeSlot.desc, m1Name, m2Name, ''))}</span>
                            <div class="grid grid-cols-2 gap-x-2 gap-y-0.5 bg-slate-900/90 p-1.5 rounded border border-slate-800 text-[10px] font-mono mt-1">
                                <div>Top-Left: ${cText(c[0])}</div>
                                <div>Top-Right: ${cText(c[1])}</div>
                                <div>Bottom-Left: ${cText(c[2])}</div>
                                <div>Bottom-Right: ${cText(c[3])}</div>
                            </div>
                            ${variationsHTML}
                        </div>
                    `;
                } else {
                    descEl.innerHTML = `
                        <div class="flex flex-col gap-1 mt-1">
                            <span class="text-slate-300">${escapeHtml(substituteMaterialNames(activeSlot.description || activeSlot.desc || '', m1Name, m2Name, ''))}</span>
                            ${variationsHTML}
                        </div>
                    `;
                }

                // Hook variation buttons with defensive validation
                document.getElementById('btn-add-terrain-variation')?.addEventListener('click', () => {
                    state.terrainAddVariationMode = true;
                    showMessage("Click a tile on the tileset to add it as a variation for this slot.", "info");
                });

                document.querySelectorAll('.terrain-var-rate-input').forEach(input => {
                    input.addEventListener('change', (e) => {
                        const idx = parseInt(e.target.dataset.varIdx, 10);
                        const parsed = parseFloat(e.target.value);
                        const val = isNaN(parsed) ? 10 : Math.max(0.001, Math.min(100, parsed));
                        const variations = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, activeSlot.key);
                        if (variations && idx >= 0 && idx < variations.length && variations[idx]) {
                            variations[idx].rate = val;
                            variations[idx].weight = val;
                            window.TileWeaver.stateModule.calculateVariationRates(variations);
                            state.terrainMapping[activeSlot.key] = variations;
                            updateTerrainSlotTooltip();
                            renderTerrainMaterialHeaderSwatches();
                            renderTerrainSlotButtons();
                            renderTerrainTilesetCanvas();
                            renderTerrainPreview();
                        }
                    });
                });

                document.querySelectorAll('.btn-toggle-terrain-var-lock').forEach(btn => {
                    btn.addEventListener('click', (e) => {
                        const idx = parseInt(btn.dataset.varIdx, 10);
                        const variations = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, activeSlot.key);
                        if (variations && idx >= 0 && idx < variations.length && variations[idx]) {
                            variations[idx].locked = !variations[idx].locked;
                            updateTerrainSlotTooltip();
                        }
                    });
                });

                document.querySelectorAll('.btn-delete-terrain-variation').forEach(btn => {
                    btn.addEventListener('click', (e) => {
                        const idx = parseInt(btn.dataset.varIdx, 10);
                        const variations = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, activeSlot.key);
                        if (variations && idx >= 0 && idx < variations.length) {
                            variations.splice(idx, 1);
                            window.TileWeaver.stateModule.calculateVariationRates(variations);
                            state.terrainMapping[activeSlot.key] = variations;
                            syncActivePartnerWorkingState();
                            updateTerrainSlotTooltip();
                            renderTerrainMaterialHeaderSwatches();
                            renderPartnerTabsStrip();
                            renderTerrainSlotButtons();
                            renderTerrainTilesetCanvas();
                            renderTerrainPreview();
                        }
                    });
                });
            }
        }
    }

    /** Sets preview height for live 3D cliff diorama OR 2.5D wallpaper room model (1x..6x) */
    function setCliffPreviewHeight(h) {
        const clampedH = Math.max(1, Math.min(6, parseInt(h, 10) || 2));
        const isWpSub = state.terrainWizardMode === 'wall' && state.wallWizardSubMode === 'wallpaper';
        if (isWpSub) {
            state.wallpaperPreviewHeight = clampedH;
        } else {
            state.cliffPreviewHeight = clampedH;
        }

        const activeClass = isWpSub
            ? "px-1.5 py-0.5 bg-purple-600 rounded text-white font-bold transition-colors shadow"
            : "px-1.5 py-0.5 bg-amber-600 rounded text-white font-bold transition-colors shadow";
        const inactiveClass = "px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 rounded text-slate-300 font-bold transition-colors";

        [1, 2, 3, 4, 5, 6].forEach(val => {
            const btn = document.getElementById(`btn-preview-h${val}`);
            if (btn) btn.className = (val === clampedH) ? activeClass : inactiveClass;
        });

        renderTerrainPreview();
    }

    /** Switches sub-mode inside the Wall / Fence tab between `'wall_9x3'` (16-tile Wall Caps) and `'wallpaper'` (2.5D Wallpaper Facade) */
    function setWallWizardSubMode(subMode) {
        const nextSub = subMode === 'wallpaper' ? 'wallpaper' : 'wall_9x3';
        state.wallWizardSubMode = nextSub;
        state.terrainPresetPlacementActive = false;
        state.terrainPresetHoverCol = -1;
        state.terrainPresetHoverRow = -1;
        if (state.terrainWizardMode === 'wall') {
            setTerrainWizardMode('wall');
        } else {
            updateTerrainPresetButtonsUI();
        }
    }

    /**
     * Updates visual styles, active highlights, and tab visibility of Terrain Wizard preset buttons.
     * Enforces tab-based visibility (hidden class) across preset toggles, commits, and mode tab changes.
     */
    function updateTerrainPresetButtonsUI() {
        const btnOverlay = document.getElementById('btn-terrain-auto-overlay');
        const btnDualGrid = document.getElementById('btn-terrain-auto-dualgrid');
        const btnCliff6x5 = document.getElementById('btn-terrain-auto-cliff6x5');
        const btnCliffTemplate = document.getElementById('btn-terrain-download-cliff-template');
        const btnWall = document.getElementById('btn-terrain-auto-wall9x3');
        const btnWp4x4 = document.getElementById('btn-terrain-auto-wallpaper4x4');
        const btnWp6x5 = document.getElementById('btn-terrain-auto-wallpaper6x5');
        const btnWpTemplate = document.getElementById('btn-terrain-download-wallpaper-template');
        const wallSubStrip = document.getElementById('wall-wizard-submode-strip');
        const btnSub9x3 = document.getElementById('btn-wall-submode-9x3');
        const btnSubWp = document.getElementById('btn-wall-submode-wallpaper');

        const mode = state.terrainWizardMode || 'ground';
        const isWpSub = mode === 'wall' && state.wallWizardSubMode === 'wallpaper';
        const isActive = !!state.terrainPresetPlacementActive;
        const activeType = state.presetPlacementType || 'dualgrid';

        const baseStyles = {
            overlay: "px-3 py-1.5 bg-amber-900/80 hover:bg-amber-800 border border-amber-600 text-amber-200 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 shrink-0 shadow",
            dualgrid: "px-3 py-1.5 bg-teal-900/80 hover:bg-teal-800 border border-teal-600 text-teal-200 rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 shrink-0 shadow",
            cliff6x5: "px-3 py-1 bg-amber-600 hover:bg-amber-500 border border-amber-400 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 shrink-0 shadow whitespace-nowrap",
            wall9x3: "px-3 py-1.5 bg-blue-700 hover:bg-blue-600 border border-blue-500 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1.5 shrink-0 shadow",
            wp4x4: "px-2.5 py-1 bg-purple-700 hover:bg-purple-600 border border-purple-400 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1 shrink-0 shadow whitespace-nowrap",
            wp6x5: "px-2.5 py-1 bg-fuchsia-700 hover:bg-fuchsia-600 border border-fuchsia-400 text-white rounded-lg text-xs font-bold transition-colors flex items-center gap-1 shrink-0 shadow whitespace-nowrap"
        };

        const activeHighlightStyle = "px-3 py-1.5 bg-blue-600 hover:bg-blue-500 border border-blue-400 text-white rounded-lg text-xs font-bold transition-all flex items-center gap-1.5 shrink-0 shadow-lg ring-4 ring-blue-400/50 animate-pulse";

        // 1. Update active vs inactive visual styles
        if (btnOverlay) {
            btnOverlay.className = (isActive && activeType === 'overlay') ? activeHighlightStyle : baseStyles.overlay;
        }
        if (btnDualGrid) {
            btnDualGrid.className = (isActive && (activeType === 'dualgrid' || activeType === '2d')) ? activeHighlightStyle : baseStyles.dualgrid;
        }
        if (btnCliff6x5) {
            btnCliff6x5.className = (isActive && activeType === 'cliff6x5') ? activeHighlightStyle : baseStyles.cliff6x5;
        }
        if (btnWall) {
            btnWall.className = (isActive && (activeType === 'wall9x3' || activeType === 'wall')) ? activeHighlightStyle : baseStyles.wall9x3;
        }
        if (btnWp4x4) {
            btnWp4x4.className = (isActive && activeType === 'wallpaper4x4') ? activeHighlightStyle : baseStyles.wp4x4;
        }
        if (btnWp6x5) {
            btnWp6x5.className = (isActive && activeType === 'wallpaper6x5') ? activeHighlightStyle : baseStyles.wp6x5;
        }

        if (btnSub9x3 && btnSubWp) {
            btnSub9x3.className = !isWpSub
                ? "px-2 py-0.5 rounded bg-blue-600 text-white font-bold text-[11px] shadow transition-colors whitespace-nowrap"
                : "px-2 py-0.5 rounded text-slate-400 hover:text-white text-[11px] font-semibold transition-colors whitespace-nowrap";
            btnSubWp.className = isWpSub
                ? "px-2 py-0.5 rounded bg-purple-600 text-white font-bold text-[11px] shadow transition-colors whitespace-nowrap"
                : "px-2 py-0.5 rounded text-slate-400 hover:text-white text-[11px] font-semibold transition-colors whitespace-nowrap";
        }

        // 2. Enforce mode-based tab visibility (hidden class)
        if (mode === 'wall') {
            wallSubStrip?.classList.remove('hidden');
            btnDualGrid?.classList.add('hidden');
            btnOverlay?.classList.add('hidden');
            btnCliff6x5?.classList.add('hidden');
            btnCliffTemplate?.classList.add('hidden');
            if (isWpSub) {
                btnWall?.classList.add('hidden');
                btnWp4x4?.classList.remove('hidden');
                btnWp6x5?.classList.remove('hidden');
                btnWpTemplate?.classList.remove('hidden');
            } else {
                btnWall?.classList.remove('hidden');
                btnWp4x4?.classList.add('hidden');
                btnWp6x5?.classList.add('hidden');
                btnWpTemplate?.classList.add('hidden');
            }
        } else if (mode === 'cliff') {
            wallSubStrip?.classList.add('hidden');
            btnDualGrid?.classList.add('hidden');
            btnOverlay?.classList.add('hidden');
            btnCliff6x5?.classList.remove('hidden');
            btnCliffTemplate?.classList.remove('hidden');
            btnWall?.classList.add('hidden');
            btnWp4x4?.classList.add('hidden');
            btnWp6x5?.classList.add('hidden');
            btnWpTemplate?.classList.add('hidden');
        } else {
            // 'ground' mode
            wallSubStrip?.classList.add('hidden');
            btnDualGrid?.classList.remove('hidden');
            btnOverlay?.classList.remove('hidden');
            btnCliff6x5?.classList.add('hidden');
            btnCliffTemplate?.classList.add('hidden');
            btnWall?.classList.add('hidden');
            btnWp4x4?.classList.add('hidden');
            btnWp6x5?.classList.add('hidden');
            btnWpTemplate?.classList.add('hidden');
        }
    }

    /** Switches Terrain Wizard mode between 'ground' (2D dual-grid), 'cliff' (2.5D 6x5 diorama set), and 'wall' (16-tile cardinal 9x3 set) */
    function setTerrainWizardMode(mode) {
        state.terrainWizardMode = mode;
        state.terrainPresetPlacementActive = false;
        state.terrainPresetHoverCol = -1;
        state.terrainPresetHoverRow = -1;

        const tabGround = document.getElementById('tab-terrain-ground');
        const tabCliff = document.getElementById('tab-terrain-cliff');
        const tabWall = document.getElementById('tab-terrain-wall');
        const lblMat1 = document.getElementById('lbl-mat1-title');
        const lblMat2 = document.getElementById('lbl-mat2-title');

        const cardBase = document.getElementById('material-card-base');
        const cardOverlay = document.getElementById('material-card-overlay');
        const controlsEl = document.getElementById('cliff-preview-height-controls');
        const groundPreviewControls = document.getElementById('terrain-preview-mode-controls');
        const saveNextBtn = document.getElementById('btn-terrain-save-next');
        const previewTitle = document.getElementById('terrain-preview-title');
        const nameInput = document.getElementById('terrain-autotile-name');

        const activeTabClass = (bg) => `px-2.5 py-1 rounded-md ${bg} text-white shadow transition-colors flex items-center gap-1.5 whitespace-nowrap`;
        const inactiveTabClass = `px-2.5 py-1 rounded-md text-slate-400 hover:text-white transition-colors flex items-center gap-1.5 whitespace-nowrap`;

        if (mode === 'wall') {
            const isWpSub = state.wallWizardSubMode === 'wallpaper';
            if (tabGround) tabGround.className = inactiveTabClass;
            if (tabCliff) tabCliff.className = inactiveTabClass;
            if (tabWall) tabWall.className = activeTabClass(isWpSub ? 'bg-purple-600' : 'bg-blue-600');

            if (lblMat1) lblMat1.textContent = isWpSub ? "Wallpaper Facade Style" : "Wall / Fence Material";
            if (cardBase) cardBase.classList.remove('hidden');
            if (cardOverlay) cardOverlay.classList.add('hidden');
            if (controlsEl) {
                controlsEl.classList.toggle('hidden', !isWpSub);
                if (isWpSub) {
                    const activePreviewH = Math.max(1, Math.min(6, state.wallpaperPreviewHeight || state.wallpaperBrushHeight || 2));
                    [1, 2, 3, 4, 5, 6].forEach(val => {
                        const btn = document.getElementById(`btn-preview-h${val}`);
                        if (btn) {
                            btn.className = (val === activePreviewH)
                                ? "px-1.5 py-0.5 bg-purple-600 rounded text-white font-bold transition-colors shadow"
                                : "px-1.5 py-0.5 bg-slate-800 hover:bg-slate-700 rounded text-slate-300 font-bold transition-colors";
                        }
                    });
                }
            }
            if (groundPreviewControls) groundPreviewControls.classList.add('hidden');
            if (saveNextBtn) saveNextBtn.classList.add('hidden');
            if (previewTitle) previewTitle.textContent = isWpSub ? "Live 2.5D Room Facade Preview (1x–6x):" : "Live Assembled Wall Room Preview:";
            if (nameInput && !state.editingAutotileId && !wizardActiveMaterial) {
                nameInput.value = isWpSub ? "Custom Wallpaper Facade" : "Custom Wall Autotile";
            }

            state.terrainActiveSlotKey = isWpSub ? 'top_l' : 'post';
        } else if (mode === 'cliff') {
            if (tabGround) tabGround.className = inactiveTabClass;
            if (tabCliff) tabCliff.className = activeTabClass('bg-amber-600');
            if (tabWall) tabWall.className = inactiveTabClass;

            if (lblMat1) lblMat1.textContent = "1. Cliff Top";
            if (lblMat2) lblMat2.textContent = "2. Cliff Wall";

            if (cardBase) cardBase.classList.remove('hidden');
            if (cardOverlay) cardOverlay.classList.remove('hidden');
            if (controlsEl) controlsEl.classList.remove('hidden');
            if (groundPreviewControls) groundPreviewControls.classList.add('hidden');
            if (saveNextBtn) saveNextBtn.classList.add('hidden');
            if (previewTitle) previewTitle.textContent = "Live 2.5D Diorama Cliff Model (6x5):";
            if (nameInput && !state.editingAutotileId && !wizardActiveMaterial) nameInput.value = "Custom Cliffside Set";

            state.terrainActiveSlotKey = 'grid_15';
        } else {
            if (tabGround) tabGround.className = activeTabClass('bg-teal-600');
            if (tabCliff) tabCliff.className = inactiveTabClass;
            if (tabWall) tabWall.className = inactiveTabClass;

            if (lblMat1) lblMat1.textContent = "Material 1 (Base)";
            if (lblMat2) lblMat2.textContent = "Material 2 (Overlay)";

            if (cardBase) cardBase.classList.remove('hidden');
            if (cardOverlay) cardOverlay.classList.remove('hidden');
            if (controlsEl) controlsEl.classList.add('hidden');
            if (groundPreviewControls) groundPreviewControls.classList.remove('hidden');
            if (saveNextBtn) saveNextBtn.classList.remove('hidden');
            if (previewTitle) previewTitle.textContent = "Live Interactive Preview:";
            if (nameInput && !state.editingAutotileId && !wizardActiveMaterial) nameInput.value = "Custom Dual-Grid Terrain";

            state.terrainActiveSlotKey = 'grid_0';
        }

        updateTerrainPresetButtonsUI();
        populateTerrainMaterialSelects();
        renderPartnerTabsStrip();
        renderTerrainMaterialHeaderSwatches();
        renderTerrainSlotButtons();
        renderTerrainTilesetCanvas();
        renderTerrainPreview();
        updateTerrainSlotTooltip();
    }

    /** Renders interactive slot buttons for Terrain Wizard (Ground vs Cliff vs Wall mode) */
    function renderTerrainSlotButtons() {
        const container = document.getElementById('terrain-slots-grid');
        if (!container) return;
        container.innerHTML = '';

        const m1Name = document.getElementById('terrain-mat1-name')?.value.trim() || 'Material 1 (Base)';
        const m2Name = document.getElementById('terrain-mat2-name')?.value.trim() || 'Material 2 (Overlay)';

        const isCliffMode = state.terrainWizardMode === 'cliff';
        const isWallMode = state.terrainWizardMode === 'wall';
        const isWallpaperSub = isWallMode && state.wallWizardSubMode === 'wallpaper';
        const modeKey = isCliffMode ? 'cliff_6x5' : (isWallMode ? (isWallpaperSub ? 'wallpaper' : 'wall_9x3') : 'dualgrid');
        const allSlots = MODE_SLOTS[modeKey] || [];
        const slots = (isCliffMode || isWallMode) ? allSlots : allSlots.filter(s => s.key !== 'grid_0' && s.key !== 'grid_15');
        const tierCountMap = {};
        if (isCliffMode) {
            slots.forEach(s => { if (s.tier) tierCountMap[s.tier] = (tierCountMap[s.tier] || 0) + 1; });
        }

        let currentCategory = '';

        slots.forEach(slot => {
            // Group slots by Category in Wall / Wallpaper Mode
            if (isWallMode && slot.category && slot.category !== currentCategory) {
                currentCategory = slot.category;
                const catHeader = document.createElement('div');
                const catColor = isWallpaperSub ? (slot.requiredCore === false ? 'text-sky-400' : 'text-purple-400') : 'text-blue-400';
                catHeader.className = `col-span-full mt-2 mb-1 pt-1 pb-0.5 border-b border-slate-800 flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider ${catColor}`;
                catHeader.innerHTML = `<span><i class="ph ${isWallpaperSub ? 'ph-paint-roller' : 'ph-walls'} mr-1"></i> ${currentCategory}</span>`;
                container.appendChild(catHeader);
            } else if (isCliffMode && slot.tier && slot.tier !== currentCategory) {
                // Group slots by Elevation Tier in Cliffside Mode
                currentCategory = slot.tier;
                const tierHeader = document.createElement('div');
                tierHeader.className = "col-span-full mt-2 mb-1 pt-1 pb-0.5 border-b border-slate-800 flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider";
                const tCount = tierCountMap[currentCategory] || 0;

                if (currentCategory === 'top') {
                    tierHeader.innerHTML = `<span class="text-amber-400 flex items-center gap-1.5"><i class="ph ph-mountains"></i> 🏔️ Tier 1: Plateau Top & Rim (Rows 0-2)</span><span class="text-slate-500 font-mono">${tCount} slots</span>`;
                } else if (currentCategory === 'mid') {
                    tierHeader.innerHTML = `<span class="text-sky-400 flex items-center gap-1.5"><i class="ph ph-walls"></i> 🧱 Tier 2: Wall Face Vertical Drop (Row 3)</span><span class="text-slate-500 font-mono">${tCount} slots</span>`;
                } else if (currentCategory === 'base') {
                    tierHeader.innerHTML = `<span class="text-emerald-400 flex items-center gap-1.5"><i class="ph ph-plant"></i> 🌿 Tier 3: Base Footing & Contact Shadow (Row 4)</span><span class="text-slate-500 font-mono">${tCount} slots</span>`;
                } else if (currentCategory === 'top_alt') {
                    tierHeader.innerHTML = `<span class="text-purple-400 flex items-center gap-1.5"><i class="ph ph-stairs"></i> 🧗 Tier 4: Alternative Wall-Top Edges (Row 5)</span><span class="text-slate-500 font-mono">${tCount} slots</span>`;
                }
                container.appendChild(tierHeader);
            }

            const vars = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, slot.key);
            const isMapped = vars.length > 0;
            const isActive = slot.key === state.terrainActiveSlotKey;

            const dynamicLabel = isWallMode ? slot.label : getDynamicSlotLabel(slot, m1Name, m2Name, '');

            const isOptionalStudioSlot = Boolean(isWallpaperSub && slot.requiredCore === false);
            const activeBgClass = isWallpaperSub
                ? 'bg-purple-950/90 border-purple-500 text-purple-200 ring-2 ring-purple-500/50 font-bold shadow-lg'
                : (isWallMode
                    ? 'bg-blue-950/90 border-blue-500 text-blue-200 ring-2 ring-blue-500/50 font-bold shadow-lg'
                    : (isCliffMode 
                        ? 'bg-amber-950/90 border-amber-500 text-amber-200 ring-2 ring-amber-500/50 font-bold shadow-lg' 
                        : 'bg-teal-950/90 border-teal-500 text-teal-200 ring-2 ring-teal-500/50 font-bold shadow-lg'));

            const btn = document.createElement('button');
            btn.className = `p-1.5 rounded-lg border text-left flex items-center justify-between transition-all ${
                isActive 
                    ? activeBgClass
                    : isMapped 
                        ? 'bg-slate-900/90 border-emerald-800/60 text-slate-200 hover:bg-slate-850' 
                        : (isOptionalStudioSlot
                            ? 'bg-slate-950/60 border-slate-800 border-dashed text-slate-400 hover:bg-slate-900'
                            : 'bg-slate-950/80 border-amber-800/60 border-dashed text-slate-400 hover:bg-slate-900')
            }`;

            // Slot Completion Status Badge
            const statusBadgeHTML = isMapped 
                ? `<span class="px-1.5 py-0.5 rounded bg-emerald-950/90 border border-emerald-500/60 text-emerald-300 text-[10px] font-bold shrink-0 ml-1.5 flex items-center gap-1">
                     <i class="ph ph-check-circle text-emerald-400"></i> ${vars.length > 1 ? `(${vars[0].tx}, ${vars[0].ty}) +${vars.length - 1}` : `(${vars[0].tx}, ${vars[0].ty})`}
                   </span>`
                : (isOptionalStudioSlot
                    ? `<span class="px-1.5 py-0.5 rounded bg-slate-900/90 border border-slate-700 text-slate-400 text-[10px] font-semibold shrink-0 ml-1.5 flex items-center gap-1">
                         Optional
                       </span>`
                    : `<span class="px-1.5 py-0.5 rounded bg-amber-950/90 border border-amber-500/60 text-amber-300 text-[10px] font-bold shrink-0 ml-1.5 flex items-center gap-1 animate-pulse">
                         <i class="ph ph-warning"></i> Empty
                       </span>`);

            let iconHTML = '';
            if (isCliffMode) {
                const tierClass = slot.tier === 'top' ? 'tier-badge-top' : (slot.tier === 'mid' ? 'tier-badge-mid' : (slot.tier === 'top_alt' ? 'tier-badge-alt' : 'tier-badge-base'));
                const quadBadge = render2x2QuadrantBadgeHTML(slot.quadrants);
                iconHTML = `
                    <div class="flex items-center gap-1 shrink-0">
                        ${quadBadge}
                        <span class="cliff-anatomical-badge ${tierClass} font-mono">${slot.anatomicalBadge || 'Cliff Tile'}</span>
                    </div>
                `;
            } else if (isWallMode) {
                const badgeCls = isWallpaperSub
                    ? 'bg-purple-950/80 border-purple-500/60 text-purple-300'
                    : 'bg-blue-950/80 border-blue-600/60 text-blue-300';
                const iconCls = isWallpaperSub ? 'text-purple-400' : 'text-blue-400';
                iconHTML = `
                    <div class="flex items-center gap-1 shrink-0">
                        <i class="ph ${slot.icon || 'ph-squares-four'} ${iconCls} text-sm"></i>
                        <span class="px-1 py-0.5 rounded ${badgeCls} border text-[9px] font-mono font-bold">${slot.anatomicalBadge || slot.gridCoordStr || ''}</span>
                    </div>
                `;
            } else if (slot.corners && slot.corners.length === 4) {
                const c0 = slot.corners[0] ? 'dualgrid-corner-overlay' : 'dualgrid-corner-base';
                const c1 = slot.corners[1] ? 'dualgrid-corner-overlay' : 'dualgrid-corner-base';
                const c2 = slot.corners[2] ? 'dualgrid-corner-overlay' : 'dualgrid-corner-base';
                const c3 = slot.corners[3] ? 'dualgrid-corner-overlay' : 'dualgrid-corner-base';
                iconHTML = `
                    <div class="dualgrid-badge mr-1.5" title="TL:${slot.corners[0]} TR:${slot.corners[1]} BL:${slot.corners[2]} BR:${slot.corners[3]}">
                        <div class="${c0}"></div>
                        <div class="${c1}"></div>
                        <div class="${c2}"></div>
                        <div class="${c3}"></div>
                    </div>
                `;
            } else {
                iconHTML = `<i class="ph ${slot.icon || 'ph-square'} text-slate-400"></i>`;
            }

            btn.innerHTML = `
                <div class="flex items-center gap-1.5 min-w-0">
                    ${iconHTML}
                    <span class="text-xs truncate ${isMapped ? 'text-slate-200 font-medium' : 'text-slate-400'}">${escapeHtml(dynamicLabel)}</span>
                </div>
                ${statusBadgeHTML}
            `;

            btn.addEventListener('click', () => {
                state.terrainActiveSlotKey = slot.key;
                renderTerrainMaterialHeaderSwatches();
                renderTerrainSlotButtons();
                renderTerrainTilesetCanvas();
                updateTerrainSlotTooltip();
            });

            container.appendChild(btn);
        });

        scrollToActiveSlotButton();
    }

    /** Automatically scrolls #terrain-slots-grid so that the active slot button is in view */
    function scrollToActiveSlotButton() {
        const container = document.getElementById('terrain-slots-grid');
        if (!container) return;

        const isCliffMode = state.terrainWizardMode === 'cliff';
        const isWallMode = state.terrainWizardMode === 'wall';
        const isWallpaperSub = isWallMode && state.wallWizardSubMode === 'wallpaper';
        const modeKey = isCliffMode ? 'cliff_6x5' : (isWallMode ? (isWallpaperSub ? 'wallpaper' : 'wall_9x3') : 'dualgrid');
        const allSlots = MODE_SLOTS[modeKey] || [];
        const slots = (isCliffMode || isWallMode) ? allSlots : allSlots.filter(s => s.key !== 'grid_0' && s.key !== 'grid_15');
        const activeSlotIndex = slots.findIndex(s => s.key === state.terrainActiveSlotKey);

        if (activeSlotIndex >= 0) {
            const buttons = container.querySelectorAll('button');
            if (buttons && buttons[activeSlotIndex]) {
                buttons[activeSlotIndex].scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        } else {
            container.scrollTop = 0;
        }
    }

    /**
     * Renders a split 2x2 sub-quadrant tint & sampled-color corner markers on a Dual-Grid tile
     * so Material 1 (0) vs Material 2 (1) corner assignments are unmistakably clear without washing out art.
     */
    function drawDualGridQuadrantOverlay(ctx, sx, sy, tileSize, corners, mat1Hex, mat2Hex, isSelected) {
        if (!ctx || !Array.isArray(corners) || corners.length !== 4) return;
        const half = Math.floor(tileSize / 2);
        const rem = tileSize - half;
        const tintAlpha = isSelected ? 0.28 : 0.14;
        const quads = [
            { x: sx,        y: sy,        w: half, h: half, val: corners[0], pipX: sx + 1,            pipY: sy + 1 },            // TL
            { x: sx + half, y: sy,        w: rem,  h: half, val: corners[1], pipX: sx + tileSize - 5, pipY: sy + 1 },            // TR
            { x: sx,        y: sy + half, w: half, h: rem,  val: corners[2], pipX: sx + 1,            pipY: sy + tileSize - 5 }, // BL
            { x: sx + half, y: sy + half, w: rem,  h: rem,  val: corners[3], pipX: sx + tileSize - 5, pipY: sy + tileSize - 5 }  // BR
        ];

        for (let i = 0; i < 4; i++) {
            const q = quads[i];
            const cHex = q.val ? mat2Hex : mat1Hex;
            // 1. Sub-quadrant split tint
            ctx.fillStyle = hexToRgba(cHex, tintAlpha);
            ctx.fillRect(q.x, q.y, q.w, q.h);

            // 2. High-contrast sampled-color corner marker (4x4px with 1px dark keyline)
            ctx.fillStyle = 'rgba(2, 6, 23, 0.92)';
            ctx.fillRect(q.pipX - 0.5, q.pipY - 0.5, 5, 5);
            ctx.fillStyle = cHex;
            ctx.fillRect(q.pipX, q.pipY, 4, 4);
        }

        // 3. When selected or hovered, draw subtle 2x2 quadrant split crosshair
        if (isSelected) {
            if (typeof ctx.save === 'function') ctx.save();
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([2, 2]);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(sx + half, sy + 2);
            ctx.lineTo(sx + half, sy + tileSize - 2);
            ctx.moveTo(sx + 2, sy + half);
            ctx.lineTo(sx + tileSize - 2, sy + half);
            ctx.stroke();
            if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
            if (typeof ctx.restore === 'function') ctx.restore();
        }
    }

    /**
     * Computes sibling partner's overlay cluster bounds EXCLUDING shared `grid_0` (Solid Base),
     * preventing shared base tiles like `(1, 1)` from stretching bounding boxes across unrelated rows/columns.
     */
    function computePartnerOverlayClusterBounds(pMap) {
        if (!pMap || typeof pMap !== 'object') return null;
        let minCol = Infinity, minRow = Infinity, maxCol = -Infinity, maxRow = -Infinity;
        let hasMapped = false;

        for (const [slotKey, val] of Object.entries(pMap)) {
            if (slotKey === 'grid_0') continue; // Exclude shared Material 1 base tile!
            const entries = Array.isArray(val) ? val : [val];
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i];
                if (entry && typeof entry.tx === 'number' && typeof entry.ty === 'number') {
                    hasMapped = true;
                    minCol = Math.min(minCol, entry.tx);
                    maxCol = Math.max(maxCol, entry.tx);
                    minRow = Math.min(minRow, entry.ty);
                    maxRow = Math.max(maxRow, entry.ty);
                }
            }
        }
        if (!hasMapped || minCol === Infinity) return null;
        return { minCol, minRow, maxCol, maxRow };
    }

    /** Renders interactive tileset viewer canvas inside Terrain Wizard with rich 2x2 quadrant highlights */
    function renderTerrainTilesetCanvas() {
        const canvas = document.getElementById('terrain-tileset-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const ts = state.tilesets[state.activeTilesetIndex];
        if (!ts || !ts.image) return;

        canvas.width = ts.image.width;
        canvas.height = ts.image.height;
        if (canvas.style) {
            canvas.style.width = `${Math.max(1, Math.round(canvas.width * terrainWizardZoom))}px`;
            canvas.style.height = `${Math.max(1, Math.round(canvas.height * terrainWizardZoom))}px`;
        }
        const zoomLabel = document.getElementById('terrain-zoom-label');
        if (zoomLabel) zoomLabel.textContent = `${Math.round(terrainWizardZoom * 100)}%`;

        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(ts.image, 0, 0);

        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const step = state.TILE_SIZE + spacing;

        // Grid lines
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
        ctx.lineWidth = 1;
        for (let x = margin; x <= canvas.width; x += step) {
            ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, canvas.height); ctx.stroke();
        }
        for (let y = margin; y <= canvas.height; y += step) {
            ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(canvas.width, y); ctx.stroke();
        }

        const m = state.terrainMapping || {};
        const isCliffMode = state.terrainWizardMode === 'cliff';
        const isWallMode = state.terrainWizardMode === 'wall';
        const isWallpaperSub = isWallMode && state.wallWizardSubMode === 'wallpaper';
        const modeKey = isCliffMode ? 'cliff_6x5' : (isWallMode ? (isWallpaperSub ? 'wallpaper' : 'wall_9x3') : 'dualgrid');
        const allSlots = MODE_SLOTS[modeKey] || [];
        const { hex1, hex2 } = resolveCurrentWizardMaterialColors();

        // Sibling Partner Outlines Pass: Clean non-darkening dashed outlines around grid_1..grid_15 clusters ONLY
        if (showSiblingPartnerOutlines && wizardPartnerList && wizardPartnerList.length > 1 && !isCliffMode && !isWallMode) {
            wizardPartnerList.forEach((partner, pIdx) => {
                if (pIdx === wizardActivePartnerIndex) return;
                if (partner.tilesetId && ts && partner.tilesetId !== ts.id) return;

                const bounds = computePartnerOverlayClusterBounds(partner.mapping);
                if (!bounds) return;

                const gBoxX = margin + bounds.minCol * step;
                const gBoxY = margin + bounds.minRow * step;
                const gBoxW = (bounds.maxCol - bounds.minCol + 1) * step - spacing;
                const gBoxH = (bounds.maxRow - bounds.minRow + 1) * step - spacing;
                const pCol = partner.partnerColor || '#38bdf8';

                // Clean colored dashed perimeter ONLY (zero dark grey wash so pixel art stays 100% bright & readable!)
                if (typeof ctx.save === 'function') ctx.save();
                if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 4]);
                ctx.strokeStyle = pCol;
                ctx.lineWidth = 1.75;
                ctx.strokeRect(gBoxX + 1, gBoxY + 1, gBoxW - 2, gBoxH - 2);
                if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
                if (typeof ctx.restore === 'function') ctx.restore();

                // Compact non-overlapping corner tag anchored at top-right of the cluster
                const gBadgeText = `${partner.partnerName}`;
                ctx.font = 'bold 9px sans-serif';
                const gTextW = ctx.measureText(gBadgeText).width;
                const gBadgeW = gTextW + 10;
                const gBadgeH = 13;
                const gBadgeX = Math.max(gBoxX + 2, gBoxX + gBoxW - gBadgeW - 2);
                const gBadgeY = gBoxY + 2;

                ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
                ctx.strokeStyle = pCol;
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.roundRect(gBadgeX, gBadgeY, gBadgeW, gBadgeH, 3);
                ctx.fill();
                ctx.stroke();

                ctx.fillStyle = pCol;
                ctx.fillText(gBadgeText, gBadgeX + 5, gBadgeY + 9.5);
            });
        }

        // Track active tile coordinates for final target bracket overlay rendering
        let activeTileRect = null;
        let activeSlotInfo = null;
        const effectiveFocusSlotKey = previewHoveredSlotKey || state.terrainActiveSlotKey;

        // First pass: Draw all assigned tiles on canvas with 2x2 split quadrant tinting & binary badges
        ctx.font = 'bold 7.5px monospace';
        allSlots.forEach(slot => {
            const vars = window.TileWeaver.stateModule.getSlotVariations(m, slot.key);
            if (!vars || vars.length === 0) return;

            vars.forEach(val => {
                const isSelected = slot.key === effectiveFocusSlotKey;
                const sx = margin + val.tx * step;
                const sy = margin + val.ty * step;

                if (isSelected) {
                    activeTileRect = { sx, sy, tx: val.tx, ty: val.ty };
                    activeSlotInfo = slot;
                } else {
                    if (!isCliffMode && !isWallMode && Array.isArray(slot.corners) && slot.corners.length === 4) {
                        drawDualGridQuadrantOverlay(ctx, sx, sy, state.TILE_SIZE, slot.corners, hex1, hex2, false);
                        const edgeCol = slot.key === 'grid_0' ? hex1 : (slot.key === 'grid_15' ? hex2 : 'rgba(226, 232, 240, 0.7)');
                        ctx.strokeStyle = edgeCol;
                        ctx.lineWidth = 1.25;
                        ctx.strokeRect(sx + 0.5, sy + 0.5, state.TILE_SIZE - 1, state.TILE_SIZE - 1);
                    } else {
                        ctx.fillStyle = isCliffMode ? 'rgba(217, 119, 6, 0.3)' : 'rgba(59, 130, 246, 0.3)';
                        ctx.fillRect(sx, sy, state.TILE_SIZE, state.TILE_SIZE);
                        ctx.strokeStyle = isCliffMode ? '#f59e0b' : '#3b82f6';
                        ctx.lineWidth = 1.75;
                        ctx.strokeRect(sx + 1, sy + 1, state.TILE_SIZE - 2, state.TILE_SIZE - 2);
                    }

                    // Compact bottom-right 4-bit binary badge (leaves top edge transition art unobstructed!)
                    const badgeText = isCliffMode
                        ? (slot.anatomicalBadge || 'Cliff')
                        : (isWallMode ? (slot.anatomicalBadge || slot.key) : formatDualGridBinaryBadge(slot));
                    const textW = ctx.measureText(badgeText).width;
                    const badgeBoxW = Math.min(state.TILE_SIZE - 2, Math.max(19, textW + 4));
                    const bx = sx + state.TILE_SIZE - badgeBoxW - 1;
                    const by = sy + state.TILE_SIZE - 10;

                    ctx.fillStyle = 'rgba(2, 6, 23, 0.85)';
                    ctx.fillRect(bx, by, badgeBoxW, 9);
                    ctx.fillStyle = isCliffMode ? '#fbbf24' : (isWallMode ? '#60a5fa' : '#e2e8f0');
                    ctx.fillText(badgeText, bx + 2, by + 7);
                }
            });
        });

        // Second pass: Draw Active Selected Tile with 2x2 split quadrant overlay, brackets & 4-bit binary callout
        if (activeTileRect && activeSlotInfo) {
            const { sx, sy } = activeTileRect;

            if (!isCliffMode && !isWallMode && Array.isArray(activeSlotInfo.corners) && activeSlotInfo.corners.length === 4) {
                drawDualGridQuadrantOverlay(ctx, sx, sy, state.TILE_SIZE, activeSlotInfo.corners, hex1, hex2, true);
            } else {
                ctx.fillStyle = isCliffMode ? 'rgba(245, 158, 11, 0.4)' : 'rgba(59, 130, 246, 0.4)';
                ctx.fillRect(sx, sy, state.TILE_SIZE, state.TILE_SIZE);
            }

            const primaryStroke = (!isCliffMode && !isWallMode)
                ? (activeSlotInfo.key === 'grid_0' ? hex1 : hex2)
                : (isCliffMode ? '#f59e0b' : '#3b82f6');

            // Inner solid border
            ctx.strokeStyle = primaryStroke;
            ctx.lineWidth = 2.5;
            ctx.strokeRect(sx + 0.5, sy + 0.5, state.TILE_SIZE - 1, state.TILE_SIZE - 1);

            // Outer gold glow ring
            ctx.strokeStyle = isWallMode ? '#60a5fa' : '#fbbf24';
            ctx.lineWidth = 1.5;
            ctx.strokeRect(sx - 2, sy - 2, state.TILE_SIZE + 4, state.TILE_SIZE + 4);

            // 4 Corner Target Brackets
            const bLen = 8;
            const bOffset = 4;
            ctx.strokeStyle = isWallMode ? '#60a5fa' : '#fbbf24';
            ctx.lineWidth = 2.5;

            ctx.beginPath();
            ctx.moveTo(sx - bOffset, sy - bOffset + bLen);
            ctx.lineTo(sx - bOffset, sy - bOffset);
            ctx.lineTo(sx - bOffset + bLen, sy - bOffset);
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(sx + state.TILE_SIZE + bOffset - bLen, sy - bOffset);
            ctx.lineTo(sx + state.TILE_SIZE + bOffset, sy - bOffset);
            ctx.lineTo(sx + state.TILE_SIZE + bOffset, sy - bOffset + bLen);
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(sx - bOffset, sy + state.TILE_SIZE + bOffset - bLen);
            ctx.lineTo(sx - bOffset, sy + state.TILE_SIZE + bOffset);
            ctx.lineTo(sx - bOffset + bLen, sy + state.TILE_SIZE + bOffset);
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(sx + state.TILE_SIZE + bOffset - bLen, sy + state.TILE_SIZE + bOffset);
            ctx.lineTo(sx + state.TILE_SIZE + bOffset, sy + state.TILE_SIZE + bOffset);
            ctx.lineTo(sx + state.TILE_SIZE + bOffset, sy + state.TILE_SIZE + bOffset - bLen);
            ctx.stroke();

            // Floating Header Badge above active tile (clamped inside top canvas edge so it is never cut off at row 0!)
            const activeBadgeText = isCliffMode
                ? `ACTIVE · ${activeSlotInfo.anatomicalBadge || 'Cliff Tile'}`
                : (isWallMode ? `ACTIVE · [${activeSlotInfo.label || activeSlotInfo.key}]` : `ACTIVE · [${formatDualGridBinaryBadge(activeSlotInfo)}]`);
            ctx.font = 'bold 9px sans-serif';
            const textWidth = ctx.measureText(activeBadgeText).width;
            const badgeW = textWidth + 8;
            const badgeH = 14;
            const badgeX = Math.max(2, Math.min(canvas.width - badgeW - 2, sx + (state.TILE_SIZE - badgeW) / 2));
            const badgeY = (sy >= 20) ? (sy - 18) : (sy + state.TILE_SIZE + 6);

            ctx.fillStyle = 'rgba(2, 6, 23, 0.95)';
            ctx.strokeStyle = primaryStroke;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = '#fbbf24';
            ctx.fillText(activeBadgeText, badgeX + 4, badgeY + 10);
        }

        // Third pass: Draw Interactive Preset Placement Target Box (9x3 Wall, 4x4/6x5 Wallpaper, 6x3 Dual-Grid, 15-Tile Overlay, or 6x5 Diorama Cliff)
        if (state.terrainPresetPlacementActive && state.terrainPresetHoverCol >= 0 && state.terrainPresetHoverRow >= 0) {
            const pType = state.presetPlacementType || '';
            const isWp4x4Preset = pType === 'wallpaper4x4';
            const isWp6x5Preset = pType === 'wallpaper6x5';
            const isAnyWpPreset = isWp4x4Preset || isWp6x5Preset;
            const isWallPreset = !isAnyWpPreset && (pType === 'wall9x3' || state.terrainWizardMode === 'wall');
            const isCliffPreset = !isAnyWpPreset && (pType === 'cliff6x5' || (!isWallPreset && state.terrainWizardMode === 'cliff'));
            const numCols = isWp4x4Preset ? 4 : (isWallPreset ? 9 : 6);
            const numRows = isWp4x4Preset ? 4 : (isWp6x5Preset ? 5 : (isWallPreset ? 3 : (isCliffPreset ? 5 : 3)));
            const slotLookup = new Map((MODE_SLOTS.dualgrid || []).map(s => [s.key, s]));

            const hCol = state.terrainPresetHoverCol;
            const hRow = state.terrainPresetHoverRow;
            const boxX = margin + hCol * step;
            const boxY = margin + hRow * step;
            const boxW = numCols * step - spacing;
            const boxH = numRows * step - spacing;

            const activeCliffMatrix = CLIFF_DIORAMA_6X5_MATRIX;

            ctx.font = 'bold 7.5px monospace';
            for (let r = 0; r < numRows; r++) {
                for (let c = 0; c < numCols; c++) {
                    const slotKey = isWp4x4Preset
                        ? (WALLPAPER_4X4_MATRIX && WALLPAPER_4X4_MATRIX[r] ? WALLPAPER_4X4_MATRIX[r][c] : null)
                        : (isWp6x5Preset
                            ? (WALLPAPER_STUDIO_6X5_MATRIX && WALLPAPER_STUDIO_6X5_MATRIX[r] ? WALLPAPER_STUDIO_6X5_MATRIX[r][c] : null)
                            : (isWallPreset
                                ? (WALL_9X3_MATRIX[r] ? WALL_9X3_MATRIX[r][c] : null)
                                : (isCliffPreset ? (activeCliffMatrix && activeCliffMatrix[r] ? activeCliffMatrix[r][c] : null) : DUALGRID_6X3_MATRIX[r][c])));
                    const isOverlayHole = (state.presetPlacementType === 'overlay' && slotKey === 'grid_0' &&
                        (window.TileWeaver.stateModule.getSlotVariations(m, 'grid_0').length > 0 || !tileHasVisiblePixels(ts, hCol + c, hRow + r)));
                    const cellX = boxX + c * step;
                    const cellY = boxY + r * step;
                    if (slotKey && !isOverlayHole) {
                        const dualSlot = (!isAnyWpPreset && !isWallPreset && !isCliffPreset) ? slotLookup.get(slotKey) : null;
                        if (dualSlot && Array.isArray(dualSlot.corners)) {
                            drawDualGridQuadrantOverlay(ctx, cellX, cellY, state.TILE_SIZE, dualSlot.corners, hex1, hex2, false);
                        } else {
                            ctx.fillStyle = isAnyWpPreset
                                ? 'rgba(168, 85, 247, 0.26)'
                                : (isWallPreset ? 'rgba(59, 130, 246, 0.25)' : 'rgba(245, 158, 11, 0.25)');
                            ctx.fillRect(cellX, cellY, state.TILE_SIZE, state.TILE_SIZE);
                        }
                        ctx.strokeStyle = isAnyWpPreset
                            ? 'rgba(216, 180, 254, 0.88)'
                            : (isWallPreset ? 'rgba(96, 165, 250, 0.85)' : (isCliffPreset ? 'rgba(251, 191, 36, 0.85)' : 'rgba(45, 212, 191, 0.85)'));
                        ctx.lineWidth = 1.25;
                        ctx.strokeRect(cellX + 1, cellY + 1, state.TILE_SIZE - 2, state.TILE_SIZE - 2);
                        const labelStr = isAnyWpPreset
                            ? slotKey.replace('single_1x1', '1x1').replace('shadow_', 'sh_').replace('out_', 'o_')
                            : (isWallPreset ? slotKey : (isCliffPreset ? `(${r},${c})` : formatDualGridBinaryBadge(dualSlot || { key: slotKey })));
                        const lw = Math.min(state.TILE_SIZE - 2, Math.max(19, ctx.measureText(labelStr).width + 4));
                        ctx.fillStyle = 'rgba(2, 6, 23, 0.88)';
                        ctx.fillRect(cellX + state.TILE_SIZE - lw - 1, cellY + state.TILE_SIZE - 10, lw, 9);
                        ctx.fillStyle = isAnyWpPreset ? '#e9d5ff' : (isWallPreset ? '#93c5fd' : (isCliffPreset ? '#fbbf24' : '#2dd4bf'));
                        ctx.fillText(labelStr, cellX + state.TILE_SIZE - lw + 1, cellY + state.TILE_SIZE - 3);
                    }
                }
            }

            // Outer Target Frame
            const frameColor = isAnyWpPreset ? '#c084fc' : (isWallPreset ? '#60a5fa' : '#fbbf24');
            ctx.strokeStyle = frameColor;
            ctx.lineWidth = 3;
            ctx.strokeRect(boxX, boxY, boxW, boxH);

            // 4 Corner Target Brackets
            const bLen = 12;
            const bOffset = 4;
            ctx.strokeStyle = frameColor;
            ctx.lineWidth = 3;

            // Top-Left bracket
            ctx.beginPath();
            ctx.moveTo(boxX - bOffset, boxY - bOffset + bLen);
            ctx.lineTo(boxX - bOffset, boxY - bOffset);
            ctx.lineTo(boxX - bOffset + bLen, boxY - bOffset);
            ctx.stroke();

            // Top-Right bracket
            ctx.beginPath();
            ctx.moveTo(boxX + boxW + bOffset - bLen, boxY - bOffset);
            ctx.lineTo(boxX + boxW + bOffset, boxY - bOffset);
            ctx.lineTo(boxX + boxW + bOffset, boxY - bOffset + bLen);
            ctx.stroke();

            // Bottom-Left bracket
            ctx.beginPath();
            ctx.moveTo(boxX - bOffset, boxY + boxH + bOffset - bLen);
            ctx.lineTo(boxX - bOffset, boxY + boxH + bOffset);
            ctx.lineTo(boxX - bOffset + bLen, boxY + boxH + bOffset);
            ctx.stroke();

            // Bottom-Right bracket
            ctx.beginPath();
            ctx.moveTo(boxX + boxW + bOffset - bLen, boxY + boxH + bOffset);
            ctx.lineTo(boxX + boxW + bOffset, boxY + boxH + bOffset);
            ctx.lineTo(boxX + boxW + bOffset, boxY + boxH + bOffset - bLen);
            ctx.stroke();

            // Floating Header Badge above hovered box
            const presetTitle = isWp4x4Preset
                ? '4x4 CORE WALLPAPER (16-SLOT)'
                : (isWp6x5Preset
                    ? '6x5 STUDIO WALLPAPER (30-SLOT)'
                    : (isWallPreset
                        ? '9x3 WALL MATRIX'
                        : (isCliffPreset
                            ? '6x5 STANDING DIORAMA'
                            : (state.isOverlayWizardMode ? '15-TILE OVERLAY' : '6x3 DUAL-GRID'))));
            const badgeLabel = `🎯 CLICK TO MAP ${presetTitle} AT (${hCol}, ${hRow})`;
            ctx.font = 'bold 10px sans-serif';
            const textWidth = ctx.measureText(badgeLabel).width;
            const badgeW = textWidth + 12;
            const badgeH = 18;
            const badgeX = boxX + (boxW - badgeW) / 2;
            const badgeY = boxY - 24;

            ctx.fillStyle = 'rgba(15, 23, 42, 0.95)';
            ctx.strokeStyle = frameColor;
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
            ctx.fill();
            ctx.stroke();

            ctx.fillStyle = isAnyWpPreset ? '#e9d5ff' : (isWallPreset ? '#93c5fd' : '#fbbf24');
            ctx.fillText(badgeLabel, badgeX + 6, badgeY + 13);
        }
    }

    /** Renders live composite preview canvas in Terrain Wizard (Ground 6x3, Cliffside 3D Terrace, or Wall Room Layout) */
    function renderTerrainPreview() {
        const canvas = document.getElementById('terrain-preview-canvas');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const ts = state.tilesets[state.activeTilesetIndex];
        if (!ts || !ts.image) return;

        ctx.imageSmoothingEnabled = false;
        const m = state.terrainMapping || {};
        const drawSlot = (slotKey, destX, destY) => {
            if (!slotKey) return;
            const vars = window.TileWeaver.stateModule.getSlotVariations(m, slotKey);
            if (vars && vars.length > 0) {
                const slot = vars[0];
                const margin = ts.margin || 0;
                const spacing = ts.spacing || 0;
                const srcX = margin + slot.tx * (state.TILE_SIZE + spacing);
                const srcY = margin + slot.ty * (state.TILE_SIZE + spacing);
                ctx.drawImage(ts.image, srcX, srcY, state.TILE_SIZE, state.TILE_SIZE, destX, destY, 32, 32);
            }
        };

        if (state.terrainWizardMode === 'wall' && state.wallWizardSubMode === 'wallpaper') {
            // Live 2.5D Room Facade Preview (`1x..6x` interactive height + 4-wide main wall + 1-wide pillar + floor shadows!)
            const wpH = Math.max(1, Math.min(6, state.wallpaperPreviewHeight || state.wallpaperBrushHeight || 2));
            const previewRows = Math.max(5, wpH + 3);
            const previewHeightPx = previewRows * 32;
            canvas.width = 192; // 6 tiles wide
            canvas.height = previewHeightPx;
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // Warm interior wood floor checkerboard backdrop
            for (let py = 0; py < previewHeightPx; py += 16) {
                for (let px = 0; px < 192; px += 16) {
                    ctx.fillStyle = (((px / 16) + (py / 16)) & 1) ? '#3f2e21' : '#4a3627';
                    ctx.fillRect(px, py, 16, 16);
                }
            }

            // Row 0: Structural wall cap silhouette along cols 0..3 & col 5 (pillar)
            ctx.fillStyle = '#0f172a';
            ctx.fillRect(0, 12, 4 * 32, 20);
            ctx.fillRect(5 * 32, 12, 32, 20);
            ctx.fillStyle = '#475569';
            ctx.fillRect(2, 14, 4 * 32 - 4, 6);
            ctx.fillRect(5 * 32 + 2, 14, 28, 6);

            const drawSlotWithFallback = (prefKey, fallbackKey, dx, dy) => {
                const hasPref = window.TileWeaver.stateModule.getSlotVariations(m, prefKey).length > 0;
                drawSlot(hasPref ? prefKey : fallbackKey, dx, dy);
            };

            // Rows 1..wpH: Main 4-tile room back wall (Col 0 = Inner L, Cols 1..2 = Center, Col 3 = Outer R) + Col 5 = 1-Wide Pillar
            if (wpH === 1) {
                drawSlot('h1_l', 0 * 32, 32);
                drawSlot('h1_c', 1 * 32, 32);
                drawSlot('h1_c', 2 * 32, 32);
                drawSlotWithFallback('out_h1_r', 'h1_r', 3 * 32, 32);
                drawSlotWithFallback('single_1x1', 'h1_c', 5 * 32, 32);
            } else {
                // Crown row (dy = 1)
                drawSlot('top_l', 0 * 32, 32);
                drawSlot('top_c', 1 * 32, 32);
                drawSlotWithFallback('var_top_1', 'top_c', 2 * 32, 32);
                drawSlotWithFallback('out_top_r', 'top_r', 3 * 32, 32);
                drawSlotWithFallback('col_top', 'top_c', 5 * 32, 32);

                // Repeating body rows (dy = 2 .. wpH - 1)
                for (let dy = 2; dy <= wpH - 1; dy++) {
                    const py = dy * 32;
                    drawSlot('mid_l', 0 * 32, py);
                    drawSlot('mid_c', 1 * 32, py);
                    drawSlot((dy === 2 && window.TileWeaver.stateModule.getSlotVariations(m, 'var_mid_1').length > 0) ? 'var_mid_1' : 'mid_c', 2 * 32, py);
                    drawSlotWithFallback('out_mid_r', 'mid_r', 3 * 32, py);
                    drawSlotWithFallback('col_mid', 'mid_c', 5 * 32, py);
                }

                // Wainscot / baseboard row (dy = wpH)
                const botY = wpH * 32;
                drawSlot('bot_l', 0 * 32, botY);
                drawSlot('bot_c', 1 * 32, botY);
                drawSlotWithFallback('var_bot_1', 'bot_c', 2 * 32, botY);
                drawSlotWithFallback('out_bot_r', 'bot_r', 3 * 32, botY);
                drawSlotWithFallback('col_bot', 'bot_c', 5 * 32, botY);
            }

            // Optional 6x5 Studio Floor Contact Shadow row (`wpH + 1`)
            const shY = (wpH + 1) * 32;
            drawSlot('shadow_l', 0 * 32, shY);
            drawSlot('shadow_c', 1 * 32, shY);
            drawSlot('shadow_c', 2 * 32, shY);
            drawSlot('shadow_r', 3 * 32, shY);
            drawSlot('shadow_c', 5 * 32, shY);

        } else if (state.terrainWizardMode === 'wall') {
            // Live Assembled 6x6 Architectural Wall Room & Corridor Preview
            canvas.width = 192;  // 6 tiles wide
            canvas.height = 192; // 6 tiles tall
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // Draw a subtle floor grid backdrop
            ctx.fillStyle = 'rgba(15, 23, 42, 0.6)';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
            ctx.lineWidth = 1;
            for (let i = 0; i <= 192; i += 32) {
                ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, 192); ctx.stroke();
                ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(192, i); ctx.stroke();
            }

            // Top Perimeter & North End Cap
            drawSlot('cornerTL', 0 * 32, 0 * 32);
            drawSlot('pipeH',    1 * 32, 0 * 32);
            drawSlot('tNorth',   2 * 32, 0 * 32);
            drawSlot('pipeH',    3 * 32, 0 * 32);
            drawSlot('cornerTR', 4 * 32, 0 * 32);
            drawSlot('capN',     5 * 32, 0 * 32);

            // Row 1: Vertical Walls & Crossroad
            drawSlot('pipeV',    0 * 32, 1 * 32);
            drawSlot('cross',    2 * 32, 1 * 32);
            drawSlot('pipeH',    3 * 32, 1 * 32);
            drawSlot('pipeV',    4 * 32, 1 * 32);

            // Row 2: T-West & T-East Intersections + Standalone Post
            drawSlot('tWest',    0 * 32, 2 * 32);
            drawSlot('pipeH',    1 * 32, 2 * 32);
            drawSlot('tEast',    2 * 32, 2 * 32);
            drawSlot('pipeV',    4 * 32, 2 * 32);
            drawSlot('post',     5 * 32, 2 * 32);

            // Row 3: Vertical Walls
            drawSlot('pipeV',    0 * 32, 3 * 32);
            drawSlot('pipeV',    2 * 32, 3 * 32);
            drawSlot('pipeV',    4 * 32, 3 * 32);

            // Row 4: Bottom Perimeter & South T-Junction
            drawSlot('cornerBL', 0 * 32, 4 * 32);
            drawSlot('pipeH',    1 * 32, 4 * 32);
            drawSlot('tSouth',   2 * 32, 4 * 32);
            drawSlot('pipeH',    3 * 32, 4 * 32);
            drawSlot('cornerBR', 4 * 32, 4 * 32);

            // Row 5: End Caps (West, South, East)
            drawSlot('capW',     0 * 32, 5 * 32);
            drawSlot('capS',     2 * 32, 5 * 32);
            drawSlot('capE',     4 * 32, 5 * 32);

        } else if (state.terrainWizardMode === 'cliff') {
            const wallH = Math.max(1, Math.min(6, state.cliffPreviewHeight || 2));
            const midRows = Math.max(0, wallH - 1);
            const previewRows = Math.max(6, 4 + midRows); // 6 rows (192px) for 1x..3x, up to 9 rows (288px) for 6x
            const previewHeightPx = previewRows * 32;

            canvas.width = 192; // 6 tiles wide
            canvas.height = previewHeightPx;
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            // Subtle lower-ground checkerboard backdrop so transparent rims & base contact shadows read accurately!
            for (let py = 0; py < previewHeightPx; py += 16) {
                for (let px = 0; px < 192; px += 16) {
                    ctx.fillStyle = (((px / 16) + (py / 16)) & 1) ? '#14532d' : '#166534';
                    ctx.fillRect(px, py, 16, 16);
                }
            }

            // Standing Diorama Island Preview (Cols 0..4 = 5-wide mesa, Col 5 = lowland margin)
            // Row 0: North Back-Rim (`grid_8`, `grid_12` x 3, `grid_4`)
            drawSlot('grid_8', 0, 0);
            for (let c = 1; c < 4; c++) drawSlot('grid_12', c * 32, 0);
            drawSlot('grid_4', 4 * 32, 0);

            // Row 1: Plateau Interior & Side Rims (`grid_10`, `grid_15` x 3, `grid_5`)
            drawSlot('grid_10', 0, 32);
            for (let c = 1; c < 4; c++) drawSlot('grid_15', c * 32, 32);
            drawSlot('grid_5', 4 * 32, 32);

            // Row 2: South Overhang Lip (`grid_2`, `grid_3` x 3, `grid_1`) — includes upper 16px rock wall!
            drawSlot('grid_2', 0, 64);
            for (let c = 1; c < 4; c++) drawSlot('grid_3', c * 32, 64);
            drawSlot('grid_1', 4 * 32, 64);

            // Rows 3 .. 3 + (wallH - 2): Middle Repeating Shaft (`wall_mid_l/c/r`, `wallH - 1` rows!)
            for (let mRow = 0; mRow < midRows; mRow++) {
                const r = 3 + mRow;
                drawSlot('wall_mid_l', 0, r * 32);
                for (let c = 1; c < 4; c++) drawSlot('wall_mid_c', c * 32, r * 32);
                drawSlot('wall_mid_r', 4 * 32, r * 32);
            }

            // Base Footing Row (`wall_base_l/c/r` — lower 16px rock wall + contact shadow!)
            const baseR = 3 + midRows;
            drawSlot('wall_base_l', 0, baseR * 32);
            for (let c = 1; c < 4; c++) drawSlot('wall_base_c', c * 32, baseR * 32);
            drawSlot('wall_base_r', 4 * 32, baseR * 32);
        } else {
            canvas.width = 192; // 6 tiles wide
            canvas.height = 96; // 3 tiles tall
            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const activeMatrix = (terrainPreviewMode === 'scene') ? PREVIEW_ISLAND_SCENE_MATRIX : DUALGRID_6X3_MATRIX;
            const slotLookup = new Map((MODE_SLOTS.dualgrid || []).map(s => [s.key, s]));
            const focusSlotKey = previewHoveredSlotKey || state.terrainActiveSlotKey;
            const { hex1, hex2 } = resolveCurrentWizardMaterialColors();

            for (let r = 0; r < 3; r++) {
                for (let c = 0; c < 6; c++) {
                    const slotKey = activeMatrix[r] ? activeMatrix[r][c] : null;
                    if (slotKey) {
                        const dx = c * 32;
                        const dy = r * 32;
                        if (state.isOverlayWizardMode && slotKey !== 'grid_0' && slotKey !== 'grid_15') {
                            drawSlot('grid_0', dx, dy);
                        }
                        drawSlot(slotKey, dx, dy);

                        if (slotKey === focusSlotKey) {
                            const slotMeta = slotLookup.get(slotKey);
                            if (slotMeta && Array.isArray(slotMeta.corners)) {
                                drawDualGridQuadrantOverlay(ctx, dx, dy, 32, slotMeta.corners, hex1, hex2, true);
                            }
                            ctx.strokeStyle = '#fbbf24';
                            ctx.lineWidth = 2;
                            ctx.strokeRect(dx + 1, dy + 1, 30, 30);
                        }
                    }
                }
            }
        }
    }

    /**
     * Checks whether tile `(col, row)` on `ts.image` contains visible non-transparent pixels (`>= 10%` with `alpha > 16`).
     */
    function tileHasVisiblePixels(ts, col, row) {
        if (!ts || !ts.image) return false;
        const tileSize = Math.max(1, state.TILE_SIZE || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const step = tileSize + spacing;
        const sx = margin + col * step;
        const sy = margin + row * step;
        const imgW = ts.image.naturalWidth || ts.image.width || 0;
        const imgH = ts.image.naturalHeight || ts.image.height || 0;
        if (sx < 0 || sy < 0 || sx + tileSize > imgW || sy + tileSize > imgH) return false;

        try {
            const ctx = getOffscreenColorContext(tileSize);
            if (!ctx || typeof ctx.getImageData !== 'function') return false;
            ctx.clearRect(0, 0, tileSize, tileSize);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(ts.image, sx, sy, tileSize, tileSize, 0, 0, tileSize, tileSize);
            const imgData = ctx.getImageData(0, 0, tileSize, tileSize);
            const data = imgData && imgData.data;
            if (!data || data.length === 0) return false;
            let visibleCount = 0;
            const minRequired = Math.max(1, Math.floor((data.length / 4) * 0.1));
            for (let i = 3; i < data.length; i += 4) {
                if (data[i] > 16) {
                    visibleCount++;
                    if (visibleCount >= minRequired) return true;
                }
            }
            return false;
        } catch (_) {
            return false;
        }
    }

    /** Applies auto 6x3 dual-grid preset mapping at explicit (startCol, startRow) */
    function applyTerrainPresetAt(startCol, startRow) {
        state.terrainMapping = {};
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 6; c++) {
                const slotKey = DUALGRID_6X3_MATRIX[r][c];
                if (slotKey) {
                    state.terrainMapping[slotKey] = [{ tx: startCol + c, ty: startRow + r, weight: 100 }];
                }
            }
        }
        if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
            wizardPartnerList[wizardActivePartnerIndex].mapping = cloneMapping(state.terrainMapping);
        }
    }

    /**
     * Applies 15-tile transparent overlay preset at `(startCol, startRow)` while preserving any
     * already-selected Material 1 Base (`grid_0`) tile and skipping transparent `(1, 1)` holes.
     * @returns {'preserved'|'auto'|'needs_base'} Resolution status for `grid_0`
     */
    function applyOverlay15PresetAt(startCol, startRow) {
        const existingBaseVars = window.TileWeaver.stateModule.getSlotVariations(state.terrainMapping, 'grid_0');
        const preservedBase = (existingBaseVars && existingBaseVars.length > 0)
            ? cloneMapping({ grid_0: existingBaseVars }).grid_0
            : null;
        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;

        const nextMapping = {};
        let baseStatus = 'needs_base';

        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 6; c++) {
                const slotKey = DUALGRID_6X3_MATRIX[r] ? DUALGRID_6X3_MATRIX[r][c] : null;
                if (!slotKey) continue;
                if (slotKey === 'grid_0') {
                    if (preservedBase) {
                        nextMapping.grid_0 = preservedBase;
                        baseStatus = 'preserved';
                    } else if (tileHasVisiblePixels(ts, startCol + c, startRow + r)) {
                        nextMapping.grid_0 = [{ tx: startCol + c, ty: startRow + r, rate: 100, weight: 100, locked: false, isBase: true }];
                        baseStatus = 'auto';
                    }
                    continue;
                }
                nextMapping[slotKey] = [{ tx: startCol + c, ty: startRow + r, rate: 100, weight: 100, locked: false, isBase: slotKey === 'grid_15' }];
            }
        }

        state.terrainMapping = nextMapping;
        state.isOverlayWizardMode = true;
        if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
            wizardPartnerList[wizardActivePartnerIndex].isOverlayMode = true;
            wizardPartnerList[wizardActivePartnerIndex].mapping = cloneMapping(state.terrainMapping);
        }
        if (baseStatus === 'needs_base') {
            state.terrainActiveSlotKey = 'grid_0';
        }
        return baseStatus;
    }

    /**
     * Applies auto 6x5 (30-cell) Standing Diorama Cliff Sheet preset at `(startCol, startRow)`
     * using `CLIFF_DIORAMA_6X5_MATRIX`.
     */
    function applyCliff6x5PresetAt(startCol, startRow) {
        state.terrainMapping = {};
        const mat = CLIFF_DIORAMA_6X5_MATRIX;
        if (!mat) return;
        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
        const optionalKeys = new Set(['var_top_1', 'var_lip_1', 'var_wall_1', 'var_base_1', 'wall_base_c_alt']);

        for (let r = 0; r < 5; r++) {
            for (let c = 0; c < 6; c++) {
                const slotKey = mat[r] ? mat[r][c] : null;
                if (!slotKey) continue;
                // Skip optional variation cells if they are left blank/transparent on the artist's sheet!
                if (optionalKeys.has(slotKey) && ts && ts.image && !tileHasVisiblePixels(ts, startCol + c, startRow + r)) {
                    continue;
                }
                state.terrainMapping[slotKey] = [{
                    tx: startCol + c,
                    ty: startRow + r,
                    rate: 100,
                    weight: 100,
                    locked: false,
                    isBase: true
                }];
            }
        }
    }

    /** Applies auto 9x3 wall preset mapping at explicit (startCol, startRow) */
    function applyWall9x3PresetAt(startCol, startRow) {
        state.terrainMapping = {};
        for (let r = 0; r < 3; r++) {
            for (let c = 0; c < 9; c++) {
                const slotKey = WALL_9X3_MATRIX[r] ? WALL_9X3_MATRIX[r][c] : null;
                if (slotKey) {
                    state.terrainMapping[slotKey] = [{ tx: startCol + c, ty: startRow + r, weight: 100 }];
                }
            }
        }
    }

    /** Applies standalone 16-slot `4x4` Core Wallpaper preset at `(startCol, startRow)` */
    function applyWallpaper4x4PresetAt(startCol, startRow) {
        state.terrainMapping = {};
        const mat = WALLPAPER_4X4_MATRIX;
        if (!mat) return;
        for (let r = 0; r < 4; r++) {
            for (let c = 0; c < 4; c++) {
                const slotKey = mat[r] ? mat[r][c] : null;
                if (!slotKey) continue;
                state.terrainMapping[slotKey] = [{
                    tx: startCol + c,
                    ty: startRow + r,
                    rate: 100,
                    weight: 100,
                    locked: false,
                    isBase: true
                }];
            }
        }
    }

    /** Applies extended 30-slot `6x5` Studio Wallpaper preset at `(startCol, startRow)`, skipping blank optional Studio cells */
    function applyWallpaper6x5PresetAt(startCol, startRow) {
        state.terrainMapping = {};
        const mat = WALLPAPER_STUDIO_6X5_MATRIX;
        if (!mat) return;
        const ts = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;
        const metaMap = (window.TileWeaver.constants && window.TileWeaver.constants.WALLPAPER_SLOT_METADATA) || {};

        for (let r = 0; r < 5; r++) {
            for (let c = 0; c < 6; c++) {
                const slotKey = mat[r] ? mat[r][c] : null;
                if (!slotKey) continue;
                const isOpt = Boolean(metaMap[slotKey] && metaMap[slotKey].isOptionalStudio);
                if (isOpt && ts && ts.image && !tileHasVisiblePixels(ts, startCol + c, startRow + r)) {
                    continue;
                }
                state.terrainMapping[slotKey] = [{
                    tx: startCol + c,
                    ty: startRow + r,
                    rate: 100,
                    weight: 100,
                    locked: false,
                    isBase: true
                }];
            }
        }
    }

    /** Applies auto 6x3 dual-grid preset mapping for Terrain Wizard (Artist Layout) */
    function applyTerrainPreset() {
        let startCol = state.selectedStamp ? state.selectedStamp.col : 0;
        let startRow = state.selectedStamp ? state.selectedStamp.row : 0;
        applyTerrainPresetAt(startCol, startRow);

        state.isOverlayWizardMode = false;
        if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
            wizardPartnerList[wizardActivePartnerIndex].isOverlayMode = false;
        }
        renderTerrainMaterialHeaderSwatches();
        syncActivePartnerWorkingState();
        renderPartnerTabsStrip();
        renderTerrainSlotButtons();
        renderTerrainTilesetCanvas();
        renderTerrainPreview();
        showMessage("Applied Auto 6x3 Dual-Grid preset (Artist Layout)!", "success");
    }

    /** Applies 15-tile transparent overlay preset for Option B (46-Tile Overlay System) */
    function applyTerrainOverlayPreset() {
        let startCol = state.selectedStamp ? state.selectedStamp.col : 0;
        let startRow = state.selectedStamp ? state.selectedStamp.row : 0;
        const baseStatus = applyOverlay15PresetAt(startCol, startRow);

        state.isOverlayWizardMode = true;
        if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
            wizardPartnerList[wizardActivePartnerIndex].isOverlayMode = true;
        }
        renderTerrainMaterialHeaderSwatches();
        syncActivePartnerWorkingState();
        renderPartnerTabsStrip();
        renderTerrainSlotButtons();
        renderTerrainTilesetCanvas();
        renderTerrainPreview();
        updateTerrainSlotTooltip();
        if (baseStatus === 'needs_base') {
            const m1Label = document.getElementById('terrain-mat1-name')?.value.trim() || 'Material 1 (Base)';
            showMessage(`Applied 15-Tile Overlay Preset! Now click your solid '${m1Label}' base tile on the tileset.`, "info");
        } else {
            showMessage("Applied 15-Tile Transparent Overlay Preset (Option B 46-Tile System)!", "success");
        }
    }

    /** Toggles interactive preset placement mode (overlay, dualgrid, cliff6x5, or wall9x3) */
    function toggleTerrainPresetPlacement(presetType = 'dualgrid') {
        if (state.terrainPresetPlacementActive && state.presetPlacementType === presetType) {
            state.terrainPresetPlacementActive = false;
            state.terrainPresetHoverCol = -1;
            state.terrainPresetHoverRow = -1;
            showMessage("Preset placement cancelled.", "info");
        } else {
            state.terrainPresetPlacementActive = true;
            state.presetPlacementType = presetType;
            state.isOverlayWizardMode = (presetType === 'overlay');
            if (wizardPartnerList && wizardPartnerList[wizardActivePartnerIndex]) {
                wizardPartnerList[wizardActivePartnerIndex].isOverlayMode = state.isOverlayWizardMode;
            }

            let labelName = '6x3 Dual-Grid';
            if (presetType === 'overlay') {
                labelName = '15-Tile Overlay';
            } else if (presetType === 'cliff6x5') {
                labelName = '6x5 Standing Diorama Cliff';
            } else if (presetType === 'wallpaper4x4') {
                labelName = '4x4 Core Wallpaper';
            } else if (presetType === 'wallpaper6x5') {
                labelName = '6x5 Studio Wallpaper';
            } else if (presetType === 'wall9x3' || presetType === 'wall') {
                labelName = '9x3 Wall Matrix';
            }

            showMessage(`Interactive ${labelName} Preset Placement Active: Hover and CLICK on your tileset!`, "info");
        }

        updateTerrainPresetButtonsUI();
        renderTerrainTilesetCanvas();
    }

    /** Saves dual-material terrain autotile definition to `state.autotiles` */
    function saveTerrainAutotile(options = {}) {
        const keepOpenForNext = !!(options && options.keepOpenForNext);
        const nameInput = document.getElementById('terrain-autotile-name');
        const name = nameInput ? nameInput.value.trim() : 'Custom Terrain Autotile';
        const ts = state.tilesets[state.activeTilesetIndex];

        const mat1 = document.getElementById('terrain-mat1-name')?.value.trim() || (wizardActiveMaterial ? wizardActiveMaterial.name : 'Material 1');
        const mat2 = document.getElementById('terrain-mat2-name')?.value.trim() || 'Material 2';
        const priorityInput = document.getElementById('terrain-mat2-priority');
        const mat2PriorityVal = parseInt(priorityInput?.value, 10) || 1;
        const priorityExplicitlyEdited = !!(priorityInput && priorityInput.dataset && priorityInput.dataset.userEdited === 'true');

        const isCliffMode = state.terrainWizardMode === 'cliff';
        const isWallMode = state.terrainWizardMode === 'wall';
        const isWallpaperSub = isWallMode && state.wallWizardSubMode === 'wallpaper';
        const autotileMode = isWallMode
            ? (isWallpaperSub ? 'wallpaper' : '16tile')
            : (isCliffMode ? 'cliff_6x5' : (state.isOverlayWizardMode ? 'overlay_dualgrid' : 'dualgrid'));

        // Capture pre-existing material names & priorities BEFORE syncMaterialsFromAutotiles so existing materials never silently jump priority!
        const preExistingPriorityByName = new Map();
        (state.materials || []).forEach(m => {
            if (m && m.name) {
                preExistingPriorityByName.set(m.name.toLowerCase(), m.priority);
            }
        });
        const { hex1: sampledMat1Color, hex2: sampledMat2Color } = resolveCurrentWizardMaterialColors();

        // HISTORY INVARIANT: Record snapshot BEFORE mutating state.autotiles or state.materials
        if (window.TileWeaver.history && window.TileWeaver.history.pushHistoryState) {
            window.TileWeaver.history.pushHistoryState();
        }

        // Apply any staged partner removals now that user confirmed Save
        if (Array.isArray(stagedPrunedAutotileIds) && stagedPrunedAutotileIds.length > 0 && Array.isArray(state.autotiles)) {
            state.autotiles = state.autotiles.filter(a => a && !stagedPrunedAutotileIds.includes(a.id));
            stagedPrunedAutotileIds = [];
        }

        // If multi-partner mode is active (ground dual-grid mode)
        if (wizardPartnerList && wizardPartnerList.length > 0 && !isCliffMode && !isWallMode) {
            // 1. Commit active partner in-memory state
            const curr = wizardPartnerList[wizardActivePartnerIndex];
            if (curr) {
                curr.mapping = cloneMapping(state.terrainMapping || {});
                curr.partnerName = mat2;
                curr.priority = mat2PriorityVal;
                curr.partnerColor = sampledMat2Color || curr.partnerColor;
                curr.isOverlayMode = !!state.isOverlayWizardMode;
                curr.tilesetId = ts ? ts.id : (curr.tilesetId || '');
                if (name && nameInput?.dataset?.userEdited === 'true') {
                    curr.customAutotileName = name;
                }
            }

            // 2. Persist all partners across wizardPartnerList
            wizardPartnerList.forEach((partner, pIdx) => {
                let existingAT = partner.autotileId ? state.autotiles.find(a => a.id === partner.autotileId) : null;
                const autoId = existingAT ? existingAT.id : (window.TileWeaver.stateModule ? window.TileWeaver.stateModule.generateUniqueAutotileId() : ('at_' + (state.autotileCounter++)));

                const targetAutotile = existingAT || { id: autoId };
                const partnerOverlay = partner.isOverlayMode !== undefined ? !!partner.isOverlayMode : !!state.isOverlayWizardMode;
                const partnerTs = (state.tilesets || []).find(t => t && t.id === (partner.tilesetId || ts?.id)) || ts;
                const pVars15 = window.TileWeaver.stateModule.getSlotVariations(partner.mapping || {}, 'grid_15');
                const pSampledHex = (pVars15.length > 0 && partnerTs)
                    ? extractTileColorAt(partnerTs, pVars15[0].tx, pVars15[0].ty, partner.partnerColor)
                    : partner.partnerColor;

                const parsedPartnerPrio = parseInt(partner.priority, 10);
                targetAutotile.name = partner.customAutotileName || `${mat1} ↔ ${partner.partnerName}`;
                targetAutotile.mode = partnerOverlay ? 'overlay_dualgrid' : 'dualgrid';
                targetAutotile.isOverlayMode = partnerOverlay;
                targetAutotile.isCliff = false;
                targetAutotile.isWall = false;
                targetAutotile.tilesetId = partner.tilesetId || (ts ? ts.id : '');
                targetAutotile.mapping = { ...partner.mapping };
                targetAutotile.mat1Name = mat1;
                targetAutotile.mat2Name = partner.partnerName;
                targetAutotile.mat1Color = sampledMat1Color;
                targetAutotile.mat2Color = (pIdx === wizardActivePartnerIndex && manualMat2Color) ? manualMat2Color : (pSampledHex || partner.partnerColor);
                targetAutotile.mat2Priority = Number.isFinite(parsedPartnerPrio) ? parsedPartnerPrio : (pIdx + 1);
                targetAutotile.mat3Name = null;

                // Variations preservation
                const existingVars1 = getExistingMaterialVariations(mat1);
                if (existingVars1 && existingVars1.length > 1 && (!targetAutotile.mapping['grid_0'] || targetAutotile.mapping['grid_0'].length <= 1)) {
                    targetAutotile.mapping['grid_0'] = existingVars1;
                }
                const existingVars2 = getExistingMaterialVariations(partner.partnerName);
                if (existingVars2 && existingVars2.length > 1 && (!targetAutotile.mapping['grid_15'] || targetAutotile.mapping['grid_15'].length <= 1)) {
                    targetAutotile.mapping['grid_15'] = existingVars2;
                }

                if (!existingAT) {
                    state.autotiles.push(targetAutotile);
                }
                partner.autotileId = targetAutotile.id;
                state.activeAutotileId = targetAutotile.id;
            });

            // Propagate variations across materials sharing the same tileset
            const allPartnerNames = wizardPartnerList.map(p => p.partnerName);
            [mat1, ...allPartnerNames].forEach(pName => {
                if (!pName) return;
                const nameLower = pName.toLowerCase();
                const sourceAT = (state.autotiles || []).find(a =>
                    (a.mode === 'dualgrid' || a.mode === 'overlay_dualgrid') && (
                        (a.mat1Name && a.mat1Name.toLowerCase() === nameLower) ||
                        (a.mat2Name && a.mat2Name.toLowerCase() === nameLower)
                    )
                );
                const vars = getExistingMaterialVariations(pName);
                if (vars && vars.length > 0 && sourceAT) {
                    state.autotiles.forEach(at => {
                        if (at.mode !== 'dualgrid' && at.mode !== 'overlay_dualgrid') return;
                        if (sourceAT.tilesetId && at.tilesetId && at.tilesetId !== sourceAT.tilesetId) return;
                        const isM1 = at.mat1Name && at.mat1Name.toLowerCase() === nameLower;
                        const isM2 = at.mat2Name && at.mat2Name.toLowerCase() === nameLower;
                        if (isM1 || isM2) {
                            if (!at.mapping) at.mapping = {};
                            const sKey = isM1 ? 'grid_0' : 'grid_15';
                            at.mapping[sKey] = vars.length === 1 ? vars[0] : vars;
                        }
                    });
                }
            });

            state.structureRevision = (state.structureRevision || 0) + 1;
            window.TileWeaver.tilesetManager.renderAutotileSelect();
            let baseMatObj = null;
            if (window.TileWeaver.terrainSwatches) {
                window.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
                baseMatObj = (state.materials || []).find(m => m && m.name && m.name.toLowerCase() === mat1.toLowerCase());
                if (baseMatObj && (manualMat1Color || (!preExistingPriorityByName.has(mat1.toLowerCase()) && sampledMat1Color))) {
                    baseMatObj.color = sampledMat1Color;
                }
                wizardPartnerList.forEach((partner, pIdx) => {
                    if (!partner || !partner.partnerName) return;
                    const pKeyLower = partner.partnerName.toLowerCase();
                    const overMatObj = (state.materials || []).find(m => m && m.name && m.name.toLowerCase() === pKeyLower);
                    if (!overMatObj) return;
                    const wasPreExisting = preExistingPriorityByName.has(pKeyLower);
                    if (wasPreExisting) {
                        // Preserve existing material priority unless user explicitly edited #terrain-mat2-priority on the active tab!
                        if (pIdx === wizardActivePartnerIndex && priorityExplicitlyEdited) {
                            overMatObj.priority = mat2PriorityVal;
                        } else {
                            overMatObj.priority = preExistingPriorityByName.get(pKeyLower);
                        }
                        if (pIdx === wizardActivePartnerIndex && manualMat2Color) {
                            overMatObj.color = manualMat2Color;
                        }
                    } else {
                        if (baseMatObj && overMatObj.id !== baseMatObj.id && overMatObj.priority <= baseMatObj.priority) {
                            overMatObj.priority = (baseMatObj.priority || 0) + pIdx + 1;
                        }
                        const savedAT = state.autotiles.find(a => a && a.id === partner.autotileId);
                        if (savedAT && savedAT.mat2Color) {
                            overMatObj.color = savedAT.mat2Color;
                        }
                    }
                });
                window.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
                if (!keepOpenForNext) {
                    window.TileWeaver.terrainSwatches.setSidebarTab('swatches');
                    if (wizardActiveMaterial) {
                        window.TileWeaver.terrainSwatches.selectMaterialSwatch(wizardActiveMaterial.id);
                    } else {
                        const activePartnerName = (wizardPartnerList[wizardActivePartnerIndex] && wizardPartnerList[wizardActivePartnerIndex].partnerName) || mat2;
                        const targetSwatch = (state.materials || []).find(m => m && m.name && m.name.toLowerCase() === String(activePartnerName || '').toLowerCase()) ||
                                             baseMatObj ||
                                             (state.materials || [])[0];
                        if (targetSwatch && typeof window.TileWeaver.terrainSwatches.selectMaterialSwatch === 'function') {
                            window.TileWeaver.terrainSwatches.selectMaterialSwatch(targetSwatch.id);
                        }
                    }
                }
            }

            if (window.TileWeaver.rendering) {
                if (typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') {
                    window.TileWeaver.rendering.markAllChunksDirty();
                }
                if (window.TileWeaver.rendering.drawMap) {
                    window.TileWeaver.rendering.drawMap();
                }
            }

            const countSaved = wizardPartnerList.length;
            if (keepOpenForNext) {
                // Keep wizard open, promote Material 1 to active editing context (so all saved + next partners show in the Partner Strip!),
                // and immediately append a fresh unmapped partner tab!
                const wasOverlay = !!state.isOverlayWizardMode;
                if (baseMatObj) {
                    openTerrainWizardForMaterial(baseMatObj.id);
                    addNewWizardPartnerTransition();
                    if (wasOverlay) {
                        state.terrainPresetPlacementActive = true;
                        state.presetPlacementType = 'overlay';
                        state.isOverlayWizardMode = true;
                        if (wizardPartnerList[wizardActivePartnerIndex]) {
                            wizardPartnerList[wizardActivePartnerIndex].isOverlayMode = true;
                        }
                        updateTerrainPresetButtonsUI();
                        renderTerrainTilesetCanvas();
                    }
                    const input2 = document.getElementById('terrain-mat2-name');
                    if (input2) {
                        input2.focus();
                        if (typeof input2.select === 'function') input2.select();
                    }
                }
                showMessage(`Saved '${mat1} ↔ ${mat2}'! Ready to map the next transition.`, "success");
                return;
            }

            closeTerrainWizard();
            showMessage(`Updated ${countSaved} transition autotiles for '${mat1}'!`, "success");
            return;
        }

        // Single Autotile Mode (Cliffside / Wall Sets)
        const isEditing = !!state.editingAutotileId;
        let existingAT = null;
        if (isEditing) {
            existingAT = state.autotiles.find(a => a.id === state.editingAutotileId);
        }

        const autoId = existingAT ? existingAT.id : (window.TileWeaver.stateModule ? window.TileWeaver.stateModule.generateUniqueAutotileId() : ('at_' + (state.autotileCounter++)));
        const numSuffix = autoId.replace('at_', '');
        const targetAutotile = existingAT || {
            id: autoId
        };

        targetAutotile.name = name || (isWallpaperSub ? `Wallpaper Facade ${numSuffix}` : (isWallMode ? `Wall Set ${numSuffix}` : (isCliffMode ? `Cliffside Set ${numSuffix}` : `Terrain ${numSuffix}`)));
        targetAutotile.mode = autotileMode;
        targetAutotile.isOverlayMode = !isWallMode && !!state.isOverlayWizardMode;
        targetAutotile.isCliff = isCliffMode;
        targetAutotile.isWall = isWallMode && !isWallpaperSub;
        targetAutotile.isWallpaper = isWallpaperSub;
        targetAutotile.tilesetId = ts ? ts.id : '';
        targetAutotile.mapping = { ...state.terrainMapping };
        targetAutotile.mat1Name = mat1;
        targetAutotile.mat2Name = isWallMode ? null : mat2;
        targetAutotile.mat3Name = null;

        if (!existingAT) {
            state.autotiles.push(targetAutotile);
        }
        if (isWallpaperSub && window.TileWeaver.wallpaperFacade && typeof window.TileWeaver.wallpaperFacade.stampWallpaperAutotileProperties === 'function') {
            window.TileWeaver.wallpaperFacade.stampWallpaperAutotileProperties(targetAutotile, ts);
        } else if (isCliffMode && window.TileWeaver.cliffElevation) {
            if (typeof window.TileWeaver.cliffElevation.getStyleIdxForAutotile === 'function') {
                window.TileWeaver.cliffElevation.getStyleIdxForAutotile(targetAutotile.id);
            }
            if (typeof window.TileWeaver.cliffElevation.stampCliffAutotileProperties === 'function') {
                window.TileWeaver.cliffElevation.stampCliffAutotileProperties(targetAutotile, ts);
            }
        }
        state.activeAutotileId = targetAutotile.id;
        state.structureRevision = (state.structureRevision || 0) + 1;

        window.TileWeaver.tilesetManager.renderAutotileSelect();
        if (window.TileWeaver.terrainSwatches) {
            window.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
            
            const targetMatName = isWallMode ? (targetAutotile.mat1Name || targetAutotile.name) : (isCliffMode ? mat1 : mat2);
            const targetMatObj = (isWallpaperSub
                ? (state.materials || []).find(m => m && m.isWallpaper && Array.isArray(m.autotileIds) && m.autotileIds.includes(targetAutotile.id))
                : (isCliffMode
                    ? (state.materials || []).find(m => m && m.isCliff && Array.isArray(m.autotileIds) && m.autotileIds.includes(targetAutotile.id))
                    : null)) ||
                (state.materials || []).find(m => m.name.toLowerCase() === targetMatName.toLowerCase()) ||
                (state.materials || [])[0];
            if (targetMatObj && !isCliffMode && !isWallMode) {
                targetMatObj.priority = mat2PriorityVal;
            }

            window.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
            window.TileWeaver.terrainSwatches.setSidebarTab('swatches');
            if (targetMatObj) {
                window.TileWeaver.terrainSwatches.selectMaterialSwatch(targetMatObj.id);
            }
        }

        if (isWallpaperSub && window.TileWeaver.wallpaperFacade) {
            const wpModSave = window.TileWeaver.wallpaperFacade;
            if (typeof wpModSave.invalidateWallpaperIndex === 'function') {
                wpModSave.invalidateWallpaperIndex(null, true);
            }
            state.wallpapersRevision = (state.wallpapersRevision || 0) + 1;
            if (Array.isArray(state.mapLayers) && typeof wpModSave.refreshLayerWallpaperCells === 'function') {
                state.mapLayers.forEach((lyr, lIdx) => {
                    if (!lyr || lyr.type === 'objectgroup') return;
                    const usesWp = (Array.isArray(lyr.wallpapers) && lyr.wallpapers.some(w => w && w.autotileId === targetAutotile.id)) ||
                                   (Array.isArray(lyr.wallPortals) && lyr.wallPortals.length > 0);
                    if (usesWp) {
                        wpModSave.refreshLayerWallpaperCells(lyr, lIdx);
                    }
                });
            }
        }

        if (window.TileWeaver.rendering) {
            if (typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') {
                window.TileWeaver.rendering.markAllChunksDirty();
            }
            if (window.TileWeaver.rendering.drawMap) {
                window.TileWeaver.rendering.drawMap();
            }
        }

        closeTerrainWizard();
        if (isEditing) {
            showMessage(`Updated '${targetAutotile.name}'!`, "success");
        } else if (isWallpaperSub) {
            window.TileWeaver.tools.selectTool('wallpaper');
            showMessage(`Wallpaper Facade '${targetAutotile.name}' saved! Selected Wallpaper Tool [W].`, "success");
        } else if (isWallMode) {
            window.TileWeaver.tools.selectTool('autotile');
            showMessage(`Wall Autotile '${targetAutotile.name}' saved! Selected Autotile Tool [A].`, "success");
        } else if (autotileMode === 'cliff_6x5') {
            window.TileWeaver.tools.selectTool('cliff');
            showMessage(`6x5 Diorama Cliff '${targetAutotile.name}' saved! Selected Cliff Sculpt [C] (Hold Alt to Lower).`, "success");
        } else {
            window.TileWeaver.tools.selectTool('terrain');
            showMessage(`Cliffside Autotile '${targetAutotile.name}' saved!`, "success");
        }
    }

    // Expose wizard module on window.TileWeaver namespace
    window.TileWeaver.autotileWizard = {
        initAutotileWizardUI,
        openAutotileWizard,
        closeWizard,
        setWizardMode,
        applyWizardPreset,
        saveWizardAutotile,
        openTerrainWizard,
        openTerrainWizardForMaterial,
        openTerrainWizardForAutotile,
        closeTerrainWizard,
        renderPartnerTabsStrip,
        switchWizardPartnerTransition,
        addNewWizardPartnerTransition,
        pruneWizardPartnerTransition,
        applyTerrainPreset,
        applyTerrainOverlayPreset,
        applyOverlay15PresetAt,
        applyCliff6x5PresetAt,
        saveTerrainAutotile,
        applyWall9x3PresetAt,
        applyWallpaper4x4PresetAt,
        applyWallpaper6x5PresetAt,
        setWallWizardSubMode,
        setTerrainWizardMode,
        updateTerrainPresetButtonsUI,
        toggleTerrainPresetPlacement,
        formatDualGridBinaryBadge,
        drawDualGridQuadrantOverlay,
        computePartnerOverlayClusterBounds,
        setTerrainWizardZoom,
        fitTerrainWizardTileset,
        refreshWizardTilesetMetrics,
        PREVIEW_ISLAND_SCENE_MATRIX
    };
})();

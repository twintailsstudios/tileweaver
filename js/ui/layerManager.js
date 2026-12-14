/**
 * @fileoverview layerManager.js - TileWeaver Layer Hierarchy Stack UI Manager
 * @subsystem Layer Hierarchy & Matrix Management
 * @frameBudget 0.05ms UI event dispatch / 16.6ms 60 FPS RAF throttled repaints
 * @coordinateSpace ScreenPX -> CanvasDPR -> ViewportPanZoom -> GridTileXY
 * @stateInvariants state.mapLayers.length >= 1, 0 <= state.activeLayerIndex < state.mapLayers.length
 * @historyTracked Pre-mutation snapshots recorded via history.pushHistoryState()
 * @exportCompatibility Native JSON v3.3 / Tiled TMJ 1.10+
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const { state, createNewLayerObject } = root.TileWeaver.stateModule;
    const historyApi = root.TileWeaver.history || {};
    const pushHistoryState = (...args) => {
        if (root.TileWeaver.history && typeof root.TileWeaver.history.pushHistoryState === 'function') {
            return root.TileWeaver.history.pushHistoryState(...args);
        }
    };
    const captureSnapshot = () => {
        if (root.TileWeaver.history && typeof root.TileWeaver.history.captureStateSnapshot === 'function') {
            return root.TileWeaver.history.captureStateSnapshot();
        }
        return null;
    };
    const drawMap = () => {
        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
            root.TileWeaver.rendering.drawMap();
        }
    };
    const escapeHtml = (val) => {
        if (root.TileWeaver.dom && typeof root.TileWeaver.dom.escapeHtml === 'function') {
            return root.TileWeaver.dom.escapeHtml(val);
        }
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    };

    // RAF throttle handle for fluid 60 FPS opacity slider dragging
    let opacityRafId = null;

    // Tracking for HTML5 drag-and-drop layer reordering
    let draggedLayerIndex = null;

    /**
     * Reorders a layer from one stack index to another, keeping active selection intact
     * and pushing an atomic pre-mutation history snapshot.
     */
    function reorderLayer(fromIndex, toIndex) {
        if (!Array.isArray(state.mapLayers) || state.mapLayers.length <= 1) return false;
        if (typeof fromIndex !== 'number' || typeof toIndex !== 'number') return false;
        if (fromIndex < 0 || fromIndex >= state.mapLayers.length || toIndex < 0 || toIndex >= state.mapLayers.length) return false;
        if (fromIndex === toIndex) return false;

        // Pre-mutation history snapshot
        pushHistoryState();

        const activeLayer = state.mapLayers[state.activeLayerIndex];
        const [moved] = state.mapLayers.splice(fromIndex, 1);
        state.mapLayers.splice(toIndex, 0, moved);

        if (activeLayer) {
            const newActiveIndex = state.mapLayers.indexOf(activeLayer);
            if (newActiveIndex >= 0) {
                state.activeLayerIndex = newActiveIndex;
            }
        }
        state.structureRevision = (state.structureRevision || 0) + 1;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        renderLayerUI();
        drawMap();
        return true;
    }

    /**
     * Deep-clones a layer data object to guarantee complete memory isolation.
     */
    function cloneLayerObject(sourceLayer) {
        if (!sourceLayer) return null;

        const newLayerId = 'layer_' + (state.layerIdCounter++);
        const cloned = {
            id: newLayerId,
            name: `${sourceLayer.name || 'Layer'} (Copy)`,
            type: sourceLayer.type || 'tilelayer',
            visible: sourceLayer.visible !== false,
            locked: Boolean(sourceLayer.locked),
            opacity: typeof sourceLayer.opacity === 'number' ? Math.max(0, Math.min(1, sourceLayer.opacity)) : 1.0,
            isDualGrid: Boolean(sourceLayer.isDualGrid),
            mode: sourceLayer.mode,
            draworder: sourceLayer.draworder || 'topdown',
            data: [],
            terrainVertices: [],
            elevationVertices: [],
            cliffTransitions: [],
            wallpapers: [],
            wallPortals: [],
            objects: []
        };

        if (cloned.type === 'tilelayer') {
            if (Array.isArray(sourceLayer.data)) {
                cloned.data = sourceLayer.data.map(row =>
                    Array.isArray(row) ? row.map(cell => (cell ? {
                        ...cell,
                        overlays: Array.isArray(cell.overlays) ? cell.overlays.map(ov => ({ ...ov })) : undefined
                    } : null)) : []
                );
            }
            if (Array.isArray(sourceLayer.terrainVertices)) {
                cloned.terrainVertices = sourceLayer.terrainVertices.map(row =>
                    Array.isArray(row) ? [...row] : []
                );
            }
            if (Array.isArray(sourceLayer.elevationVertices)) {
                cloned.elevationVertices = sourceLayer.elevationVertices.map(row =>
                    Array.isArray(row) ? [...row] : []
                );
            }
            if (Array.isArray(sourceLayer.cliffTransitions)) {
                cloned.cliffTransitions = sourceLayer.cliffTransitions.map(tr => (tr ? { ...tr } : null)).filter(Boolean);
            }
            if (Array.isArray(sourceLayer.wallpapers)) {
                cloned.wallpapers = window.TileWeaver.wallpaperFacade && typeof window.TileWeaver.wallpaperFacade.cloneWallpapers === 'function'
                    ? window.TileWeaver.wallpaperFacade.cloneWallpapers(sourceLayer.wallpapers)
                    : sourceLayer.wallpapers.map(wp => (wp ? { ...wp } : null)).filter(Boolean);
            }
            if (Array.isArray(sourceLayer.wallPortals)) {
                cloned.wallPortals = window.TileWeaver.wallPortals && typeof window.TileWeaver.wallPortals.cloneWallPortals === 'function'
                    ? window.TileWeaver.wallPortals.cloneWallPortals(sourceLayer.wallPortals)
                    : sourceLayer.wallPortals.map(pt => (pt ? { ...pt } : null)).filter(Boolean);
            }
        } else if (cloned.type === 'objectgroup') {
            if (Array.isArray(sourceLayer.objects)) {
                cloned.objects = sourceLayer.objects.map(obj => {
                    const nextObjId = typeof state.nextobjectid === 'number' ? state.nextobjectid++ : ('obj_' + (state.layerIdCounter++));
                    return {
                        ...JSON.parse(JSON.stringify(obj)),
                        id: nextObjId
                    };
                });
            }
        }

        return cloned;
    }

    /**
     * Synchronizes global overlay checkbox states in the DOM with reactive state properties.
     */
    function syncOverlayCheckboxes() {
        const toggleGrid = document.getElementById('toggle-grid');
        if (toggleGrid) toggleGrid.checked = Boolean(state.showGrid);

        const togglePass = document.getElementById('toggle-passability');
        if (togglePass) togglePass.checked = Boolean(state.showPassability);

        const toggleReg = document.getElementById('toggle-regions');
        if (toggleReg) toggleReg.checked = Boolean(state.showRegions);

        const toggleDim = document.getElementById('toggle-dim-inactive');
        if (toggleDim) toggleDim.checked = Boolean(state.dimInactiveLayers);

        const toggleHighGrass = document.getElementById('toggle-high-grass');
        if (toggleHighGrass) toggleHighGrass.checked = Boolean(state.showHighGrass);
    }

    /**
     * Programmatically renames a layer at a given index with length clamping and pre-mutation history tracking.
     */
    function renameLayer(layerIndex, newName) {
        if (!Array.isArray(state.mapLayers) || layerIndex < 0 || layerIndex >= state.mapLayers.length) return false;
        const layer = state.mapLayers[layerIndex];
        if (!layer) return false;

        const trimmed = (typeof newName === 'string' ? newName.trim() : '');
        if (!trimmed) return false;

        const sanitized = trimmed.substring(0, 60);
        if (sanitized !== layer.name) {
            pushHistoryState();
            layer.name = sanitized;
            renderLayerUI();
            return true;
        }
        return false;
    }

    /**
     * Initiates inline renaming UI within a given layer DOM element or by layer index.
     */
    function startRename(layerIndex, itemElement) {
        if (!Array.isArray(state.mapLayers) || layerIndex < 0 || layerIndex >= state.mapLayers.length) return;
        const layer = state.mapLayers[layerIndex];
        if (!layer) return;

        let item = itemElement;
        if (!item) {
            const listEl = document.getElementById('layers-list');
            if (listEl) {
                const items = listEl.querySelectorAll ? listEl.querySelectorAll('.layer-item') : [];
                const domIndex = state.mapLayers.length - 1 - layerIndex;
                item = items[domIndex];
            }
        }
        if (!item) return;

        const nameLabel = item.querySelector('.layer-name-label');
        if (!nameLabel) return;

        const currentName = layer.name;
        const input = document.createElement('input');
        input.type = 'text';
        input.value = currentName;
        input.maxLength = 60;
        input.className = 'w-full bg-slate-950 border border-blue-500 rounded px-1.5 py-0.5 text-xs text-slate-100 font-bold focus:outline-none focus:ring-1 focus:ring-blue-400';

        ['click', 'dblclick', 'mousedown', 'mouseup', 'keydown', 'keyup'].forEach(eventType => {
            input.addEventListener(eventType, (e) => e.stopPropagation());
        });

        let committed = false;
        const commitRename = () => {
            if (committed) return;
            committed = true;
            const newName = input.value.trim();
            if (newName && newName !== currentName) {
                pushHistoryState();
                layer.name = newName.substring(0, 60);
            }
            renderLayerUI();
        };

        const cancelRename = () => {
            if (committed) return;
            committed = true;
            renderLayerUI();
        };

        input.addEventListener('keydown', (evt) => {
            if (evt.key === 'Enter') {
                evt.preventDefault();
                commitRename();
            } else if (evt.key === 'Escape') {
                evt.preventDefault();
                cancelRename();
            }
        });
        input.addEventListener('blur', commitRename);

        nameLabel.replaceWith(input);
        input.focus();
        input.select();
    }

    /**
     * Re-renders the layer hierarchy list in the sidebar DOM.
     * Uses a spacious 2-row card layout so full layer names remain readable even at 320px sidebar width.
     */
    function renderLayerUI() {
        const listEl = document.getElementById('layers-list');
        if (!listEl) return;
        const savedScrollTop = listEl.scrollTop || 0;
        listEl.innerHTML = '';

        if (!Array.isArray(state.mapLayers) || state.mapLayers.length === 0) {
            return;
        }

        if (typeof state.activeLayerIndex !== 'number' || state.activeLayerIndex < 0) {
            state.activeLayerIndex = 0;
        } else if (state.activeLayerIndex >= state.mapLayers.length) {
            state.activeLayerIndex = state.mapLayers.length - 1;
        }

        syncOverlayCheckboxes();

        for (let i = state.mapLayers.length - 1; i >= 0; i--) {
            const layer = state.mapLayers[i];
            const isSelected = (i === state.activeLayerIndex);

            const item = document.createElement('div');
            item.className = `layer-item flex flex-col p-2 rounded-lg bg-slate-900/90 border text-xs gap-1.5 cursor-pointer transition-all shadow-sm ${isSelected ? 'active border-blue-500/80 border-l-4 border-l-blue-500 bg-slate-850' : 'border-slate-700/70 hover:border-slate-600 hover:bg-slate-850'}`;
            item.setAttribute('draggable', 'true');
            item.setAttribute('data-layer-index', String(i));

            const isObjectGroup = (layer.type === 'objectgroup');
            const badgeClass = isObjectGroup ? 'bg-amber-500/20 text-amber-300 border-amber-500/40' : 'bg-blue-500/20 text-blue-300 border-blue-500/40';
            const badgeText = isObjectGroup ? 'Obj' : 'Tile';
            const objCountText = isObjectGroup ? ` (${layer.objects ? layer.objects.length : 0})` : '';
            const safeLayerName = escapeHtml(layer.name);
            const opacityPct = Math.round((layer.opacity !== undefined ? layer.opacity : 1.0) * 100);

            item.innerHTML = `
                <div class="flex items-center justify-between gap-1.5 min-w-0">
                    <div class="flex items-center gap-1.5 min-w-0 flex-1">
                        <div class="layer-drag-handle p-0.5 text-slate-400 hover:text-slate-200 cursor-grab active:cursor-grabbing shrink-0" title="Drag to reorder layer">
                            <i class="ph ph-dots-six-vertical text-sm"></i>
                        </div>
                        <button type="button" class="btn-vis w-6 h-6 flex items-center justify-center hover:bg-slate-700 rounded text-slate-300 hover:text-white transition-colors shrink-0" title="Toggle Visibility">
                            <i class="ph ${layer.visible ? 'ph-eye text-blue-400 text-sm' : 'ph-eye-slash text-slate-500 text-sm'}"></i>
                        </button>
                        <span class="px-1.5 py-0.5 text-[10px] font-mono font-bold rounded border shrink-0 ${badgeClass}">${badgeText}</span>
                        <span class="layer-name-label font-bold truncate text-slate-100 text-xs hover:underline cursor-text flex-1 min-w-0" title="Double-click or click pencil to rename: ${safeLayerName}">${safeLayerName}${objCountText}</span>
                    </div>
                    <button type="button" class="btn-lock w-6 h-6 flex items-center justify-center hover:bg-slate-700 rounded text-slate-400 hover:text-slate-200 transition-colors shrink-0" title="Toggle Layer Lock">
                        <i class="ph ${layer.locked ? 'ph-lock-key text-amber-400 text-sm' : 'ph-lock-key-open text-slate-500 text-sm'}"></i>
                    </button>
                </div>

                <div class="flex items-center justify-between gap-2 text-[10px] text-slate-300 pl-1">
                    <div class="flex items-center gap-1.5 flex-1 min-w-0">
                        <input type="range" class="layer-opacity-slider flex-1 min-w-[64px] h-1.5 bg-slate-950 rounded-full accent-blue-500 cursor-pointer" min="0" max="100" value="${opacityPct}" title="Layer Opacity">
                        <span class="opacity-val w-8 text-right font-mono text-slate-300 font-semibold shrink-0">${opacityPct}%</span>
                    </div>
                    <div class="flex items-center gap-0.5 shrink-0">
                        <button type="button" class="btn-rename w-6 h-6 flex items-center justify-center hover:bg-slate-700 rounded text-slate-400 hover:text-blue-300 transition-colors" title="Rename Layer">
                            <i class="ph ph-pencil-simple text-xs"></i>
                        </button>
                        <button type="button" class="btn-dup w-6 h-6 flex items-center justify-center hover:bg-slate-700 rounded text-slate-400 hover:text-blue-300 transition-colors" title="Duplicate Layer">
                            <i class="ph ph-copy text-xs"></i>
                        </button>
                        <button type="button" class="btn-up w-6 h-6 flex items-center justify-center hover:bg-slate-700 rounded text-slate-400 hover:text-slate-200 disabled:opacity-30 transition-colors" title="Move Up" ${i === state.mapLayers.length - 1 ? 'disabled' : ''}>
                            <i class="ph ph-caret-up text-xs"></i>
                        </button>
                        <button type="button" class="btn-down w-6 h-6 flex items-center justify-center hover:bg-slate-700 rounded text-slate-400 hover:text-slate-200 disabled:opacity-30 transition-colors" title="Move Down" ${i === 0 ? 'disabled' : ''}>
                            <i class="ph ph-caret-down text-xs"></i>
                        </button>
                        <button type="button" class="btn-del w-6 h-6 flex items-center justify-center hover:bg-red-900/60 text-slate-400 hover:text-red-300 disabled:opacity-30 rounded transition-colors" title="Delete Layer" ${state.mapLayers.length <= 1 ? 'disabled' : ''}>
                            <i class="ph ph-trash text-xs"></i>
                        </button>
                    </div>
                </div>
            `;

            item.addEventListener('dragstart', (e) => {
                if (e.target.closest && (e.target.closest('button') || e.target.closest('input'))) {
                    e.preventDefault();
                    return;
                }

                draggedLayerIndex = i;
                if (e.dataTransfer) {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', String(i));
                }

                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => {
                        if (item.classList) {
                            item.classList.add('opacity-40', 'border-dashed', 'border-blue-400');
                        }
                    });
                }
            });

            item.addEventListener('dragover', (e) => {
                e.preventDefault();
                if (e.dataTransfer) {
                    e.dataTransfer.dropEffect = 'move';
                }
                if (draggedLayerIndex !== null && draggedLayerIndex !== i) {
                    if (item.classList) {
                        item.classList.add('border-blue-400', 'bg-blue-950/40');
                    }
                }
            });

            item.addEventListener('dragleave', () => {
                if (item.classList) {
                    item.classList.remove('border-blue-400', 'bg-blue-950/40');
                }
            });

            item.addEventListener('dragend', () => {
                draggedLayerIndex = null;
                const allItems = listEl.querySelectorAll ? listEl.querySelectorAll('.layer-item') : [];
                allItems.forEach(el => {
                    if (el.classList) {
                        el.classList.remove('opacity-40', 'border-dashed', 'border-blue-400', 'bg-blue-950/40');
                    }
                });
            });

            item.addEventListener('drop', (e) => {
                e.preventDefault();
                if (item.classList) {
                    item.classList.remove('border-blue-400', 'bg-blue-950/40');
                }

                let fromIdx = draggedLayerIndex;
                if (fromIdx === null && e.dataTransfer && typeof e.dataTransfer.getData === 'function') {
                    const data = e.dataTransfer.getData('text/plain');
                    if (data !== '') fromIdx = parseInt(data, 10);
                }

                if (typeof fromIdx === 'number' && !isNaN(fromIdx) && fromIdx !== i) {
                    reorderLayer(fromIdx, i);
                }
                draggedLayerIndex = null;
            });

            item.addEventListener('click', (e) => {
                if (e.target.closest && (e.target.closest('button') || e.target.closest('input'))) return;

                const wasActive = (state.activeLayerIndex === i);
                state.activeLayerIndex = i;
                const activeTs = state.tilesets ? state.tilesets[state.activeTilesetIndex] : null;

                const isCurrentlyObjectTool = (root.TileWeaver.objectInteraction && typeof root.TileWeaver.objectInteraction.isObjectTabTool === 'function')
                    ? root.TileWeaver.objectInteraction.isObjectTabTool(state.currentTool)
                    : ['objectSelect', 'objectPlace', 'shapeRect', 'shapeEllipse', 'shapePoint', 'shapePolyline', 'shapePolygon', 'shapeText'].includes(state.currentTool);

                if (layer.type === 'objectgroup') {
                    // WHY (RT-01): Disarm any lingering Collection card so switching layers never resurrects a stale ghost,
                    // and preserve the user's active Object tool (`Select`, `Rect`, etc.) if already on the Object tab!
                    if (root.TileWeaver.tilesetManager && typeof root.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                        root.TileWeaver.tilesetManager.disarmCollectionSelection({ skipInspector: true, skipRedraw: true });
                    }
                    if (!isCurrentlyObjectTool && root.TileWeaver.tools && root.TileWeaver.tools.selectTool) {
                        root.TileWeaver.tools.selectTool('objectPlace');
                    }
                } else if (layer.type === 'tilelayer') {
                    if (activeTs && activeTs.isCollection) {
                        if (root.TileWeaver.tilesetManager && typeof root.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                            root.TileWeaver.tilesetManager.disarmCollectionSelection({ skipInspector: true, skipRedraw: true });
                        }
                        const normalTsIdx = state.tilesets.findIndex(t => !t.isCollection);
                        if (normalTsIdx >= 0) state.activeTilesetIndex = normalTsIdx;
                        if (root.TileWeaver.tilesetManager && root.TileWeaver.tilesetManager.renderTilesetSelect) {
                            root.TileWeaver.tilesetManager.renderTilesetSelect();
                        }
                    }
                    if (isCurrentlyObjectTool) {
                        if (root.TileWeaver.tools && root.TileWeaver.tools.selectTool) {
                            root.TileWeaver.tools.selectTool('paint');
                        }
                    }
                }

                if (root.TileWeaver.tools && root.TileWeaver.tools.updateToolTabStates) {
                    root.TileWeaver.tools.updateToolTabStates();
                }

                if (!wasActive) {
                    const allItems = listEl.querySelectorAll ? listEl.querySelectorAll('.layer-item') : [];
                    allItems.forEach(el => {
                        if (el.classList) {
                            el.classList.remove('active', 'border-blue-500/80', 'border-l-4', 'border-l-blue-500', 'bg-slate-850');
                            el.classList.add('border-slate-700/70');
                        }
                    });
                    if (item.classList) {
                        item.classList.add('active', 'border-blue-500/80', 'border-l-4', 'border-l-blue-500', 'bg-slate-850');
                        item.classList.remove('border-slate-700/70');
                    }
                }
                drawMap();
            });

            const nameLabel = item.querySelector('.layer-name-label');
            if (nameLabel) {
                nameLabel.addEventListener('dblclick', (e) => {
                    e.stopPropagation();
                    startRename(i, item);
                });
            }

            const btnRename = item.querySelector('.btn-rename');
            if (btnRename) {
                btnRename.addEventListener('click', (e) => {
                    e.stopPropagation();
                    startRename(i, item);
                });
            }

            // Opacity slider: capture pre-drag snapshot BEFORE first opacity change!
            const slider = item.querySelector('.layer-opacity-slider');
            const valLabel = item.querySelector('.opacity-val');

            if (slider && valLabel) {
                let pendingOpacitySnapshot = null;
                let initialOpacity = layer.opacity !== undefined ? layer.opacity : 1.0;

                slider.addEventListener('input', (e) => {
                    if (!pendingOpacitySnapshot) {
                        initialOpacity = layer.opacity !== undefined ? layer.opacity : 1.0;
                        pendingOpacitySnapshot = captureSnapshot();
                    }
                    const val = parseInt(e.target.value, 10);
                    layer.opacity = Math.max(0, Math.min(100, isNaN(val) ? 100 : val)) / 100;
                    valLabel.textContent = `${Math.round(layer.opacity * 100)}%`;

                    if (typeof requestAnimationFrame === 'function') {
                        if (!opacityRafId) {
                            opacityRafId = requestAnimationFrame(() => {
                                opacityRafId = null;
                                drawMap();
                            });
                        }
                    } else {
                        drawMap();
                    }
                });

                slider.addEventListener('change', (e) => {
                    if (opacityRafId && typeof cancelAnimationFrame === 'function') {
                        cancelAnimationFrame(opacityRafId);
                        opacityRafId = null;
                    }
                    if (e && e.target && e.target.value !== undefined) {
                        const val = parseInt(e.target.value, 10);
                        const nextOpacity = Math.max(0, Math.min(100, isNaN(val) ? 100 : val)) / 100;
                        if (!pendingOpacitySnapshot && nextOpacity !== initialOpacity) {
                            pendingOpacitySnapshot = captureSnapshot();
                        }
                        layer.opacity = nextOpacity;
                        valLabel.textContent = `${Math.round(layer.opacity * 100)}%`;
                    }
                    drawMap();
                    if (pendingOpacitySnapshot) {
                        pushHistoryState(pendingOpacitySnapshot);
                        pendingOpacitySnapshot = null;
                    } else {
                        pushHistoryState();
                    }
                    initialOpacity = layer.opacity;
                });
            }

            const btnVis = item.querySelector('.btn-vis');
            if (btnVis) {
                btnVis.addEventListener('click', (e) => {
                    e.stopPropagation();
                    layer.visible = !layer.visible;
                    state.highGrassRevision = (state.highGrassRevision || 0) + 1;
                    renderLayerUI();
                    drawMap();
                });
            }

            const btnLock = item.querySelector('.btn-lock');
            if (btnLock) {
                btnLock.addEventListener('click', (e) => {
                    e.stopPropagation();
                    layer.locked = !layer.locked;
                    renderLayerUI();
                });
            }

            const btnDup = item.querySelector('.btn-dup');
            if (btnDup) {
                btnDup.addEventListener('click', (e) => {
                    e.stopPropagation();
                    pushHistoryState();
                    const cloned = cloneLayerObject(layer);
                    state.mapLayers.splice(i + 1, 0, cloned);
                    state.activeLayerIndex = i + 1;
                    state.structureRevision = (state.structureRevision || 0) + 1;
                    state.highGrassRevision = (state.highGrassRevision || 0) + 1;
                    renderLayerUI();
                    drawMap();
                });
            }

            const btnUp = item.querySelector('.btn-up');
            if (btnUp) {
                btnUp.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (i < state.mapLayers.length - 1) {
                        pushHistoryState();
                        const temp = state.mapLayers[i];
                        state.mapLayers[i] = state.mapLayers[i + 1];
                        state.mapLayers[i + 1] = temp;
                        state.activeLayerIndex = i + 1;
                        state.structureRevision = (state.structureRevision || 0) + 1;
                        state.highGrassRevision = (state.highGrassRevision || 0) + 1;
                        renderLayerUI();
                        drawMap();
                    }
                });
            }

            const btnDown = item.querySelector('.btn-down');
            if (btnDown) {
                btnDown.addEventListener('click', (e) => {
                    e.stopPropagation();
                    if (i > 0) {
                        pushHistoryState();
                        const temp = state.mapLayers[i];
                        state.mapLayers[i] = state.mapLayers[i - 1];
                        state.mapLayers[i - 1] = temp;
                        state.activeLayerIndex = i - 1;
                        state.structureRevision = (state.structureRevision || 0) + 1;
                        state.highGrassRevision = (state.highGrassRevision || 0) + 1;
                        renderLayerUI();
                        drawMap();
                    }
                });
            }

            const btnDel = item.querySelector('.btn-del');
            if (btnDel) {
                btnDel.addEventListener('click', (e) => {
                    e.stopPropagation();
                    deleteLayer(i);
                });
            }

            listEl.appendChild(item);
        }

        if (savedScrollTop > 0) {
            listEl.scrollTop = savedScrollTop;
        }
    }

    /**
     * Registers layer creation button listeners & global overlay view checkbox handlers.
     */
    function initLayerUI() {
        document.getElementById('btn-add-layer')?.addEventListener('click', () => {
            pushHistoryState();
            const newName = `Layer ${state.mapLayers.length + 1}`;
            state.mapLayers.push(createNewLayerObject(newName, 'tilelayer'));
            state.activeLayerIndex = state.mapLayers.length - 1;
            renderLayerUI();
            drawMap();
        });

        document.getElementById('btn-add-object-layer')?.addEventListener('click', () => {
            pushHistoryState();
            const newName = `Objects ${state.mapLayers.length + 1}`;
            state.mapLayers.push(createNewLayerObject(newName, 'objectgroup'));
            state.activeLayerIndex = state.mapLayers.length - 1;
            renderLayerUI();
            drawMap();
        });

        document.getElementById('toggle-grid')?.addEventListener('change', (e) => {
            state.showGrid = Boolean(e.target.checked);
            drawMap();
        });

        document.getElementById('toggle-passability')?.addEventListener('change', (e) => {
            state.showPassability = Boolean(e.target.checked);
            drawMap();
        });

        document.getElementById('toggle-regions')?.addEventListener('change', (e) => {
            state.showRegions = Boolean(e.target.checked);
            drawMap();
        });

        document.getElementById('toggle-dim-inactive')?.addEventListener('change', (e) => {
            state.dimInactiveLayers = Boolean(e.target.checked);
            drawMap();
        });

        document.getElementById('toggle-high-grass')?.addEventListener('change', (e) => {
            state.showHighGrass = Boolean(e.target.checked);
            drawMap();
        });
    }

    /**
     * Deletes a layer by index (preserving at least 1 layer) after capturing a pre-mutation undo snapshot.
     * @param {number} index
     */
    function deleteLayer(index) {
        if (!state.mapLayers || state.mapLayers.length <= 1) return;
        if (index < 0 || index >= state.mapLayers.length) return;

        // Pre-mutation snapshot BEFORE deleting layer!
        pushHistoryState();

        state.mapLayers.splice(index, 1);
        state.structureRevision = (state.structureRevision || 0) + 1;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        if (state.activeLayerIndex === index) {
            state.activeLayerIndex = Math.max(0, index - 1);
        } else if (state.activeLayerIndex > index) {
            state.activeLayerIndex--;
        }

        state.activeLayerIndex = Math.max(0, Math.min(state.mapLayers.length - 1, state.activeLayerIndex));

        const newActiveLayer = state.mapLayers[state.activeLayerIndex];
        if (newActiveLayer) {
            const isObjToolNow = (root.TileWeaver.objectInteraction && typeof root.TileWeaver.objectInteraction.isObjectTabTool === 'function')
                ? root.TileWeaver.objectInteraction.isObjectTabTool(state.currentTool)
                : ['objectSelect', 'objectPlace', 'shapeRect', 'shapeEllipse', 'shapePoint', 'shapePolyline', 'shapePolygon', 'shapeText'].includes(state.currentTool);
            if (newActiveLayer.type === 'objectgroup') {
                if (root.TileWeaver.tilesetManager && typeof root.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                    root.TileWeaver.tilesetManager.disarmCollectionSelection({ skipInspector: true, skipRedraw: true });
                }
                if (!isObjToolNow && root.TileWeaver.tools?.selectTool) {
                    root.TileWeaver.tools.selectTool('objectPlace');
                }
            } else if (newActiveLayer.type === 'tilelayer' && isObjToolNow && root.TileWeaver.tools?.selectTool) {
                root.TileWeaver.tools.selectTool('paint');
            }
        }

        renderLayerUI();
        drawMap();
    }

    root.TileWeaver.layerManager = {
        renderLayerUI,
        renderLayerList: renderLayerUI,
        renderLayersList: renderLayerUI,
        initLayerUI,
        cloneLayerObject,
        deleteLayer,
        renameLayer,
        startRename,
        reorderLayer
    };
})();

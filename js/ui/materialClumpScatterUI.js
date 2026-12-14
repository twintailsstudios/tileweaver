/**
 * @fileoverview materialClumpScatterUI.js - Modular Material Foliage Clump Scatter & 1-Click Strip Slicer UI Controller
 * @subsystem Modals, Wizards & Material Studio / Tall Foliage Clump Scatter Studio (`160px+` Sprite Occlusion)
 * @archetype SingleResponsibility-SubPanelController
 * @frameBudget <= 0.15ms on user action (event-driven DOM/canvas refresh; 0.00ms idle frame cost)
 * @coordinateSpace MaterialModalUI -> PureJSON `mat.scatterClumps[]` -> `64x64` Proportional `160px` Horizon Preview
 * @stateInvariants Mutates strictly pure-JSON fields on `mat` (`scatterClumps`, `canopyHeightPx`, `scatterDensity`,
 *                  `edgeTaper`, `bushDepthPx`) via `foliageClumpScatter.js`; zero DOM image references stored on `state`.
 * @historyTracked Coalesced into Material Properties' `modalOpenSnapshot` Undo/Redo transaction on modal close (`RT2-12`).
 * @exportCompatibility Emits pure-JSON `scatterClumps` descriptors compatible with Native v3.3, `.tmj`, & Phaser 3.
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * DEVELOPER GUIDE:
 *  - Mounted inside `#mat-prop-bush-depth-controls` when `Is High Grass / Bush` is checked on a Material Swatch.
 *  - Supports BOTH Dual Asset Sources (`RT2-06`):
 *      1. Horizontal Strip / Grid Sheet (`+ Slice Strip`): slices a single sheet (e.g. `256x112` -> `4 x 64x112` frames)
 *         in 1 click, auto-defaulting frame height to `ts.image.height` on single-row horizontal strips!
 *      2. Collection Tileset (`+ Add Collection`): attaches all (or active) oversized `64x112` PNGs from a Collection.
 *  - Automatically lifts `#mat-prop-bush-depth.max` up to `canopyHeightPx` (`<= 252px`, `RT2-04`) and renders a live
 *    `160px`-proportioned TastyTails silhouette + wading horizon preview inside `#mat-prop-clump-horizon-canvas`.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined'
        ? window
        : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;

    function escapeHtml(val) {
        if (root.TileWeaver.dom && typeof root.TileWeaver.dom.escapeHtml === 'function') {
            return root.TileWeaver.dom.escapeHtml(val);
        }
        return String(val == null ? '' : val)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    let activeMaterialGetter = null;
    let onMaterialScatterChangedCb = null;
    let isClumpHorizonDragging = false;
    let clumpModalFitContext = null;

    function notifyMaterialScatterChanged(mat) {
        const st = getState();
        const fcs = root.TileWeaver.foliageClumpScatter;
        if (fcs && typeof fcs.invalidateClumpFrameCache === 'function') {
            fcs.invalidateClumpFrameCache();
        }
        if (st) {
            st.highGrassRevision = (st.highGrassRevision || 0) + 1;
            st.terrainVerticesRevision = (st.terrainVerticesRevision || 0) + 1;
        }
        if (root.TileWeaver.terrainSwatches && typeof root.TileWeaver.terrainSwatches.syncMaterialAnchorTileAiProperty === 'function' && mat) {
            root.TileWeaver.terrainSwatches.syncMaterialAnchorTileAiProperty(mat);
        }
        if (root.TileWeaver.rendering) {
            if (typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
                root.TileWeaver.rendering.markAllChunksDirty();
            }
            if (typeof root.TileWeaver.rendering.drawMap === 'function') {
                root.TileWeaver.rendering.drawMap();
            }
        }
        if (typeof onMaterialScatterChangedCb === 'function') {
            onMaterialScatterChangedCb(mat);
        }
    }

    /**
     * Auto-infers smart `frameW x frameH` defaults when a user selects a tileset in `#mat-prop-clump-source-ts`:
     * e.g. on a `256x112` horizontal strip, defaults to `64 x 112`!
     */
    function syncFrameDimensionsForSelectedTileset() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
        const st = getState();
        const tsSelect = document.getElementById('mat-prop-clump-source-ts');
        const fwInput = document.getElementById('mat-prop-clump-frame-w');
        const fhInput = document.getElementById('mat-prop-clump-frame-h');
        const btnSlice = document.getElementById('btn-mat-prop-slice-strip');
        const btnColl = document.getElementById('btn-mat-prop-add-collection');
        if (!tsSelect || !st || !Array.isArray(st.tilesets)) return;

        const ts = st.tilesets.find(t => t && t.id === tsSelect.value) || null;
        if (!ts) return;

        if (ts.isCollection) {
            if (btnSlice && btnSlice.classList) btnSlice.classList.add('hidden');
            if (btnColl && btnColl.classList) btnColl.classList.remove('hidden');
            const firstImg = Array.isArray(ts.images) && ts.images[0];
            if (firstImg) {
                if (fwInput) fwInput.value = String(firstImg.width || 64);
                if (fhInput) fhInput.value = String(Math.min(252, firstImg.height || 112));
            }
        } else {
            if (btnSlice && btnSlice.classList) btnSlice.classList.remove('hidden');
            if (btnColl && btnColl.classList) btnColl.classList.add('hidden');
            const imgW = (ts.image && (ts.image.naturalWidth || ts.image.width)) || ts.imagewidth || 64;
            const imgH = (ts.image && (ts.image.naturalHeight || ts.image.height)) || ts.imageheight || 112;
            const suggestW = imgW >= 64 && imgW % 64 === 0 ? 64 : Math.min(imgW, ts.tilewidth || 64);
            const suggestH = imgH <= 252 && imgH > (st.TILE_SIZE || 32) ? imgH : Math.min(252, Math.min(imgH, 112));
            if (fwInput) fwInput.value = String(suggestW);
            if (fhInput) fhInput.value = String(suggestH);
        }
    }

    /**
     * 1-Click `+ Slice Strip` handler: slices the selected Grid/Strip tileset into `frameW x frameH` clumps,
     * attaches them to `mat.scatterClumps`, unlocks `mat.canopyHeightPx`, and sets an ergonomic `~82%` default
     * wading depth (`~92px` on `112px` clumps = `57.5%` of a `160px` TastyTails sprite!) when previously `<= 32px`.
     */
    function handleSliceStripForActiveMaterial() {
        const mat = typeof activeMaterialGetter === 'function' ? activeMaterialGetter() : null;
        const st = getState();
        const fcs = root.TileWeaver.foliageClumpScatter;
        if (!mat || !st || !fcs || typeof document === 'undefined') return 0;

        const tsId = document.getElementById('mat-prop-clump-source-ts')?.value || '';
        const ts = (st.tilesets || []).find(t => t && t.id === tsId);
        if (!ts || ts.isCollection) return 0;

        const fw = Math.max(8, parseInt(document.getElementById('mat-prop-clump-frame-w')?.value, 10) || 64);
        const fh = Math.max(8, Math.min(fcs.MAX_CANOPY_HEIGHT_PX, parseInt(document.getElementById('mat-prop-clump-frame-h')?.value, 10) || 112));
        const sliced = fcs.sliceTilesetIntoStripClumps(ts, fw, fh, 100);
        if (sliced.length === 0) return 0;

        if (!Array.isArray(mat.scatterClumps)) mat.scatterClumps = [];
        let added = 0;
        for (let i = 0; i < sliced.length; i++) {
            const cand = sliced[i];
            const dup = mat.scatterClumps.some(c =>
                c && c.kind === 'strip' && c.tilesetId === cand.tilesetId &&
                c.sx === cand.sx && c.sy === cand.sy && c.sw === cand.sw && c.sh === cand.sh
            );
            if (!dup) {
                mat.scatterClumps.push(cand);
                added++;
            }
        }

        const tileH = st.TILE_SIZE || 32;
        const maxCanopy = fcs.resolveMaterialMaxCanopyPx(mat, st.tilesets, tileH);
        mat.canopyHeightPx = maxCanopy;
        mat.isBush = true;
        if (!mat.scatterDensity) mat.scatterDensity = 'normal';
        if (typeof mat.edgeTaper !== 'boolean') mat.edgeTaper = true;
        if (!mat.bushDepthPx || mat.bushDepthPx <= tileH) {
            mat.bushDepthPx = Math.max(tileH, Math.min(maxCanopy, Math.round(maxCanopy * 0.82)));
        }

        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function' && added > 0) {
            root.TileWeaver.toast.showMessage(`Sliced & attached ${added} tall clump frame(s) (${fw}x${fh}px)!`, 'success');
        }
        notifyMaterialScatterChanged(mat);
        return added;
    }

    /**
     * 1-Click `+ Add Collection` handler: attaches images from the selected Collection Tileset to `mat.scatterClumps`.
     */
    function handleAddCollectionClumpsForActiveMaterial() {
        const mat = typeof activeMaterialGetter === 'function' ? activeMaterialGetter() : null;
        const st = getState();
        const fcs = root.TileWeaver.foliageClumpScatter;
        if (!mat || !st || !fcs || typeof document === 'undefined') return 0;

        const tsId = document.getElementById('mat-prop-clump-source-ts')?.value || '';
        const ts = (st.tilesets || []).find(t => t && t.id === tsId && t.isCollection);
        if (!ts || !Array.isArray(ts.images) || ts.images.length === 0) return 0;

        if (!Array.isArray(mat.scatterClumps)) mat.scatterClumps = [];
        let added = 0;
        for (let i = 0; i < ts.images.length; i++) {
            const im = ts.images[i];
            if (!im) continue;
            const dup = mat.scatterClumps.some(c =>
                c && c.kind === 'collection' && c.tilesetId === ts.id && String(c.imageId) === String(im.id)
            );
            if (!dup) {
                const sanitized = fcs.sanitizeClumpRef({
                    kind: 'collection',
                    tilesetId: ts.id,
                    tilesetName: ts.name,
                    imageId: String(im.id),
                    imageName: im.name,
                    tileId: typeof im.tileId === 'number' ? im.tileId : i,
                    width: im.width || 64,
                    height: Math.min(fcs.MAX_CANOPY_HEIGHT_PX, im.height || 112),
                    weight: 100,
                    anchorOffsetY: im.anchorOffsetY || 0
                });
                if (sanitized) {
                    mat.scatterClumps.push(sanitized);
                    added++;
                }
            }
        }

        const tileH = st.TILE_SIZE || 32;
        const maxCanopy = fcs.resolveMaterialMaxCanopyPx(mat, st.tilesets, tileH);
        mat.canopyHeightPx = maxCanopy;
        mat.isBush = true;
        if (!mat.scatterDensity) mat.scatterDensity = 'normal';
        if (typeof mat.edgeTaper !== 'boolean') mat.edgeTaper = true;
        if (!mat.bushDepthPx || mat.bushDepthPx <= tileH) {
            mat.bushDepthPx = Math.max(tileH, Math.min(maxCanopy, Math.round(maxCanopy * 0.82)));
        }

        if (root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function' && added > 0) {
            root.TileWeaver.toast.showMessage(`Attached ${added} Collection foliage clump(s)!`, 'success');
        }
        notifyMaterialScatterChanged(mat);
        return added;
    }

    function handleClearAllClumps() {
        const mat = typeof activeMaterialGetter === 'function' ? activeMaterialGetter() : null;
        const st = getState();
        if (!mat) return;
        delete mat.scatterClumps;
        delete mat.canopyHeightPx;
        const tileH = (st && st.TILE_SIZE) || 32;
        if (typeof mat.bushDepthPx === 'number' && mat.bushDepthPx > tileH) {
            mat.bushDepthPx = Math.max(1, Math.min(tileH, Math.round(tileH * 0.375)));
        }
        notifyMaterialScatterChanged(mat);
    }

    /**
     * Renders the `64x64` proportional `160px` horizon preview canvas (`#mat-prop-clump-horizon-canvas`)
     * showing the material's primary clump against a `160px`-scaled TastyTails character silhouette (`RT2-13`).
     */
    function renderClumpHorizonMiniPreview(mat) {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
        const canvas = document.getElementById('mat-prop-clump-horizon-canvas');
        if (!canvas || typeof canvas.getContext !== 'function') return;
        const ctx = canvas.getContext('2d');
        if (!ctx || typeof ctx.clearRect !== 'function' || typeof ctx.fillRect !== 'function') return;

        ctx.clearRect(0, 0, 64, 64);
        ctx.imageSmoothingEnabled = false;

        const st = getState();
        const tileH = (st && st.TILE_SIZE) || 32;
        const fcs = root.TileWeaver.foliageClumpScatter;
        const hpw = root.TileWeaver.horizonPreviewWidget;
        const hasClumps = Boolean(fcs && fcs.materialHasScatterClumps(mat));
        const maxCanopy = hasClumps ? fcs.resolveMaterialMaxCanopyPx(mat, st && st.tilesets, tileH) : tileH;
        const refFrameH = hasClumps || maxCanopy > 32 ? Math.max(160, maxCanopy) : tileH;
        const fit = (hpw && typeof hpw.computePreviewImageFit === 'function')
            ? hpw.computePreviewImageFit(refFrameH, refFrameH, false)
            : { drawX: 0, drawY: 0, drawW: 64, drawH: 64, scaleX: 64 / Math.max(1, refFrameH), scaleY: 64 / Math.max(1, refFrameH), srcW: refFrameH, srcH: refFrameH };
        const scale = fit.scaleY;
        const footY = fit.drawY + fit.drawH;
        clumpModalFitContext = { fit, maxDepthPx: maxCanopy };
        if (canvas.style) {
            canvas.style.cursor = 'ns-resize';
        }

        // Subtle dark diorama ground baseline aligned 1:1 with `horizonPreviewWidget` `fit` bottom edge
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 0, 64, 64);
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(2, Math.max(0, footY - 2), 60, 2);

        // Draw primary clump scaled proportionally to the 160px reference frame
        if (hasClumps && typeof ctx.drawImage === 'function') {
            const firstFrame = fcs.resolveClumpDrawableFrame(mat.scatterClumps[0], null, st && st.tilesets);
            if (firstFrame && firstFrame.image) {
                const cw = Math.max(6, Math.round(firstFrame.width * scale));
                const ch = Math.max(6, Math.round(firstFrame.height * scale));
                ctx.drawImage(
                    firstFrame.image,
                    firstFrame.sx,
                    firstFrame.sy,
                    firstFrame.sw,
                    firstFrame.sh,
                    Math.round(32 - cw * 0.5),
                    Math.round(footY - ch),
                    cw,
                    ch
                );
            }
        }

        if (hpw && typeof hpw.renderOverlay === 'function') {
            hpw.renderOverlay(ctx, {
                isBush: true,
                bushDepthPx: Number(mat && mat.bushDepthPx) || Math.round(tileH * 0.375),
                srcW: refFrameH,
                srcH: refFrameH,
                maxDepthPx: maxCanopy,
                referenceDummyHeightPx: hasClumps || maxCanopy > 32 ? 160 : 0,
                skipActiveContext: true,
                stretched: false,
                showDummy: true
            });
        }
    }

    /**
     * Renders the complete Clump Scatter sub-panel inside `#mat-prop-bush-depth-controls`.
     */
    function renderMaterialClumpScatterPanel(mat) {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function' || !mat) return;
        const st = getState();
        const fcs = root.TileWeaver.foliageClumpScatter;

        const tsSelect = document.getElementById('mat-prop-clump-source-ts');
        if (tsSelect && st && Array.isArray(st.tilesets)) {
            const prevVal = tsSelect.value;
            const optionsHtml = st.tilesets.map(t => {
                if (!t) return '';
                const kindTag = t.isCollection
                    ? `Collection (${Array.isArray(t.images) ? t.images.length : 0})`
                    : `${(t.image && t.image.width) || t.imagewidth || '?'}x${(t.image && t.image.height) || t.imageheight || '?'}px`;
                return `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)} [${escapeHtml(kindTag)}]</option>`;
            }).join('');
            tsSelect.innerHTML = optionsHtml || '<option value="">No Tilesets Loaded</option>';

            if (prevVal && st.tilesets.some(t => t && t.id === prevVal)) {
                tsSelect.value = prevVal;
            } else {
                // Prefer a strip/collection tileset with height >= 64 (e.g. `tall_grass_clumps_64x112`) if present!
                const tallTs = st.tilesets.find(t => t && (
                    t.isCollection ||
                    ((t.image && t.image.height > (st.TILE_SIZE || 32) && t.id !== mat.tilesetId)) ||
                    String(t.name || '').toLowerCase().includes('clump')
                ));
                if (tallTs) tsSelect.value = tallTs.id;
                else if (st.tilesets[0]) tsSelect.value = st.tilesets[0].id;
            }
            syncFrameDimensionsForSelectedTileset();
        }

        const densitySelect = document.getElementById('mat-prop-clump-density');
        if (densitySelect) {
            densitySelect.value = mat.scatterDensity || 'normal';
        }
        const taperChk = document.getElementById('mat-prop-clump-edge-taper');
        if (taperChk) {
            taperChk.checked = mat.edgeTaper !== false;
        }

        const countBadge = document.getElementById('mat-prop-clump-count-badge');
        const clumps = Array.isArray(mat.scatterClumps) ? mat.scatterClumps : [];
        const maxCanopy = (fcs && clumps.length > 0)
            ? fcs.resolveMaterialMaxCanopyPx(mat, st && st.tilesets, (st && st.TILE_SIZE) || 32)
            : ((st && st.TILE_SIZE) || 32);
        if (countBadge) {
            countBadge.textContent = clumps.length > 0
                ? `${clumps.length} clump${clumps.length > 1 ? 's' : ''} · max ${maxCanopy}px`
                : 'None (32px turf only)';
        }

        const listEl = document.getElementById('mat-prop-clump-list');
        if (listEl) {
            listEl.innerHTML = '';
            if (clumps.length === 0) {
                listEl.innerHTML = '<div class="text-[10px] text-slate-500 italic py-1">Select a 64x112 strip PNG or Collection above and click + Slice Strip to scatter 160px-scale tall foliage over painted 32x32 turf.</div>';
            } else if (typeof document.createElement === 'function') {
                clumps.forEach((cRef, idx) => {
                    const row = document.createElement('div');
                    row.className = 'flex items-center gap-1.5 bg-slate-950/90 border border-slate-800 rounded px-1.5 py-1 text-[10px]';

                    const thumb = document.createElement('canvas');
                    thumb.width = 24;
                    thumb.height = 32;
                    thumb.className = 'bg-slate-900 rounded border border-slate-800 shrink-0';
                    if (fcs && typeof thumb.getContext === 'function') {
                        const tCtx = thumb.getContext('2d');
                        const frame = fcs.resolveClumpDrawableFrame(cRef, null, st && st.tilesets);
                        if (tCtx && frame && frame.image && typeof tCtx.drawImage === 'function') {
                            tCtx.imageSmoothingEnabled = false;
                            const sc = Math.min(22 / Math.max(1, frame.width), 30 / Math.max(1, frame.height));
                            const dw = Math.max(2, Math.round(frame.width * sc));
                            const dh = Math.max(2, Math.round(frame.height * sc));
                            tCtx.drawImage(frame.image, frame.sx, frame.sy, frame.sw, frame.sh, Math.round((24 - dw) / 2), 31 - dh, dw, dh);
                        }
                    }
                    row.appendChild(thumb);

                    const metaDiv = document.createElement('div');
                    metaDiv.className = 'flex flex-col min-w-0 flex-1';
                    const labelText = cRef.kind === 'collection'
                        ? (cRef.imageName || `Img #${cRef.imageId}`)
                        : `Frame (${cRef.sx},${cRef.sy})`;
                    metaDiv.innerHTML = `<span class="text-emerald-300 font-semibold truncate">${escapeHtml(labelText)} <span class="text-slate-400 font-mono">${cRef.width}×${cRef.height}px</span></span>`;

                    const weightInput = document.createElement('input');
                    weightInput.type = 'range';
                    weightInput.min = '5';
                    weightInput.max = '200';
                    weightInput.value = String(cRef.weight || 100);
                    weightInput.className = 'w-full accent-emerald-500 h-1 bg-slate-800 rounded cursor-pointer mt-0.5';
                    weightInput.title = `Relative Spawn Weight: ${cRef.weight || 100}`;
                    weightInput.addEventListener('change', (e) => {
                        cRef.weight = Math.max(1, Math.min(1000, parseInt(e.target.value, 10) || 100));
                        notifyMaterialScatterChanged(mat);
                    });
                    metaDiv.appendChild(weightInput);
                    row.appendChild(metaDiv);

                    const delBtn = document.createElement('button');
                    delBtn.type = 'button';
                    delBtn.className = 'px-1.5 py-0.5 rounded bg-slate-900 hover:bg-rose-950 text-slate-400 hover:text-rose-300 border border-slate-800 text-[10px] font-bold';
                    delBtn.textContent = '×';
                    delBtn.title = 'Remove clump from material scatter';
                    delBtn.addEventListener('click', () => {
                        if (!Array.isArray(mat.scatterClumps)) return;
                        mat.scatterClumps.splice(idx, 1);
                        const tileH = (st && st.TILE_SIZE) || 32;
                        if (mat.scatterClumps.length === 0) {
                            delete mat.scatterClumps;
                            delete mat.canopyHeightPx;
                            if (typeof mat.bushDepthPx === 'number' && mat.bushDepthPx > tileH) {
                                mat.bushDepthPx = Math.max(1, Math.min(tileH, Math.round(tileH * 0.375)));
                            }
                        } else if (fcs) {
                            const nextMax = fcs.resolveMaterialMaxCanopyPx(mat, st && st.tilesets, tileH);
                            mat.canopyHeightPx = nextMax;
                            if (typeof mat.bushDepthPx === 'number' && mat.bushDepthPx > nextMax) {
                                mat.bushDepthPx = nextMax;
                            }
                        }
                        notifyMaterialScatterChanged(mat);
                    });
                    row.appendChild(delBtn);

                    listEl.appendChild(row);
                });
            }
        }

        renderClumpHorizonMiniPreview(mat);
    }

    /**
     * Binds one-time event listeners to the `mat-prop-clump-*` DOM controls inside Material Properties.
     */
    function initMaterialClumpScatterUI(options = {}) {
        if (typeof options.getActiveMaterial === 'function') {
            activeMaterialGetter = options.getActiveMaterial;
        }
        if (typeof options.onScatterChanged === 'function') {
            onMaterialScatterChangedCb = options.onScatterChanged;
        }
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;

        const tsSelect = document.getElementById('mat-prop-clump-source-ts');
        if (tsSelect && typeof tsSelect.addEventListener === 'function' && !tsSelect._twClumpBound) {
            tsSelect._twClumpBound = true;
            tsSelect.addEventListener('change', syncFrameDimensionsForSelectedTileset);
        }

        const btnSlice = document.getElementById('btn-mat-prop-slice-strip');
        if (btnSlice && typeof btnSlice.addEventListener === 'function' && !btnSlice._twClumpBound) {
            btnSlice._twClumpBound = true;
            btnSlice.addEventListener('click', handleSliceStripForActiveMaterial);
        }

        const btnAddColl = document.getElementById('btn-mat-prop-add-collection');
        if (btnAddColl && typeof btnAddColl.addEventListener === 'function' && !btnAddColl._twClumpBound) {
            btnAddColl._twClumpBound = true;
            btnAddColl.addEventListener('click', handleAddCollectionClumpsForActiveMaterial);
        }

        const btnClear = document.getElementById('btn-mat-prop-clear-clumps');
        if (btnClear && typeof btnClear.addEventListener === 'function' && !btnClear._twClumpBound) {
            btnClear._twClumpBound = true;
            btnClear.addEventListener('click', handleClearAllClumps);
        }

        const densitySel = document.getElementById('mat-prop-clump-density');
        if (densitySel && typeof densitySel.addEventListener === 'function' && !densitySel._twClumpBound) {
            densitySel._twClumpBound = true;
            densitySel.addEventListener('change', (e) => {
                const mat = typeof activeMaterialGetter === 'function' ? activeMaterialGetter() : null;
                if (!mat) return;
                const val = (e && e.target && e.target.value) || 'normal';
                mat.scatterDensity = (val === 'sparse' || val === 'lush') ? val : 'normal';
                notifyMaterialScatterChanged(mat);
            });
        }

        const taperChk = document.getElementById('mat-prop-clump-edge-taper');
        if (taperChk && typeof taperChk.addEventListener === 'function' && !taperChk._twClumpBound) {
            taperChk._twClumpBound = true;
            taperChk.addEventListener('change', (e) => {
                const mat = typeof activeMaterialGetter === 'function' ? activeMaterialGetter() : null;
                if (!mat) return;
                mat.edgeTaper = Boolean(e && e.target ? e.target.checked : taperChk.checked);
                notifyMaterialScatterChanged(mat);
            });
        }

        // Interactive High-DPR-safe Horizon Drag on `#mat-prop-clump-horizon-canvas` (`RT2-13`):
        // Coalesces seamlessly into Material Properties' `modalOpenSnapshot` Undo/Redo transaction!
        const horizonCanvas = document.getElementById('mat-prop-clump-horizon-canvas');
        if (horizonCanvas && typeof horizonCanvas.addEventListener === 'function' && !horizonCanvas._twClumpHorizonBound) {
            horizonCanvas._twClumpHorizonBound = true;

            const applyHorizonDragEvent = (evt) => {
                const mat = typeof activeMaterialGetter === 'function' ? activeMaterialGetter() : null;
                const hpw = root.TileWeaver.horizonPreviewWidget;
                if (!mat || !clumpModalFitContext || !hpw || typeof hpw.canvasYToDepthPx !== 'function') return;

                let localY = 32;
                if (evt && typeof horizonCanvas.getBoundingClientRect === 'function') {
                    const rect = horizonCanvas.getBoundingClientRect();
                    if (rect && rect.height > 0 && typeof evt.clientY === 'number') {
                        localY = Math.max(0, Math.min(64, ((evt.clientY - rect.top) / rect.height) * (horizonCanvas.height || 64)));
                    } else if (typeof evt.offsetY === 'number') {
                        localY = evt.offsetY;
                    }
                } else if (evt && typeof evt.offsetY === 'number') {
                    localY = evt.offsetY;
                }

                const nextDepth = hpw.canvasYToDepthPx(localY, clumpModalFitContext.fit, clumpModalFitContext.maxDepthPx);
                if (mat.bushDepthPx === nextDepth) return;
                mat.isBush = true;
                mat.bushDepthPx = nextDepth;

                const sliderEl = document.getElementById('mat-prop-bush-depth');
                if (sliderEl) sliderEl.value = String(nextDepth);
                const badgeEl = document.getElementById('mat-prop-bush-depth-badge');
                if (badgeEl) badgeEl.textContent = `${nextDepth}px`;

                notifyMaterialScatterChanged(mat);
            };

            horizonCanvas.addEventListener('mousedown', (e) => {
                if (e && e.button !== undefined && e.button !== 0) return;
                const mat = typeof activeMaterialGetter === 'function' ? activeMaterialGetter() : null;
                if (!mat) return;
                if (e && typeof e.preventDefault === 'function') e.preventDefault();
                isClumpHorizonDragging = true;
                applyHorizonDragEvent(e);
            });

            if (typeof root.addEventListener === 'function') {
                const stopDrag = () => { isClumpHorizonDragging = false; };
                root.addEventListener('mousemove', (e) => {
                    if (!isClumpHorizonDragging) return;
                    applyHorizonDragEvent(e);
                });
                root.addEventListener('mouseup', stopDrag);
                root.addEventListener('blur', stopDrag);
            }
        }
    }

    const materialClumpScatterUIApi = {
        initMaterialClumpScatterUI,
        renderMaterialClumpScatterPanel,
        renderClumpHorizonMiniPreview,
        handleSliceStripForActiveMaterial,
        handleAddCollectionClumpsForActiveMaterial,
        handleClearAllClumps
    };

    root.TileWeaver.materialClumpScatterUI = materialClumpScatterUIApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = materialClumpScatterUIApi;
    }
})();

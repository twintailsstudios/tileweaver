/**
 * @fileoverview TileWeaver - Shared DOM Sanitizers, Non-Blocking Dialogs & Project Profile Utilities
 * @subsystem Core State & Bootstrapper / Security & Profile Helpers
 * @frameBudget <= 0.01ms per UI update
 * -------------------------------------------------------------------------------------------------
 * Central zero-dependency utilities for:
 * 1. XSS-safe HTML/attribute escaping (`escapeHtml`, `escapeAttr`).
 * 2. Project Schema Profile management (`'standard'` General RPG vs `'ecological'` NPC AI).
 * 3. Accessible non-blocking confirmation dialogs (`confirmAction`) with headless Node fallback.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    /**
     * Escapes untrusted strings for safe interpolation into HTML element bodies and quoted attributes.
     * @param {*} val - Input value to sanitize.
     * @returns {string} Escaped HTML-safe string.
     */
    function escapeHtml(val) {
        if (val === null || val === undefined) return '';
        return String(val)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /** Alias for attribute-context escaping. */
    const escapeAttr = escapeHtml;

    /**
     * Checks whether the Ecological AI / TastyTails schema profile is currently active.
     * @param {Object} [stateOverride] - Optional state reference.
     * @returns {boolean}
     */
    function isEcologicalProfileActive(stateOverride) {
        const st = stateOverride || (root.TileWeaver && root.TileWeaver.state);
        if (!st) return false;
        return st.projectProfile === 'ecological';
    }

    /**
     * Synchronizes DOM visibility of profile-scoped UI elements (`[data-profile-scope="ecological"]`)
     * and the header `#select-project-profile` dropdown.
     */
    function syncProjectProfileUI() {
        if (typeof document === 'undefined') return;
        const st = root.TileWeaver && root.TileWeaver.state;
        const isEco = isEcologicalProfileActive(st);

        const profileSelect = typeof document.getElementById === 'function'
            ? document.getElementById('select-project-profile')
            : null;
        if (profileSelect) {
            profileSelect.value = isEco ? 'ecological' : 'standard';
        }

        if (typeof document.querySelectorAll === 'function') {
            const scopedNodes = document.querySelectorAll('[data-profile-scope="ecological"]');
            for (let i = 0; i < scopedNodes.length; i++) {
                const node = scopedNodes[i];
                if (node && node.classList) {
                    node.classList.toggle('hidden', !isEco);
                }
            }
        }
    }

    /**
     * Sets the active Project Schema Profile (`'standard' | 'ecological'`).
     * @param {string} profile - Target profile identifier.
     * @param {Object} [options] - Optional flags (`{ persist: boolean, silent: boolean }`).
     */
    function setProjectProfile(profile, options = {}) {
        const st = root.TileWeaver && root.TileWeaver.state;
        if (!st) return;

        const normalized = profile === 'ecological' ? 'ecological' : 'standard';
        const changed = st.projectProfile !== normalized;
        st.projectProfile = normalized;

        if (options.persist && typeof localStorage !== 'undefined') {
            try {
                localStorage.setItem('tileweaver_project_profile', normalized);
            } catch (_) {}
        }

        syncProjectProfileUI();

        if (changed) {
            if (root.TileWeaver.terrainSwatches && typeof root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI === 'function') {
                root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
            }
            if (root.TileWeaver.tileProperties && typeof root.TileWeaver.tileProperties.renderTilePropertiesForm === 'function') {
                root.TileWeaver.tileProperties.renderTilePropertiesForm();
            }
            if (!options.silent && root.TileWeaver.toast && typeof root.TileWeaver.toast.showMessage === 'function') {
                const label = normalized === 'ecological' ? 'Ecological AI (NPC Semantics)' : 'Standard RPG / General';
                root.TileWeaver.toast.showMessage(`Project profile set to ${label}`, 'info');
            }
        }
    }

    /**
     * Auto-promotes `state.projectProfile` to `'ecological'` whenever `alpha_ground_set` or
     * explicit `aiMaterial` tags exist in loaded tilesets, materials, or map objects.
     * @returns {boolean} True if ecological mode is active after inspection.
     */
    function autoDetectEcologicalProfile() {
        const st = root.TileWeaver && root.TileWeaver.state;
        if (!st) return false;
        if (st.projectProfile === 'ecological') {
            syncProjectProfileUI();
            return true;
        }

        let detected = false;

        if (Array.isArray(st.tilesets)) {
            for (let i = 0; i < st.tilesets.length && !detected; i++) {
                const ts = st.tilesets[i];
                if (!ts) continue;
                const n = String(ts.name || '').toLowerCase();
                const f = String(ts.filename || ts.imagePath || '').toLowerCase();
                if (n === 'alpha_ground_set' || f.includes('alpha_ground_set')) {
                    detected = true;
                    break;
                }
                if (ts.tileProperties && typeof ts.tileProperties === 'object') {
                    const entries = Object.values(ts.tileProperties);
                    for (let j = 0; j < entries.length; j++) {
                        const p = entries[j];
                        if (p && (p.aiMaterial || (p.custom && p.custom.aiMaterial))) {
                            detected = true;
                            break;
                        }
                    }
                }
            }
        }

        if (!detected && Array.isArray(st.materials)) {
            detected = st.materials.some(m => m && m.aiMaterial && m.aiMaterial !== 'ground' && m.aiMaterial !== 'water_source' && m.aiMaterial !== 'cliff_wall' && m.aiMaterial !== 'boulder');
        }

        if (!detected && Array.isArray(st.mapLayers)) {
            for (let i = 0; i < st.mapLayers.length && !detected; i++) {
                const layer = st.mapLayers[i];
                if (layer && Array.isArray(layer.objects)) {
                    if (layer.objects.some(o => o && (o.aiMaterial || (o.custom && o.custom.aiMaterial) || String(o.name || '').toLowerCase().includes('basking_rock')))) {
                        detected = true;
                    }
                }
            }
        }

        if (detected) {
            st.projectProfile = 'ecological';
        }
        syncProjectProfileUI();
        return st.projectProfile === 'ecological';
    }

    /**
     * Displays an accessible, non-blocking confirmation modal in browser contexts,
     * falling back cleanly to `root.confirm` in headless Node.js test harnesses.
     *
     * @param {Object} opts
     * @param {string} [opts.title='Confirm Action']
     * @param {string} opts.message
     * @param {string} [opts.confirmText='Confirm']
     * @param {string} [opts.cancelText='Cancel']
     * @param {boolean} [opts.danger=true]
     * @returns {Promise<boolean>|boolean}
     */
    function confirmAction(opts = {}) {
        const message = opts.message || 'Are you sure you want to continue?';

        // Headless Node.js / synthetic DOM fallback
        if (typeof document === 'undefined' || !document.body || typeof document.body.appendChild !== 'function' || typeof root.getComputedStyle !== 'function') {
            const ok = typeof root.confirm === 'function' ? Boolean(root.confirm(message)) : true;
            return Promise.resolve(ok);
        }

        return new Promise((resolve) => {
            const existing = document.getElementById('tw-dynamic-confirm-modal');
            if (existing && typeof existing.remove === 'function') existing.remove();

            const overlay = document.createElement('div');
            overlay.id = 'tw-dynamic-confirm-modal';
            overlay.setAttribute('role', 'dialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.className = 'fixed inset-0 bg-black/75 backdrop-blur-sm z-[65] flex items-center justify-center p-4 modal-overlay';

            const btnTone = opts.danger !== false
                ? 'bg-red-600 hover:bg-red-500 border-red-500 text-white'
                : 'bg-blue-600 hover:bg-blue-500 border-blue-500 text-white';

            overlay.innerHTML = `
                <div class="bg-slate-900 border border-slate-700 rounded-xl shadow-2xl max-w-md w-full p-5 flex flex-col gap-4">
                    <div class="flex items-start gap-3">
                        <i class="ph-fill ph-warning-circle ${opts.danger !== false ? 'text-red-400' : 'text-amber-400'} text-2xl shrink-0 mt-0.5"></i>
                        <div class="flex flex-col gap-1 min-w-0">
                            <h3 class="text-sm font-bold text-white">${escapeHtml(opts.title || 'Confirm Action')}</h3>
                            <p class="text-xs text-slate-300 leading-relaxed whitespace-pre-line">${escapeHtml(message)}</p>
                        </div>
                    </div>
                    <div class="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
                        <button type="button" id="tw-confirm-cancel" class="px-3.5 py-1.5 rounded text-xs font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-600 transition-colors">${escapeHtml(opts.cancelText || 'Cancel')}</button>
                        <button type="button" id="tw-confirm-accept" class="px-3.5 py-1.5 rounded text-xs font-semibold border transition-colors ${btnTone}">${escapeHtml(opts.confirmText || 'Confirm')}</button>
                    </div>
                </div>
            `;

            const cleanup = (result) => {
                root.removeEventListener('keydown', onKey);
                if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
                resolve(result);
            };

            const onKey = (e) => {
                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    cleanup(false);
                } else if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    cleanup(true);
                }
            };

            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) cleanup(false);
            });

            document.body.appendChild(overlay);
            const btnCancel = overlay.querySelector('#tw-confirm-cancel');
            const btnAccept = overlay.querySelector('#tw-confirm-accept');
            btnCancel?.addEventListener('click', () => cleanup(false));
            btnAccept?.addEventListener('click', () => cleanup(true));
            btnAccept?.focus();
            root.addEventListener('keydown', onKey);
        });
    }

    const domApi = {
        escapeHtml,
        escapeAttr,
        isEcologicalProfileActive,
        syncProjectProfileUI,
        setProjectProfile,
        autoDetectEcologicalProfile,
        confirmAction
    };

    root.TileWeaver.dom = domApi;
    root.TileWeaver.utils = Object.assign(root.TileWeaver.utils || {}, domApi);

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = domApi;
    }
})();

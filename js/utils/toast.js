/**
 * @fileoverview TileWeaver - Notification Toast System
 * ----------------------------------------------------
 * Provides non-overlapping global toast messages (`z-[80]`, bottom-right above dock)
 * with debounced timer cancellation and Node.js `.unref()` test-runner hygiene.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    /** Active auto-dismiss timer handle so rapid toasts never prematurely hide newer messages. */
    let activeToastTimer = null;

    /**
     * Displays a temporary notification toast anchored cleanly above the bottom dock (`z-[80]`).
     * @param {string} text - Message text to display.
     * @param {('info'|'success'|'warning'|'error')} [type='info'] - Message theme type.
     */
    function showMessage(text, type = 'info') {
        if (typeof document === 'undefined') return;
        const msgBox = document.getElementById('message-box');
        const msgText = document.getElementById('message-text');
        const msgIcon = document.getElementById('message-icon');

        if (!msgBox || !msgText || !msgIcon) return;

        msgText.textContent = text;

        const baseClasses = "fixed bottom-12 right-6 bg-slate-900/95 backdrop-blur-md text-white px-4 py-2.5 rounded-lg shadow-2xl z-[80] flex items-center gap-2.5 pointer-events-none max-w-md text-xs font-medium show";

        if (type === 'error') {
            msgIcon.className = "ph-fill ph-warning-circle text-red-400 text-lg shrink-0";
            msgBox.className = `${baseClasses} border border-red-500/80`;
        } else if (type === 'warning') {
            msgIcon.className = "ph-fill ph-warning text-amber-400 text-lg shrink-0";
            msgBox.className = `${baseClasses} border border-amber-500/80`;
        } else if (type === 'success') {
            msgIcon.className = "ph-fill ph-check-circle text-emerald-400 text-lg shrink-0";
            msgBox.className = `${baseClasses} border border-emerald-500/80`;
        } else {
            msgIcon.className = "ph-fill ph-info text-blue-400 text-lg shrink-0";
            msgBox.className = `${baseClasses} border border-slate-600`;
        }

        if (activeToastTimer !== null) {
            clearTimeout(activeToastTimer);
            activeToastTimer = null;
        }

        activeToastTimer = setTimeout(() => {
            msgBox.classList.remove('show');
            activeToastTimer = null;
        }, 2500);

        // Allow headless Node.js unit test suites to exit immediately without waiting 2.5s
        if (activeToastTimer && typeof activeToastTimer.unref === 'function') {
            activeToastTimer.unref();
        }
    }

    root.TileWeaver.toast = {
        showMessage
    };
})();

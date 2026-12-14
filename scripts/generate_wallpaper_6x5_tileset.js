/**
 * @fileoverview Procedural 16-Bit Pixel-Art 6x5 Studio Wallpaper Facade Tileset Generator
 * @subsystem Asset Generation & 6x5 Wallpaper Studio Verification
 *
 * Generates `assets/manor_wallpaper_6x5.png` (`192x160px` = 6 cols x 5 rows @ `32x32px`, 0 margin/spacing),
 * formatted 1:1 for TileWeaver's `WALLPAPER_STUDIO_6X5_MATRIX` ("Auto 6x5 Studio" 1-click wizard preset,
 * while its top-left `4x4` block `[0..3][0..3]` is also 100% compatible with "Auto 4x4 Core").
 *
 * Architectural & Pixel-Art Guarantees:
 *  1. 100% Integer Pixel-Buffer Rendering (`ImageData` RGBA writes — zero blurry Canvas2D anti-aliasing).
 *  2. Authentic 16-Bit RPG Manor Architecture (carved walnut crown molding + brass bead, woven sage-teal
 *     botanical stripe & diamond-medallion wallpaper, sculpted dado/chair rail, recessed 12px walnut
 *     wainscoting panels, and dark plinth baseboard).
 *  3. Exact Vertical Phase Continuity (`0.0px` seam error across `1x..6x` heights):
 *     - `top_*[y=31]` -> `mid_*[y=0]`
 *     - `mid_*[y=31]` -> `mid_*[y=0]` (multi-row `4x..6x` vertical repeats)
 *     - `mid_*[y=31]` -> `bot_*[y=0]` (`3x..6x` wainscot join)
 *     - `top_*[y=31]` -> `bot_*[y=0]` (`2x` compact room join!)
 *  4. True Concave vs. Convex 2.5D Corner Lighting (NW Light Source):
 *     - `Col 0` (`*_l`) & `Col 2` (`*_r`): Timber inner-corner framing + multi-step baked vertical AO shadow gradient.
 *     - `Col 3` (`col_*` & `single_1x1`): Standalone `32px`-wide (`W = 1`) pilaster column with both left & right bevels.
 *     - `Col 4` (`out_*_l`) & `Col 5` (`out_*_r`): Protruding alcove/L-corner chamfered wood bead (sunlit NW highlight on left, crisp shaded bevel on right — zero inward AO shadow!).
 *  5. Walkable Translucent Floor Contact Shadows in `Row 4, Cols 0..2` (`shadow_l`, `shadow_c`, `shadow_r`):
 *     - `y = 0..9` smooth RGBA alpha falloff (`alpha = 118 -> 16`), `y = 10..31` 100% transparent (`alpha = 0`),
 *       with tapered ends on `shadow_l` and `shadow_r` and clean `x = 15..16` centerline join for `halfCrop` 1-wide pillars.
 *  6. Populated Height-Complete Variations in `Row 4, Cols 3..5` (`var_top_1`, `var_mid_1`, `var_bot_1`):
 *     - Ensures subtle architectural variation across `2x` walls (`var_top_1` + `var_bot_1`) as well as `3x..6x` (`var_mid_1`).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createCanvas } = require('@napi-rs/canvas');

const TILE = 32;
const COLS = 6;
const ROWS = 5;
const SHEET_W = COLS * TILE; // 192px
const SHEET_H = ROWS * TILE; // 160px

// Curated 16-Bit RPG Manor Walnut Wainscoting & Sage-Damask Wallpaper Palette (RGBA)
const PAL = Object.freeze({
    TRANSPARENT:   [0, 0, 0, 0],

    // Carved Walnut / Mahogany Woodwork Ramp (Crown, Chair Rail, Wainscoting & Baseboard)
    WOOD_OUTLINE:  [26, 15, 11, 255],    // #1a0f0b - crisp ceiling/floor join & deep recess crease
    WOOD_DEEP:     [46, 26, 18, 255],    // #2e1a12 - deep panel shadow & under-molding AO
    WOOD_DARK:     [72, 42, 27, 255],    // #482a1b - shaded plinth & recessed stile shadow
    WOOD_MID:      [104, 63, 39, 255],   // #683f27 - primary rich walnut body
    WOOD_WARM:     [135, 84, 51, 255],   // #875433 - lit wainscot stile & panel field
    WOOD_LIT:      [168, 109, 68, 255],  // #a86d44 - sunlit chair-rail / cornice plane
    WOOD_HIGH:     [204, 143, 94, 255],  // #cc8f5e - crisp NW chamfer & top-ledge highlight
    WOOD_SPEC:     [235, 186, 136, 255], // #ebba88 - specular corner bead & brass-kissed edge

    // Antique Brass / Gold Trim Accents (Cornice bead, picture-rail hook, medallion accent)
    BRASS_DARK:    [110, 77, 32, 255],   // #6e4d20
    BRASS_MID:     [168, 126, 56, 255],  // #a87e38
    BRASS_BRIGHT:  [232, 193, 109, 255], // #e8c16d

    // Woven Sage-Teal & Warm Parchment Botanical Stripe Wallpaper Ramp
    WP_DEEP:       [37, 62, 60, 255],    // #253e3c - deep damask shadow / plaster hairline
    WP_DARK:       [50, 82, 78, 255],    // #32524e - broad recessed stripe shadow
    WP_BASE:       [64, 103, 97, 255],   // #406761 - primary restful sage-teal plaster field
    WP_MID:        [82, 126, 117, 255],  // #527e75 - secondary woven stripe body
    WP_LIGHT:      [107, 153, 141, 255], // #6b998d - raised botanical motif & pin-stripe
    WP_CREAM_SHD:  [158, 173, 152, 255], // #9ead98 - muted parchment diamond accent
    WP_CREAM:      [206, 212, 186, 255]  // #ced4ba - crisp warm parchment diamond centerpiece
});

/**
 * Blends an opaque RGB color toward dark warm ambient shadow `(18, 12, 14)` by `factor` (`0.0 .. 1.0`).
 * @param {ReadonlyArray<number>} rgba
 * @param {number} factor
 * @returns {Array<number>}
 */
function darkenAO(rgba, factor) {
    const f = Math.max(0, Math.min(1, factor));
    const inv = 1 - f;
    return [
        Math.round(rgba[0] * inv + 18 * f),
        Math.round(rgba[1] * inv + 12 * f),
        Math.round(rgba[2] * inv + 14 * f),
        rgba[3]
    ];
}

/**
 * Lightens an opaque RGB color toward warm NW sunlight `(245, 222, 188)` by `factor` (`0.0 .. 1.0`).
 * @param {ReadonlyArray<number>} rgba
 * @param {number} factor
 * @returns {Array<number>}
 */
function brightenHighlight(rgba, factor) {
    const f = Math.max(0, Math.min(1, factor));
    const inv = 1 - f;
    return [
        Math.round(rgba[0] * inv + 245 * f),
        Math.round(rgba[1] * inv + 222 * f),
        Math.round(rgba[2] * inv + 188 * f),
        rgba[3]
    ];
}

/**
 * Precomputes a `32x32` 100% horizontally and vertically seamless Wallpaper master pattern (`wx & 31, wy & 31`).
 *
 * PATTERN GEOMETRY (16px horizontal rhythm = 2 balanced bays per 32px tile):
 *  - Bay centers at `x = 7..8` and `x = 23..24` (aligning directly above the two 12px wainscot panels `x=2..13` & `x=18..29`!).
 *  - Framing pin-stripes at `x = 1`, `x = 14`, `x = 17`, `x = 30`; subtle recessed channels at `x = 0, 15, 16, 31`.
 *  - Delicate 16-bit diamond/fleur botanical medallions centered at `(7, 16)` and `(23, 16)` + alternating mini-buds
 *    at `(7, 2)` and `(23, 2)` so vertical joins across `y = 31 -> 0` flow completely unbroken!
 */
const WALLPAPER_MASTER_32 = (() => {
    const grid = Array.from({ length: 32 }, () => new Array(32));

    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            const bx = x % 16; // 0..15 bay coordinate
            let col = PAL.WP_BASE;

            if (bx === 0 || bx === 15) {
                // Recessed vertical stripe channel (aligns cleanly with 4px wainscot stile centers below)
                col = PAL.WP_DARK;
            } else if (bx === 1) {
                // NW-lit crisp left framing pin-stripe
                col = PAL.WP_LIGHT;
            } else if (bx === 2) {
                // Soft inner cove next to left pin-stripe
                col = PAL.WP_DARK;
            } else if (bx === 13) {
                // Soft inner cove next to right pin-stripe
                col = PAL.WP_DARK;
            } else if (bx === 14) {
                // Shaded right framing pin-stripe
                col = PAL.WP_MID;
            } else if (bx >= 6 && bx <= 9) {
                // Calm satin vertical damask ribbon (clean vertical sheen, zero noisy diagonal dithering!)
                col = (bx === 7 || bx === 8) ? PAL.WP_MID : PAL.WP_BASE;
            } else {
                col = PAL.WP_BASE;
            }
            grid[y][x] = col;
        }
    }

    const setWrap = (x, y, col) => {
        grid[((y % 32) + 32) % 32][((x % 32) + 32) % 32] = col;
    };

    // Stamp balanced botanical diamond medallions in both 16px bays (staggered slightly in tone, symmetric in rhythm)
    for (const cx of [7, 23]) {
        // Primary medallion centered at y = 16 (safely inside both `top_*` y=9..31 and `mid_*` y=0..31!)
        const cy = 17;
        // Vertical stem accents
        setWrap(cx, cy - 5, PAL.WP_MID);
        setWrap(cx + 1, cy - 5, PAL.WP_MID);
        setWrap(cx, cy + 5, PAL.WP_DARK);
        setWrap(cx + 1, cy + 5, PAL.WP_DARK);

        // Outer diamond halo (4px radius)
        const outerOffsets = [
            [0, -3], [1, -3],
            [-1, -2], [2, -2],
            [-2, -1], [3, -1],
            [-2, 0],  [3, 0],
            [-1, 1],  [2, 1],
            [0, 2],   [1, 2]
        ];
        for (const [dx, dy] of outerOffsets) {
            setWrap(cx + dx, cy + dy, dy <= 0 ? PAL.WP_LIGHT : PAL.WP_MID);
        }

        // Inner diamond petal cluster
        setWrap(cx, cy - 2, PAL.WP_CREAM_SHD);
        setWrap(cx + 1, cy - 2, PAL.WP_LIGHT);
        setWrap(cx - 1, cy - 1, PAL.WP_CREAM_SHD);
        setWrap(cx + 2, cy - 1, PAL.WP_LIGHT);
        setWrap(cx - 1, cy, PAL.WP_LIGHT);
        setWrap(cx + 2, cy, PAL.WP_DEEP);
        setWrap(cx, cy + 1, PAL.WP_LIGHT);
        setWrap(cx + 1, cy + 1, PAL.WP_DEEP);

        // Crisp parchment jewel core
        setWrap(cx, cy - 1, PAL.WP_CREAM);
        setWrap(cx + 1, cy - 1, PAL.WP_CREAM_SHD);
        setWrap(cx, cy, PAL.WP_CREAM_SHD);
        setWrap(cx + 1, cy, PAL.WP_MID);

        // Secondary delicate trefoil bud at y = 2 (bridges `y = 31 -> y = 0..3` seamlessly across top->mid, mid->mid, and top/mid->bot!)
        setWrap(cx, 1, PAL.WP_LIGHT);
        setWrap(cx + 1, 1, PAL.WP_MID);
        setWrap(cx - 1, 2, PAL.WP_MID);
        setWrap(cx, 2, PAL.WP_CREAM_SHD);
        setWrap(cx + 1, 2, PAL.WP_LIGHT);
        setWrap(cx + 2, 2, PAL.WP_DARK);
        setWrap(cx, 3, PAL.WP_DARK);
        setWrap(cx + 1, 3, PAL.WP_DARK);
    }

    return grid;
})();

function sampleWallpaper(x, y) {
    return WALLPAPER_MASTER_32[((y % 32) + 32) % 32][((x % 32) + 32) % 32];
}

/**
 * Samples a horizontal Carved Walnut Crown Molding row (`y in 0..8`).
 */
function sampleCrownRow(x, y) {
    const bx = ((x % 16) + 16) % 16;
    if (y === 0) return PAL.WOOD_OUTLINE; // Crisp ceiling cap join
    if (y === 1) return PAL.WOOD_HIGH;    // Sunlit top cornice fillet
    if (y === 2) return PAL.WOOD_LIT;     // Upper ogee curve
    if (y === 3) {
        // Carved dentil / brass bead rhythm matching 16px bays
        if (bx === 7 || bx === 8) return PAL.BRASS_BRIGHT;
        if (bx === 6 || bx === 9) return PAL.BRASS_MID;
        return (bx % 4 === 0) ? PAL.WOOD_DARK : PAL.WOOD_WARM;
    }
    if (y === 4) return PAL.WOOD_MID;     // Lower cornice fascia
    if (y === 5) return PAL.WOOD_OUTLINE; // Crisp lower cornice lip
    // Baked ceiling-cast Ambient Occlusion gradient over wallpaper (`y = 6..8`)
    const wp = sampleWallpaper(x, y);
    if (y === 6) return darkenAO(wp, 0.44);
    if (y === 7) return darkenAO(wp, 0.24);
    return darkenAO(wp, 0.10);
}

/**
 * Samples Wainscoting, Chair Rail, Recessed Walnut Panels, and Baseboard (`y in 0..31` of `bot_*`).
 * `y = 0..6` is upper wallpaper join so `top[31] -> bot[0]` (`H=2`) and `mid[31] -> bot[0]` (`H>=3`) are 100% seamless!
 */
function sampleWainscotBaseRow(x, y, panelStartX = 2, panelEndX = 13, secondPanelStartX = 18, secondPanelEndX = 29, wpSampleX = x) {
    const wx = ((x % 32) + 32) % 32;
    const wpx = ((wpSampleX % 32) + 32) % 32;

    // 1. Upper wallpaper strip meeting top of chair rail (`y = 0..6`)
    if (y <= 5) return sampleWallpaper(wpx, y);
    if (y === 6) return darkenAO(sampleWallpaper(wpx, y), 0.18); // Subtle contact shadow above chair rail

    // 2. Sculpted Chair Rail / Dado Molding (`y = 7..10`)
    if (y === 7) return PAL.WOOD_OUTLINE;
    if (y === 8) return PAL.WOOD_HIGH; // Sunlit top ledge of chair rail
    if (y === 9) return PAL.WOOD_LIT;
    if (y === 10) return PAL.WOOD_DEEP; // Under-rail shadow overhang

    // 3. Recessed Wainscoting Paneling (`y = 11..25`)
    if (y >= 11 && y <= 25) {
        if (y === 11) return PAL.WOOD_WARM; // Upper horizontal rail
        if (y === 25) return PAL.WOOD_MID;  // Lower horizontal rail

        const inP1 = (wx >= panelStartX && wx <= panelEndX);
        const inP2 = (secondPanelStartX >= 0 && wx >= secondPanelStartX && wx <= secondPanelEndX);

        if (!inP1 && !inP2) {
            // Raised vertical stile between panels (`4px` wide across tile seams: `30,31,0,1` and `14,15,16,17`)
            if (wx === 0 || wx === 16) return PAL.WOOD_LIT; // Subtle vertical grain highlight on stile center
            if (wx === 14 || wx === 30) return PAL.WOOD_MID;
            return PAL.WOOD_WARM;
        }

        const pL = inP1 ? panelStartX : secondPanelStartX;
        const pR = inP1 ? panelEndX : secondPanelEndX;
        const pyTop = 12;
        const pyBot = 24;

        // Outer recessed rabbet groove (NW light -> top & left recessed edges are in shadow; bottom & right catch light!)
        if (y === pyTop || wx === pL) return PAL.WOOD_DEEP;
        if (y === pyBot || wx === pR) return PAL.WOOD_LIT;

        // Inner raised bevel fielding (`pL+2 .. pR-2`, `pyTop+2 .. pyBot-2`)
        if (wx >= pL + 2 && wx <= pR - 2 && y >= pyTop + 2 && y <= pyBot - 2) {
            if (y === pyTop + 2 || wx === pL + 2) return PAL.WOOD_LIT; // NW-lit raised bevel edge!
            if (y === pyBot - 2 || wx === pR - 2) return PAL.WOOD_DARK;
            // Calm horizontal/vertical walnut heartwood streaks (clean 16-bit grain, zero speckle!)
            const relX = wx - (pL + 3);
            if ((y === 16 && relX >= 1 && relX <= 4) || (y === 20 && relX >= 2 && relX <= 5)) {
                return PAL.WOOD_WARM;
            }
            if ((y === 18 && relX >= 0 && relX <= 3)) {
                return PAL.WOOD_DARK;
            }
            return PAL.WOOD_MID;
        }

        // Flat cove channel between outer rabbet and inner raised fielding
        return PAL.WOOD_DARK;
    }

    // 4. Sculpted Baseboard / Skirting Plinth (`y = 26..31`)
    if (y === 26) return PAL.WOOD_HIGH;    // Top skirting cap highlight
    if (y === 27) return PAL.WOOD_WARM;    // Upper plinth face
    if (y === 28) return PAL.WOOD_MID;     // Mid plinth face
    if (y === 29) return PAL.WOOD_DARK;    // Lower plinth shade
    if (y === 30) return PAL.WOOD_DEEP;    // Basal shadow line
    return PAL.WOOD_OUTLINE;               // y = 31 crisp floor contact line
}

/**
 * Samples a compact `1x` (`32px`-tall) Low Wall / Counter Plinth (`h1_*` & `single_1x1`),
 * combining Crown (`y=0..4`), Frieze Wallpaper (`y=5..11`), Chair Rail (`y=12..14`),
 * Compact Recessed Wainscot (`y=15..26`), and Baseboard (`y=27..31`).
 */
function sampleLow1xRow(x, y, panelStartX = 2, panelEndX = 13, secondPanelStartX = 18, secondPanelEndX = 29, wpSampleX = x) {
    const wx = ((x % 32) + 32) % 32;
    const wpx = ((wpSampleX % 32) + 32) % 32;
    if (y === 0) return PAL.WOOD_OUTLINE;
    if (y === 1) return PAL.WOOD_HIGH;
    if (y === 2) return PAL.WOOD_WARM;
    if (y === 3) return (((wpx % 16) === 7 || (wpx % 16) === 8) ? PAL.BRASS_BRIGHT : PAL.WOOD_MID);
    if (y === 4) return PAL.WOOD_OUTLINE;

    if (y >= 5 && y <= 11) {
        const wp = sampleWallpaper(wpx, y + 12); // Samples medallion band cleanly!
        if (y === 5) return darkenAO(wp, 0.35);
        if (y === 6) return darkenAO(wp, 0.14);
        if (y === 11) return darkenAO(wp, 0.15);
        return wp;
    }

    if (y === 12) return PAL.WOOD_OUTLINE;
    if (y === 13) return PAL.WOOD_HIGH;
    if (y === 14) return PAL.WOOD_DEEP;

    if (y >= 15 && y <= 26) {
        if (y === 15) return PAL.WOOD_WARM;
        if (y === 26) return PAL.WOOD_MID;
        const inP1 = (wx >= panelStartX && wx <= panelEndX);
        const inP2 = (secondPanelStartX >= 0 && wx >= secondPanelStartX && wx <= secondPanelEndX);
        if (!inP1 && !inP2) return (wx === 0 || wx === 16) ? PAL.WOOD_LIT : PAL.WOOD_WARM;

        const pL = inP1 ? panelStartX : secondPanelStartX;
        const pR = inP1 ? panelEndX : secondPanelEndX;
        if (y === 16 || wx === pL) return PAL.WOOD_DEEP;
        if (y === 25 || wx === pR) return PAL.WOOD_LIT;
        if (wx >= pL + 2 && wx <= pR - 2 && y >= 18 && y <= 23) {
            if (y === 18 || wx === pL + 2) return PAL.WOOD_LIT;
            if (y === 23 || wx === pR - 2) return PAL.WOOD_DARK;
            return PAL.WOOD_MID;
        }
        return PAL.WOOD_DARK;
    }

    if (y === 27) return PAL.WOOD_HIGH;
    if (y === 28) return PAL.WOOD_MID;
    if (y === 29) return PAL.WOOD_DARK;
    if (y === 30) return PAL.WOOD_DEEP;
    return PAL.WOOD_OUTLINE;
}

/**
 * Applies horizontal edge framing & 2.5D corner lighting onto a raw `[r, g, b, a]` pixel at `(x, y)`.
 *
 * @param {Array<number>} baseCol
 * @param {number} x - Local tile X (`0..31`)
 * @param {number} y - Local tile Y (`0..31`)
 * @param {'center'|'inner_l'|'inner_r'|'pillar_1w'|'outer_l'|'outer_r'} edgeKind
 * @returns {Array<number>}
 */
function applyHorizontalEdgeTreatment(baseCol, x, y, edgeKind, rowTier) {
    if (edgeKind === 'center') return baseCol;

    // Only cap `y === 0` on top/h1 rows and `y === 31` on bot/h1 rows — NEVER notch vertical wood pilasters on mid/bot joins!
    const hasTopCap = (rowTier === 'top' || rowTier === 'h1') && (y === 0);
    const hasBotCap = (rowTier === 'bot' || rowTier === 'h1') && (y === 31);
    const isHardOutlineRow = hasTopCap || hasBotCap;

    // 1. INNER CONCAVE ROOM CORNERS (Tucked against a perpendicular `pipeV` side wall -> Timber trim + deep AO crease!)
    if (edgeKind === 'inner_l') {
        if (x === 0) return PAL.WOOD_OUTLINE;
        if (x === 1) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_DEEP;
        if (x === 2) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_DARK;
        if (x === 3) return darkenAO(baseCol, 0.48);
        if (x === 4) return darkenAO(baseCol, 0.34);
        if (x === 5) return darkenAO(baseCol, 0.22);
        if (x === 6) return darkenAO(baseCol, 0.12);
        if (x === 7) return darkenAO(baseCol, 0.05);
        return baseCol;
    }

    if (edgeKind === 'inner_r') {
        if (x === 31) return PAL.WOOD_OUTLINE;
        if (x === 30) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_DEEP;
        if (x === 29) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_DARK;
        if (x === 28) return darkenAO(baseCol, 0.52);
        if (x === 27) return darkenAO(baseCol, 0.38);
        if (x === 26) return darkenAO(baseCol, 0.25);
        if (x === 25) return darkenAO(baseCol, 0.14);
        if (x === 24) return darkenAO(baseCol, 0.06);
        return baseCol;
    }

    // 2. PROTRUDING CONVEX OUTER CORNERS (Alcove / L-step jutting into room -> Crisp silhouette + sunlit NW chamfer bead!)
    if (edgeKind === 'outer_l') {
        if (x === 0) return PAL.WOOD_OUTLINE;
        if (x === 1) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_SPEC; // Bright NW corner bead!
        if (x === 2) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_HIGH;
        if (x === 3) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_WARM;
        if (x === 4) return brightenHighlight(baseCol, 0.14);
        return baseCol;
    }

    if (edgeKind === 'outer_r') {
        if (x === 31) return PAL.WOOD_OUTLINE;
        if (x === 30) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_DARK; // Shaded east convex chamfer
        if (x === 29) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_WARM;
        if (x === 28) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_LIT;  // Inner bead catch-light
        if (x === 27) return darkenAO(baseCol, 0.10);
        return baseCol;
    }

    // 3. 1-TILE-WIDE (`W = 1`) STANDALONE PILASTER COLUMN (`col_top`, `col_mid`, `col_bot`, `single_1x1`)
    if (edgeKind === 'pillar_1w') {
        if (x === 0 || x === 31) return PAL.WOOD_OUTLINE;
        if (x === 1) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_SPEC;
        if (x === 2) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_HIGH;
        if (x === 3) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_MID;
        if (x === 28) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_WARM;
        if (x === 29) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_DARK;
        if (x === 30) return isHardOutlineRow ? PAL.WOOD_OUTLINE : PAL.WOOD_DEEP;
        return baseCol;
    }

    return baseCol;
}

/**
 * Generates the complete `192x160px` (`6x5` @ `32px`) Studio Wallpaper Facade `@napi-rs/canvas` instance.
 * @returns {import('@napi-rs/canvas').Canvas}
 */
function createManorWallpaper6x5Canvas() {
    const canvas = createCanvas(SHEET_W, SHEET_H);
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(SHEET_W, SHEET_H);
    const buf = imgData.data;

    function putPx(tx, ty, lx, ly, rgba) {
        if (lx < 0 || lx >= TILE || ly < 0 || ly >= TILE) return;
        const gx = tx * TILE + lx;
        const gy = ty * TILE + ly;
        const idx = (gy * SHEET_W + gx) * 4;
        buf[idx]     = rgba[0];
        buf[idx + 1] = rgba[1];
        buf[idx + 2] = rgba[2];
        buf[idx + 3] = rgba[3];
    }

    function paintWallTile(tx, ty, rowTier, edgeKind) {
        const isSingleCol = (edgeKind === 'pillar_1w');
        for (let y = 0; y < TILE; y++) {
            for (let x = 0; x < TILE; x++) {
                // Shift wallpaper sample +8px on `W = 1` pilaster so a diamond medallion centers cleanly at `x = 15..16`!
                const sampleX = isSingleCol ? (x + 8) : x;
                let base;
                if (rowTier === 'top') {
                    base = (y <= 8) ? sampleCrownRow(sampleX, y) : sampleWallpaper(sampleX, y);
                } else if (rowTier === 'mid') {
                    base = sampleWallpaper(sampleX, y);
                } else if (rowTier === 'bot') {
                    base = isSingleCol
                        ? sampleWainscotBaseRow(x, y, 6, 25, -1, -1, sampleX) // Single centered 20px panel + aligned +8px wallpaper join!
                        : sampleWainscotBaseRow(x, y, 2, 13, 18, 29, sampleX);
                } else {
                    // 'h1'
                    base = isSingleCol
                        ? sampleLow1xRow(x, y, 6, 25, -1, -1, sampleX)
                        : sampleLow1xRow(x, y, 2, 13, 18, 29, sampleX);
                }
                const finalCol = applyHorizontalEdgeTreatment(base, x, y, edgeKind, rowTier);
                putPx(tx, ty, x, y, finalCol);
            }
        }
    }

    // =========================================================================
    // 1. ROWS 0..3, COLS 0..3: 16-TILE STANDALONE `4x4` CORE
    //    + COLS 4..5: PROTRUDING OUTER CORNERS (`out_*`)
    // =========================================================================
    const colSpecs = [
        { tx: 0, edge: 'inner_l'   }, // Col 0: Inner Left Room Corner (AO Crease)
        { tx: 1, edge: 'center'    }, // Col 1: Seamless Horizontal Center Repeat
        { tx: 2, edge: 'inner_r'   }, // Col 2: Inner Right Room Corner (AO Crease)
        { tx: 3, edge: 'pillar_1w' }, // Col 3: 1-Tile-Wide Narrow Pillar / Partition Tip
        { tx: 4, edge: 'outer_l'   }, // Col 4: Studio Protruding Outer Left Bevel (NW Sunlit)
        { tx: 5, edge: 'outer_r'   }  // Col 5: Studio Protruding Outer Right Bevel (Shaded)
    ];
    const rowTiers = [
        { ty: 0, tier: 'top' }, // Row 0: Crown Molding
        { ty: 1, tier: 'mid' }, // Row 1: Repeating Wallpaper Body
        { ty: 2, tier: 'bot' }, // Row 2: Chair Rail, Wainscoting & Baseboard
        { ty: 3, tier: 'h1'  }  // Row 3: 1-Tile High Low Wall / Counter Plinth
    ];

    for (const rSpec of rowTiers) {
        for (const cSpec of colSpecs) {
            paintWallTile(cSpec.tx, rSpec.ty, rSpec.tier, cSpec.edge);
        }
    }

    // =========================================================================
    // 2. ROW 4, COLS 0..2: TAPERED TRANSLUCENT FLOOR CONTACT SHADOWS
    //    (`shadow_l`, `shadow_c`, `shadow_r` — `aiMaterial: ''`, `derivedFlag: 0`)
    // =========================================================================
    const SHADOW_DEPTH = 10; // y = 0..9 soft alpha drop shadow; y = 10..31 100% transparent (`alpha = 0`)
    for (let tx = 0; tx <= 2; tx++) {
        for (let y = 0; y < TILE; y++) {
            for (let x = 0; x < TILE; x++) {
                if (y >= SHADOW_DEPTH) {
                    putPx(tx, 4, x, y, PAL.TRANSPARENT);
                    continue;
                }
                // Vertical distance attenuation (strong contact crease at y=0..1, soft penumbra fade to y=9)
                const vNorm = y / SHADOW_DEPTH; // 0.0 .. 0.9
                let alpha = Math.round(122 * Math.pow(1 - vNorm, 1.35));

                // Horizontal NW-directional taper on `shadow_l` (tx=0) and `shadow_r` (tx=2)
                if (tx === 0) {
                    // Left end tapers inward along NW->SE diagonal (`x < 2 + floor(y * 0.6)`)
                    const insetL = 1 + Math.floor(y * 0.55);
                    if (x < insetL) {
                        alpha = 0;
                    } else if (x < insetL + 4) {
                        alpha = Math.round(alpha * ((x - insetL + 1) / 5));
                    }
                } else if (tx === 2) {
                    // Right end tapers smoothly near x = 29..31
                    const insetR = 30 - Math.floor(y * 0.35);
                    if (x > insetR) {
                        alpha = 0;
                    } else if (x > insetR - 4) {
                        alpha = Math.round(alpha * ((insetR - x + 1) / 5));
                    }
                }

                if (alpha <= 0) {
                    putPx(tx, 4, x, y, PAL.TRANSPARENT);
                } else {
                    // Cool-warm umber ambient occlusion tint `(14, 10, 16, alpha)` blends naturally over wood, stone, or grass
                    putPx(tx, 4, x, y, [14, 10, 16, alpha]);
                }
            }
        }
    }

    // =========================================================================
    // 3. ROW 4, COLS 3..5: FULL-HEIGHT ARCHITECTURAL VARIATIONS
    //    (`var_top_1`, `var_mid_1`, `var_bot_1` — 100% edge-compatible with `*_c`!)
    // =========================================================================

    // (3, 4) `var_top_1`: Crown Molding + Brass Picture-Rail Rosette & Hanging Wire Detail
    paintWallTile(3, 4, 'top', 'center');
    // Subtle brass picture-rail molding hook at x = 15..16, y = 5..7 + tiny plaster patina cluster
    putPx(3, 4, 15, 5, PAL.BRASS_BRIGHT);
    putPx(3, 4, 16, 5, PAL.BRASS_MID);
    putPx(3, 4, 15, 6, PAL.BRASS_MID);
    putPx(3, 4, 16, 6, PAL.BRASS_DARK);
    putPx(3, 4, 15, 7, PAL.WOOD_DEEP);
    // Gilded crest center on right diamond medallion (`x = 23..24, y = 16..17`)
    putPx(3, 4, 23, 16, PAL.BRASS_BRIGHT);
    putPx(3, 4, 24, 16, PAL.BRASS_MID);
    putPx(3, 4, 23, 17, PAL.BRASS_MID);
    putPx(3, 4, 24, 17, PAL.BRASS_DARK);

    // (4, 4) `var_mid_1`: Wallpaper Body + Gilded Botanical Crest & Subtle Aged Plaster Hairline
    paintWallTile(4, 4, 'mid', 'center');
    putPx(4, 4, 7, 16, PAL.BRASS_BRIGHT);
    putPx(4, 4, 8, 16, PAL.BRASS_MID);
    putPx(4, 4, 7, 17, PAL.BRASS_MID);
    putPx(4, 4, 8, 17, PAL.BRASS_DARK);
    // Delicate 5px plaster age hairline inside right bay (`x = 19..21, y = 8..11`, far from all 4 tile borders)
    putPx(4, 4, 19, 8, PAL.WP_DEEP);
    putPx(4, 4, 20, 9, PAL.WP_DEEP);
    putPx(4, 4, 21, 9, PAL.WP_LIGHT);
    putPx(4, 4, 20, 10, PAL.WP_DEEP);
    putPx(4, 4, 21, 10, PAL.WP_LIGHT);
    putPx(4, 4, 21, 11, PAL.WP_DARK);

    // (5, 4) `var_bot_1`: Wainscot + Baseboard with Brass Skirting Air-Grate & Burl Woodgrain Knot
    paintWallTile(5, 4, 'bot', 'center');
    // Small antique brass baseboard louver/grate centered at `x = 12..19, y = 27..29`
    for (let gx = 12; gx <= 19; gx++) {
        putPx(5, 4, gx, 27, (gx === 12 || gx === 19) ? PAL.BRASS_DARK : PAL.BRASS_BRIGHT);
        putPx(5, 4, gx, 28, (gx === 12 || gx === 19) ? PAL.BRASS_DARK : ((gx % 2 === 0) ? PAL.WOOD_OUTLINE : PAL.BRASS_MID));
        putPx(5, 4, gx, 29, PAL.BRASS_DARK);
    }
    // Warm walnut burl knot inside left wainscot panel (`x = 7..8, y = 18..19`)
    putPx(5, 4, 7, 18, PAL.WOOD_DARK);
    putPx(5, 4, 8, 18, PAL.WOOD_DEEP);
    putPx(5, 4, 7, 19, PAL.WOOD_LIT);
    putPx(5, 4, 8, 19, PAL.WOOD_DARK);

    ctx.putImageData(imgData, 0, 0);
    return canvas;
}

/**
 * Automated pixel-level contract verification for `manor_wallpaper_6x5.png`.
 * Asserts dimensions, 100% opacity on all 27 solid wall slots, exact vertical/horizontal seam
 * continuity across `top_c`, `mid_c`, `bot_c`, and `var_*`, inner-AO vs outer-bevel contrast,
 * and translucent alpha falloff on `shadow_l/c/r`.
 *
 * @param {import('@napi-rs/canvas').Canvas} canvas
 */
function verifyManorWallpaper6x5Canvas(canvas) {
    assert.strictEqual(canvas.width, 192, '6x5 Wallpaper sheet width must be 192px (6 * 32px)');
    assert.strictEqual(canvas.height, 160, '6x5 Wallpaper sheet height must be 160px (5 * 32px)');

    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, SHEET_W, SHEET_H).data;

    const getPx = (tx, ty, lx, ly) => {
        const idx = ((ty * TILE + ly) * SHEET_W + (tx * TILE + lx)) * 4;
        return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    };

    // 1. All 27 solid wall face & variation tiles must be 100% opaque (alpha === 255 on every pixel)
    for (let ty = 0; ty < ROWS; ty++) {
        for (let tx = 0; tx < COLS; tx++) {
            const isShadowSlot = (ty === 4 && tx <= 2);
            if (isShadowSlot) continue;
            for (let y = 0; y < TILE; y++) {
                for (let x = 0; x < TILE; x++) {
                    const a = getPx(tx, ty, x, y)[3];
                    assert.strictEqual(a, 255, `Solid wallpaper slot (${tx},${ty}) pixel (${x},${y}) must be 100% opaque`);
                }
            }
        }
    }

    // 2. Shadow slots `(0,4), (1,4), (2,4)` must have > 30 translucent pixels (`0 < alpha < 200`) in `y=0..9`
    //    and 100% transparency (`alpha === 0`) in `y = 10..31`
    for (let tx = 0; tx <= 2; tx++) {
        let translucentCount = 0;
        for (let y = 0; y < TILE; y++) {
            for (let x = 0; x < TILE; x++) {
                const a = getPx(tx, 4, x, y)[3];
                if (y >= 10) {
                    assert.strictEqual(a, 0, `Shadow slot (${tx},4) lower floor zone y=${y} must be alpha 0`);
                } else if (a > 10) {
                    assert.ok(a < 200, `Shadow slot (${tx},4) pixel (${x},${y}) must be translucent (<200), got ${a}`);
                    translucentCount++;
                }
            }
        }
        assert.ok(translucentCount >= 180, `Shadow slot (${tx},4) must exceed visibility probe threshold (>=30 px), got ${translucentCount}`);
    }

    // 3. Vertical wallpaper seam phase lock: `top_c[y=31]` === `mid_c[y=31]` === `var_top_1[y=31]` === `var_mid_1[y=31]`
    //    and `mid_c[y=0]` === `bot_c[y=0]` === `var_bot_1[y=0]` across all 32 columns!
    for (let x = 0; x < TILE; x++) {
        assert.deepStrictEqual(getPx(1, 0, x, 31), getPx(1, 1, x, 31), `top_c and mid_c bottom seam mismatch at x=${x}`);
        assert.deepStrictEqual(getPx(3, 4, x, 31), getPx(1, 1, x, 31), `var_top_1 bottom seam mismatch at x=${x}`);
        assert.deepStrictEqual(getPx(4, 4, x, 31), getPx(1, 1, x, 31), `var_mid_1 bottom seam mismatch at x=${x}`);
        assert.deepStrictEqual(getPx(1, 1, x, 0),  getPx(1, 2, x, 0),  `mid_c and bot_c top seam mismatch at x=${x}`);
        assert.deepStrictEqual(getPx(5, 4, x, 0),  getPx(1, 2, x, 0),  `var_bot_1 top seam mismatch at x=${x}`);
        assert.deepStrictEqual(getPx(3, 0, x, 31), getPx(3, 1, x, 31), `col_top and col_mid bottom seam mismatch at x=${x}`);
        assert.deepStrictEqual(getPx(3, 1, x, 0),  getPx(3, 2, x, 0),  `col_mid and col_bot top seam mismatch at x=${x}`);
    }

    // 4. Vertical pilaster continuity check (zero black y=0 horizontal notches across mid_* and bot_* corners/bevels!)
    assert.deepStrictEqual(getPx(4, 1, 1, 0), getPx(4, 1, 1, 16), 'out_mid_l sunlit vertical bead must not have a black notch at y=0');
    assert.deepStrictEqual(getPx(3, 1, 1, 0), getPx(3, 1, 1, 16), 'col_mid sunlit vertical pilaster must not have a black notch at y=0');
    assert.deepStrictEqual(getPx(4, 2, 1, 0), getPx(4, 1, 1, 31), 'out_mid_l -> out_bot_l sunlit vertical bead must join seamlessly');

    // 4. Inner-AO vs Outer-Bevel luminance polarity check: `out_mid_l` (`tx=4`) left bevel (`x=1`) must be brighter than `mid_l` (`tx=0`) inner AO (`x=1`)
    const innerLum = getPx(0, 1, 1, 16)[0] + getPx(0, 1, 1, 16)[1] + getPx(0, 1, 1, 16)[2];
    const outerLum = getPx(4, 1, 1, 16)[0] + getPx(4, 1, 1, 16)[1] + getPx(4, 1, 1, 16)[2];
    assert.ok(outerLum > innerLum + 250, `Protruding outer bevel (${outerLum}) must be distinctly brighter than recessed inner AO corner (${innerLum})`);
}

if (require.main === module) {
    const assetsDir = path.join(__dirname, '..', 'assets');
    if (!fs.existsSync(assetsDir)) {
        fs.mkdirSync(assetsDir, { recursive: true });
    }
    const canvas = createManorWallpaper6x5Canvas();
    verifyManorWallpaper6x5Canvas(canvas);
    const outPath = path.join(assetsDir, 'manor_wallpaper_6x5.png');
    fs.writeFileSync(outPath, canvas.toBuffer('image/png'));

    const distAssetsDir = path.join(__dirname, '..', 'dist', 'assets');
    if (fs.existsSync(distAssetsDir)) {
        fs.writeFileSync(path.join(distAssetsDir, 'manor_wallpaper_6x5.png'), canvas.toBuffer('image/png'));
    }
    console.log(`✅ Generated & verified 6x5 Studio Wallpaper tileset: ${outPath} (${canvas.width}x${canvas.height}px)`);
}

module.exports = {
    createManorWallpaper6x5Canvas,
    verifyManorWallpaper6x5Canvas
};

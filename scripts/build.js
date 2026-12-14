/**
 * @fileoverview Production build script for TileWeaver.
 * Assembles a self-hosted, offline-capable 'dist' directory containing compiled Tailwind CSS,
 * local Phosphor icon fonts, runtime plugins, and cache-busted client web assets.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.join(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

console.log('🚀 Starting TileWeaver production build...');

// 1. Generate Favicons (including valid binary ICO) and Social Assets
console.log('🎨 Generating branding and web assets...');
try {
    execFileSync(process.execPath, [path.join(__dirname, 'generate_web_assets.js')], { cwd: ROOT_DIR, stdio: 'inherit' });
} catch (err) {
    console.warn('⚠️ Non-fatal warning during asset generation:', err.message);
}

// 2. Clean & Recreate dist/ directory
if (fs.existsSync(DIST_DIR)) {
    fs.rmSync(DIST_DIR, { recursive: true, force: true });
}
fs.mkdirSync(DIST_DIR, { recursive: true });

// 3. Copy Root Web Files
const rootFiles = [
    'index.html',
    '404.html',
    '_headers',
    'robots.txt',
    'sitemap.xml',
    'site.webmanifest',
    'favicon.ico'
];

rootFiles.forEach(file => {
    const src = path.join(ROOT_DIR, file);
    const dest = path.join(DIST_DIR, file);
    if (fs.existsSync(src)) {
        fs.copyFileSync(src, dest);
        console.log(`  ✔ Copied ${file}`);
    } else {
        console.warn(`  ⚠️ Missing root file: ${file}`);
    }
});

// 4. Recursively Copy Static Directories (excludes unused 17.33 MB sample/ bloat; includes plugins/)
const staticDirs = ['assets', 'css', 'js', 'plugins'];

function copyDirRecursive(srcDir, destDir) {
    if (!fs.existsSync(srcDir)) return;
    fs.mkdirSync(destDir, { recursive: true });

    const entries = fs.readdirSync(srcDir, { withFileTypes: true });
    for (const entry of entries) {
        const srcPath = path.join(srcDir, entry.name);
        const destPath = path.join(destDir, entry.name);

        // Skip OS metadata files and build-only Tailwind source directive file
        if (entry.name === 'desktop.ini' || entry.name === '.DS_Store' || entry.name === 'Thumbs.db' || entry.name === 'tailwind-input.css') {
            continue;
        }

        if (entry.isDirectory()) {
            copyDirRecursive(srcPath, destPath);
        } else if (entry.isFile()) {
            fs.copyFileSync(srcPath, destPath);
        }
    }
}

staticDirs.forEach(dir => {
    const src = path.join(ROOT_DIR, dir);
    const dest = path.join(DIST_DIR, dir);
    if (fs.existsSync(src)) {
        copyDirRecursive(src, dest);
        console.log(`  ✔ Copied directory: ${dir}/`);
    }
});

// 5. Compile Self-Hosted Minified Tailwind CSS Bundle
const tailwindCli = path.join(ROOT_DIR, 'node_modules', 'tailwindcss', 'lib', 'cli.js');
const tailwindInput = path.join(ROOT_DIR, 'css', 'tailwind-input.css');
const tailwindOutput = path.join(DIST_DIR, 'css', 'tailwind.min.css');

if (fs.existsSync(tailwindCli) && fs.existsSync(tailwindInput)) {
    console.log('⚡ Compiling self-hosted Tailwind CSS bundle...');
    execFileSync(
        process.execPath,
        [tailwindCli, '-c', path.join(ROOT_DIR, 'tailwind.config.js'), '-i', tailwindInput, '-o', tailwindOutput, '--minify'],
        { cwd: ROOT_DIR, stdio: 'inherit' }
    );
    const sizeKb = (fs.statSync(tailwindOutput).size / 1024).toFixed(1);
    console.log(`  ✔ Compiled dist/css/tailwind.min.css (${sizeKb} KB)`);
} else {
    throw new Error('Missing tailwindcss CLI or css/tailwind-input.css. Run npm install first.');
}

// 6. Vendor Self-Hosted Phosphor Icon Stylesheets & WOFF2/WOFF Fonts (excludes 16.5 MB IcoMoon SVG/TTF/JSON bloat)
const phosphorSrcRoot = path.join(ROOT_DIR, 'node_modules', '@phosphor-icons', 'web', 'src');
const phosphorDestRoot = path.join(DIST_DIR, 'assets', 'vendor', 'phosphor');
const phosphorWeights = ['regular', 'bold', 'fill'];

if (fs.existsSync(phosphorSrcRoot)) {
    phosphorWeights.forEach(weight => {
        const wSrc = path.join(phosphorSrcRoot, weight);
        const wDest = path.join(phosphorDestRoot, weight);
        if (!fs.existsSync(wSrc)) return;
        fs.mkdirSync(wDest, { recursive: true });

        for (const entry of fs.readdirSync(wSrc, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            if (entry.name === 'style.css') {
                let css = fs.readFileSync(path.join(wSrc, entry.name), 'utf8');
                // Keep only modern woff2 + woff @font-face sources so browsers never request omitted .ttf/.svg files
                css = css.replace(
                    /src:\s*url\("\.\/([^"]+\.woff2)"\)\s*format\("woff2"\),\s*url\("\.\/([^"]+\.woff)"\)\s*format\("woff"\)[^;]*;/g,
                    'src: url("./$1") format("woff2"), url("./$2") format("woff");'
                );
                fs.writeFileSync(path.join(wDest, entry.name), css, 'utf8');
            } else if (entry.name.endsWith('.woff2') || entry.name.endsWith('.woff')) {
                fs.copyFileSync(path.join(wSrc, entry.name), path.join(wDest, entry.name));
            }
        }
    });
    console.log(`  ✔ Vendored Phosphor Icons (${phosphorWeights.join(', ')}) WOFF2/WOFF + CSS into dist/assets/vendor/phosphor/`);
} else {
    throw new Error('Missing @phosphor-icons/web in node_modules. Run npm install first.');
}

// 7. Synchronize Project Version, Self-Hosted Stylesheets & Cache-Busting Query Strings
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
const version = pkg.version || '3.3.3';
const versionTag = version.startsWith('v') ? version : `v${version}`;

function rewriteHtmlForSelfHostedDist(htmlPath) {
    if (!fs.existsSync(htmlPath)) return;
    let content = fs.readFileSync(htmlPath, 'utf8');

    // Replace runtime CDN scripts with self-hosted compiled CSS & local Phosphor icon fonts
    content = content.replace(
        /<script\s+src="https:\/\/cdn\.tailwindcss\.com"><\/script>/g,
        `<link rel="stylesheet" href="css/tailwind.min.css?v=${version}">`
    );
    content = content.replace(
        /<script\s+src="https:\/\/unpkg\.com\/@phosphor-icons\/web"><\/script>/g,
        [
            `<link rel="stylesheet" href="assets/vendor/phosphor/regular/style.css?v=${version}">`,
            `    <link rel="stylesheet" href="assets/vendor/phosphor/bold/style.css?v=${version}">`,
            `    <link rel="stylesheet" href="assets/vendor/phosphor/fill/style.css?v=${version}">`
        ].join('\n')
    );

    // Append ?v=${version} cache-busting query strings to local CSS and JS assets
    content = content.replace(
        /(<link\s+rel="stylesheet"\s+href="css\/styles\.css)(")/g,
        `$1?v=${version}$2`
    );
    content = content.replace(
        /(<script\s+src="(?:js|plugins)\/[^"?]+\.js)(")/g,
        `$1?v=${version}$2`
    );

    // Stamp softwareVersion & header badge
    content = content.replace(/"softwareVersion":\s*"[^"]*"/g, `"softwareVersion": "${version}"`);
    content = content.replace(/(<span\s+id="app-header-version"[^>]*>)([^<]*)(<\/span>)/g, `$1${versionTag}$3`);

    fs.writeFileSync(htmlPath, content, 'utf8');
}

rewriteHtmlForSelfHostedDist(path.join(DIST_DIR, 'index.html'));
rewriteHtmlForSelfHostedDist(path.join(DIST_DIR, '404.html'));
console.log(`  ✔ Rewrote dist/index.html & dist/404.html for 100% self-hosted assets (?v=${version})`);

const distConstants = path.join(DIST_DIR, 'js', 'constants.js');
if (fs.existsSync(distConstants)) {
    let content = fs.readFileSync(distConstants, 'utf8');
    content = content.replace(/let appReleaseVersion = '[^']*';/, `let appReleaseVersion = '${version}';`);
    fs.writeFileSync(distConstants, content, 'utf8');
    console.log(`  ✔ Injected project version ${version} into dist/js/constants.js`);
}

const distSitemap = path.join(DIST_DIR, 'sitemap.xml');
if (fs.existsSync(distSitemap)) {
    const buildDate = new Date().toISOString().slice(0, 10);
    let sitemapContent = fs.readFileSync(distSitemap, 'utf8');
    sitemapContent = sitemapContent.replace(/<lastmod>[^<]*<\/lastmod>/g, `<lastmod>${buildDate}</lastmod>`);
    fs.writeFileSync(distSitemap, sitemapContent, 'utf8');
    console.log(`  ✔ Updated dist/sitemap.xml <lastmod> to ${buildDate}`);
}

// 8. Ensure legacy _redirects is purged if present from cache
const legacyRedirects = path.join(DIST_DIR, '_redirects');
if (fs.existsSync(legacyRedirects)) {
    fs.unlinkSync(legacyRedirects);
}

// 9. Audit dist size and file count
let totalFiles = 0;
let totalBytes = 0;
function countFiles(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            countFiles(fullPath);
        } else {
            totalFiles++;
            totalBytes += fs.statSync(fullPath).size;
        }
    }
}
countFiles(DIST_DIR);

const totalMb = (totalBytes / (1024 * 1024)).toFixed(2);
console.log(`✨ Build complete! Bundled ${totalFiles} production web assets (${totalMb} MB) into 'dist/'.`);

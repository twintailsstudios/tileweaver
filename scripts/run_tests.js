/**
 * @fileoverview Unified Cross-Platform Automated Test Runner for TileWeaver
 * Discovers and executes `scripts/audit_index_html.js` and every `scripts/test_*.js`
 * suite in isolated Node child processes with per-suite timing and summary reporting.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.join(__dirname, '..');
const SCRIPTS_DIR = __dirname;

const filterArg = (process.argv[2] || '').trim().toLowerCase();

const allSuites = [
    'audit_index_html.js',
    ...fs.readdirSync(SCRIPTS_DIR)
        .filter(f => f.startsWith('test_') && f.endsWith('.js'))
        .sort()
].filter(f => !filterArg || f.toLowerCase().includes(filterArg));

console.log('===============================================================');
console.log(`🚀 TILEWEAVER UNIFIED TEST RUNNER (${allSuites.length} suites)`);
console.log('===============================================================');

const results = [];
let failedCount = 0;
const totalStart = Date.now();

for (let i = 0; i < allSuites.length; i++) {
    const suite = allSuites[i];
    const suitePath = path.join(SCRIPTS_DIR, suite);
    const start = Date.now();
    process.stdout.write(`[${String(i + 1).padStart(2, '0')}/${String(allSuites.length).padStart(2, '0')}] ${suite.padEnd(46, '.')} `);

    try {
        execFileSync(process.execPath, [suitePath], {
            cwd: ROOT_DIR,
            stdio: 'pipe',
            maxBuffer: 16 * 1024 * 1024
        });
        const elapsed = Date.now() - start;
        console.log(`PASS (${elapsed}ms)`);
        results.push({ suite, status: 'PASS', elapsed });
    } catch (err) {
        const elapsed = Date.now() - start;
        failedCount++;
        console.log(`FAIL (${elapsed}ms)`);
        const stdout = err.stdout ? err.stdout.toString('utf8') : '';
        const stderr = err.stderr ? err.stderr.toString('utf8') : '';
        console.error('\n--- SUITE FAILURE OUTPUT (' + suite + ') ---');
        if (stdout) console.error(stdout.slice(-3000));
        if (stderr) console.error(stderr.slice(-3000));
        console.error('--------------------------------------------\n');
        results.push({ suite, status: 'FAIL', elapsed });
    }
}

const totalElapsed = ((Date.now() - totalStart) / 1000).toFixed(2);
console.log('===============================================================');
if (failedCount === 0) {
    console.log(`✅ ALL ${results.length}/${allSuites.length} SUITES PASSED in ${totalElapsed}s!`);
    console.log('===============================================================');
    process.exit(0);
} else {
    console.error(`❌ ${failedCount} OF ${allSuites.length} SUITES FAILED (${totalElapsed}s)`);
    results.filter(r => r.status === 'FAIL').forEach(r => console.error(`  - ${r.suite}`));
    console.log('===============================================================');
    process.exit(1);
}

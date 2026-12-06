#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const child_process = require('child_process');

const { readAsarLayout, patchAsarArchive, validateAsarCandidate } = require('./src/asar_patcher');
const {
    PRELOAD_SIG_START,
    cleanPreloadJs,
    patchPreloadJs,
    cleanUtilsJs,
    patchUtilsJs
} = require('./src/main_patch');
const {
    BADGE_PRELOAD_SIG_START,
    cleanBadgePreloadJs,
    patchBadgePreloadJs,
    cleanBadgeUtilsJs,
    patchBadgeUtilsJs
} = require('./src/badge_main_patch');

// Ensure common macOS tool paths are present when invoked from Finder/.command
if (process.platform === 'darwin') {
    let realHome = os.homedir();
    if (process.env.SUDO_USER && process.env.SUDO_USER !== 'root') {
        const sudoHome = path.join('/Users', process.env.SUDO_USER);
        if (fs.existsSync(sudoHome)) realHome = sudoHome;
    }
    const extraPaths = [
        '/usr/local/bin',
        '/opt/homebrew/bin',
        '/opt/homebrew/sbin',
        path.join(realHome, '.local', 'bin')
    ];
    const currentPaths = (process.env.PATH || '').split(':');
    for (const p of extraPaths) {
        if (!currentPaths.includes(p) && fs.existsSync(p)) {
            currentPaths.unshift(p);
        }
    }
    process.env.PATH = currentPaths.join(':');
}

function sleepSync(ms) {
    try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    } catch (_e) {
        const start = Date.now();
        while (Date.now() - start < ms) {}
    }
}

function spawnCommandSync(cmd, args) {
    const res = child_process.spawnSync(cmd, args, { encoding: 'utf8', stdio: 'pipe', env: { ...process.env } });
    if (res.error) return { success: false, stdout: res.stdout || '', stderr: res.error.message };
    return { success: res.status === 0, stdout: res.stdout || '', stderr: res.stderr || '' };
}

function checkIfAppIsRunning() {
    try {
        if (process.platform === 'win32') {
            const stdout = child_process.execSync('tasklist /fi "imagename eq Antigravity.exe" /nh', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            return stdout.toLowerCase().includes('antigravity.exe');
        }
        if (process.platform === 'darwin') {
            const stdout = child_process.execSync('pgrep -x Antigravity || pgrep -f "/Antigravity\\.app/Contents/MacOS/Antigravity"', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            return stdout.trim().length > 0;
        }
    } catch (_e) {}
    return false;
}

function closeAntigravityProcesses() {
    console.log('[1] Closing running Antigravity processes...');
    try {
        if (process.platform === 'win32') {
            child_process.execSync('taskkill /im Antigravity.exe >nul 2>nul');
        } else {
            child_process.execSync('killall -TERM Antigravity >/dev/null 2>&1; pkill -TERM -x Antigravity >/dev/null 2>&1');
        }
    } catch (_e) {}

    const waitStart = Date.now();
    while (Date.now() - waitStart < 2500) {
        sleepSync(250);
        if (!checkIfAppIsRunning()) break;
    }

    try {
        if (process.platform === 'win32') {
            child_process.execSync('taskkill /f /im Antigravity.exe /t >nul 2>nul');
        } else {
            child_process.execSync('killall Antigravity >/dev/null 2>&1; killall "Antigravity Helper" >/dev/null 2>&1; pkill -x Antigravity >/dev/null 2>&1');
        }
    } catch (_e) {}
    sleepSync(1000);
}

function detectInstallationDir(manualDir) {
    if (manualDir) {
        if (!fs.existsSync(manualDir)) {
            console.error(`[Error] Specified path does not exist: ${manualDir}`);
            process.exit(1);
        }
        let resolved = path.resolve(manualDir);
        if (fs.statSync(resolved).isFile() && /app\.asar$/i.test(resolved)) {
            resolved = path.dirname(resolved);
        }
        return resolved;
    }

    const candidates = [];
    const seen = new Set();
    const addCandidate = (c) => {
        if (!c) return;
        const norm = path.resolve(c);
        const key = norm.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            candidates.push(norm);
        }
    };

    const hasAsar = (dir) => (
        fs.existsSync(path.join(dir, 'resources', 'app.asar')) ||
        fs.existsSync(path.join(dir, 'Contents', 'Resources', 'app.asar')) ||
        fs.existsSync(path.join(dir, 'app.asar'))
    );

    if (process.platform === 'win32') {
        addCandidate(process.env.ANTIGRAVITY_INSTALL_DIR);
        addCandidate(process.env.ANTIGRAVITY_HOME);
        const registryRoots = [
            'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
            'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall',
            'HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall'
        ];
        for (const root of registryRoots) {
            try {
                const output = child_process.execFileSync('cmd', ['/d', '/u', '/c', `reg query "${root}" /s /f Antigravity /d`], { encoding: 'utf16le', stdio: 'pipe' });
                for (const line of output.split(/\r?\n/)) {
                    const match = line.match(/^\s*(InstallLocation|DisplayIcon)\s+REG_\w+\s+(.+)$/i);
                    if (!match) continue;
                    let value = match[2].trim().replace(/,-?\d+$/, '').trim().replace(/^"|"$/g, '');
                    if (/Antigravity\.exe$/i.test(value)) value = path.dirname(value);
                    addCandidate(value);
                }
            } catch (_e) {}
        }
        for (const drive of ['C', 'D', 'E', 'F']) {
            addCandidate(`${drive}:\\Programs\\Antigravity`);
            addCandidate(`${drive}:\\Antigravity`);
        }
        addCandidate('C:\\Program Files\\Antigravity');
        if (process.env.LOCALAPPDATA) {
            addCandidate(path.join(process.env.LOCALAPPDATA, 'Programs', 'antigravity'));
        }
    } else if (process.platform === 'darwin') {
        addCandidate('/Applications/Antigravity.app');
        if (process.env.HOME) addCandidate(path.join(process.env.HOME, 'Applications', 'Antigravity.app'));
        if (process.env.SUDO_USER && process.env.SUDO_USER !== 'root') {
            addCandidate(path.join('/Users', process.env.SUDO_USER, 'Applications', 'Antigravity.app'));
        }
    }

    for (const dir of candidates) {
        if (fs.existsSync(dir) && hasAsar(dir)) {
            console.log(`[Detect] Found Antigravity at: ${dir}`);
            return dir;
        }
    }
    console.error('[Error] Antigravity installation not found. Please specify --install-dir <path>.');
    process.exit(1);
}

function resolveResourcesDir(installDir) {
    if (fs.existsSync(path.join(installDir, 'resources', 'app.asar'))) return path.join(installDir, 'resources');
    if (fs.existsSync(path.join(installDir, 'Contents', 'Resources', 'app.asar'))) return path.join(installDir, 'Contents', 'Resources');
    if (fs.existsSync(path.join(installDir, 'app.asar'))) return installDir;
    console.error(`[Error] Could not find app.asar under: ${installDir}`);
    process.exit(1);
}

function resolveMacAppBundle(dir) {
    let current = path.resolve(dir);
    for (let i = 0; i < 10; i++) {
        if (current.endsWith('.app') || fs.existsSync(path.join(current, 'Contents', 'MacOS'))) return current;
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return null;
}

function resignAppOnMac(resourcesDir) {
    if (process.platform !== 'darwin') return true;
    const targetApp = resolveMacAppBundle(resourcesDir);
    if (!targetApp || !fs.existsSync(path.join(targetApp, 'Contents', 'Info.plist'))) return true;

    const plistPath = path.join(targetApp, 'Contents', 'Info.plist');
    const asarPath = path.join(targetApp, 'Contents', 'Resources', 'app.asar');
    if (fs.existsSync(plistPath) && fs.existsSync(asarPath)) {
        const plistContent = fs.readFileSync(plistPath, 'utf8');
        if (plistContent.includes('ElectronAsarIntegrity')) {
            const asarBuf = fs.readFileSync(asarPath);
            const headerStrSize = asarBuf.readUInt32LE(12);
            const headerHash = crypto.createHash('sha256').update(asarBuf.subarray(16, 16 + headerStrSize)).digest('hex');
            const integrityRegex = /(<key>ElectronAsarIntegrity<\/key>[\s\S]*?<key>Resources\/app\.asar<\/key>\s*<dict>(?:(?!<\/dict>)[\s\S])*?<key>hash<\/key>\s*<string>)[a-fA-F0-9]{64}(<\/string>)/;
            if (!integrityRegex.test(plistContent)) {
                console.error('[Error] Unrecognized ElectronAsarIntegrity format in Info.plist.');
                return false;
            }
            const updatedPlist = plistContent.replace(integrityRegex, `$1${headerHash}$2`);
            if (updatedPlist !== plistContent) {
                fs.writeFileSync(plistPath, updatedPlist, 'utf8');
                console.log('[macOS] Updated ElectronAsarIntegrity hash in Info.plist.');
            }
        }
    }

    spawnCommandSync('xattr', ['-cr', targetApp]);
    console.log(`[macOS] Ad-hoc deep signing: ${targetApp} ...`);
    const signRes = spawnCommandSync('codesign', ['--force', '--deep', '--sign', '-', targetApp]);
    if (!signRes.success) {
        console.error(`[Error] codesign failed:\n${signRes.stderr}\n${signRes.stdout}`);
        return false;
    }
    console.log('[macOS] Re-signing succeeded.');
    return true;
}

function ensureWritePermission(targetDir) {
    if (process.platform === 'win32') {
        const probe = path.join(targetDir, `.ag-snow-write-${process.pid}.tmp`);
        try {
            fs.writeFileSync(probe, '');
            fs.unlinkSync(probe);
            return true;
        } catch (err) {
            return !(err && (err.code === 'EPERM' || err.code === 'EACCES'));
        }
    }
    if (process.platform !== 'darwin') return true;
    try {
        fs.accessSync(targetDir, fs.constants.W_OK);
        return true;
    } catch (_e) {
        if (process.getuid && process.getuid() !== 0) {
            console.log('[macOS] Elevating with sudo to modify /Applications/Antigravity.app ...');
            const res = child_process.spawnSync('sudo', [process.execPath, ...process.argv.slice(1)], { stdio: 'inherit' });
            process.exit(res.status || 0);
        }
        return false;
    }
}

function replaceFileWithRetry(srcPath, destPath) {
    let lastErr;
    for (let i = 0; i < 10; i++) {
        try {
            fs.renameSync(srcPath, destPath);
            return;
        } catch (err) {
            lastErr = err;
            if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') {
                sleepSync(400);
                continue;
            }
            throw err;
        }
    }
    throw lastErr;
}

function applyPatch(resourcesDir, opts) {
    const { uninstall, withSnow, withBadge } = opts;
    const asarPath = path.join(resourcesDir, 'app.asar');
    const bakPath = path.join(resourcesDir, 'app.asar.snow.bak');
    const originalLive = fs.readFileSync(asarPath);
    const hasPatchedBefore = originalLive.includes(Buffer.from(PRELOAD_SIG_START, 'utf8'))
        || originalLive.includes(Buffer.from(BADGE_PRELOAD_SIG_START, 'utf8'));

    const buildDir = fs.mkdtempSync(path.join(resourcesDir, '.ag-snow-'));
    try {
        const sourceArchive = path.join(buildDir, 'source.asar');
        const candidatePath = path.join(buildDir, 'candidate.asar');
        fs.writeFileSync(sourceArchive, originalLive);

        const snowRuntime = withSnow ? fs.readFileSync(path.join(__dirname, 'src', 'snow_runtime.js'), 'utf8') : '';
        const badgeRuntime = withBadge ? fs.readFileSync(path.join(__dirname, 'src', 'badge_runtime.js'), 'utf8') : '';

        const modifierMap = new Map([
            ['dist/preload.js', (content) => {
                let out = content;
                if (withSnow) out = uninstall ? cleanPreloadJs(out) : patchPreloadJs(out, snowRuntime);
                if (withBadge) out = uninstall ? cleanBadgePreloadJs(out) : patchBadgePreloadJs(out, badgeRuntime);
                return out;
            }],
            ['dist/utils.js', (content) => {
                let out = content;
                if (withSnow) out = uninstall ? cleanUtilsJs(out) : patchUtilsJs(out);
                if (withBadge) out = uninstall ? cleanBadgeUtilsJs(out) : patchBadgeUtilsJs(out);
                return out;
            }]
        ]);

        const modsLabel = [withSnow ? 'snow' : '', withBadge ? 'badge' : ''].filter(Boolean).join(' + ');
        console.log(uninstall ? `[Patch] Removing [${modsLabel}] from app.asar...` : `[Patch] Injecting [${modsLabel}] into app.asar...`);
        const modifiedFiles = patchAsarArchive(sourceArchive, candidatePath, modifierMap);
        if (!modifiedFiles.has('dist/preload.js') || !modifiedFiles.has('dist/utils.js')) {
            throw new Error('Could not find dist/preload.js or dist/utils.js inside app.asar');
        }

        const requiredSig = uninstall ? null : (withSnow ? PRELOAD_SIG_START : BADGE_PRELOAD_SIG_START);
        validateAsarCandidate(
            sourceArchive,
            candidatePath,
            ['dist/preload.js', 'dist/utils.js'],
            requiredSig
        );

        // Syntax check every modified JS file using Node itself
        for (const [relPath, buf] of modifiedFiles.entries()) {
            const checkFile = path.join(buildDir, path.basename(relPath));
            fs.writeFileSync(checkFile, buf);
            child_process.execFileSync(process.execPath, ['--check', checkFile], { stdio: 'pipe' });
        }

        const macBundle = process.platform === 'darwin' ? resolveMacAppBundle(resourcesDir) : null;
        const plistPath = macBundle ? path.join(macBundle, 'Contents', 'Info.plist') : null;
        const plistBackup = plistPath && fs.existsSync(plistPath) ? fs.readFileSync(plistPath) : null;

        if (!uninstall && !hasPatchedBefore && !fs.existsSync(bakPath)) {
            fs.writeFileSync(bakPath, originalLive);
        }

        replaceFileWithRetry(candidatePath, asarPath);

        if (!resignAppOnMac(resourcesDir)) {
            fs.writeFileSync(asarPath, originalLive);
            if (plistBackup && plistPath) fs.writeFileSync(plistPath, plistBackup);
            return false;
        }

        console.log(uninstall ? `[OK] Uninstalled [${modsLabel}] cleanly!` : `[OK] Installed [${modsLabel}] successfully!`);
        return true;
    } catch (err) {
        console.error(`[Error] ${err.message}`);
        return false;
    } finally {
        try { fs.rmSync(buildDir, { recursive: true, force: true }); } catch (_e) {}
    }
}

function restartApp(installDir) {
    try {
        if (process.platform === 'win32') {
            const exePath = path.join(installDir, 'Antigravity.exe');
            if (!fs.existsSync(exePath)) return;
            const child = child_process.spawn(exePath, [], { detached: true, stdio: 'ignore' });
            child.unref();
            console.log('[Launch] Restarted Antigravity.');
        } else if (process.platform === 'darwin') {
            const bundle = resolveMacAppBundle(installDir);
            if (!bundle) return;
            if (process.env.SUDO_USER && process.env.SUDO_USER !== 'root') {
                spawnCommandSync('sudo', ['-u', process.env.SUDO_USER, 'open', bundle]);
            } else {
                spawnCommandSync('open', [bundle]);
            }
            console.log('[Launch] Restarted Antigravity.');
        }
    } catch (e) {
        console.warn(`[Warn] Failed to restart Antigravity automatically: ${e.message}`);
    }
}

function main() {
    const args = process.argv.slice(2);
    let uninstall = false;
    let noKill = false;
    let noRestart = false;
    let manualDir = '';
    let withSnow = true;
    let withBadge = true;

    for (let i = 0; i < args.length; i++) {
        if (args[i] === '--uninstall' || args[i] === '--remove') uninstall = true;
        else if (args[i] === '--no-kill') noKill = true;
        else if (args[i] === '--no-restart') noRestart = true;
        else if (args[i] === '--snow-only' || args[i] === '--no-badge') { withSnow = true; withBadge = false; }
        else if (args[i] === '--badge-only' || args[i] === '--no-snow') { withSnow = false; withBadge = true; }
        else if (args[i] === '--install-dir' && args[i + 1]) manualDir = args[++i];
        else if (args[i].startsWith('--install-dir=')) manualDir = args[i].slice('--install-dir='.length);
        else if (args[i] === '--help' || args[i] === '-h') {
            console.log('Usage: node install.js [--snow-only | --badge-only] [--uninstall] [--install-dir <path>] [--no-kill] [--no-restart]');
            process.exit(0);
        }
    }

    const installDir = detectInstallationDir(manualDir);
    const resourcesDir = resolveResourcesDir(installDir);

    if (!ensureWritePermission(resourcesDir)) {
        console.error('[Error] Insufficient write permission. Please run as Administrator / sudo.');
        process.exit(1);
    }

    const wasRunning = checkIfAppIsRunning();
    if (!noKill && wasRunning) {
        closeAntigravityProcesses();
    }

    const ok = applyPatch(resourcesDir, { uninstall, withSnow, withBadge });
    if (!ok) process.exit(1);

    if (wasRunning && !noKill && !noRestart) {
        restartApp(installDir);
    }
}

main();

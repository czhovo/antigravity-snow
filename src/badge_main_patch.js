const BADGE_MAIN_SIG_START = '/* --- ANTIGRAVITY BADGE MAIN START --- */';
const BADGE_MAIN_SIG_END = '/* --- ANTIGRAVITY BADGE MAIN END --- */';

const BADGE_PRELOAD_SIG_START = '/* --- ANTIGRAVITY BADGE RUNTIME START --- */';
const BADGE_PRELOAD_SIG_END = '/* --- ANTIGRAVITY BADGE RUNTIME END --- */';

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanBlock(content, sigStart, sigEnd) {
    const regex = new RegExp('(?:\\r?\\n;)?\\r?\\n?\\s*' + escapeRegExp(sigStart) + '[\\s\\S]*?' + escapeRegExp(sigEnd), 'g');
    return content.replace(regex, '');
}

function cleanBadgePreloadJs(content) {
    return cleanBlock(content, BADGE_PRELOAD_SIG_START, BADGE_PRELOAD_SIG_END);
}

function patchBadgePreloadJs(content, runtimeSource) {
    const cleaned = cleanBadgePreloadJs(content);
    const wrapped = `${BADGE_PRELOAD_SIG_START}\n${runtimeSource}\n${BADGE_PRELOAD_SIG_END}`;
    return `${cleaned}\n;\n${wrapped}`;
}

function cleanBadgeUtilsJs(content) {
    return cleanBlock(content, BADGE_MAIN_SIG_START, BADGE_MAIN_SIG_END);
}

function patchBadgeUtilsJs(utilsContent) {
    const cleaned = cleanBadgeUtilsJs(utilsContent);
    const targetStr = "hubContents.on('will-navigate', guardExternalNavigation);";
    const idx = cleaned.indexOf(targetStr);
    if (idx === -1) {
        throw new Error('Could not locate injection anchor in dist/utils.js for badge');
    }

    const badgeMainJs = `${BADGE_MAIN_SIG_START}
    if (!globalThis.__agBadgeStatusIpcRegistered && electron_1 && electron_1.ipcMain && typeof electron_1.ipcMain.handle === 'function') {
        globalThis.__agBadgeStatusIpcRegistered = true;
        try {
            const fsMod = require('fs');
            const pathMod = require('path');
            const osMod = require('os');
            const cpMod = require('child_process');
            const baseDir = pathMod.join(osMod.homedir(), '.gemini', 'antigravity');
            const convDir = pathMod.join(baseDir, 'conversations');
            const brainDir = pathMod.join(baseDir, 'brain');
            const badgeCache = new Map();
            const badgeInFlight = new Map();
            const cpCache = new Map();

            const readVarint = (buf, pos) => {
                let res = 0n;
                let shift = 0n;
                while (pos < buf.length) {
                    const b = BigInt(buf[pos++]);
                    res |= (b & 0x7fn) << shift;
                    if ((b & 0x80n) === 0n) return [Number(res), pos];
                    shift += 7n;
                    if (shift > 63n) return [0, buf.length];
                }
                return [0, buf.length];
            };

            const iterPbFields = (buf, cb) => {
                let pos = 0;
                const n = buf.length;
                while (pos < n) {
                    const [tag, p1] = readVarint(buf, pos);
                    pos = p1;
                    const fn = tag >>> 3;
                    const wt = tag & 7;
                    if (!fn || wt > 5) break;
                    if (wt === 0) {
                        const [val, p2] = readVarint(buf, pos);
                        pos = p2;
                        cb(fn, 0, val);
                    } else if (wt === 1) {
                        if (pos + 8 > n) break;
                        pos += 8;
                    } else if (wt === 2) {
                        const [ln, p2] = readVarint(buf, pos);
                        pos = p2;
                        if (ln < 0 || pos + ln > n) break;
                        const sub = buf.subarray(pos, pos + ln);
                        pos += ln;
                        cb(fn, 2, sub);
                    } else if (wt === 5) {
                        if (pos + 4 > n) break;
                        pos += 4;
                    } else {
                        break;
                    }
                }
            };

            const parseGenMetaForBadge = (buf) => {
                let f1Buf = null;
                iterPbFields(buf, (fn, wt, val) => {
                    if (fn === 1 && wt === 2) f1Buf = val;
                });
                if (!f1Buf) return null;
                let inputTokens = 0;
                let outputTokens = 0;
                let cacheReadTokens = 0;
                let ctxTokens = 0;
                let ctxLimit = 524288;
                iterPbFields(f1Buf, (fn, wt, val) => {
                    if (wt !== 2) return;
                    if (fn === 4) {
                        iterPbFields(val, (ufn, uwt, uval) => {
                            if (uwt !== 0) return;
                            if (ufn === 2) inputTokens = uval;
                            else if (ufn === 3) outputTokens = uval;
                            else if (ufn === 5) cacheReadTokens = uval;
                        });
                    } else if (fn === 9) {
                        iterPbFields(val, (cfn, cwt, cval) => {
                            if (cfn === 10 && cwt === 2) {
                                iterPbFields(cval, (kfn, kwt, kval) => {
                                    if (kwt !== 0) return;
                                    if (kfn === 1) ctxTokens = kval;
                                    else if (kfn === 4 && kval > 0) ctxLimit = kval;
                                });
                            }
                        });
                    }
                });
                if (ctxTokens <= 0 && outputTokens <= 0 && inputTokens <= 0 && cacheReadTokens <= 0) return null;
                const effCtx = ctxTokens > 0 ? ctxTokens : (inputTokens + cacheReadTokens);
                const effLimit = (ctxLimit > 0 && ctxLimit !== 1048576) ? ctxLimit : 524288;
                const limitLabel = effLimit >= 1000000
                    ? Math.round(effLimit / 1000000) + 'M'
                    : Math.round(effLimit / 1024) + 'K';
                const pct = effLimit > 0 ? Math.min(100, Math.round((effCtx / effLimit) * 1000) / 10) : 0;
                const uncached = Math.max(0, inputTokens - cacheReadTokens);
                return {
                    ctx_tokens: effCtx,
                    limit_val: effLimit,
                    limit_label: limitLabel,
                    pct,
                    turn_cached: cacheReadTokens,
                    turn_uncached: uncached,
                    turn_output: outputTokens
                };
            };

            let nodeSqliteMod = undefined;
            const getNodeSqlite = () => {
                if (nodeSqliteMod !== undefined) return nodeSqliteMod;
                try { nodeSqliteMod = require('node:sqlite'); } catch (_e) { nodeSqliteMod = null; }
                return nodeSqliteMod;
            };

            const pyReadScript = "import sqlite3,sys,base64,json;c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True,timeout=2);rs=c.execute('SELECT idx,data FROM gen_metadata ORDER BY idx DESC LIMIT 3').fetchall();c.close();print(json.dumps([{'idx':r[0],'b64':base64.b64encode(r[1]).decode('ascii')} for r in rs if r and r[1]]))";

            const queryLatestBadgeMeta = (dbPath) => new Promise((resolve) => {
                const pick = (rows) => {
                    for (const row of rows || []) {
                        if (!row || !row.buf) continue;
                        const parsed = parseGenMetaForBadge(row.buf);
                        if (parsed) {
                            parsed.idx = Number(row.idx || 0);
                            return parsed;
                        }
                    }
                    return null;
                };
                const nsq = getNodeSqlite();
                if (nsq && typeof nsq.DatabaseSync === 'function') {
                    let db = null;
                    try {
                        db = new nsq.DatabaseSync(dbPath, { readOnly: true });
                        const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 3').all();
                        db.close();
                        db = null;
                        return resolve(pick((rows || []).map((r) => ({ idx: r.idx, buf: r.data ? Buffer.from(r.data) : null }))));
                    } catch (_ne) {
                        if (db) { try { db.close(); } catch (_ce) {} }
                    }
                }
                const pyCmd = process.platform === 'win32' ? 'python' : 'python3';
                try {
                    cpMod.execFile(pyCmd, ['-c', pyReadScript, dbPath], { windowsHide: true, timeout: 4000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
                        if (err || !stdout) return resolve(null);
                        try {
                            const arr = JSON.parse(String(stdout).trim());
                            return resolve(pick((arr || []).map((o) => ({ idx: o.idx, buf: o.b64 ? Buffer.from(o.b64, 'base64') : null }))));
                        } catch (_je) { return resolve(null); }
                    });
                } catch (_pe) { resolve(null); }
            });

            const readCompactionTail = (cid, effLimit) => {
                try {
                    const tp = pathMod.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
                    if (!fsMod.existsSync(tp)) return { sig: '0', compacted: false, est_ctx: 0, pct: 0 };
                    const st = fsMod.statSync(tp);
                    const tSig = st.mtimeMs + ':' + st.size;
                    const cached = cpCache.get(cid);
                    let cpInfo = null;
                    if (cached && cached.sig === tSig) {
                        cpInfo = cached.cpInfo;
                    } else {
                        const readSize = Math.min(st.size, 65536);
                        const buf = Buffer.alloc(readSize);
                        const fd = fsMod.openSync(tp, 'r');
                        try { fsMod.readSync(fd, buf, 0, readSize, Math.max(0, st.size - readSize)); } finally { fsMod.closeSync(fd); }
                        const lines = buf.toString('utf8').split('\\n');
                        let lastPlannerIdx = -1;
                        let lastCheckpoint = null;
                        for (const ln of lines) {
                            const s = ln.trim();
                            if (!s || s[0] !== '{') continue;
                            let obj = null;
                            try { obj = JSON.parse(s); } catch (_pe) { continue; }
                            const t = obj && obj.type;
                            const si = Number(obj && obj.step_index);
                            const stStr = String(obj && obj.status || '');
                            if (t === 'PLANNER_RESPONSE' && ('input_tokens' in obj || 'output_tokens' in obj)) {
                                if (!Number.isNaN(si) && si > lastPlannerIdx) lastPlannerIdx = si;
                            } else if (t === 'CHECKPOINT' && stStr === 'DONE') {
                                lastCheckpoint = { step_index: Number.isNaN(si) ? 0 : si, output_tokens: Number(obj.output_tokens || 0) };
                            }
                        }
                        if (lastCheckpoint && lastCheckpoint.step_index > lastPlannerIdx) cpInfo = lastCheckpoint;
                        cpCache.set(cid, { sig: tSig, cpInfo });
                        if (cpCache.size > 40) cpCache.delete(cpCache.keys().next().value);
                    }
                    if (cpInfo) {
                        const lim = (effLimit && effLimit > 0 && effLimit !== 1048576) ? effLimit : 524288;
                        const estCtx = 18000 + Number(cpInfo.output_tokens || 0);
                        const pct = Math.min(100, Math.round((estCtx / lim) * 1000) / 10);
                        return { sig: tSig, compacted: true, est_ctx: estCtx, pct };
                    }
                    return { sig: tSig, compacted: false, est_ctx: 0, pct: 0 };
                } catch (_ce) {
                    return { sig: '0', compacted: false, est_ctx: 0, pct: 0 };
                }
            };

            const broadcastBadgeUpdate = (convId) => {
                try {
                    const wins = electron_1.BrowserWindow ? electron_1.BrowserWindow.getAllWindows() : [];
                    for (const w of wins) {
                        if (w && !w.isDestroyed() && w.webContents) {
                            w.webContents.send('ag-badge-status:updated', { convId });
                        }
                    }
                } catch (_be) {}
            };

            try {
                if (!globalThis.__agBadgeConvWatcher && fsMod.existsSync(convDir)) {
                    const timers = new Map();
                    globalThis.__agBadgeConvWatcher = fsMod.watch(convDir, (_evtType, fname) => {
                        if (!fname) return;
                        const m = String(fname).match(/^([0-9a-f-]{36})\\.db(?:-wal)?$/i);
                        if (!m) return;
                        const cid = m[1].toLowerCase();
                        const prev = timers.get(cid);
                        if (prev) clearTimeout(prev);
                        timers.set(cid, setTimeout(() => {
                            timers.delete(cid);
                            broadcastBadgeUpdate(cid);
                        }, 300));
                    });
                }
            } catch (_we) {}

            electron_1.ipcMain.handle('ag-badge-status:read', async (_event, activeConvId) => {
                try {
                    const cid = (typeof activeConvId === 'string' && /^[0-9a-f-]{36}$/i.test(activeConvId.trim()))
                        ? activeConvId.trim().toLowerCase()
                        : '';
                    if (!cid) return null;
                    const dbPath = pathMod.join(convDir, cid + '.db');
                    if (!fsMod.existsSync(dbPath)) return null;
                    const walPath = dbPath + '-wal';
                    let dbSt = null;
                    let walSt = null;
                    try { dbSt = fsMod.statSync(dbPath); } catch (_s1) {}
                    try { if (fsMod.existsSync(walPath)) walSt = fsMod.statSync(walPath); } catch (_s2) {}
                    if (!dbSt) return null;
                    const cpState = readCompactionTail(cid, 524288);
                    const dbSig = dbSt.mtimeMs + ':' + dbSt.size + ':' + (walSt ? (walSt.mtimeMs + ':' + walSt.size) : '0');
                    const sig = dbSig + '|' + cpState.sig;
                    const cached = badgeCache.get(cid);
                    const attachCp = (baseRes) => {
                        if (!baseRes) return null;
                        const out = Object.assign({}, baseRes, { conversation_id: cid });
                        const cp = readCompactionTail(cid, out.limit_val || 524288);
                        if (cp.compacted) {
                            out.compacted = true;
                            out.ctx_tokens = cp.est_ctx;
                            out.pct = cp.pct;
                        } else {
                            out.compacted = false;
                        }
                        return out;
                    };
                    if (cached && cached.sig === sig) return cached.result;
                    if (cached && cached.dbSig === dbSig && cached.result) {
                        const updated = attachCp(cached.result);
                        badgeCache.set(cid, { sig, dbSig, result: updated, queriedAt: cached.queriedAt || Date.now() });
                        return updated;
                    }
                    if (badgeInFlight.has(cid)) return await badgeInFlight.get(cid);
                    const p = queryLatestBadgeMeta(dbPath).then((res) => {
                        badgeInFlight.delete(cid);
                        if (res) {
                            const enriched = attachCp(res);
                            badgeCache.set(cid, { sig, dbSig, result: enriched, queriedAt: Date.now() });
                            if (badgeCache.size > 40) badgeCache.delete(badgeCache.keys().next().value);
                            return enriched;
                        }
                        return cached ? attachCp(cached.result) : null;
                    }).catch(() => {
                        badgeInFlight.delete(cid);
                        return cached ? attachCp(cached.result) : null;
                    });
                    badgeInFlight.set(cid, p);
                    return await p;
                } catch (_e) {
                    return null;
                }
            });
        } catch (_e) {}
    }
    ${BADGE_MAIN_SIG_END}`;

    return cleaned.substring(0, idx) + badgeMainJs + '\n    ' + cleaned.substring(idx);
}

module.exports = {
    BADGE_MAIN_SIG_START,
    BADGE_MAIN_SIG_END,
    BADGE_PRELOAD_SIG_START,
    BADGE_PRELOAD_SIG_END,
    cleanBadgePreloadJs,
    patchBadgePreloadJs,
    cleanBadgeUtilsJs,
    patchBadgeUtilsJs
};

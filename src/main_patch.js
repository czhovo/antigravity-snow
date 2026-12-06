const MAIN_SIG_START = '/* --- ANTIGRAVITY SNOW MAIN START --- */';
const MAIN_SIG_END = '/* --- ANTIGRAVITY SNOW MAIN END --- */';

const PRELOAD_SIG_START = '/* --- ANTIGRAVITY SNOW RUNTIME START --- */';
const PRELOAD_SIG_END = '/* --- ANTIGRAVITY SNOW RUNTIME END --- */';

function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function cleanBlock(content, sigStart, sigEnd) {
    const regex = new RegExp('(?:\\r?\\n;)?\\r?\\n?\\s*' + escapeRegExp(sigStart) + '[\\s\\S]*?' + escapeRegExp(sigEnd), 'g');
    return content.replace(regex, '');
}

function cleanPreloadJs(content) {
    return cleanBlock(content, PRELOAD_SIG_START, PRELOAD_SIG_END);
}

function patchPreloadJs(content, runtimeSource) {
    const cleaned = cleanPreloadJs(content);
    const wrapped = `${PRELOAD_SIG_START}\n${runtimeSource}\n${PRELOAD_SIG_END}`;
    return `${cleaned}\n;\n${wrapped}`;
}

function cleanUtilsJs(content) {
    return cleanBlock(content, MAIN_SIG_START, MAIN_SIG_END);
}

function patchUtilsJs(utilsContent) {
    const cleaned = cleanUtilsJs(utilsContent);
    const targetStr = "hubContents.on('will-navigate', guardExternalNavigation);";
    const idx = cleaned.indexOf(targetStr);
    if (idx === -1) {
        throw new Error('Could not locate injection anchor in dist/utils.js');
    }

    const mainHookJs = `${MAIN_SIG_START}
    if (!globalThis.__agSnowTelemetryIpcRegistered && electron_1 && electron_1.ipcMain && typeof electron_1.ipcMain.handle === 'function') {
        globalThis.__agSnowTelemetryIpcRegistered = true;
        try {
            const fsMod = require('fs');
            const pathMod = require('path');
            const osMod = require('os');
            const cpMod = require('child_process');
            const convDir = pathMod.join(osMod.homedir(), '.gemini', 'antigravity', 'conversations');
            const brainDir = pathMod.join(osMod.homedir(), '.gemini', 'antigravity', 'brain');
            const snowCache = new Map();
            const snowInFlight = new Map();
            const cpTailCache = new Map();
            const childToParent = new Map();
            const childParentCache = new Map();
            const childMetaCache = new Map();

            const resolveDirectParent = (ch) => {
                if (!ch) return '';
                if (childParentCache.has(ch)) return childParentCache.get(ch);
                try {
                    const chTp = pathMod.join(brainDir, ch, '.system_generated', 'logs', 'transcript.jsonl');
                    if (!fsMod.existsSync(chTp)) return null;
                    const st = fsMod.statSync(chTp);
                    if (st.size <= 0) return null;
                    const readSize = Math.min(st.size, 2048);
                    const buf = Buffer.alloc(readSize);
                    const fd = fsMod.openSync(chTp, 'r');
                    try {
                        fsMod.readSync(fd, buf, 0, readSize, 0);
                    } finally {
                        fsMod.closeSync(fd);
                    }
                    const firstLine = buf.toString('utf8').split('\\n')[0] || '';
                    const s = firstLine.trim();
                    let parentCid = '';
                    if (s && s[0] === '{') {
                        try {
                            const firstObj = JSON.parse(s);
                            if (firstObj && firstObj.type === 'SYSTEM_MESSAGE') {
                                const cStr = String(firstObj.content || '');
                                const m = cStr.match(/sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
                                if (m) parentCid = m[1].toLowerCase();
                            }
                        } catch (_pe) {}
                    }
                    childParentCache.set(ch, parentCid);
                    if (childParentCache.size > 200) {
                        childParentCache.delete(childParentCache.keys().next().value);
                    }
                    return parentCid;
                } catch (_re) {
                    return '';
                }
            };

            const readCompactionState = (cid, effLimit) => {
                try {
                    const tp = pathMod.join(brainDir, cid, '.system_generated', 'logs', 'transcript.jsonl');
                    if (!fsMod.existsSync(tp)) return { sig: '0', compacted: false, compacted_step_idx: -1, compacted_pct: 0, children: [] };
                    const st = fsMod.statSync(tp);
                    const tSig = st.mtimeMs + ':' + st.size;
                    const cached = cpTailCache.get(cid);
                    let cpInfo = null;
                    let children = [];
                    if (cached && cached.sig === tSig) {
                        cpInfo = cached.cpInfo;
                        children = cached.children || [];
                    } else {
                        const readSize = Math.min(st.size, 65536);
                        const buf = Buffer.alloc(readSize);
                        const fd = fsMod.openSync(tp, 'r');
                        try {
                            fsMod.readSync(fd, buf, 0, readSize, Math.max(0, st.size - readSize));
                        } finally {
                            fsMod.closeSync(fd);
                        }
                        const lines = buf.toString('utf8').split('\\n');
                        let lastPlannerIdx = -1;
                        let lastCheckpoint = null;
                        const childSet = new Set();
                        for (const ln of lines) {
                            const s = ln.trim();
                            if (!s || s[0] !== '{') continue;
                            let obj = null;
                            try { obj = JSON.parse(s); } catch (_pe) { continue; }
                            const t = obj && obj.type;
                            const si = Number(obj && obj.step_index);
                            const stStr = String(obj && obj.status || '');
                            const cStr = String(obj && obj.content || '');
                            if (t === 'GENERIC' && cStr.indexOf('Created the following subagent:') !== -1) {
                                const mSub = cStr.match(/"conversationId"\\s*:\\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/i);
                                if (mSub) {
                                    const low = mSub[1].toLowerCase();
                                    const directParent = resolveDirectParent(low);
                                    if (low !== cid && (directParent === cid || directParent === null)) {
                                        childSet.add(low);
                                    }
                                }
                            } else if (t === 'SYSTEM_MESSAGE' && cStr.indexOf('[Message]') !== -1 && cStr.indexOf('sender=') !== -1) {
                                const mSender = cStr.match(/sender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
                                if (mSender) {
                                    const low = mSender[1].toLowerCase();
                                    if (low !== cid && resolveDirectParent(low) === cid) {
                                        childSet.add(low);
                                    }
                                }
                            }
                            if (t === 'PLANNER_RESPONSE' && ('input_tokens' in obj || 'output_tokens' in obj)) {
                                if (!Number.isNaN(si) && si > lastPlannerIdx) lastPlannerIdx = si;
                            } else if (t === 'CHECKPOINT' && stStr === 'DONE') {
                                lastCheckpoint = { step_index: Number.isNaN(si) ? 0 : si, output_tokens: Number(obj.output_tokens || 0) };
                            }
                        }
                        children = Array.from(childSet);
                        for (const ch of children) {
                            childToParent.set(ch, cid);
                        }
                        if (lastCheckpoint && lastCheckpoint.step_index > lastPlannerIdx) {
                            cpInfo = lastCheckpoint;
                        }
                        cpTailCache.set(cid, { sig: tSig, cpInfo, children });
                        if (cpTailCache.size > 40) {
                            const firstKey = cpTailCache.keys().next().value;
                            cpTailCache.delete(firstKey);
                        }
                    }
                    if (cpInfo) {
                        const lim = (effLimit && effLimit > 0 && effLimit !== 1048576) ? effLimit : 524288;
                        const estCtx = 18000 + Number(cpInfo.output_tokens || 0);
                        const pct = Math.min(100, Math.round((estCtx / lim) * 1000) / 10);
                        return { sig: tSig, compacted: true, compacted_step_idx: cpInfo.step_index, compacted_pct: pct, children };
                    }
                    return { sig: tSig, compacted: false, compacted_step_idx: -1, compacted_pct: 0, children };
                } catch (_ce) {
                    return { sig: '0', compacted: false, compacted_step_idx: -1, compacted_pct: 0, children: [] };
                }
            };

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

            const parseDurationSec = (buf) => {
                let sec = 0;
                let nanos = 0;
                iterPbFields(buf, (fn, wt, val) => {
                    if (wt === 0 && fn === 1) sec = val;
                    else if (wt === 0 && fn === 2) nanos = val;
                });
                return sec + nanos / 1e9;
            };

            const parseGenMetadataPb = (buf) => {
                let f1Buf = null;
                iterPbFields(buf, (fn, wt, val) => {
                    if (fn === 1 && wt === 2) f1Buf = val;
                });
                if (!f1Buf) return null;
                let inputTokens = 0;
                let outputTokens = 0;
                let cacheReadTokens = 0;
                let ctxTokens = 0;
                let ctxLimit = 512000;
                let ttftSec = 0;
                let streamSec = 0;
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
                    } else if (fn === 11) {
                        ttftSec = parseDurationSec(val);
                    } else if (fn === 12) {
                        streamSec = parseDurationSec(val);
                    }
                });
                const tokPerSec = (streamSec > 0.01 && outputTokens > 0)
                    ? Math.round((outputTokens / streamSec) * 10) / 10
                    : 0;
                const effCtx = ctxTokens > 0 ? ctxTokens : (inputTokens + cacheReadTokens);
                const effLimit = ctxLimit > 0 ? ctxLimit : 512000;
                const ctxPct = effLimit > 0 ? Math.min(100, Math.round((effCtx / effLimit) * 1000) / 10) : 0;
                return {
                    output_tokens: outputTokens,
                    ttft_sec: Math.round(ttftSec * 1000) / 1000,
                    stream_sec: Math.round(streamSec * 1000) / 1000,
                    tok_per_sec: tokPerSec,
                    ctx_tokens: effCtx,
                    ctx_limit: effLimit,
                    ctx_pct: ctxPct
                };
            };

            let nodeSqliteMod = undefined;
            const getNodeSqlite = () => {
                if (nodeSqliteMod !== undefined) return nodeSqliteMod;
                try {
                    nodeSqliteMod = require('node:sqlite');
                } catch (_se) {
                    nodeSqliteMod = null;
                }
                return nodeSqliteMod;
            };

            const pyReadScript = "import sqlite3,sys,base64,json;c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True,timeout=2);rs=c.execute('SELECT idx,data FROM gen_metadata ORDER BY idx DESC LIMIT 3').fetchall();c.close();print(json.dumps([{'idx':r[0],'b64':base64.b64encode(r[1]).decode('ascii')} for r in rs if r and r[1]]))";

            const pickValidGenMeta = (rows) => {
                if (!Array.isArray(rows)) return null;
                for (const row of rows) {
                    if (!row || !row.buf) continue;
                    const parsed = parseGenMetadataPb(row.buf);
                    if (!parsed) continue;
                    if (parsed.ctx_tokens <= 0 && parsed.output_tokens <= 0) continue;
                    parsed.idx = Number(row.idx || 0);
                    return parsed;
                }
                return null;
            };

            const queryLatestGenMeta = (dbPath) => new Promise((resolve) => {
                const nsq = getNodeSqlite();
                if (nsq && typeof nsq.DatabaseSync === 'function') {
                    let db = null;
                    try {
                        db = new nsq.DatabaseSync(dbPath, { readOnly: true });
                        const rows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 3').all();
                        db.close();
                        db = null;
                        const mapped = (rows || []).map((r) => ({ idx: r.idx, buf: r.data ? Buffer.from(r.data) : null }));
                        return resolve(pickValidGenMeta(mapped));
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
                            if (!Array.isArray(arr) || arr.length === 0) return resolve(null);
                            const mapped = arr.map((o) => ({ idx: o.idx, buf: o.b64 ? Buffer.from(o.b64, 'base64') : null }));
                            return resolve(pickValidGenMeta(mapped));
                        } catch (_je) {
                            return resolve(null);
                        }
                    });
                } catch (_pe) {
                    resolve(null);
                }
            });

            const broadcastSnowUpdate = (convId, extra) => {
                try {
                    const wins = electron_1.BrowserWindow ? electron_1.BrowserWindow.getAllWindows() : [];
                    const payload = Object.assign({ convId }, extra || {});
                    for (const w of wins) {
                        if (w && !w.isDestroyed() && w.webContents) {
                            w.webContents.send('ag-snow-telemetry:updated', payload);
                        }
                    }
                } catch (_be) {}
            };

            let activeTpWatchCid = '';
            let activeTpWatcher = null;
            let activeTpTimer = null;
            let lastPushedCpKey = '';
            const ensureActiveTranscriptWatcher = (cid) => {
                if (!cid || cid === activeTpWatchCid) return;
                if (activeTpTimer) { clearTimeout(activeTpTimer); activeTpTimer = null; }
                if (activeTpWatcher) {
                    try { activeTpWatcher.close(); } catch (_ce) {}
                    activeTpWatcher = null;
                }
                activeTpWatchCid = cid;
                try {
                    const logsDir = pathMod.join(brainDir, cid, '.system_generated', 'logs');
                    if (!fsMod.existsSync(logsDir)) return;
                    activeTpWatcher = fsMod.watch(logsDir, (_evtType, fname) => {
                        if (fname && String(fname).toLowerCase() !== 'transcript.jsonl') return;
                        if (activeTpTimer) clearTimeout(activeTpTimer);
                        activeTpTimer = setTimeout(() => {
                            activeTpTimer = null;
                            const cp = readCompactionState(cid, 524288);
                            if (cp && cp.compacted) {
                                const key = cid + ':' + cp.compacted_step_idx;
                                if (key !== lastPushedCpKey) {
                                    lastPushedCpKey = key;
                                    broadcastSnowUpdate(cid, {
                                        compacted: true,
                                        compacted_step_idx: cp.compacted_step_idx,
                                        compacted_pct: cp.compacted_pct
                                    });
                                }
                            }
                        }, 60);
                    });
                } catch (_twe) {}
            };

            try {
                if (!globalThis.__agSnowConvWatcher && fsMod.existsSync(convDir)) {
                    const pendingTimers = new Map();
                    const followupTimers = new Map();
                    globalThis.__agSnowConvWatcher = fsMod.watch(convDir, (_evtType, fname) => {
                        if (!fname) return;
                        const m = String(fname).match(/^([0-9a-f-]{36})\\.db(?:-wal)?$/i);
                        if (!m) return;
                        const cid = m[1].toLowerCase();
                        const parentCid = childToParent.get(cid) || '';
                        const notifyTargets = parentCid && parentCid !== cid ? [cid, parentCid] : [cid];
                        for (const targetCid of notifyTargets) {
                            const prevT = pendingTimers.get(targetCid);
                            if (prevT) clearTimeout(prevT);
                            pendingTimers.set(targetCid, setTimeout(() => {
                                pendingTimers.delete(targetCid);
                                broadcastSnowUpdate(targetCid);
                            }, 250));
                            const prevF = followupTimers.get(targetCid);
                            if (prevF) clearTimeout(prevF);
                            followupTimers.set(targetCid, setTimeout(() => {
                                followupTimers.delete(targetCid);
                                broadcastSnowUpdate(targetCid);
                            }, 900));
                        }
                    });
                }
            } catch (_we) {}

            const aggregateActiveSubagents = async (parentCid, children) => {
                if (!Array.isArray(children) || children.length === 0) {
                    return { subagent_tok_per_sec: 0, subagent_mtime_ms: 0, active_subagents: 0 };
                }
                const nowMs = Date.now();
                let totalTps = 0;
                let maxMtime = 0;
                let activeCnt = 0;
                for (const ch of children) {
                    const directParent = resolveDirectParent(ch);
                    if (directParent !== null && directParent !== parentCid) continue;
                    const chDb = pathMod.join(convDir, ch + '.db');
                    if (!fsMod.existsSync(chDb)) continue;
                    let dbSt = null;
                    let walSt = null;
                    try { dbSt = fsMod.statSync(chDb); } catch (_s1) {}
                    try {
                        const chWal = chDb + '-wal';
                        if (fsMod.existsSync(chWal)) walSt = fsMod.statSync(chWal);
                    } catch (_s2) {}
                    if (!dbSt) continue;
                    const walActiveMs = (walSt && walSt.size > 0) ? (walSt.mtimeMs || 0) : 0;
                    const chMtime = Math.max(dbSt.mtimeMs || 0, walActiveMs);
                    if ((nowMs - chMtime) > 12000) continue;
                    activeCnt++;
                    if (chMtime > maxMtime) maxMtime = chMtime;
                    const chSig = dbSt.mtimeMs + ':' + dbSt.size + ':' + (walSt ? (walSt.mtimeMs + ':' + walSt.size) : '0');
                    let meta = null;
                    const cached = childMetaCache.get(ch);
                    if (cached && cached.sig === chSig) {
                        meta = cached.meta;
                    } else {
                        try {
                            meta = await queryLatestGenMeta(chDb);
                        } catch (_qe) {
                            meta = cached ? cached.meta : null;
                        }
                        childMetaCache.set(ch, { sig: chSig, meta });
                        if (childMetaCache.size > 60) {
                            childMetaCache.delete(childMetaCache.keys().next().value);
                        }
                    }
                    const tps = Number(meta && meta.tok_per_sec || 0);
                    if (tps > 0) {
                        totalTps += tps;
                    } else if ((nowMs - chMtime) < 6000) {
                        totalTps += 35;
                    }
                }
                return {
                    subagent_tok_per_sec: Math.round(totalTps * 10) / 10,
                    subagent_mtime_ms: Math.round(maxMtime),
                    active_subagents: activeCnt
                };
            };

            electron_1.ipcMain.handle('ag-snow-telemetry:read', async (_event, activeConvId) => {
                try {
                    const cid = (typeof activeConvId === 'string' && /^[0-9a-f-]{36}$/i.test(activeConvId.trim()))
                        ? activeConvId.trim().toLowerCase()
                        : '';
                    if (!cid) return null;
                    ensureActiveTranscriptWatcher(cid);
                    const dbPath = pathMod.join(convDir, cid + '.db');
                    if (!fsMod.existsSync(dbPath)) return null;
                    const walPath = dbPath + '-wal';
                    let dbSt = null;
                    let walSt = null;
                    try { dbSt = fsMod.statSync(dbPath); } catch (_s1) {}
                    try { if (fsMod.existsSync(walPath)) walSt = fsMod.statSync(walPath); } catch (_s2) {}
                    if (!dbSt) return null;
                    const walActiveMs = (walSt && walSt.size > 0) ? (walSt.mtimeMs || 0) : 0;
                    const mtimeMs = Math.max(dbSt.mtimeMs || 0, walActiveMs);
                    const cpState = readCompactionState(cid, 524288);
                    const dbSig = dbSt.mtimeMs + ':' + dbSt.size + ':' + (walSt ? (walSt.mtimeMs + ':' + walSt.size) : '0');
                    const sig = dbSig + '|' + cpState.sig;
                    const cached = snowCache.get(cid);
                    const nowMs = Date.now();
                    const subAgg = await aggregateActiveSubagents(cid, cpState.children);
                    const attachExtra = (baseRes) => {
                        if (!baseRes) return null;
                        const out = Object.assign({}, baseRes, subAgg);
                        const cp = readCompactionState(cid, out.ctx_limit || 524288);
                        out.compacted = cp.compacted;
                        out.compacted_step_idx = cp.compacted_step_idx;
                        out.compacted_pct = cp.compacted_pct;
                        return out;
                    };
                    if (cached && cached.sig === sig) {
                        return attachExtra(cached.result);
                    }
                    if (cached && cached.dbSig === dbSig && cached.result) {
                        const updated = attachExtra(cached.result);
                        snowCache.set(cid, { sig, dbSig, result: updated, queriedAt: cached.queriedAt || nowMs });
                        return updated;
                    }
                    const hasNativeSqlite = Boolean(getNodeSqlite() && typeof getNodeSqlite().DatabaseSync === 'function');
                    if (!hasNativeSqlite && cached && (nowMs - (cached.queriedAt || 0)) < 1500) {
                        return attachExtra(cached.result);
                    }
                    if (snowInFlight.has(cid)) {
                        const r = await snowInFlight.get(cid);
                        return attachExtra(r);
                    }
                    const p = queryLatestGenMeta(dbPath).then((res) => {
                        snowInFlight.delete(cid);
                        if (res) {
                            res.conv_id = cid;
                            res.db_mtime_ms = Math.round(mtimeMs);
                            const enriched = attachExtra(res);
                            snowCache.set(cid, { sig, dbSig, result: enriched, queriedAt: Date.now() });
                            if (snowCache.size > 40) {
                                const firstKey = snowCache.keys().next().value;
                                snowCache.delete(firstKey);
                            }
                            return enriched;
                        }
                        if (cached) {
                            cached.queriedAt = Date.now();
                            return attachExtra(cached.result);
                        }
                        return null;
                    }).catch(() => {
                        snowInFlight.delete(cid);
                        return cached ? attachExtra(cached.result) : null;
                    });
                    snowInFlight.set(cid, p);
                    return await p;
                } catch (_e) {
                    return null;
                }
            });
        } catch (_e) {}
    }
    ${MAIN_SIG_END}`;

    return cleaned.substring(0, idx) + mainHookJs + '\n    ' + cleaned.substring(idx);
}

module.exports = {
    MAIN_SIG_START,
    MAIN_SIG_END,
    PRELOAD_SIG_START,
    PRELOAD_SIG_END,
    cleanPreloadJs,
    patchPreloadJs,
    cleanUtilsJs,
    patchUtilsJs
};

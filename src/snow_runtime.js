(() => {
    const installDataDrivenSnow = () => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        if (window._agDataDrivenSnowInstalled) return;
        window._agDataDrivenSnowInstalled = true;

        let ipcRenderer = null;
        try {
            if (typeof require === 'function') {
                const electronMod = require('electron');
                if (electronMod && electronMod.ipcRenderer) ipcRenderer = electronMod.ipcRenderer;
            }
        } catch (_e) {}

        // Hide Antigravity's built-in holiday snow canvas cleanly so our data-driven canvas takes over
        if (!document.getElementById('ag-custom-snow-style')) {
            const st = document.createElement('style');
            st.id = 'ag-custom-snow-style';
            st.textContent = '[data-testid="holiday-snow-overlay"] > canvas:not([data-ag-custom-snow="1"]) { opacity: 0 !important; visibility: hidden !important; }';
            (document.head || document.documentElement).appendChild(st);
        }

        const SKY_H = 96;
        const CARD_OVERLAP = 32;
        const SIDE_PAD = 32;
        const MIN_FLAKES = 10;
        const MAX_FLAKES = 494;
        const MAX_TPS = 1000;

        const makeRandomDriftWave = () => {
            const randRange = (lo, hi) => lo + Math.random() * (hi - lo);
            const randPhase = () => Math.random() * Math.PI * 2;
            return [
                { f: randRange(8.5, 11.5), p: randPhase(), a: 0.17 },
                { f: randRange(17.5, 22.5), p: randPhase(), a: 0.11 },
                { f: randRange(31.0, 39.0), p: randPhase(), a: 0.07 },
                { f: randRange(52.0, 64.0), p: randPhase(), a: 0.045 },
                { f: randRange(82.0, 100.0), p: randPhase(), a: 0.025 }
            ];
        };

        const state = {
            convId: '',
            lastIdx: -1,
            lastWriteMs: 0,
            tokPerSec: 0,
            subTokPerSec: 0,
            subLastWriteMs: 0,
            speedMul: 1,
            targetPct: 0,
            curPct: 0,
            driftWave: makeRandomDriftWave(),
            hasBaseline: false,
            compactedAck: false,
            lastCompactedStepIdx: -1,
            domCompactTs: 0,
            convSwitchMs: 0,
            lastNativePct: -1,
            nativePctStable: false,
            ctxBtnEl: null,
            lastNativeCheckMs: 0,
            sleigh: null, // { startMs, durationMs, oldPct, newPct }
            flakes: [],
            puffs: [],
            overlayEl: null,
            canvasEl: null,
            ctx: null,
            cardW: 0,
            cardRadius: 20,
            rafId: 0,
            lastFrameMs: 0,
            lastDrawMs: 0,
            lastStreamingCheckMs: 0,
            cachedStreaming: false,
            lastDarkCheckMs: 0,
            cachedDark: false,
            lastDomCheckMs: 0
        };

        const clamp01 = (v) => (v < 0 ? 0 : (v > 1 ? 1 : v));
        const smoothstep = (e0, e1, x) => {
            const t = clamp01((x - e0) / (e1 - e0 || 1));
            return t * t * (3 - 2 * t);
        };
        const lerp = (a, b, t) => a + (b - a) * t;

        const getActiveConvId = () => {
            try {
                const m = String(window.location && window.location.pathname || '').match(/\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
                if (m && m[1]) return m[1].toLowerCase();
            } catch (_e) {}
            return '';
        };

        const isDarkMode = (nowMs) => {
            if (nowMs - state.lastDarkCheckMs < 2000) return state.cachedDark;
            state.lastDarkCheckMs = nowMs;
            try {
                const root = document.documentElement;
                if (root.classList.contains('dark')) {
                    state.cachedDark = true;
                    return true;
                }
                const bg = window.getComputedStyle(document.body).backgroundColor || '';
                const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
                if (m) {
                    const lum = (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000;
                    state.cachedDark = lum < 128;
                    return state.cachedDark;
                }
            } catch (_e) {}
            state.cachedDark = false;
            return false;
        };

        const isActiveConvStreaming = (nowMs) => {
            if (nowMs - state.lastStreamingCheckMs < 500) return state.cachedStreaming;
            state.lastStreamingCheckMs = nowMs;
            try {
                const overlay = state.overlayEl;
                const scope = (overlay && (overlay.closest('form') || (overlay.parentElement && overlay.parentElement.parentElement) || overlay.parentElement)) || document;
                const btns = scope.querySelectorAll('button');
                const matchRe = /取消|cancel|停止|stop/i;
                const excludeRe = /录音|录制|语音|听写|record|dictat|voice|下载|download|编辑|edit|问卷|question|发送|send|重试|retry/i;
                for (const b of btns) {
                    const label = [
                        b.getAttribute('aria-label') || '',
                        b.getAttribute('title') || '',
                        (b.textContent || '').trim()
                    ].join(' ').trim();
                    if (!label || !matchRe.test(label) || excludeRe.test(label)) continue;
                    const r = b.getBoundingClientRect();
                    if (r.width > 0 && r.height > 0) {
                        state.cachedStreaming = true;
                        return true;
                    }
                }
            } catch (_e) {}
            state.cachedStreaming = false;
            return false;
        };

        const parseNativeCtxBtnPct = (btn) => {
            if (!btn || !btn.isConnected) return null;
            const label = String(btn.getAttribute('aria-label') || btn.getAttribute('title') || '');
            if (!label) return null;
            const m = label.match(/(?:Context\s+window|上下文窗口)[^\d]*(\d+(?:\.\d+)?)\s*%/i);
            if (!m) return null;
            const v = parseFloat(m[1]);
            return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
        };

        const readNativeContextPct = (nowMs) => {
            if (nowMs - state.lastNativeCheckMs < 80) return state.lastNativePct >= 0 ? state.lastNativePct : null;
            state.lastNativeCheckMs = nowMs;
            try {
                if (state.ctxBtnEl && state.ctxBtnEl.isConnected) {
                    const cachedVal = parseNativeCtxBtnPct(state.ctxBtnEl);
                    if (cachedVal !== null) return cachedVal;
                }
                const overlay = state.overlayEl;
                const scope = (overlay && (overlay.closest('form') || (overlay.parentElement && overlay.parentElement.parentElement) || overlay.parentElement)) || document;
                const btns = scope.querySelectorAll('button[aria-label], button[title]');
                for (const b of btns) {
                    const v = parseNativeCtxBtnPct(b);
                    if (v !== null) {
                        const r = b.getBoundingClientRect();
                        if (r.width > 0 && r.height > 0) {
                            state.ctxBtnEl = b;
                            return v;
                        }
                    }
                }
            } catch (_e) {}
            state.ctxBtnEl = null;
            return null;
        };

        const computeSnowDynamics = (nowMs) => {
            const justSwitched = state.convSwitchMs > 0 && (nowMs - state.convSwitchMs) < 350;
            const streamingBtn = justSwitched ? false : isActiveConvStreaming(nowMs);
            const mainActive = streamingBtn || (state.lastWriteMs > 0 && (nowMs - state.lastWriteMs) < 5500);
            const subActive = state.subLastWriteMs > 0 && (nowMs - state.subLastWriteMs) < 7500 && state.subTokPerSec > 0;
            if (!mainActive && !subActive) return { flakes: MIN_FLAKES, speedMul: 1 };
            const mainTps = mainActive ? Number(state.tokPerSec || 0) : 0;
            const subTps = subActive ? Number(state.subTokPerSec || 0) : 0;
            const tps = mainTps + subTps;
            if (!(tps > 0)) return { flakes: streamingBtn ? 11 : MIN_FLAKES, speedMul: 1 };
            const ratio = clamp01(tps / MAX_TPS);
            return {
                flakes: Math.round(MIN_FLAKES + ratio * (MAX_FLAKES - MIN_FLAKES)),
                speedMul: 1 + ratio * 3.0
            };
        };

        const triggerSantaSleigh = (oldPct, newPct) => {
            state.sleigh = {
                startMs: performance.now(),
                durationMs: 3800,
                oldPct: Math.max(oldPct, 12),
                newPct: Math.max(0, newPct),
                nextWave: makeRandomDriftWave()
            };
        };

        // DevTools preview helper: run window.__agTestSantaSleigh() to preview the sleigh animation anytime
        window.__agTestSantaSleigh = () => {
            const oldP = Math.max(state.curPct, 75);
            state.curPct = oldP;
            state.targetPct = 12;
            triggerSantaSleigh(oldP, 12);
        };

        const applyTelemetry = (cid, data) => {
            if (!cid) return;
            const switched = cid !== state.convId;
            if (switched) {
                state.convId = cid;
                state.lastIdx = -1;
                state.lastWriteMs = 0;
                state.tokPerSec = 0;
                state.subTokPerSec = 0;
                state.subLastWriteMs = 0;
                state.hasBaseline = false;
                state.compactedAck = false;
                state.lastCompactedStepIdx = -1;
                state.domCompactTs = 0;
                state.convSwitchMs = performance.now();
                state.lastNativePct = -1;
                state.nativePctStable = false;
                state.ctxBtnEl = null;
                state.sleigh = null;
                state.driftWave = makeRandomDriftWave();
                state.lastStreamingCheckMs = 0;
                state.cachedStreaming = false;
            }

            if (!data) {
                if (switched) {
                    state.targetPct = 0;
                    state.curPct = 0;
                    state.compactedAck = false;
                }
                return;
            }

            const newIdx = Number(data.idx || 0);
            const newPct = Math.max(0, Math.min(100, Number(data.ctx_pct || 0)));
            const newTps = Math.max(0, Number(data.tok_per_sec || 0));
            const subTps = Math.max(0, Number(data.subagent_tok_per_sec || 0));
            const subMtimeMs = Number(data.subagent_mtime_ms || 0);
            if (subTps > 0 && subMtimeMs > 0 && (Date.now() - subMtimeMs) < 12000) {
                state.subTokPerSec = subTps;
                state.subLastWriteMs = performance.now();
            } else if (subTps <= 0) {
                state.subTokPerSec = 0;
            }
            const dataCompacted = Boolean(data.compacted);
            const dataCpStep = dataCompacted ? Number(data.compacted_step_idx || 0) : -1;
            const dataCpPct = dataCompacted ? Math.max(0, Math.min(100, Number(data.compacted_pct || 0))) : 0;

            if (switched || !state.hasBaseline) {
                const nowMs = performance.now();
                const justSwitched = state.convSwitchMs > 0 && (nowMs - state.convSwitchMs) < 350;
                const streamingNow = justSwitched ? false : isActiveConvStreaming(nowMs);
                const mtimeAge = Date.now() - Number(data.db_mtime_ms || 0);
                const initPct = dataCompacted ? dataCpPct : newPct;
                state.lastIdx = newIdx;
                state.targetPct = initPct;
                state.curPct = initPct;
                state.hasBaseline = true;
                state.compactedAck = dataCompacted;
                state.lastCompactedStepIdx = dataCpStep;
                if (streamingNow && mtimeAge >= 0 && mtimeAge < 5000 && newTps > 0) {
                    state.tokPerSec = newTps;
                    state.lastWriteMs = nowMs;
                } else {
                    state.tokPerSec = 0;
                    state.lastWriteMs = 0;
                }
                return;
            }

            // Fallback compaction trigger from transcript.jsonl CHECKPOINT
            if (dataCompacted && (!state.compactedAck || dataCpStep > state.lastCompactedStepIdx)) {
                state.compactedAck = true;
                state.lastCompactedStepIdx = dataCpStep;
                if (state.domCompactTs > 0 && (Date.now() - state.domCompactTs) < 25000) {
                    state.targetPct = dataCpPct;
                    if (state.sleigh) state.sleigh.newPct = dataCpPct;
                    return;
                }
                const oldP = Math.max(state.curPct, state.targetPct, 18);
                state.targetPct = dataCpPct;
                triggerSantaSleigh(oldP, dataCpPct);
                return;
            }

            if (newIdx !== state.lastIdx) {
                const prevPct = state.targetPct;
                state.lastIdx = newIdx;
                state.tokPerSec = newTps;
                state.lastWriteMs = performance.now();
                if (newPct <= 0 && Number(data.ctx_tokens || 0) <= 0) {
                    return;
                }
                if (state.nativePctStable && state.lastNativePct >= 0) {
                    if (!dataCompacted) state.compactedAck = false;
                    return;
                }
                if (!dataCompacted) {
                    state.compactedAck = false;
                    if (prevPct >= 20 && newPct >= 1 && (newPct <= prevPct - 18 || newPct < prevPct * 0.62)) {
                        state.targetPct = newPct;
                        triggerSantaSleigh(Math.max(state.curPct, prevPct), newPct);
                    } else {
                        state.targetPct = newPct;
                    }
                } else {
                    state.targetPct = Math.min(dataCpPct, newPct);
                }
            } else if (!dataCompacted && newPct >= 1 && Math.abs(newPct - state.targetPct) >= 0.5) {
                if (state.nativePctStable && state.lastNativePct >= 0) return;
                state.compactedAck = false;
                const prevPct = state.targetPct;
                if (prevPct >= 20 && (newPct <= prevPct - 18 || newPct < prevPct * 0.62)) {
                    state.targetPct = newPct;
                    triggerSantaSleigh(Math.max(state.curPct, prevPct), newPct);
                } else {
                    state.targetPct = newPct;
                }
            }
        };

        let pollInFlight = false;
        const pollTelemetry = () => {
            if (!ipcRenderer || typeof ipcRenderer.invoke !== 'function') return;
            const cid = getActiveConvId();
            if (!cid) {
                if (state.convId !== '') {
                    state.convId = '';
                    state.tokPerSec = 0;
                    state.subTokPerSec = 0;
                    state.subLastWriteMs = 0;
                    state.targetPct = 0;
                    state.curPct = 0;
                    state.hasBaseline = false;
                    state.compactedAck = false;
                    state.lastCompactedStepIdx = -1;
                    state.domCompactTs = 0;
                    state.convSwitchMs = performance.now();
                    state.lastNativePct = -1;
                    state.nativePctStable = false;
                    state.ctxBtnEl = null;
                    state.sleigh = null;
                    state.lastStreamingCheckMs = 0;
                    state.cachedStreaming = false;
                }
                return;
            }
            if (pollInFlight) return;
            pollInFlight = true;
            ipcRenderer.invoke('ag-snow-telemetry:read', cid).then((res) => {
                pollInFlight = false;
                if (getActiveConvId() === cid) {
                    applyTelemetry(cid, res);
                }
            }).catch(() => {
                pollInFlight = false;
            });
        };

        const snowProfile = (x, w, pct, waveSpec) => {
            if (w <= 8 || pct <= 0.4) return 0;
            const u = clamp01(x / w);
            const env = smoothstep(0, Math.min(0.08, 22 / w), u) * smoothstep(0, Math.min(0.08, 22 / w), 1 - u);
            const comps = waveSpec || state.driftWave;
            let wave = 0.58;
            for (let i = 0; i < comps.length; i++) {
                const c = comps[i];
                wave += c.a * Math.sin(u * c.f + c.p);
            }
            const winH = Math.max(360, window.innerHeight || 900);
            const maxH = Math.min(SKY_H - 12, winH * (0.0018 + Math.pow(clamp01(pct / 100), 0.92) * 0.0152));
            return Math.max(0, maxH * wave * env);
        };

        const cornerDropY = (x, w, rad) => {
            const r = Math.max(2, Math.min(rad, w / 2));
            if (x < r) {
                const dx = r - x;
                return r - Math.sqrt(Math.max(0, r * r - dx * dx));
            }
            if (x > w - r) {
                const dx = x - (w - r);
                return r - Math.sqrt(Math.max(0, r * r - dx * dx));
            }
            return 0;
        };

        const spawnFlake = (cardW, randomY) => {
            const r = 0.9 + Math.random() * 1.4;
            const minX = SIDE_PAD + r;
            const maxX = Math.max(minX, SIDE_PAD + cardW - r);
            return {
                x: minX + Math.random() * (maxX - minX),
                y: randomY ? Math.random() * (SKY_H - 6) : -(2 + Math.random() * 18),
                vy: 11.2 + Math.random() * 16,
                r,
                a: 0.35 + Math.random() * 0.52,
                sway: 0.5 + Math.random() * 1.2,
                phase: Math.random() * Math.PI * 2,
                retiring: false
            };
        };

        const drawSantaSleigh = (ctx, sx, sy, tSec) => {
            ctx.save();
            ctx.translate(sx, sy);

            const gallop = Math.sin(tSec * 20);
            const bob = Math.sin(tSec * 10) * 1.2;
            ctx.translate(0, bob);

            // --- Reindeer ---
            ctx.save();
            ctx.translate(28, -4);
            ctx.strokeStyle = '#7c4a21';
            ctx.lineWidth = 1.6;
            ctx.lineCap = 'round';
            const legA = gallop * 3.5;
            ctx.beginPath();
            ctx.moveTo(-4, 2); ctx.lineTo(-6 - legA, 8);
            ctx.moveTo(-1, 2); ctx.lineTo(-1 + legA, 8);
            ctx.moveTo(4, 2); ctx.lineTo(3 - legA, 8);
            ctx.moveTo(6, 2); ctx.lineTo(8 + legA, 8);
            ctx.stroke();

            ctx.fillStyle = '#9a5b2c';
            ctx.beginPath();
            ctx.ellipse(1, 0, 7.5, 3.6, -0.08, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#f5e6d3';
            ctx.beginPath();
            ctx.arc(-6.5, -1.5, 1.5, 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = '#9a5b2c';
            ctx.beginPath();
            ctx.moveTo(5.5, -1);
            ctx.lineTo(9.5, -6.5);
            ctx.lineTo(12.2, -5.2);
            ctx.lineTo(8.5, 1);
            ctx.closePath();
            ctx.fill();
            ctx.beginPath();
            ctx.ellipse(11.5, -6.2, 3.4, 2.2, 0.12, 0, Math.PI * 2);
            ctx.fill();

            ctx.strokeStyle = '#6b3e1b';
            ctx.lineWidth = 1.1;
            ctx.beginPath();
            ctx.moveTo(10, -8); ctx.lineTo(8.5, -13);
            ctx.moveTo(9.3, -10.5); ctx.lineTo(11.5, -12.2);
            ctx.moveTo(8.8, -12); ctx.lineTo(6.8, -13.2);
            ctx.stroke();

            // Rudolph glowing red nose
            ctx.fillStyle = '#ef4444';
            ctx.beginPath();
            ctx.arc(14.8, -5.8, 1.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();

            // --- Golden Reins ---
            ctx.strokeStyle = '#d97706';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(6, -9);
            ctx.quadraticCurveTo(18, -5.5 + gallop * 0.8, 35.5, -9.5);
            ctx.stroke();

            // --- Sleigh Runners ---
            ctx.strokeStyle = '#eab308';
            ctx.lineWidth = 1.9;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(-18, 4.5);
            ctx.lineTo(10, 4.5);
            ctx.quadraticCurveTo(15.5, 4.5, 16.5, -1.5);
            ctx.stroke();
            ctx.lineWidth = 1.3;
            ctx.beginPath();
            ctx.moveTo(-12, 4.5); ctx.lineTo(-10, 0);
            ctx.moveTo(4, 4.5); ctx.lineTo(5, 0);
            ctx.stroke();

            // --- Gift Sack ---
            ctx.fillStyle = '#b45309';
            ctx.beginPath();
            ctx.ellipse(-10.5, -6.5, 5.2, 4.8, -0.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#16a34a';
            ctx.fillRect(-13.5, -12, 3.6, 3.4);
            ctx.fillStyle = '#facc15';
            ctx.fillRect(-12, -12, 0.9, 3.4);

            // --- Santa ---
            ctx.fillStyle = '#dc2626';
            ctx.beginPath();
            ctx.ellipse(-1, -7.5, 5, 5.5, 0.1, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#fed7aa';
            ctx.beginPath();
            ctx.arc(0.5, -14.2, 3.2, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.beginPath();
            ctx.arc(2.0, -12.6, 2.7, -0.2, Math.PI * 0.95);
            ctx.fill();
            ctx.fillStyle = '#dc2626';
            ctx.beginPath();
            ctx.moveTo(-2.5, -16);
            ctx.quadraticCurveTo(-1, -21.5, -6.5, -18.8);
            ctx.lineTo(3.2, -16);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(-2.8, -16.6, 6.2, 1.8);
            ctx.beginPath();
            ctx.arc(-6.8, -18.5, 1.5, 0, Math.PI * 2);
            ctx.fill();

            // --- Sleigh Body ---
            ctx.fillStyle = '#dc2626';
            ctx.beginPath();
            ctx.moveTo(-16, -8.5);
            ctx.quadraticCurveTo(-16.5, 1, -11, 1);
            ctx.lineTo(9.5, 1);
            ctx.quadraticCurveTo(13.5, 1, 13.5, -4.5);
            ctx.quadraticCurveTo(8, -4.5, 5, -2.5);
            ctx.lineTo(-10, -2.5);
            ctx.quadraticCurveTo(-13.5, -4, -16, -8.5);
            ctx.closePath();
            ctx.fill();
            ctx.strokeStyle = '#facc15';
            ctx.lineWidth = 1.1;
            ctx.stroke();

            ctx.restore();
        };

        const findVisibleSnowOverlay = () => {
            const list = document.querySelectorAll('[data-testid="holiday-snow-overlay"]');
            let best = null;
            let bestArea = 0;
            for (const el of list) {
                const r = el.getBoundingClientRect();
                if (r.width > 40 && r.height > 10) {
                    const area = r.width * r.height;
                    if (area > bestArea) {
                        bestArea = area;
                        best = el;
                    }
                }
            }
            return best;
        };

        const ensureCanvas = (nowMs) => {
            const fastOk = state.overlayEl && state.overlayEl.isConnected && state.canvasEl && state.canvasEl.isConnected && state.ctx && state.cardW > 0;
            if (fastOk && (nowMs - state.lastDomCheckMs) < 900) {
                return true;
            }
            state.lastDomCheckMs = nowMs;
            let overlay = null;
            if (state.overlayEl && state.overlayEl.isConnected) {
                const r = state.overlayEl.getBoundingClientRect();
                if (r.width > 40 && r.height > 10) overlay = state.overlayEl;
            }
            if (!overlay) {
                overlay = findVisibleSnowOverlay();
            }
            if (!overlay) {
                state.overlayEl = null;
                state.canvasEl = null;
                state.ctx = null;
                return false;
            }
            const overlayChanged = overlay !== state.overlayEl;
            let custom = overlay.querySelector('canvas[data-ag-custom-snow="1"]');
            if (!custom) {
                custom = document.createElement('canvas');
                custom.setAttribute('data-ag-custom-snow', '1');
                custom.setAttribute('aria-hidden', 'true');
                custom.style.cssText = `position:absolute;left:-${SIDE_PAD}px;top:-${SKY_H}px;pointer-events:none;display:block;z-index:2;`;
                overlay.appendChild(custom);
            }
            state.overlayEl = overlay;
            state.canvasEl = custom;
            if (overlayChanged) {
                state.cardW = 0;
                setTimeout(pollTelemetry, 30);
            }

            const rect = overlay.getBoundingClientRect();
            const cardW = Math.round(rect.width) || overlay.clientWidth || (overlay.parentElement ? overlay.parentElement.clientWidth : 0);
            if (cardW <= 0) return false;
            const cw = cardW + SIDE_PAD * 2;
            const ch = SKY_H + CARD_OVERLAP;
            const dpr = Math.min(2, window.devicePixelRatio || 1);
            const needResize = Math.abs(state.cardW - cardW) > 0.5 || custom.width !== Math.round(cw * dpr) || custom.height !== Math.round(ch * dpr);
            if (needResize) {
                state.cardW = cardW;
                custom.width = Math.round(cw * dpr);
                custom.height = Math.round(ch * dpr);
                custom.style.width = `${cw}px`;
                custom.style.height = `${ch}px`;
                const ctx = custom.getContext('2d');
                if (ctx) {
                    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                    state.ctx = ctx;
                }
                try {
                    const cardEl = overlay.parentElement || overlay;
                    const br = parseFloat(window.getComputedStyle(cardEl).borderTopLeftRadius);
                    state.cardRadius = (Number.isFinite(br) && br > 0) ? br : 20;
                } catch (_e) {
                    state.cardRadius = 20;
                }
            } else if (!state.ctx) {
                const ctx = custom.getContext('2d');
                if (ctx) {
                    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                    state.ctx = ctx;
                }
            }
            return Boolean(state.ctx);
        };

        const tick = (nowMs) => {
            state.rafId = window.requestAnimationFrame(tick);
            if (document.hidden) {
                state.lastFrameMs = nowMs;
                state.lastDrawMs = nowMs;
                return;
            }
            // Adaptive FPS: 60fps during sleigh animation, 30fps while streaming, 24fps idle
            const minFrameGap = state.sleigh
                ? 15
                : ((state.cachedStreaming || (state.lastWriteMs > 0 && (nowMs - state.lastWriteMs) < 5500) || (state.subLastWriteMs > 0 && (nowMs - state.subLastWriteMs) < 7500 && state.subTokPerSec > 0)) ? 32 : 41);
            if (state.lastDrawMs > 0 && (nowMs - state.lastDrawMs) < minFrameGap) {
                return;
            }
            state.lastDrawMs = nowMs;
            if (!ensureCanvas(nowMs)) return;

            const ctx = state.ctx;
            const cardW = state.cardW;
            const cw = cardW + SIDE_PAD * 2;
            const ch = SKY_H + CARD_OVERLAP;
            const dt = state.lastFrameMs > 0 ? Math.min(0.06, (nowMs - state.lastFrameMs) / 1000) : 0.033;
            state.lastFrameMs = nowMs;
            const tSec = nowMs / 1000;

            if (!state.sleigh) {
                state.curPct += (state.targetPct - state.curPct) * Math.min(1, dt * 3.2);
                if (Math.abs(state.targetPct - state.curPct) < 0.08) state.curPct = state.targetPct;
            }

            const dark = isDarkMode(nowMs);
            const flakeRgb = dark ? [255, 255, 255] : [110, 162, 218];
            const topRgb = dark ? [255, 255, 255] : [235, 245, 255];
            const botRgb = dark ? [206, 224, 246] : [168, 204, 240];

            // Instant 0ms detection from native composer "Context window XX% full" indicator
            const curActiveCid = getActiveConvId();
            if (curActiveCid && curActiveCid !== state.convId) {
                state.convId = curActiveCid;
                state.convSwitchMs = nowMs;
                state.lastIdx = -1;
                state.lastWriteMs = 0;
                state.tokPerSec = 0;
                state.speedMul = 1;
                state.lastStreamingCheckMs = 0;
                state.cachedStreaming = false;
                state.lastNativePct = -1;
                state.nativePctStable = false;
                state.ctxBtnEl = null;
                state.hasBaseline = false;
                state.compactedAck = false;
                state.lastCompactedStepIdx = -1;
                state.domCompactTs = 0;
                state.subTokPerSec = 0;
                state.subLastWriteMs = 0;
                state.sleigh = null;
                state.driftWave = makeRandomDriftWave();
                pollTelemetry();
            } else if (curActiveCid && curActiveCid === state.convId) {
                const nativePct = readNativeContextPct(nowMs);
                if (nativePct !== null) {
                    const sinceSwitch = nowMs - (state.convSwitchMs || 0);
                    if (!state.nativePctStable) {
                        state.lastNativePct = nativePct;
                        if (sinceSwitch >= 900) {
                            state.nativePctStable = true;
                        }
                        if (!state.hasBaseline) {
                            state.targetPct = nativePct;
                            state.curPct = nativePct;
                        }
                    } else {
                        const prevNative = state.lastNativePct;
                        state.lastNativePct = nativePct;
                        if (prevNative >= 12 && (nativePct <= prevNative - 12 || nativePct < prevNative * 0.62)) {
                            state.compactedAck = true;
                            state.domCompactTs = Date.now();
                            const oldP = Math.max(state.curPct, state.targetPct, prevNative, 18);
                            state.targetPct = nativePct;
                            triggerSantaSleigh(oldP, nativePct);
                            if (typeof window.__agBadgeOnCompacted === 'function') {
                                try { window.__agBadgeOnCompacted(state.convId, nativePct); } catch (_be) {}
                            }
                        } else if (Math.abs(nativePct - state.targetPct) >= 0.5 && !state.sleigh) {
                            state.targetPct = nativePct;
                        }
                    }
                }
            }

            // Manage flake count & falling speed linearly based on streaming tok/s (0..500 tok/s)
            const dyn = computeSnowDynamics(nowMs);
            const targetFlakes = dyn.flakes;
            state.speedMul += (dyn.speedMul - state.speedMul) * Math.min(1, dt * 3.5);
            if (Math.abs(dyn.speedMul - state.speedMul) < 0.005) state.speedMul = dyn.speedMul;
            if (state.flakes.length === 0) {
                for (let i = 0; i < targetFlakes; i++) {
                    state.flakes.push(spawnFlake(cardW, true));
                }
            } else {
                let activeCount = 0;
                for (const f of state.flakes) {
                    if (!f.retiring) activeCount++;
                }
                if (activeCount < targetFlakes) {
                    const addCount = Math.min(12, targetFlakes - activeCount);
                    for (let i = 0; i < addCount; i++) {
                        state.flakes.push(spawnFlake(cardW, false));
                    }
                } else if (activeCount > targetFlakes) {
                    let toRetire = activeCount - targetFlakes;
                    for (let i = state.flakes.length - 1; i >= 0 && toRetire > 0; i--) {
                        if (!state.flakes[i].retiring) {
                            state.flakes[i].retiring = true;
                            toRetire--;
                        }
                    }
                }
            }

            // Sleigh animation progress
            let sleighX = null;
            let sleighY = SKY_H;
            if (state.sleigh) {
                const elapsed = nowMs - state.sleigh.startMs;
                const p = elapsed / state.sleigh.durationMs;
                if (p >= 1) {
                    state.curPct = state.sleigh.newPct;
                    if (state.sleigh.nextWave) state.driftWave = state.sleigh.nextWave;
                    state.sleigh = null;
                } else {
                    sleighX = lerp(-46, cardW + 86, p);
                    sleighY = SKY_H - 6;
                    if (sleighX > -10 && sleighX < cardW + 10) {
                        for (let k = 0; k < 2; k++) {
                            state.puffs.push({
                                x: SIDE_PAD + sleighX - 8 + (Math.random() - 0.5) * 14,
                                y: sleighY + 3 + (Math.random() - 0.5) * 4,
                                vx: -(16 + Math.random() * 34),
                                vy: -(14 + Math.random() * 28),
                                life: 0,
                                maxLife: 0.45 + Math.random() * 0.45,
                                r: 1.1 + Math.random() * 1.5
                            });
                        }
                    }
                }
            }

            ctx.clearRect(0, 0, cw, ch);

            // 1. Falling snowflakes
            ctx.fillStyle = `rgb(${flakeRgb[0]},${flakeRgb[1]},${flakeRgb[2]})`;
            const nextFlakes = [];
            for (const f of state.flakes) {
                const minX = SIDE_PAD + f.r;
                const maxX = Math.max(minX, SIDE_PAD + cardW - f.r);
                f.y += f.vy * state.speedMul * dt;
                f.x += Math.sin(tSec * f.sway + f.phase) * 9 * dt;
                if (f.x < minX) f.x = minX;
                else if (f.x > maxX) f.x = maxX;
                const cardRelX = f.x - SIDE_PAD;
                const groundY = (cardRelX >= 0 && cardRelX <= cardW)
                    ? (SKY_H + cornerDropY(cardRelX, cardW, state.cardRadius) - snowProfile(cardRelX, cardW, state.curPct) * 0.5)
                    : (SKY_H + 8);
                if (f.y > groundY) {
                    if (f.retiring) continue;
                    f.x = minX + Math.random() * (maxX - minX);
                    f.y = -(2 + Math.random() * 10);
                }
                ctx.globalAlpha = f.a;
                ctx.beginPath();
                ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
                ctx.fill();
                nextFlakes.push(f);
            }
            state.flakes = nextFlakes;

            // 2. Undulating snow drift
            const drawSnowHeightAt = (x) => {
                if (!state.sleigh) return snowProfile(x, cardW, state.curPct, state.driftWave);
                const tSweep = smoothstep(sleighX - 18, sleighX + 12, x);
                const hNew = snowProfile(x, cardW, state.sleigh.newPct, state.sleigh.nextWave || state.driftWave);
                const hOld = snowProfile(x, cardW, state.sleigh.oldPct, state.driftWave);
                return lerp(hNew, hOld, tSweep);
            };
            const maxVisiblePct = state.sleigh
                ? Math.max(state.sleigh.oldPct, state.sleigh.newPct)
                : state.curPct;

            if (maxVisiblePct > 0.4 && cardW > 24) {
                ctx.globalAlpha = 1;
                const winH = Math.max(360, window.innerHeight || 900);
                const gradTop = SKY_H - Math.min(SKY_H - 8, Math.round(winH * 0.02));
                const grad = ctx.createLinearGradient(0, gradTop, 0, SKY_H + 6);
                grad.addColorStop(0, `rgba(${topRgb[0]},${topRgb[1]},${topRgb[2]},0.98)`);
                grad.addColorStop(1, `rgba(${botRgb[0]},${botRgb[1]},${botRgb[2]},0.92)`);
                ctx.fillStyle = grad;

                ctx.beginPath();
                for (let x = 0; x <= cardW; x += 2) {
                    const baseY = SKY_H + cornerDropY(x, cardW, state.cardRadius);
                    const py = baseY - drawSnowHeightAt(x);
                    if (x === 0) ctx.moveTo(SIDE_PAD + x, py);
                    else ctx.lineTo(SIDE_PAD + x, py);
                }
                for (let x = cardW; x >= 0; x -= 2) {
                    ctx.lineTo(SIDE_PAD + x, SKY_H + cornerDropY(x, cardW, state.cardRadius) + 1.2);
                }
                ctx.closePath();
                ctx.fill();
            }

            // 3. Snow puffs kicked up by sleigh
            if (state.puffs.length > 0) {
                const nextPuffs = [];
                ctx.fillStyle = `rgb(${topRgb[0]},${topRgb[1]},${topRgb[2]})`;
                for (const pf of state.puffs) {
                    pf.life += dt;
                    if (pf.life >= pf.maxLife) continue;
                    pf.x += pf.vx * dt;
                    pf.y += pf.vy * dt;
                    pf.vy += 42 * dt;
                    const alpha = (1 - pf.life / pf.maxLife) * 0.85;
                    ctx.globalAlpha = alpha;
                    ctx.beginPath();
                    ctx.arc(pf.x, pf.y, pf.r, 0, Math.PI * 2);
                    ctx.fill();
                    nextPuffs.push(pf);
                }
                state.puffs = nextPuffs;
            }

            // 4. Santa & Reindeer Sleigh
            if (state.sleigh && sleighX !== null) {
                ctx.globalAlpha = 1;
                drawSantaSleigh(ctx, SIDE_PAD + sleighX, sleighY, tSec);
            }

            ctx.globalAlpha = 1;
        };

        if (ipcRenderer && typeof ipcRenderer.on === 'function') {
            ipcRenderer.on('ag-snow-telemetry:updated', (_ev, payload) => {
                const changedCid = payload && payload.convId ? String(payload.convId).toLowerCase() : '';
                const activeCid = getActiveConvId();
                if (changedCid && activeCid && changedCid !== activeCid) return;
                if (payload && payload.compacted && state.hasBaseline && (!changedCid || changedCid === state.convId)) {
                    const cpStep = Number(payload.compacted_step_idx || 0);
                    if (!state.compactedAck || cpStep > state.lastCompactedStepIdx) {
                        state.compactedAck = true;
                        state.lastCompactedStepIdx = cpStep;
                        const newP = Math.max(0, Math.min(100, Number(payload.compacted_pct || 0)));
                        if (state.domCompactTs > 0 && (Date.now() - state.domCompactTs) < 25000) {
                            state.targetPct = newP;
                            if (state.sleigh) state.sleigh.newPct = newP;
                            return;
                        }
                        const oldP = Math.max(state.curPct, state.targetPct, 18);
                        state.targetPct = newP;
                        triggerSantaSleigh(oldP, newP);
                        return;
                    }
                }
                pollTelemetry();
            });
        }

        const onNav = () => setTimeout(pollTelemetry, 120);
        window.addEventListener('popstate', onNav);
        window.addEventListener('hashchange', onNav);
        if (window.history && !window.history._agSnowNavHooked) {
            window.history._agSnowNavHooked = true;
            for (const mName of ['pushState', 'replaceState']) {
                const orig = window.history[mName];
                if (typeof orig === 'function') {
                    window.history[mName] = function () {
                        const res = orig.apply(this, arguments);
                        try { onNav(); } catch (_e) {}
                        return res;
                    };
                }
            }
        }
        pollTelemetry();
        setInterval(pollTelemetry, 15000);

        state.rafId = window.requestAnimationFrame(tick);
    };

    const boot = () => {
        try { installDataDrivenSnow(); } catch (_e) {}
    };

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
            document.addEventListener('DOMContentLoaded', boot);
        } else {
            boot();
        }
        if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
            window.addEventListener('load', boot);
        }
        for (const delay of [200, 1000, 3000]) {
            setTimeout(boot, delay);
        }
    }
})();

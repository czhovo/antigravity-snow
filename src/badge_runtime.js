(() => {
    const installTokenStatusBadge = () => {
        if (typeof window === 'undefined' || typeof document === 'undefined') return;
        if (window.top !== window) return;
        if (window._agStandaloneBadgeInstalled) return;
        window._agStandaloneBadgeInstalled = true;

        let ipcRenderer = null;
        try {
            if (typeof require === 'function') {
                const electronMod = require('electron');
                if (electronMod && electronMod.ipcRenderer) ipcRenderer = electronMod.ipcRenderer;
            }
        } catch (_e) {}
        if (!ipcRenderer || typeof ipcRenderer.invoke !== 'function') return;

        let lastEntry = null;
        let lastConvId = '';
        let confirmCompactUntil = 0;
        let confirmTimer = null;
        let flashMsg = '';
        let flashTimer = null;
        let instantCompactOverride = null; // { convId, pct, prevCtxTokens, ts }

        // Independent native context indicator watcher (only triggers on sudden compaction drop; never syncs during normal turns)
        let nativeState = {
            convId: '',
            switchMs: 0,
            lastPct: -1,
            stable: false,
            btnEl: null
        };

        const fmtNum = (n) => {
            const v = Number(n || 0);
            if (!Number.isFinite(v) || v <= 0) return '0';
            if (v >= 1000000) return `${(v / 1000000).toFixed(2)}M`;
            if (v >= 1000) return `${(v / 1000).toFixed(1)}K`;
            return String(Math.round(v));
        };

        const getActiveConvId = () => {
            try {
                const m = String(window.location && window.location.pathname || '').match(/\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
                if (m && m[1]) return m[1].toLowerCase();
            } catch (_e) {}
            return '';
        };

        const isDarkMode = () => {
            try {
                if (document.documentElement.classList.contains('dark')) return true;
                const bg = window.getComputedStyle(document.body).backgroundColor || '';
                const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
                if (m) {
                    const lum = (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000;
                    return lum < 128;
                }
            } catch (_e) {}
            return false;
        };

        const showFlash = (msg, durationMs = 2000) => {
            flashMsg = msg;
            if (flashTimer) clearTimeout(flashTimer);
            renderBadge();
            flashTimer = setTimeout(() => {
                flashMsg = '';
                renderBadge();
            }, durationMs);
        };

        const findVisibleComposer = () => {
            const list = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]')).filter((el) => {
                if (!el || !el.isConnected) return false;
                if (el.closest('[role="dialog"]')) return false;
                const r = el.getBoundingClientRect();
                return r && r.width > 0 && r.height > 0;
            });
            if (list.length === 0) return null;
            list.sort((a, b) => b.getBoundingClientRect().bottom - a.getBoundingClientRect().bottom);
            return list[0];
        };

        const triggerManualCompact = () => {
            const editor = findVisibleComposer();
            if (!editor) {
                showFlash('未找到输入框', 1600);
                return;
            }
            try {
                editor.focus();
                if (editor.tagName === 'TEXTAREA') {
                    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
                    if (setter) setter.call(editor, '/compact');
                    else editor.value = '/compact';
                    editor.dispatchEvent(new Event('input', { bubbles: true }));
                } else {
                    const sel = window.getSelection();
                    if (sel) {
                        const range = document.createRange();
                        range.selectNodeContents(editor);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    }
                    document.execCommand('insertText', false, '/compact');
                }
                const pressEnter = () => {
                    try {
                        editor.focus();
                        const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
                        editor.dispatchEvent(new KeyboardEvent('keydown', opts));
                        editor.dispatchEvent(new KeyboardEvent('keypress', opts));
                        editor.dispatchEvent(new KeyboardEvent('keyup', opts));
                    } catch (_e) {}
                };
                showFlash('压缩上下文 /compact', 1500);
                setTimeout(() => {
                    pressEnter();
                    setTimeout(() => {
                        pressEnter();
                        setTimeout(refresh, 3500);
                        setTimeout(refresh, 9000);
                    }, 450);
                }, 450);
            } catch (_e) {
                showFlash('填入失败', 1600);
            }
        };

        const ensureBadge = () => {
            if (!document.body) return null;
            let el = document.getElementById('ag-token-status-badge');
            if (el) return el;
            el = document.createElement('div');
            el.id = 'ag-token-status-badge';
            el.title = '上下文窗口 (占比) · 缓存命中(命中率) / 非缓存输入 / 输出（双击触发 /compact 压缩）';
            el.style.cssText = [
                'position:fixed',
                'top:7px',
                'right:156px',
                'z-index:2147483000',
                'display:inline-flex',
                'align-items:center',
                'justify-content:center',
                'box-sizing:border-box',
                'width:416px',
                'min-width:416px',
                'max-width:416px',
                'overflow:hidden',
                'white-space:nowrap',
                'gap:6px',
                'padding:3px 10px',
                'border-radius:9999px',
                'backdrop-filter:blur(8px)',
                'font-family:"Consolas","SF Mono",ui-monospace,monospace',
                'font-size:11.5px',
                'line-height:1.4',
                'cursor:pointer',
                'user-select:none',
                '-webkit-app-region:no-drag',
                'transition:background-color 0.15s ease, border-color 0.15s ease, right 0.15s ease, width 0.15s ease'
            ].join(';');

            el.addEventListener('click', () => {
                if (!lastEntry || !(Number(lastEntry.ctx_tokens) > 0)) {
                    showFlash('当前无内容可压缩', 1500);
                    return;
                }
                const now = Date.now();
                if (now > confirmCompactUntil) {
                    confirmCompactUntil = now + 3000;
                    renderBadge();
                    if (confirmTimer) clearTimeout(confirmTimer);
                    confirmTimer = setTimeout(() => {
                        confirmCompactUntil = 0;
                        renderBadge();
                    }, 3050);
                } else {
                    confirmCompactUntil = 0;
                    if (confirmTimer) clearTimeout(confirmTimer);
                    triggerManualCompact();
                }
            });

            document.body.appendChild(el);
            return el;
        };

        const renderBadge = () => {
            const el = ensureBadge();
            if (!el) return;
            const dark = isDarkMode();

            if (flashMsg) {
                el.style.background = dark ? 'rgba(240,119,175,0.22)' : '#fdeef5';
                el.style.border = '1px solid #f077af';
                el.style.color = dark ? '#f5f5f5' : '#1a1c1f';
                el.innerHTML = `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#f077af;flex-shrink:0;"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${flashMsg}</span>`;
                return;
            }
            if (Date.now() <= confirmCompactUntil) {
                el.style.background = dark ? 'rgba(240,119,175,0.22)' : '#fdeef5';
                el.style.border = '1px solid #f077af';
                el.style.color = dark ? '#f5f5f5' : '#1a1c1f';
                el.innerHTML = `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#f077af;flex-shrink:0;"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">再次点击压缩上下文 /compact</span>`;
                return;
            }

            el.style.background = dark ? 'rgba(28,30,36,0.88)' : 'rgba(255,255,255,0.92)';
            el.style.border = dark ? '1px solid rgba(255,255,255,0.16)' : '1px solid rgba(240,119,175,0.45)';
            el.style.boxShadow = dark ? '0 1px 4px rgba(0,0,0,0.35)' : '0 1px 4px rgba(240,119,175,0.14)';
            el.style.color = dark ? '#eceef2' : '#1a1c1f';

            const cid = getActiveConvId();
            const entry = (cid && lastEntry && lastEntry.conversation_id === cid) ? lastEntry : null;
            if (!entry) {
                const dot = `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:#f077af;flex-shrink:0;"></span>`;
                el.innerHTML = `${dot}<span>0/512K (0.0%) · 0(0.0%) / 0 / 0</span>`;
                return;
            }

            const effLimitLabel = entry.limit_label || '512K';
            const effLimitVal = Number(entry.limit_val || 524288);
            let ctxTokens = Number(entry.ctx_tokens || 0);
            let pct = effLimitVal > 0 ? Math.round((ctxTokens / effLimitVal) * 1000) / 10 : Number(entry.pct || 0);
            let isCompacted = Boolean(entry.compacted);

            // Mirror post-compaction state immediately right after compaction (never during normal turns)
            if (instantCompactOverride) {
                const ovAge = Date.now() - instantCompactOverride.ts;
                if (ovAge > 30000) {
                    instantCompactOverride = null;
                } else if (cid && cid === instantCompactOverride.convId) {
                    if (isCompacted || (instantCompactOverride.prevCtxTokens >= 0 && ctxTokens !== instantCompactOverride.prevCtxTokens)) {
                        instantCompactOverride = null;
                    } else {
                        pct = instantCompactOverride.pct;
                        ctxTokens = Math.round((effLimitVal * pct) / 100);
                        isCompacted = true;
                    }
                }
            }

            const dotColor = pct >= 85 ? '#ba2623' : (pct >= 70 ? '#d97706' : '#f077af');
            const dot = `<span style="display:inline-block;width:7px;height:7px;border-radius:50%;background:${dotColor};flex-shrink:0;"></span>`;
            const ctxPrefix = isCompacted ? '~' : '';
            const ctxStr = `${ctxPrefix}${fmtNum(ctxTokens)}/${effLimitLabel} (${pct.toFixed(1)}%)`;
            const turnCached = Math.max(0, Number(entry.turn_cached || 0));
            const turnUncached = Math.max(0, Number(entry.turn_uncached || 0));
            const turnInputTotal = turnCached + turnUncached;
            const cacheHitPct = turnInputTotal > 0 ? ((turnCached / turnInputTotal) * 100).toFixed(1) : '0.0';
            const turnStr = isCompacted
                ? '已压缩'
                : `${fmtNum(turnCached)}(${cacheHitPct}%) / ${fmtNum(turnUncached)} / ${fmtNum(entry.turn_output)}`;

            el.innerHTML = `${dot}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${ctxStr} · ${turnStr}</span>`;
        };

        const applyInstantCompaction = (convId, newPct) => {
            const cid = String(convId || getActiveConvId() || '').toLowerCase();
            if (!cid) return;
            const prevCtxTokens = (lastEntry && lastEntry.conversation_id === cid) ? Number(lastEntry.ctx_tokens || 0) : -1;
            instantCompactOverride = {
                convId: cid,
                pct: Math.max(0, Math.min(100, Number(newPct || 0))),
                prevCtxTokens,
                ts: Date.now()
            };
            renderBadge();
        };

        window.__agBadgeOnCompacted = applyInstantCompaction;

        const parseNativeCtxPct = (btn) => {
            if (!btn || !btn.isConnected) return null;
            const label = String(btn.getAttribute('aria-label') || btn.getAttribute('title') || '');
            const m = label.match(/(?:Context\s+window|上下文窗口)[^\d]*(\d+(?:\.\d+)?)\s*%/i);
            if (!m) return null;
            const v = parseFloat(m[1]);
            return Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
        };

        const checkNativeCompactionDrop = () => {
            if (document.hidden) return;
            const cid = getActiveConvId();
            const nowMs = performance.now();
            if (!cid) return;
            if (cid !== nativeState.convId) {
                nativeState = { convId: cid, switchMs: nowMs, lastPct: -1, stable: false, btnEl: null };
                return;
            }
            let pct = nativeState.btnEl ? parseNativeCtxPct(nativeState.btnEl) : null;
            if (pct === null) {
                const btns = document.querySelectorAll('button[aria-label], button[title]');
                for (const b of btns) {
                    const v = parseNativeCtxPct(b);
                    if (v !== null) {
                        const r = b.getBoundingClientRect();
                        if (r.width > 0 && r.height > 0) {
                            nativeState.btnEl = b;
                            pct = v;
                            break;
                        }
                    }
                }
            }
            if (pct === null) return;
            if (!nativeState.stable) {
                nativeState.lastPct = pct;
                if (nowMs - nativeState.switchMs >= 900) nativeState.stable = true;
                return;
            }
            const prev = nativeState.lastPct;
            nativeState.lastPct = pct;
            if (prev >= 12 && (pct <= prev - 12 || pct < prev * 0.62)) {
                applyInstantCompaction(cid, pct);
            }
        };

        let inFlight = false;
        const refresh = () => {
            const cid = getActiveConvId();
            if (!cid) {
                lastConvId = '';
                lastEntry = null;
                renderBadge();
                return;
            }
            if (cid !== lastConvId) {
                lastConvId = cid;
                renderBadge();
            }
            if (inFlight) return;
            inFlight = true;
            ipcRenderer.invoke('ag-badge-status:read', cid).then((res) => {
                inFlight = false;
                if (getActiveConvId() === cid) {
                    lastEntry = res || null;
                    renderBadge();
                }
            }).catch(() => {
                inFlight = false;
            });
        };

        if (typeof ipcRenderer.on === 'function') {
            ipcRenderer.on('ag-badge-status:updated', (_ev, payload) => {
                const changedCid = payload && payload.convId ? String(payload.convId).toLowerCase() : '';
                const cur = getActiveConvId();
                if (!changedCid || !cur || changedCid === cur) refresh();
            });
            ipcRenderer.on('ag-snow-telemetry:updated', (_ev, payload) => {
                const changedCid = payload && payload.convId ? String(payload.convId).toLowerCase() : '';
                const cur = getActiveConvId();
                if (!changedCid || !cur || changedCid === cur) refresh();
            });
        }

        const onNav = () => setTimeout(refresh, 100);
        window.addEventListener('popstate', onNav);
        window.addEventListener('hashchange', onNav);
        if (window.history && !window.history._agBadgeNavHooked) {
            window.history._agBadgeNavHooked = true;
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

        let lastBadgeRight = -1;
        let lastBadgeWidth = -1;
        const repositionBadge = () => {
            try {
                const el = document.getElementById('ag-token-status-badge');
                if (!el) return;
                const winW = window.innerWidth || 1280;
                const BASE_W = 416;

                let leftLimit = 220;
                let breadcrumbEl = null;
                const bcCandidates = document.querySelectorAll('[aria-label="Breadcrumb"], nav[aria-label*="Breadcrumb" i]');
                for (const bc of bcCandidates) {
                    const br = bc.getBoundingClientRect ? bc.getBoundingClientRect() : null;
                    if (br && br.width > 0 && br.height > 0 && br.top >= -2 && br.bottom <= 64) {
                        breadcrumbEl = bc;
                        leftLimit = Math.max(leftLimit, br.right);
                        break;
                    }
                }

                let headerBar = null;
                let headerRect = null;
                if (breadcrumbEl) {
                    let cur = breadcrumbEl.parentElement;
                    while (cur && cur !== document.body && cur !== document.documentElement) {
                        const hr = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
                        if (!hr || hr.height > 68 || hr.top < -4 || hr.bottom > 72) break;
                        headerBar = cur;
                        headerRect = hr;
                        cur = cur.parentElement;
                    }
                }

                let rightLimit = headerBar && headerRect && headerRect.width > 0 ? headerRect.right : (winW - 56);
                if (headerBar && headerRect && headerRect.width > 0 && winW - headerRect.right < 56) {
                    rightLimit = Math.min(rightLimit, winW - 56);
                }

                const isInsideTallScrollArea = (node) => {
                    let p = node && node.parentElement;
                    while (p && p !== document.body && p !== document.documentElement) {
                        const st = window.getComputedStyle(p);
                        if (st && (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay')) {
                            const pr = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
                            if (pr && pr.height > 80) return true;
                        }
                        p = p.parentElement;
                    }
                    return false;
                };

                const hasTopBarLayerAncestor = (node) => {
                    let p = node;
                    while (p && p !== document.body && p !== document.documentElement) {
                        const pr = p.getBoundingClientRect ? p.getBoundingClientRect() : null;
                        if (pr && pr.height > 0 && pr.height <= 68 && pr.top >= -4 && pr.bottom <= 72) {
                            const st = window.getComputedStyle(p);
                            const pos = st ? st.position : '';
                            if (pos === 'fixed' || pos === 'absolute' || pos === 'sticky' || p.tagName === 'HEADER' || p.tagName === 'NAV') {
                                return true;
                            }
                        }
                        p = p.parentElement;
                    }
                    return false;
                };

                const considerControl = (ctrl, inHeaderBar) => {
                    if (!ctrl || ctrl === el || el.contains(ctrl)) return;
                    if (breadcrumbEl && breadcrumbEl.contains(ctrl)) return;
                    if (!inHeaderBar) {
                        if (ctrl.closest('[data-testid="user-input-step"], [data-testid="planner-response-text"], [data-testid="conversation-row-sidebar"], article')) return;
                        if (isInsideTallScrollArea(ctrl)) return;
                        if (!hasTopBarLayerAncestor(ctrl)) return;
                    }
                    const r = ctrl.getBoundingClientRect ? ctrl.getBoundingClientRect() : null;
                    if (!r || r.width <= 0 || r.height <= 0 || r.width > 260 || r.height > 48) return;
                    if (r.top < -2 || r.bottom > 68) return;
                    if (r.left < leftLimit + 4) return;
                    const st = window.getComputedStyle(ctrl);
                    if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) return;
                    if (r.left < rightLimit) {
                        rightLimit = r.left;
                    }
                };

                if (headerBar) {
                    const headerControls = headerBar.querySelectorAll('button, [role="button"], [role="tab"], input[type="checkbox"], a');
                    for (const ctrl of headerControls) considerControl(ctrl, true);
                }
                const globalTopControls = document.body.querySelectorAll('button, [role="button"]');
                for (const ctrl of globalTopControls) {
                    if (headerBar && headerBar.contains(ctrl)) continue;
                    considerControl(ctrl, false);
                }

                const availW = Math.max(160, rightLimit - leftLimit - 28);
                const finalW = Math.min(BASE_W, Math.floor(availW));
                const finalRight = Math.max(12, Math.round(winW - (rightLimit - 14)));

                if (Math.abs(finalRight - lastBadgeRight) >= 2) {
                    lastBadgeRight = finalRight;
                    el.style.right = `${finalRight}px`;
                }
                if (Math.abs(finalW - lastBadgeWidth) >= 2) {
                    lastBadgeWidth = finalW;
                    el.style.width = `${finalW}px`;
                    el.style.minWidth = `${finalW}px`;
                    el.style.maxWidth = `${finalW}px`;
                }
            } catch (_re) {}
        };

        const scheduleReposition = () => {
            setTimeout(repositionBadge, 60);
            setTimeout(repositionBadge, 260);
        };

        refresh();
        scheduleReposition();
        window.addEventListener('resize', scheduleReposition);
        document.addEventListener('pointerup', scheduleReposition, true);
        setInterval(repositionBadge, 800);
        setInterval(refresh, 15000);
        setInterval(checkNativeCompactionDrop, 150);
    };

    const boot = () => {
        try { installTokenStatusBadge(); } catch (_e) {}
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

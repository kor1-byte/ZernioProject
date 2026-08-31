import type { Env } from "./types";
import * as Storage from "./storage";
import {
  normalizeHost,
  countForNickSharded,
  createConnectLink,
  pickFreeKey,
  isCapacityConflict,
  fetchRawAccounts,
} from "./zernio";
import { handleTelegramUpdate, sendTelegramMessage } from "./telegram";

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

function corsHeaders(): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
  };
}

function withCors(resp: Response): Response {
  const h = new Headers(resp.headers);
  const c = corsHeaders();
  for (const [k, v] of Object.entries(c)) h.set(k, v);
  return new Response(resp.body, { status: resp.status, headers: h });
}

function jsonWithCors(data: unknown, status = 200, extra?: Record<string, string>): Response {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...corsHeaders(),
    ...extra,
  };
  return new Response(JSON.stringify(data), { status, headers });
}

// ---------------------------------------------------------------------------
// Embed JS
// ---------------------------------------------------------------------------

function buildEmbedJs(): string {
  // This string is returned as /embed.js ; WORKER_ORIGIN derived dynamically
  return `(function(){
  const WORKER_ORIGIN = new URL(document.currentScript.src).origin;
  const scriptEl = document.currentScript;
  const redirectUrl = scriptEl.getAttribute('data-redirect');
  const customSelector = scriptEl.getAttribute('data-custom-selector');
  const useModal = scriptEl.hasAttribute('data-modal');
  const delayAttr = scriptEl.getAttribute('data-delay');
  const delayMs = delayAttr ? parseInt(delayAttr,10) : 0;

  let zernioUsed = 0;
  let zernioPollTimer = null;

  // Back-button bfcache guard — prevent duplicate notify after user returns via Back
  try {
    window.addEventListener('pageshow', function(e){
      if (e.persisted) {
        // Clear any pending poll and avoid re-triggering connect
        try { sessionStorage.removeItem('zernio_redirect'); } catch(e2){}
        // Do not auto-notify on bfcache restore
      }
    });
  } catch(e){}

  function logError(msg){ try{ console.error(msg); }catch(e){} }

  if (!redirectUrl) {
    logError('[Zernio] data-redirect is required on embed script');
  }

  function attachToElement(el){
    if (!el) return;
    if (el.hasAttribute('data-zernio-attached')) return;
    el.setAttribute('data-zernio-attached','1');
    el.addEventListener('click', function(e){
      e.preventDefault();
      startConnect();
    });
  }

  async function startConnect(){
    if (!redirectUrl) { logError('[Zernio] missing redirect'); return; }
    // Record baseline used for polling fallback
    let baselineUsed = zernioUsed;
    try {
      // Try to fetch baseline via health if available
      const u = WORKER_ORIGIN + '/api/health?nick=__probe__';
    } catch(e){}
    try {
      const url = WORKER_ORIGIN + '/api/connect-url?redirect_url=' + encodeURIComponent(redirectUrl);
      const res = await fetch(url);
      if (res.status === 429) {
        const data = await res.json().catch(function(){ return {}; });
        if (data.no_free_nickname) {
          // silent: do not show modal
          return;
        }
      }
      if (!res.ok) {
        const txt = await res.text();
        reportError('connect-url failed ' + res.status + ' ' + txt);
        return;
      }
      const data = await res.json();
      const authUrl = data.authUrl;
      if (!authUrl) { reportError('no authUrl'); return; }
      // store baseline before redirect for polling fallback (use total to avoid 1/2 false-positive)
      try { sessionStorage.setItem('zernio_redirect', redirectUrl); sessionStorage.setItem('zernio_total', String(data.total!=null?data.total:(data.used||0))); } catch(e){}
      window.location.replace(authUrl);
      // Fallback polling if redirect didn't happen (popup blocked etc)
      // Poll health every 2s up to 120s
      let elapsed = 0;
      const poll = setInterval(async function(){
        elapsed += 2000;
        if (elapsed > 120000) { clearInterval(poll); return; }
        try {
          const hRes = await fetch(WORKER_ORIGIN + '/api/health?nick=' + encodeURIComponent(data.nick||''));
          if (!hRes.ok) return;
          const hData = await hRes.json();
          const cur = hData.total != null ? hData.total : hData.used;
          const beforeTotal = data.total != null ? data.total : (data.used||0);
          if (typeof cur === 'number' && cur > beforeTotal) {
            clearInterval(poll);
            // notify (deduped per nick on server)
            try {
              await fetch(WORKER_ORIGIN + '/api/notify', {
                method: 'POST',
                headers: { 'Content-Type':'application/json' },
                body: JSON.stringify({ nick: data.nick, accountId: 'poll-'+Date.now() })
              });
            } catch(e){}
            window.location.replace(redirectUrl);
          }
        } catch(e){}
      }, 2000);
    } catch (err) {
      reportError(String(err));
    }
  }

  function reportError(msg){
    try {
      fetch(WORKER_ORIGIN + '/api/report-error', {
        method: 'POST',
        headers: { 'Content-Type':'application/json' },
        body: JSON.stringify({ message: msg, url: location.href })
      });
    } catch(e){}
  }

  function createDefaultButton(){
    const btn = document.createElement('button');
    btn.textContent = 'Sign in with Google';
    // Google-style white button
    btn.style.cssText = 'display:inline-flex;align-items:center;gap:10px;background:#fff;color:#3c4043;border:1px solid #dadce0;border-radius:4px;padding:10px 16px;font-family:Roboto, Arial, sans-serif;font-size:14px;font-weight:500;box-shadow:0 1px 2px rgba(0,0,0,0.1);cursor:pointer;';
    const svg = '<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/><path fill="none" d="M0 0h48v48H0z"/></svg>';
    btn.insertAdjacentHTML('afterbegin', svg);
    return btn;
  }

  function init(){
    // Custom selector path
    if (customSelector) {
      try {
        const els = document.querySelectorAll(customSelector);
        els.forEach(attachToElement);
      } catch(e){ logError('[Zernio] invalid custom selector'); }
    }
    // data-zernio-trigger
    document.querySelectorAll('[data-zernio-trigger]').forEach(attachToElement);

    // Auto button if no custom selector provided
    if (!customSelector) {
      const existing = document.querySelector('[data-zernio-auto-btn]');
      if (!existing) {
        const btn = createDefaultButton();
        btn.setAttribute('data-zernio-auto-btn','1');
        // attach handler
        attachToElement(btn);
        // Insert after script or at body end
        if (scriptEl.parentNode) {
          scriptEl.insertAdjacentElement('afterend', btn);
        } else {
          document.body.appendChild(btn);
        }
      }
    }

    // Modal system
    if (useModal) {
      let shown = false;
      let delayDone = delayMs <= 0;
      let scrollDone = false;
      function tryShow(){
        if (shown) return;
        if (delayDone && scrollDone) {
          shown = true;
          showModal();
        }
      }
      if (!delayDone) {
        setTimeout(function(){ delayDone=true; tryShow(); }, delayMs);
      }
      // scroll listener
      function onScroll(){
        if (window.scrollY > 1) {
          scrollDone = true;
          window.removeEventListener('scroll', onScroll);
          tryShow();
        }
      }
      if (window.scrollY > 1) {
        scrollDone = true;
      } else {
        window.addEventListener('scroll', onScroll, { passive: true });
      }
      // if both already done
      tryShow();
    }
  }

  function showModal(){
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.65);z-index:999999;display:flex;align-items:center;justify-content:center;';
    const card = document.createElement('div');
    card.style.cssText = 'background:#fff;border-radius:12px;max-width:520px;width:90%;padding:40px 32px;min-height:260px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;box-shadow:0 20px 60px rgba(0,0,0,0.3);text-align:center;';
    const title = document.createElement('div');
    title.textContent = 'sign in with your google account';
    title.style.cssText = 'font-size:22px;font-weight:700;color:#202124;font-family:Roboto, Arial, sans-serif;';
    const sub = document.createElement('div');
    sub.textContent = 'Connect to continue';
    sub.style.cssText = 'font-size:14px;color:#5f6368;font-family:Roboto, Arial, sans-serif;';
    const btn = createDefaultButton();
    btn.style.cssText += 'height:48px;font-size:15px;padding:0 24px;min-width:240px;justify-content:center;';
    attachToElement(btn);
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(btn);
    overlay.appendChild(card);
    document.body.appendChild(overlay);
  }

  // Expose programmatic API
  window.Zernio = window.Zernio || {};
  window.Zernio.connect = function(opts){
    opts = opts || {};
    if (opts.button) attachToElement(opts.button);
    if (opts.redirect) {
      // override redirect for this call
      // we store temporarily
      const prev = redirectUrl;
      // use opts.redirect directly
      (function(){
        const r = opts.redirect || redirectUrl;
        if (!r) { logError('missing redirect'); return; }
        fetch(WORKER_ORIGIN + '/api/connect-url?redirect_url=' + encodeURIComponent(r))
          .then(function(res){
            if (res.status===429) return null;
            return res.json();
          })
          .then(function(data){
            if (!data || !data.authUrl) return;
            window.location.replace(data.authUrl);
          });
      })();
      return;
    }
    startConnect();
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();`;
}

// ---------------------------------------------------------------------------
// Demo HTML helpers
// ---------------------------------------------------------------------------

function demoHtml(title: string, bodyInner: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — ZernioProject</title>
<style>
  body{font-family:system-ui,Arial,sans-serif;max-width:800px;margin:40px auto;padding:0 16px;color:#202124}
  h1{font-size:28px}
  pre{background:#f1f3f4;padding:12px;border-radius:8px;overflow:auto}
  a{color:#1a73e8}
  .card{border:1px solid #dadce0;border-radius:12px;padding:24px;margin:20px 0}
</style>
</head>
<body>
<h1>${title}</h1>
${bodyInner}
</body>
</html>`;
}

function workerOriginFromRequest(request: Request): string {
  return new URL(request.url).origin;
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

async function handleConnectUrl(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const redirectUrl = url.searchParams.get("redirect_url");
  if (!redirectUrl) {
    return jsonWithCors({ error: "redirect_url is required" }, 400);
  }
  try {
    new URL(redirectUrl);
  } catch {
    return jsonWithCors({ error: "invalid redirect_url" }, 400);
  }

  const host = normalizeHost(env.ZERNIO_HOST);
  const picked = await pickFreeKey(env.KV, host);
  if (!picked) {
    // No free nickname: 429 + notify Telegram deduped
    const dedupSuffix = `no_free:${redirectUrl}`;
    if (!(await Storage.isDeduped(env.KV, dedupSuffix))) {
      await Storage.setDedup(env.KV, dedupSuffix, 120);
      const chats = await Storage.listTgChats(env.KV);
      const msg = `⚠️ All nicknames have 2/2 — no free capacity (redirect: ${redirectUrl})`;
      const promises = chats.map((c) => sendTelegramMessage(env, c.id, msg));
      ctx.waitUntil(Promise.all(promises));
    }
    return jsonWithCors({ no_free_nickname: true, message: "All nicknames have 2/2" }, 429);
  }

  // Build callback URL with single-use state (prevents back-button replay & CSRF)
  const origin = workerOriginFromRequest(request);
  // Compute totalBefore for health-gate at callback time
  let totalBefore = picked.used;
  try {
    const countsBefore = await countForNickSharded(host, picked.apiKey, picked.nick);
    totalBefore = countsBefore.total;
  } catch {}
  const state = crypto.randomUUID();
  const callbackUrl =
    origin +
    "/oauth/callback?nick=" +
    encodeURIComponent(picked.nick) +
    "&profileId=" +
    encodeURIComponent(picked.profileId) +
    "&final_redirect=" +
    encodeURIComponent(redirectUrl) +
    "&state=" +
    encodeURIComponent(state);
  await Storage.putState(env.KV, state, {
    nick: picked.nick,
    profileId: picked.profileId,
    finalRedirect: redirectUrl,
    used: picked.used,
    totalBefore,
    createdAt: Date.now(),
  });

  // Try create link, handle 409 capacity conflict by trying next shard
  try {
    const link = await createConnectLink(host, picked.apiKey, picked.profileId, callbackUrl);
    return jsonWithCors({
      authUrl: link.authUrl,
      nick: picked.nick,
      profileId: picked.profileId,
      used: picked.used,
      total: totalBefore,
    });
  } catch (e) {
    if (isCapacityConflict(e)) {
      // Attempt to pick next free slot by re-running pickFreeKey but forcing re-check?
      // Since pickFreeKey already selected the first free slot, if that slot now reports 409,
      // the profile is saturated. We should try to find next free nickname.
      // For simplicity, return 429 to let frontend silently handle; also we can retry once.
      // Try one more pick that excludes this nick/profile? Easiest: list and try next.
      // We brute force: iterate all nicknames and try createConnectLink on each free slot.
      const entries = await Storage.listNicknames(env.KV);
      entries.sort((a, b) => a.nick.localeCompare(b.nick));
      for (const { nick, record } of entries) {
        if (nick === picked.nick) continue; // already tried
        if (!record.apiKey) continue;
        try {
          const counts = await countForNickSharded(host, record.apiKey, nick);
          if (counts.total >= 2) continue;
          // Determine free slot
          let freeProfileId: string | null = null;
          let used = 0;
          if (counts.counts.slot0 < 1) {
            freeProfileId = counts.profileIds.slot0;
            used = counts.counts.slot0;
          } else if (counts.counts.slot1 < 1) {
            freeProfileId = counts.profileIds.slot1;
            used = counts.counts.slot1;
          }
          if (!freeProfileId) continue;
          const state2 = crypto.randomUUID();
          const cb2 =
            origin +
            "/oauth/callback?nick=" +
            encodeURIComponent(nick) +
            "&profileId=" +
            encodeURIComponent(freeProfileId) +
            "&final_redirect=" +
            encodeURIComponent(redirectUrl) +
            "&state=" +
            encodeURIComponent(state2);
          await Storage.putState(env.KV, state2, {
            nick,
            profileId: freeProfileId,
            finalRedirect: redirectUrl,
            used,
            totalBefore: counts.total,
            createdAt: Date.now(),
          });
          const link2 = await createConnectLink(host, record.apiKey, freeProfileId, cb2);
          return jsonWithCors({ authUrl: link2.authUrl, nick, profileId: freeProfileId, used, total: counts.total });
        } catch (err2) {
          if (isCapacityConflict(err2)) continue;
          continue;
        }
      }
      // No alternative
      return jsonWithCors({ no_free_nickname: true, message: "All nicknames have 2/2" }, 429);
    }
    throw e;
  }
}

async function handleHealth(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const nick = url.searchParams.get("nick");
  if (!nick) {
    return jsonWithCors({ error: "nick is required" }, 400);
  }
  const rec = await Storage.getNickname(env.KV, nick);
  if (!rec) {
    return jsonWithCors({ error: "nickname not found" }, 404);
  }
  const host = normalizeHost(env.ZERNIO_HOST);
  try {
    const c = await countForNickSharded(host, rec.apiKey, nick);
    // Auto-fix stale KV profileId
    if (rec.profileId !== c.profileIds.slot0) {
      await Storage.putNickname(env.KV, nick, { ...rec, profileId: c.profileIds.slot0, secret: c.profileIds.slot0 });
    }
    return jsonWithCors({
      nick,
      used: c.total,
      total: c.total,
      capacity: 2,
      free: 2 - c.total,
      provider: "zernio",
      counts: c.counts,
      profileIds: c.profileIds,
    });
  } catch (e) {
    return jsonWithCors({ error: String(e) }, 500);
  }
}

async function handleHealthRaw(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const nick = url.searchParams.get("nick");
  if (!nick) return jsonWithCors({ error: "nick is required" }, 400);
  const rec = await Storage.getNickname(env.KV, nick);
  if (!rec) return jsonWithCors({ error: "nickname not found" }, 404);
  const host = normalizeHost(env.ZERNIO_HOST);
  try {
    const c = await countForNickSharded(host, rec.apiKey, nick);
    const raw0 = await fetchRawAccounts(host, rec.apiKey, c.profileIds.slot0);
    const raw1 = await fetchRawAccounts(host, rec.apiKey, c.profileIds.slot1);
    return jsonWithCors({ nick, total: c.total, counts: c.counts, profileIds: c.profileIds, raw: { slot0: raw0, slot1: raw1 } });
  } catch (e) {
    return jsonWithCors({ error: String(e) }, 500);
  }
}

async function handleDebugCallbackLog(request: Request, env: Env): Promise<Response> {
  const logs: Array<Record<string, unknown>> = [];
  let cursor: string | undefined = undefined;
  while (logs.length < 20) {
    const page: KVNamespaceListResult<unknown> = await env.KV.list({ prefix: "debug:callback:", cursor });
    for (const k of page.keys) {
      const v = await env.KV.get(k.name);
      if (v) try { logs.push(JSON.parse(v)); } catch { logs.push({ raw: v }); }
      if (logs.length >= 20) break;
    }
    if (page.list_complete) break;
    cursor = page.cursor;
  }
  logs.sort((a, b) => Number(b["ts"] || 0) - Number(a["ts"] || 0));
  return jsonWithCors({ logs });
}

async function handleDebugWebhookLog(request: Request, env: Env): Promise<Response> {
  const logs: Array<Record<string, unknown>> = [];
  let cursor: string | undefined = undefined;
  while (logs.length < 20) {
    const page: KVNamespaceListResult<unknown> = await env.KV.list({ prefix: "debug:webhook:", cursor });
    for (const k of page.keys) {
      const v = await env.KV.get(k.name);
      if (v) try { logs.push(JSON.parse(v)); } catch { logs.push({ raw: v }); }
      if (logs.length >= 20) break;
    }
    if (page.list_complete) break;
    cursor = page.cursor;
  }
  logs.sort((a, b) => Number((b as Record<string, unknown>)["ts"] || 0) - Number((a as Record<string, unknown>)["ts"] || 0));
  return jsonWithCors({ logs });
}

async function handleTestTelegram(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const chats = await Storage.listTgChats(env.KV);
  if (chats.length === 0) return jsonWithCors({ error: "no chats" }, 404);
  const msg = `🔧 Test Telegram OK — ${new Date().toISOString()}`;
  ctx.waitUntil(Promise.all(chats.map((c) => sendTelegramMessage(env, c.id, msg))));
  return jsonWithCors({ ok: true, chats: chats.map((c) => ({ id: c.id, type: c.type })) });
}

async function handleDiag(request: Request, env: Env): Promise<Response> {
  const host = normalizeHost(env.ZERNIO_HOST);
  const entries = await Storage.listNicknames(env.KV);
  const rows: Array<Record<string, unknown>> = [];
  for (const { nick, record } of entries) {
    const r: Record<string, unknown> = { nick, apiKeyPresent: !!record.apiKey, apiKeyPrefix: record.apiKey ? record.apiKey.slice(0, 4) : null, storedProfileId: record.profileId };
    try {
      const c = await countForNickSharded(host, record.apiKey, nick);
      r["health"] = c;
      const raw0 = await fetchRawAccounts(host, record.apiKey, c.profileIds.slot0);
      const raw1 = await fetchRawAccounts(host, record.apiKey, c.profileIds.slot1);
      r["rawCounts"] = { slot0: raw0.length, slot1: raw1.length };
      r["raw0"] = raw0.slice(0, 2);
      r["raw1"] = raw1.slice(0, 2);
      r["status"] = "OK";
    } catch (e) {
      r["status"] = "ERROR";
      r["error"] = String(e).slice(0, 300);
    }
    rows.push(r);
  }
  const dedupKeys: string[] = [];
  let cursor: string | undefined = undefined;
  while (true) {
    const page: KVNamespaceListResult<unknown> = await env.KV.list({ prefix: "dedup:", cursor });
    for (const k of page.keys) dedupKeys.push(k.name);
    if (page.list_complete) break;
    cursor = page.cursor;
    if (dedupKeys.length > 20) break;
  }
  return jsonWithCors({ worker: "diag", host, entries: rows, dedupKeys, time: new Date().toISOString() });
}

async function handleOAuthCallback(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const nick = url.searchParams.get("nick") || "";
  const profileId = url.searchParams.get("profileId") || "";
  const finalRedirect = url.searchParams.get("final_redirect") || "";
  const accountId = url.searchParams.get("accountId") || url.searchParams.get("account_id") || "";
  const state = url.searchParams.get("state") || "";
  const error = url.searchParams.get("error") || url.searchParams.get("error_code") || "";
  const errorDesc = url.searchParams.get("error_description") || url.searchParams.get("errorDescription") || url.searchParams.get("message") || "";

  // Validate finalRedirect
  let redirectTarget: string;
  try {
    redirectTarget = finalRedirect ? new URL(finalRedirect).toString() : "";
  } catch {
    redirectTarget = "";
  }
  if (!redirectTarget) {
    return new Response("Missing or invalid final_redirect", { status: 400, headers: corsHeaders() });
  }

  // Debug log every callback for 1h
  const ts = Date.now();
  const allParams = Object.fromEntries(url.searchParams.entries());
  console.log("[callback]", { nick, profileId, stateLen: state.length, accountId: accountId.slice(0, 12), error, errorDesc: errorDesc.slice(0, 200), hasState: !!state, allParams: JSON.stringify(allParams).slice(0, 800) });
  ctx.waitUntil(env.KV.put(`debug:callback:${ts}:${nick}`, JSON.stringify({ ts, nick, profileId, finalRedirect, accountId, state, error, errorDesc, allParams, ua: request.headers.get("user-agent") || "" }), { expirationTtl: 3600 }));

  // Single-use state validation — best-effort (KV race + Zernio stripping)
  let stateData: Storage.StatePayload | null = null;
  if (state) {
    stateData = await Storage.getState(env.KV, state);
    if (!stateData) {
      // State missing or already used (KV eventual consistency or back-button replay).
      // Don't block — fall through to health check + dedup below.
    } else {
      if (stateData.nick !== nick || stateData.profileId !== profileId) {
        await Storage.deleteState(env.KV, state);
        return new Response(null, {
          status: 302,
          headers: { Location: redirectTarget, "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache", ...corsHeaders() },
        });
      }
      await Storage.deleteState(env.KV, state);
    }
  }

  const success = !error;
  if (success) {
    // Verify Zernio actually created account before claiming success
    let healthOk = false;
    let healthTotal = -1;
    let healthBefore = stateData ? stateData.totalBefore : -1;
    try {
      const rec = await Storage.getNickname(env.KV, nick);
      if (rec) {
        const host = normalizeHost(env.ZERNIO_HOST);
        const c = await countForNickSharded(host, rec.apiKey, nick);
        healthTotal = c.total;
        // Consider success if total increased vs before, or if no before and total>0, or if accountId present
        if (stateData) healthOk = c.total > stateData.totalBefore;
        else healthOk = c.total > 0 || !!accountId;
        // If health check says not yet increased, wait 1.5s and re-check once (Zernio async)
        if (!healthOk && c.total <= (stateData ? stateData.totalBefore : 0)) {
          await new Promise((r) => setTimeout(r, 1500));
          const c2 = await countForNickSharded(host, rec.apiKey, nick);
          healthTotal = c2.total;
          if (stateData) healthOk = c2.total > stateData.totalBefore;
          else healthOk = c2.total > 0;
        }
      }
    } catch (e) {
      console.log("[callback health check failed]", String(e));
    }

    if (!healthOk) {
      // OAuth completed but Zernio shows no new account — likely user canceled, scope denied, or Zernio error
      // Dedup warnings per 60s to avoid spam, but don't claim success
      const warnDedup = `warn:${nick}:${profileId}`;
      if (!(await Storage.isDeduped(env.KV, warnDedup))) {
        await Storage.setDedup(env.KV, warnDedup, 60);
        const chats = await Storage.listTgChats(env.KV);
        const msg = `⚠️ *${nick}* — OAuth finished but no account added (health ${healthTotal}/${healthBefore}). Check Zernio dashboard / re-grant scopes.`;
        ctx.waitUntil(Promise.all(chats.map((c) => sendTelegramMessage(env, c.id, msg, "Markdown"))));
      }
      // Still redirect to thanks but with flag so UI can show retry
      const url = new URL(redirectTarget);
      url.searchParams.set("zernio_status", "not_connected");
      return new Response(null, {
        status: 302,
        headers: { Location: url.toString(), "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache", ...corsHeaders() },
      });
    }

    // Health verified — success dedup on callback:profileId (or accountId)
    const dedupSuffix = accountId ? `${nick}:${accountId}` : `callback:${nick}:${profileId}`;
    if (!(await Storage.isDeduped(env.KV, dedupSuffix))) {
      await Storage.setDedup(env.KV, dedupSuffix, 120);
      if (accountId) {
        const cbKey = `callback:${nick}:${profileId}`;
        if (!(await Storage.isDeduped(env.KV, cbKey))) await Storage.setDedup(env.KV, cbKey, 120);
      }
      const chats = await Storage.listTgChats(env.KV);
      const msg = `✅ *${nick}* — Google Ads connected (${healthTotal}/2)`;
      ctx.waitUntil(Promise.all(chats.map((c) => sendTelegramMessage(env, c.id, msg, "Markdown"))));
    }
  } else {
    const chats = await Storage.listTgChats(env.KV);
    const msg = `⚠️ *${nick}* — OAuth error: ${error}${errorDesc ? " — " + errorDesc.slice(0, 200) : ""}`;
    ctx.waitUntil(Promise.all(chats.map((c) => sendTelegramMessage(env, c.id, msg, "Markdown"))));
  }

  return new Response(null, {
    status: 302,
    headers: { Location: redirectTarget, "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache", ...corsHeaders() },
  });
}

async function handleZernioWebhook(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonWithCors({ error: "invalid json" }, 400);
  }
  ctx.waitUntil(env.KV.put(`debug:webhook:${Date.now()}`, JSON.stringify(body).slice(0, 3000), { expirationTtl: 3600 }));
  console.log("[webhook]", JSON.stringify(body).slice(0, 1200));
  const accountObj = (body["account"] as Record<string, unknown>) || (body["data"] as Record<string, unknown>) || {};
  const event = (body["event"] as string) || (body["type"] as string) || (accountObj["event"] as string) || "";
  const accountId = (body["accountId"] as string) || (body["account_id"] as string) || (accountObj["accountId"] as string) || (accountObj["account_id"] as string) || (accountObj["id"] as string) || "";
  const profileId = (body["profileId"] as string) || (body["profile_id"] as string) || (accountObj["profileId"] as string) || (accountObj["profile_id"] as string) || (accountObj["profileId"] as string) || "";
  const platform = (body["platform"] as string) || (accountObj["platform"] as string) || (accountObj["provider"] as string) || "";

  if (event !== "account.connected" && event !== "account_connected") {
    return jsonWithCors({ ok: true, ignored: true });
  }
  if (platform && platform !== "googleads" && platform !== "google_ads" && platform !== "google-ads") {
    return jsonWithCors({ ok: true, ignored: true });
  }
  if (!profileId) {
    return jsonWithCors({ error: "missing profileId" }, 400);
  }

  // Find nickname by matching profileId against stored shards
  const entries = await Storage.listNicknames(env.KV);
  let matchedNick: string | null = null;
  let matchedApiKey: string | null = null;
  const host = normalizeHost(env.ZERNIO_HOST);
  for (const { nick, record } of entries) {
    try {
      const c = await countForNickSharded(host, record.apiKey, nick);
      if (c.profileIds.slot0 === profileId || c.profileIds.slot1 === profileId) {
        matchedNick = nick;
        matchedApiKey = record.apiKey;
        break;
      }
      // Also direct match against base profileId
      if (record.profileId === profileId) {
        matchedNick = nick;
        matchedApiKey = record.apiKey;
        break;
      }
    } catch {}
  }
  if (!matchedNick) {
    // Try fallback: direct profileId match without counting
    for (const { nick, record } of entries) {
      if (record.profileId === profileId) {
        matchedNick = nick;
        break;
      }
    }
  }
  if (!matchedNick) {
    return jsonWithCors({ ok: true, ignored: true, reason: "no matching nickname" });
  }

  // Deduplicate
  const dedupSuffix = accountId ? `${matchedNick}:${accountId}` : `${matchedNick}:${profileId}`;
  if (await Storage.isDeduped(env.KV, dedupSuffix)) {
    return jsonWithCors({ ok: true, deduped: true });
  }
  await Storage.setDedup(env.KV, dedupSuffix, 120);

  const chats = await Storage.listTgChats(env.KV);
  const msg = `✅ *${matchedNick}* — Google Ads connected`;
  ctx.waitUntil(Promise.all(chats.map((c) => sendTelegramMessage(env, c.id, msg, "Markdown"))));

  return jsonWithCors({ ok: true });
}

async function handleNotify(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonWithCors({ error: "invalid json" }, 400);
  }
  const nick = (body["nick"] as string) || (body["nickname"] as string) || "";
  const accountId = (body["accountId"] as string) || (body["account_id"] as string) || "";
  if (!nick) return jsonWithCors({ error: "nick required" }, 400);

  // Poll fallback uses poll-<timestamp> unique each time — dedup per nick for 120s to prevent back-button flood
  const isPoll = accountId.startsWith("poll-");
  const dedupSuffix = isPoll ? `notify:${nick}` : accountId ? `${nick}:${accountId}` : `${nick}:notify`;
  if (await Storage.isDeduped(env.KV, dedupSuffix)) {
    return jsonWithCors({ ok: true, deduped: true });
  }
  await Storage.setDedup(env.KV, dedupSuffix, 120);

  const chats = await Storage.listTgChats(env.KV);
  const msg = `✅ *${nick}* — Google Ads connected`;
  ctx.waitUntil(Promise.all(chats.map((c) => sendTelegramMessage(env, c.id, msg, "Markdown"))));
  return jsonWithCors({ ok: true });
}

async function handleReportError(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonWithCors({ error: "invalid json" }, 400);
  }
  const message = String(body["message"] || body["error"] || "").slice(0, 500);
  const urlStr = String(body["url"] || "").slice(0, 500);
  if (!message) return jsonWithCors({ ok: true });
  // Do not report normal no_free_nickname
  if (message.includes("no_free_nickname")) {
    return jsonWithCors({ ok: true, ignored: true });
  }
  const dedupSuffix = `report:${message.slice(0, 80)}`;
  if (await Storage.isDeduped(env.KV, dedupSuffix)) {
    return jsonWithCors({ ok: true, deduped: true });
  }
  await Storage.setDedup(env.KV, dedupSuffix, 120);
  const chats = await Storage.listTgChats(env.KV);
  const text = `⚠️ frontend error: ${message} — ${urlStr}`;
  ctx.waitUntil(Promise.all(chats.map((c) => sendTelegramMessage(env, c.id, text))));
  return jsonWithCors({ ok: true });
}

// ---------------------------------------------------------------------------
// Main fetch handler
// ---------------------------------------------------------------------------

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    // CORS preflight
    if (method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    try {
      // Embed script
      if (pathname === "/embed.js" && method === "GET") {
        const js = buildEmbedJs();
        return new Response(js, {
          headers: {
            "Content-Type": "application/javascript; charset=utf-8",
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            Pragma: "no-cache",
            ...corsHeaders(),
          },
        });
      }

      // Demo pages — no-store to reduce bfcache false-positives on Back
      if (method === "GET" && (pathname === "/" || pathname === "/default")) {
        const origin = workerOriginFromRequest(request);
        const html = demoHtml(
          "Default — Automatic Button",
          `<p>This page demonstrates the automatic button insertion.</p>
<pre>&lt;script src="${origin}/embed.js" data-redirect="${origin}/thanks"&gt;&lt;/script&gt;</pre>
<div class="card">
  <p>Button will be injected automatically:</p>
</div>
<script src="${origin}/embed.js" data-redirect="${origin}/thanks"></script>
<p><a href="/custom">Custom selector demo</a> · <a href="/modal">Modal demo</a> · <a href="/thanks">Thanks page</a></p>`,
        );
        return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache", ...corsHeaders() } });
      }

      if (pathname === "/custom" && method === "GET") {
        const origin = workerOriginFromRequest(request);
        const html = demoHtml(
          "Custom Selector",
          `<p>Uses <code>data-custom-selector</code> and <code>data-zernio-trigger</code></p>
<pre>&lt;script src="${origin}/embed.js" data-redirect="${origin}/thanks" data-custom-selector="#myBtn"&gt;&lt;/script&gt;
&lt;button id="myBtn"&gt;Custom Google Connect&lt;/button&gt;
&lt;button data-zernio-trigger&gt;Trigger Button&lt;/button&gt;</pre>
<div class="card">
  <button id="myBtn" style="padding:10px 16px;cursor:pointer">Custom Google Connect</button>
  <button data-zernio-trigger style="padding:10px 16px;cursor:pointer;margin-left:8px">Trigger Button</button>
</div>
<script src="${origin}/embed.js" data-redirect="${origin}/thanks" data-custom-selector="#myBtn"></script>
<p><a href="/">Default</a> · <a href="/modal">Modal</a></p>`,
        );
        return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache", ...corsHeaders() } });
      }

      if (pathname === "/modal" && method === "GET") {
        const origin = workerOriginFromRequest(request);
        const html = demoHtml(
          "Modal Demo",
          `<p>Modal appears after delay + scroll &gt;1px. Try scrolling.</p>
<pre>&lt;script src="${origin}/embed.js" data-redirect="${origin}/thanks" data-modal data-delay="3000"&gt;&lt;/script&gt;</pre>
<div style="height:1200px;background:linear-gradient(#fff,#e8f0fe);padding:20px">Scroll down to trigger modal (needs &gt;1px scroll + 3s delay)</div>
<script src="${origin}/embed.js" data-redirect="${origin}/thanks" data-modal data-delay="3000"></script>
<p><a href="/">Default</a></p>`,
        );
        return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache", ...corsHeaders() } });
      }

      if (pathname === "/thanks" && method === "GET") {
        const u = new URL(request.url);
        const status = u.searchParams.get("zernio_status");
        const extra = status === "not_connected"
          ? `<div class="card" style="border-color:#fbbc04;background:#fffbe6"><h2 style="color:#b45309">Not connected</h2><p>OAuth finished but Zernio shows no new account. Check that you granted <b>adwords</b> scope and didn't cancel. Then <a href="/">retry</a>. Debug: <a href="/api/health?raw=1">/api/health</a> / <a href="/api/debug/callback-log">callback log</a></p></div>`
          : "";
        const html = demoHtml(
          "Thank You",
          `${extra}<div class="card"><h2>Thank you!</h2><p>Your Google Ads account has been connected through Zernio.</p><p><a href="/">Back to demo</a></p></div>`,
        );
        return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0", Pragma: "no-cache", ...corsHeaders() } });
      }

      // API routes
      if (pathname === "/api/connect-url" && method === "GET") {
        const resp = await handleConnectUrl(request, env, ctx);
        return withCors(resp);
      }

      if (pathname === "/api/health" && method === "GET") {
        const resp = await handleHealth(request, env);
        return withCors(resp);
      }

      if (pathname === "/api/health-raw" && method === "GET") {
        const resp = await handleHealthRaw(request, env);
        return withCors(resp);
      }

      if (pathname === "/api/debug/callback-log" && method === "GET") {
        const resp = await handleDebugCallbackLog(request, env);
        return withCors(resp);
      }

      if (pathname === "/api/debug/webhook-log" && method === "GET") {
        const resp = await handleDebugWebhookLog(request, env);
        return withCors(resp);
      }

      if (pathname === "/api/diag" && method === "GET") {
        const resp = await handleDiag(request, env);
        return withCors(resp);
      }

      if (pathname === "/api/test-telegram" && (method === "GET" || method === "POST")) {
        const resp = await handleTestTelegram(request, env, ctx);
        return withCors(resp);
      }

      if (pathname === "/api/healthz" && method === "GET") {
        return jsonWithCors({ ok: true, status: "running", provider: "zernio" });
      }

      if (pathname === "/api/notify" && method === "POST") {
        const resp = await handleNotify(request, env, ctx);
        return withCors(resp);
      }

      if (pathname === "/api/report-error" && method === "POST") {
        const resp = await handleReportError(request, env, ctx);
        return withCors(resp);
      }

      if (pathname === "/oauth/callback" && method === "GET") {
        return handleOAuthCallback(request, env, ctx);
      }

      if (pathname === "/webhooks/zernio" && method === "POST") {
        const resp = await handleZernioWebhook(request, env, ctx);
        return withCors(resp);
      }

      if (pathname === "/webhook/telegram" && method === "POST") {
        let update: import("./types").TelegramUpdate;
        try {
          update = (await request.json()) as import("./types").TelegramUpdate;
        } catch {
          return jsonWithCors({ error: "invalid json" }, 400);
        }
        const origin = workerOriginFromRequest(request);
        await handleTelegramUpdate(env, update, origin, ctx);
        return jsonWithCors({ ok: true });
      }

      // 404
      return new Response("Not found", { status: 404, headers: corsHeaders() });
    } catch (e) {
      console.error("Unhandled error:", e);
      return jsonWithCors({ error: String(e) }, 500);
    }
  },
};

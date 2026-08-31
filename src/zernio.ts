import type { ShardedCounts, PickedSlot } from "./types";
import { isDeduped } from "./storage";
import * as Storage from "./storage";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function isZernioKey(key: string): boolean {
  return key.startsWith("sk_") || key.startsWith("zrk_");
}

export function normalizeHost(raw: string | undefined): string {
  const def = "https://zernio.com/api";
  let h = (raw || def).trim();
  // Remove trailing slashes
  h = h.replace(/\/+$/, "");
  // Ensure we have exactly .../api as base, not .../api/api
  // If ends with /api already, keep as is; otherwise append /api if not present
  // Normalize so that h is the base for /v1/... — so h should end with /api
  if (!h.endsWith("/api")) {
    // if host is https://zernio.com -> append /api
    // also handle if host is https://zernio.com/ -> already trimmed
    h = h + "/api";
  }
  // If someone passed https://zernio.com/api/api, collapse
  h = h.replace(/\/api\/api$/, "/api");
  return h;
}

function zUrl(host: string, path: string): string {
  const base = normalizeHost(host);
  if (!path.startsWith("/")) path = "/" + path;
  return base + path;
}

function authHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

// ---------------------------------------------------------------------------
// Profile functions
// ---------------------------------------------------------------------------

export async function ensureProfile(
  host: string,
  apiKey: string,
  nickname: string,
): Promise<string> {
  // 1. Search GET /v1/profiles?name=<nickname>
  const searchUrl = zUrl(host, `/v1/profiles?name=${encodeURIComponent(nickname)}`);
  const res = await fetch(searchUrl, {
    method: "GET",
    headers: authHeaders(apiKey),
  });

  if (res.ok) {
    const data = (await res.json()) as unknown;
    const id = extractExactProfileId(data, nickname);
    if (id) return id;
  } else if (res.status !== 404) {
    // For non-404 errors, we still try to parse but continue to creation fallback
    // If 401/403, probe will have failed earlier; we let creation attempt surface error
  }

  // Create POST /v1/profiles { name: nickname } with idempotency key
  const createUrl = zUrl(host, "/v1/profiles");
  const createRes = await fetch(createUrl, {
    method: "POST",
    headers: {
      ...authHeaders(apiKey),
      "Idempotency-Key": `profile-${nickname}`,
      "X-Idempotency-Key": `profile-${nickname}`,
    },
    body: JSON.stringify({ name: nickname }),
  });

  if (createRes.ok) {
    const data = (await createRes.json()) as Record<string, unknown>;
    const id = (data["id"] as string) || (data["profileId"] as string) || (data["profile_id"] as string) || ((data["profile"] as Record<string, unknown>)?.["id"] as string);
    if (id && typeof id === "string") return id;
    // fallback: try to search again
    const retryRes = await fetch(searchUrl, { method: "GET", headers: authHeaders(apiKey) });
    if (retryRes.ok) {
      const retryData = (await retryRes.json()) as unknown;
      const retryId = extractExactProfileId(retryData, nickname);
      if (retryId) return retryId;
    }
    throw new Error(`ensureProfile: created but no id returned for ${nickname}`);
  }

  // If 409, inspect details.existingProfileId
  if (createRes.status === 409) {
    try {
      const body = (await createRes.json()) as Record<string, unknown>;
      const details = body["details"] as Record<string, unknown> | undefined;
      const existing = (details?.["existingProfileId"] as string) || (body["existingProfileId"] as string) || (body["profileId"] as string);
      if (existing && typeof existing === "string") return existing;
      // Also try to search again as fallback
      const search2 = await fetch(searchUrl, { method: "GET", headers: authHeaders(apiKey) });
      if (search2.ok) {
        const d2 = (await search2.json()) as unknown;
        const id2 = extractExactProfileId(d2, nickname);
        if (id2) return id2;
      }
    } catch {}
    throw new Error(`ensureProfile: 409 without existingProfileId for ${nickname}`);
  }

  const text = await createRes.text();
  throw new Error(`ensureProfile failed ${createRes.status}: ${text}`);
}

function extractExactProfileId(data: unknown, nickname: string): string | null {
  if (!data) return null;
  // Possible shapes: { data: [...] }, { profiles: [...] }, [...], { id, name }
  let arr: Array<Record<string, unknown>> | null = null;
  if (Array.isArray(data)) {
    arr = data as Array<Record<string, unknown>>;
  } else if (typeof data === "object" && data !== null) {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj["data"])) arr = obj["data"] as Array<Record<string, unknown>>;
    else if (Array.isArray(obj["profiles"])) arr = obj["profiles"] as Array<Record<string, unknown>>;
    else if (Array.isArray(obj["items"])) arr = obj["items"] as Array<Record<string, unknown>>;
    else if (typeof obj["id"] === "string" && typeof obj["name"] === "string") {
      // single profile object
      if (obj["name"] === nickname) return obj["id"] as string;
      return null;
    }
  }
  if (!arr) return null;
  for (const p of arr) {
    const name = (p["name"] as string) || (p["profileName"] as string) || "";
    const id = (p["id"] as string) || (p["profileId"] as string) || (p["_id"] as string) || "";
    if (name === nickname && typeof id === "string" && id) return id;
  }
  return null;
}

export async function getProfileIdForNick(
  host: string,
  apiKey: string,
  nickname: string,
): Promise<string | null> {
  const searchUrl = zUrl(host, `/v1/profiles?name=${encodeURIComponent(nickname)}`);
  const res = await fetch(searchUrl, { method: "GET", headers: authHeaders(apiKey) });
  if (!res.ok) return null;
  const data = (await res.json()) as unknown;
  return extractExactProfileId(data, nickname);
}

// ---------------------------------------------------------------------------
// Count connections
// ---------------------------------------------------------------------------

export async function fetchRawAccounts(
  host: string,
  apiKey: string,
  profileId: string,
): Promise<Array<Record<string, unknown>>> {
  const url = zUrl(host, `/v1/accounts?profileId=${encodeURIComponent(profileId)}&platform=googleads`);
  const res = await fetch(url, { method: "GET", headers: authHeaders(apiKey) });
  if (!res.ok) {
    if (res.status === 404) return [];
    const txt = await res.text();
    throw new Error(`fetchRawAccounts failed ${res.status}: ${txt}`);
  }
  const data = (await res.json()) as unknown;
  let arr: Array<Record<string, unknown>> | null = null;
  if (Array.isArray(data)) arr = data as Array<Record<string, unknown>>;
  else if (typeof data === "object" && data !== null) {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj["data"])) arr = obj["data"] as Array<Record<string, unknown>>;
    else if (Array.isArray(obj["accounts"])) arr = obj["accounts"] as Array<Record<string, unknown>>;
    else if (Array.isArray(obj["items"])) arr = obj["items"] as Array<Record<string, unknown>>;
  }
  return arr || [];
}

export async function countConnectionsZ(
  host: string,
  apiKey: string,
  profileId: string,
): Promise<number> {
  const arr = await fetchRawAccounts(host, apiKey, profileId);
  return countRelevantAccounts(arr);
}

function countRelevantAccounts(data: unknown): number {
  let arr: Array<Record<string, unknown>> | null = null;
  if (Array.isArray(data)) {
    arr = data as Array<Record<string, unknown>>;
  } else if (typeof data === "object" && data !== null) {
    const obj = data as Record<string, unknown>;
    if (Array.isArray(obj["data"])) arr = obj["data"] as Array<Record<string, unknown>>;
    else if (Array.isArray(obj["accounts"])) arr = obj["accounts"] as Array<Record<string, unknown>>;
    else if (Array.isArray(obj["items"])) arr = obj["items"] as Array<Record<string, unknown>>;
  }
  if (!arr) return 0;
  let count = 0;
  for (const acc of arr) {
    // platform filter is already via query, but double-check if field exists
    const platform = (acc["platform"] as string) || (acc["provider"] as string) || "googleads";
    if (platform && platform !== "googleads" && platform !== "google_ads" && platform !== "google-ads") {
      // if platform field explicitly differs, skip
      // But if no platform field, assume relevant (API already filtered)
      if (acc["platform"] !== undefined || acc["provider"] !== undefined) continue;
    }
    const status = String(acc["status"] || acc["state"] || "").toLowerCase();
    // Only skip hard-disconnected; keep invalid/expired visible so health doesn't hide occupied slot
    if (status === "disconnected" || status === "revoked") continue;
    count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Sharded helpers
// ---------------------------------------------------------------------------

export function shardedProfileName(nickname: string, slot: number): string {
  if (slot === 0) return nickname;
  if (slot === 1) return `${nickname}--2`;
  throw new Error(`Invalid slot ${slot}`);
}

export async function ensureProfileForSlot(
  host: string,
  apiKey: string,
  nickname: string,
  slot: number,
): Promise<string> {
  const name = shardedProfileName(nickname, slot);
  return ensureProfile(host, apiKey, name);
}

export async function countForNickSharded(
  host: string,
  apiKey: string,
  nickname: string,
): Promise<ShardedCounts> {
  // Ensure slot0 exists (it should, but lazy ensure)
  const p0 = await ensureProfileForSlot(host, apiKey, nickname, 0);
  const c0 = await countConnectionsZ(host, apiKey, p0);

  // For slot1, we need to check existence without necessarily creating.
  // Spec says: Lazily create slot 1 only when required (in pickFreeKey). So here we try to get without create.
  // But to report counts, we should handle missing profile as 0.
  let p1: string;
  let c1: number;
  const existingP1 = await getProfileIdForNick(host, apiKey, shardedProfileName(nickname, 1));
  if (existingP1) {
    p1 = existingP1;
    c1 = await countConnectionsZ(host, apiKey, p1);
  } else {
    // If not exists yet, create lazily to get stable profileId for reporting?
    // Spec says countForNickSharded must return profileIds for both slots. So we create slot1 if missing.
    // However pickFreeKey prefers to lazily create slot1 only when required. We still need a profileId for total.
    // Create if not exists to keep counts accurate (0/2 with empty slot1).
    p1 = await ensureProfileForSlot(host, apiKey, nickname, 1);
    c1 = await countConnectionsZ(host, apiKey, p1);
  }

  return {
    total: c0 + c1,
    counts: { slot0: c0, slot1: c1 },
    profileIds: { slot0: p0, slot1: p1 },
  };
}

// ---------------------------------------------------------------------------
// Create connect link
// ---------------------------------------------------------------------------

export async function createConnectLink(
  host: string,
  apiKey: string,
  profileId: string,
  redirectUrl: string,
): Promise<{ authUrl: string }> {
  const url = zUrl(
    host,
    `/v1/connect/googleads/ads?profileId=${encodeURIComponent(profileId)}&redirect_url=${encodeURIComponent(redirectUrl)}&force=true`,
  );
  const res = await fetch(url, {
    method: "GET",
    headers: authHeaders(apiKey),
  });
  if (res.ok) {
    const data = (await res.json()) as Record<string, unknown>;
    const authUrl = (data["authUrl"] as string) || (data["auth_url"] as string) || (data["url"] as string);
    if (!authUrl || typeof authUrl !== "string") throw new Error("createConnectLink: missing authUrl");
    return { authUrl };
  }
  if (res.status === 409) {
    // Profile already has a connection -> capacity conflict, let caller try next shard
    const body = await res.text();
    const err = new Error(`capacity conflict 409: ${body}`);
    (err as unknown as Record<string, unknown>)["isCapacityConflict"] = true;
    (err as unknown as Record<string, unknown>)["status"] = 409;
    throw err;
  }
  const text = await res.text();
  throw new Error(`createConnectLink failed ${res.status}: ${text}`);
}

export function isCapacityConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as Record<string, unknown>;
  return e["isCapacityConflict"] === true || e["status"] === 409;
}

// ---------------------------------------------------------------------------
// Probe credentials
// ---------------------------------------------------------------------------

export async function probeZernioKey(host: string, apiKey: string): Promise<boolean> {
  if (!isZernioKey(apiKey)) return false;
  const url = zUrl(host, "/v1/profiles?limit=1");
  const res = await fetch(url, { method: "GET", headers: authHeaders(apiKey) });
  return res.ok;
}

// ---------------------------------------------------------------------------
// Pick free nickname
// ---------------------------------------------------------------------------

export async function pickFreeKey(
  kv: KVNamespace,
  host: string,
): Promise<PickedSlot | null> {
  const entries = await Storage.listNicknames(kv);
  // Sort deterministically by nickname for stable "first free" behavior
  entries.sort((a, b) => a.nick.localeCompare(b.nick));

  for (const { nick, record } of entries) {
    const apiKey = record.apiKey;
    if (!apiKey || !isZernioKey(apiKey)) continue;

    try {
      // Count both shards, but with lazy slot1 creation optimization:
      // First ensure slot0 and count
      const p0 = await ensureProfileForSlot(host, apiKey, nick, 0);
      const c0 = await countConnectionsZ(host, apiKey, p0);
      if (c0 < 1) {
        // slot0 has capacity (capacity per profile is 1)
        return { nick, profileId: p0, used: c0, apiKey };
      }
      // slot0 full (1/1), try slot1
      // Lazily check/create slot1
      let p1: string;
      let c1: number;
      const existingP1 = await getProfileIdForNick(host, apiKey, shardedProfileName(nick, 1));
      if (existingP1) {
        p1 = existingP1;
        c1 = await countConnectionsZ(host, apiKey, p1);
      } else {
        // Lazily create slot1 only when slot0 is full and we need capacity
        p1 = await ensureProfileForSlot(host, apiKey, nick, 1);
        c1 = await countConnectionsZ(host, apiKey, p1);
      }
      const total = c0 + c1;
      if (total < 2) {
        // Prefer slot0 if it had capacity, otherwise slot1
        // c0 is 1, so pick slot1
        if (c1 < 1) {
          return { nick, profileId: p1, used: c1, apiKey };
        }
      }
      // total ===2 -> full, continue to next nickname
    } catch (e) {
      // If Zernio error for this nick (e.g., invalid key), skip to next
      console.error(`pickFreeKey skip ${nick}:`, e);
      continue;
    }
  }
  return null;
}

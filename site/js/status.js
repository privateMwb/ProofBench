// Live CI status of a repository's main branch, read from the public GitHub API (no token, no backend).
// Anonymous calls are limited to 60/hour per IP, so results are cached and every failure degrades to 'unknown'.
const BAD = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const IGNORED = new Set(['skipped', 'neutral', 'cancelled']);
const FRESH_MS = 10 * 60 * 1000;
const STALE_MS = 24 * 60 * 60 * 1000;

/** Reduce a commit's check runs to one state: failing > running > passing, or unknown when there are none. */
export function summarize(checkRuns) {
  const runs = (checkRuns || []).filter((r) => !IGNORED.has(r.conclusion));
  if (runs.length === 0) return { state: 'unknown', passed: 0, total: 0 };
  const passed = runs.filter((r) => r.status === 'completed' && !BAD.has(r.conclusion)).length;
  let state = 'passing';
  if (runs.some((r) => r.status !== 'completed')) state = 'running';
  if (runs.some((r) => r.status === 'completed' && BAD.has(r.conclusion))) state = 'failing';
  return { state, passed, total: runs.length };
}

function readCache(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function writeCache(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ }
}

/** Status of `repo`'s main branch: { state: passing|failing|running|unknown, passed, total, checkedAt }. */
export async function getMainStatus(repo, { fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  const key = `pb:ci:${repo}`;
  const cached = readCache(key);
  if (cached && now - cached.checkedAt < FRESH_MS) return cached;

  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${repo}/commits/main/check-runs?per_page=100`, {
      headers: { Accept: 'application/vnd.github+json' },
      signal: ctl.signal,
    });
    if (!res.ok) throw new Error(`GitHub API ${res.status}`);
    const body = await res.json();
    const result = { ...summarize(body.check_runs), checkedAt: now };
    writeCache(key, result);
    return result;
  } catch {
    // Offline, rate-limited or repo missing: keep showing the last known result for up to a day.
    if (cached && now - cached.checkedAt < STALE_MS) return cached;
    return { state: 'unknown', passed: 0, total: 0, checkedAt: now };
  } finally {
    clearTimeout(timer);
  }
}

export function timeAgo(ms, now = Date.now()) {
  const m = Math.max(0, Math.round((now - ms) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

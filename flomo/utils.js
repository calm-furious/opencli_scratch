/**
 * Shared helpers for flomo adapters.
 *
 * flomo is offline-first: every memo lives in an IndexedDB store on the
 * v.flomoapp.com origin. Read paths (list / search / tag-filter) all read
 * from there — no API call, no signing, no CORS. Write paths (create memo)
 * still hit https://flomoapp.com/api/v1/memo/ which requires:
 *   - Authorization: Bearer <access_token>
 *   - AppID: 1000
 *   - signed query string (timestamp + api_key + sign=md5(...))
 * The Bearer is held in a runtime variable inside the SPA bundle (not
 * localStorage / cookies), so writes are done by hooking the SPA's own
 * fetch via a one-shot XHR interceptor that captures the next outgoing
 * request's Authorization header.
 */

const FLOMO_DB = 'flomo';

export async function queryMemos(page, opts = {}) {
  const keyword = String(opts.keyword ?? '');
  const tag = String(opts.tag ?? '');
  const limit = Math.max(0, Number(opts.limit) || 0);
  const includeTotal = opts.includeTotal !== false;
  const result = await page.evaluate(`
    (async () => {
      const toText = (html) => String(html || '')
        .replace(/<br\\s*\\/?>/gi, '\\n')
        .replace(/<\\/p>\\s*<p[^>]*>/gi, '\\n')
        .replace(/<\\/?[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/[ \\t]+\\n/g, '\\n')
        .trim();
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open(${JSON.stringify(FLOMO_DB)});
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      if (!db.objectStoreNames.contains('memos')) {
        return { error: 'memos store not found in IndexedDB — make sure you are on https://v.flomoapp.com/mine and logged in' };
      }
      const tx = db.transaction('memos', 'readonly');
      const store = tx.objectStore('memos');
      const keywordNeedle = ${JSON.stringify(keyword)}.toLowerCase();
      const tagNeedle = ${JSON.stringify(tag)}.replace(/^#/, '').trim();
      const needScanAll = Boolean(keywordNeedle || tagNeedle);
      const includeTotal = ${JSON.stringify(includeTotal)};

      const shape = (m) => ({
        slug: m.slug,
        created_at: m.created_at,
        tags: Array.isArray(m.tags) ? m.tags : [],
        content: m.content,
        created_at_long: m.created_at_long,
        pin: m.pin,
      });

      const out = [];
      let total = includeTotal ? 0 : -1;

      if (!needScanAll && ${limit} > 0 && store.indexNames.contains('created_at_long')) {
        await new Promise((res, rej) => {
          const req = store.index('created_at_long').openCursor(null, 'prev');
          req.onerror = () => rej(req.error);
          req.onsuccess = () => {
            const c = req.result;
            if (!c || out.length >= ${limit}) { res(); return; }
            const m = c.value;
            if (!m.deleted_at_long) {
              if (includeTotal) total += 1;
              out.push(shape(m));
            }
            c.continue();
          };
        });
        db.close();
        return { memos: out, total };
      }

      const live = [];
      await new Promise((res, rej) => {
        const req = store.openCursor();
        req.onerror = () => rej(req.error);
        req.onsuccess = () => {
          const c = req.result;
          if (!c) { res(); return; }
          const m = c.value;
          if (!m.deleted_at_long) {
            live.push(m);
            if (includeTotal) total += 1;
          }
          c.continue();
        };
      });

      db.close();
      live.sort((a, b) => {
        if ((b.pin || 0) !== (a.pin || 0)) return (b.pin || 0) - (a.pin || 0);
        return (b.created_at_long || 0) - (a.created_at_long || 0);
      });

      for (const m of live) {
        if (tagNeedle) {
          const tags = Array.isArray(m.tags) ? m.tags : [];
          if (!tags.some(t => t === tagNeedle || t.startsWith(tagNeedle + '/'))) continue;
        }
        if (keywordNeedle) {
          const text = toText(m.content).toLowerCase();
          if (!text.includes(keywordNeedle)) continue;
        }
        out.push(shape(m));
        if (${limit} > 0 && out.length >= ${limit}) break;
      }
      return { memos: out, total };
    })()
  `);
  if (result?.error) {
    const { CommandExecutionError } = await import('@jackwener/opencli/errors');
    throw new CommandExecutionError(result.error);
  }
  return { memos: result?.memos || [], total: Number(result?.total) || 0 };
}

export async function readAllMemos(page) {
  const { memos } = await queryMemos(page, {});
  return memos;
}

export async function readMemoSnapshot(page) {
  const { memos, total } = await queryMemos(page, { limit: 1, includeTotal: false });
  return { total, top: memos[0] || null };
}

/**
 * Strip flomo's HTML wrapping back to plain text + inline #tags.
 * flomo stores content as HTML: <p>...</p><p>...</p> with <br> for soft breaks
 * and <span class="tag">#xxx</span> for tag pills.
 */
export function htmlToText(html) {
  if (!html) return '';
  return String(html)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<\/?[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

/**
 * Truncate to N visible chars, appending an ellipsis. Counts code points,
 * not UTF-16 units, so CJK is correct.
 */
export function truncate(text, max) {
  const codepoints = Array.from(text);
  if (codepoints.length <= max) return text;
  return codepoints.slice(0, max).join('') + '…';
}

export function memoUrl(slug) {
  return slug ? `https://v.flomoapp.com/mine/${slug}` : '';
}

/**
 * Tag-match: a memo matches `tag` if any of its tags equals `tag` or starts
 * with `tag + '/'` (hierarchical match, e.g. --tag=读书 matches 读书/技术).
 */
export function memoMatchesTag(memo, tag) {
  if (!tag) return true;
  const tags = Array.isArray(memo.tags) ? memo.tags : [];
  const needle = String(tag).replace(/^#/, '').trim();
  return tags.some(t => t === needle || t.startsWith(needle + '/'));
}

/**
 * Keyword match against the visible text of a memo (case-insensitive).
 */
export function memoMatchesKeyword(memo, keyword) {
  if (!keyword) return true;
  const text = htmlToText(memo.content);
  return text.toLowerCase().includes(String(keyword).toLowerCase());
}

export async function ensureOnMine(page) {
  const current = await page.getCurrentUrl?.();
  if (typeof current === 'string' && current.startsWith('https://v.flomoapp.com/mine')) return;
  await page.goto('https://v.flomoapp.com/mine', { waitUntil: 'none' });
}

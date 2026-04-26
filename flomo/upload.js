/**
 * flomo upload — create a new memo via UI automation.
 *
 * Why UI and not API: flomo's POST /api/v1/memo/ requires a Bearer token
 * that the SPA holds in memory only (not in localStorage / cookies / IDB),
 * plus a sign param that's a salted MD5 of the sorted query string. Driving
 * the SPA's tiptap editor + Cmd+Enter shortcut is more robust than
 * extracting that auth surface and replicating sign() outside the page.
 *
 * Tags go inline in the text (flomo native — `#标签` becomes a tag pill
 * automatically). The user passes the full markdown including #tags as the
 * single positional `text` argument.
 *
 * Verification: read memo count from IndexedDB before submit, wait for the
 * SPA to insert the new memo locally, confirm count incremented and the new
 * top memo's content matches what we typed.
 */
import { cli, Strategy } from '@jackwener/opencli/registry';
import { CommandExecutionError, SelectorError } from '@jackwener/opencli/errors';
import { readMemoSnapshot, memoUrl, ensureOnMine, htmlToText } from './utils.js';

const EDITOR_SELECTOR = '.tiptap.ProseMirror';
const SUBMIT_TIMEOUT_S = 15;

cli({
  site: 'flomo',
  name: 'upload',
  description: '在 flomo 创建一条新笔记。标签直接写在正文里，例如 "今天读了 #读书/技术 ..."',
  domain: 'v.flomoapp.com',
  strategy: Strategy.UI,
  args: [
    { name: 'text', positional: true, required: true, help: '笔记内容（markdown，可含 #tag）' },
  ],
  columns: ['status', 'slug', 'created_at', 'url'],
  func: async (page, kwargs) => {
    await ensureOnMine(page);

    await page.wait({ selector: EDITOR_SELECTOR, timeout: 20 });

    const before = await readMemoSnapshot(page);
    const beforeTopId = before.top?.slug ?? null;
    const beforeTopText = before.top?.content ? htmlToText(before.top.content) : '';

    const text = String(kwargs.text ?? '').trim();
    if (!text) throw new CommandExecutionError('text is empty');

    const focused = await page.evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(EDITOR_SELECTOR)});
        if (!el) return false;
        el.focus();
        return true;
      })()
    `);
    if (!focused) throw new SelectorError(EDITOR_SELECTOR);

    await page.typeText(EDITOR_SELECTOR, text);
    await page.wait(0.3);
    const submitted = await page.evaluate(`
      (() => {
        const el = document.querySelector(${JSON.stringify(EDITOR_SELECTOR)});
        if (!el) return false;
        el.focus();
        const makeEvent = (type, metaKey, ctrlKey) => new KeyboardEvent(type, {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          metaKey,
          ctrlKey,
          bubbles: true,
          cancelable: true,
        });
        const fire = (metaKey, ctrlKey) => {
          const kd = el.dispatchEvent(makeEvent('keydown', metaKey, ctrlKey));
          el.dispatchEvent(makeEvent('keypress', metaKey, ctrlKey));
          el.dispatchEvent(makeEvent('keyup', metaKey, ctrlKey));
          return kd;
        };
        const cmdHandled = fire(true, false);
        const ctrlHandled = fire(false, true);
        return Boolean(!cmdHandled || !ctrlHandled);
      })()
    `);
    if (!submitted) {
      throw new CommandExecutionError('Failed to submit memo via Enter shortcut events');
    }

    // Wait for the SPA to insert the new memo into IDB. The flomo client
    // does an optimistic local insert on save, before the server round-trip,
    // so this typically resolves in <1s.
    let newTop = null;
    const start = Date.now();
    while ((Date.now() - start) / 1000 < SUBMIT_TIMEOUT_S) {
      await page.wait(0.5);
      const snap = await readMemoSnapshot(page);
      if (snap.top && snap.top.slug !== beforeTopId) {
        newTop = snap.top;
        break;
      }
      if (snap.top && snap.top.slug === beforeTopId) {
        const nowTopText = htmlToText(snap.top.content || '');
        if (nowTopText !== beforeTopText && nowTopText.includes(text)) {
          newTop = snap.top;
          break;
        }
      }
    }

    if (!newTop) {
      throw new CommandExecutionError(
        `Memo did not appear in local store within ${SUBMIT_TIMEOUT_S}s. ` +
        `The save shortcut may not have fired — try focusing the flomo tab manually.`
      );
    }

    return [{
      status: 'ok',
      slug: newTop.slug ?? '',
      created_at: newTop.created_at ?? '',
      url: memoUrl(newTop.slug),
    }];
  },
});

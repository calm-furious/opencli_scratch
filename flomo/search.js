/**
 * flomo search — keyword + tag filter, reads from local IndexedDB cache.
 *
 * No-args call returns the most recent N memos (works as a "list recent").
 * --tag matches hierarchically (--tag=读书 matches 读书/技术).
 * --full disables content truncation.
 */
import { cli, Strategy } from '@jackwener/opencli/registry';
import { CliError } from '@jackwener/opencli/errors';
import {
  queryMemos,
  htmlToText,
  truncate,
  memoUrl,
  ensureOnMine,
} from './utils.js';

const PREVIEW_CHARS = 80;

cli({
  site: 'flomo',
  name: 'search',
  description: '搜索 flomo 笔记。可按关键词、--tag 标签过滤，或不带参数列出最近 N 条。',
  domain: 'v.flomoapp.com',
  strategy: Strategy.COOKIE,
  args: [
    { name: 'keyword', positional: true, required: false, help: '关键词（可选；与 --tag 任意组合）' },
    { name: 'tag', help: '标签路径，如 读书 或 读书/技术（不带 #；层级前缀也匹配）' },
    { name: 'limit', type: 'int', default: 20, help: '返回条数上限（默认 20）' },
    { name: 'full', type: 'boolean', default: false, help: '返回完整正文（默认截断到 80 字预览）' },
  ],
  columns: ['rank', 'created_at', 'tags', 'content', 'url'],
  func: async (page, kwargs) => {
    await ensureOnMine(page);

    const limit = Math.max(1, Number(kwargs.limit) || 20);
    const keyword = kwargs.keyword ?? '';
    const tag = kwargs.tag ?? '';

    const { memos } = await queryMemos(page, { keyword, tag, limit });

    if (!memos.length) {
      const what = [keyword && `keyword "${keyword}"`, tag && `tag "${tag}"`].filter(Boolean).join(' + ') || 'recent';
      throw new CliError('NOT_FOUND', `没有匹配的笔记 (${what})`);
    }

    return memos.map((m, i) => {
      const text = htmlToText(m.content);
      return {
        rank: i + 1,
        created_at: m.created_at || '',
        tags: Array.isArray(m.tags) ? m.tags.join(', ') : '',
        content: kwargs.full ? text : truncate(text, PREVIEW_CHARS),
        url: memoUrl(m.slug),
      };
    });
  },
});

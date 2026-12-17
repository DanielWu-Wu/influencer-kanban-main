import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearFeishuRecordsCache,
  fetchFeishuRecordSnapshot,
  mailCreatorFields,
  invalidateFeishuRecordsCache,
} from '../src/lib/feishu-record-cache';

test('同时强制刷新同一表共享请求，避免批量写入重复扫描', async () => {
  clearFeishuRecordsCache();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++; await new Promise((resolve) => setTimeout(resolve, 5));
    return Response.json({ success: true, data: { items: [], has_more: false } });
  };
  try {
    await Promise.all(Array.from({ length: 8 }, () => fetchFeishuRecordSnapshot('https://example.feishu.cn/base/refresh', { force: true })));
    assert.equal(calls, 1);
  } finally { globalThis.fetch = originalFetch; clearFeishuRecordsCache(); }
});

test('不完整分页不能被当成完整查重快照', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const withToken of [false, true]) {
      clearFeishuRecordsCache();
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return Response.json({ success: true, data: { items: [], has_more: true, page_token: withToken ? `page-${calls}` : undefined } });
      };
      await assert.rejects(fetchFeishuRecordSnapshot('https://example.feishu.cn/base/incomplete'), /无法|不完整/);
      assert.equal(calls, withToken ? 10 : 1);
    }
  } finally {
    globalThis.fetch = originalFetch;
    clearFeishuRecordsCache();
  }
});

test('飞书读满十页后继续取最后一条，复用完整投影，不能漏掉第 5001 条', async () => {
  clearFeishuRecordsCache();
  const original = globalThis.fetch;
  const url = 'https://example.feishu.cn/base/many';
  const fieldNames = mailCreatorFields({ channelId: '标识', email: '通讯地址', channelName: '频道' });
  let pages = 0;
  try {
    globalThis.fetch = async (_, options) => {
      const body = JSON.parse(String(options?.body));
      assert.equal(body.pageSize, 500);
      assert.equal(body.pageToken, pages ? String(pages) : undefined);
      assert.equal(body.action, 'search');
      assert.deepEqual(body.fieldNames, [...fieldNames].sort());
      const start = pages * 500;
      const items = Array.from({ length: pages === 10 ? 1 : 500 }, (_, i) => ({
        record_id: String(start + i), fields: { 标识: 'id' + (start + i) },
      }));
      pages++;
      return Response.json({ success: true, data: { items, has_more: pages < 11, page_token: String(pages) } });
    };
    const snapshot = await fetchFeishuRecordSnapshot(url, { fieldNames });
    assert.equal(snapshot.records.length, 5001);
    assert.equal(snapshot.records.at(-1)?.fields.标识, 'id5000');
    assert.equal((await fetchFeishuRecordSnapshot(url, { fieldNames })).records, snapshot.records);
    assert.equal(pages, 11);
  } finally { globalThis.fetch = original; clearFeishuRecordsCache(); }
});

test('游标循环、跨页记录重复、读取期间失效均不能留下半份快照', async () => {
  const original = globalThis.fetch;
  const url = 'https://example.feishu.cn/base/stale';
  try {
    for (const mode of ['cursor', 'duplicate', 'invalidated']) {
      clearFeishuRecordsCache();
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        if (mode === 'invalidated') {
          await Promise.resolve(); // Invalidate after the request has been registered, before its response.
          invalidateFeishuRecordsCache(url);
        }
        const item = { record_id: mode === 'duplicate' ? 'same' : String(calls), fields: {} };
        return Response.json({ success: true, data: {
          items: [item], has_more: calls <= 2, page_token: mode === 'cursor' ? 'same' : String(calls),
        } });
      };
      await assert.rejects(fetchFeishuRecordSnapshot(url), /无法|重新读取/);
      assert.equal(calls, mode === 'invalidated' ? 1 : 2);
      globalThis.fetch = async () => Response.json({ success: true, data: { items: [], has_more: false } });
      const next = await fetchFeishuRecordSnapshot(url);
      assert.equal(next.cacheHit, false);
      assert.equal(next.records.length, 0);
    }
  } finally { globalThis.fetch = original; clearFeishuRecordsCache(); }
});

test('60秒快照复用、进行中请求去重、按 URL 失效与强制刷新', async () => {
  clearFeishuRecordsCache();
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return new Response(JSON.stringify({
      success: true,
      data: {
        items: [{ record_id: `record-${requestCount}`, fields: { 邮箱: 'a@example.com' } }],
        has_more: false,
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const [first, pendingReuse] = await Promise.all([
      fetchFeishuRecordSnapshot('https://example.feishu.cn/base/abc', { fieldNames: ['邮箱'] }),
      fetchFeishuRecordSnapshot('https://example.feishu.cn/base/abc', { fieldNames: ['邮箱'] }),
    ]);
    assert.equal(requestCount, 1);
    assert.equal(first.cacheHit, false);
    assert.equal(pendingReuse.cacheHit, true);

    const cached = await fetchFeishuRecordSnapshot(
      'https://example.feishu.cn/base/abc',
      { fieldNames: ['邮箱'] },
    );
    assert.equal(cached.cacheHit, true);
    assert.equal(requestCount, 1);

    invalidateFeishuRecordsCache('https://example.feishu.cn/base/abc');
    await fetchFeishuRecordSnapshot(
      'https://example.feishu.cn/base/abc',
      { fieldNames: ['邮箱'] },
    );
    assert.equal(requestCount, 2);

    await fetchFeishuRecordSnapshot(
      'https://example.feishu.cn/base/abc',
      { force: true, fieldNames: ['邮箱'] },
    );
    assert.equal(requestCount, 3);
  } finally {
    globalThis.fetch = originalFetch;
    clearFeishuRecordsCache();
  }
});

test('字段集合排序后共享同一缓存键，不同字段投影相互隔离', async () => {
  clearFeishuRecordsCache();
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return new Response(JSON.stringify({
      success: true,
      data: { items: [], has_more: false },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await fetchFeishuRecordSnapshot('https://example.feishu.cn/base/abc', {
      fieldNames: ['频道链接', '邮箱'],
    });
    await fetchFeishuRecordSnapshot('https://example.feishu.cn/base/abc', {
      fieldNames: ['邮箱', '频道链接'],
    });
    await fetchFeishuRecordSnapshot('https://example.feishu.cn/base/abc', {
      fieldNames: ['频道名'],
    });
    assert.equal(requestCount, 2);
  } finally {
    globalThis.fetch = originalFetch;
    clearFeishuRecordsCache();
  }
});

test('快照超过60秒后自动重新读取', async () => {
  clearFeishuRecordsCache();
  const originalFetch = globalThis.fetch;
  const originalDateNow = Date.now;
  let now = 1_000_000;
  let requestCount = 0;
  Date.now = () => now;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return new Response(JSON.stringify({
      success: true,
      data: { items: [], has_more: false },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  try {
    await fetchFeishuRecordSnapshot('https://example.feishu.cn/base/ttl');
    now += 59_999;
    await fetchFeishuRecordSnapshot('https://example.feishu.cn/base/ttl');
    assert.equal(requestCount, 1);
    now += 2;
    const refreshed = await fetchFeishuRecordSnapshot('https://example.feishu.cn/base/ttl');
    assert.equal(requestCount, 2);
    assert.equal(refreshed.cacheHit, false);
  } finally {
    Date.now = originalDateNow;
    globalThis.fetch = originalFetch;
    clearFeishuRecordsCache();
  }
});

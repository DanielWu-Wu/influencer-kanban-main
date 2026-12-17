/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS harness for the transpiled provider. */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

// Execute the real provider with a deterministic hook scheduler. In particular,
// simulate a child's mount save BEFORE the parent's pending passive effects.
function harness(harnessOptions = {}) {
  const slots = [];
  let cursor = 0;
  let effects = [];
  let account = { userId: 'a', status: 'active', isAdmin: false };
  let cloud = { email_templates: [{ id: 'personal' }], todos: [{ id: 'existing' }] };
  let fail = false;
  const writes = [];
  const errors = [];
  const warnings = [];
  const storage = new Map(harnessOptions.storageEntries || []);
  const windowListeners = new Map();
  const documentListeners = new Map();
  const ensureSession = () => {};
  const changed = (a, b) => !a || a.some((v, i) => v !== b[i]);
  const react = {
    createContext: () => ({ Provider: 'provider' }),
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = value; }];
    },
    useRef(initial) {
      const i = cursor++;
      return slots[i] ||= { current: initial };
    },
    useMemo(fn, deps) {
      const i = cursor++;
      if (!slots[i] || changed(slots[i].deps, deps)) slots[i] = { deps, value: fn() };
      return slots[i].value;
    },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!slots[i] || changed(slots[i].deps, deps)) {
        effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: fn() }; });
      }
    },
  };
  const sandboxModule = { exports: {} };
  const source = fs.readFileSync(require.resolve('../src/components/user-data-provider.tsx'), 'utf8');
  const sandbox = {
    AbortSignal, crypto, setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout,
    Error, DOMException, Promise,
    module: sandboxModule, exports: sandboxModule.exports,
    require(name) {
      if (name === 'react') return react;
      if (name === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (name.includes('auth-provider')) return { useAuth: () => ({ account, ensureSession }) };
      if (name.includes('account-data-keys')) return require('../src/lib/account-data-keys');
      if (name.includes('collection-sync')) return syncModule.exports;
      if (name.includes('workspace-db')) return { transaction: async () => { throw new Error('test storage fallback'); } };
      if (name.includes('session-recovery')) return { runSafeRequestWithSessionRecovery: (_, request) => request() };
      if (name === 'sonner') return { toast: {
        error: message => errors.push(message),
        warning: message => warnings.push(message),
      } };
      return {};
    },
    window: {
      localStorage: {
        getItem: key => storage.has(key) ? storage.get(key) : null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key),
        key: index => Array.from(storage.keys())[index] || null,
        get length() { return storage.size; },
      },
      addEventListener: (name, listener) => windowListeners.set(name, listener),
      removeEventListener: (name, listener) => {
        if (windowListeners.get(name) === listener) windowListeners.delete(name);
      },
    },
    document: {
      visibilityState: 'visible',
      addEventListener: (name, listener) => documentListeners.set(name, listener),
      removeEventListener: (name, listener) => {
        if (documentListeners.get(name) === listener) documentListeners.delete(name);
      },
    },
    fetch: async (_, requestOptions = {}) => {
      if (harnessOptions.readSection && !requestOptions.method) return harnessOptions.readSection(_);
      if (requestOptions.keepalive && Buffer.byteLength(requestOptions.body || '') > 65536) {
        throw new TypeError('Failed to fetch');
      }
      if (requestOptions.method === 'PUT') writes.push(JSON.parse(requestOptions.body));
      return {
        ok: !fail,
        status: fail ? 400 : 200,
        json: async () => ({
          success: !fail,
          updatedAt: '2026-09-23T09:00:00.000Z',
          data: cloud,
          error: 'mock failure',
          meta: { updatedAtByKey: harnessOptions.updatedAtByKey || {} },
        }),
      };
    },
  };
  sandbox.localStorage = sandbox.window.localStorage;
  const syncModule = { exports: {} };
  function run(code, target) {
    vm.runInNewContext(ts.transpileModule(code, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
    } }).outputText, { ...sandbox, module: target, exports: target.exports });
  }
  run(fs.readFileSync(require.resolve('../src/lib/collection-sync.ts'), 'utf8'), syncModule);
  run(source, sandboxModule);
  return {
    render() { cursor = 0; return sandboxModule.exports.UserDataProvider({ children: null }); },
    warning() { return this.render().props.children?.[1]?.props.children[0].props.children; },
    flush() { const pending = effects; effects = []; pending.forEach(fn => fn()); },
    async settle() { for (let i = 0; i < 90; i++) await Promise.resolve(); },
    switchAccount() { account = { ...account, userId: 'b' }; cloud = { todos: [{ id: 'b' }] }; },
    fail() { fail = true; }, writes, errors, warnings,
    recover() { fail = false; },
    online() { windowListeners.get('online')?.(); },
    storage,
  };
}

test('hydration followed by child saves preserves personal templates and sequential updates', async () => {
  const h = harness();
  h.render(); h.flush(); await h.settle();
  const store = h.render().props.value;
  store.save('email_generation_tasks', ['interrupted']);
  store.update('todos', items => [...items, { id: 'new' }]);
  h.flush(); await h.settle();
  const result = h.render().props.value.data;
  assert.equal(result.email_templates[0].id, 'personal');
  assert.equal(result.todos.map(t => t.id).join(','), 'existing,new');
  assert.equal(result.email_generation_tasks[0], 'interrupted');
  assert.equal(h.writes.length, 2);
  assert.ok(h.writes.every(write => write.key !== 'email_templates'));
});

test('deferred mail loads once, retries on failure and never replaces newer edits', async () => {
  const reads = [];
  const h = harness({ readSection: async url => {
    reads.push(url);
    const startup = url.endsWith('startup');
    const data = startup ? { todos: [{ id: 'first' }] } : { gmail_drafts: [{ id: 'saved' }], todos: [] };
    return { ok: reads.length !== 2, json: async () => ({ success: true, data, ownerId: 'a' }) };
  } });
  h.render(); h.flush(); await h.settle();
  const store = h.render().props.value;
  assert.deepEqual(reads, ['/api/user-data?section=startup']);
  assert.equal(store.data.gmail_drafts, undefined);
  await assert.rejects(store.loadSection('mail'));
  const first = store.loadSection('mail');
  assert.equal(store.loadSection('mail'), first);
  store.update('todos', tasks => [...tasks, { id: 'added' }]);
  await first; await h.settle();
  const current = h.render().props.value;
  assert.equal(current.data.gmail_drafts[0].id, 'saved');
  assert.equal(current.data.todos.length, 2);
  await current.loadSection('mail');
  assert.equal(reads.length, 3);
  h.switchAccount(); h.render(); h.flush(); await h.settle();
  assert.equal(h.render().props.value, undefined);
});

test('account replacement clears the previous merge source', async () => {
  const h = harness();
  h.render(); h.flush(); await h.settle(); h.render(); h.flush();
  h.switchAccount(); h.render(); h.flush(); await h.settle();
  h.render().props.value.save('email_generation_tasks', []);
  h.flush(); await h.settle();
  const data = h.render().props.value.data;
  assert.equal(data.email_templates, undefined);
  assert.equal(data.todos[0].id, 'b');
});

test('failed saves still report an error without removing unrelated templates', async () => {
  const h = harness();
  h.render(); h.flush(); await h.settle();
  const store = h.render().props.value;
  h.fail(); store.save('todos', []); h.flush(); await h.settle();
  assert.equal(h.warning(), '任务暂未同步云端，系统会在网络恢复后自动重试。');
  assert.equal(h.render().props.value.data.email_templates[0].id, 'personal');
});

test('background email task recovery does not expose the raw fetch error as a red alert', async () => {
  const h = harness();
  h.render(); h.flush(); await h.settle();
  h.fail();
  h.render().props.value.save('email_generation_tasks', ['interrupted']);
  h.flush(); await h.settle();
  assert.equal(h.errors.length, 0);
  assert.equal(h.warnings[0], '邮件生成记录暂未同步云端，当前内容仍保留在页面中，请确认同步恢复后再关闭。');
});

test('large cloud snapshots avoid the browser keepalive body limit', async () => {
  const h = harness();
  h.render(); h.flush(); await h.settle();
  const text = '回复正文'.repeat(10000);
  h.render().props.value.save('email_generation_tasks', [text]);
  h.flush(); await h.settle();
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].data[0], text);
  assert.equal(h.errors.length + h.warnings.length, 0);
});

test('failed todo saves remain queued locally and retry silently when the network returns', async () => {
  const h = harness();
  h.render(); h.flush(); await h.settle();
  h.fail();
  h.render().props.value.update('todos', items => [...items, { id: 'offline' }]);
  h.flush(); await h.settle();
  assert.equal(Array.from(h.storage.keys()).some(key => key.includes('kol-pending:a:')), true);
  assert.equal(h.writes.length, 1);

  h.recover();
  h.online();
  await h.settle();
  assert.equal(h.writes.length, 2);
  assert.equal(Array.from(h.storage.keys()).some(key => key.includes('kol-pending:a:')), false);
  assert.equal(h.warning(), undefined);
});

test('a newer pending todo snapshot survives reload and is uploaded before it is cleared', async () => {
  const pending = {
    id: 'pending-1',
    queuedAt: '2026-09-22T10:00:00.000Z',
    data: [{ id: 'existing' }, { id: 'pending' }],
  };
  const h = harness({
    storageEntries: [['influencer-board-todo-cloud-outbox-v1:a', JSON.stringify(pending)]],
    updatedAtByKey: { todos: '2026-09-22T09:00:00.000Z' },
  });
  h.render(); h.flush(); await h.settle();
  assert.equal(h.render().props.value.data.todos.map(t => t.id).join(','), 'existing,pending');
  assert.deepEqual(h.writes[0], { key: 'todos', data: pending.data, ownerId: 'a', baseUpdatedAt: '2026-09-22T09:00:00.000Z' });
  assert.equal(h.storage.has('influencer-board-todo-cloud-outbox-v1:a'), false);
});

test('an older legacy snapshot cannot silently restore a removed todo', async () => {
  const pending = { id: 'old', queuedAt: '2026-09-20T10:00:00Z', data: [{ id: 'removed' }] };
  const h = harness({
    storageEntries: [['influencer-board-todo-cloud-outbox-v1:a', JSON.stringify(pending)]],
    updatedAtByKey: { todos: '2026-09-22T09:00:00Z' },
  });
  h.render(); h.flush(); await h.settle();
  assert.match(h.warning(), /核对后选择/);
  assert.equal(h.writes.length, 0);
});

test('user-data PUT rejects stale versions and other accounts without overwriting current data', async () => {
  const target = { exports: {} };
  let row;
  const account = { user: { id: 'owner' }, supabase: {
    from(table) {
      assert.equal(table, 'user_data');
      const match = {};
      let insert, update;
      return {
        insert(payload) { insert = payload; return this; },
        update(payload) { update = payload; return this; },
        select() { return this; },
        eq(k, v) { match[k] = v; return this; },
        async maybeSingle() {
          if (insert) {
            if (row) return { error: { code: '23505' } };
            row = insert;
          } else {
            assert.equal(match.user_id, 'owner');
            assert.equal(match.data_key, 'todos');
            if (update && match.updated_at !== row.updated_at) return { data: null };
            if (update) row = { ...row, ...update };
          }
          return { data: row };
        },
      };
    },
  } };
  const source = fs.readFileSync(require.resolve('../src/app/api/user-data/route.ts'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } }).outputText, {
    module: target, exports: target.exports,
    require(name) {
      if (name === 'next/server') return { NextResponse: { json: (body, init) => ({ status: init?.status || 200, body }) } };
      if (name.includes('account-data-keys')) return require('../src/lib/account-data-keys');
      if (name.includes('supabase/server')) return { getRequestUser: async () => account };
      throw new Error(name);
    },
  });
  const put = (baseUpdatedAt, id, ownerId = 'owner') => target.exports.PUT({
    json: async () => ({ key: 'todos', ownerId, baseUpdatedAt, data: [{ id }] }),
  });
  assert.equal((await put(null, 'other', 'other')).status, 403);
  assert.equal((await put(undefined, 'legacy')).status, 400);
  const first = await put(null, 'first');
  assert.equal(first.status, 200);
  assert.equal((await put(null, 'duplicate')).status, 409);
  const current = await put(first.body.updatedAt, 'current');
  assert.equal(current.status, 200);
  assert.notEqual(first.body.updatedAt, current.body.updatedAt);
  const stale = await put(first.body.updatedAt, 'stale');
  assert.equal(stale.status, 409);
  assert.equal(stale.body.data[0].id, 'current');
  assert.equal(stale.body.updatedAt, current.body.updatedAt);
  assert.equal(row.data[0].id, 'current');
});

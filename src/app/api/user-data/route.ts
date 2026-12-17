import { NextRequest, NextResponse } from 'next/server';
import { ACCOUNT_SECTIONS, PUBLIC_USER_DATA_KEYS, VERSIONED_COLLECTIONS, type UserDataKey } from '@/lib/account-data-keys';
import { getRequestUser } from '@/lib/supabase/server';

export async function GET(request: NextRequest) {
  const account = await getRequestUser(request);
  if (!account) return NextResponse.json({ error: '账号无权访问业务数据。' }, { status: 403 });

  const section = request.nextUrl.searchParams.get('section');
  if (section !== null && !Object.hasOwn(ACCOUNT_SECTIONS, section)) {
    return NextResponse.json({ error: '不支持的数据分组。' }, { status: 400 });
  }
  const keys = section === null ? Array.from(PUBLIC_USER_DATA_KEYS)
    : ACCOUNT_SECTIONS[section as keyof typeof ACCOUNT_SECTIONS].filter(key => PUBLIC_USER_DATA_KEYS.has(key));
  const { data, error } = await account.supabase
    .from('user_data')
    .select('data_key,data,updated_at')
    .eq('user_id', account.user.id)
    .in('data_key', keys);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  return NextResponse.json({
    success: true,
    ownerId: account.user.id,
    data: Object.fromEntries((data || []).map((row) => [row.data_key, row.data])),
    meta: {
      updatedAtByKey: Object.fromEntries((data || []).map((row) => [row.data_key, row.updated_at])),
    },
  });
}

export async function PUT(request: NextRequest) {
  const account = await getRequestUser(request);
  if (!account) return NextResponse.json({ error: '账号无权访问业务数据。' }, { status: 403 });

  const body = (await request.json().catch(() => null) || {}) as {
    key?: unknown; data?: unknown; ownerId?: string; baseUpdatedAt?: string | null;
  };
  const key = typeof body.key === 'string' ? body.key as UserDataKey : null;
  if (!key || !PUBLIC_USER_DATA_KEYS.has(key)) {
    return NextResponse.json({ error: '不支持的数据类型。' }, { status: 400 });
  }

  if (body.ownerId !== undefined && body.ownerId !== account.user.id) {
    return NextResponse.json({ error: '账号已切换，已停止同步。' }, { status: 403 });
  }
  if (VERSIONED_COLLECTIONS.has(key)) {
    const base = body.baseUpdatedAt;
    const keyed = key === 'daily_mail_tasks_v3' || key === 'mail_account_bindings';
    if (body.ownerId !== account.user.id || (base !== null && (typeof base !== 'string' || !Number.isFinite(Date.parse(base))))
      || !body.data || typeof body.data !== 'object' || Array.isArray(body.data) === keyed) {
      return NextResponse.json({ error: '保存版本无效，请刷新工作台后重试。' }, { status: 400 });
    }
    const updated_at = new Date(Math.max(Date.now(), base ? Date.parse(base) + 1 : 0)).toISOString();
    const table = account.supabase.from('user_data');
    const write = base === null
      ? table.insert({ user_id: account.user.id, data_key: key, data: body.data, updated_at })
      : table.update({ data: body.data, updated_at })
        .eq('user_id', account.user.id).eq('data_key', key).eq('updated_at', base);
    const result = await write.select('updated_at').maybeSingle();
    if (result.error && result.error.code !== '23505') {
      return NextResponse.json({ error: '云端保存失败。' }, { status: 500 });
    }
    if (result.data) return NextResponse.json({ success: true, updatedAt: result.data.updated_at });
    const latest = await account.supabase.from('user_data').select('data,updated_at')
      .eq('user_id', account.user.id).eq('data_key', key).maybeSingle();
    if (latest.error) return NextResponse.json({ error: '读取最新版本失败。' }, { status: 500 });
    return NextResponse.json({
      data: latest.data?.data ?? (keyed ? {} : []), updatedAt: latest.data?.updated_at ?? null,
    }, { status: 409 });
  }

  const now = new Date().toISOString();
  const { error } = await account.supabase.from('user_data').upsert({
    user_id: account.user.id,
    data_key: key,
    data: body.data ?? null,
    updated_at: now,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ success: true });
}

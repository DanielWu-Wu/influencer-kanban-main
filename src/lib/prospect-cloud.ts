import { getSupabaseBrowserClient } from './supabase/client';
import { getAccountCacheScope } from './account-cache-scope';
import { remotePayload, type ProspectRecord, type RemoteProspect } from './prospect-storage';

export async function prospectCloud(owner: string) {
  const client = getSupabaseBrowserClient();
  if (!client) throw new Error('当前未连接云端，线索仅保存在本机。');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { data, error } = await Promise.race([
    client.auth.getUser(),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('验证账号超时，稍后自动重试。')), 15000);
    }),
  ]).finally(() => clearTimeout(timer));
  const check = () => {
    if (error || data.user?.id !== owner || getAccountCacheScope() !== owner) throw new Error('请检查当前账号的登录状态。');
  };
  check();
  return {
    async read() {
      const rows: RemoteProspect[] = [];
      let cursor = '';
      // Keyset pagination also works when the server caps pages below our limit.
      for (;;) {
        check();
        const query = client.from('creator_prospects').select('id,data,updated_at')
          .eq('user_id', owner).order('id').limit(200);
        if (cursor) query.gt('id', cursor);
        const result = await query.abortSignal(AbortSignal.timeout(20000));
        if (result.error) throw new Error('云端线索读取失败，稍后自动重试。');
        if (!result.data.length) return rows;
        const next = result.data.at(-1)!.id;
        if (!next || next === cursor) throw new Error('云端分页异常，已暂停同步。');
        rows.push(...result.data);
        cursor = next;
      }
    },
    async write(rows: ProspectRecord[]) {
      check();
      const [first] = rows;
      const values = rows.map(row => ({
        user_id: owner, id: row.id, data: remotePayload(row),
        created_at: row.value?.createdAt || row.deletedAt,
        updated_at: new Date(Math.max(Date.now(), row.base ? Date.parse(row.base) + 1 : 0)).toISOString(),
      }));
      // Existing rows must match the read version. Inserts never replace a removal marker.
      const request = first.base
        ? client.from('creator_prospects').update({ data: values[0].data, updated_at: values[0].updated_at })
          .eq('user_id', owner).eq('id', first.id).eq('updated_at', first.base)
        : client.from('creator_prospects').upsert(values, { onConflict: 'id', ignoreDuplicates: true });
      const result = await request.select('id,updated_at').abortSignal(AbortSignal.timeout(20000));
      if (result.error) throw new Error('云端保存失败，已保留本机修改。');
      return result.data as { id: string; updated_at: string }[];
    },
  };
}

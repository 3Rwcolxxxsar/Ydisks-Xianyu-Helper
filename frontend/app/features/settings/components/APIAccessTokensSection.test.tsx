// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { createAPIAccessToken, listAPIAccessTokens, revokeAPIAccessToken, type APIAccessTokenSummary } from '../api';
import APIAccessTokensSection from './APIAccessTokensSection';

vi.mock(
  '../api',
  // 用可控响应替代签发和列表请求，避免访问真实服务。
  () => ({ createAPIAccessToken: vi.fn(), listAPIAccessTokens: vi.fn(), revokeAPIAccessToken: vi.fn() }),
);

afterEach(cleanup);

// verifyWriteLimit 使用 writeLimit 选择固定或不限预算，并验证签发后的列表展示。
async function verifyWriteLimit(writeLimit: number) {
  // token 是签发后刷新列表得到的非敏感摘要，0 表示不限。
  const token: APIAccessTokenSummary = {
    id: 'fixture', name: '运营令牌', prefix: 'ydk_live_fixture', scopes: ['accounts:read'],
    created_at: 1, expires_at: 4_100_000_000, last_used_at: 0, revoked_at: 0, write_limit_per_hour: writeLimit,
  };
  vi.mocked(listAPIAccessTokens)
    .mockResolvedValueOnce({ success: true, data: [] })
    .mockResolvedValueOnce({ success: true, data: [token] });
  vi.mocked(createAPIAccessToken).mockResolvedValueOnce({ success: true, data: token, token: 'fixture-only' });

  render(<APIAccessTokensSection />);
  // limitSelect 是令牌签发时的预算选择框，默认值为每小时 60 次。
  const limitSelect = screen.getByRole<HTMLSelectElement>('combobox', { name: '每小时写操作上限' });
  expect(limitSelect.value).toBe('60');
  if (writeLimit === 0) {
    fireEvent.change(limitSelect, { target: { value: '0' } });
  }
  fireEvent.change(screen.getByRole('textbox', { name: '令牌名称' }), { target: { value: '运营令牌' } });
  fireEvent.click(screen.getByRole('checkbox', { name: /账号列表读取/ }));
  fireEvent.click(screen.getByRole('button', { name: '创建 API 访问令牌' }));

  expect(createAPIAccessToken).toHaveBeenLastCalledWith({
    name: '运营令牌', scopes: ['accounts:read'], expires_in_days: 90,
    ...(writeLimit === 0 ? { unlimited_writes: true } : { write_limit_per_hour: 60 }),
  });
  expect(await screen.findByText(writeLimit === 0 ? '写操作上限：不限' : '写操作上限：每小时 60 次')).toBeTruthy();
}

test.each([60, 0])('签发令牌并显示每小时写操作上限 %i', verifyWriteLimit);


// 筛选使用合成摘要；撤销优先于过期，搜索与状态组合且不发起额外请求。
test('按状态与名称或前缀筛选令牌，同时保留历史记录', async () => {
  // active 是未撤销且未到期的合成摘要，不包含明文。
  const active: APIAccessTokenSummary = {
    id: 'active', name: '运营 Bot', prefix: 'fixture_active', scopes: ['accounts:read'],
    created_at: 1, expires_at: 4_100_000_000, last_used_at: 0, revoked_at: 0, write_limit_per_hour: 60,
  };
  // expired 是自然到期的摘要；revoked 同时满足已过期与已撤销，必须只计入撤销。
  const expired = { ...active, id: 'expired', name: '旧报表', prefix: 'fixture_expired', expires_at: 1 };
  const revoked = { ...expired, id: 'revoked', name: '已撤销 Bot', prefix: 'fixture_revoked', revoked_at: 1 };
  vi.mocked(listAPIAccessTokens).mockResolvedValueOnce({ success: true, data: [active, expired, revoked] });
  render(<APIAccessTokensSection />);
  expect(await screen.findByText(active.name)).toBeTruthy();
  expect(screen.queryByText(expired.name)).toBeNull();
  expect(screen.queryByText(revoked.name)).toBeNull();
  // listCalls 是首次加载之后的请求数，筛选期间不得增加。
  const listCalls = vi.mocked(listAPIAccessTokens).mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: '已过期 (1)' }));
  expect(screen.getByText(expired.name)).toBeTruthy();
  expect(screen.queryByText(revoked.name)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '已撤销 (1)' }));
  expect(screen.getByText(revoked.name)).toBeTruthy();
  expect(screen.queryByRole('button', { name: '撤销', exact: true })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '全部 (3)' }));
  expect(screen.getByText(active.name)).toBeTruthy();
  expect(screen.getByText(expired.name)).toBeTruthy();
  expect(screen.getByText(revoked.name)).toBeTruthy();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索令牌' }), { target: { value: ' BOT ' } });
  expect(screen.getByText(active.name)).toBeTruthy();
  expect(screen.getByText(revoked.name)).toBeTruthy();
  expect(screen.queryByText(expired.name)).toBeNull();
  fireEvent.change(screen.getByRole('textbox', { name: '搜索令牌' }), { target: { value: 'fixture_expired' } });
  expect(screen.getByText(expired.name)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '有效 (0)' }));
  expect(screen.getByText('没有符合当前筛选条件的令牌。')).toBeTruthy();
  expect(vi.mocked(listAPIAccessTokens).mock.calls.length).toBe(listCalls);
});

// 撤销成功后重新读取摘要，当前有效列表移除该项，历史列表仍显示。
test('撤销后令牌从有效列表移入已撤销列表', async () => {
  // active 是尚未撤销的模拟令牌摘要。
  const active: APIAccessTokenSummary = {
    id: 'revoke-target', name: '待撤销令牌', prefix: 'fixture_revoke', scopes: ['accounts:read'],
    created_at: 1, expires_at: 4_100_000_000, last_used_at: 0, revoked_at: 0, write_limit_per_hour: 60,
  };
  vi.mocked(listAPIAccessTokens)
    .mockResolvedValueOnce({ success: true, data: [active] })
    .mockResolvedValueOnce({ success: true, data: [{ ...active, revoked_at: 2 }] });
  vi.mocked(revokeAPIAccessToken).mockResolvedValueOnce({ success: true });
  // confirm 模拟用户明确确认撤销，并在测试结束后恢复浏览器行为。
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  try {
    render(<APIAccessTokensSection />);
    expect(await screen.findByText(active.name)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '撤销', exact: true }));
    expect(await screen.findByText('没有符合当前筛选条件的令牌。')).toBeTruthy();
    expect(revokeAPIAccessToken).toHaveBeenCalledWith(active.id);
    fireEvent.click(screen.getByRole('button', { name: '已撤销 (1)' }));
    expect(screen.getByText(active.name)).toBeTruthy();
  } finally {
    confirm.mockRestore();
  }
});

import {
  compareConversationMessages,
  mergeConversationHistory,
} from '../../src/modules/conversations/history';

describe('mergeConversationHistory', () => {
  it('keeps incoming messages for a new conversation', () => {
    expect(
      mergeConversationHistory(
        [],
        [
          { role: 'user', content: 'a' },
          { role: 'assistant', content: 'b' },
          { role: 'user', content: 'c' },
        ],
      ),
    ).toEqual([
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
    ]);
  });

  it('appends only the latest user turn onto stored history', () => {
    expect(
      mergeConversationHistory(
        [
          { role: 'user', content: 'a' },
          { role: 'assistant', content: 'b' },
        ],
        [
          { role: 'user', content: 'a' },
          { role: 'assistant', content: 'b' },
          { role: 'user', content: 'c' },
        ],
      ),
    ).toEqual([
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'b' },
      { role: 'user', content: 'c' },
    ]);
  });

  it('keeps a 24-turn history starting with user after appending the new question', () => {
    const history = Array.from({ length: 24 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as const,
      content: `m${i}`,
    }));
    const merged = mergeConversationHistory(history, [{ role: 'user', content: 'next' }]);
    expect(merged[0]?.role).toBe('user');
    expect(merged.at(-1)).toEqual({ role: 'user', content: 'next' });
  });
});

describe('compareConversationMessages', () => {
  it('puts the user message first when timestamps collide', () => {
    const createdAt = new Date('2026-11-11T08:45:15.801Z');
    const rows = [
      { id: 'a1', role: 'assistant' as const, createdAt },
      { id: 'u1', role: 'user' as const, createdAt },
    ];
    expect(rows.slice().sort(compareConversationMessages).map((row) => row.role)).toEqual([
      'user',
      'assistant',
    ]);
  });
});

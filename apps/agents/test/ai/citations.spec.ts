import { appendWebCitations, citationsFromPayload } from '../../src/ai/citations';

describe('web citations', () => {
  it('collects annotation urls and appends missing markdown links', () => {
    const citations = citationsFromPayload({
      annotations: [
        { type: 'url_citation', url_citation: { url: 'https://example.com/a', title: '甲' } },
      ],
      server_tool_calls: [
        { calls: [{ sources: [{ url: 'https://example.com/b', title: '乙' }] }] },
      ],
    });
    expect(citations.map((item) => item.url)).toEqual([
      'https://example.com/a',
      'https://example.com/b',
    ]);
    expect(appendWebCitations('答案见 https://example.com/a', citations)).toContain(
      '[乙](https://example.com/b)',
    );
  });
});

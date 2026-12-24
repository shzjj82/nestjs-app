import { publicImageUrl, understandAttachments } from '../../src/modules/chat/understand';

describe('publicImageUrl', () => {
  it('keeps http(s) file urls and drops anything else', () => {
    expect(publicImageUrl('https://cdn.example/a.png')).toBe('https://cdn.example/a.png');
    expect(publicImageUrl('data:image/png;base64,abc')).toBe('');
  });
});

describe('understandAttachments', () => {
  it('keeps uploaded image urls for Flash and leaves text attachments in the appendix', async () => {
    const understood = await understandAttachments([
      { kind: 'image', name: 'a.png', url: 'https://cdn.example/a.png' },
      { kind: 'text', name: 'note.md', text: '草稿' },
    ]);
    expect(understood.appendix).toContain('【图片：a.png】');
    expect(understood.appendix).toContain('【附件文本：note.md】');
    expect(understood.appendix).not.toContain('data:image');
    expect(understood.visionUrls).toEqual(['https://cdn.example/a.png']);
  });
});

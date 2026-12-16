import { Logger } from '@nestjs/common';
import { publicImageUrl, understandAttachments } from '../../src/modules/chat/understand';

const logger = { warn: jest.fn() } as unknown as Logger;

describe('publicImageUrl', () => {
  it('keeps http(s) file urls and drops anything else', () => {
    expect(publicImageUrl('https://cdn.example/a.png')).toBe('https://cdn.example/a.png');
    expect(publicImageUrl('data:image/png;base64,abc')).toBe('');
  });
});

describe('understandAttachments', () => {
  it('reads uploaded image urls and puts ocr text in the appendix', async () => {
    const ocr = { textsForChat: jest.fn().mockResolvedValue(['发票金额 12']) };
    const understood = await understandAttachments(ocr, logger, [
      { kind: 'image', name: 'a.png', url: 'https://cdn.example/a.png' },
      { kind: 'text', name: 'note.md', text: '草稿' },
    ]);
    expect(ocr.textsForChat).toHaveBeenCalledWith([{ url: 'https://cdn.example/a.png' }]);
    expect(understood.appendix).toContain('【图片：a.png】');
    expect(understood.appendix).toContain('发票金额 12');
    expect(understood.appendix).toContain('【附件文本：note.md】');
    expect(understood.appendix).not.toContain('data:image');
    expect(understood.visionUrls).toEqual(['https://cdn.example/a.png']);
  });
});

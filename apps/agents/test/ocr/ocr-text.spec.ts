import { editorJsImages } from '../../src/modules/rag/text/editorjs-text';
import { textFromOcrMessage, textFromOcrPages } from '../../src/modules/ocr/ocr-client';
import { ocrCacheKey, ocrFormatOf, stripOcrMarkup, unwrapOcrMarkdown } from '../../src/modules/ocr/ocr-format';
import { deepseekToolsUrl } from '../../src/ai/env';

describe('editorJsImages', () => {
  it('collects image blocks and image attachments once', () => {
    const urls = editorJsImages({
      blocks: [
        { type: 'image', data: { file: { url: 'https://cdn.example/a.png' } } },
        { type: 'image', data: { file: { url: 'https://cdn.example/a.png' } } },
        {
          type: 'attaches',
          data: { file: { url: 'https://cdn.example/sheet.xlsx', name: 'sheet.xlsx' } },
        },
        {
          type: 'attaches',
          data: { file: { url: 'https://cdn.example/shot.jpg', name: 'shot.jpg' } },
        },
      ],
    });
    expect(urls).toEqual(['https://cdn.example/a.png', 'https://cdn.example/shot.jpg']);
  });
});

describe('ocr format', () => {
  it('defaults to plain text and accepts markdown', () => {
    expect(ocrFormatOf({})).toBe('plain');
    expect(ocrFormatOf({ format: 'markdown' })).toBe('markdown');
    expect(() => ocrFormatOf({ format: 'html' })).toThrow(/format/);
  });

  it('keeps the plain cache key and stores formatted text separately', () => {
    const url = 'https://cdn.example/a.png';
    expect(ocrCacheKey(url, 'plain')).toBe(ocrCacheKey(url, 'plain'));
    expect(ocrCacheKey(url, 'markdown')).not.toBe(ocrCacheKey(url, 'plain'));
  });

  it('unwraps a surrounding markdown fence and leaves a real code block', () => {
    expect(unwrapOcrMarkdown('```markdown\n# 标题\n\n正文\n```')).toBe('# 标题\n\n正文');
    expect(unwrapOcrMarkdown('```js\nconst n = 1;\n```')).toBe('```js\nconst n = 1;\n```');
  });
});

describe('textFromOcrMessage', () => {
  it('reads string and array content', () => {
    expect(textFromOcrMessage('  你好 ')).toBe('你好');
    expect(textFromOcrMessage([{ text: '甲' }, { text: '乙' }])).toBe('甲乙');
    expect(textFromOcrMessage(null)).toBe('');
  });
});

describe('DeepSeek OCR text', () => {
  it('strips layout marks and joins pages', () => {
    expect(stripOcrMarkup('<｜ref｜>标题<｜/ref｜><｜box｜>[[1, 2, 3, 4]]<｜/box｜>')).toBe('标题');
    expect(
      textFromOcrPages([
        { text: '<｜ref｜>第一页<｜/ref｜>' },
        { text: '第二页' },
      ]),
    ).toBe('第一页\n\n第二页');
  });

  it('builds the tools url from a chat base with or without /v1', () => {
    expect(deepseekToolsUrl('ocr', 'https://api.deepseek.com/v1')).toBe(
      'https://api.deepseek.com/v1/tools/ocr',
    );
    expect(deepseekToolsUrl('asr', 'https://api.deepseek.com')).toBe(
      'https://api.deepseek.com/v1/tools/asr',
    );
  });
});


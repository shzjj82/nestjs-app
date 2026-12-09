import { usageFileQuery, usagePageWindow } from '../../src/modules/usage/usage-page';

describe('用量文件分页', () => {
  it('files=0 只查合计，带 page 才分页', () => {
    expect(usageFileQuery({ files: '0' }).mode).toBe('none');
    expect(usageFileQuery({}).mode).toBe('legacy');
    expect(usageFileQuery({ page: '2', pageSize: '100' })).toEqual({ mode: 'page', page: 2, pageSize: 50 });
  });

  it('页码超出总页数时停在最后一页', () => {
    expect(usagePageWindow(45, 9, 20)).toEqual({ page: 3, pageSize: 20, pages: 3, skip: 40 });
    expect(usagePageWindow(0, 1, 20)).toEqual({ page: 1, pageSize: 20, pages: 1, skip: 0 });
  });
});

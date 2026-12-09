import { repairMultipartFilename } from '../../src/modules/usage/filename';

describe('上传文件名', () => {
  it('把按 latin1 解开的中文名还原成 UTF-8', () => {
    const original = '财务数据\u202f(1).xlsx';
    const mojibake = Buffer.from(original, 'utf8').toString('latin1');
    expect(mojibake).not.toBe(original);
    expect(repairMultipartFilename(mojibake)).toBe(original);
  });

  it('已经是中文或英文的名字保持不变', () => {
    expect(repairMultipartFilename('财务报表.xlsx')).toBe('财务报表.xlsx');
    expect(repairMultipartFilename('React Root.png')).toBe('React Root.png');
    expect(repairMultipartFilename('café.pdf')).toBe('café.pdf');
  });
});

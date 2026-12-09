/**
 * Multer 默认把 multipart 文件名按 latin1 解码。
 * 中文 UTF-8 会变成 è´¢åŠ¡ 这种乱码。能按字节还原的才改，已经是 Unicode 的名字保持原样。
 */
export function repairMultipartFilename(name: string): string {
  if (!name) return name;
  let high = false;
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i);
    if (code > 0xff) return name;
    if (code >= 0x80) high = true;
  }
  if (!high) return name;
  const decoded = Buffer.from(name, 'latin1').toString('utf8');
  if (decoded.includes('\uFFFD')) return name;
  if (Buffer.from(decoded, 'utf8').toString('latin1') !== name) return name;
  return decoded;
}

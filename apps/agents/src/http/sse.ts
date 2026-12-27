import type { Response } from 'express';

/** 模型长时间不出字时，中间代理会当成空闲连接断开。 */
const HEARTBEAT_MS = 15_000;

/** 定时写一行 SSE 注释，客户端会忽略它。返回停止函数；连接关闭时也会自动停。 */
export function startSseHeartbeat(
  res: Pick<Response, 'writableEnded' | 'destroyed' | 'once'>,
  write: (chunk: string) => void,
): () => void {
  const timer = setInterval(() => {
    if (!res.writableEnded && !res.destroyed) {
      write(': ping\n\n');
    }
  }, HEARTBEAT_MS);
  const stop = () => clearInterval(timer);
  res.once('close', stop);
  return stop;
}

export function encodeSse(event: unknown): string {
  return `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`;
}

import {
  BadGatewayException,
  Body,
  Controller,
  HttpException,
  Logger,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import {
  AGENTS_CLIENT,
  MQTT_PATTERNS,
  WIKI_CLIENT,
  asRecord,
  fail,
  ok,
  unwrapData,
  usageFromSseText,
} from '@app/common';
import type { AgentChatInput, AgentChatResult, ServiceEnvelope } from '@app/common';
import type { Request, Response } from 'express';
import { BizGuard } from '../auth/biz.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { GatewayUser } from '../auth/auth.types';
import { ClientHub } from '../mqtt/client.hub';
import { markWikiCitations } from '@app/common';
import { requestPathname } from '../proxy/proxy.routes';

function agentsMqttTimeoutMs(deep = false) {
  if (deep) {
    const n = Number(process.env.AGENTS_AGENT_TIMEOUT_MS ?? 300_000);
    return Number.isFinite(n) && n > 0 ? n : 300_000;
  }
  const n = Number(process.env.AGENTS_MQTT_TIMEOUT_MS ?? 90_000);
  return Number.isFinite(n) && n > 0 ? n : 90_000;
}

function agentsHttpUrl() {
  return (process.env.AGENTS_HTTP_URL ?? 'http://127.0.0.1:3006').replace(/\/+$/, '');
}

@Controller(['agents', 'wiki/agents'])
export class AgentsOverrideController {
  private readonly logger = new Logger('GatewayAgents');

  constructor(
    private readonly clients: ClientHub,
    private readonly biz: BizGuard,
  ) {}

  @Post('chat')
  @UseGuards(JwtAuthGuard)
  async chat(
    @Req() req: Request,
    @Body() body: AgentChatInput,
    @CurrentUser() user: GatewayUser,
    @Res() res: Response,
  ) {
    const bizCode = await this.biz.checkRequest(req, user);
    const payload = {
      ...sanitizeBody(body),
      _bizCode: bizCode,
      _session: {
        userId: user.id,
        accountId: user.accountId,
        appId: user.appId,
        bizCode: user.bizCode ?? bizCode ?? '',
      },
    };
    if (body?.sync === false) {
      // 流式仍直连 agents HTTP。知识库这条写出前再套出处标记。
      const wiki = requestPathname(req).startsWith('/wiki/agents');
      await this.pipeStream(req, res, payload, wiki);
      return;
    }
    const wiki = requestPathname(req).startsWith('/wiki/agents');
    try {
      const raw = await this.clients.send<ServiceEnvelope<AgentChatResult>>(
        wiki ? WIKI_CLIENT : AGENTS_CLIENT,
        wiki ? MQTT_PATTERNS.WIKI_AGENTS_CHAT : MQTT_PATTERNS.AGENTS_CHAT,
        payload,
        agentsMqttTimeoutMs(body?.mode === 'deep'),
      );
      res.status(200).json(ok(unwrapData(raw)));
    } catch (err) {
      if (err instanceof HttpException) {
        const code = err.getStatus();
        const raw = err.getResponse();
        const message =
          typeof raw === 'string'
            ? raw
            : typeof raw === 'object' && raw && 'message' in raw
              ? String((raw as { message: unknown }).message)
              : err.message;
        res.status(code).json(fail(code, message));
        return;
      }
      throw err;
    }
  }

  private async pipeStream(req: Request, res: Response, payload: unknown, wiki = false) {
    let upstream: globalThis.Response;
    const closed = new AbortController();
    const onClose = () => closed.abort();
    req.on('close', onClose);
    try {
      upstream = await fetch(`${agentsHttpUrl()}/internal/chat/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: closed.signal,
      });
    } catch {
      req.off('close', onClose);
      throw new BadGatewayException('agents 流式入口不可达');
    }
    if (!upstream.ok) {
      const raw = (await upstream.json().catch(() => null)) as { message?: string } | null;
      throw new HttpException(raw?.message ?? '流式对话失败', upstream.status);
    }
    if (!upstream.body) {
      throw new BadGatewayException('agents 未返回流');
    }
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.socket?.setNoDelay(true);
    res.flushHeaders();
    const reader = upstream.body.getReader();
    if (!wiki) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        writeSseChunk(res, value);
      }
      res.end();
      return;
    }
    const decoder = new TextDecoder();
    let rest = '';
    let forwarded = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        rest += decoder.decode();
        if (rest) {
          const block = rewriteWikiSse(rest);
          forwarded += block;
          writeSseChunk(res, block);
        }
        break;
      }
      rest += decoder.decode(value, { stream: true });
      const parts = rest.split(/\n\n/);
      rest = parts.pop() ?? '';
      if (parts.length) {
        const block = `${parts.map(rewriteWikiSse).join('\n\n')}\n\n`;
        forwarded += block;
        writeSseChunk(res, block);
      }
    }
    res.end();
    this.recordStreamUsage(payload, forwarded);
    req.off('close', onClose);
  }

  /** 流式回复已经结束。记账失败不能再影响已经发出的内容。 */
  private recordStreamUsage(payload: unknown, forwarded: string) {
    if (forwarded.includes('"usageRecorded":true')) return;
    const usage = usageFromSseText(forwarded);
    const session = asRecord(asRecord(payload)._session);
    if (!usage || !session.accountId) return;
    void this.clients
      .send(
        WIKI_CLIENT,
        MQTT_PATTERNS.WIKI_USAGE_RECORD,
        { _session: session, source: 'chat', usage },
        8_000,
      )
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`记录对话 token 失败: ${message}`);
      });
  }
}

function writeSseChunk(res: Response, chunk: string | Uint8Array) {
  res.write(chunk);
  (res as Response & { flush?: () => void }).flush?.();
}

function rewriteWikiSse(block: string): string {
  const lines = block.split('\n');
  const index = lines.findIndex((line) => line.startsWith('data:'));
  if (index < 0) {
    return block;
  }
  const data = lines[index].slice(5).trim();
  if (!data || data === '[DONE]') {
    return block;
  }
  try {
    const event = JSON.parse(data) as { reply?: unknown; sources?: unknown };
    if (typeof event.reply !== 'string') {
      return block;
    }
    event.reply = markWikiCitations(event.reply, event.sources);
    lines[index] = `data: ${JSON.stringify(event)}`;
    return lines.join('\n');
  } catch {
    return block;
  }
}

function sanitizeBody(body: AgentChatInput | Record<string, unknown> | undefined) {
  const raw = body && typeof body === 'object' ? { ...body } : {};
  for (const key of Object.keys(raw)) {
    if (key.startsWith('_')) {
      delete (raw as Record<string, unknown>)[key];
    }
  }
  return raw;
}

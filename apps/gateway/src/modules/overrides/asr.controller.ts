import {
  BadRequestException,
  Controller,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { AGENTS_CLIENT, MQTT_PATTERNS, WIKI_CLIENT } from '@app/common';
import type { Request } from 'express';
import { BizGuard } from '../auth/biz.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { GatewayUser } from '../auth/auth.types';
import { ClientHub } from '../mqtt/client.hub';
import { requestPathname } from '../proxy/proxy.routes';

const ASR_MAX_BYTES = 8 * 1024 * 1024;
const ASR_TIMEOUT_MS = 180_000;

@Controller(['agents', 'wiki/agents'])
@UseGuards(JwtAuthGuard)
export class AsrOverrideController {
  constructor(
    private readonly clients: ClientHub,
    private readonly biz: BizGuard,
  ) {}

  @Post('asr')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: ASR_MAX_BYTES, files: 1 },
    }),
  )
  async transcribe(
    @Req() req: Request,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: GatewayUser,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('请上传音频，字段名 file');
    }
    const bizCode = await this.biz.checkRequest(req, user);
    const wiki = requestPathname(req).startsWith('/wiki/agents');
    return this.clients.send(
      wiki ? WIKI_CLIENT : AGENTS_CLIENT,
      wiki ? MQTT_PATTERNS.WIKI_AGENTS_ASR : MQTT_PATTERNS.AGENTS_ASR,
      {
        filename: file.originalname || 'speech.wav',
        contentType: file.mimetype || 'application/octet-stream',
        base64: file.buffer.toString('base64'),
        _bizCode: bizCode,
        _session: {
          userId: user.id,
          accountId: user.accountId,
          appId: user.appId,
          bizCode: user.bizCode ?? bizCode ?? '',
        },
      },
      ASR_TIMEOUT_MS,
    );
  }
}

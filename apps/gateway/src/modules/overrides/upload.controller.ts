import {
  BadRequestException,
  Controller,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  MQTT_PATTERNS,
  UPLOAD_CLIENT,
  WIKI_CLIENT,
  uploadMaxBytes,
} from '@app/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service';
import type { GatewayUser } from '../auth/auth.types';
import { BizGuard } from '../auth/biz.guard';
import { ClientHub } from '../mqtt/client.hub';
import { requestPathname } from '../proxy/proxy.routes';

@Controller(['upload', 'wiki/upload'])
export class UploadOverrideController {
  constructor(
    private readonly clients: ClientHub,
    private readonly auth: AuthService,
    private readonly biz: BizGuard,
  ) {}

  @Post()
  @UseInterceptors(FileInterceptor('file', uploadFileOptions()))
  async put(
    @Req() req: Request,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    const { bizCode, user } = await this.authorize(req);
    const wiki = isWikiUpload(req);
    return this.clients.send(
      wiki ? WIKI_CLIENT : UPLOAD_CLIENT,
      wiki ? MQTT_PATTERNS.WIKI_UPLOAD_PUT : MQTT_PATTERNS.UPLOAD_PUT,
      this.filePayload(req, file, bizCode, user),
    );
  }

  @Post('async')
  @UseInterceptors(FileInterceptor('file', uploadFileOptions()))
  async enqueue(
    @Req() req: Request,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    const { bizCode, user } = await this.authorize(req);
    const wiki = isWikiUpload(req);
    return this.clients.send(
      wiki ? WIKI_CLIENT : UPLOAD_CLIENT,
      wiki ? MQTT_PATTERNS.WIKI_UPLOAD_ENQUEUE : MQTT_PATTERNS.UPLOAD_ENQUEUE,
      this.filePayload(req, file, bizCode, user),
    );
  }

  private async authorize(req: Request): Promise<{ bizCode: string | null; user: GatewayUser | null }> {
    let user = await this.auth.enforce(['jwt', 'upload-key'], req);
    if (!user && this.auth.bearerToken(req)) {
      user = await this.auth.fromRequest(req);
    }
    return { bizCode: await this.biz.checkRequest(req, user), user };
  }

  private filePayload(
    req: Request,
    file: Express.Multer.File | undefined,
    bizCode: string | null,
    user: GatewayUser | null,
  ) {
    if (!file?.buffer?.length) {
      throw new BadRequestException('请上传文件，字段名 file');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    return {
      filename: String(body.filename ?? file.originalname ?? 'file'),
      contentType: String(body.contentType ?? file.mimetype ?? 'application/octet-stream'),
      prefix: typeof body.prefix === 'string' ? body.prefix : '',
      base64: file.buffer.toString('base64'),
      _bizCode: bizCode,
      ...(user?.accountId
        ? {
            _session: {
              userId: user.id,
              accountId: user.accountId,
              appId: user.appId,
              bizCode: user.bizCode ?? bizCode ?? '',
            },
          }
        : {}),
    };
  }
}

function isWikiUpload(req: Request) {
  return requestPathname(req).startsWith('/wiki/upload');
}

function uploadFileOptions() {
  return {
    storage: memoryStorage(),
    limits: { fileSize: uploadMaxBytes() },
    // 浏览器按 UTF-8 发送中文文件名。默认 latin1 会把「财务数据」解成乱码。
    defParamCharset: 'utf8',
  };
}

import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { MQTT_PATTERNS, optionalString, UPLOAD_CLIENT } from '@app/common';
import { callDownstream } from '../../common/downstream';
import { UsageService } from '../usage/usage.service';

/** 编辑器附件：直传、异步任务、删除。成功后按登录账号记账。 */
@Injectable()
export class WikiUploadService implements OnModuleInit {
  constructor(
    @Inject(UPLOAD_CLIENT) private readonly upload: ClientProxy,
    private readonly usage: UsageService,
  ) {}

  async onModuleInit() {
    await this.upload.connect();
  }

  async put(payload: Record<string, unknown>) {
    const stored = await this.call(MQTT_PATTERNS.UPLOAD_PUT, payload);
    await this.usage.rememberUpload(payload, stored);
    return stored;
  }

  enqueue(payload: Record<string, unknown>) {
    return this.call(MQTT_PATTERNS.UPLOAD_ENQUEUE, payload);
  }

  async job(payload: Record<string, unknown>) {
    const stored = await this.call<Record<string, unknown>>(MQTT_PATTERNS.UPLOAD_JOB, payload);
    if (stored?.status === 'done') {
      await this.usage.rememberUpload(
        { ...payload, filename: optionalString(stored.filename) || optionalString(payload.filename) || '' },
        stored,
      );
    }
    return stored;
  }

  async remove(payload: Record<string, unknown>) {
    const removed = await this.call(MQTT_PATTERNS.UPLOAD_DELETE, payload);
    await this.usage.forgetUpload(payload);
    return removed;
  }

  private call<T = unknown>(pattern: string, payload: Record<string, unknown>) {
    return callDownstream<T>(this.upload, pattern, payload, 30_000, '上传服务不可用');
  }
}

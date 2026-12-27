import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GatewayTimeoutException,
  HttpException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { jsonByteLength, mqttPayloadMaxBytes } from '@app/common';
import { lastValueFrom, TimeoutError } from 'rxjs';
import { timeout } from 'rxjs/operators';

const MQTT_TIMEOUT_MS = Number(process.env.MQTT_TIMEOUT_MS ?? 30000);

@Injectable()
export class MqttProxy {
  send<T>(client: ClientProxy, pattern: string, data: unknown = {}, timeoutMs = MQTT_TIMEOUT_MS) {
    if (jsonByteLength(data) > mqttPayloadMaxBytes()) {
      throw new PayloadTooLargeException('请求内容过大');
    }
    return lastValueFrom(
      client.send<T>(pattern, data).pipe(timeout(timeoutMs)),
    ).catch((err: unknown) => {
      throw this.toHttpError(pattern, err);
    });
  }

  private toHttpError(pattern: string, err: unknown): Error {
    if (err instanceof TimeoutError) {
      return new GatewayTimeoutException(`MQTT 请求超时: ${pattern}`);
    }
    if (this.isOversizeMqtt(err)) {
      return new PayloadTooLargeException('请求内容过大');
    }

    const payload = this.asRecord(err);
    const message = String(
      payload?.message ??
        (err instanceof Error ? err.message : '微服务调用失败'),
    );
    const businessCode =
      typeof payload?.code === 'string' && payload.code
        ? payload.code
        : undefined;
    if (businessCode && typeof payload?.status === 'number') {
      return new HttpException({ code: businessCode, message }, payload.status);
    }
    switch (payload?.status) {
      case 400:
        return new BadRequestException(message);
      case 401:
        return new UnauthorizedException(message);
      case 403:
        return new ForbiddenException(message);
      case 404:
        return new NotFoundException(message);
      case 409:
        return new ConflictException(message);
      case 413:
        return new PayloadTooLargeException(message);
      case 502:
        return new BadGatewayException(message);
      case 503:
        return new ServiceUnavailableException(message);
      case 504:
        return new GatewayTimeoutException(message);
      default:
        return new BadGatewayException(message);
    }
  }

  private isOversizeMqtt(err: unknown): boolean {
    const message = String(
      err instanceof Error
        ? err.message
        : typeof err === 'object' && err && 'message' in err
          ? (err as { message?: unknown }).message
          : err ?? '',
    ).toLowerCase();
    return (
      message.includes('oversize packet') ||
      message.includes('packet too large')
    );
  }

  private asRecord(
    err: unknown,
  ): { status?: number; message?: string; code?: string } | null {
    if (typeof err !== 'object' || err === null) {
      return null;
    }
    const record = err as {
      status?: number;
      message?: string;
      code?: string;
      error?: { status?: number; message?: string; code?: string };
    };
    if (record.error && (record.error.status || record.error.message)) {
      return record.error;
    }
    return record;
  }
}

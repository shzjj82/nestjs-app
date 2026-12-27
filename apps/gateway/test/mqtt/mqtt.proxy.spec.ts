import { HttpException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import { of, throwError } from 'rxjs';
import { MqttProxy } from '../../src/modules/mqtt/mqtt.proxy';

describe('MqttProxy business codes', () => {
  const proxy = new MqttProxy();
  const originalMqtt = process.env.MQTT_MAX_PACKET_BYTES;

  afterEach(() => {
    if (originalMqtt === undefined) {
      delete process.env.MQTT_MAX_PACKET_BYTES;
    } else {
      process.env.MQTT_MAX_PACKET_BYTES = originalMqtt;
    }
  });

  function client(error: unknown) {
    return {
      send: () => throwError(() => error),
    };
  }

  it('passes a string business code through on share failures', async () => {
    await expect(
      proxy.send(
        client({
          status: 404,
          message: '分享链接不可用',
          code: 'SHARE_UNAVAILABLE',
        }) as never,
        'wiki.share.view',
      ),
    ).rejects.toBeInstanceOf(HttpException);

    try {
      await proxy.send(
        client({
          error: {
            status: 403,
            message: '不允许再分享',
            code: 'SHARE_RESHARE_DENIED',
          },
        }) as never,
        'wiki.share.reshare',
      );
    } catch (err) {
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(403);
      expect((err as HttpException).getResponse()).toEqual({
        code: 'SHARE_RESHARE_DENIED',
        message: '不允许再分享',
      });
    }
  });

  it('keeps status-only errors as ordinary http exceptions', async () => {
    await expect(
      proxy.send(
        client({ status: 404, message: 'NOT_FOUND' }) as never,
        'wiki.post.findId',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects payloads that would exceed the mqtt packet budget', async () => {
    process.env.MQTT_MAX_PACKET_BYTES = '120000';
    const send = jest.fn(() => of({ ok: true }));
    await expect(
      Promise.resolve().then(() =>
        proxy.send({ send } as never, 'wiki.post.create', {
          body: 'x'.repeat(80_000),
        }),
      ),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(send).not.toHaveBeenCalled();
  });

  it('maps broker oversize packet errors to 413', async () => {
    await expect(
      proxy.send(
        client(new Error('disconnected: oversize packet')) as never,
        'wiki.post.create',
      ),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
  });
});

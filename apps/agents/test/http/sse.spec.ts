import { EventEmitter } from 'events';
import { startSseHeartbeat } from '../../src/http/sse';

describe('sse heartbeat', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function setup() {
    const res = Object.assign(new EventEmitter(), {
      writableEnded: false,
      destroyed: false,
    });
    const write = jest.fn();
    return { res, write, stop: startSseHeartbeat(res as never, write) };
  }

  it('writes a comment every 15 seconds until stopped', () => {
    const { write, stop } = setup();
    jest.advanceTimersByTime(30_000);
    expect(write.mock.calls).toEqual([[': ping\n\n'], [': ping\n\n']]);
    stop();
    jest.advanceTimersByTime(60_000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('stops when the client disconnects', () => {
    const { res, write } = setup();
    res.emit('close');
    jest.advanceTimersByTime(60_000);
    expect(write).not.toHaveBeenCalled();
  });
});

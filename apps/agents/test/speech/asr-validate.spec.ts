import { detectAsrFormat, parseAsrAudio, wavDurationMs } from '../../src/modules/speech/asr-validate';

function pcmWav(durationMs: number, sampleRate = 16000): Buffer {
  const samples = Math.round((durationMs / 1000) * sampleRate);
  const dataSize = samples * 2;
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(36 + dataSize, 4);
  bytes.write('WAVE', 8);
  bytes.write('fmt ', 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(dataSize, 40);
  return bytes;
}

describe('ASR validate', () => {
  it('accepts wav and ogg magic bytes', () => {
    expect(detectAsrFormat(pcmWav(200))).toBe('wav');
    expect(detectAsrFormat(Buffer.from('OggS........'))).toBe('ogg');
    expect(detectAsrFormat(Buffer.from('not-audio'))).toBeNull();
  });

  it('reads wav duration and rejects clips longer than 120 seconds', () => {
    expect(wavDurationMs(pcmWav(1500))).toBe(1500);
    expect(() =>
      parseAsrAudio({
        base64: pcmWav(121_000).toString('base64'),
        filename: 'long.wav',
      }),
    ).toThrow(/120/);
  });

  it('rejects empty or unsupported uploads', () => {
    expect(() => parseAsrAudio({})).toThrow(/file/);
    expect(() => parseAsrAudio({ base64: Buffer.from('hello').toString('base64') })).toThrow(/WAV/);
  });
});

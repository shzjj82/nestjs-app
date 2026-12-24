# speech

整段语音识别。网关 `POST /agents/asr` 上传 `file`（16-bit PCM WAV 或 Ogg Opus，不超过 8 MiB、120 秒），agents 调用 DeepSeek `/v1/tools/asr`。官方接口目前不支持流式实时识别。

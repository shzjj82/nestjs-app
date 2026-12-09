import { Injectable } from '@nestjs/common';
import { keyInBiz, requireBizCode } from '../../common/biz-scope';
import { asRecord, requiredString, rpcFail } from '@app/common';
import { readIncomingFile } from '../../common/file-payload';
import { objectKey } from '../../common/object-key';
import { StorageService } from '../storage/storage.service';
import { RagNotify } from './rag-notify';

@Injectable()
export class ObjectsService {
  constructor(
    private readonly storage: StorageService,
    private readonly rag: RagNotify,
  ) {}

  async put(payload: unknown) {
    const file = readIncomingFile(payload);
    return this.storage.put({
      key: objectKey(file.prefix, file.filename),
      body: file.body,
      contentType: file.contentType,
    });
  }

  locate(payload: unknown) {
    const keys = asRecord(payload).keys;
    const list = Array.isArray(keys) ? keys : [];
    return {
      items: list
        .filter((key): key is string => typeof key === 'string' && key.length > 0)
        .slice(0, 500)
        .map((key) => ({ key, url: this.storage.url(key) })),
    };
  }

  async remove(payload: unknown) {
    const data = asRecord(payload);
    const key = requiredString(data.key, 'key');
    if (!keyInBiz(requireBizCode(data), key)) {
      rpcFail(403, '对象不属于当前业务');
    }
    const result = await this.storage.remove(key);
    this.rag.removeSource(key);
    return result;
  }
}

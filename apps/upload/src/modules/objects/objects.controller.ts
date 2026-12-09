import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { ApiDoc, MQTT_PATTERNS, UploadHandleLogInterceptor, sharePattern, MQTT_GROUPS } from '@app/common';
import { ObjectsService } from './objects.service';

@Controller()
@UseInterceptors(UploadHandleLogInterceptor)
export class ObjectsController {
  constructor(private readonly objects: ObjectsService) {}

  @MessagePattern(sharePattern(MQTT_GROUPS.UPLOAD, MQTT_PATTERNS.UPLOAD_PUT))
  @ApiDoc({ name: '上传文件', description: '同步上传，对象键落在业务目录下' })
  put(payload: unknown) {
    return this.objects.put(payload);
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.UPLOAD, MQTT_PATTERNS.UPLOAD_LOCATE))
  @ApiDoc({ name: '解析文件地址', description: '按对象键返回可打开的地址。只给 wiki 用量查询用，不挂到网关。' })
  locate(payload: unknown) {
    return this.objects.locate(payload);
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.UPLOAD, MQTT_PATTERNS.UPLOAD_DELETE))
  @ApiDoc({ name: '删除文件' })
  remove(payload: unknown) {
    return this.objects.remove(payload);
  }
}

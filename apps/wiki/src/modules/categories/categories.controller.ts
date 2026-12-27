import { Controller, UseInterceptors } from '@nestjs/common';
import { MessagePattern } from '@nestjs/microservices';
import { ApiDoc, DocsHandleLogInterceptor, MQTT_PATTERNS, sharePattern, MQTT_GROUPS } from '@app/common';
import { resolveAppCode } from '@app/common';
import {
  assertMaxLength,
  CATEGORY_HINT_MAX,
  optionalString,
  requiredString,
  requireUuid,
  rpcFail,
} from '@app/common';
import {
  isCategoryKind,
  isStoredColor,
  type CategoryKind,
} from '@app/common';
import { CategoriesService } from './categories.service';

@Controller()
@UseInterceptors(DocsHandleLogInterceptor)
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_CATEGORY_FIND_ALL))
  @ApiDoc({ name: '分类列表' })
  async listCategories(payload: Record<string, unknown> = {}) {
    const appCode = resolveAppCode(payload);
    return { categories: await this.categories.list(appCode) };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_CATEGORY_FIND_SLUG))
  @ApiDoc({ name: '分类详情' })
  async categoryBySlug(payload: Record<string, unknown>) {
    const category = await this.categories.findBySlug(
      resolveAppCode(payload),
      requiredString(payload.slug, 'slug'),
    );
    if (!category) {
      rpcFail(404, 'NOT_FOUND');
    }
    return { category };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_CATEGORY_CREATE))
  @ApiDoc({ name: '创建分类' })
  async createCategory(payload: Record<string, unknown>) {
    return { category: await this.categories.create(this.parseCategory(payload)) };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_CATEGORY_UPDATE))
  @ApiDoc({ name: '更新分类' })
  async updateCategory(payload: Record<string, unknown>) {
    await this.requireInBiz(payload);
    const category = await this.categories.update(
      requireUuid(payload.id, 'id'),
      this.parseCategory(payload),
    );
    if (!category) {
      rpcFail(404, 'NOT_FOUND');
    }
    return { category };
  }

  @MessagePattern(sharePattern(MQTT_GROUPS.WIKI, MQTT_PATTERNS.WIKI_CATEGORY_DELETE))
  @ApiDoc({ name: '删除分类' })
  async deleteCategory(payload: Record<string, unknown>) {
    await this.requireInBiz(payload);
    if (!(await this.categories.remove(requireUuid(payload.id, 'id')))) {
      rpcFail(404, 'NOT_FOUND');
    }
    return null;
  }

  /** 按 id 操作的分类必须属于当前业务，否则按不存在处理 */
  private async requireInBiz(payload: Record<string, unknown>) {
    const category = await this.categories.findById(requireUuid(payload.id, 'id'));
    if (!category || category.appCode !== resolveAppCode(payload)) {
      rpcFail(404, 'NOT_FOUND');
    }
    return category;
  }

  private parseCategory(payload: Record<string, unknown>) {
    const name = requiredString(payload.name, 'name');
    const color = requiredString(payload.color, 'color');
    const kind = requiredString(payload.kind, 'kind');
    if (!isStoredColor(color) || !isCategoryKind(kind)) {
      rpcFail(400, 'INVALID_INPUT');
    }
    const slug = optionalString(payload.slug);
    const hint = optionalString(payload.hint) ?? '';
    assertMaxLength(hint, CATEGORY_HINT_MAX, 'hint');
    return {
      appCode: resolveAppCode(payload),
      id: optionalString(payload.id),
      name,
      slug,
      hint,
      color,
      kind: kind as CategoryKind,
      nav: payload.nav === undefined ? undefined : payload.nav === true,
      sort: typeof payload.sort === 'number' ? payload.sort : undefined,
    };
  }
}

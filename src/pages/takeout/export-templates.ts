export type ExportTemplateKey =
  | "merchant"
  | "groupSplit"
  | "totalUnpaid"
  | "personUnpaid"
  | "personHistory";

export interface ExportTemplateConfig {
  title: string;
  metaLine: string;
  metaVersion?: 2;
  divider: string;
  itemLine: string;
  footer: string;
  showEmoji: boolean;
  showDivider: boolean;
  showSpec: boolean;
  showRemark: boolean;
  showFeeBreakdown: boolean;
  showSelfTag: boolean;
  showNote: boolean;
  showFooter: boolean;
}

export type ExportTemplateSettings = Record<ExportTemplateKey, ExportTemplateConfig>;

export interface TemplateVariableMeta {
  token: string;
  label: string;
}

export interface ExportTemplateMeta {
  key: ExportTemplateKey;
  label: string;
  desc: string;
  supportsFeeBreakdown: boolean;
  supportsSelfTag: boolean;
  supportsNote: boolean;
  variables: {
    title: readonly TemplateVariableMeta[];
    metaLine: readonly TemplateVariableMeta[];
    itemLine: readonly TemplateVariableMeta[];
    footer: readonly TemplateVariableMeta[];
  };
}

export const EXPORT_TEMPLATE_KEYS: readonly ExportTemplateKey[] = [
  "merchant",
  "groupSplit",
  "totalUnpaid",
  "personUnpaid",
  "personHistory",
] as const;

export const EXPORT_TEMPLATE_META: Record<ExportTemplateKey, ExportTemplateMeta> = {
  merchant: {
    key: "merchant",
    label: "给店家下单",
    desc: "按菜名/规格/备注自动合并总份数，不显示人名",
    supportsFeeBreakdown: false,
    supportsSelfTag: false,
    supportsNote: true,
    variables: {
      title: [
        { token: "{{title}}", label: "店铺·餐次" },
        { token: "{{shopName}}", label: "店铺名" },
        { token: "{{mealLabel}}", label: "餐次" },
      ],
      metaLine: [
        { token: "{{date}}", label: "日期" },
        { token: "{{weekday}}", label: "星期" },
        { token: "{{totalQty}}", label: "总份数" },
      ],
      itemLine: [
        { token: "{{dishName}}", label: "菜名" },
        { token: "{{tagSuffix}}", label: " [规格/备注]" },
        { token: "{{specName}}", label: "规格" },
        { token: "{{remark}}", label: "备注" },
        { token: "{{qty}}", label: "份数" },
        { token: "{{subtotal}}", label: "小计" },
      ],
      footer: [
        { token: "{{foodTotal}}", label: "菜品合计" },
        { token: "{{totalQty}}", label: "总份数" },
        { token: "{{note}}", label: "整单备注" },
      ],
    },
  },
  groupSplit: {
    key: "groupSplit",
    label: "群内分账",
    desc: "按人列出菜品与打包/配送/满减折算后最终应付",
    supportsFeeBreakdown: true,
    supportsSelfTag: true,
    supportsNote: false,
    variables: {
      title: [
        { token: "{{title}}", label: "店铺·餐次" },
        { token: "{{shopName}}", label: "店铺名" },
        { token: "{{mealLabel}}", label: "餐次" },
      ],
      metaLine: [
        { token: "{{date}}", label: "日期" },
        { token: "{{weekday}}", label: "星期" },
        { token: "{{totalQty}}", label: "总份数" },
        { token: "{{participantCount}}", label: "参与人数" },
      ],
      itemLine: [
        { token: "{{dishName}}", label: "菜名" },
        { token: "{{tagSuffix}}", label: " [规格|备注]" },
        { token: "{{qtySuffix}}", label: " ×份数" },
        { token: "{{qty}}", label: "份数" },
        { token: "{{lineTotal}}", label: "原价小计" },
      ],
      footer: [
        { token: "{{actualTotal}}", label: "整单实付" },
        { token: "{{foodTotal}}", label: "菜品原价" },
        { token: "{{participantCount}}", label: "参与人数" },
      ],
    },
  },
  totalUnpaid: {
    key: "totalUnpaid",
    label: "待结总览",
    desc: "汇总所有他人未结账单，适合群内统一提醒",
    supportsFeeBreakdown: false,
    supportsSelfTag: false,
    supportsNote: false,
    variables: {
      title: [
        { token: "{{date}}", label: "统计日期" },
        { token: "{{totalUnpaid}}", label: "待收总额" },
        { token: "{{count}}", label: "未付笔数" },
      ],
      metaLine: [
        { token: "{{date}}", label: "统计日期" },
        { token: "{{weekday}}", label: "星期" },
        { token: "{{totalUnpaid}}", label: "待收总额" },
        { token: "{{count}}", label: "未付笔数" },
      ],
      itemLine: [
        { token: "{{date}}", label: "日期" },
        { token: "{{mealLabel}}", label: "餐次" },
        { token: "{{shopName}}", label: "店铺名" },
        { token: "{{dishName}}", label: "菜名" },
        { token: "{{tagSuffix}}", label: " [规格|备注]" },
        { token: "{{qtySuffix}}", label: " ×份数" },
        { token: "{{payable}}", label: "应付" },
      ],
      footer: [
        { token: "{{totalUnpaid}}", label: "待收总额" },
        { token: "{{count}}", label: "未付笔数" },
      ],
    },
  },
  personUnpaid: {
    key: "personUnpaid",
    label: "单人催收",
    desc: "针对某位成员未结账单生成的私聊提醒文案",
    supportsFeeBreakdown: false,
    supportsSelfTag: false,
    supportsNote: false,
    variables: {
      title: [
        { token: "{{personName}}", label: "订餐人" },
        { token: "{{totalUnpaid}}", label: "待付金额" },
        { token: "{{count}}", label: "未结笔数" },
      ],
      metaLine: [
        { token: "{{personName}}", label: "订餐人" },
        { token: "{{date}}", label: "截止日期" },
        { token: "{{weekday}}", label: "星期" },
        { token: "{{totalUnpaid}}", label: "待付金额" },
        { token: "{{count}}", label: "未结笔数" },
      ],
      itemLine: [
        { token: "{{date}}", label: "日期" },
        { token: "{{weekday}}", label: "星期" },
        { token: "{{shopName}}", label: "店铺名" },
        { token: "{{dishName}}", label: "菜名" },
        { token: "{{tagSuffix}}", label: " [规格|备注]" },
        { token: "{{qtySuffix}}", label: " ×份数" },
        { token: "{{payable}}", label: "应付" },
      ],
      footer: [
        { token: "{{personName}}", label: "订餐人" },
        { token: "{{totalUnpaid}}", label: "待付金额" },
        { token: "{{count}}", label: "未结笔数" },
      ],
    },
  },
  personHistory: {
    key: "personHistory",
    label: "个人消费明细",
    desc: "包含已结与未结记录的个人完整历史账单",
    supportsFeeBreakdown: false,
    supportsSelfTag: false,
    supportsNote: false,
    variables: {
      title: [
        { token: "{{personName}}", label: "订餐人" },
        { token: "{{total}}", label: "累计消费" },
        { token: "{{count}}", label: "笔数" },
      ],
      metaLine: [
        { token: "{{personName}}", label: "订餐人" },
        { token: "{{total}}", label: "累计消费" },
        { token: "{{count}}", label: "笔数" },
      ],
      itemLine: [
        { token: "{{date}}", label: "日期" },
        { token: "{{weekday}}", label: "星期" },
        { token: "{{shopName}}", label: "店铺名" },
        { token: "{{dishName}}", label: "菜名" },
        { token: "{{tagSuffix}}", label: " [规格|备注]" },
        { token: "{{qtySuffix}}", label: " ×份数" },
        { token: "{{payable}}", label: "应付" },
        { token: "{{status}}", label: "已结/未结" },
      ],
      footer: [
        { token: "{{personName}}", label: "订餐人" },
        { token: "{{total}}", label: "累计消费" },
        { token: "{{count}}", label: "笔数" },
      ],
    },
  },
};

export function createDefaultExportTemplates(): ExportTemplateSettings {
  return {
    merchant: {
      title: "【下单清单 · {{title}}】",
      metaLine: "📅 {{date}} ({{weekday}}) · 共 {{totalQty}} 份",
      divider: "--------------------",
      itemLine: "· {{dishName}}{{tagSuffix}} ×{{qty}}",
      footer: "",
      showEmoji: true,
      showDivider: true,
      showSpec: true,
      showRemark: true,
      showFeeBreakdown: false,
      showSelfTag: false,
      showNote: true,
      showFooter: false,
    },
    groupSplit: {
      title: "【{{title}} · 点餐分账】",
      metaLine: "📅 {{date}} ({{weekday}}) · 共 {{totalQty}} 份",
      divider: "--------------------",
      itemLine: "  · {{dishName}}{{tagSuffix}}{{qtySuffix}} - ¥{{lineTotal}}",
      footer: "",
      showEmoji: true,
      showDivider: true,
      showSpec: true,
      showRemark: true,
      showFeeBreakdown: true,
      showSelfTag: true,
      showNote: false,
      showFooter: false,
    },
    totalUnpaid: {
      title: "【📢 外卖待结账单总览】",
      metaVersion: 2,
      metaLine:
        "📅 统计时间：{{date}} ({{weekday}})\n💰 待收总额：¥{{totalUnpaid}}（共 {{count}} 笔未付）",
      divider: "------------------------------",
      itemLine: "  · {{date}} {{mealLabel}} {{dishName}}{{tagSuffix}}{{qtySuffix}} - ¥{{payable}}",
      footer: "请各位对照明细微信转账给我，收到后我会标记结清，多谢配合！🙏",
      showEmoji: true,
      showDivider: true,
      showSpec: true,
      showRemark: true,
      showFeeBreakdown: false,
      showSelfTag: false,
      showNote: false,
      showFooter: true,
    },
    personUnpaid: {
      title: "【🔔 外卖账单提醒】",
      metaVersion: 2,
      metaLine:
        "👤 订餐人：{{personName}}\n💰 待付金额：¥{{totalUnpaid}}（共 {{count}} 笔未结）\n📅 截止日期：{{date}} ({{weekday}})",
      divider: "------------------------------",
      itemLine:
        "  · {{date}} ({{weekday}}) {{shopName}}·{{dishName}}{{tagSuffix}}{{qtySuffix}} - ¥{{payable}}",
      footer: "方便的时候微信转给我一下，感谢配合！🙏",
      showEmoji: true,
      showDivider: true,
      showSpec: true,
      showRemark: true,
      showFeeBreakdown: false,
      showSelfTag: false,
      showNote: false,
      showFooter: true,
    },
    personHistory: {
      title: "【📋 外卖消费明细】",
      metaVersion: 2,
      metaLine: "👤 订餐人：{{personName}}\n💰 累计消费：¥{{total}}（共 {{count}} 笔）",
      divider: "------------------------------",
      itemLine:
        "  · {{date}} ({{weekday}}) {{dishName}}{{tagSuffix}}{{qtySuffix}} - ¥{{payable}} ({{status}})",
      footer: "",
      showEmoji: true,
      showDivider: true,
      showSpec: true,
      showRemark: true,
      showFeeBreakdown: false,
      showSelfTag: false,
      showNote: false,
      showFooter: false,
    },
  };
}

export function cloneExportTemplates(templates: ExportTemplateSettings): ExportTemplateSettings {
  return {
    merchant: { ...templates.merchant },
    groupSplit: { ...templates.groupSplit },
    totalUnpaid: { ...templates.totalUnpaid },
    personUnpaid: { ...templates.personUnpaid },
    personHistory: { ...templates.personHistory },
  };
}

const legacyMeta: Partial<Record<ExportTemplateKey, string>> = {
  totalUnpaid: "📅 统计时间：{{date}} ({{weekday}})",
  personUnpaid: "📅 截止日期：{{date}} ({{weekday}})",
  personHistory: "",
};

function normalizeOneTemplate(
  raw: unknown,
  fallback: ExportTemplateConfig,
  key: ExportTemplateKey,
): ExportTemplateConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...fallback };
  }
  const obj = raw as Partial<Record<keyof ExportTemplateConfig, unknown>>;
  const str = (key: "title" | "metaLine" | "divider" | "itemLine" | "footer"): string =>
    typeof obj[key] === "string" ? obj[key] : fallback[key];
  const bool = (
    key:
      | "showEmoji"
      | "showDivider"
      | "showSpec"
      | "showRemark"
      | "showFeeBreakdown"
      | "showSelfTag"
      | "showNote"
      | "showFooter",
  ): boolean => (typeof obj[key] === "boolean" ? obj[key] : fallback[key]);

  // Only upgrade untouched legacy defaults. A saved blank or date-only template must stay that way.
  const wasDefault =
    fallback.metaVersion === 2 &&
    obj.metaVersion !== 2 &&
    obj.metaLine === legacyMeta[key] &&
    Object.entries(fallback).every(
      ([field, value]) =>
        field === "metaLine" ||
        field === "metaVersion" ||
        obj[field as keyof ExportTemplateConfig] === value,
    );
  return {
    ...fallback,
    title: str("title"),
    metaLine: wasDefault ? fallback.metaLine : str("metaLine"),
    divider: str("divider"),
    itemLine: str("itemLine"),
    footer: str("footer"),
    showEmoji: bool("showEmoji"),
    showDivider: bool("showDivider"),
    showSpec: bool("showSpec"),
    showRemark: bool("showRemark"),
    showFeeBreakdown: bool("showFeeBreakdown"),
    showSelfTag: bool("showSelfTag"),
    showNote: bool("showNote"),
    showFooter: bool("showFooter"),
  };
}

export function normalizeExportTemplates(raw: unknown): ExportTemplateSettings {
  const defaults = createDefaultExportTemplates();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return defaults;
  }
  const obj = raw as Partial<Record<ExportTemplateKey, unknown>>;
  return {
    merchant: normalizeOneTemplate(obj.merchant, defaults.merchant, "merchant"),
    groupSplit: normalizeOneTemplate(obj.groupSplit, defaults.groupSplit, "groupSplit"),
    totalUnpaid: normalizeOneTemplate(obj.totalUnpaid, defaults.totalUnpaid, "totalUnpaid"),
    personUnpaid: normalizeOneTemplate(obj.personUnpaid, defaults.personUnpaid, "personUnpaid"),
    personHistory: normalizeOneTemplate(obj.personHistory, defaults.personHistory, "personHistory"),
  };
}

export function interpolateTemplate(
  template: string,
  vars: Record<string, string | number>,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key] ?? "") : "",
  );
}

const EMOJI_PATTERN = /(?:[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]|\uFE0F)/gu;

export function applyEmojiPreference(text: string, showEmoji: boolean): string {
  if (showEmoji) return text;
  return text
    .replace(EMOJI_PATTERN, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^ +/gm, (spaces) => (spaces.length >= 2 ? "  " : ""))
    .replace(/【 +/g, "【")
    .replace(/ +】/g, "】")
    .trimEnd();
}

export function resolveTemplateText(
  template: string,
  vars: Record<string, string | number>,
  showEmoji: boolean,
): string {
  return applyEmojiPreference(interpolateTemplate(template, vars), showEmoji);
}

export function buildTagSuffix(
  specName: string,
  remark: string,
  showSpec: boolean,
  showRemark: boolean,
  separator: string,
): string {
  const parts: string[] = [];
  if (showSpec && specName) parts.push(specName);
  if (showRemark && remark) parts.push(remark);
  return parts.length > 0 ? ` [${parts.join(separator)}]` : "";
}

import {
  type ExportTemplateSettings,
  buildTagSuffix,
  createDefaultExportTemplates,
  resolveTemplateText,
} from "./export-templates";
import {
  DEFAULT_SHAXIAN_SHOP_ID,
  getCurrentYearMonth,
  getTodayDateString,
  getWeekdayString,
} from "./menu-data";
import { isSelfPerson } from "./migrate";
import type { DishParticipant, OrderBatch, OrderLineItem, PersonItem } from "./types";

export function toNumericPrice(price: unknown): number {
  const val = Number.parseFloat(String(price ?? 0));
  return Number.isFinite(val) ? val : 0;
}

export function toCents(yuan: number): number {
  return Math.round(toNumericPrice(yuan) * 100);
}

export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export function formatYuan(yuan: number): string {
  return `¥${toNumericPrice(yuan).toFixed(2)}`;
}

/**
 * 最大余额法（Largest Remainder Method）分位对齐：
 * 保证所有离散分值之和严格等于 targetTotalCents（误差 ¥0.00）。
 */
export function distributeCents(rawCents: number[], targetTotalCents: number): number[] {
  if (rawCents.length === 0) return [];
  const safeTarget = Math.max(0, Math.round(targetTotalCents));
  const clamped = rawCents.map((v) => Math.max(0, v));
  const sumRaw = clamped.reduce((acc, v) => acc + v, 0);

  if (sumRaw <= 0) {
    const base = Math.floor(safeTarget / clamped.length);
    const rem = safeTarget - base * clamped.length;
    return clamped.map((_, idx) => base + (idx < rem ? 1 : 0));
  }

  const scaled = clamped.map((v) => (v / sumRaw) * safeTarget);
  const floors = scaled.map((v) => Math.floor(v));
  let diff = safeTarget - floors.reduce((acc, v) => acc + v, 0);

  const order = scaled
    .map((v, idx) => ({ idx, frac: v - (floors[idx] ?? 0) }))
    .sort((a, b) => b.frac - a.frac || a.idx - b.idx);

  let cursor = 0;
  while (diff > 0 && order.length > 0) {
    const slot = order[cursor % order.length];
    if (slot) {
      floors[slot.idx] = (floors[slot.idx] ?? 0) + 1;
      diff -= 1;
    }
    cursor += 1;
  }

  return floors;
}

export interface PersonBatchSplit {
  personId: string;
  personName: string;
  isSelf: boolean;
  items: OrderLineItem[];
  totalQty: number;
  foodSubtotal: number;
  feeShare: number;
  discountShare: number;
  payable: number;
  unpaidPayable: number;
  allSettled: boolean;
}

export interface BatchSplitResult {
  batchId: string;
  totalQty: number;
  participantCount: number;
  foodSubtotal: number;
  packagingFee: number;
  deliveryFee: number;
  totalExtraFee: number;
  discountAmount: number;
  actualTotal: number;
  byPerson: PersonBatchSplit[];
  linePayableMap: Map<string, number>;
}

/** 返回原对象，结清与更名必须写回对应的参与人。 */
export function dishParticipants(item: OrderLineItem): DishParticipant[] {
  return [item, ...(item.sharedWith ?? [])];
}

export function splitDishCents(price: number, qty: number, count: number): number[] {
  return distributeCents(Array(count).fill(1), toCents(price) * qty);
}

/** 一道拼菜在个人账本中每人记一笔，整单和商家清单仍用原始菜品。 */
function personalLines(item: OrderLineItem): OrderLineItem[] {
  if (!item.sharedWith?.length) return [item];
  const participants = dishParticipants(item);
  const amounts = splitDishCents(item.unitPrice, item.quantity, participants.length);
  const qty = item.quantity > 1 ? `×${item.quantity}` : "";
  return participants.map((person, index) => ({
    ...item,
    ...person,
    sharedWith: undefined,
    dishName: `${item.dishName}${qty}（${participants.length}人均摊）`,
    quantity: 1,
    unitPrice: fromCents(amounts[index] ?? 0),
  }));
}

/**
 * 计算单笔拼单批次（OrderBatch）的精细分摊：
 * - 打包费 + 配送费：按参与点餐人数 N 平摊
 * - 满减/红包优惠：按各人菜品原价占比分摊
 * - 全员分位尾差用最大余额法精确对齐，确保总和 === 整单实付
 */
export function computeBatchSplit(
  batch: OrderBatch,
  people: readonly PersonItem[],
): BatchSplitResult {
  const packagingFee = Math.max(0, toNumericPrice(batch.packagingFee));
  const deliveryFee = Math.max(0, toNumericPrice(batch.deliveryFee));
  const discountAmount = Math.max(0, toNumericPrice(batch.discountAmount));
  const totalExtraFee = fromCents(toCents(packagingFee) + toCents(deliveryFee));

  const groupMap = new Map<
    string,
    {
      personId: string;
      personName: string;
      isSelf: boolean;
      items: OrderLineItem[];
      foodCents: number;
      qty: number;
    }
  >();

  let totalFoodCents = 0;
  const totalQty = batch.items.reduce(
    (sum, it) => sum + Math.max(1, Math.round(it.quantity || 1)),
    0,
  );

  for (const item of batch.items.flatMap(personalLines)) {
    const qty = Math.max(1, Math.round(toNumericPrice(item.quantity) || 1));
    const lineFoodCents = Math.round(toCents(item.unitPrice) * qty);
    totalFoodCents += lineFoodCents;

    let group = groupMap.get(item.personName);
    if (!group) {
      group = {
        personId: item.personId,
        personName: item.personName,
        isSelf: isSelfPerson(item.personId, item.personName, people),
        items: [],
        foodCents: 0,
        qty: 0,
      };
      groupMap.set(item.personName, group);
    }
    group.items.push(item);
    group.foodCents += lineFoodCents;
    group.qty += qty;
  }

  const groups = Array.from(groupMap.values());
  const participantCount = groups.length;
  const totalExtraCents = toCents(packagingFee) + toCents(deliveryFee);
  const discountCents = toCents(discountAmount);
  const actualTotalCents =
    participantCount === 0 ? 0 : Math.max(0, totalFoodCents + totalExtraCents - discountCents);

  const rawPayableCents = groups.map((g) => {
    const feeShareCents = participantCount > 0 ? totalExtraCents / participantCount : 0;
    const discountShareCents =
      totalFoodCents > 0
        ? (discountCents * g.foodCents) / totalFoodCents
        : participantCount > 0
          ? discountCents / participantCount
          : 0;
    return Math.max(0, g.foodCents + feeShareCents - discountShareCents);
  });

  const alignedPayableCents = distributeCents(rawPayableCents, actualTotalCents);
  const linePayableMap = new Map<string, number>();

  const byPerson: PersonBatchSplit[] = groups.map((g, idx) => {
    const payableCents = alignedPayableCents[idx] ?? 0;
    const feeShareCents = participantCount > 0 ? totalExtraCents / participantCount : 0;
    const discountShareCents =
      totalFoodCents > 0
        ? (discountCents * g.foodCents) / totalFoodCents
        : participantCount > 0
          ? discountCents / participantCount
          : 0;

    // Distribute person's payable across their line items proportionally
    const rawLines = g.items.map((it) =>
      Math.round(toCents(it.unitPrice) * Math.max(1, Math.round(it.quantity || 1))),
    );
    const alignedLines = distributeCents(rawLines, payableCents);

    let unpaidCents = 0;
    let allSettled = true;
    g.items.forEach((it, lineIdx) => {
      const lineCents = alignedLines[lineIdx] ?? 0;
      linePayableMap.set(it.id, fromCents(lineCents));
      const settled = g.isSelf ? true : Boolean(it.isSettled);
      if (!settled) {
        allSettled = false;
        unpaidCents += lineCents;
      }
    });

    return {
      personId: g.personId,
      personName: g.personName,
      isSelf: g.isSelf,
      items: g.items,
      totalQty: g.qty,
      foodSubtotal: fromCents(g.foodCents),
      feeShare: fromCents(feeShareCents),
      discountShare: fromCents(discountShareCents),
      payable: fromCents(payableCents),
      unpaidPayable: g.isSelf ? 0 : fromCents(unpaidCents),
      allSettled: g.isSelf ? true : allSettled,
    };
  });

  return {
    batchId: batch.id,
    totalQty,
    participantCount,
    foodSubtotal: fromCents(totalFoodCents),
    packagingFee,
    deliveryFee,
    totalExtraFee,
    discountAmount,
    actualTotal: fromCents(actualTotalCents),
    byPerson,
    linePayableMap,
  };
}

/**
 * 当用户直接输入「整单实付总额」时，反推满减优惠金额（若实付大于原价+当前附加费，则差额补到配送费）。
 */
export function inferDiscountFromActualPaid(
  foodSubtotal: number,
  packagingFee: number,
  deliveryFee: number,
  actualPaid: number,
): { discountAmount: number; deliveryFee: number } {
  const baseCents = toCents(foodSubtotal) + toCents(packagingFee) + toCents(deliveryFee);
  const targetCents = Math.max(0, toCents(actualPaid));
  if (targetCents <= baseCents) {
    return {
      discountAmount: fromCents(baseCents - targetCents),
      deliveryFee: fromCents(toCents(deliveryFee)),
    };
  }
  return {
    discountAmount: 0,
    deliveryFee: fromCents(toCents(deliveryFee) + (targetCents - baseCents)),
  };
}

export interface LedgerOverviewStats {
  othersUnpaidTotal: number;
  othersUnpaidCount: number;
  myMonthSpend: number;
  myMonthOrderCount: number;
  monthTotalSpend: number;
  monthBatchCount: number;
  allTimeTotal: number;
}

export function calculateLedgerOverview(
  batches: readonly OrderBatch[],
  people: readonly PersonItem[],
  yearMonth: string = getCurrentYearMonth(),
): LedgerOverviewStats {
  let othersUnpaidCents = 0;
  let othersUnpaidCount = 0;
  let myMonthCents = 0;
  let myMonthOrderCount = 0;
  let monthTotalCents = 0;
  let monthBatchCount = 0;
  let allTimeCents = 0;

  for (const batch of batches) {
    if (batch.items.length === 0) continue;
    const split = computeBatchSplit(batch, people);
    const inMonth = batch.date.startsWith(yearMonth);
    const actualCents = toCents(split.actualTotal);
    allTimeCents += actualCents;
    if (inMonth) {
      monthTotalCents += actualCents;
      monthBatchCount += 1;
    }

    for (const p of split.byPerson) {
      if (p.isSelf) {
        if (inMonth) {
          myMonthCents += toCents(p.payable);
          myMonthOrderCount += 1;
        }
      } else {
        for (const it of p.items) {
          if (!it.isSettled) {
            othersUnpaidCents += toCents(split.linePayableMap.get(it.id) ?? 0);
            othersUnpaidCount += 1;
          }
        }
      }
    }
  }

  return {
    othersUnpaidTotal: fromCents(othersUnpaidCents),
    othersUnpaidCount,
    myMonthSpend: fromCents(myMonthCents),
    myMonthOrderCount,
    monthTotalSpend: fromCents(monthTotalCents),
    monthBatchCount,
    allTimeTotal: fromCents(allTimeCents),
  };
}

export interface PersonLedgerRecord {
  batchId: string;
  date: string;
  weekday: string;
  mealLabel: string;
  shopName: string;
  item: OrderLineItem;
  payable: number;
  isSettled: boolean;
}

export interface PersonLedgerGroup {
  personId: string;
  name: string;
  isSelf: boolean;
  total: number;
  unpaidTotal: number;
  unpaidCount: number;
  records: PersonLedgerRecord[];
}

export function calculatePersonLedgers(
  batches: readonly OrderBatch[],
  people: readonly PersonItem[],
  onlyUnpaid = false,
): PersonLedgerGroup[] {
  const map = new Map<string, PersonLedgerGroup>();
  const sortedBatches = [...batches].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );

  for (const batch of sortedBatches) {
    if (batch.items.length === 0) continue;
    const split = computeBatchSplit(batch, people);
    const weekday = batch.weekday || getWeekdayString(batch.date);

    for (const p of split.byPerson) {
      for (const item of p.items) {
        const settled = p.isSelf ? true : Boolean(item.isSettled);
        if (onlyUnpaid && settled) continue;
        const payable = split.linePayableMap.get(item.id) ?? 0;

        let group = map.get(p.personName);
        if (!group) {
          group = {
            personId: p.personId,
            name: p.personName,
            isSelf: p.isSelf,
            total: 0,
            unpaidTotal: 0,
            unpaidCount: 0,
            records: [],
          };
          map.set(p.personName, group);
        }

        group.records.push({
          batchId: batch.id,
          date: batch.date,
          weekday,
          mealLabel: batch.mealLabel,
          shopName: batch.shopName,
          item,
          payable,
          isSettled: settled,
        });
        group.total = fromCents(toCents(group.total) + toCents(payable));
        if (!settled) {
          group.unpaidTotal = fromCents(toCents(group.unpaidTotal) + toCents(payable));
          group.unpaidCount += 1;
        }
      }
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.isSelf !== b.isSelf) return a.isSelf ? 1 : -1;
    if (b.unpaidTotal !== a.unpaidTotal) return b.unpaidTotal - a.unpaidTotal;
    return b.total - a.total;
  });
}

/**
 * 文案 1：发给店家/老板下单专用（按 菜名 + 规格 + 备注 自动合并总份数，不显示人名）
 */
export function buildMerchantOrderText(
  batch: OrderBatch,
  templates?: ExportTemplateSettings,
): string {
  const tpl = (templates ?? createDefaultExportTemplates()).merchant;
  const weekday = batch.weekday || getWeekdayString(batch.date);
  const shopName = batch.shopName || "外卖";
  const headerTitle = [shopName, batch.mealLabel].filter(Boolean).join(" · ");
  const merged = new Map<
    string,
    { dishName: string; specName: string; remark: string; qty: number; subtotalCents: number }
  >();

  let totalQty = 0;
  let foodCents = 0;

  for (const item of batch.items) {
    const qty = Math.max(1, Math.round(item.quantity || 1));
    const keySpec = tpl.showSpec ? item.specName : "";
    const keyRemark = tpl.showRemark ? item.remark : "";
    const key = `${item.dishName}__${keySpec}__${keyRemark}`;
    const lineCents = toCents(item.unitPrice) * qty;
    totalQty += qty;
    foodCents += lineCents;

    const existing = merged.get(key);
    if (existing) {
      existing.qty += qty;
      existing.subtotalCents += lineCents;
    } else {
      merged.set(key, {
        dishName: item.dishName,
        specName: keySpec,
        remark: keyRemark,
        qty,
        subtotalCents: lineCents,
      });
    }
  }

  const foodTotal = fromCents(foodCents).toFixed(2);
  const baseVars = {
    title: headerTitle,
    shopName,
    mealLabel: batch.mealLabel || "",
    date: batch.date,
    weekday,
    totalQty,
    foodTotal,
    note: batch.note?.trim() || "",
  };

  const lines: string[] = [];
  const titleLine = resolveTemplateText(tpl.title, baseVars, tpl.showEmoji);
  if (titleLine) lines.push(titleLine);
  const metaLine = resolveTemplateText(tpl.metaLine, baseVars, tpl.showEmoji);
  if (metaLine) lines.push(metaLine);
  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);

  for (const row of merged.values()) {
    const tagSuffix = buildTagSuffix(row.specName, row.remark, tpl.showSpec, tpl.showRemark, " / ");
    lines.push(
      resolveTemplateText(
        tpl.itemLine,
        {
          dishName: row.dishName,
          tagSuffix,
          specName: row.specName,
          remark: row.remark,
          qty: row.qty,
          subtotal: fromCents(row.subtotalCents).toFixed(2),
        },
        tpl.showEmoji,
      ),
    );
  }

  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);
  lines.push(`菜品合计：¥${foodTotal}（共 ${totalQty} 份）`);
  if (tpl.showNote && batch.note?.trim()) {
    lines.push(`备注：${batch.note.trim()}`);
  }
  if (tpl.showFooter && tpl.footer.trim()) {
    lines.push(resolveTemplateText(tpl.footer, baseVars, tpl.showEmoji));
  }
  return lines.join("\n");
}

/**
 * 文案 2：发微信群核对/分账专用（按人列出菜品、原价小计及打包/配送/满减折算后最终应付）
 */
export function buildGroupSplitText(
  batch: OrderBatch,
  people: readonly PersonItem[],
  templates?: ExportTemplateSettings,
): string {
  const tpl = (templates ?? createDefaultExportTemplates()).groupSplit;
  const split = computeBatchSplit(batch, people);
  const weekday = batch.weekday || getWeekdayString(batch.date);
  const shopName = batch.shopName || "外卖";
  const title = [shopName, batch.mealLabel].filter(Boolean).join(" · ");
  const hasAdjustments = split.totalExtraFee > 0 || split.discountAmount > 0;
  const baseVars = {
    title,
    shopName,
    mealLabel: batch.mealLabel || "",
    date: batch.date,
    weekday,
    totalQty: split.totalQty,
    participantCount: split.participantCount,
    foodTotal: split.foodSubtotal.toFixed(2),
    actualTotal: split.actualTotal.toFixed(2),
  };

  const lines: string[] = [];
  const titleLine = resolveTemplateText(tpl.title, baseVars, tpl.showEmoji);
  if (titleLine) lines.push(titleLine);
  const metaLine = resolveTemplateText(tpl.metaLine, baseVars, tpl.showEmoji);
  if (metaLine) lines.push(metaLine);
  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);

  for (const p of split.byPerson) {
    const personPrefix = tpl.showEmoji ? "👤 " : "";
    const selfTag = tpl.showSelfTag && p.isSelf ? " (垫付)" : "";
    lines.push(`${personPrefix}${p.personName}${selfTag}：`);
    for (const item of p.items) {
      const qty = Math.max(1, Math.round(item.quantity || 1));
      const tagSuffix = buildTagSuffix(
        item.specName,
        item.remark,
        tpl.showSpec,
        tpl.showRemark,
        " | ",
      );
      const qtySuffix = qty > 1 ? ` ×${qty}` : "";
      const lineTotal = fromCents(toCents(item.unitPrice) * qty).toFixed(2);
      lines.push(
        resolveTemplateText(
          tpl.itemLine,
          {
            dishName: item.dishName,
            tagSuffix,
            qtySuffix,
            qty,
            lineTotal,
          },
          tpl.showEmoji,
        ),
      );
    }
    if (hasAdjustments) {
      if (tpl.showFeeBreakdown) {
        const deltaParts: string[] = [`原价 ¥${p.foodSubtotal.toFixed(2)}`];
        if (split.totalExtraFee > 0) deltaParts.push(`+杂费 ¥${p.feeShare.toFixed(2)}`);
        if (split.discountAmount > 0) deltaParts.push(`-满减 ¥${p.discountShare.toFixed(2)}`);
        lines.push(`  应付：¥${p.payable.toFixed(2)}（${deltaParts.join(" ")}）`);
      } else {
        lines.push(`  应付：¥${p.payable.toFixed(2)}`);
      }
    } else {
      lines.push(`  小计：¥${p.payable.toFixed(2)}`);
    }
    lines.push("");
  }

  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);
  const moneyPrefix = tpl.showEmoji ? "💰 " : "";
  if (hasAdjustments) {
    if (tpl.showFeeBreakdown) {
      const feeParts: string[] = [];
      if (split.packagingFee > 0) feeParts.push(`打包 ¥${split.packagingFee.toFixed(2)}`);
      if (split.deliveryFee > 0) feeParts.push(`配送 ¥${split.deliveryFee.toFixed(2)}`);
      if (split.discountAmount > 0) feeParts.push(`满减 -¥${split.discountAmount.toFixed(2)}`);
      lines.push(`菜品原价 ¥${split.foodSubtotal.toFixed(2)}（${feeParts.join(" · ")}）`);
    }
    lines.push(
      `${moneyPrefix}整单实付：¥${split.actualTotal.toFixed(2)}（${split.participantCount} 人分摊）`,
    );
  } else {
    lines.push(`${moneyPrefix}合计：¥${split.actualTotal.toFixed(2)}（共 ${split.totalQty} 份）`);
  }
  if (tpl.showFooter && tpl.footer.trim()) {
    lines.push(resolveTemplateText(tpl.footer, baseVars, tpl.showEmoji));
  }

  return lines.join("\n");
}

export function buildTotalUnpaidBillText(
  batches: readonly OrderBatch[],
  people: readonly PersonItem[],
  todayStr: string = getTodayDateString(),
  templates?: ExportTemplateSettings,
): { summary: string; totalAllUnpaid: number; count: number } {
  const tpl = (templates ?? createDefaultExportTemplates()).totalUnpaid;
  const groups = calculatePersonLedgers(batches, people, true).filter(
    (g) => !g.isSelf && g.unpaidTotal > 0,
  );
  const totalCents = groups.reduce((acc, g) => acc + toCents(g.unpaidTotal), 0);
  const totalUnpaid = fromCents(totalCents);
  const count = groups.reduce((acc, g) => acc + g.unpaidCount, 0);
  const weekday = getWeekdayString(todayStr);
  const baseVars = {
    date: todayStr,
    weekday,
    totalUnpaid: totalUnpaid.toFixed(2),
    count,
  };

  const lines: string[] = [];
  const titleLine = resolveTemplateText(tpl.title, baseVars, tpl.showEmoji);
  if (titleLine) lines.push(titleLine);
  const metaLine = resolveTemplateText(tpl.metaLine, baseVars, tpl.showEmoji);
  if (metaLine) lines.push(metaLine);
  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);

  const personPrefix = tpl.showEmoji ? "👤 " : "";
  for (const g of groups) {
    lines.push(
      `${personPrefix}${g.name}：待付 ¥${g.unpaidTotal.toFixed(2)}（${g.unpaidCount} 笔）`,
    );
    for (const rec of g.records) {
      const qty = Math.max(1, Math.round(rec.item.quantity || 1));
      const tagSuffix = buildTagSuffix(
        rec.item.specName,
        rec.item.remark,
        tpl.showSpec,
        tpl.showRemark,
        " | ",
      );
      const qtySuffix = qty > 1 ? ` ×${qty}` : "";
      lines.push(
        resolveTemplateText(
          tpl.itemLine,
          {
            date: rec.date,
            mealLabel: rec.mealLabel,
            shopName: rec.shopName,
            dishName: rec.item.dishName,
            tagSuffix,
            qtySuffix,
            payable: rec.payable.toFixed(2),
          },
          tpl.showEmoji,
        ),
      );
    }
    lines.push("");
  }

  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);
  if (tpl.showFooter && tpl.footer.trim()) {
    lines.push(resolveTemplateText(tpl.footer, baseVars, tpl.showEmoji));
  }

  return {
    summary: lines.join("\n"),
    totalAllUnpaid: totalUnpaid,
    count,
  };
}

export function buildPersonUnpaidBillText(
  batches: readonly OrderBatch[],
  people: readonly PersonItem[],
  personName: string,
  todayStr: string = getTodayDateString(),
  templates?: ExportTemplateSettings,
): { text: string; totalUnpaid: number; count: number } {
  const tpl = (templates ?? createDefaultExportTemplates()).personUnpaid;
  const group = calculatePersonLedgers(batches, people, true).find(
    (g) => g.name === personName && !g.isSelf,
  );
  if (!group || group.unpaidCount === 0) {
    return { text: "", totalUnpaid: 0, count: 0 };
  }

  const weekday = getWeekdayString(todayStr);
  const baseVars = {
    personName,
    date: todayStr,
    weekday,
    totalUnpaid: group.unpaidTotal.toFixed(2),
    count: group.unpaidCount,
  };
  const lines: string[] = [];
  const titleLine = resolveTemplateText(tpl.title, baseVars, tpl.showEmoji);
  if (titleLine) lines.push(titleLine);
  const metaLine = resolveTemplateText(tpl.metaLine, baseVars, tpl.showEmoji);
  if (metaLine) lines.push(metaLine);
  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);

  for (const rec of group.records) {
    const qty = Math.max(1, Math.round(rec.item.quantity || 1));
    const tagSuffix = buildTagSuffix(
      rec.item.specName,
      rec.item.remark,
      tpl.showSpec,
      tpl.showRemark,
      " | ",
    );
    const qtySuffix = qty > 1 ? ` ×${qty}` : "";
    lines.push(
      resolveTemplateText(
        tpl.itemLine,
        {
          date: rec.date,
          weekday: rec.weekday,
          shopName: rec.shopName,
          dishName: rec.item.dishName,
          tagSuffix,
          qtySuffix,
          payable: rec.payable.toFixed(2),
        },
        tpl.showEmoji,
      ),
    );
  }

  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);
  if (tpl.showFooter && tpl.footer.trim()) {
    lines.push(resolveTemplateText(tpl.footer, baseVars, tpl.showEmoji));
  }

  return {
    text: lines.join("\n"),
    totalUnpaid: group.unpaidTotal,
    count: group.unpaidCount,
  };
}

export function buildPersonHistoryText(
  batches: readonly OrderBatch[],
  people: readonly PersonItem[],
  personName: string,
  templates?: ExportTemplateSettings,
): string {
  const tpl = (templates ?? createDefaultExportTemplates()).personHistory;
  const group = calculatePersonLedgers(batches, people, false).find((g) => g.name === personName);
  if (!group) return "";
  const baseVars = {
    personName,
    total: group.total.toFixed(2),
    count: group.records.length,
  };
  const lines: string[] = [];
  const titleLine = resolveTemplateText(tpl.title, baseVars, tpl.showEmoji);
  if (titleLine) lines.push(titleLine);
  const metaLine = resolveTemplateText(tpl.metaLine, baseVars, tpl.showEmoji);
  if (metaLine) lines.push(metaLine);
  if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);
  for (const rec of group.records) {
    const qty = Math.max(1, Math.round(rec.item.quantity || 1));
    const tagSuffix = buildTagSuffix(
      rec.item.specName,
      rec.item.remark,
      tpl.showSpec,
      tpl.showRemark,
      " | ",
    );
    const qtySuffix = qty > 1 ? ` ×${qty}` : "";
    const status = rec.isSettled ? "已结" : "未结";
    lines.push(
      resolveTemplateText(
        tpl.itemLine,
        {
          date: rec.date,
          weekday: rec.weekday,
          shopName: rec.shopName,
          dishName: rec.item.dishName,
          tagSuffix,
          qtySuffix,
          payable: rec.payable.toFixed(2),
          status,
        },
        tpl.showEmoji,
      ),
    );
  }
  if (tpl.showFooter && tpl.footer.trim()) {
    if (tpl.showDivider && tpl.divider) lines.push(tpl.divider);
    lines.push(resolveTemplateText(tpl.footer, baseVars, tpl.showEmoji));
  }
  return lines.join("\n");
}

export interface CalendarDayCell {
  date: string;
  day: number;
  batchCount: number;
  totalSpend: number;
  mySpend: number;
  hasUnpaid: boolean;
}

export interface MonthlyCalendarData {
  year: number;
  month: number;
  yearMonth: string;
  firstDayOfWeek: number; // 0 = Sun
  days: CalendarDayCell[];
  monthTotalSpend: number;
  monthMySpend: number;
  monthBatchCount: number;
  topDishes: { dishName: string; count: number; totalSpend: number }[];
}

export function buildMonthlyCalendarData(
  batches: readonly OrderBatch[],
  people: readonly PersonItem[],
  yearMonth: string = getCurrentYearMonth(),
): MonthlyCalendarData {
  const [yStr, mStr] = yearMonth.split("-");
  const year = Number.parseInt(yStr || "", 10) || new Date().getFullYear();
  const month = Number.parseInt(mStr || "", 10) || new Date().getMonth() + 1;
  const daysInMonth = new Date(year, month, 0).getDate();
  const firstDayOfWeek = new Date(year, month - 1, 1).getDay();
  const normalizedYm = `${year}-${String(month).padStart(2, "0")}`;

  const dayMap = new Map<string, CalendarDayCell>();
  for (let d = 1; d <= daysInMonth; d += 1) {
    const date = `${normalizedYm}-${String(d).padStart(2, "0")}`;
    dayMap.set(date, {
      date,
      day: d,
      batchCount: 0,
      totalSpend: 0,
      mySpend: 0,
      hasUnpaid: false,
    });
  }

  let monthTotalCents = 0;
  let monthMyCents = 0;
  let monthBatchCount = 0;
  const dishFreq = new Map<string, { count: number; cents: number }>();

  for (const batch of batches) {
    if (!batch.date.startsWith(normalizedYm) || batch.items.length === 0) continue;
    const split = computeBatchSplit(batch, people);
    const cell = dayMap.get(batch.date);
    const actualCents = toCents(split.actualTotal);
    monthTotalCents += actualCents;
    monthBatchCount += 1;

    if (cell) {
      cell.batchCount += 1;
      cell.totalSpend = fromCents(toCents(cell.totalSpend) + actualCents);
    }

    for (const p of split.byPerson) {
      if (p.isSelf) {
        const myCents = toCents(p.payable);
        monthMyCents += myCents;
        if (cell) cell.mySpend = fromCents(toCents(cell.mySpend) + myCents);
      } else if (!p.allSettled && cell) {
        cell.hasUnpaid = true;
      }
    }
    for (const it of batch.items) {
      const qty = Math.max(1, Math.round(it.quantity || 1));
      const prev = dishFreq.get(it.dishName) ?? { count: 0, cents: 0 };
      prev.count += qty;
      for (const person of dishParticipants(it))
        prev.cents += toCents(split.linePayableMap.get(person.id) ?? 0);
      dishFreq.set(it.dishName, prev);
    }
  }

  const topDishes = Array.from(dishFreq.entries())
    .map(([dishName, stat]) => ({
      dishName,
      count: stat.count,
      totalSpend: fromCents(stat.cents),
    }))
    .sort((a, b) => b.count - a.count || b.totalSpend - a.totalSpend)
    .slice(0, 6);

  return {
    year,
    month,
    yearMonth: normalizedYm,
    firstDayOfWeek,
    days: Array.from(dayMap.values()),
    monthTotalSpend: fromCents(monthTotalCents),
    monthMySpend: fromCents(monthMyCents),
    monthBatchCount,
    topDishes,
  };
}

export function getFrequentDishIds(
  batches: readonly OrderBatch[],
  shopId: string,
  limit = 6,
): string[] {
  const counts = new Map<string, number>();
  for (const b of batches) {
    if (b.shopId !== shopId) continue;
    for (const it of b.items) {
      if (!it.dishId) continue;
      counts.set(it.dishId, (counts.get(it.dishId) ?? 0) + Math.max(1, it.quantity || 1));
    }
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id]) => id);
}

function parseCSVLine(line: string): string[] {
  const values: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === "," && !inQuotes) {
      values.push(current.trim());
      current = "";
    } else if (char !== undefined) {
      current += char;
    }
  }
  values.push(current.trim());
  return values;
}

export function buildCSVExportContent(
  batches: readonly OrderBatch[],
  people: readonly PersonItem[],
): string {
  const header = [
    "点餐日期",
    "星期",
    "餐次",
    "店铺",
    "订餐人员",
    "菜品名称",
    "规格/份量",
    "数量",
    "单价(元)",
    "实付分摊(元)",
    "口味备注",
    "结账状态",
  ];
  let csvContent = `\uFEFF${header.join(",")}\n`;

  const sorted = [...batches].sort(
    (a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt),
  );

  for (const batch of sorted) {
    const split = computeBatchSplit(batch, people);
    const weekday = batch.weekday || getWeekdayString(batch.date);
    for (const item of batch.items.flatMap(personalLines)) {
      const selfFlag = isSelfPerson(item.personId, item.personName, people);
      const settled = selfFlag ? true : Boolean(item.isSettled);
      const payable = split.linePayableMap.get(item.id) ?? 0;
      const row = [
        batch.date,
        weekday,
        batch.mealLabel,
        batch.shopName,
        item.personName,
        item.dishName,
        item.specName || "",
        String(Math.max(1, Math.round(item.quantity || 1))),
        toNumericPrice(item.unitPrice).toFixed(2),
        payable.toFixed(2),
        item.remark || "",
        selfFlag ? "自付免结" : settled ? "已结清" : "未结清",
      ].map((field) => `"${String(field).replace(/"/g, '""')}"`);
      csvContent += `${row.join(",")}\n`;
    }
  }
  return csvContent;
}

export function parseCSVText(
  csvText: string,
): { people: PersonItem[]; batches: OrderBatch[] } | null {
  if (!csvText) return null;
  const cleanText = csvText.replace(/^\uFEFF/, "").trim();
  const rawLines = cleanText.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (rawLines.length < 2) return null;

  const headerLine = rawLines[0];
  if (!headerLine) return null;
  const headers = parseCSVLine(headerLine);
  const idxDate = headers.findIndex((h) => h.includes("日期"));
  const idxWeek = headers.findIndex((h) => h.includes("星期"));
  const idxMeal = headers.findIndex((h) => h.includes("餐次"));
  const idxShop = headers.findIndex((h) => h.includes("店铺"));
  const idxPerson = headers.findIndex((h) => h.includes("人员") || h.includes("姓名"));
  const idxDish = headers.findIndex((h) => h.includes("菜品") || h.includes("名称"));
  const idxSpec = headers.findIndex((h) => h.includes("规格"));
  const idxQty = headers.findIndex((h) => h.includes("数量"));
  const idxUnitPrice = headers.findIndex((h) => h.includes("单价") || h.includes("金额"));
  const idxRemark = headers.findIndex((h) => h.includes("备注"));
  const idxStatus = headers.findIndex((h) => h.includes("状态"));

  if (idxPerson === -1 || idxDish === -1 || idxUnitPrice === -1) return null;

  const peopleMap = new Map<string, PersonItem>();
  const batchMap = new Map<string, OrderBatch>();
  const baseTs = Date.now();

  for (let i = 1; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    if (!line) continue;
    const cols = parseCSVLine(line);
    if (cols.length < 3) continue;

    const dateVal =
      idxDate !== -1 && cols[idxDate] ? cols[idxDate].replace(/\//g, "-") : getTodayDateString();
    const personVal = (cols[idxPerson] ?? "").trim();
    const dishVal = (cols[idxDish] ?? "").trim();
    if (!personVal || !dishVal) continue;

    const mealVal = idxMeal !== -1 && cols[idxMeal] ? cols[idxMeal].trim() : "导入账单";
    const shopVal = idxShop !== -1 && cols[idxShop] ? cols[idxShop].trim() : "沙县小吃";
    const weekVal = idxWeek !== -1 && cols[idxWeek] ? cols[idxWeek] : getWeekdayString(dateVal);
    const specVal = idxSpec !== -1 ? (cols[idxSpec] ?? "") : "";
    const qtyVal = idxQty !== -1 ? Math.max(1, Math.round(toNumericPrice(cols[idxQty]) || 1)) : 1;
    const priceVal = toNumericPrice(String(cols[idxUnitPrice] ?? "0").replace(/[¥￥]/g, ""));
    const remarkVal = idxRemark !== -1 ? (cols[idxRemark] ?? "") : "";
    const statusStr = idxStatus !== -1 ? (cols[idxStatus] ?? "") : "";
    const isSelf = personVal === "自己";
    const isSettled = isSelf || statusStr.includes("已结") || statusStr.includes("免结");

    if (!peopleMap.has(personVal)) {
      peopleMap.set(personVal, {
        id: isSelf ? "p-1" : `p-csv-${baseTs}-${peopleMap.size}`,
        name: personVal,
        isSelf: isSelf || undefined,
      });
    }
    const personObj = peopleMap.get(personVal);
    if (!personObj) continue;

    const batchKey = `${dateVal}__${mealVal}__${shopVal}`;
    let batch = batchMap.get(batchKey);
    if (!batch) {
      batch = {
        id: `batch-csv-${baseTs}-${batchMap.size}`,
        date: dateVal,
        weekday: weekVal,
        mealLabel: mealVal,
        shopId: shopVal === "沙县小吃" ? DEFAULT_SHAXIAN_SHOP_ID : "shop-custom",
        shopName: shopVal,
        packagingFee: 0,
        deliveryFee: 0,
        discountAmount: 0,
        note: "",
        createdAt: `${dateVal}T12:00:00.000Z`,
        updatedAt: new Date().toISOString(),
        items: [],
      };
      batchMap.set(batchKey, batch);
    }

    batch.items.push({
      id: `item-csv-${baseTs}-${i}`,
      personId: personObj.id,
      personName: personObj.name,
      dishName: dishVal,
      specName: specVal,
      unitPrice: priceVal,
      quantity: qtyVal,
      remark: remarkVal,
      isSettled,
      createdAt: new Date().toISOString(),
    });
  }

  const batches = Array.from(batchMap.values());
  if (batches.length === 0) return null;
  return { people: Array.from(peopleMap.values()), batches };
}

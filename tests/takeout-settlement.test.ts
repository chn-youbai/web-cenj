import { normalizeToPayloadV2 } from "@/pages/takeout/migrate";
import { addDishLineToActiveBatch, adjustPersonDishDelta } from "@/pages/takeout/modals";
import { getDishVisualMeta } from "@/pages/takeout/render";
import {
  buildCSVExportContent,
  buildGroupSplitText,
  buildMerchantOrderText,
  buildMonthlyCalendarData,
  buildPersonHistoryText,
  buildPersonUnpaidBillText,
  buildTotalUnpaidBillText,
  calculateLedgerOverview,
  calculatePersonLedgers,
  computeBatchSplit,
  distributeCents,
  inferDiscountFromActualPaid,
  parseCSVText,
  toNumericPrice,
} from "@/pages/takeout/settlement";
import {
  createNewBatch,
  getActiveBatch,
  loadOrderUiMode,
  selectOrderDate,
  selectOrderShop,
  setOrderUiMode,
  state,
} from "@/pages/takeout/store";
import type { OrderBatch, PersonItem } from "@/pages/takeout/types";
import { describe, expect, it, vi } from "vitest";

const samplePeople: PersonItem[] = [
  { id: "p-1", name: "自己", isSelf: true },
  { id: "p-2", name: "嘉豪" },
  { id: "p-3", name: "明辉" },
];

const sampleBatches: OrderBatch[] = [
  {
    id: "batch-1",
    date: "2026-12-04",
    weekday: "星期五",
    mealLabel: "午餐",
    shopId: "shop-shaxian",
    shopName: "沙县小吃",
    packagingFee: 2,
    deliveryFee: 4,
    discountAmount: 10,
    createdAt: "2026-12-04T04:00:00Z",
    updatedAt: "2026-12-04T04:00:00Z",
    items: [
      {
        id: "it-1",
        personId: "p-1",
        personName: "自己",
        dishId: "tx-1",
        dishName: "鲜肉蒸饺",
        specName: "",
        unitPrice: 5,
        quantity: 2,
        remark: "加辣",
        isSettled: true,
        createdAt: "2026-12-04T04:01:00Z",
      },
      {
        id: "it-2",
        personId: "p-2",
        personName: "嘉豪",
        dishId: "tx-1",
        dishName: "鲜肉蒸饺",
        specName: "",
        unitPrice: 5,
        quantity: 1,
        remark: "加辣",
        isSettled: false,
        createdAt: "2026-12-04T04:02:00Z",
      },
      {
        id: "it-3",
        personId: "p-2",
        personName: "嘉豪",
        dishId: "tc-3",
        dishName: "鸡腿饭",
        specName: "套餐",
        unitPrice: 15,
        quantity: 1,
        remark: "",
        isSettled: false,
        createdAt: "2026-12-04T04:03:00Z",
      },
      {
        id: "it-4",
        personId: "p-3",
        personName: "明辉",
        dishId: "tc-4",
        dishName: "鸭腿饭",
        specName: "套餐",
        unitPrice: 20,
        quantity: 1,
        remark: "",
        isSettled: true,
        createdAt: "2026-12-04T04:04:00Z",
      },
    ],
  },
];

describe("takeout v2 settlement, split, and migration", () => {
  it("converts numeric prices safely", () => {
    expect(toNumericPrice("12.50")).toBe(12.5);
    expect(toNumericPrice(undefined)).toBe(0);
    expect(toNumericPrice("abc")).toBe(0);
  });

  it("aligns cents strictly to target total via Largest Remainder Method", () => {
    const res = distributeCents([333.333, 333.333, 333.333], 1000);
    expect(res.reduce((a, b) => a + b, 0)).toBe(1000);
    expect(res).toEqual([334, 333, 333]);
  });

  it("splits packaging+delivery equally by participant count and discount proportionally by food subtotal", () => {
    const batch = sampleBatches[0] as OrderBatch;
    // Food: 自己=10, 嘉豪=20, 明辉=20 => total food = 50
    // Fees: packaging(2) + delivery(4) = 6 => 6 / 3 = 2.00 per person
    // Discount: 10 => 自己: 10*(10/50)=2.00, 嘉豪: 10*(20/50)=4.00, 明辉: 10*(20/50)=4.00
    // Payables: 自己=10+2-2=10.00, 嘉豪=20+2-4=18.00, 明辉=20+2-4=18.00 => sum = 46.00
    const split = computeBatchSplit(batch, samplePeople);
    expect(split.foodSubtotal).toBe(50);
    expect(split.totalExtraFee).toBe(6);
    expect(split.actualTotal).toBe(46);

    const self = split.byPerson.find((p) => p.personName === "自己");
    const jiahao = split.byPerson.find((p) => p.personName === "嘉豪");
    const minghui = split.byPerson.find((p) => p.personName === "明辉");

    expect(self?.payable).toBe(10);
    expect(self?.unpaidPayable).toBe(0);
    expect(jiahao?.payable).toBe(18);
    expect(jiahao?.unpaidPayable).toBe(18);
    expect(minghui?.payable).toBe(18);
    expect(minghui?.unpaidPayable).toBe(0);
  });

  it("infers discount cleanly when user enters actual paid total", () => {
    const inferred = inferDiscountFromActualPaid(50, 2, 4, 46);
    expect(inferred.discountAmount).toBe(10);
    expect(inferred.deliveryFee).toBe(4);
  });

  it("excludes self from unpaid debt overview and reminder texts while tracking personal monthly spend", () => {
    const overview = calculateLedgerOverview(sampleBatches, samplePeople, "2026-12");
    expect(overview.othersUnpaidTotal).toBe(18);
    expect(overview.othersUnpaidCount).toBe(2);
    expect(overview.myMonthSpend).toBe(10);
    expect(overview.monthTotalSpend).toBe(46);

    const ledgers = calculatePersonLedgers(sampleBatches, samplePeople, false);
    const selfLedger = ledgers.find((g) => g.name === "自己");
    expect(selfLedger?.isSelf).toBe(true);
    expect(selfLedger?.unpaidTotal).toBe(0);

    const totalUnpaid = buildTotalUnpaidBillText(sampleBatches, samplePeople, "2026-12-04");
    expect(totalUnpaid.totalAllUnpaid).toBe(18);
    expect(totalUnpaid.summary).toContain("嘉豪");
    expect(totalUnpaid.summary).not.toContain("👤 自己");

    const selfReminder = buildPersonUnpaidBillText(
      sampleBatches,
      samplePeople,
      "自己",
      "2026-12-04",
    );
    expect(selfReminder.count).toBe(0);
    expect(selfReminder.totalUnpaid).toBe(0);

    const jiahaoReminder = buildPersonUnpaidBillText(
      sampleBatches,
      samplePeople,
      "嘉豪",
      "2026-12-04",
    );
    expect(jiahaoReminder.totalUnpaid).toBe(18);
    expect(jiahaoReminder.text).toContain("嘉豪");

    const selfHistory = buildPersonHistoryText(sampleBatches, samplePeople, "自己");
    expect(selfHistory).toContain("累计消费：¥10.00");
  });

  it("builds merged merchant order text without person names and detailed group split text", () => {
    const batch = sampleBatches[0] as OrderBatch;
    const merchantText = buildMerchantOrderText(batch);
    expect(merchantText).toContain("鲜肉蒸饺 [加辣] ×3");
    expect(merchantText).not.toContain("嘉豪");
    expect(merchantText).not.toContain("自己");

    const groupText = buildGroupSplitText(batch, samplePeople);
    expect(groupText).toContain("👤 自己 (垫付)");
    expect(groupText).toContain("👤 嘉豪");
    expect(groupText).toContain("应付：¥18.00");
    expect(groupText).toContain("整单实付：¥46.00");
  });

  it("builds monthly calendar data and top dishes", () => {
    const cal = buildMonthlyCalendarData(sampleBatches, samplePeople, "2026-12");
    expect(cal.monthTotalSpend).toBe(46);
    expect(cal.monthMySpend).toBe(10);
    const day4 = cal.days.find((d) => d.date === "2026-12-04");
    expect(day4?.totalSpend).toBe(46);
    expect(day4?.mySpend).toBe(10);
    expect(day4?.hasUnpaid).toBe(true);
    expect(cal.topDishes[0]?.dishName).toBe("鲜肉蒸饺");
    expect(cal.topDishes[0]?.count).toBe(3);
  });

  it("migrates legacy v1 payload losslessly to v2 and marks 自己 as self", () => {
    const legacy = {
      updateTime: "2026-12-04T08:48:56.461Z",
      people: [
        { id: "p-1", name: "自己" },
        { id: "p-2", name: "嘉豪" },
      ],
      orders: [
        {
          id: "ord-1",
          date: "2026-10-14",
          weekday: "星期三",
          personId: "p-1",
          personName: "自己",
          dishName: "麦当劳1+1",
          specName: "",
          price: 14,
          remark: "",
          isSettled: false,
          createTime: "2026-10-14T12:00:00Z",
        },
        {
          id: "ord-2",
          date: "2026-10-14",
          weekday: "星期三",
          personId: "p-2",
          personName: "嘉豪",
          dishName: "鸡腿饭",
          specName: "套餐",
          price: 15,
          remark: "",
          isSettled: false,
          createTime: "2026-10-14T12:05:00Z",
        },
      ],
    };

    const v2 = normalizeToPayloadV2(legacy);
    expect(v2).not.toBeNull();
    expect(v2?.schemaVersion).toBe(2);
    expect(v2?.people.find((p) => p.name === "自己")?.isSelf).toBe(true);
    expect(v2?.batches).toHaveLength(1);
    expect(v2?.batches[0]?.items).toHaveLength(2);
    // 自己 automatically settled on migration
    expect(v2?.batches[0]?.items[0]?.isSettled).toBe(true);
    expect(v2?.batches[0]?.items[1]?.isSettled).toBe(false);
    expect(v2?.shops.some((s) => s.id === "shop-modao")).toBe(true);
  });

  it("auto-appends 馍到 and 1991 韩式炸鸡 shops when normalizing existing v2 ledger without them", () => {
    const existingV2 = {
      schemaVersion: 2,
      revision: 2,
      shops: [{ id: "shop-shaxian", name: "沙县小吃", categories: ["特色小吃"], dishes: [] }],
      people: [{ id: "p-1", name: "自己", isSelf: true }],
      batches: [],
    };
    const normalized = normalizeToPayloadV2(existingV2);
    const modao = normalized?.shops.find((s) => s.id === "shop-modao");
    expect(modao?.name).toBe("馍到 · 脆皮肉夹馍");
    expect(modao?.dishes).toHaveLength(16);
    expect(modao?.dishes.find((d) => d.name === "三秦套餐")?.specs).toHaveLength(2);

    const kchicken = normalized?.shops.find((s) => s.id === "shop-1991");
    expect(kchicken?.name).toBe("1991 韩式炸鸡");
    expect(kchicken?.categories).toEqual([
      "招牌炸鸡",
      "汉堡与卷",
      "小吃炸物",
      "组合套餐",
      "饮品与特价",
    ]);
    expect(kchicken?.dishes).toHaveLength(65);
    expect(kchicken?.dishes.find((d) => d.name === "双拼无骨炸鸡")?.specs).toHaveLength(2);
    expect(kchicken?.dishes.find((d) => d.name === "双层牛牛堡")?.specs).toHaveLength(2);
  });

  it("round-trips CSV export and import", () => {
    const csv = buildCSVExportContent(sampleBatches, samplePeople);
    expect(csv.startsWith("\uFEFF")).toBe(true);
    const parsed = parseCSVText(csv);
    expect(parsed).not.toBeNull();
    expect(parsed?.batches).toHaveLength(1);
    expect(parsed?.batches[0]?.items).toHaveLength(4);
    expect(parsed?.people.find((p) => p.name === "自己")?.isSelf).toBe(true);
    expect(parseCSVText("")).toBeNull();
  });

  it("persists order UI mode and adjusts person dish quantity in-place", () => {
    window.localStorage.clear();
    expect(loadOrderUiMode()).toBe("paper");

    setOrderUiMode("platform");
    expect(state.orderUiMode).toBe("platform");
    expect(loadOrderUiMode()).toBe("platform");

    setOrderUiMode("paper");
    expect(loadOrderUiMode()).toBe("paper");

    expect(getDishVisualMeta("风味饮料", "冰峰汽水").tone).toBe("drink");
    expect(getDishVisualMeta("招牌肉夹馍", "经典腊汁肉夹馍").tone).toBe("bun");

    state.batches = [];
    state.activeBatchId = "";
    state.selectedPersonId = state.people[0]?.id ?? "p-1";
    adjustPersonDishDelta("tx-1", 1);
    adjustPersonDishDelta("tx-1", 1);
    expect(state.batches[0]?.items[0]?.quantity).toBe(2);

    adjustPersonDishDelta("tx-1", -1);
    expect(state.batches[0]?.items[0]?.quantity).toBe(1);

    adjustPersonDishDelta("tx-1", -1);
    expect(state.batches[0]?.items).toHaveLength(0);
  });

  it("supports customizable export templates across all 5 copy builders and normalizes legacy payloads", () => {
    const batch = sampleBatches[0] as OrderBatch;
    const base = normalizeToPayloadV2({
      schemaVersion: 2,
      revision: 3,
      shops: [{ id: "shop-shaxian", name: "沙县小吃", categories: ["特色小吃"], dishes: [] }],
      people: samplePeople,
      batches: sampleBatches,
    });
    expect(base?.exportTemplates).toBeDefined();
    const tpls = base?.exportTemplates;
    if (!tpls) throw new Error("expected exportTemplates");

    tpls.merchant.title = "老板你好，{{shopName}} {{mealLabel}}";
    tpls.merchant.showEmoji = false;
    tpls.merchant.showDivider = false;
    tpls.merchant.showRemark = false;
    tpls.merchant.showFooter = true;
    tpls.merchant.footer = "共{{totalQty}}份，谢谢";
    const merchantText = buildMerchantOrderText(batch, tpls);
    expect(merchantText).toContain("老板你好，沙县小吃 午餐");
    expect(merchantText).not.toContain("📅");
    expect(merchantText).not.toContain("----");
    expect(merchantText).not.toContain("加辣");
    expect(merchantText).toContain("共5份，谢谢");

    tpls.groupSplit.showEmoji = false;
    tpls.groupSplit.showSelfTag = false;
    tpls.groupSplit.showFeeBreakdown = false;
    const groupText = buildGroupSplitText(batch, samplePeople, tpls);
    expect(groupText).not.toContain("👤");
    expect(groupText).not.toContain("(垫付)");
    expect(groupText).not.toContain("杂费");
    expect(groupText).toContain("整单实付：¥46.00");

    tpls.personUnpaid.showEmoji = false;
    tpls.personUnpaid.footer = "请{{personName}}转账 ¥{{totalUnpaid}}";
    const unpaid = buildPersonUnpaidBillText(
      sampleBatches,
      samplePeople,
      "嘉豪",
      "2026-12-04",
      tpls,
    );
    expect(unpaid.text).not.toContain("🔔");
    expect(unpaid.text).toContain("请嘉豪转账 ¥18.00");

    tpls.totalUnpaid.showFooter = false;
    const total = buildTotalUnpaidBillText(sampleBatches, samplePeople, "2026-12-04", tpls);
    expect(total.summary).not.toContain("请各位对照明细");

    tpls.personHistory.title = "{{personName}} 账单（{{count}}笔）";
    const history = buildPersonHistoryText(sampleBatches, samplePeople, "自己", tpls);
    expect(history).toContain("自己 账单（1笔）");
  });
});

describe("takeout shop selection", () => {
  it("keeps the original bill intact and opens a separate bill on the first dish from another shop", () => {
    const saved = { ...state };
    vi.useFakeTimers();
    try {
      state.batches = [];
      state.shops = [
        { id: "cotton", name: "棉小城", categories: [], dishes: [] },
        {
          id: "beef",
          name: "牛肉店",
          categories: ["主食"],
          dishes: [
            { id: "guo", name: "炒粿", category: "主食", specs: [{ name: "标配", price: 12 }] },
          ],
        },
      ];
      const cotton = createNewBatch("2026-12-04", "午餐", "cotton");
      addDishLineToActiveBatch({ dishName: "米饭", specName: "", unitPrice: 2 });
      cotton.deliveryFee = 3;
      const before = structuredClone(cotton);
      selectOrderShop("beef");
      expect(getActiveBatch()).toBeNull();
      expect(state.batches).toHaveLength(1);
      adjustPersonDishDelta("guo", 1);
      selectOrderShop("beef");
      adjustPersonDishDelta("guo", 1);
      expect(state.batches).toHaveLength(2);
      expect(cotton).toEqual(before);
      const beef = getActiveBatch();
      expect(beef).toMatchObject({
        shopId: "beef",
        shopName: "牛肉店",
        deliveryFee: 0,
        items: [{ dishName: "炒粿", quantity: 2 }],
      });
      if (!beef) throw new Error("missing beef order");
      expect(buildMerchantOrderText(beef)).toContain("牛肉店");
      expect(buildMerchantOrderText(cotton)).not.toContain("炒粿");
      selectOrderDate(cotton.date, cotton.id);
      expect(state.activeShopId).toBe("cotton");
      expect(getActiveBatch()).toBe(cotton);
      selectOrderDate("2026-12-05");
      expect(getActiveBatch()).toBeNull();
    } finally {
      vi.useRealTimers();
      Object.assign(state, saved);
    }
  });

  it("reuses an empty bill but never moves fees to a different shop", () => {
    const saved = { ...state };
    try {
      state.batches = [];
      const [first, second] = state.shops;
      if (!first || !second) throw new Error("missing default shops");
      const empty = createNewBatch(state.selectedDate, "晚餐", first.id);
      expect(selectOrderShop(second.id)).toBe(true);
      expect(getActiveBatch()).toMatchObject({
        id: empty.id,
        shopName: second.name,
        shopId: second.id,
      });
      empty.packagingFee = 2;
      selectOrderShop(first.id);
      expect(getActiveBatch()).toBeNull();
      expect(empty.shopId).toBe(second.id);
    } finally {
      Object.assign(state, saved);
    }
  });
});

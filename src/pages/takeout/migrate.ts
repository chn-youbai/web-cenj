import { normalizeExportTemplates } from "./export-templates";
import {
  DEFAULT_1991_SHOP_ID,
  DEFAULT_MODAO_SHOP_ID,
  DEFAULT_PEOPLE,
  DEFAULT_SHAXIAN_SHOP_ID,
  cloneDishes,
  createDefault1991Shop,
  createDefaultModaoShop,
  createDefaultShaxianShop,
  createDefaultShops,
  getTodayDateString,
  getWeekdayString,
  mergeMissingGaijiaoFan,
} from "./menu-data";
import type {
  DishItem,
  LegacyOrderItem,
  LegacyTakeoutBackupData,
  OrderBatch,
  OrderLineItem,
  PersonItem,
  TakeoutLedgerPayloadV2,
  TakeoutShop,
} from "./types";

function safeNum(v: unknown, fallback = 0): number {
  const n = Number.parseFloat(String(v ?? fallback));
  return Number.isFinite(n) ? n : fallback;
}

export function isSelfPerson(
  personId: string | undefined,
  personName: string | undefined,
  people: readonly PersonItem[],
): boolean {
  const byId = personId ? people.find((p) => p.id === personId) : undefined;
  if (byId) return Boolean(byId.isSelf);
  const byName = personName ? people.find((p) => p.name === personName) : undefined;
  if (byName) return Boolean(byName.isSelf);
  return personName === "自己" || personId === "p-1";
}

export function normalizePeople(rawPeople: unknown): PersonItem[] {
  if (!Array.isArray(rawPeople) || rawPeople.length === 0) {
    return DEFAULT_PEOPLE.map((p) => ({ ...p }));
  }

  const seenIds = new Set<string>();
  const list: PersonItem[] = [];

  for (let i = 0; i < rawPeople.length; i += 1) {
    const raw = rawPeople[i] as Partial<PersonItem> | null | undefined;
    if (!raw || typeof raw !== "object") continue;
    const name = String(raw.name ?? "").trim();
    if (!name) continue;
    let id = String(raw.id ?? "").trim() || `p-${Date.now()}-${i}`;
    while (seenIds.has(id)) {
      id = `${id}-${i}`;
    }
    seenIds.add(id);
    list.push({
      id,
      name,
      isSelf: typeof raw.isSelf === "boolean" ? raw.isSelf : undefined,
    });
  }

  if (list.length === 0) {
    return DEFAULT_PEOPLE.map((p) => ({ ...p }));
  }

  // Ensure at least one self person if "自己" or "p-1" exists
  const hasExplicitSelf = list.some((p) => p.isSelf === true);
  if (!hasExplicitSelf) {
    const selfCandidate = list.find((p) => p.name === "自己" || p.id === "p-1");
    if (selfCandidate) {
      selfCandidate.isSelf = true;
    }
  }

  return list;
}

function normalizeDishes(rawDishes: unknown): DishItem[] {
  if (!Array.isArray(rawDishes)) return [];
  const out: DishItem[] = [];
  for (let i = 0; i < rawDishes.length; i += 1) {
    const d = rawDishes[i] as Partial<DishItem> | null | undefined;
    if (!d || typeof d !== "object") continue;
    const name = String(d.name ?? "").trim();
    if (!name) continue;
    const category = String(d.category ?? "其它菜品").trim() || "其它菜品";
    const specs = Array.isArray(d.specs)
      ? d.specs
          .map((s) => ({
            name: String((s as { name?: unknown })?.name ?? "标配").trim() || "标配",
            price: Math.max(0, safeNum((s as { price?: unknown })?.price, 0)),
          }))
          .filter((s) => Number.isFinite(s.price))
      : [];
    out.push({
      id: String(d.id ?? "").trim() || `dish-${Date.now()}-${i}`,
      name,
      category,
      specs: specs.length > 0 ? specs : [{ name: "标配", price: 0 }],
      pinned: Boolean(d.pinned),
    });
  }
  return out;
}

export function normalizeShops(rawShops: unknown): TakeoutShop[] {
  if (!Array.isArray(rawShops) || rawShops.length === 0) {
    return createDefaultShops();
  }
  const shops: TakeoutShop[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < rawShops.length; i += 1) {
    const s = rawShops[i] as Partial<TakeoutShop> | null | undefined;
    if (!s || typeof s !== "object") continue;
    const name = String(s.name ?? "").trim();
    if (!name) continue;
    let id = String(s.id ?? "").trim() || `shop-${Date.now()}-${i}`;
    while (seen.has(id)) id = `${id}-${i}`;
    seen.add(id);

    let dishes = normalizeDishes(s.dishes);
    if (id === DEFAULT_SHAXIAN_SHOP_ID) {
      dishes = mergeMissingGaijiaoFan(dishes);
    }
    const catSet = new Set<string>(
      Array.isArray(s.categories)
        ? s.categories.map((c) => String(c).trim()).filter((c) => c && c !== "全部")
        : [],
    );
    for (const d of dishes) {
      if (d.category && d.category !== "全部") catSet.add(d.category);
    }

    shops.push({
      id,
      name,
      note: typeof s.note === "string" ? s.note : "",
      categories: Array.from(catSet),
      dishes,
    });
  }

  if (shops.length === 0) return createDefaultShops();
  if (!shops.some((s) => s.id === DEFAULT_MODAO_SHOP_ID || s.name.includes("馍到"))) {
    shops.push(createDefaultModaoShop());
  }
  if (!shops.some((s) => s.id === DEFAULT_1991_SHOP_ID || s.name.includes("1991"))) {
    shops.push(createDefault1991Shop());
  }
  return shops;
}

export function normalizeBatches(rawBatches: unknown, people: readonly PersonItem[]): OrderBatch[] {
  if (!Array.isArray(rawBatches)) return [];
  const out: OrderBatch[] = [];
  for (let i = 0; i < rawBatches.length; i += 1) {
    const b = rawBatches[i] as Partial<OrderBatch> | null | undefined;
    if (!b || typeof b !== "object") continue;
    const date = String(b.date ?? "").trim() || getTodayDateString();
    const weekday = String(b.weekday ?? "").trim() || getWeekdayString(date);
    const items: OrderLineItem[] = [];
    if (Array.isArray(b.items)) {
      for (let j = 0; j < b.items.length; j += 1) {
        const it = b.items[j] as Partial<OrderLineItem> | null | undefined;
        if (!it || typeof it !== "object") continue;
        const dishName = String(it.dishName ?? "").trim();
        if (!dishName) continue;
        const personId = String(it.personId ?? "").trim() || "p-unknown";
        const personName = String(it.personName ?? "").trim() || "未知";
        const selfFlag = isSelfPerson(personId, personName, people);
        const id = String(it.id ?? "").trim() || `item-${Date.now()}-${i}-${j}`;
        const sharedWith: NonNullable<OrderLineItem["sharedWith"]> = [];
        const names = new Set([personName]);
        const ids = new Set([personId]);
        if (Array.isArray(it.sharedWith)) {
          for (const share of it.sharedWith) {
            const name = String(share?.personName ?? "").trim();
            const pid = String(share?.personId ?? "").trim();
            if (!name || !pid || names.has(name) || ids.has(pid)) continue;
            names.add(name);
            ids.add(pid);
            sharedWith.push({
              id: `${id}:share:${pid}`,
              personId: pid,
              personName: name,
              isSettled: isSelfPerson(pid, name, people) || Boolean(share.isSettled),
            });
          }
        }
        items.push({
          id,
          ...(sharedWith.length ? { sharedWith } : {}),
          personId,
          personName,
          dishId: typeof it.dishId === "string" ? it.dishId : undefined,
          dishName,
          specName: String(it.specName ?? "").trim(),
          unitPrice: Math.max(0, safeNum(it.unitPrice, 0)),
          quantity: Math.max(1, Math.round(safeNum(it.quantity, 1))),
          remark: String(it.remark ?? "").trim(),
          isSettled: selfFlag ? true : Boolean(it.isSettled),
          createdAt: String(it.createdAt ?? b.createdAt ?? new Date().toISOString()),
        });
      }
    }
    const nowIso = new Date().toISOString();
    out.push({
      id: String(b.id ?? "").trim() || `batch-${date}-${i}`,
      date,
      weekday,
      mealLabel: String(b.mealLabel ?? "").trim() || "正餐",
      shopId: String(b.shopId ?? "").trim() || DEFAULT_SHAXIAN_SHOP_ID,
      shopName: String(b.shopName ?? "").trim() || "沙县小吃",
      packagingFee: Math.max(0, safeNum(b.packagingFee, 0)),
      deliveryFee: Math.max(0, safeNum(b.deliveryFee, 0)),
      discountAmount: Math.max(0, safeNum(b.discountAmount, 0)),
      note: typeof b.note === "string" ? b.note : "",
      createdAt: String(b.createdAt ?? nowIso),
      updatedAt: String(b.updatedAt ?? b.createdAt ?? nowIso),
      items,
    });
  }
  return out;
}

export function migrateLegacyOrdersToBatches(
  legacyOrders: readonly LegacyOrderItem[],
  people: readonly PersonItem[],
): OrderBatch[] {
  const byDate = new Map<string, LegacyOrderItem[]>();
  for (const ord of legacyOrders) {
    if (!ord || typeof ord !== "object") continue;
    const date = String(ord.date ?? "").trim() || getTodayDateString();
    const list = byDate.get(date) ?? [];
    list.push(ord);
    byDate.set(date, list);
  }

  const batches: OrderBatch[] = [];
  const sortedDates = Array.from(byDate.keys()).sort((a, b) => b.localeCompare(a));

  for (const date of sortedDates) {
    const rows = byDate.get(date) ?? [];
    const weekday = rows[0]?.weekday || getWeekdayString(date);
    const createdAt = rows[0]?.createTime || `${date}T12:00:00.000Z`;
    const items: OrderLineItem[] = rows.map((ord, idx) => {
      const personId = String(ord.personId ?? "").trim() || "p-unknown";
      const personName = String(ord.personName ?? "").trim() || "未知";
      const selfFlag = isSelfPerson(personId, personName, people);
      return {
        id: String(ord.id ?? "").trim() || `ord-${date}-${idx}`,
        personId,
        personName,
        dishId: ord.dishId,
        dishName: String(ord.dishName ?? "未知菜品").trim() || "未知菜品",
        specName: String(ord.specName ?? "").trim(),
        unitPrice: Math.max(0, safeNum(ord.price, 0)),
        quantity: 1,
        remark: String(ord.remark ?? "").trim(),
        isSettled: selfFlag ? true : Boolean(ord.isSettled),
        createdAt: ord.createTime || createdAt,
      };
    });

    batches.push({
      id: `batch-legacy-${date}`,
      date,
      weekday,
      mealLabel: "历史账单",
      shopId: DEFAULT_SHAXIAN_SHOP_ID,
      shopName: "沙县小吃",
      packagingFee: 0,
      deliveryFee: 0,
      discountAmount: 0,
      note: "",
      createdAt,
      updatedAt: createdAt,
      items,
    });
  }

  return batches;
}

export function normalizeToPayloadV2(raw: unknown): TakeoutLedgerPayloadV2 | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;

  if (obj.status === "empty" || obj.status === "local_only") {
    return null;
  }

  const revision = Math.max(0, Math.round(safeNum(obj.revision, 0)));
  const updateTime =
    typeof obj.updateTime === "string" && obj.updateTime
      ? obj.updateTime
      : new Date().toISOString();

  // Already v2
  if (obj.schemaVersion === 2 || Array.isArray(obj.batches)) {
    const people = normalizePeople(obj.people);
    const shops = normalizeShops(obj.shops);
    const batches = normalizeBatches(obj.batches, people);
    return {
      schemaVersion: 2,
      revision,
      updateTime,
      shops,
      people,
      batches,
      exportTemplates: normalizeExportTemplates(obj.exportTemplates),
    };
  }

  // Legacy v1 ({ menu, people, orders })
  const legacy = obj as LegacyTakeoutBackupData;
  const hasAnyLegacyField =
    Array.isArray(legacy.orders) || Array.isArray(legacy.people) || Array.isArray(legacy.menu);
  if (!hasAnyLegacyField) return null;

  const people = normalizePeople(legacy.people);
  const legacyMenu = Array.isArray(legacy.menu) ? normalizeDishes(legacy.menu) : undefined;
  const shops = createDefaultShops(legacyMenu ? cloneDishes(legacyMenu) : undefined);
  const batches = migrateLegacyOrdersToBatches(
    Array.isArray(legacy.orders) ? legacy.orders : [],
    people,
  );

  return {
    schemaVersion: 2,
    revision,
    updateTime,
    shops,
    people,
    batches,
    exportTemplates: normalizeExportTemplates(undefined),
  };
}

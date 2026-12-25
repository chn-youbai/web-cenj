import { getStorageItem, setStorageItem } from "@/core/storage";
import { createDefaultExportTemplates, normalizeExportTemplates } from "./export-templates";
import {
  DEFAULT_PEOPLE,
  DEFAULT_SHAXIAN_SHOP_ID,
  createDefaultShops,
  getCurrentYearMonth,
  getTodayDateString,
  getWeekdayString,
  inferMealLabel,
} from "./menu-data";
import { normalizeToPayloadV2 } from "./migrate";
import type {
  DishItem,
  OrderBatch,
  OrderUiMode,
  PersonItem,
  TakeoutLedgerPayloadV2,
  TakeoutShop,
  TakeoutState,
} from "./types";

const STORAGE_KEY_V2 = "tk_ledger_v2";
const STORAGE_KEY_DIRTY = "tk_ledger_dirty_v2";
export const STORAGE_KEY_UI_MODE = "tk_order_ui_mode_v1";

const todayStr = getTodayDateString();

export const state: TakeoutState = {
  shops: createDefaultShops(),
  people: DEFAULT_PEOPLE.map((p) => ({ ...p })),
  batches: [],
  exportTemplates: createDefaultExportTemplates(),
  revision: 0,
  dirty: false,
  lastSyncedAt: "",

  mainTab: "order",
  historyMode: "person",
  orderUiMode: "paper",
  platformActiveCat: "",
  mobileCartOpen: false,
  onlyUnpaid: false,
  selectedDate: todayStr,
  activeBatchId: "",
  selectedPersonId: DEFAULT_PEOPLE[0]?.id ?? "",
  activeShopId: DEFAULT_SHAXIAN_SHOP_ID,
  activeCategory: "全部",
  searchQuery: "",

  calendarMonth: getCurrentYearMonth(),
  calendarSelectedDate: "",

  manageShopId: DEFAULT_SHAXIAN_SHOP_ID,
  manageCategory: "全部",
  manageSearch: "",

  currentModalDish: null,
  selectedSpecIndex: 0,
  editingBatchId: null,
  editingLineItemId: null,
  editingDishId: null,
  editingShopId: null,
  editingPersonId: null,
  settleRangePersonName: null,
  editingExportTemplateKey: "merchant",
};

export function loadOrderUiMode(): OrderUiMode {
  return getStorageItem(STORAGE_KEY_UI_MODE) === "platform" ? "platform" : "paper";
}

export function setOrderUiMode(mode: OrderUiMode): void {
  state.orderUiMode = mode;
  state.mobileCartOpen = false;
  setStorageItem(STORAGE_KEY_UI_MODE, mode);
}

export function exportPayloadV2(): TakeoutLedgerPayloadV2 {
  return {
    schemaVersion: 2,
    revision: state.revision,
    updateTime: new Date().toISOString(),
    shops: state.shops,
    people: state.people,
    batches: state.batches,
    exportTemplates: state.exportTemplates,
  };
}

export function getActiveShop(): TakeoutShop {
  const found = state.shops.find((s) => s.id === state.activeShopId);
  if (found) return found;
  const first = state.shops[0];
  if (first) {
    state.activeShopId = first.id;
    return first;
  }
  const fallback = createDefaultShops();
  state.shops = fallback;
  state.activeShopId = fallback[0]?.id ?? DEFAULT_SHAXIAN_SHOP_ID;
  return fallback[0] as TakeoutShop;
}

export function getManageShop(): TakeoutShop {
  const found = state.shops.find((s) => s.id === state.manageShopId);
  if (found) return found;
  const first = state.shops[0];
  if (first) {
    state.manageShopId = first.id;
    return first;
  }
  return getActiveShop();
}

export function getBatchesForDate(dateStr: string): OrderBatch[] {
  return state.batches
    .filter((b) => b.date === dateStr)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function getActiveBatch(): OrderBatch | null {
  // 切店后的待点餐状态必须保留，不能在渲染或加菜时回退至其他店铺的单。
  return (
    state.batches.find((b) => b.id === state.activeBatchId && b.date === state.selectedDate) ?? null
  );
}

export function selectOrderDate(date: string, batchId?: string): void {
  state.selectedDate = date;
  const batches = getBatchesForDate(date);
  const batch = batches.find((b) => b.id === batchId) ?? batches.at(-1);
  state.activeBatchId = batch?.id ?? "";
  if (batch && state.shops.some((s) => s.id === batch.shopId)) {
    state.activeShopId = batch.shopId;
  }
}

// 返回是否修改了需要持久化的空单。只浏览菜单时不创建拼单。
export function selectOrderShop(shopId: string): boolean {
  const shop = state.shops.find((s) => s.id === shopId);
  if (!shop) return false;
  state.activeShopId = shop.id;
  state.activeCategory = "全部";
  state.platformActiveCat = "";
  const batch = getActiveBatch();
  if (!batch || batch.shopId === shop.id) return false;
  if (
    batch.items.length > 0 ||
    batch.packagingFee ||
    batch.deliveryFee ||
    batch.discountAmount ||
    batch.note
  ) {
    state.activeBatchId = "";
    return false;
  }
  batch.shopId = shop.id;
  batch.shopName = shop.name;
  batch.updatedAt = new Date().toISOString();
  return true;
}

export function createNewBatch(
  dateStr: string = state.selectedDate,
  mealLabel?: string,
  shopId?: string,
): OrderBatch {
  const shop = state.shops.find((s) => s.id === (shopId || state.activeShopId)) ?? getActiveShop();
  const existingForDate = getBatchesForDate(dateStr);
  const baseLabel = mealLabel?.trim() || inferMealLabel();
  const duplicateCount = existingForDate.filter((b) => b.mealLabel.startsWith(baseLabel)).length;
  const finalLabel = duplicateCount > 0 ? `${baseLabel} #${duplicateCount + 1}` : baseLabel;
  const nowIso = new Date().toISOString();

  const batch: OrderBatch = {
    id: `batch-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    date: dateStr,
    weekday: getWeekdayString(dateStr),
    mealLabel: finalLabel,
    shopId: shop.id,
    shopName: shop.name,
    packagingFee: 0,
    deliveryFee: 0,
    discountAmount: 0,
    note: "",
    createdAt: nowIso,
    updatedAt: nowIso,
    items: [],
  };

  state.batches.unshift(batch);
  state.selectedDate = dateStr;
  state.activeBatchId = batch.id;
  state.activeShopId = shop.id;
  return batch;
}

export function ensureActiveBatch(): OrderBatch {
  const existing = getActiveBatch();
  if (existing && existing.shopId === getActiveShop().id) return existing;
  return createNewBatch(state.selectedDate);
}

export function ensureSelectionsValid(): void {
  if (state.people.length === 0) {
    state.people = DEFAULT_PEOPLE.map((p) => ({ ...p }));
  }
  if (!state.people.some((p) => p.id === state.selectedPersonId)) {
    state.selectedPersonId = state.people[0]?.id ?? "";
  }
  if (state.shops.length === 0) {
    state.shops = createDefaultShops();
  }
  if (!state.shops.some((s) => s.id === state.activeShopId)) {
    state.activeShopId = state.shops[0]?.id ?? DEFAULT_SHAXIAN_SHOP_ID;
  }
  if (!state.shops.some((s) => s.id === state.manageShopId)) {
    state.manageShopId = state.shops[0]?.id ?? DEFAULT_SHAXIAN_SHOP_ID;
  }
  selectOrderDate(state.selectedDate, state.activeBatchId);
}

export function applyPayloadV2(payload: TakeoutLedgerPayloadV2, markDirty = false): void {
  state.shops = payload.shops;
  state.people = payload.people;
  state.batches = payload.batches;
  state.exportTemplates = normalizeExportTemplates(payload.exportTemplates);
  state.revision = payload.revision;
  state.lastSyncedAt = payload.updateTime;
  state.dirty = markDirty;
  ensureSelectionsValid();
  saveLocalData();
}

export function loadData(): void {
  state.orderUiMode = loadOrderUiMode();
  try {
    const rawV2 = getStorageItem(STORAGE_KEY_V2);
    if (rawV2) {
      const parsed = normalizeToPayloadV2(JSON.parse(rawV2));
      if (parsed) {
        state.shops = parsed.shops;
        state.people = parsed.people;
        state.batches = parsed.batches;
        state.exportTemplates = normalizeExportTemplates(parsed.exportTemplates);
        state.revision = parsed.revision;
        state.lastSyncedAt = parsed.updateTime;
        state.dirty = getStorageItem(STORAGE_KEY_DIRTY) === "1";
        ensureSelectionsValid();
        return;
      }
    }

    // Attempt lossless migration from legacy v1 localStorage keys
    const legacyMenuRaw = getStorageItem("sx_menu");
    const legacyPeopleRaw = getStorageItem("sx_people");
    const legacyOrdersRaw = getStorageItem("sx_orders");

    if (legacyMenuRaw || legacyPeopleRaw || legacyOrdersRaw) {
      const migrated = normalizeToPayloadV2({
        menu: legacyMenuRaw ? (JSON.parse(legacyMenuRaw) as DishItem[]) : undefined,
        people: legacyPeopleRaw ? (JSON.parse(legacyPeopleRaw) as PersonItem[]) : undefined,
        orders: legacyOrdersRaw ? JSON.parse(legacyOrdersRaw) : [],
      });
      if (migrated) {
        state.shops = migrated.shops;
        state.people = migrated.people;
        state.batches = migrated.batches;
        state.exportTemplates = normalizeExportTemplates(migrated.exportTemplates);
        state.revision = 0;
        state.dirty = migrated.batches.length > 0;
        ensureSelectionsValid();
        saveLocalData();
        return;
      }
    }
  } catch (err) {
    console.error("加载本地外卖账本失败", err);
  }

  state.shops = createDefaultShops();
  state.people = DEFAULT_PEOPLE.map((p) => ({ ...p }));
  state.batches = [];
  state.exportTemplates = createDefaultExportTemplates();
  state.revision = 0;
  state.dirty = false;
  ensureSelectionsValid();
}

export function saveLocalData(): void {
  setStorageItem(STORAGE_KEY_V2, JSON.stringify(exportPayloadV2()));
  setStorageItem(STORAGE_KEY_DIRTY, state.dirty ? "1" : "0");
}

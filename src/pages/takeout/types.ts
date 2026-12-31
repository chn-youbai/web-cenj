import type { ExportTemplateKey, ExportTemplateSettings } from "./export-templates";

export interface DishSpec {
  name: string;
  price: number;
}

export interface DishItem {
  id: string;
  name: string;
  category: string;
  specs: DishSpec[];
  pinned?: boolean;
}

export interface TakeoutShop {
  id: string;
  name: string;
  note?: string;
  categories: string[];
  dishes: DishItem[];
}

export interface PersonItem {
  id: string;
  name: string;
  /** true 表示「自己」（固定垫付人）：参与分摊与个人消费统计，不计入他人待收欠款与催收文案 */
  isSelf?: boolean;
}

export interface DishParticipant {
  id: string;
  personId: string;
  personName: string;
  isSettled: boolean;
}

export interface OrderLineItem extends DishParticipant {
  /** 额外拼菜人，主订餐人保留在原字段中 */
  sharedWith?: DishParticipant[];
  dishId?: string;
  dishName: string;
  specName: string;
  unitPrice: number;
  quantity: number;
  remark: string;
  createdAt: string;
}

export interface OrderBatch {
  id: string;
  date: string;
  weekday: string;
  mealLabel: string;
  shopId: string;
  shopName: string;
  packagingFee: number;
  deliveryFee: number;
  discountAmount: number;
  note?: string;
  createdAt: string;
  updatedAt: string;
  items: OrderLineItem[];
}

export interface TakeoutLedgerPayloadV2 {
  schemaVersion: 2;
  revision: number;
  updateTime: string;
  shops: TakeoutShop[];
  people: PersonItem[];
  batches: OrderBatch[];
  exportTemplates?: ExportTemplateSettings;
}

/** v1 历史单条订单结构（用于兼容迁移与旧备份导入） */
export interface LegacyOrderItem {
  id: string;
  date: string;
  weekday?: string;
  personId: string;
  personName: string;
  dishId?: string;
  dishName: string;
  specName?: string;
  price: number;
  remark?: string;
  isSettled?: boolean;
  createTime?: string;
}

export interface LegacyTakeoutBackupData {
  version?: string;
  exportDate?: string;
  updateTime?: string;
  revision?: number;
  menu?: DishItem[];
  people?: PersonItem[];
  orders?: LegacyOrderItem[];
}

export type MainTab = "order" | "history" | "manage";
export type HistoryMode = "person" | "batch" | "calendar";
export type OrderUiMode = "paper" | "platform";

export interface TakeoutState {
  shops: TakeoutShop[];
  people: PersonItem[];
  batches: OrderBatch[];
  exportTemplates: ExportTemplateSettings;
  revision: number;
  dirty: boolean;
  lastSyncedAt: string;

  mainTab: MainTab;
  historyMode: HistoryMode;
  orderUiMode: OrderUiMode;
  platformActiveCat: string;
  mobileCartOpen: boolean;
  onlyUnpaid: boolean;
  selectedDate: string;
  activeBatchId: string;
  selectedPersonId: string;
  activeShopId: string;
  activeCategory: string;
  searchQuery: string;

  calendarMonth: string; // YYYY-MM
  calendarSelectedDate: string;

  manageShopId: string;
  manageCategory: string;
  manageSearch: string;

  // Modal working contexts
  currentModalDish: DishItem | null;
  selectedSpecIndex: number;
  editingBatchId: string | null;
  editingLineItemId: string | null;
  editingDishId: string | null;
  editingShopId: string | null;
  editingPersonId: string | null;
  settleRangePersonName: string | null;
  editingExportTemplateKey: ExportTemplateKey;
}

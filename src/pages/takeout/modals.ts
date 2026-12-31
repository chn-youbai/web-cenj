import { escapeHtml } from "@/core/dom";
import { saveData } from "./cloud-sync";
import {
  DEFAULT_PEOPLE,
  DEFAULT_SHAXIAN_SHOP_ID,
  createDefaultShaxianShop,
  createDefaultShops,
  getTodayDateString,
  getWeekdayString,
  inferMealLabel,
} from "./menu-data";
import { isSelfPerson, normalizeToPayloadV2 } from "./migrate";
import { renderAllViews, renderManage } from "./render";
import {
  buildCSVExportContent,
  calculatePersonLedgers,
  computeBatchSplit,
  dishParticipants,
  formatYuan,
  fromCents,
  parseCSVText,
  splitDishCents,
  toNumericPrice,
} from "./settlement";
import {
  applyPayloadV2,
  createNewBatch,
  ensureActiveBatch,
  ensureSelectionsValid,
  exportPayloadV2,
  getActiveBatch,
  getActiveShop,
  getManageShop,
  selectOrderShop,
  state,
} from "./store";
import type { DishItem, DishSpec, OrderLineItem, TakeoutShop } from "./types";

let pendingConfirmAction: (() => void) | null = null;
let toastTimer: number | null = null;

export function showTakeoutToast(msg: string): void {
  const el = document.getElementById("toast-el");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), 2300);
}

export function openModal(id: string): void {
  const el = document.getElementById(id);
  if (el) el.hidden = false;
}

export function closeModal(id: string): void {
  const el = document.getElementById(id);
  if (el) el.hidden = true;
}

export function closeAllModals(): void {
  for (const el of document.querySelectorAll<HTMLElement>(".tk-modal-backdrop")) {
    el.hidden = true;
  }
}

export async function copyWithFeedback(text: string, successMsg: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    showTakeoutToast(successMsg);
    return true;
  } catch {
    showTakeoutToast("复制失败，请手动长按复制");
    return false;
  }
}

export function openConfirmModal(title: string, desc: string, onConfirm: () => void): void {
  const titleEl = document.getElementById("confirm-modal-title");
  const descEl = document.getElementById("confirm-modal-desc");
  if (titleEl) titleEl.textContent = title;
  if (descEl) descEl.textContent = desc;
  pendingConfirmAction = onConfirm;
  openModal("confirm-modal");
}

export function executeConfirmAction(): void {
  const fn = pendingConfirmAction;
  pendingConfirmAction = null;
  closeModal("confirm-modal");
  if (fn) fn();
}

/** 单规格菜品一键秒加，或由弹窗确认后加入本单 */
export function addDishLineToActiveBatch(params: {
  dishId?: string;
  dishName: string;
  specName: string;
  unitPrice: number;
  quantity?: number;
  remark?: string;
}): void {
  const person = state.people.find((p) => p.id === state.selectedPersonId) ?? state.people[0];
  if (!person) {
    showTakeoutToast("请先添加订餐人");
    return;
  }
  const batch = ensureActiveBatch();
  const qty = Math.max(1, Math.round(params.quantity ?? 1));
  const unitPrice = Math.max(0, toNumericPrice(params.unitPrice));
  const remark = (params.remark ?? "").trim();
  const specName = (params.specName ?? "").trim();
  const selfFlag = Boolean(person.isSelf);

  // Merge with identical existing line in same batch if same person, dish, spec, price, remark
  const existing = batch.items.find(
    (it) =>
      !it.sharedWith?.length &&
      it.personName === person.name &&
      it.dishName === params.dishName &&
      it.specName === specName &&
      Math.abs(it.unitPrice - unitPrice) < 0.001 &&
      it.remark === remark,
  );

  if (existing) {
    existing.quantity += qty;
  } else {
    const newItem: OrderLineItem = {
      id: `item-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      personId: person.id,
      personName: person.name,
      dishId: params.dishId,
      dishName: params.dishName,
      specName,
      unitPrice,
      quantity: qty,
      remark,
      isSettled: selfFlag,
      createdAt: new Date().toISOString(),
    };
    batch.items.push(newItem);
  }

  batch.updatedAt = new Date().toISOString();
  saveData();
  renderAllViews();
  showTakeoutToast(`已为 ${person.name} 加入「${params.dishName}」×${qty}`);
}

/** 平台点餐模式下原地 + / - 增减当前选中人员的标准份数 */
export function adjustPersonDishDelta(dishId: string, delta: number): void {
  const shop = getActiveShop();
  const dish = shop.dishes.find((d) => d.id === dishId);
  if (!dish) return;
  const spec = dish.specs[0];
  if (!spec) return;

  if (delta > 0) {
    addDishLineToActiveBatch({
      dishId: dish.id,
      dishName: dish.name,
      specName: spec.name === "标配" ? "" : spec.name,
      unitPrice: spec.price,
      quantity: delta,
      remark: "",
    });
    return;
  }

  const batch = getActiveBatch();
  const person = state.people.find((p) => p.id === state.selectedPersonId) ?? state.people[0];
  if (!batch || batch.shopId !== shop.id || !person) return;

  let targetIdx = -1;
  for (let i = batch.items.length - 1; i >= 0; i -= 1) {
    const it = batch.items[i];
    if (
      it &&
      !it.sharedWith?.length &&
      it.personName === person.name &&
      (it.dishId === dish.id || it.dishName === dish.name)
    ) {
      targetIdx = i;
      break;
    }
  }
  const target = targetIdx >= 0 ? batch.items[targetIdx] : undefined;
  if (!target) return;

  const nextQty = target.quantity + delta;
  if (nextQty <= 0) {
    batch.items.splice(targetIdx, 1);
  } else {
    target.quantity = nextQty;
  }
  batch.updatedAt = new Date().toISOString();
  saveData();
  renderAllViews();
}

export function openSpecModal(dishId: string): void {
  const shop = getActiveShop();
  const dish = shop.dishes.find((d) => d.id === dishId);
  if (!dish) return;
  const person = state.people.find((p) => p.id === state.selectedPersonId);

  state.currentModalDish = dish;
  state.selectedSpecIndex = 0;

  const titleEl = document.getElementById("modal-dish-name");
  const targetEl = document.getElementById("modal-target-person");
  const remarkEl = document.getElementById("modal-dish-remark") as HTMLInputElement | null;
  const qtyEl = document.getElementById("modal-dish-qty") as HTMLInputElement | null;

  if (titleEl) titleEl.textContent = dish.name;
  if (targetEl) targetEl.textContent = `订餐人：${person?.name ?? "自己"}`;
  if (remarkEl) remarkEl.value = "";
  if (qtyEl) qtyEl.value = "1";

  renderSpecOptions();
  openModal("spec-modal");
}

export function renderSpecOptions(): void {
  const dish = state.currentModalDish;
  const container = document.getElementById("modal-specs-container");
  const priceInput = document.getElementById("modal-custom-price") as HTMLInputElement | null;
  if (!dish || !container) return;

  container.innerHTML = dish.specs
    .map(
      (s, idx) => `
      <button type="button" class="tk-spec-opt ${idx === state.selectedSpecIndex ? "active" : ""}" data-spec-index="${idx}">
        <span>${escapeHtml(s.name)}</span>
        <span style="font-family:var(--font-mono); font-size:12px;">¥${s.price}</span>
      </button>
    `,
    )
    .join("");

  const activeSpec = dish.specs[state.selectedSpecIndex];
  if (priceInput && activeSpec) {
    priceInput.value = String(activeSpec.price);
  }
}

export function selectSpecIndex(idx: number): void {
  state.selectedSpecIndex = idx;
  renderSpecOptions();
}

export function confirmAddDishFromSpecModal(): void {
  const dish = state.currentModalDish;
  if (!dish) return;
  if (!getActiveShop().dishes.includes(dish)) {
    closeModal("spec-modal");
    showTakeoutToast("店铺或菜单已更新，请重新选菜");
    return;
  }
  const spec = dish.specs[state.selectedSpecIndex] ?? dish.specs[0];
  const priceInput = document.getElementById("modal-custom-price") as HTMLInputElement | null;
  const qtyInput = document.getElementById("modal-dish-qty") as HTMLInputElement | null;
  const remarkInput = document.getElementById("modal-dish-remark") as HTMLInputElement | null;

  const unitPrice = Math.max(0, toNumericPrice(priceInput?.value ?? spec?.price ?? 0));
  const quantity = Math.max(1, Math.round(toNumericPrice(qtyInput?.value ?? 1) || 1));

  addDishLineToActiveBatch({
    dishId: dish.id,
    dishName: dish.name,
    specName: spec?.name ?? "",
    unitPrice,
    quantity,
    remark: remarkInput?.value ?? "",
  });
  closeModal("spec-modal");
}

export function openEditItemModal(itemId: string): void {
  const batch = getActiveBatch();
  if (!batch) return;
  const item = batch.items.find((it) => it.id === itemId);
  if (!item) return;

  state.editingBatchId = batch.id;
  state.editingLineItemId = item.id;

  const personSel = document.getElementById("edit-item-person") as HTMLSelectElement | null;
  const dishInput = document.getElementById("edit-item-dish") as HTMLInputElement | null;
  const specInput = document.getElementById("edit-item-spec") as HTMLInputElement | null;
  const priceInput = document.getElementById("edit-item-price") as HTMLInputElement | null;
  const qtyInput = document.getElementById("edit-item-qty") as HTMLInputElement | null;
  const remarkInput = document.getElementById("edit-item-remark") as HTMLInputElement | null;

  const choices = document.getElementById("edit-share-people");
  const preview = document.getElementById("edit-share-preview");
  if (!personSel || !choices || !preview) return;
  // 保留已从常用人员中删除的历史参与人。
  const people = [...state.people];
  for (const p of dishParticipants(item)) {
    if (!people.some((person) => person.id === p.personId || person.name === p.personName)) {
      people.push({ id: p.personId, name: p.personName });
    }
  }
  personSel.innerHTML = people
    .map(
      (p) =>
        `<option value="${escapeHtml(p.id)}" ${p.name === item.personName ? "selected" : ""}>${escapeHtml(p.name)}${p.isSelf && p.name !== "自己" ? " (自己)" : ""}</option>`,
    )
    .join("");
  choices.innerHTML = people
    .map(
      (p) =>
        `<label><input type="checkbox" value="${escapeHtml(p.id)}" ${item.sharedWith?.some((other) => other.personName === p.name) ? "checked" : ""}>${escapeHtml(p.name)}</label>`,
    )
    .join("");
  if (dishInput) dishInput.value = item.dishName;
  if (specInput) specInput.value = item.specName;
  if (priceInput) priceInput.value = String(item.unitPrice);
  if (qtyInput) qtyInput.value = String(item.quantity);
  if (remarkInput) remarkInput.value = item.remark;

  const refreshShares = () => {
    const names = [people[personSel.selectedIndex]?.name];
    for (const box of choices.querySelectorAll("input")) {
      const primary = box.value === personSel.value;
      if (box.parentElement) box.parentElement.hidden = primary;
      if (primary) box.checked = false;
      if (box.checked) names.push(box.parentElement?.textContent);
    }
    if (names.length === 1) {
      preview.textContent =
        people.length > 1 ? "勾选一起吃的人，整行菜价按人数均摊。" : "请先在管理中添加其他订餐人。";
      return;
    }
    const cents = splitDishCents(
      Math.max(0, toNumericPrice(priceInput?.value)),
      Math.max(1, Math.round(toNumericPrice(qtyInput?.value))),
      names.length,
    );
    preview.textContent = `菜价均摊（不含杂费和优惠） · ${names.map((name, i) => `${name} ${formatYuan(fromCents(cents[i] ?? 0))}`).join("、")}`;
  };
  personSel.onchange = refreshShares;
  choices.onchange = refreshShares;
  if (priceInput) priceInput.oninput = refreshShares;
  if (qtyInput) qtyInput.oninput = refreshShares;
  refreshShares();
  openModal("edit-item-modal");
}

export function saveEditedLineItem(): void {
  if (!state.editingBatchId || !state.editingLineItemId) return;
  const batch = state.batches.find((b) => b.id === state.editingBatchId);
  const item = batch?.items.find((it) => it.id === state.editingLineItemId);
  if (!batch || !item) return;

  const personSel = document.getElementById("edit-item-person") as HTMLSelectElement | null;
  const dishInput = document.getElementById("edit-item-dish") as HTMLInputElement | null;
  const specInput = document.getElementById("edit-item-spec") as HTMLInputElement | null;
  const priceInput = document.getElementById("edit-item-price") as HTMLInputElement | null;
  const qtyInput = document.getElementById("edit-item-qty") as HTMLInputElement | null;
  const remarkInput = document.getElementById("edit-item-remark") as HTMLInputElement | null;

  const previous = dishParticipants(item);
  const participant = (personId: string) => {
    const person = state.people.find((p) => p.id === personId);
    const old = previous.find((p) => p.personId === personId || p.personName === person?.name);
    const personName = person?.name ?? old?.personName ?? "";
    return {
      personId,
      personName,
      isSettled: isSelfPerson(personId, personName, state.people) || Boolean(old?.isSettled),
    };
  };
  const primary = participant(personSel?.value ?? "");
  if (!primary.personName) return;
  const others = Array.from(
    document.querySelectorAll<HTMLInputElement>("#edit-share-people input:checked"),
  )
    .filter((box) => box.value !== primary.personId)
    .map((box) => ({ id: `${item.id}:share:${box.value}`, ...participant(box.value) }));
  if (others.some((p) => !p.personName)) return;
  Object.assign(item, primary);
  if (others.length) item.sharedWith = others;
  else item.sharedWith = undefined;
  const nextDish = dishInput?.value.trim();
  if (nextDish) item.dishName = nextDish;
  item.specName = specInput?.value.trim() ?? "";
  item.unitPrice = Math.max(0, toNumericPrice(priceInput?.value ?? item.unitPrice));
  item.quantity = Math.max(1, Math.round(toNumericPrice(qtyInput?.value ?? 1) || 1));
  item.remark = remarkInput?.value.trim() ?? "";

  batch.updatedAt = new Date().toISOString();
  closeModal("edit-item-modal");
  saveData();
  renderAllViews();
  showTakeoutToast("已更新该条点餐记录");
}

export function openNewBatchModal(): void {
  const mealInput = document.getElementById("new-batch-meal") as HTMLInputElement | null;
  const shopSelect = document.getElementById("new-batch-shop") as HTMLSelectElement | null;
  if (mealInput) mealInput.value = inferMealLabel();
  if (shopSelect) {
    shopSelect.innerHTML = state.shops
      .map(
        (s) =>
          `<option value="${escapeHtml(s.id)}" ${s.id === state.activeShopId ? "selected" : ""}>${escapeHtml(s.name)}</option>`,
      )
      .join("");
  }
  openModal("new-batch-modal");
}

export function confirmNewBatch(): void {
  const mealInput = document.getElementById("new-batch-meal") as HTMLInputElement | null;
  const shopSelect = document.getElementById("new-batch-shop") as HTMLSelectElement | null;
  const meal = mealInput?.value.trim() || inferMealLabel();
  const shopId = shopSelect?.value || state.activeShopId;

  createNewBatch(state.selectedDate, meal, shopId);
  closeModal("new-batch-modal");
  saveData();
  renderAllViews();
  showTakeoutToast(`已新开「${meal}」拼单`);
}

export function openCopyHistoryModal(): void {
  const listEl = document.getElementById("copy-history-list");
  if (!listEl) return;

  const candidates = [...state.batches]
    .filter((b) => b.items.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt))
    .slice(0, 15);

  if (candidates.length === 0) {
    listEl.innerHTML = '<div class="tk-empty">暂无可复制的历史拼单</div>';
  } else {
    listEl.innerHTML = candidates
      .map((b) => {
        const sp = computeBatchSplit(b, state.people);
        const preview = b.items
          .slice(0, 3)
          .map((it) => `${it.personName}:${it.dishName}`)
          .join("、");
        return `
          <div class="tk-manage-dish-row">
            <div>
              <div class="tk-record-dish">${escapeHtml(b.date)} · ${escapeHtml(b.mealLabel)} · ${escapeHtml(b.shopName)}</div>
              <div class="tk-record-date">${sp.totalQty}份 · ${formatYuan(sp.actualTotal)} · ${escapeHtml(preview)}${b.items.length > 3 ? "…" : ""}</div>
            </div>
            <button type="button" class="tk-accent-btn" data-copy-from-batch="${escapeHtml(b.id)}">复制</button>
          </div>
        `;
      })
      .join("");
  }
  openModal("copy-history-modal");
}

export function copyFromHistoryBatch(sourceBatchId: string): void {
  const src = state.batches.find((b) => b.id === sourceBatchId);
  if (!src) return;

  const newBatch = createNewBatch(state.selectedDate, src.mealLabel, src.shopId);
  newBatch.shopName = src.shopName;
  newBatch.packagingFee = src.packagingFee;
  newBatch.deliveryFee = src.deliveryFee;
  newBatch.discountAmount = src.discountAmount;
  newBatch.items = src.items.map((it, idx) => {
    const id = `item-copy-${Date.now()}-${idx}`;
    const selfFlag = isSelfPerson(it.personId, it.personName, state.people);
    return {
      ...it,
      id,
      sharedWith: it.sharedWith?.map((p) => ({
        ...p,
        id: `${id}:share:${p.personId}`,
        isSettled: isSelfPerson(p.personId, p.personName, state.people),
      })),
      isSettled: selfFlag,
      createdAt: new Date().toISOString(),
    };
  });

  closeModal("copy-history-modal");
  saveData();
  renderAllViews();
  showTakeoutToast(`已复制 ${src.date}「${src.mealLabel}」到 ${state.selectedDate}`);
}

export function settleAllForPerson(personName: string): void {
  const group = calculatePersonLedgers(state.batches, state.people, true).find(
    (g) => g.name === personName && !g.isSelf,
  );
  if (!group || group.unpaidCount === 0) {
    showTakeoutToast(`【${personName}】已无未结账单`);
    return;
  }

  openConfirmModal(
    "一键结清账单",
    `确定将【${personName}】的全部 ${group.unpaidCount} 笔未结账单（共 ${formatYuan(group.unpaidTotal)}）标记为已结清？`,
    () => {
      for (const batch of state.batches) {
        for (const it of batch.items.flatMap(dishParticipants)) {
          if (it.personName === personName && !it.isSettled) {
            it.isSettled = true;
          }
        }
      }
      saveData();
      renderAllViews();
      showTakeoutToast(`已结清【${personName}】全部欠款`);
    },
  );
}

export function openSettleRangeModal(personName: string): void {
  const group = calculatePersonLedgers(state.batches, state.people, true).find(
    (g) => g.name === personName && !g.isSelf,
  );
  if (!group || group.unpaidCount === 0) {
    showTakeoutToast(`【${personName}】已无未结账单`);
    return;
  }

  state.settleRangePersonName = personName;
  const dates = group.records.map((r) => r.date).sort();
  const titleEl = document.getElementById("settle-range-title");
  const startEl = document.getElementById("settle-range-start") as HTMLInputElement | null;
  const endEl = document.getElementById("settle-range-end") as HTMLInputElement | null;

  if (titleEl) titleEl.textContent = `按日期段结清 · ${personName}`;
  if (startEl) startEl.value = dates[0] ?? getTodayDateString();
  if (endEl) endEl.value = dates[dates.length - 1] ?? getTodayDateString();

  updateSettleRangePreview();
  openModal("settle-range-modal");
}

export function updateSettleRangePreview(): void {
  const personName = state.settleRangePersonName;
  const startEl = document.getElementById("settle-range-start") as HTMLInputElement | null;
  const endEl = document.getElementById("settle-range-end") as HTMLInputElement | null;
  const previewEl = document.getElementById("settle-range-preview");
  if (!personName || !startEl || !endEl || !previewEl) return;

  const start = startEl.value;
  const end = endEl.value;
  const group = calculatePersonLedgers(state.batches, state.people, true).find(
    (g) => g.name === personName && !g.isSelf,
  );
  const matched = (group?.records ?? []).filter((r) => r.date >= start && r.date <= end);
  const sum = matched.reduce((acc, r) => acc + r.payable, 0);
  previewEl.textContent = `该日期段内共有 ${matched.length} 笔未结记录，合计 ${formatYuan(sum)}。`;
}

export function confirmSettleRange(): void {
  const personName = state.settleRangePersonName;
  const startEl = document.getElementById("settle-range-start") as HTMLInputElement | null;
  const endEl = document.getElementById("settle-range-end") as HTMLInputElement | null;
  if (!personName || !startEl || !endEl) return;

  const start = startEl.value;
  const end = endEl.value;
  let count = 0;

  for (const batch of state.batches) {
    if (batch.date < start || batch.date > end) continue;
    for (const it of batch.items.flatMap(dishParticipants)) {
      if (it.personName === personName && !it.isSettled) {
        it.isSettled = true;
        count += 1;
      }
    }
  }

  closeModal("settle-range-modal");
  if (count === 0) {
    showTakeoutToast("该日期段内没有未结记录");
    return;
  }
  saveData();
  renderAllViews();
  showTakeoutToast(`已结清【${personName}】${start} ~ ${end} 共 ${count} 笔账单`);
}

// ---------- 店铺与菜品 CRUD ----------
export function openShopModal(shopId?: string): void {
  const shop = shopId ? state.shops.find((s) => s.id === shopId) : null;
  state.editingShopId = shop?.id ?? null;

  const titleEl = document.getElementById("shop-modal-title");
  const nameInput = document.getElementById("shop-name-input") as HTMLInputElement | null;
  const noteInput = document.getElementById("shop-note-input") as HTMLInputElement | null;

  if (titleEl) titleEl.textContent = shop ? "编辑店铺" : "新建店铺";
  if (nameInput) nameInput.value = shop?.name ?? "";
  if (noteInput) noteInput.value = shop?.note ?? "";

  openModal("shop-modal");
}

export function saveShopFromModal(): void {
  const nameInput = document.getElementById("shop-name-input") as HTMLInputElement | null;
  const noteInput = document.getElementById("shop-note-input") as HTMLInputElement | null;
  const name = nameInput?.value.trim() ?? "";
  if (!name) return;

  if (state.editingShopId) {
    const shop = state.shops.find((s) => s.id === state.editingShopId);
    if (shop) {
      shop.name = name;
      shop.note = noteInput?.value.trim() ?? "";
    }
  } else {
    const newShop: TakeoutShop = {
      id: `shop-${Date.now()}`,
      name,
      note: noteInput?.value.trim() ?? "",
      categories: ["主食", "小吃", "饮品"],
      dishes: [],
    };
    state.shops.push(newShop);
    state.manageShopId = newShop.id;
    selectOrderShop(newShop.id);
  }

  closeModal("shop-modal");
  saveData();
  renderAllViews();
  showTakeoutToast(state.editingShopId ? "店铺信息已更新" : `已新建店铺「${name}」`);
}

export function deleteManageShop(): void {
  if (state.shops.length <= 1) {
    showTakeoutToast("至少需要保留 1 家店铺");
    return;
  }
  const shop = getManageShop();
  openConfirmModal(
    "删除店铺",
    `确定删除店铺「${shop.name}」及其 ${shop.dishes.length} 道菜谱？历史已记账单不受影响。`,
    () => {
      state.shops = state.shops.filter((s) => s.id !== shop.id);
      ensureSelectionsValid();
      saveData();
      renderAllViews();
      showTakeoutToast(`已删除店铺「${shop.name}」`);
    },
  );
}

export function restoreShaxianMenu(): void {
  const existing = state.shops.find((s) => s.id === DEFAULT_SHAXIAN_SHOP_ID);
  const fullShaxian = createDefaultShaxianShop(existing?.dishes);
  if (existing) {
    // Merge missing default dishes by id
    const fresh = createDefaultShaxianShop();
    const existingIds = new Set(existing.dishes.map((d) => d.id));
    for (const d of fresh.dishes) {
      if (!existingIds.has(d.id)) existing.dishes.push(d);
    }
    const catSet = new Set([...existing.categories, ...fresh.categories]);
    existing.categories = Array.from(catSet);
  } else {
    state.shops.unshift(fullShaxian);
  }
  state.manageShopId = DEFAULT_SHAXIAN_SHOP_ID;
  saveData();
  renderAllViews();
  showTakeoutToast("已补齐沙县小吃默认菜谱");
}

export function openDishModal(dishId?: string): void {
  const shop = getManageShop();
  const dish = dishId ? shop.dishes.find((d) => d.id === dishId) : null;
  state.editingDishId = dish?.id ?? null;

  const titleEl = document.getElementById("dish-modal-title");
  const nameInput = document.getElementById("dish-name-input") as HTMLInputElement | null;
  const catInput = document.getElementById("dish-cat-input") as HTMLInputElement | null;
  const specsInput = document.getElementById("dish-specs-input") as HTMLInputElement | null;
  const pinnedCheck = document.getElementById("dish-pinned-check") as HTMLInputElement | null;
  const datalist = document.getElementById("dish-cat-datalist");

  if (datalist) {
    datalist.innerHTML = shop.categories
      .map((c) => `<option value="${escapeHtml(c)}"></option>`)
      .join("");
  }

  if (titleEl) titleEl.textContent = dish ? `编辑菜品 · ${shop.name}` : `新增菜品 · ${shop.name}`;
  if (nameInput) nameInput.value = dish?.name ?? "";
  if (catInput) catInput.value = dish?.category ?? shop.categories[0] ?? "特色小吃";
  if (specsInput) {
    specsInput.value = dish ? dish.specs.map((s) => `${s.name}:${s.price}`).join(", ") : "";
  }
  if (pinnedCheck) pinnedCheck.checked = Boolean(dish?.pinned);

  openModal("dish-modal");
}

function parseSpecsInput(raw: string): DishSpec[] {
  const parts = raw
    .split(/[,，\n]/)
    .map((p) => p.trim())
    .filter(Boolean);

  const specs: DishSpec[] = [];
  for (const part of parts) {
    if (part.includes(":") || part.includes("：")) {
      const [sName, sPrice] = part.split(/[:：]/);
      const p = toNumericPrice(sPrice);
      if (sName?.trim() && p >= 0) {
        specs.push({ name: sName.trim(), price: p });
      }
    } else {
      const p = toNumericPrice(part);
      if (p >= 0 && part !== "") {
        specs.push({ name: "标配", price: p });
      }
    }
  }
  return specs;
}

export function saveDishFromModal(): void {
  const shop = getManageShop();
  const nameInput = document.getElementById("dish-name-input") as HTMLInputElement | null;
  const catInput = document.getElementById("dish-cat-input") as HTMLInputElement | null;
  const specsInput = document.getElementById("dish-specs-input") as HTMLInputElement | null;
  const pinnedCheck = document.getElementById("dish-pinned-check") as HTMLInputElement | null;

  const name = nameInput?.value.trim() ?? "";
  const category = catInput?.value.trim() || "其它菜品";
  const specs = parseSpecsInput(specsInput?.value.trim() ?? "");

  if (!name || specs.length === 0) {
    showTakeoutToast("请填写菜品名称与有效价格");
    return;
  }

  if (!shop.categories.includes(category)) {
    shop.categories.push(category);
  }

  if (state.editingDishId) {
    const target = shop.dishes.find((d) => d.id === state.editingDishId);
    if (target) {
      target.name = name;
      target.category = category;
      target.specs = specs;
      target.pinned = Boolean(pinnedCheck?.checked);
    }
  } else {
    const newDish: DishItem = {
      id: `dish-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name,
      category,
      specs,
      pinned: Boolean(pinnedCheck?.checked),
    };
    shop.dishes.unshift(newDish);
  }

  closeModal("dish-modal");
  saveData();
  renderAllViews();
  showTakeoutToast(state.editingDishId ? `已更新「${name}」` : `已添加「${name}」`);
}

export function togglePinDish(dishId: string): void {
  const shop = getManageShop();
  const dish = shop.dishes.find((d) => d.id === dishId);
  if (!dish) return;
  dish.pinned = !dish.pinned;
  saveData();
  renderAllViews();
  showTakeoutToast(dish.pinned ? `已置顶「${dish.name}」` : `已取消置顶「${dish.name}」`);
}

export function deleteDishFromManage(dishId: string): void {
  const shop = getManageShop();
  const dish = shop.dishes.find((d) => d.id === dishId);
  if (!dish) return;
  openConfirmModal("删除菜品", `确定从「${shop.name}」中删除菜品「${dish.name}」？`, () => {
    shop.dishes = shop.dishes.filter((d) => d.id !== dishId);
    saveData();
    renderAllViews();
    showTakeoutToast(`已删除「${dish.name}」`);
  });
}

// ---------- 人员 CRUD ----------
export function openPersonModal(personId?: string): void {
  const person = personId ? state.people.find((p) => p.id === personId) : null;
  state.editingPersonId = person?.id ?? null;

  const titleEl = document.getElementById("person-modal-title");
  const nameInput = document.getElementById("person-name-input") as HTMLInputElement | null;
  const selfCheck = document.getElementById("person-self-check") as HTMLInputElement | null;

  if (titleEl) titleEl.textContent = person ? "编辑人员" : "添加订餐人员";
  if (nameInput) nameInput.value = person?.name ?? "";
  if (selfCheck) selfCheck.checked = Boolean(person?.isSelf);

  openModal("person-modal");
  window.setTimeout(() => nameInput?.focus(), 40);
}

export function savePersonFromModal(): void {
  const nameInput = document.getElementById("person-name-input") as HTMLInputElement | null;
  const selfCheck = document.getElementById("person-self-check") as HTMLInputElement | null;
  const name = nameInput?.value.trim() ?? "";
  if (!name) return;

  const isSelf = Boolean(selfCheck?.checked);
  if (isSelf) {
    for (const p of state.people) p.isSelf = false;
  }

  if (state.editingPersonId) {
    const target = state.people.find((p) => p.id === state.editingPersonId);
    if (target) {
      const oldName = target.name;
      target.name = name;
      target.isSelf = isSelf || undefined;
      if (oldName !== name || isSelf) {
        for (const batch of state.batches) {
          for (const it of batch.items.flatMap(dishParticipants)) {
            if (it.personId === target.id || it.personName === oldName) {
              it.personName = name;
              if (isSelf) it.isSettled = true;
            }
          }
        }
      }
    }
  } else {
    if (state.people.some((p) => p.name === name)) {
      showTakeoutToast("该人员名称已存在");
      return;
    }
    const newPerson = {
      id: `p-${Date.now()}`,
      name,
      isSelf: isSelf || undefined,
    };
    state.people.push(newPerson);
    state.selectedPersonId = newPerson.id;
  }

  closeModal("person-modal");
  saveData();
  renderAllViews();
  showTakeoutToast(state.editingPersonId ? "人员信息已更新" : `已添加「${name}」`);
}

export function deletePersonById(personId: string): void {
  if (state.people.length <= 1) {
    showTakeoutToast("至少需要保留 1 位订餐人员");
    return;
  }
  const person = state.people.find((p) => p.id === personId);
  if (!person) return;
  openConfirmModal(
    "删除人员",
    `确定将「${person.name}」移出常点名单？（历史账单记录仍会保留）`,
    () => {
      state.people = state.people.filter((p) => p.id !== personId);
      ensureSelectionsValid();
      saveData();
      renderAllViews();
      showTakeoutToast(`已移出「${person.name}」`);
    },
  );
}

// ---------- 备份导入导出 ----------
export function exportBackupJSON(): void {
  const blob = new Blob([JSON.stringify(exportPayloadV2(), null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `外卖记账备份_${getTodayDateString()}.json`;
  a.click();
  URL.revokeObjectURL(url);
  showTakeoutToast("已导出 JSON 备份文件");
}

export function exportToCSV(): void {
  const hasItems = state.batches.some((b) => b.items.length > 0);
  if (!hasItems) {
    showTakeoutToast("暂无账单记录可导出");
    return;
  }
  const csvContent = buildCSVExportContent(state.batches, state.people);
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `外卖记账明细_${getTodayDateString()}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showTakeoutToast("已导出 CSV 表格");
}

export function quickCopyBackup(): void {
  const jsonStr = JSON.stringify(exportPayloadV2());
  const ta = document.getElementById("quick-backup-text") as HTMLTextAreaElement | null;
  if (ta) ta.value = jsonStr;
  openModal("quick-backup-modal");
  void copyWithFeedback(jsonStr, "已复制备份代码到剪贴板");
}

export function applyImportedPayload(raw: unknown, mode: "merge" | "overwrite"): boolean {
  const payload = normalizeToPayloadV2(raw);
  if (!payload) {
    showTakeoutToast("备份格式无效，无法解析");
    return false;
  }

  if (mode === "overwrite") {
    applyPayloadV2({ ...payload, revision: state.revision }, true);
    saveData();
    renderAllViews();
    showTakeoutToast(`已覆盖恢复 ${payload.batches.length} 笔拼单`);
    return true;
  }

  // Merge mode
  const existingBatchIds = new Set(state.batches.map((b) => b.id));
  let addedBatches = 0;
  for (const b of payload.batches) {
    if (!existingBatchIds.has(b.id)) {
      state.batches.push(b);
      existingBatchIds.add(b.id);
      addedBatches += 1;
    }
  }
  const existingPeopleNames = new Set(state.people.map((p) => p.name));
  for (const p of payload.people) {
    if (!existingPeopleNames.has(p.name)) {
      state.people.push(p);
      existingPeopleNames.add(p.name);
    }
  }
  ensureSelectionsValid();
  saveData();
  renderAllViews();
  showTakeoutToast(`合并完成，新增 ${addedBatches} 笔拼单`);
  return true;
}

export function importBackupJSONFile(input: HTMLInputElement): void {
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    try {
      const parsed = JSON.parse(String(e.target?.result ?? ""));
      openConfirmModal("导入 JSON 备份", "是否用该备份文件全量覆盖当前账本？", () => {
        applyImportedPayload(parsed, "overwrite");
      });
    } catch {
      showTakeoutToast("JSON 文件解析失败");
    }
  };
  reader.readAsText(file);
  input.value = "";
}

export function importFromCSVFile(input: HTMLInputElement): void {
  const file = input.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (e) => {
    const parsed = parseCSVText(String(e.target?.result ?? ""));
    if (!parsed) {
      showTakeoutToast("CSV 表格格式无法识别或无数据");
      return;
    }
    openConfirmModal(
      "导入 CSV 账单",
      `识别到 ${parsed.batches.length} 笔拼单、${parsed.people.length} 位人员，确定合并导入？`,
      () => {
        for (const p of parsed.people) {
          if (!state.people.some((cur) => cur.name === p.name)) {
            state.people.push(p);
          }
        }
        state.batches.push(...parsed.batches);
        ensureSelectionsValid();
        saveData();
        renderAllViews();
        showTakeoutToast(`成功导入 ${parsed.batches.length} 笔拼单`);
      },
    );
  };
  reader.readAsText(file, "UTF-8");
  input.value = "";
}

export function resetAllData(): void {
  openConfirmModal(
    "重置全部数据",
    "确定清空所有拼单流水、恢复默认沙县菜谱与初始名单？该操作会同步覆盖云端数据。",
    () => {
      state.shops = createDefaultShops();
      state.people = DEFAULT_PEOPLE.map((p) => ({ ...p }));
      state.batches = [];
      state.activeBatchId = "";
      ensureSelectionsValid();
      saveData();
      renderAllViews();
      renderManage();
      showTakeoutToast("已重置为初始默认数据");
    },
  );
}

export function deleteBatchById(batchId: string): void {
  const batch = state.batches.find((b) => b.id === batchId);
  if (!batch) return;
  openConfirmModal(
    "删除此拼单",
    `确定删除 ${batch.date}「${batch.mealLabel} · ${batch.shopName}」（共 ${batch.items.length} 条记录）？`,
    () => {
      state.batches = state.batches.filter((b) => b.id !== batchId);
      if (state.activeBatchId === batchId) state.activeBatchId = "";
      saveData();
      renderAllViews();
      showTakeoutToast("已删除该笔拼单");
    },
  );
}

export function updateBatchDateWeekday(batchId: string): void {
  const b = state.batches.find((item) => item.id === batchId);
  if (b) b.weekday = getWeekdayString(b.date);
}

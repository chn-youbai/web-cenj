import { escapeHtml } from "@/core/dom";
import { getTodayDateString, getWeekdayString } from "./menu-data";
import {
  buildMonthlyCalendarData,
  calculateLedgerOverview,
  calculatePersonLedgers,
  computeBatchSplit,
  dishParticipants,
  formatYuan,
  fromCents,
  getFrequentDishIds,
  toCents,
  toNumericPrice,
} from "./settlement";
import { getActiveBatch, getActiveShop, getBatchesForDate, getManageShop, state } from "./store";
import type { DishItem, HistoryMode, MainTab } from "./types";

export function syncOrderUiModeDOM(): void {
  const mode = state.orderUiMode;
  for (const btn of document.querySelectorAll<HTMLElement>("[data-ui-mode]")) {
    const isAct = btn.dataset.uiMode === mode;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-pressed", isAct ? "true" : "false");
  }

  const tabOrder = document.getElementById("tab-order");
  if (tabOrder) {
    tabOrder.dataset.orderUi = mode;
  }

  const bannerEl = document.getElementById("platform-shop-banner");
  const catFilterEl = document.getElementById("category-filter-container");
  const gridEl = document.getElementById("dish-grid-container");
  const platBodyEl = document.getElementById("platform-menu-body");
  const freqEl = document.getElementById("frequent-dishes-section");

  if (bannerEl) bannerEl.hidden = mode !== "platform";
  if (platBodyEl) platBodyEl.hidden = mode !== "platform";
  if (catFilterEl) catFilterEl.hidden = mode === "platform";
  if (gridEl) gridEl.hidden = mode === "platform";
  if (freqEl && mode === "platform") freqEl.hidden = true;

  const billPanel = document.getElementById("order-bill-panel");
  const cartBackdrop = document.getElementById("mobile-cart-backdrop");
  const isDrawer = mode === "platform" && state.mobileCartOpen && state.mainTab === "order";
  if (billPanel) billPanel.classList.toggle("is-drawer-open", isDrawer);
  if (cartBackdrop) cartBackdrop.hidden = !isDrawer;
}

export function getDishVisualMeta(
  category: string,
  dishName: string,
): { svg: string; tone: string } {
  const text = `${category} ${dishName}`;
  if (/饮|汽水|豆浆|玉米汁|冻|奶茶|茶|咖啡|可乐/.test(text)) {
    return {
      tone: "drink",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 8h10l-1.2 12a1 1 0 0 1-1 .9H9.2a1 1 0 0 1-1-.9L7 8z"/><path d="M5.5 8h13"/><path d="M13 8l2-4 2.5-.5"/></svg>',
    };
  }
  if (/肉夹馍|夹馍|组合|套餐|汉堡/.test(text) && /馍|汉堡|组合/.test(text)) {
    return {
      tone: "bun",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11a8 8 0 0 1 16 0H4z"/><path d="M4 14.5h16"/><path d="M5 17.5h14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z"/></svg>',
    };
  }
  if (/炖|汤/.test(text) && !/面|粉|粿条|馄饨|饭/.test(text)) {
    return {
      tone: "soup",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16v2a7 7 0 0 1-14 0v-2z"/><path d="M9 5c0 1.2 1 1.8 1 3M13 4c0 1.2 1 1.8 1 3M7 20h10"/></svg>',
    };
  }
  if (/饺|馄饨|小笼包|包/.test(text)) {
    return {
      tone: "dumpling",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 15c0-4.5 3.6-8 8-8s8 3.5 8 8c0 2-1.5 3.5-8 3.5S4 17 4 15z"/><path d="M9 7.5c.8 1.4 2.2 2 3 2s2.2-.6 3-2"/></svg>',
    };
  }
  if (/面|粉|粿条/.test(text)) {
    return {
      tone: "noodle",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13h16a7 7 0 0 1-7 7h-2a7 7 0 0 1-7-7z"/><path d="M7 13V6M11 13V5M15 13V7M6 7l12-2"/></svg>',
    };
  }
  if (/饭|盖浇/.test(text)) {
    return {
      tone: "rice",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 13h16a8 8 0 0 1-16 0z"/><path d="M6 13a6 6 0 0 1 12 0"/><path d="M8 20h8"/></svg>',
    };
  }
  if (/卤|鸡腿|鸭腿|豆干|香肠|蛋/.test(text)) {
    return {
      tone: "deli",
      svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="13" cy="10" rx="6" ry="5" transform="rotate(-30 13 10)"/><path d="M8.5 14.5L5 18a1.5 1.5 0 0 0 2 2l3.5-3.5"/></svg>',
    };
  }
  return {
    tone: "default",
    svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="4"/></svg>',
  };
}

export function switchMainTab(tab: MainTab): void {
  state.mainTab = tab;
  if (tab !== "order") {
    state.mobileCartOpen = false;
  }
  for (const btn of document.querySelectorAll<HTMLElement>("[data-main-tab]")) {
    const active = btn.dataset.mainTab === tab;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  }

  const panels: Record<MainTab, string> = {
    order: "tab-order",
    history: "tab-history",
    manage: "tab-manage",
  };
  for (const [key, id] of Object.entries(panels)) {
    const el = document.getElementById(id);
    if (el) el.hidden = key !== tab;
  }

  syncOrderUiModeDOM();

  if (tab === "history") renderHistory();
  if (tab === "manage") renderManage();
  if (tab === "order") {
    renderBatchBar();
    renderPersonPills();
    renderShopPills();
    renderFrequentDishes();
    renderCategoryFilter();
    renderMenu();
    renderPlatformMenu();
    renderActiveBill();
  }
}

export function switchHistoryMode(mode: HistoryMode): void {
  state.historyMode = mode;
  for (const btn of document.querySelectorAll<HTMLElement>("[data-history-mode]")) {
    btn.classList.toggle("active", btn.dataset.historyMode === mode);
  }
  const onlyUnpaidWrap = document.getElementById("only-unpaid-wrap");
  if (onlyUnpaidWrap) {
    onlyUnpaidWrap.hidden = mode === "calendar";
  }
  renderHistory();
}

export function renderBatchBar(): void {
  const picker = document.getElementById("order-date-picker") as HTMLInputElement | null;
  if (picker && picker.value !== state.selectedDate) {
    picker.value = state.selectedDate;
  }

  const weekdayEl = document.getElementById("order-weekday-text");
  const todayStr = getTodayDateString();
  const weekday = getWeekdayString(state.selectedDate);
  if (weekdayEl) {
    weekdayEl.textContent = state.selectedDate === todayStr ? `${weekday} · 今天` : weekday;
  }

  const container = document.getElementById("batch-pills-container");
  if (!container) return;

  const dayBatches = getBatchesForDate(state.selectedDate);
  const active = getActiveBatch();

  if (dayBatches.length === 0) {
    container.innerHTML =
      '<span style="font-size:12px; color:var(--c-label-3);">当日暂无拼单，点任意菜品将自动创建本单，或点击「+ 新开一单」</span>';
    return;
  }

  container.innerHTML = dayBatches
    .map((b) => {
      const split = computeBatchSplit(b, state.people);
      const isAct = active?.id === b.id;
      return `
        <button type="button" class="tk-batch-pill ${isAct ? "active" : ""}" data-select-batch-id="${escapeHtml(b.id)}">
          <span>${escapeHtml(b.mealLabel)} · ${escapeHtml(b.shopName)}</span>
          <span class="tk-batch-pill-meta">${split.totalQty}份 ${formatYuan(split.actualTotal)}</span>
        </button>
      `;
    })
    .join("");
}

export function renderPersonPills(): void {
  const container = document.getElementById("person-pill-container");
  if (!container) return;

  if (!state.selectedPersonId && state.people.length > 0) {
    state.selectedPersonId = state.people[0]?.id ?? "";
  }

  const activeBatch = getActiveBatch();
  const countByPerson = new Map<string, number>();
  if (activeBatch) {
    for (const item of activeBatch.items) {
      for (const it of dishParticipants(item))
        countByPerson.set(
          it.personName,
          (countByPerson.get(it.personName) ?? 0) + (item.sharedWith?.length ? 1 : item.quantity),
        );
    }
  }

  container.innerHTML = state.people
    .map((p) => {
      const isSel = p.id === state.selectedPersonId;
      const cnt = countByPerson.get(p.name) ?? 0;
      const tags: string[] = [];
      if (p.isSelf) tags.push("垫付");
      if (cnt > 0) tags.push(`${cnt}份`);
      return `
        <button type="button" class="tk-person-pill ${isSel ? "active" : ""}" data-person-id="${escapeHtml(p.id)}">
          <span>${escapeHtml(p.name)}</span>
          ${tags.length > 0 ? `<span class="tk-pill-tag">${escapeHtml(tags.join(" · "))}</span>` : ""}
        </button>
      `;
    })
    .join("");
}

export function renderShopPills(): void {
  const container = document.getElementById("order-shop-pills");
  if (!container) return;
  const activeShop = getActiveShop();
  container.innerHTML = state.shops
    .map(
      (s) => `
      <button type="button" class="tk-shop-pill ${s.id === activeShop.id ? "active" : ""}" data-order-shop-id="${escapeHtml(s.id)}">
        ${escapeHtml(s.name)}
      </button>
    `,
    )
    .join("");
}

export function renderFrequentDishes(): void {
  const section = document.getElementById("frequent-dishes-section");
  const container = document.getElementById("frequent-dishes-container");
  if (!section || !container) return;

  const shop = getActiveShop();
  const pinned = shop.dishes.filter((d) => d.pinned);
  const freqIds = getFrequentDishIds(state.batches, shop.id, 6);
  const picked: DishItem[] = [...pinned];
  for (const id of freqIds) {
    if (picked.length >= 6) break;
    if (picked.some((d) => d.id === id)) continue;
    const found = shop.dishes.find((d) => d.id === id);
    if (found) picked.push(found);
  }

  if (picked.length === 0) {
    section.hidden = true;
    return;
  }

  section.hidden = false;
  container.innerHTML = picked
    .map((d) => {
      const minP = Math.min(...d.specs.map((s) => s.price));
      return `
        <button type="button" class="tk-freq-btn" data-quick-dish-id="${escapeHtml(d.id)}">
          <span>${d.pinned ? "★ " : ""}${escapeHtml(d.name)}</span>
          <span class="tk-freq-price">¥${minP}</span>
        </button>
      `;
    })
    .join("");
}

export function renderCategoryFilter(): void {
  const container = document.getElementById("category-filter-container");
  if (!container) return;
  const shop = getActiveShop();
  const cats = ["全部", ...shop.categories];
  if (!cats.includes(state.activeCategory)) {
    state.activeCategory = "全部";
  }

  container.innerHTML = cats
    .map(
      (cat) => `
      <button type="button" class="tk-cat-pill ${cat === state.activeCategory ? "active" : ""}" data-category="${escapeHtml(cat)}">
        ${escapeHtml(cat)}
      </button>
    `,
    )
    .join("");
}

export function renderMenu(): void {
  const container = document.getElementById("dish-grid-container");
  if (!container) return;

  const shop = getActiveShop();
  let list = shop.dishes;
  if (state.activeCategory !== "全部") {
    list = list.filter((d) => d.category === state.activeCategory);
  }
  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    list = list.filter(
      (d) =>
        d.name.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        d.specs.some((s) => s.name.toLowerCase().includes(q)),
    );
  }

  if (list.length === 0) {
    container.innerHTML =
      '<div class="tk-empty" style="grid-column: 1 / -1;">没有匹配的菜品，可用上方「+ 自由记一笔」直接记入</div>';
    return;
  }

  container.innerHTML = list
    .map((dish) => {
      const prices = dish.specs.map((s) => s.price);
      const minP = Math.min(...prices);
      const maxP = Math.max(...prices);
      const priceText = minP === maxP ? `¥${minP}` : `¥${minP} - ¥${maxP}`;
      const isSingleSpec = dish.specs.length === 1;
      const specsPreview = isSingleSpec ? dish.category : dish.specs.map((s) => s.name).join(" / ");

      return `
        <div class="tk-dish-card" data-dish-card-id="${escapeHtml(dish.id)}" data-single-spec="${isSingleSpec ? "1" : "0"}">
          <div>
            <div class="tk-dish-top">
              <div class="tk-dish-name">${dish.pinned ? "★ " : ""}${escapeHtml(dish.name)}</div>
            </div>
            <div class="tk-dish-specs">${escapeHtml(specsPreview)}</div>
          </div>
          <div class="tk-dish-bottom">
            <span class="tk-dish-price">${escapeHtml(priceText)}</span>
            <div class="tk-dish-btns">
              ${
                isSingleSpec
                  ? `<button type="button" class="tk-dish-opt-btn" data-dish-modal-id="${escapeHtml(dish.id)}" title="改价或加备注">备注</button>`
                  : ""
              }
              <button type="button" class="tk-dish-add-btn" data-dish-add-id="${escapeHtml(dish.id)}" title="${isSingleSpec ? "一键 +1" : "选择规格"}">+</button>
            </div>
          </div>
        </div>
      `;
    })
    .join("");
}

export function renderPlatformMenu(): void {
  const bannerTitle = document.getElementById("platform-shop-title");
  const bannerNote = document.getElementById("platform-shop-note");
  const bannerCount = document.getElementById("platform-shop-count");
  const railEl = document.getElementById("platform-cat-rail");
  const streamEl = document.getElementById("platform-dish-stream");
  if (!railEl || !streamEl) return;

  const shop = getActiveShop();
  if (bannerTitle) bannerTitle.textContent = shop.name;
  if (bannerNote) {
    bannerNote.textContent = shop.note?.trim() || "支持同日多餐次切换 · 打包/配送/满减精准分摊";
  }
  if (bannerCount) bannerCount.textContent = `${shop.dishes.length} 道菜品`;

  if (state.orderUiMode !== "platform") return;

  const activeBatch = getActiveBatch();
  const currentPerson =
    state.people.find((p) => p.id === state.selectedPersonId) ?? state.people[0];

  const personQtyByDish = new Map<string, number>();
  const batchQtyByDish = new Map<string, number>();
  const dishCatById = new Map<string, string>();
  const dishCatByName = new Map<string, string>();
  for (const d of shop.dishes) {
    dishCatById.set(d.id, d.category);
    dishCatByName.set(d.name, d.category);
  }
  const catQtyMap = new Map<string, number>();

  if (activeBatch) {
    for (const it of activeBatch.items) {
      const qty = Math.max(1, Math.round(it.quantity || 1));
      const dKey = it.dishId || it.dishName;
      batchQtyByDish.set(dKey, (batchQtyByDish.get(dKey) ?? 0) + qty);
      if (!it.sharedWith?.length && currentPerson && it.personName === currentPerson.name) {
        personQtyByDish.set(dKey, (personQtyByDish.get(dKey) ?? 0) + qty);
      }
      const cat =
        (it.dishId ? dishCatById.get(it.dishId) : undefined) || dishCatByName.get(it.dishName);
      if (cat) {
        catQtyMap.set(cat, (catQtyMap.get(cat) ?? 0) + qty);
      }
    }
  }

  const query = state.searchQuery.trim().toLowerCase();
  const matchesQuery = (d: DishItem): boolean => {
    if (!query) return true;
    return (
      d.name.toLowerCase().includes(query) ||
      d.category.toLowerCase().includes(query) ||
      d.specs.some((s) => s.name.toLowerCase().includes(query))
    );
  };

  interface PlatformSection {
    key: string;
    label: string;
    dishes: DishItem[];
    badgeQty: number;
  }

  const sections: PlatformSection[] = [];

  if (!query) {
    const pinned = shop.dishes.filter((d) => d.pinned);
    const freqIds = getFrequentDishIds(state.batches, shop.id, 6);
    const hotDishes: DishItem[] = [...pinned];
    for (const id of freqIds) {
      if (hotDishes.length >= 6) break;
      if (hotDishes.some((d) => d.id === id)) continue;
      const found = shop.dishes.find((d) => d.id === id);
      if (found) hotDishes.push(found);
    }
    if (hotDishes.length > 0) {
      sections.push({
        key: "__hot__",
        label: "常点精选",
        dishes: hotDishes,
        badgeQty: 0,
      });
    }
  }

  const orderedCats = [...shop.categories];
  for (const d of shop.dishes) {
    if (d.category && !orderedCats.includes(d.category)) orderedCats.push(d.category);
  }

  for (const cat of orderedCats) {
    const list = shop.dishes.filter((d) => d.category === cat && matchesQuery(d));
    if (list.length > 0) {
      sections.push({
        key: cat,
        label: cat,
        dishes: list,
        badgeQty: catQtyMap.get(cat) ?? 0,
      });
    }
  }

  if (sections.length === 0) {
    railEl.innerHTML = "";
    streamEl.innerHTML =
      '<div class="tk-empty">没有找到匹配的菜品，可以用上方「+ 自由记一笔」直接记入本单</div>';
    return;
  }

  if (!state.platformActiveCat || !sections.some((s) => s.key === state.platformActiveCat)) {
    state.platformActiveCat = sections[0]?.key ?? "";
  }

  railEl.innerHTML = sections
    .map((sec) => {
      const isAct = sec.key === state.platformActiveCat;
      return `
        <button type="button" class="tk-plat-rail-btn ${isAct ? "active" : ""}" data-plat-cat="${escapeHtml(sec.key)}">
          <span>${escapeHtml(sec.label)}</span>
          ${sec.badgeQty > 0 ? `<span class="tk-plat-rail-badge">${sec.badgeQty}</span>` : ""}
        </button>
      `;
    })
    .join("");

  streamEl.innerHTML = sections
    .map((sec) => {
      const itemsHtml = sec.dishes
        .map((dish) => {
          const prices = dish.specs.map((s) => s.price);
          const minP = Math.min(...prices);
          const maxP = Math.max(...prices);
          const priceHtml =
            minP === maxP
              ? `<span class="tk-plat-price">¥${minP}</span>`
              : `<span class="tk-plat-price">¥${minP}</span><span class="tk-plat-price-unit">起</span>`;
          const isSingleSpec = dish.specs.length === 1;
          const subLine = isSingleSpec ? dish.category : dish.specs.map((s) => s.name).join(" / ");
          const visual = getDishVisualMeta(dish.category, dish.name);
          const pQty = personQtyByDish.get(dish.id) ?? 0;
          const totalQty = batchQtyByDish.get(dish.id) ?? 0;
          const othersNote = totalQty > pQty ? `本单全员共点 ${totalQty} 份` : "";

          const ctrlHtml = isSingleSpec
            ? pQty > 0
              ? `
                <div class="tk-plat-ctrl">
                  <button type="button" class="tk-dish-opt-btn" data-dish-modal-id="${escapeHtml(dish.id)}" title="改价或加备注">备注</button>
                  <div class="tk-plat-stepper">
                    <button type="button" class="tk-plat-minus" data-plat-delta="-1" data-plat-dish-id="${escapeHtml(dish.id)}" aria-label="减少 1 份">−</button>
                    <span class="tk-plat-qty">${pQty}</span>
                    <button type="button" class="tk-plat-plus" data-plat-delta="1" data-plat-dish-id="${escapeHtml(dish.id)}" aria-label="增加 1 份">+</button>
                  </div>
                </div>
              `
              : `
                <div class="tk-plat-ctrl">
                  <button type="button" class="tk-dish-opt-btn" data-dish-modal-id="${escapeHtml(dish.id)}" title="改价或加备注">备注</button>
                  <button type="button" class="tk-plat-plus" data-plat-delta="1" data-plat-dish-id="${escapeHtml(dish.id)}" aria-label="加入 1 份">+</button>
                </div>
              `
            : `
              <div class="tk-plat-ctrl">
                <button type="button" class="tk-plat-spec-btn" data-dish-modal-id="${escapeHtml(dish.id)}">
                  <span>选规格</span>
                  ${pQty > 0 ? `<span class="tk-plat-spec-badge">${pQty}</span>` : ""}
                </button>
              </div>
            `;

          return `
            <article class="tk-plat-item" data-plat-item-id="${escapeHtml(dish.id)}" data-single-spec="${isSingleSpec ? "1" : "0"}">
              <div class="tk-plat-thumb is-${visual.tone}">
                ${visual.svg}
                ${dish.pinned ? '<span class="tk-plat-pin-tag">招牌</span>' : ""}
              </div>
              <div class="tk-plat-info">
                <div class="tk-plat-name">${escapeHtml(dish.name)}</div>
                <div class="tk-plat-desc">${escapeHtml(subLine)}</div>
                ${othersNote ? `<div class="tk-plat-batch-hint">${escapeHtml(othersNote)}</div>` : ""}
                <div class="tk-plat-bottom">
                  <div class="tk-plat-price-wrap">${priceHtml}</div>
                  ${ctrlHtml}
                </div>
              </div>
            </article>
          `;
        })
        .join("");

      return `
        <section class="tk-plat-section" data-cat-section="${escapeHtml(sec.key)}">
          <h3 class="tk-plat-sec-title">${escapeHtml(sec.label)} <span class="tk-plat-sec-num">(${sec.dishes.length})</span></h3>
          <div class="tk-plat-list">${itemsHtml}</div>
        </section>
      `;
    })
    .join("");
}

export function renderActiveBill(): void {
  const titleEl = document.getElementById("bill-batch-title");
  const metaEl = document.getElementById("bill-batch-meta");
  const itemsEl = document.getElementById("batch-items-container");
  const splitListEl = document.getElementById("batch-person-split-list");
  const totalEl = document.getElementById("bill-actual-total");
  const mobileTotalEl = document.getElementById("mobile-bar-total");
  const mobileMetaEl = document.getElementById("mobile-bar-meta");
  const mobileBadgeEl = document.getElementById("mobile-bar-badge");

  const pkgInput = document.getElementById("fee-packaging") as HTMLInputElement | null;
  const delInput = document.getElementById("fee-delivery") as HTMLInputElement | null;
  const discInput = document.getElementById("fee-discount") as HTMLInputElement | null;
  const actualInput = document.getElementById("fee-actual-paid") as HTMLInputElement | null;

  const batch = getActiveBatch();
  const shop = getActiveShop();

  if (!batch) {
    if (titleEl) titleEl.textContent = `${shop.name} · 待点餐`;
    if (metaEl) metaEl.textContent = `${state.selectedDate} · 点击左侧菜品自动开单`;
    if (itemsEl) {
      itemsEl.innerHTML =
        '<div class="tk-empty">本单还没有菜品<br><span style="font-size:12px;">先选上方订餐人，单击单规格菜品即可一键 +1</span></div>';
    }
    if (splitListEl) splitListEl.innerHTML = "";
    if (totalEl) totalEl.textContent = "¥0.00";
    if (mobileTotalEl) mobileTotalEl.textContent = "¥0.00";
    if (mobileMetaEl) mobileMetaEl.textContent = "0 份";
    if (mobileBadgeEl) {
      mobileBadgeEl.textContent = "0";
      mobileBadgeEl.hidden = true;
    }
    if (pkgInput && document.activeElement !== pkgInput) pkgInput.value = "0";
    if (delInput && document.activeElement !== delInput) delInput.value = "0";
    if (discInput && document.activeElement !== discInput) discInput.value = "0";
    if (actualInput && document.activeElement !== actualInput) actualInput.value = "";
    return;
  }

  const split = computeBatchSplit(batch, state.people);
  if (titleEl) titleEl.textContent = `${batch.shopName} · ${batch.mealLabel}`;
  if (metaEl) {
    metaEl.textContent = `${batch.date} (${batch.weekday || getWeekdayString(batch.date)}) · ${split.participantCount} 人 · 共 ${split.totalQty} 份`;
  }

  if (pkgInput && document.activeElement !== pkgInput) {
    pkgInput.value = String(batch.packagingFee || 0);
  }
  if (delInput && document.activeElement !== delInput) {
    delInput.value = String(batch.deliveryFee || 0);
  }
  if (discInput && document.activeElement !== discInput) {
    discInput.value = String(batch.discountAmount || 0);
  }
  if (actualInput && document.activeElement !== actualInput) {
    actualInput.value = batch.items.length > 0 ? split.actualTotal.toFixed(2) : "";
  }

  if (itemsEl) {
    if (batch.items.length === 0) {
      itemsEl.innerHTML = '<div class="tk-empty">本单暂未点菜，请从左侧点选或自由记一笔</div>';
    } else {
      itemsEl.innerHTML = batch.items
        .map((item) => {
          const isSelf = state.people.find((p) => p.name === item.personName)?.isSelf;
          const qty = Math.max(1, Math.round(item.quantity || 1));
          const lineFood = fromCents(toCents(item.unitPrice) * qty);
          const subText = [item.specName, item.remark].filter(Boolean).join(" · ");
          return `
            <div class="tk-bill-row">
              <div class="tk-bill-row-main" data-edit-item-id="${escapeHtml(item.id)}" title="点击编辑人/价/备注">
                <div class="tk-bill-row-top">
                  <span class="tk-person-chip ${isSelf ? "is-self" : ""}">${escapeHtml(item.personName)}</span>
                  <button type="button" class="tk-share-btn">${item.sharedWith?.length ? `${item.sharedWith.length + 1}人均摊` : "拼菜"}</button>
                  <span class="tk-bill-dish">${escapeHtml(item.dishName)}</span>
                </div>
                ${item.sharedWith?.length ? `<div class="tk-bill-sub">与${escapeHtml(item.sharedWith.map((p) => p.personName).join("、"))}均摊</div>` : ""}
                ${subText ? `<div class="tk-bill-sub">${escapeHtml(subText)}</div>` : ""}
              </div>
              <div class="tk-bill-row-right">
                <div class="tk-stepper">
                  <button type="button" class="tk-step-btn" data-qty-delta="-1" data-item-id="${escapeHtml(item.id)}" aria-label="减少份数">−</button>
                  <span class="tk-step-qty">${qty}</span>
                  <button type="button" class="tk-step-btn" data-qty-delta="1" data-item-id="${escapeHtml(item.id)}" aria-label="增加份数">+</button>
                </div>
                <span class="tk-line-price">${formatYuan(lineFood)}</span>
                <button type="button" class="tk-row-del" data-del-item-id="${escapeHtml(item.id)}" title="移除">✕</button>
              </div>
            </div>
          `;
        })
        .join("");
    }
  }

  if (splitListEl) {
    const hasAdj = split.totalExtraFee > 0 || split.discountAmount > 0;
    splitListEl.innerHTML = split.byPerson
      .map((p) => {
        const detail = hasAdj
          ? `原价¥${p.foodSubtotal.toFixed(2)}${split.totalExtraFee > 0 ? ` +杂¥${p.feeShare.toFixed(2)}` : ""}${split.discountAmount > 0 ? ` −减¥${p.discountShare.toFixed(2)}` : ""}`
          : `${p.totalQty} 份`;
        return `
          <div class="tk-split-person-row">
            <span>${escapeHtml(p.personName)}${p.isSelf ? " (垫付)" : ""}</span>
            <span class="tk-split-detail">${escapeHtml(detail)}</span>
            <span class="tk-split-payable">${formatYuan(p.payable)}</span>
          </div>
        `;
      })
      .join("");
  }

  const totalText = formatYuan(split.actualTotal);
  if (totalEl) totalEl.textContent = totalText;
  if (mobileTotalEl) mobileTotalEl.textContent = totalText;
  if (mobileMetaEl) {
    mobileMetaEl.textContent = `${split.totalQty} 份 · ${split.participantCount} 人`;
  }
  if (mobileBadgeEl) {
    mobileBadgeEl.textContent = String(split.totalQty);
    mobileBadgeEl.hidden = split.totalQty <= 0;
  }
}

export function renderHistory(): void {
  const overview = calculateLedgerOverview(state.batches, state.people, state.calendarMonth);

  const unpaidEl = document.getElementById("stat-others-unpaid");
  const unpaidSubEl = document.getElementById("stat-others-unpaid-sub");
  const myMonthLabel = document.getElementById("stat-my-month-label");
  const myMonthEl = document.getElementById("stat-my-month");
  const myMonthSubEl = document.getElementById("stat-my-month-sub");
  const allMonthLabel = document.getElementById("stat-all-month-label");
  const allMonthEl = document.getElementById("stat-all-month");
  const allTimeSubEl = document.getElementById("stat-all-time-sub");

  if (unpaidEl) unpaidEl.textContent = formatYuan(overview.othersUnpaidTotal);
  if (unpaidSubEl) unpaidSubEl.textContent = `共 ${overview.othersUnpaidCount} 笔他人未结记录`;
  if (myMonthLabel) myMonthLabel.textContent = `${state.calendarMonth} 我的消费`;
  if (myMonthEl) myMonthEl.textContent = formatYuan(overview.myMonthSpend);
  if (myMonthSubEl) myMonthSubEl.textContent = `本月参与 ${overview.myMonthOrderCount} 顿`;
  if (allMonthLabel) allMonthLabel.textContent = `${state.calendarMonth} 全员实付流水`;
  if (allMonthEl) allMonthEl.textContent = formatYuan(overview.monthTotalSpend);
  if (allTimeSubEl) {
    allTimeSubEl.textContent = `本月 ${overview.monthBatchCount} 单 · 历史累计 ${formatYuan(overview.allTimeTotal)}`;
  }

  const container = document.getElementById("history-content-container");
  if (!container) return;

  if (state.historyMode === "person") {
    renderHistoryByPerson(container);
  } else if (state.historyMode === "batch") {
    renderHistoryByBatch(container);
  } else {
    renderHistoryCalendar(container);
  }
}

function renderHistoryByPerson(container: HTMLElement): void {
  const groups = calculatePersonLedgers(state.batches, state.people, state.onlyUnpaid);
  if (groups.length === 0) {
    container.innerHTML = '<div class="tk-card tk-empty">暂无符合条件的账单记录</div>';
    return;
  }

  container.innerHTML = `<div class="tk-ledger-grid">${groups
    .map((g) => {
      const encodedName = encodeURIComponent(g.name);
      const statusText = g.isSelf
        ? `累计自付 ${formatYuan(g.total)}`
        : g.unpaidTotal > 0
          ? `待结 ${formatYuan(g.unpaidTotal)}`
          : "已全部结清";
      const statusClass = g.isSelf ? "paid" : g.unpaidTotal > 0 ? "unpaid" : "paid";

      return `
        <div class="tk-card tk-person-ledger-card">
          <div class="tk-ledger-head">
            <div class="tk-ledger-name">
              <span>${escapeHtml(g.name)}</span>
              ${g.isSelf ? '<span class="tk-pill-tag">自己 · 免催</span>' : ""}
            </div>
            <div class="tk-ledger-amount ${statusClass}">${escapeHtml(statusText)}</div>
          </div>
          <div style="font-size:12px; color:var(--c-label-3);">
            共 ${g.records.length} 笔 · 累计消费 ${formatYuan(g.total)}
          </div>
          <div class="tk-record-list">
            ${g.records
              .map((rec) => {
                const qty = Math.max(1, Math.round(rec.item.quantity || 1));
                const tag = [rec.item.specName, rec.item.remark].filter(Boolean).join(" · ");
                return `
                  <div class="tk-record-row">
                    <div>
                      <div class="tk-record-date">${escapeHtml(rec.date)} · ${escapeHtml(rec.mealLabel)} · ${escapeHtml(rec.shopName)}</div>
                      <div class="tk-record-dish">${escapeHtml(rec.item.dishName)}${tag ? ` [${escapeHtml(tag)}]` : ""}${qty > 1 ? ` ×${qty}` : ""}</div>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;">
                      <span style="font-family:var(--font-mono); font-weight:600;">${formatYuan(rec.payable)}</span>
                      ${
                        g.isSelf
                          ? '<span class="tk-status-pill self">自付</span>'
                          : `<button type="button" class="tk-status-pill ${rec.isSettled ? "paid" : "unpaid"}" data-toggle-batch-id="${escapeHtml(rec.batchId)}" data-toggle-item-id="${escapeHtml(rec.item.id)}">${rec.isSettled ? "已结" : "未结"}</button>`
                      }
                    </div>
                  </div>
                `;
              })
              .join("")}
          </div>
          <div class="tk-ledger-actions">
            ${
              !g.isSelf && g.unpaidTotal > 0
                ? `
                  <button type="button" class="tk-accent-btn" data-action="settle-all" data-person-name="${encodedName}">一键结清 (${formatYuan(g.unpaidTotal)})</button>
                  <button type="button" class="tk-ghost-btn" data-action="settle-range" data-person-name="${encodedName}">按日期段结清</button>
                  <button type="button" class="tk-ghost-btn" data-action="copy-person-debt" data-person-name="${encodedName}">复制催收单</button>
                `
                : `
                  <button type="button" class="tk-ghost-btn" data-action="copy-person-history" data-person-name="${encodedName}">复制消费明细</button>
                `
            }
          </div>
        </div>
      `;
    })
    .join("")}</div>`;
}

function renderHistoryByBatch(container: HTMLElement): void {
  const sorted = [...state.batches]
    .filter((b) => b.items.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));

  const filtered = state.onlyUnpaid
    ? sorted.filter((b) => {
        const split = computeBatchSplit(b, state.people);
        return split.byPerson.some((p) => !p.isSelf && !p.allSettled);
      })
    : sorted;

  if (filtered.length === 0) {
    container.innerHTML = '<div class="tk-card tk-empty">暂无符合条件的拼单流水</div>';
    return;
  }

  container.innerHTML = `<div class="tk-batch-history-list">${filtered
    .map((batch) => {
      const split = computeBatchSplit(batch, state.people);
      const hasAdj = split.totalExtraFee > 0 || split.discountAmount > 0;
      return `
        <div class="tk-card tk-batch-history-card">
          <div class="tk-batch-history-head">
            <div>
              <div class="tk-card-title">${escapeHtml(batch.date)} (${escapeHtml(batch.weekday || getWeekdayString(batch.date))}) · ${escapeHtml(batch.mealLabel)} · ${escapeHtml(batch.shopName)}</div>
              <div class="tk-card-desc">
                共 ${split.totalQty} 份 · ${split.participantCount} 人 · 实付 ${formatYuan(split.actualTotal)}
                ${hasAdj ? `（原价 ${formatYuan(split.foodSubtotal)} / 杂费 +${formatYuan(split.totalExtraFee)} / 满减 -${formatYuan(split.discountAmount)}）` : ""}
              </div>
            </div>
            <div class="tk-btn-group">
              <button type="button" class="tk-ghost-btn" data-action="jump-edit-batch" data-batch-id="${escapeHtml(batch.id)}">打开编辑</button>
              <button type="button" class="tk-ghost-btn" data-action="copy-batch-group" data-batch-id="${escapeHtml(batch.id)}">复制分账单</button>
              <button type="button" class="tk-ghost-btn danger" data-action="delete-batch" data-batch-id="${escapeHtml(batch.id)}">删除</button>
            </div>
          </div>
          <div class="tk-record-list">
            ${split.byPerson
              .flatMap((p) =>
                p.items.map((it) => {
                  const payable = split.linePayableMap.get(it.id) ?? 0;
                  const qty = Math.max(1, Math.round(it.quantity || 1));
                  return `
                    <div class="tk-record-row">
                      <div>
                        <span class="tk-person-chip ${p.isSelf ? "is-self" : ""}">${escapeHtml(p.personName)}</span>
                        <span class="tk-record-dish" style="margin-left:6px;">${escapeHtml(it.dishName)}${it.specName ? ` [${escapeHtml(it.specName)}]` : ""}${qty > 1 ? ` ×${qty}` : ""}</span>
                        ${it.remark ? `<span style="color:var(--c-label-3); margin-left:4px;">(${escapeHtml(it.remark)})</span>` : ""}
                      </div>
                      <div style="display:flex; align-items:center; gap:8px;">
                        <span style="font-family:var(--font-mono); font-weight:600;">${formatYuan(payable)}</span>
                        ${
                          p.isSelf
                            ? '<span class="tk-status-pill self">自付</span>'
                            : `<button type="button" class="tk-status-pill ${it.isSettled ? "paid" : "unpaid"}" data-toggle-batch-id="${escapeHtml(batch.id)}" data-toggle-item-id="${escapeHtml(it.id)}">${it.isSettled ? "已结" : "未结"}</button>`
                        }
                      </div>
                    </div>
                  `;
                }),
              )
              .join("")}
          </div>
        </div>
      `;
    })
    .join("")}</div>`;
}

function renderHistoryCalendar(container: HTMLElement): void {
  const cal = buildMonthlyCalendarData(state.batches, state.people, state.calendarMonth);
  const blanks = Array.from(
    { length: cal.firstDayOfWeek },
    () => '<div class="tk-cal-cell is-empty"></div>',
  ).join("");

  const dayCells = cal.days
    .map((cell) => {
      const hasData = cell.batchCount > 0;
      const isSel = state.calendarSelectedDate === cell.date;
      return `
        <button type="button" class="tk-cal-cell ${hasData ? "has-data" : ""} ${isSel ? "is-selected" : ""}" data-cal-date="${escapeHtml(cell.date)}">
          <div class="tk-cal-day-num">
            <span>${cell.day}</span>
            ${cell.hasUnpaid ? '<span class="tk-cal-dot" title="当日有未结清"></span>' : ""}
          </div>
          ${
            hasData
              ? `
                <div>
                  <div class="tk-cal-spend">${formatYuan(cell.totalSpend)}</div>
                  ${cell.mySpend > 0 ? `<div class="tk-cal-my">我 ${formatYuan(cell.mySpend)}</div>` : ""}
                </div>
              `
              : ""
          }
        </button>
      `;
    })
    .join("");

  const selectedDateBatches = state.calendarSelectedDate
    ? getBatchesForDate(state.calendarSelectedDate).filter((b) => b.items.length > 0)
    : [];

  container.innerHTML = `
    <div class="tk-cal-layout">
      <div class="tk-card">
        <div class="tk-cal-header">
          <button type="button" class="tk-ghost-btn" data-cal-nav="-1">← 上月</button>
          <div class="tk-cal-month-title">${cal.year} 年 ${cal.month} 月</div>
          <button type="button" class="tk-ghost-btn" data-cal-nav="1">下月 →</button>
        </div>
        <div class="tk-cal-weekdays">
          <span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span>
        </div>
        <div class="tk-cal-grid">${blanks}${dayCells}</div>
      </div>

      <div style="display:flex; flex-direction:column; gap:14px;">
        <div class="tk-card">
          <div class="tk-section-head">
            <h3 class="tk-card-title">本月常点 Top 榜</h3>
            <span style="font-size:12px; color:var(--c-label-3);">${cal.monthBatchCount} 单</span>
          </div>
          ${
            cal.topDishes.length === 0
              ? '<div class="tk-empty">本月暂无消费记录</div>'
              : `<div class="tk-top-dishes">${cal.topDishes
                  .map(
                    (d, idx) => `
                  <div class="tk-top-dish-row">
                    <span>${idx + 1}. ${escapeHtml(d.dishName)}</span>
                    <span style="font-family:var(--font-mono); font-size:12px; color:var(--c-label-2);">${d.count}份 · ${formatYuan(d.totalSpend)}</span>
                  </div>
                `,
                  )
                  .join("")}</div>`
          }
        </div>

        ${
          state.calendarSelectedDate
            ? `
          <div class="tk-card">
            <div class="tk-section-head">
              <h3 class="tk-card-title">${escapeHtml(state.calendarSelectedDate)} 明细</h3>
              <button type="button" class="tk-text-btn" data-cal-goto-order="${escapeHtml(state.calendarSelectedDate)}">去这天点餐 →</button>
            </div>
            ${
              selectedDateBatches.length === 0
                ? '<div class="tk-empty">该日无点餐记录</div>'
                : selectedDateBatches
                    .map((b) => {
                      const sp = computeBatchSplit(b, state.people);
                      return `
                        <div class="tk-record-row" style="margin-bottom:6px;">
                          <div>
                            <div class="tk-record-dish">${escapeHtml(b.mealLabel)} · ${escapeHtml(b.shopName)}</div>
                            <div class="tk-record-date">${sp.participantCount} 人 · ${sp.totalQty} 份</div>
                          </div>
                          <div style="display:flex; align-items:center; gap:8px;">
                            <strong style="font-family:var(--font-mono);">${formatYuan(sp.actualTotal)}</strong>
                            <button type="button" class="tk-text-btn" data-action="jump-edit-batch" data-batch-id="${escapeHtml(b.id)}">查看</button>
                          </div>
                        </div>
                      `;
                    })
                    .join("")
            }
          </div>
        `
            : ""
        }
      </div>
    </div>
  `;
}

export function renderManage(): void {
  const shopSelect = document.getElementById("manage-shop-select") as HTMLSelectElement | null;
  const shop = getManageShop();
  if (shopSelect) {
    shopSelect.innerHTML = state.shops
      .map(
        (s) =>
          `<option value="${escapeHtml(s.id)}" ${s.id === shop.id ? "selected" : ""}>${escapeHtml(s.name)} (${s.dishes.length}道菜)</option>`,
      )
      .join("");
  }

  const dishListEl = document.getElementById("manage-dish-list");
  if (dishListEl) {
    const q = state.manageSearch.trim().toLowerCase();
    const list = q
      ? shop.dishes.filter(
          (d) => d.name.toLowerCase().includes(q) || d.category.toLowerCase().includes(q),
        )
      : shop.dishes;

    if (list.length === 0) {
      dishListEl.innerHTML =
        '<div class="tk-empty">当前店铺暂无匹配菜品，点击「+ 新增菜品」添加</div>';
    } else {
      dishListEl.innerHTML = list
        .map((d) => {
          const specText = d.specs.map((s) => `${s.name}:¥${toNumericPrice(s.price)}`).join(" / ");
          return `
            <div class="tk-manage-dish-row">
              <div>
                <div class="tk-record-dish">
                  ${d.pinned ? "★ " : ""}${escapeHtml(d.name)}
                  <span class="tk-pill-tag" style="margin-left:6px;">${escapeHtml(d.category)}</span>
                </div>
                <div class="tk-record-date">${escapeHtml(specText)}</div>
              </div>
              <div class="tk-btn-group">
                <button type="button" class="tk-ghost-btn" data-manage-pin-dish="${escapeHtml(d.id)}">${d.pinned ? "取消置顶" : "置顶"}</button>
                <button type="button" class="tk-ghost-btn" data-manage-edit-dish="${escapeHtml(d.id)}">编辑</button>
                <button type="button" class="tk-ghost-btn danger" data-manage-del-dish="${escapeHtml(d.id)}">删除</button>
              </div>
            </div>
          `;
        })
        .join("");
    }
  }

  const peopleEl = document.getElementById("manage-people-list");
  if (peopleEl) {
    peopleEl.innerHTML = state.people
      .map(
        (p) => `
        <div class="tk-people-row">
          <div>
            <strong>${escapeHtml(p.name)}</strong>
            ${p.isSelf ? '<span class="tk-pill-tag" style="margin-left:6px;">自己 · 固定垫付</span>' : ""}
          </div>
          <div class="tk-btn-group">
            <button type="button" class="tk-ghost-btn" data-edit-person-id="${escapeHtml(p.id)}">编辑</button>
            <button type="button" class="tk-ghost-btn danger" data-delete-person-id="${escapeHtml(p.id)}">删除</button>
          </div>
        </div>
      `,
      )
      .join("");
  }
}

export function renderAllViews(): void {
  syncOrderUiModeDOM();
  renderBatchBar();
  renderPersonPills();
  renderShopPills();
  renderFrequentDishes();
  renderCategoryFilter();
  renderMenu();
  renderPlatformMenu();
  renderActiveBill();
  if (state.mainTab === "history") renderHistory();
  if (state.mainTab === "manage") renderManage();
}

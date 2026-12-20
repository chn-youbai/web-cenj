import "@/core/fonts";
import { initAppShell } from "@/core/shell";
import { fetchFromCloud, registerSyncToast, saveData, syncToCloud } from "./cloud-sync";
import { bindExportTemplateModalEvents } from "./export-template-modal";
import { getTodayDateString } from "./menu-data";
import {
  addDishLineToActiveBatch,
  adjustPersonDishDelta,
  applyImportedPayload,
  closeAllModals,
  closeModal,
  confirmAddDishFromSpecModal,
  confirmNewBatch,
  confirmSettleRange,
  copyFromHistoryBatch,
  copyWithFeedback,
  deleteBatchById,
  deleteDishFromManage,
  deleteManageShop,
  deletePersonById,
  executeConfirmAction,
  exportBackupJSON,
  exportToCSV,
  importBackupJSONFile,
  importFromCSVFile,
  openCopyHistoryModal,
  openDishModal,
  openEditItemModal,
  openModal,
  openNewBatchModal,
  openPersonModal,
  openSettleRangeModal,
  openShopModal,
  openSpecModal,
  quickCopyBackup,
  resetAllData,
  restoreShaxianMenu,
  saveDishFromModal,
  saveEditedLineItem,
  savePersonFromModal,
  saveShopFromModal,
  selectSpecIndex,
  settleAllForPerson,
  showTakeoutToast,
  togglePinDish,
  updateSettleRangePreview,
} from "./modals";
import {
  renderActiveBill,
  renderAllViews,
  renderBatchBar,
  renderCategoryFilter,
  renderFrequentDishes,
  renderHistory,
  renderManage,
  renderMenu,
  renderPersonPills,
  renderPlatformMenu,
  renderShopPills,
  switchHistoryMode,
  switchMainTab,
  syncOrderUiModeDOM,
} from "./render";
import {
  buildGroupSplitText,
  buildMerchantOrderText,
  buildPersonHistoryText,
  buildPersonUnpaidBillText,
  buildTotalUnpaidBillText,
  computeBatchSplit,
  inferDiscountFromActualPaid,
  toNumericPrice,
} from "./settlement";
import { getActiveBatch, getActiveShop, loadData, setOrderUiMode, state } from "./store";
import type { HistoryMode, MainTab, OrderUiMode } from "./types";

function shiftYearMonth(ym: string, deltaMonths: number): string {
  const [yStr, mStr] = ym.split("-");
  const y = Number.parseInt(yStr || "", 10) || new Date().getFullYear();
  const m = Number.parseInt(mStr || "", 10) || new Date().getMonth() + 1;
  const d = new Date(y, m - 1 + deltaMonths, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function handleDishClick(dishId: string, forceModal = false): void {
  const shop = getActiveShop();
  const dish = shop.dishes.find((d) => d.id === dishId);
  if (!dish) return;

  if (!forceModal && dish.specs.length === 1) {
    const spec = dish.specs[0];
    if (spec) {
      addDishLineToActiveBatch({
        dishId: dish.id,
        dishName: dish.name,
        specName: spec.name === "标配" ? "" : spec.name,
        unitPrice: spec.price,
        quantity: 1,
        remark: "",
      });
      return;
    }
  }
  openSpecModal(dish.id);
}

function copyActiveMerchantOrder(): void {
  const batch = getActiveBatch();
  if (!batch || batch.items.length === 0) {
    showTakeoutToast("当前拼单还没有菜品");
    return;
  }
  const text = buildMerchantOrderText(batch, state.exportTemplates);
  void copyWithFeedback(text, "已复制给店家的合并下单清单");
}

function copyActiveGroupSplit(): void {
  const batch = getActiveBatch();
  if (!batch || batch.items.length === 0) {
    showTakeoutToast("当前拼单还没有菜品");
    return;
  }
  const text = buildGroupSplitText(batch, state.people, state.exportTemplates);
  void copyWithFeedback(text, "已复制群内分账明细");
}

let suppressScrollSpyUntil = 0;

function bindEvents(): void {
  // UI Mode Switcher ("纸感清单" vs "平台点餐")
  document.getElementById("tkUiModeToggle")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-ui-mode]");
    const mode = btn?.dataset.uiMode as OrderUiMode | undefined;
    if (!mode || (mode !== "paper" && mode !== "platform")) return;
    setOrderUiMode(mode);
    if (state.mainTab !== "order") {
      switchMainTab("order");
    } else {
      renderAllViews();
    }
    showTakeoutToast(mode === "platform" ? "已切换至「平台点餐」界面" : "已切换至「纸感清单」界面");
  });

  // Main tab switcher
  for (const btn of document.querySelectorAll<HTMLElement>("[data-main-tab]")) {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.mainTab as MainTab | undefined;
      if (tab) switchMainTab(tab);
    });
  }

  // Cloud sync badge
  document.getElementById("cloud-sync-badge")?.addEventListener("click", () => {
    if (state.dirty) {
      void syncToCloud(true);
    } else {
      void fetchFromCloud(renderAllViews, true).then((ok) => {
        if (ok) showTakeoutToast("已从云端同步最新账本");
      });
    }
  });

  // Date & Batch bar
  document.getElementById("order-date-picker")?.addEventListener("change", (e) => {
    const val = (e.target as HTMLInputElement).value;
    if (!val) return;
    state.selectedDate = val;
    state.activeBatchId = "";
    renderBatchBar();
    renderPersonPills();
    renderPlatformMenu();
    renderActiveBill();
  });

  document.getElementById("btnTodayDate")?.addEventListener("click", () => {
    state.selectedDate = getTodayDateString();
    state.activeBatchId = "";
    renderBatchBar();
    renderPersonPills();
    renderPlatformMenu();
    renderActiveBill();
  });

  document.getElementById("btnNewBatch")?.addEventListener("click", openNewBatchModal);
  document.getElementById("btnOpenCopyHistory")?.addEventListener("click", openCopyHistoryModal);

  document.getElementById("batch-pills-container")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-select-batch-id]");
    const batchId = btn?.dataset.selectBatchId;
    if (!batchId) return;
    state.activeBatchId = batchId;
    const batch = getActiveBatch();
    if (batch && state.shops.some((s) => s.id === batch.shopId)) {
      state.activeShopId = batch.shopId;
    }
    renderBatchBar();
    renderPersonPills();
    renderShopPills();
    renderFrequentDishes();
    renderCategoryFilter();
    renderMenu();
    renderPlatformMenu();
    renderActiveBill();
  });

  // Person pills
  document
    .getElementById("btnOpenAddPersonTop")
    ?.addEventListener("click", () => openPersonModal());
  document.getElementById("person-pill-container")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-person-id]");
    const id = btn?.dataset.personId;
    if (!id) return;
    state.selectedPersonId = id;
    renderPersonPills();
    renderPlatformMenu();
  });

  // Shop pills
  document.getElementById("order-shop-pills")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-order-shop-id]");
    const shopId = btn?.dataset.orderShopId;
    if (!shopId) return;
    state.activeShopId = shopId;
    state.activeCategory = "全部";
    state.platformActiveCat = "";
    const activeBatch = getActiveBatch();
    if (activeBatch && activeBatch.items.length === 0) {
      const shop = getActiveShop();
      activeBatch.shopId = shop.id;
      activeBatch.shopName = shop.name;
      saveData();
    }
    renderShopPills();
    renderFrequentDishes();
    renderCategoryFilter();
    renderMenu();
    renderPlatformMenu();
    renderActiveBill();
  });

  // Free quick entry toggle & submit
  document.getElementById("btnToggleFreeEntry")?.addEventListener("click", () => {
    const form = document.getElementById("quick-free-form");
    if (!form) return;
    form.hidden = !form.hidden;
    if (!form.hidden) {
      (document.getElementById("free-dish-name") as HTMLInputElement | null)?.focus();
    }
  });

  document.getElementById("quick-free-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const nameEl = document.getElementById("free-dish-name") as HTMLInputElement | null;
    const priceEl = document.getElementById("free-dish-price") as HTMLInputElement | null;
    const remarkEl = document.getElementById("free-dish-remark") as HTMLInputElement | null;
    const dishName = nameEl?.value.trim() ?? "";
    const unitPrice = toNumericPrice(priceEl?.value);
    if (!dishName || unitPrice < 0) return;

    addDishLineToActiveBatch({
      dishName,
      specName: "",
      unitPrice,
      quantity: 1,
      remark: remarkEl?.value.trim() ?? "",
    });
    if (nameEl) nameEl.value = "";
    if (priceEl) priceEl.value = "";
    if (remarkEl) remarkEl.value = "";
  });

  // Dish search & category filter
  document.getElementById("dish-search-input")?.addEventListener("input", (e) => {
    state.searchQuery = (e.target as HTMLInputElement).value.trim();
    renderMenu();
    renderPlatformMenu();
  });

  document.getElementById("frequent-dishes-container")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-quick-dish-id]");
    const dishId = btn?.dataset.quickDishId;
    if (dishId) handleDishClick(dishId, false);
  });

  document.getElementById("category-filter-container")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-category]");
    const cat = btn?.dataset.category;
    if (!cat) return;
    state.activeCategory = cat;
    renderCategoryFilter();
    renderMenu();
  });

  document.getElementById("dish-grid-container")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const modalBtn = target.closest<HTMLElement>("[data-dish-modal-id]");
    if (modalBtn?.dataset.dishModalId) {
      handleDishClick(modalBtn.dataset.dishModalId, true);
      return;
    }

    const card = target.closest<HTMLElement>("[data-dish-card-id]");
    const dishId = card?.dataset.dishCardId;
    if (dishId) {
      handleDishClick(dishId, false);
    }
  });

  // Platform mode: left category rail jump
  document.getElementById("platform-cat-rail")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-plat-cat]");
    const catKey = btn?.dataset.platCat;
    if (!catKey) return;
    state.platformActiveCat = catKey;
    suppressScrollSpyUntil = Date.now() + 650;
    for (const b of document.querySelectorAll<HTMLElement>("#platform-cat-rail [data-plat-cat]")) {
      b.classList.toggle("active", b.dataset.platCat === catKey);
    }
    const streamEl = document.getElementById("platform-dish-stream");
    const targetSection = Array.from(
      document.querySelectorAll<HTMLElement>("#platform-dish-stream [data-cat-section]"),
    ).find((el) => el.dataset.catSection === catKey);
    if (targetSection && streamEl) {
      if (streamEl.scrollHeight > streamEl.clientHeight + 20) {
        streamEl.scrollTo({
          top: Math.max(0, targetSection.offsetTop - streamEl.offsetTop - 8),
          behavior: "smooth",
        });
      } else {
        targetSection.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  });

  // Platform mode: in-place +/- stepper, 选规格/备注, or tap dish item
  document.getElementById("platform-dish-stream")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const deltaBtn = target.closest<HTMLElement>("[data-plat-delta]");
    if (deltaBtn?.dataset.platDishId) {
      const delta = Number.parseInt(deltaBtn.dataset.platDelta || "0", 10);
      if (delta !== 0) {
        adjustPersonDishDelta(deltaBtn.dataset.platDishId, delta);
      }
      return;
    }

    const modalBtn = target.closest<HTMLElement>("[data-dish-modal-id]");
    if (modalBtn?.dataset.dishModalId) {
      handleDishClick(modalBtn.dataset.dishModalId, true);
      return;
    }

    const itemCard = target.closest<HTMLElement>("[data-plat-item-id]");
    const dishId = itemCard?.dataset.platItemId;
    if (dishId) {
      handleDishClick(dishId, false);
    }
  });

  // Platform mode scroll-spy helper
  let spyRaf = 0;
  const runPlatformScrollSpy = () => {
    spyRaf = 0;
    if (
      state.mainTab !== "order" ||
      state.orderUiMode !== "platform" ||
      Date.now() < suppressScrollSpyUntil
    ) {
      return;
    }
    const streamEl = document.getElementById("platform-dish-stream");
    const sections = document.querySelectorAll<HTMLElement>(
      "#platform-dish-stream [data-cat-section]",
    );
    if (!streamEl || sections.length === 0) return;

    const streamRect = streamEl.getBoundingClientRect();
    const useInternalScroll = streamEl.scrollHeight > streamEl.clientHeight + 20;
    const threshold = useInternalScroll ? streamRect.top + 60 : 150;

    let activeKey = sections[0]?.dataset.catSection ?? "";
    for (const sec of sections) {
      if (sec.getBoundingClientRect().top <= threshold) {
        activeKey = sec.dataset.catSection ?? activeKey;
      }
    }
    if (activeKey && activeKey !== state.platformActiveCat) {
      state.platformActiveCat = activeKey;
      for (const b of document.querySelectorAll<HTMLElement>(
        "#platform-cat-rail [data-plat-cat]",
      )) {
        b.classList.toggle("active", b.dataset.platCat === activeKey);
      }
    }
  };

  const scheduleScrollSpy = () => {
    if (!spyRaf) {
      spyRaf = window.requestAnimationFrame(runPlatformScrollSpy);
    }
  };
  document.getElementById("platform-dish-stream")?.addEventListener("scroll", scheduleScrollSpy, {
    passive: true,
  });
  window.addEventListener("scroll", scheduleScrollSpy, { passive: true });

  // Right panel: bill items stepper, edit, delete
  document.getElementById("batch-items-container")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    const batch = getActiveBatch();
    if (!target || !batch) return;

    const stepBtn = target.closest<HTMLElement>("[data-qty-delta]");
    if (stepBtn?.dataset.itemId) {
      const delta = Number.parseInt(stepBtn.dataset.qtyDelta || "0", 10);
      const item = batch.items.find((it) => it.id === stepBtn.dataset.itemId);
      if (item) {
        const nextQty = item.quantity + delta;
        if (nextQty <= 0) {
          batch.items = batch.items.filter((it) => it.id !== item.id);
        } else {
          item.quantity = nextQty;
        }
        batch.updatedAt = new Date().toISOString();
        saveData();
        renderAllViews();
      }
      return;
    }

    const delBtn = target.closest<HTMLElement>("[data-del-item-id]");
    if (delBtn?.dataset.delItemId) {
      batch.items = batch.items.filter((it) => it.id !== delBtn.dataset.delItemId);
      batch.updatedAt = new Date().toISOString();
      saveData();
      renderAllViews();
      showTakeoutToast("已移除该菜品");
      return;
    }

    const editMain = target.closest<HTMLElement>("[data-edit-item-id]");
    if (editMain?.dataset.editItemId) {
      openEditItemModal(editMain.dataset.editItemId);
    }
  });

  // Delete / Clear active batch
  document.getElementById("btnDeleteActiveBatch")?.addEventListener("click", () => {
    const batch = getActiveBatch();
    if (!batch) {
      showTakeoutToast("当前没有可清空的拼单");
      return;
    }
    deleteBatchById(batch.id);
  });

  // Fee / Discount / Actual Paid inputs
  const onFeeChange = () => {
    const batch = getActiveBatch();
    if (!batch) return;
    const pkg = Math.max(
      0,
      toNumericPrice((document.getElementById("fee-packaging") as HTMLInputElement | null)?.value),
    );
    const del = Math.max(
      0,
      toNumericPrice((document.getElementById("fee-delivery") as HTMLInputElement | null)?.value),
    );
    const disc = Math.max(
      0,
      toNumericPrice((document.getElementById("fee-discount") as HTMLInputElement | null)?.value),
    );
    batch.packagingFee = pkg;
    batch.deliveryFee = del;
    batch.discountAmount = disc;
    batch.updatedAt = new Date().toISOString();
    saveData();
    renderActiveBill();
    renderBatchBar();
  };

  document.getElementById("fee-packaging")?.addEventListener("input", onFeeChange);
  document.getElementById("fee-delivery")?.addEventListener("input", onFeeChange);
  document.getElementById("fee-discount")?.addEventListener("input", onFeeChange);

  document.getElementById("fee-actual-paid")?.addEventListener("change", (e) => {
    const batch = getActiveBatch();
    if (!batch || batch.items.length === 0) return;
    const raw = (e.target as HTMLInputElement).value.trim();
    if (raw === "") return;
    const actualPaid = Math.max(0, toNumericPrice(raw));
    const split = computeBatchSplit(batch, state.people);
    const inferred = inferDiscountFromActualPaid(
      split.foodSubtotal,
      batch.packagingFee,
      batch.deliveryFee,
      actualPaid,
    );
    batch.discountAmount = inferred.discountAmount;
    batch.deliveryFee = inferred.deliveryFee;
    batch.updatedAt = new Date().toISOString();
    saveData();
    renderActiveBill();
    renderBatchBar();
    showTakeoutToast(`已按实付 ¥${actualPaid.toFixed(2)} 自动折算分摊`);
  });

  // Copy buttons
  document.getElementById("btnCopyMerchant")?.addEventListener("click", copyActiveMerchantOrder);
  document.getElementById("btnCopyGroupSplit")?.addEventListener("click", copyActiveGroupSplit);
  document
    .getElementById("btnMobileCopyMerchant")
    ?.addEventListener("click", copyActiveMerchantOrder);
  document.getElementById("btnMobileJumpBill")?.addEventListener("click", () => {
    if (state.orderUiMode === "platform") {
      state.mobileCartOpen = !state.mobileCartOpen;
      syncOrderUiModeDOM();
    } else {
      document.getElementById("order-bill-panel")?.scrollIntoView({ behavior: "smooth" });
    }
  });
  document.getElementById("mobile-bar-trigger")?.addEventListener("click", () => {
    if (state.orderUiMode === "platform") {
      state.mobileCartOpen = !state.mobileCartOpen;
      syncOrderUiModeDOM();
    } else {
      document.getElementById("order-bill-panel")?.scrollIntoView({ behavior: "smooth" });
    }
  });
  document.getElementById("btnCloseMobileCart")?.addEventListener("click", () => {
    state.mobileCartOpen = false;
    syncOrderUiModeDOM();
  });
  document.getElementById("mobile-cart-backdrop")?.addEventListener("click", () => {
    state.mobileCartOpen = false;
    syncOrderUiModeDOM();
  });

  // TAB 2: History & Stats
  document.getElementById("btnCopyTotalUnpaid")?.addEventListener("click", () => {
    const { summary, totalAllUnpaid, count } = buildTotalUnpaidBillText(
      state.batches,
      state.people,
      getTodayDateString(),
      state.exportTemplates,
    );
    if (count === 0) {
      showTakeoutToast("所有他人账单已全部结清 🎉");
      return;
    }
    void copyWithFeedback(summary, `已复制总催收单（共 ¥${totalAllUnpaid.toFixed(2)}）`);
  });

  for (const btn of document.querySelectorAll<HTMLElement>("[data-history-mode]")) {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.historyMode as HistoryMode | undefined;
      if (mode) switchHistoryMode(mode);
    });
  }

  document.getElementById("only-unpaid-check")?.addEventListener("change", (e) => {
    state.onlyUnpaid = (e.target as HTMLInputElement).checked;
    renderHistory();
  });

  document.getElementById("btnExportCsv")?.addEventListener("click", exportToCSV);
  document.getElementById("btnExportBackupJsonTop")?.addEventListener("click", exportBackupJSON);

  document.getElementById("history-content-container")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;

    const toggleBtn = target.closest<HTMLElement>("[data-toggle-item-id]");
    if (toggleBtn?.dataset.toggleBatchId && toggleBtn.dataset.toggleItemId) {
      const batch = state.batches.find((b) => b.id === toggleBtn.dataset.toggleBatchId);
      const item = batch?.items.find((it) => it.id === toggleBtn.dataset.toggleItemId);
      if (batch && item) {
        item.isSettled = !item.isSettled;
        batch.updatedAt = new Date().toISOString();
        saveData();
        renderHistory();
        showTakeoutToast(item.isSettled ? "已标记为结清" : "已重置为未结");
      }
      return;
    }

    const calNav = target.closest<HTMLElement>("[data-cal-nav]");
    if (calNav?.dataset.calNav) {
      state.calendarMonth = shiftYearMonth(
        state.calendarMonth,
        Number.parseInt(calNav.dataset.calNav, 10) || 0,
      );
      state.calendarSelectedDate = "";
      renderHistory();
      return;
    }

    const calDate = target.closest<HTMLElement>("[data-cal-date]");
    if (calDate?.dataset.calDate) {
      state.calendarSelectedDate = calDate.dataset.calDate;
      renderHistory();
      return;
    }

    const gotoDate = target.closest<HTMLElement>("[data-cal-goto-order]");
    if (gotoDate?.dataset.calGotoOrder) {
      state.selectedDate = gotoDate.dataset.calGotoOrder;
      state.activeBatchId = "";
      switchMainTab("order");
      return;
    }

    const actionEl = target.closest<HTMLElement>("[data-action]");
    const action = actionEl?.dataset.action;
    if (!action || !actionEl) return;

    if (action === "settle-all") {
      const name = decodeURIComponent(actionEl.dataset.personName ?? "");
      if (name) settleAllForPerson(name);
    } else if (action === "settle-range") {
      const name = decodeURIComponent(actionEl.dataset.personName ?? "");
      if (name) openSettleRangeModal(name);
    } else if (action === "copy-person-debt") {
      const name = decodeURIComponent(actionEl.dataset.personName ?? "");
      if (name) {
        const res = buildPersonUnpaidBillText(
          state.batches,
          state.people,
          name,
          getTodayDateString(),
          state.exportTemplates,
        );
        if (res.count === 0) {
          showTakeoutToast(`【${name}】当前无未结账单`);
        } else {
          void copyWithFeedback(
            res.text,
            `已复制【${name}】催收单（¥${res.totalUnpaid.toFixed(2)}）`,
          );
        }
      }
    } else if (action === "copy-person-history") {
      const name = decodeURIComponent(actionEl.dataset.personName ?? "");
      if (name) {
        const text = buildPersonHistoryText(
          state.batches,
          state.people,
          name,
          state.exportTemplates,
        );
        if (text) void copyWithFeedback(text, `已复制【${name}】消费明细`);
      }
    } else if (action === "jump-edit-batch") {
      const batchId = actionEl.dataset.batchId;
      const batch = state.batches.find((b) => b.id === batchId);
      if (batch) {
        state.selectedDate = batch.date;
        state.activeBatchId = batch.id;
        if (state.shops.some((s) => s.id === batch.shopId)) {
          state.activeShopId = batch.shopId;
        }
        switchMainTab("order");
      }
    } else if (action === "copy-batch-group") {
      const batch = state.batches.find((b) => b.id === actionEl.dataset.batchId);
      if (batch) {
        void copyWithFeedback(
          buildGroupSplitText(batch, state.people, state.exportTemplates),
          "已复制该单分账明细",
        );
      }
    } else if (action === "delete-batch") {
      if (actionEl.dataset.batchId) deleteBatchById(actionEl.dataset.batchId);
    }
  });

  // TAB 3: Manage Shops, Dishes, People, Backup
  document.getElementById("manage-shop-select")?.addEventListener("change", (e) => {
    state.manageShopId = (e.target as HTMLSelectElement).value;
    renderManage();
  });

  document.getElementById("manage-dish-search")?.addEventListener("input", (e) => {
    state.manageSearch = (e.target as HTMLInputElement).value;
    renderManage();
  });

  document.getElementById("btnAddShop")?.addEventListener("click", () => openShopModal());
  document.getElementById("btnEditShop")?.addEventListener("click", () => {
    openShopModal(state.manageShopId);
  });
  document.getElementById("btnDeleteShop")?.addEventListener("click", deleteManageShop);
  document.getElementById("btnRestoreShaxian")?.addEventListener("click", restoreShaxianMenu);
  document.getElementById("btnOpenAddDish")?.addEventListener("click", () => openDishModal());

  document.getElementById("manage-dish-list")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const pinBtn = target.closest<HTMLElement>("[data-manage-pin-dish]");
    if (pinBtn?.dataset.managePinDish) {
      togglePinDish(pinBtn.dataset.managePinDish);
      return;
    }
    const editBtn = target.closest<HTMLElement>("[data-manage-edit-dish]");
    if (editBtn?.dataset.manageEditDish) {
      openDishModal(editBtn.dataset.manageEditDish);
      return;
    }
    const delBtn = target.closest<HTMLElement>("[data-manage-del-dish]");
    if (delBtn?.dataset.manageDelDish) {
      deleteDishFromManage(delBtn.dataset.manageDelDish);
    }
  });

  document
    .getElementById("btnOpenAddPersonManage")
    ?.addEventListener("click", () => openPersonModal());
  document.getElementById("manage-people-list")?.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const editBtn = target.closest<HTMLElement>("[data-edit-person-id]");
    if (editBtn?.dataset.editPersonId) {
      openPersonModal(editBtn.dataset.editPersonId);
      return;
    }
    const delBtn = target.closest<HTMLElement>("[data-delete-person-id]");
    if (delBtn?.dataset.deletePersonId) {
      deletePersonById(delBtn.dataset.deletePersonId);
    }
  });

  document.getElementById("btnSyncCloudManual")?.addEventListener("click", () => {
    void syncToCloud(true);
  });
  document.getElementById("btnPullCloudForce")?.addEventListener("click", () => {
    void fetchFromCloud(renderAllViews, true).then((ok) => {
      if (ok) showTakeoutToast("已从云端覆盖拉取最新数据");
    });
  });
  document.getElementById("btnQuickCopyBackup")?.addEventListener("click", quickCopyBackup);
  document.getElementById("btnOpenQuickPaste")?.addEventListener("click", () => {
    const ta = document.getElementById("quick-paste-text") as HTMLTextAreaElement | null;
    if (ta) ta.value = "";
    openModal("quick-paste-modal");
  });
  document.getElementById("btnExportBackupJson")?.addEventListener("click", exportBackupJSON);
  document.getElementById("import-json-file")?.addEventListener("change", (e) => {
    importBackupJSONFile(e.target as HTMLInputElement);
  });
  document.getElementById("import-csv-file")?.addEventListener("change", (e) => {
    importFromCSVFile(e.target as HTMLInputElement);
  });
  document.getElementById("btnResetInitial")?.addEventListener("click", resetAllData);

  // Modals: Spec, Edit Item, New Batch, Copy History, Settle Range, Dish, Shop, Person, Confirm, Backup
  document.getElementById("modal-specs-container")?.addEventListener("click", (e) => {
    const opt = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-spec-index]");
    if (opt?.dataset.specIndex !== undefined) {
      selectSpecIndex(Number.parseInt(opt.dataset.specIndex, 10) || 0);
    }
  });
  document
    .getElementById("btnConfirmAddDish")
    ?.addEventListener("click", confirmAddDishFromSpecModal);

  document.getElementById("edit-item-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    saveEditedLineItem();
  });

  document.getElementById("meal-preset-chips")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-meal-preset]");
    const input = document.getElementById("new-batch-meal") as HTMLInputElement | null;
    if (btn?.dataset.mealPreset && input) {
      input.value = btn.dataset.mealPreset;
    }
  });
  document.getElementById("new-batch-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    confirmNewBatch();
  });

  document.getElementById("copy-history-list")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-copy-from-batch]");
    if (btn?.dataset.copyFromBatch) {
      copyFromHistoryBatch(btn.dataset.copyFromBatch);
    }
  });

  document
    .getElementById("settle-range-start")
    ?.addEventListener("change", updateSettleRangePreview);
  document.getElementById("settle-range-end")?.addEventListener("change", updateSettleRangePreview);
  document.getElementById("settle-range-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    confirmSettleRange();
  });

  document.getElementById("dish-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    saveDishFromModal();
  });

  document.getElementById("shop-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    saveShopFromModal();
  });

  document.getElementById("person-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    savePersonFromModal();
  });

  document
    .getElementById("confirm-modal-action-btn")
    ?.addEventListener("click", executeConfirmAction);

  document.getElementById("btnCopyAgainBackup")?.addEventListener("click", () => {
    const ta = document.getElementById("quick-backup-text") as HTMLTextAreaElement | null;
    if (ta?.value) void copyWithFeedback(ta.value, "已再次复制备份代码");
  });

  document.getElementById("btnPasteClipboard")?.addEventListener("click", async () => {
    try {
      const text = await navigator.clipboard.readText();
      const ta = document.getElementById("quick-paste-text") as HTMLTextAreaElement | null;
      if (ta && text) ta.value = text;
    } catch {
      showTakeoutToast("请手动长按粘贴");
    }
  });

  const handleApplyPaste = (mode: "merge" | "overwrite") => {
    const ta = document.getElementById("quick-paste-text") as HTMLTextAreaElement | null;
    const rawText = ta?.value.trim() ?? "";
    if (!rawText) {
      showTakeoutToast("请先粘贴备份代码");
      return;
    }
    try {
      const parsed = JSON.parse(rawText);
      if (applyImportedPayload(parsed, mode)) {
        closeModal("quick-paste-modal");
      }
    } catch {
      showTakeoutToast("JSON 格式错误，请检查是否完整复制");
    }
  };
  document
    .getElementById("btnApplyPasteMerge")
    ?.addEventListener("click", () => handleApplyPaste("merge"));
  document
    .getElementById("btnApplyPasteOverwrite")
    ?.addEventListener("click", () => handleApplyPaste("overwrite"));

  // Universal modal close & backdrop click & Escape
  for (const btn of document.querySelectorAll<HTMLElement>("[data-close-modal]")) {
    btn.addEventListener("click", () => {
      const id = btn.dataset.closeModal;
      if (id) closeModal(id);
    });
  }

  for (const backdrop of document.querySelectorAll<HTMLElement>(".tk-modal-backdrop")) {
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) closeModal(backdrop.id);
    });
  }

  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeAllModals();
      if (state.mobileCartOpen) {
        state.mobileCartOpen = false;
        syncOrderUiModeDOM();
      }
    }
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !state.dirty) {
      void fetchFromCloud(renderAllViews, false);
    }
  });
}

function init(): void {
  initAppShell({ activePage: "takeout" });
  registerSyncToast(showTakeoutToast);
  loadData();
  bindEvents();
  bindExportTemplateModalEvents();
  switchMainTab("order");
  void fetchFromCloud(renderAllViews, false);
}

init();

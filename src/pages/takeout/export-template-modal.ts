import { escapeHtml } from "@/core/dom";
import { saveData } from "./cloud-sync";
import {
  EXPORT_TEMPLATE_META,
  type ExportTemplateConfig,
  type ExportTemplateKey,
  type ExportTemplateSettings,
  cloneExportTemplates,
  createDefaultExportTemplates,
} from "./export-templates";
import { getTodayDateString } from "./menu-data";
import { closeModal, openModal, showTakeoutToast } from "./modals";
import {
  buildGroupSplitText,
  buildMerchantOrderText,
  buildPersonHistoryText,
  buildPersonUnpaidBillText,
  buildTotalUnpaidBillText,
  calculatePersonLedgers,
} from "./settlement";
import { getActiveBatch, state } from "./store";
import type { OrderBatch, PersonItem } from "./types";

const SAMPLE_PEOPLE: PersonItem[] = [
  { id: "sample-p1", name: "自己", isSelf: true },
  { id: "sample-p2", name: "嘉豪" },
  { id: "sample-p3", name: "明辉" },
];

const SAMPLE_BATCH: OrderBatch = {
  id: "sample-batch",
  date: "2026-12-20",
  weekday: "星期日",
  mealLabel: "午餐",
  shopId: "shop-1991",
  shopName: "1991 韩式炸鸡",
  packagingFee: 2,
  deliveryFee: 4,
  discountAmount: 10,
  note: "麻烦少放辣，附带番茄酱",
  createdAt: "2026-12-20T04:00:00Z",
  updatedAt: "2026-12-20T04:00:00Z",
  items: [
    {
      id: "sample-it1",
      personId: "sample-p1",
      personName: "自己",
      dishName: "双拼无骨炸鸡",
      specName: "8大块+4年糕",
      unitPrice: 16,
      quantity: 1,
      remark: "甜辣+芝士",
      isSettled: true,
      createdAt: "2026-12-20T04:01:00Z",
    },
    {
      id: "sample-it2",
      personId: "sample-p2",
      personName: "嘉豪",
      dishName: "经典3件套",
      specName: "经典鸡腿堡+粗薯条120g+可乐小瓶",
      unitPrice: 15,
      quantity: 1,
      remark: "可乐冷饮",
      isSettled: false,
      createdAt: "2026-12-20T04:02:00Z",
    },
    {
      id: "sample-it3",
      personId: "sample-p3",
      personName: "明辉",
      dishName: "香辣鸡腿堡",
      specName: "单堡 (买2送1)",
      unitPrice: 9,
      quantity: 2,
      remark: "",
      isSettled: false,
      createdAt: "2026-12-20T04:03:00Z",
    },
  ],
};

let draftTemplates: ExportTemplateSettings = createDefaultExportTemplates();
let activeKey: ExportTemplateKey = "merchant";

function byEl<T extends HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

function getPreviewSource(): {
  batch: OrderBatch;
  batches: readonly OrderBatch[];
  people: readonly PersonItem[];
  isReal: boolean;
} {
  const active = getActiveBatch();
  const hasRealActive = Boolean(active && active.items.length > 0);
  const hasRealBatches = state.batches.some((b) => b.items.length > 0);

  if (activeKey === "merchant" || activeKey === "groupSplit") {
    if (hasRealActive && active) {
      return { batch: active, batches: state.batches, people: state.people, isReal: true };
    }
    return {
      batch: SAMPLE_BATCH,
      batches: [SAMPLE_BATCH],
      people: SAMPLE_PEOPLE,
      isReal: false,
    };
  }

  if (hasRealBatches) {
    return {
      batch: active ?? SAMPLE_BATCH,
      batches: state.batches,
      people: state.people,
      isReal: true,
    };
  }
  return {
    batch: SAMPLE_BATCH,
    batches: [SAMPLE_BATCH],
    people: SAMPLE_PEOPLE,
    isReal: false,
  };
}

function renderVarChips(key: ExportTemplateKey): void {
  const meta = EXPORT_TEMPLATE_META[key];
  const mapping: Array<[string, keyof typeof meta.variables, string]> = [
    ["tpl-vars-title", "title", "tpl-input-title"],
    ["tpl-vars-metaLine", "metaLine", "tpl-input-meta"],
    ["tpl-vars-itemLine", "itemLine", "tpl-input-item"],
    ["tpl-vars-footer", "footer", "tpl-input-footer"],
  ];

  for (const [containerId, fieldKey, targetInputId] of mapping) {
    const el = byEl(containerId);
    if (!el) continue;
    const vars = meta.variables[fieldKey];
    el.innerHTML = vars
      .map(
        (v) =>
          `<button type="button" class="tk-tpl-var-chip" data-insert-target="${targetInputId}" data-insert-token="${escapeHtml(v.token)}" title="点击插入 ${escapeHtml(v.token)}">${escapeHtml(v.label)}</button>`,
      )
      .join("");
  }
}

function readFormIntoDraft(): void {
  const cfg = draftTemplates[activeKey];
  cfg.showEmoji = Boolean(byEl<HTMLInputElement>("tpl-show-emoji")?.checked);
  cfg.showDivider = Boolean(byEl<HTMLInputElement>("tpl-show-divider")?.checked);
  cfg.showSpec = Boolean(byEl<HTMLInputElement>("tpl-show-spec")?.checked);
  cfg.showRemark = Boolean(byEl<HTMLInputElement>("tpl-show-remark")?.checked);
  cfg.showFeeBreakdown = Boolean(byEl<HTMLInputElement>("tpl-show-fee")?.checked);
  cfg.showSelfTag = Boolean(byEl<HTMLInputElement>("tpl-show-self")?.checked);
  cfg.showNote = Boolean(byEl<HTMLInputElement>("tpl-show-note")?.checked);
  cfg.showFooter = Boolean(byEl<HTMLInputElement>("tpl-show-footer")?.checked);
  cfg.title = byEl<HTMLTextAreaElement>("tpl-input-title")?.value ?? "";
  cfg.metaLine = byEl<HTMLTextAreaElement>("tpl-input-meta")?.value ?? "";
  cfg.divider = byEl<HTMLTextAreaElement>("tpl-input-divider")?.value ?? "";
  cfg.itemLine = byEl<HTMLTextAreaElement>("tpl-input-item")?.value ?? "";
  cfg.footer = byEl<HTMLTextAreaElement>("tpl-input-footer")?.value ?? "";
}

function populateFormFromDraft(key: ExportTemplateKey): void {
  activeKey = key;
  state.editingExportTemplateKey = key;
  const meta = EXPORT_TEMPLATE_META[key];
  const cfg: ExportTemplateConfig = draftTemplates[key];

  for (const btn of document.querySelectorAll<HTMLElement>("#tpl-type-tabs [data-tpl-key]")) {
    btn.classList.toggle("active", btn.dataset.tplKey === key);
    btn.setAttribute("aria-selected", String(btn.dataset.tplKey === key));
  }

  const desc = byEl("tpl-modal-desc");
  if (desc) desc.textContent = meta.desc;

  const setCheck = (id: string, val: boolean) => {
    const el = byEl<HTMLInputElement>(id);
    if (el) el.checked = val;
  };
  setCheck("tpl-show-emoji", cfg.showEmoji);
  setCheck("tpl-show-divider", cfg.showDivider);
  setCheck("tpl-show-spec", cfg.showSpec);
  setCheck("tpl-show-remark", cfg.showRemark);
  setCheck("tpl-show-fee", cfg.showFeeBreakdown);
  setCheck("tpl-show-self", cfg.showSelfTag);
  setCheck("tpl-show-note", cfg.showNote);
  setCheck("tpl-show-footer", cfg.showFooter);

  const feeWrap = byEl("tpl-wrap-fee");
  if (feeWrap) feeWrap.hidden = !meta.supportsFeeBreakdown;
  const selfWrap = byEl("tpl-wrap-self");
  if (selfWrap) selfWrap.hidden = !meta.supportsSelfTag;
  const noteWrap = byEl("tpl-wrap-note");
  if (noteWrap) noteWrap.hidden = !meta.supportsNote;

  const setVal = (id: string, val: string) => {
    const el = byEl<HTMLTextAreaElement>(id);
    if (el) el.value = val;
  };
  setVal("tpl-input-title", cfg.title);
  setVal("tpl-input-meta", cfg.metaLine);
  setVal("tpl-input-divider", cfg.divider);
  setVal("tpl-input-item", cfg.itemLine);
  setVal("tpl-input-footer", cfg.footer);

  renderVarChips(key);
  updatePreview();
}

// Older iOS versions lack field-sizing: content. Measure only after the dialog is visible.
function fitTemplateFields(): void {
  if (CSS.supports("field-sizing", "content")) return;
  for (const field of document.querySelectorAll<HTMLTextAreaElement>(".tk-tpl-editor textarea")) {
    if (!field.clientWidth) continue;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`;
  }
}

function updatePreview(): void {
  fitTemplateFields();
  const out = byEl("tpl-preview-output");
  const hint = byEl("tpl-preview-source");
  if (!out) return;

  const src = getPreviewSource();
  let text = "";
  let usedReal = src.isReal;

  if (activeKey === "merchant") {
    text = buildMerchantOrderText(src.batch, draftTemplates);
  } else if (activeKey === "groupSplit") {
    text = buildGroupSplitText(src.batch, src.people, draftTemplates);
  } else if (activeKey === "totalUnpaid") {
    const realRes = buildTotalUnpaidBillText(
      src.batches,
      src.people,
      getTodayDateString(),
      draftTemplates,
    );
    if (realRes.count > 0 || !src.isReal) {
      text = realRes.summary;
    } else {
      usedReal = false;
      text = buildTotalUnpaidBillText(
        [SAMPLE_BATCH],
        SAMPLE_PEOPLE,
        SAMPLE_BATCH.date,
        draftTemplates,
      ).summary;
    }
  } else {
    const unpaid = activeKey === "personUnpaid";
    const groups = calculatePersonLedgers(src.batches, src.people, unpaid);
    const target = groups.find((g) => !g.isSelf) ?? (unpaid ? undefined : groups[0]);
    usedReal = src.isReal && Boolean(target);
    const batches = usedReal ? src.batches : [SAMPLE_BATCH];
    const people = usedReal ? src.people : SAMPLE_PEOPLE;
    const person = usedReal && target ? target.name : "嘉豪";
    text = unpaid
      ? buildPersonUnpaidBillText(
          batches,
          people,
          person,
          usedReal ? getTodayDateString() : SAMPLE_BATCH.date,
          draftTemplates,
        ).text
      : buildPersonHistoryText(batches, people, person, draftTemplates);
  }

  out.textContent = text;
  if (hint) {
    hint.textContent = usedReal ? "基于当前真实账单" : "使用示例数据预览";
  }
}

export function openExportTemplateModal(initialKey?: ExportTemplateKey): void {
  draftTemplates = cloneExportTemplates(state.exportTemplates);
  populateFormFromDraft(initialKey ?? state.editingExportTemplateKey ?? "merchant");
  openModal("export-template-modal");
  fitTemplateFields();
}

export function bindExportTemplateModalEvents(): void {
  for (const trigger of document.querySelectorAll<HTMLElement>("[data-open-export-tpl]")) {
    trigger.addEventListener("click", () => {
      const key = trigger.dataset.openExportTpl as ExportTemplateKey | undefined;
      openExportTemplateModal(key);
    });
  }

  byEl("tpl-type-tabs")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-tpl-key]");
    const nextKey = btn?.dataset.tplKey as ExportTemplateKey | undefined;
    if (!nextKey || nextKey === activeKey) return;
    readFormIntoDraft();
    populateFormFromDraft(nextKey);
  });

  const modal = byEl("export-template-modal");
  window.addEventListener("resize", fitTemplateFields);
  modal?.addEventListener("input", () => {
    readFormIntoDraft();
    updatePreview();
  });
  modal?.addEventListener("change", (e) => {
    const target = e.target as HTMLElement | null;
    if (target?.matches('input[type="checkbox"]')) {
      readFormIntoDraft();
      updatePreview();
    }
  });

  modal?.addEventListener("click", (e) => {
    const chip = (e.target as HTMLElement | null)?.closest<HTMLElement>("[data-insert-token]");
    if (!chip) return;
    const token = chip.dataset.insertToken ?? "";
    const targetId = chip.dataset.insertTarget ?? "";
    const input = byEl<HTMLTextAreaElement>(targetId);
    if (!input || !token) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? input.value.length;
    input.value = `${input.value.slice(0, start)}${token}${input.value.slice(end)}`;
    input.focus();
    const caret = start + token.length;
    input.setSelectionRange(caret, caret);
    readFormIntoDraft();
    updatePreview();
  });

  byEl("btnTplResetOne")?.addEventListener("click", () => {
    const defaults = createDefaultExportTemplates();
    draftTemplates[activeKey] = { ...defaults[activeKey] };
    populateFormFromDraft(activeKey);
    showTakeoutToast(`已恢复「${EXPORT_TEMPLATE_META[activeKey].label}」默认模板`);
  });

  byEl("btnTplResetAll")?.addEventListener("click", () => {
    draftTemplates = createDefaultExportTemplates();
    populateFormFromDraft(activeKey);
    showTakeoutToast("已恢复全部 5 类文案默认模板");
  });

  byEl("btnTplSave")?.addEventListener("click", () => {
    readFormIntoDraft();
    state.exportTemplates = cloneExportTemplates(draftTemplates);
    saveData();
    closeModal("export-template-modal");
    showTakeoutToast("已保存自定义导出文案模板");
  });
}

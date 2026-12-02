import "@/core/fonts";
import { escapeHtml, optById } from "@/core/dom";
import { initAppShell } from "@/core/shell";
import { MODELS, type ModelEntry } from "./manifest";

initAppShell({ activePage: "models" });

function resolveInitialModel(): ModelEntry | undefined {
  const reqId = new URLSearchParams(window.location.search).get("model");
  if (reqId) {
    const matched = MODELS.find((m) => m.id === reqId);
    if (matched) return matched;
  }
  return MODELS[0];
}

let activeModel: ModelEntry | undefined = resolveInitialModel();

function renderSwitcher(): void {
  const switcher = optById("modelsSwitcher");
  if (!switcher) return;
  if (MODELS.length <= 1) {
    switcher.hidden = true;
    return;
  }
  switcher.hidden = false;
  switcher.innerHTML = MODELS.map((item) => {
    const isActive = item.id === activeModel?.id;
    return `<button type="button" class="models-tab ${isActive ? "active" : ""}" role="tab" aria-selected="${isActive ? "true" : "false"}" data-model-id="${escapeHtml(item.id)}">${escapeHtml(item.title)}</button>`;
  }).join("");
}

function loadModel(entry: ModelEntry, pushHistory = true): void {
  activeModel = entry;
  const titleEl = optById("modelTitle");
  const subEl = optById("modelSubtitle");
  const frameEl = optById<HTMLIFrameElement>("modelViewerFrame");
  const newTabEl = optById<HTMLAnchorElement>("btnModelNewTab");

  if (titleEl) titleEl.textContent = entry.title;
  if (subEl) subEl.textContent = entry.subtitle;
  if (frameEl) frameEl.src = entry.entryUrl;
  if (newTabEl) newTabEl.href = entry.entryUrl;

  if (pushHistory) {
    const url = new URL(window.location.href);
    url.searchParams.set("model", entry.id);
    window.history.replaceState(null, "", url.toString());
  }

  renderSwitcher();
}

function bindEvents(): void {
  optById("modelsSwitcher")?.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-model-id]");
    if (!btn) return;
    const targetId = btn.dataset.modelId;
    const found = MODELS.find((m) => m.id === targetId);
    if (found) loadModel(found);
  });

  optById("btnModelReload")?.addEventListener("click", () => {
    const frameEl = optById<HTMLIFrameElement>("modelViewerFrame");
    if (!frameEl || !activeModel) return;
    frameEl.src = activeModel.entryUrl;
  });

  optById("btnModelFullscreen")?.addEventListener("click", () => {
    const card = optById("modelViewerCard");
    if (!card) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void card.requestFullscreen?.();
    }
  });
}

bindEvents();
if (activeModel) {
  loadModel(activeModel, false);
}

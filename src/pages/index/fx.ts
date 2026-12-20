import { getJsonStorage, setJsonStorage } from "@/core/storage";

export const FX_CACHE_KEY = "cenj_fx_usd_cny_v1";
export const FX_CACHE_TTL_MS = 30 * 60 * 1000;

export const FX_PRIMARY_URL = "https://open.er-api.com/v6/latest/USD";
export const FX_FALLBACK_URL = "https://api.frankfurter.app/latest?from=USD&to=CNY";

export interface FxRateData {
  rate: number; // 1 USD = rate CNY
  source: string;
  updatedAt: number; // epoch ms
}

export function isValidRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value < 100;
}

export function parseOpenErRate(payload: unknown): FxRateData | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as {
    result?: string;
    rates?: Record<string, unknown>;
    time_last_update_unix?: number;
  };
  const cny = obj.rates?.CNY;
  if (!isValidRate(cny)) return null;
  const ts =
    typeof obj.time_last_update_unix === "number" && obj.time_last_update_unix > 0
      ? obj.time_last_update_unix * 1000
      : Date.now();
  return { rate: cny, source: "ExchangeRate-API", updatedAt: ts };
}

export function parseFrankfurterRate(payload: unknown): FxRateData | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as { rates?: Record<string, unknown>; date?: string };
  const cny = obj.rates?.CNY;
  if (!isValidRate(cny)) return null;
  const parsedDate = obj.date ? Date.parse(`${obj.date}T00:00:00Z`) : Number.NaN;
  return {
    rate: cny,
    source: "Frankfurter",
    updatedAt: Number.isFinite(parsedDate) ? parsedDate : Date.now(),
  };
}

export function convertUsdToCny(usd: number, rate: number): number {
  if (!Number.isFinite(usd) || !isValidRate(rate)) return 0;
  return usd * rate;
}

export function convertCnyToUsd(cny: number, rate: number): number {
  if (!Number.isFinite(cny) || !isValidRate(rate)) return 0;
  return cny / rate;
}

export function formatMoneyInput(value: number): string {
  if (!Number.isFinite(value)) return "";
  return value.toFixed(2);
}

export function formatRelativeUpdate(updatedAt: number, now: number = Date.now()): string {
  const diffMin = Math.max(0, Math.floor((now - updatedAt) / 60_000));
  if (diffMin < 1) return "刚刚更新";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const d = new Date(updatedAt);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${mm}-${dd}`;
}

export function readCachedFxRate(now: number = Date.now()): {
  data: FxRateData | null;
  isFresh: boolean;
} {
  const cached = getJsonStorage<Partial<FxRateData> | null>(FX_CACHE_KEY, null);
  if (!cached || !isValidRate(cached.rate) || typeof cached.updatedAt !== "number") {
    return { data: null, isFresh: false };
  }
  const data: FxRateData = {
    rate: cached.rate,
    source: typeof cached.source === "string" && cached.source ? cached.source : "缓存",
    updatedAt: cached.updatedAt,
  };
  return { data, isFresh: now - data.updatedAt < FX_CACHE_TTL_MS };
}

export function saveCachedFxRate(data: FxRateData): void {
  setJsonStorage(FX_CACHE_KEY, data);
}

export async function fetchUsdCnyRate(fetchImpl: typeof fetch = fetch): Promise<FxRateData> {
  const sources: Array<{ url: string; parse: (json: unknown) => FxRateData | null }> = [
    { url: FX_PRIMARY_URL, parse: parseOpenErRate },
    { url: FX_FALLBACK_URL, parse: parseFrankfurterRate },
  ];

  let lastError: unknown;
  for (const src of sources) {
    try {
      const res = await fetchImpl(src.url, { cache: "no-store" });
      if (!res.ok) {
        lastError = new Error(`HTTP ${res.status}`);
        continue;
      }
      const json: unknown = await res.json();
      const parsed = src.parse(json);
      if (parsed) return parsed;
      lastError = new Error("Invalid rate payload");
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("获取汇率失败");
}

export function initFxWidget(): void {
  const root = document.getElementById("fxWidget");
  const toggleBtn = document.getElementById("fxPillBtn");
  const valueEl = document.getElementById("fxPillValue");
  const timeEl = document.getElementById("fxPillTime");
  const panel = document.getElementById("fxPanel");
  const usdInput = document.getElementById("fxUsdInput") as HTMLInputElement | null;
  const cnyInput = document.getElementById("fxCnyInput") as HTMLInputElement | null;
  const rateDetailEl = document.getElementById("fxRateDetail");
  const sourceEl = document.getElementById("fxSourceText");
  const refreshBtn = document.getElementById("fxRefreshBtn") as HTMLButtonElement | null;

  if (!root || !toggleBtn || !valueEl || !timeEl || !panel || !usdInput || !cnyInput) return;

  let current: FxRateData | null = null;
  let lastEdited: "usd" | "cny" = "usd";
  let loading = false;

  const renderRateState = (errorHint = ""): void => {
    if (current) {
      valueEl.textContent = current.rate.toFixed(2);
      timeEl.textContent = errorHint || formatRelativeUpdate(current.updatedAt);
      if (rateDetailEl) {
        rateDetailEl.textContent = `1 USD = ${current.rate.toFixed(4)} CNY`;
      }
      if (sourceEl) {
        sourceEl.textContent = errorHint
          ? `${current.source} · ${errorHint}`
          : `${current.source} · ${formatRelativeUpdate(current.updatedAt)}`;
      }
      syncConvertedValue();
    } else {
      valueEl.textContent = "--";
      timeEl.textContent = errorHint || (loading ? "加载中…" : "点击重试");
      if (rateDetailEl) rateDetailEl.textContent = errorHint || "暂未获取到最新汇率";
      if (sourceEl) sourceEl.textContent = errorHint ? "网络请求失败，请点击刷新重试" : "";
    }
  };

  const syncConvertedValue = (): void => {
    if (!current) return;
    if (lastEdited === "usd") {
      const num = Number.parseFloat(usdInput.value);
      cnyInput.value = Number.isFinite(num)
        ? formatMoneyInput(convertUsdToCny(num, current.rate))
        : "";
    } else {
      const num = Number.parseFloat(cnyInput.value);
      usdInput.value = Number.isFinite(num)
        ? formatMoneyInput(convertCnyToUsd(num, current.rate))
        : "";
    }
  };

  const loadRate = async (force = false): Promise<void> => {
    if (loading) return;
    const cached = readCachedFxRate();
    if (cached.data && !current) {
      current = cached.data;
      renderRateState();
    }
    if (!force && cached.isFresh && cached.data) {
      return;
    }

    loading = true;
    root.classList.add("is-loading");
    if (refreshBtn) refreshBtn.disabled = true;
    try {
      const fresh = await fetchUsdCnyRate();
      current = fresh;
      saveCachedFxRate(fresh);
      renderRateState();
    } catch {
      renderRateState(current ? "离线缓存" : "暂不可用");
    } finally {
      loading = false;
      root.classList.remove("is-loading");
      if (refreshBtn) refreshBtn.disabled = false;
    }
  };

  const setExpanded = (open: boolean): void => {
    panel.hidden = !open;
    toggleBtn.setAttribute("aria-expanded", String(open));
    root.classList.toggle("is-open", open);
    if (open && !current && !loading) {
      void loadRate(true);
    }
  };

  toggleBtn.addEventListener("click", () => {
    setExpanded(panel.hidden);
  });

  usdInput.addEventListener("input", () => {
    lastEdited = "usd";
    syncConvertedValue();
  });

  cnyInput.addEventListener("input", () => {
    lastEdited = "cny";
    syncConvertedValue();
  });

  for (const chip of root.querySelectorAll<HTMLButtonElement>("[data-fx-amount]")) {
    chip.addEventListener("click", () => {
      const amount = chip.dataset.fxAmount ?? "100";
      if (lastEdited === "usd") {
        usdInput.value = amount;
      } else {
        cnyInput.value = amount;
      }
      syncConvertedValue();
    });
  }

  refreshBtn?.addEventListener("click", () => {
    void loadRate(true);
  });

  document.addEventListener("click", (e) => {
    if (!panel.hidden && !root.contains(e.target as Node)) {
      setExpanded(false);
    }
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden) {
      setExpanded(false);
      toggleBtn.focus();
    }
  });

  usdInput.value = "100";
  void loadRate(false);
}

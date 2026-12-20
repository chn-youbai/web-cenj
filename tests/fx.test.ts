import {
  FX_CACHE_TTL_MS,
  convertCnyToUsd,
  convertUsdToCny,
  fetchUsdCnyRate,
  formatRelativeUpdate,
  parseFrankfurterRate,
  parseOpenErRate,
  readCachedFxRate,
  saveCachedFxRate,
} from "@/pages/index/fx";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("homepage USD/CNY exchange rate helpers", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("parses primary and fallback API payloads accurately", () => {
    const primary = parseOpenErRate({
      result: "success",
      time_last_update_unix: 1_766_200_000,
      rates: { CNY: 7.2345 },
    });
    expect(primary).toEqual({
      rate: 7.2345,
      source: "ExchangeRate-API",
      updatedAt: 1_766_200_000_000,
    });
    expect(parseOpenErRate({ rates: { CNY: -1 } })).toBeNull();

    const fallback = parseFrankfurterRate({
      date: "2026-12-20",
      rates: { CNY: 7.19 },
    });
    expect(fallback?.rate).toBe(7.19);
    expect(fallback?.source).toBe("Frankfurter");
    expect(parseFrankfurterRate({})).toBeNull();
  });

  it("converts USD <-> CNY accurately", () => {
    expect(convertUsdToCny(100, 7.25)).toBeCloseTo(725, 4);
    expect(convertCnyToUsd(725, 7.25)).toBeCloseTo(100, 4);
    expect(convertUsdToCny(100, 0)).toBe(0);
    expect(convertCnyToUsd(100, Number.NaN)).toBe(0);
  });

  it("caches rates and reports freshness by TTL", () => {
    const now = 1_766_200_000_000;
    saveCachedFxRate({ rate: 7.2, source: "ExchangeRate-API", updatedAt: now });
    expect(readCachedFxRate(now + 1000).isFresh).toBe(true);
    expect(readCachedFxRate(now + FX_CACHE_TTL_MS + 1).isFresh).toBe(false);
    expect(readCachedFxRate(now + FX_CACHE_TTL_MS + 1).data?.rate).toBe(7.2);
    expect(formatRelativeUpdate(now, now + 30_000)).toBe("刚刚更新");
    expect(formatRelativeUpdate(now, now + 5 * 60_000)).toBe("5 分钟前");
    expect(formatRelativeUpdate(now, now + 3 * 3600_000)).toBe("3 小时前");
  });

  it("falls back to Frankfurter when primary source fails", async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ date: "2026-12-20", rates: { CNY: 7.185 } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const data = await fetchUsdCnyRate(mockFetch);
    expect(data.source).toBe("Frankfurter");
    expect(data.rate).toBe(7.185);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});

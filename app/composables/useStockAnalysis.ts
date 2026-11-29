/**
 * State and actions of the analysis page: load, crawl, save, add a forecast year,
 * reset unsaved changes.
 */

import { ref, type Ref } from 'vue';
import { NOTE_MAX_BYTES } from '#shared/limits';
import type { AnalysisSheetData } from '~/spreadsheet/types';
import type { SheetEdits } from '~/composables/useAnalysisSheet';
import type { StockData } from '~/types';
import type { TradingPlan } from '~/composables/useStockDataTransform';
import { crawlStockData, fetchTradingInfo, getStockData, saveStockAnalysis } from '~/services';
import { QUARTERS } from '~/spreadsheet/years';
import {
  buildAnalysisState, createEmptyAnalysisState, liveMarketFields, nextForecastYear, sharesOverrides, toSavePayload,
} from '~/composables/useStockDataTransform';

/** Message of a failed request: the server's (h3 statusMessage) when there is one */
function errorMessage(error: unknown): string {
  const response = error as { data?: { statusMessage?: string; message?: string } } | null;
  return response?.data?.statusMessage || response?.data?.message
    || (error instanceof Error ? error.message : 'Lỗi không xác định');
}

/** The trading day in Vietnam, as the stored snapshots (UTC is a day behind until 7:00) */
const vietnamToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());

/** JSON with sorted keys: the same inputs compare equal whatever order they were edited in */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v);
}

const NO_PLAN: TradingPlan = { noteHtml: '', entryPrice: null, targetPrice: null, stopLoss: null };

export function useStockAnalysis(symbol: Ref<string>) {
  const toast = useToast();
  const loadingStore = useLoadingStore();

  const state = ref<AnalysisSheetData>(createEmptyAnalysisState(symbol.value));
  const savedAnalysis = ref<StockData['analysis']>(null);
  const isLoading = ref(false);
  /** Waiting for the live price, shown after the stored figures */
  const isPriceLoading = ref(false);
  /** Why the stock could not be opened (not on Vietstock, server down...); null once loaded */
  const loadError = ref<string | null>(null);
  // State as loaded or last saved, for "Đặt lại" (plain JSON, so a deep copy is safe)
  const copy = (s: AnalysisSheetData): AnalysisSheetData => JSON.parse(JSON.stringify(s));
  let savedState = copy(state.value);
  const keepSavedState = () => {
    savedState = copy(state.value);
  };

  async function fetchLiveTradingInfo(requested: string) {
    try {
      const response = await fetchTradingInfo(requested);
      return response.success ? response.data?.tradingInfo : null;
    } catch (error) {
      console.error('Failed to fetch trading info:', error);
      return null;
    }
  }

  /** First open of a stock: crawl its reports from Vietstock. Returns why it failed, null when done. */
  async function crawlFirstTime(requested: string): Promise<string | null> {
    loadingStore.show(`Lần đầu mở ${requested}: đang tải báo cáo tài chính từ Vietstock...`);
    try {
      const response = await crawlStockData(requested);
      if (!response.success) return response.error || 'Không tải được dữ liệu từ Vietstock';
      toast.add({ title: 'Đã tải dữ liệu', description: `Báo cáo tài chính của ${requested} từ Vietstock`, color: 'success' });
      return null;
    } catch (error) {
      return errorMessage(error);
    }
  }

  /**
   * Load the stock's figures as stored; the live price comes after, with
   * loadLivePrice. A stock never crawled is crawled first. With `keepInputs`
   * (after a crawl) the figures are the new ones but the assumptions,
   * overrides and added years the user has not saved yet are kept; "Đặt lại"
   * still goes back to the saved analysis.
   */
  async function load(options: { keepInputs?: boolean } = {}) {
    if (!symbol.value) return;
    const requested = symbol.value;

    loadingStore.show('Đang tải dữ liệu...');
    isLoading.value = true;
    try {
      let response = await getStockData(requested);
      if (response.success && !response.data) {
        const crawlError = await crawlFirstTime(requested);
        if (crawlError) {
          loadError.value = crawlError;
          return;
        }
        response = await getStockData(requested);
      }
      if (!response.success || !response.data) {
        if (!options.keepInputs) loadError.value = `Không có dữ liệu cho mã ${requested}`;
        return;
      }

      const today = vietnamToday();
      const loaded = buildAnalysisState(requested, response.data, null, today);
      savedState = copy(loaded);
      if (options.keepInputs) {
        // The current inputs, read back as if they had been saved
        const { symbol: _symbol, forecastYears, ...inputs } = toSavePayload(state.value, NO_PLAN);
        const kept = buildAnalysisState(requested, {
          ...response.data,
          analysis: { ...response.data.analysis, ...inputs },
        }, null, today);
        for (const year of forecastYears) {
          if (!kept.forecastYears.includes(year)) kept.forecastYears.push(year);
        }
        kept.sensitivityGrowths = [...state.value.sensitivityGrowths];
        state.value = kept;
      } else {
        state.value = loaded;
      }
      savedAnalysis.value = response.data.analysis ?? null;
      loadError.value = null;
    } catch (error) {
      console.error(error);
      // Nothing shown yet: the page says why instead of an empty sheet
      if (!options.keepInputs) {
        loadError.value = errorMessage(error);
        return;
      }
      toast.add({ title: 'Không tải được dữ liệu', description: errorMessage(error), color: 'error' });
    } finally {
      isLoading.value = false;
      loadingStore.hide();
    }
  }

  /**
   * Live price, 52-week range and share count from Vietstock, which can take
   * seconds, so they come after the stored figures. A value the user changed
   * meanwhile stays. Returns true when the state changed.
   */
  async function loadLivePrice(): Promise<boolean> {
    const requested = symbol.value;
    if (!requested || loadError.value) return false;

    isPriceLoading.value = true;
    try {
      const live = liveMarketFields(await fetchLiveTradingInfo(requested), vietnamToday());
      if (requested !== symbol.value) return false;

      // The live figures are no change to save, so "saved" gets them too
      const current = state.value as unknown as Record<string, unknown>;
      const saved = savedState as unknown as Record<string, unknown>;
      let changed = false;
      for (const [field, value] of Object.entries(live)) {
        if (current[field] === saved[field] && current[field] !== value) {
          current[field] = value;
          changed = true;
        }
        saved[field] = value;
      }
      return changed;
    } finally {
      isPriceLoading.value = false;
    }
  }

  /** Crawl fresh data from Vietstock. Returns true when the page should reload. */
  async function crawl(): Promise<boolean> {
    if (!symbol.value) {
      toast.add({ title: 'Lỗi', description: 'Không có mã cổ phiếu', color: 'error' });
      return false;
    }

    loadingStore.show('Đang cập nhật dữ liệu từ Vietstock...');
    try {
      const response = await crawlStockData(symbol.value);
      if (response.success) {
        toast.add({ title: 'Đã cập nhật', description: 'Đã tải số liệu mới nhất từ Vietstock', color: 'success' });
        return true;
      }
      toast.add({ title: 'Lỗi', description: response.error || 'Không thể crawl dữ liệu', color: 'error' });
    } catch (error) {
      toast.add({ title: 'Lỗi crawl', description: errorMessage(error), color: 'error' });
    } finally {
      loadingStore.hide();
    }
    return false;
  }

  function addYear() {
    const s = state.value;
    if (Object.keys(s.annualData).length === 0 && Object.keys(s.quarterlyData).length === 0) {
      toast.add({ title: 'Chưa có dữ liệu', description: 'Đợi tải xong dữ liệu rồi thêm năm', color: 'warning' });
      return;
    }
    const year = nextForecastYear(s.annualData, s.quarterlyData, s.forecastYears);
    s.forecastYears.push(year);
    s.forecastQuarters.push(...QUARTERS.map(q => `${year}_${q}`));

    toast.add({ title: 'Đã thêm năm', description: `Đã thêm năm ${year} vào bảng phân tích`, color: 'success' });
  }

  /** Apply edits read from the sheet, then save everything. Returns true when saved. */
  async function save(plan: TradingPlan, edits: SheetEdits | null): Promise<boolean> {
    if (!symbol.value) {
      toast.add({ title: 'Lỗi', description: 'Vui lòng nhập mã cổ phiếu', color: 'error' });
      return false;
    }

    // Images make up most of a large note; the server would only answer "invalid"
    const noteBytes = new Blob([plan.noteHtml]).size;
    if (noteBytes > NOTE_MAX_BYTES) {
      const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
      toast.add({
        title: 'Ghi chú quá lớn, chưa lưu',
        description: `Ghi chú ${mb(noteBytes)} MB, tối đa ${mb(NOTE_MAX_BYTES)} MB. Xoá bớt ảnh rồi bấm Lưu lại.`,
        color: 'error',
      });
      return false;
    }

    const s = state.value;
    if (edits) {
      Object.assign(s, edits.inputs);
      if (edits.peValues) s.peScenarios = edits.peValues;
      // Only the counts the user typed: the others keep following their
      // defaults (derived per quarter, or the current outstanding shares)
      if (edits.sharesPerQuarter) {
        s.quarterlyData['outstandingShares'] = sharesOverrides(edits.sharesPerQuarter, s.quarterlyData, s.outstandingShares) ?? {};
      }
    }

    loadingStore.show('Đang lưu dữ liệu...');
    try {
      const payload = toSavePayload({ ...s, symbol: symbol.value }, plan);
      await saveStockAnalysis({ ...payload, forecast: edits?.forecast });
      // The summary bar shows the saved trading plan
      const { symbol: _symbol, forecastYears: _forecastYears, ...saved } = payload;
      savedAnalysis.value = saved;
      keepSavedState();

      toast.add({
        title: 'Đã lưu',
        description: `Kịch bản cho ${symbol.value.toUpperCase()} đã được lưu`,
        color: 'success',
      });
      return true;
    } catch (error) {
      toast.add({ title: 'Lỗi lưu dữ liệu', description: errorMessage(error), color: 'error' });
    } finally {
      loadingStore.hide();
    }
    return false;
  }

  /** Back to the state as loaded or last saved (assumptions, sheet edits, added years) */
  function reset() {
    state.value = copy(savedState);
  }

  /** Inputs that differ from the loaded or last saved ones (the trading plan and note: see TradingNote) */
  function hasUnsavedChanges(): boolean {
    if (loadError.value) return false;
    const inputs = (s: AnalysisSheetData) => canonicalJson(toSavePayload(s, NO_PLAN));
    return inputs(state.value) !== inputs(savedState);
  }

  return {
    state, savedAnalysis, isLoading, isPriceLoading, loadError,
    load, loadLivePrice, crawl, addYear, save, reset, hasUnsavedChanges,
  };
}

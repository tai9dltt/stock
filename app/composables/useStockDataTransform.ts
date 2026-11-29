/**
 * Stock Data Transform Composable
 * Helper functions for processing and transforming stock analysis data
 */

import {
  ANNUAL_DATE_RANGE,
  ANNUAL_INDICATOR_SOURCES,
  INPUT_FIELDS,
  inputRow,
  QUARTER_DATE_RANGES,
  QUARTERLY_INDICATOR_SOURCES,
} from '~/constants/spreadJsConstants';
import type { InputFieldName } from '~/constants/spreadJsConstants';
import type { AnalysisSheetData, GrowthKind, GrowthOverrides } from '~/spreadsheet/types';
import { extractYearsFromData, QUARTERS } from '~/spreadsheet/years';
import { defaultShares } from '~/spreadsheet/shares';
import { detectStockType, STOCK_PROFILES } from '~/spreadsheet/profiles';
import type { SaveAnalysisPayload, StockData, TradingInfo } from '~/types';

/**
 * Process forecast periods from API response
 */
export function processForecasts(periods: any[]): {
  forecastYears: string[];
  forecastQuarters: string[];
} {
  const fYears = new Set<string>();
  const fQuarters = new Set<string>();

  periods.forEach((p: any) => {
    if (p.is_forecast) {
      if (p.source === 'year' || p.quarter === 0) {
        fYears.add(p.year.toString());
      } else {
        fQuarters.add(`${p.year}_Q${p.quarter}`);
      }
    }
  });

  return {
    forecastYears: Array.from(fYears),
    forecastQuarters: Array.from(fQuarters),
  };
}

type Period = NonNullable<StockData['periods']>[number];

/** "2025-10-01" → "01/10" */
const dayMonth = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;

/**
 * "dd/mm-dd/mm" of a stored period, if its dates are whole months spanning
 * `months` (3 for a quarter, 12 for a year); null for missing or odd dates
 */
function rangeOf(period: Period, months: number): string | null {
  const { period_begin: begin, period_end: end } = period;
  if (!begin || !end) return null;
  const [beginYear, beginMonth, beginDay] = begin.slice(0, 10).split('-').map(Number) as [number, number, number];
  const [endYear, endMonth, endDay] = end.slice(0, 10).split('-').map(Number) as [number, number, number];
  const lastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  const span = (endYear - beginYear) * 12 + endMonth - beginMonth + 1;
  if (beginDay !== 1 || endDay !== lastDay || span !== months) return null;
  return `${dayMonth(begin)}-${dayMonth(end)}`;
}

/**
 * Date ranges shown in the period headers: those of the latest reported
 * quarters and year, so a fiscal year that is not the calendar year (HSG:
 * October to September) is labelled as the company reports it. Calendar
 * ranges where the stock has no usable dates.
 */
export function periodRanges(periods: Period[] | undefined): { quarterRanges: string[]; annualRange: string } {
  const newestFirst = [...(periods ?? [])].sort((a, b) => b.year - a.year || b.quarter - a.quarter);
  const latest = (isWanted: (p: Period) => boolean, months: number) => {
    for (const period of newestFirst) {
      const range = isWanted(period) ? rangeOf(period, months) : null;
      if (range) return range;
    }
    return null;
  };
  return {
    quarterRanges: QUARTER_DATE_RANGES.map((calendar, i) =>
      latest(p => p.source === 'quarter' && p.quarter === i + 1, 3) ?? calendar),
    // Forecast years are stored with calendar dates
    annualRange: latest(p => p.source === 'year' && !p.is_forecast, 12) ?? ANNUAL_DATE_RANGE,
  };
}

/**
 * Metric codes feeding each indicator, lowest priority first, so that writing
 * them in order leaves the highest-priority value in place.
 */
function sourcesLowestFirst(sources: Record<string, string[]>, metrics: Record<string, any>) {
  return Object.entries(sources)
    .map(([indicator, codes]) => [indicator, [...codes].reverse().filter(code => code in metrics)] as const)
    .filter(([, codes]) => codes.length > 0);
}

/**
 * Overlay crawled quarterly metrics onto existing data
 * Official data overrides manual input for overlapping periods
 */
export function overlayQuarterlyMetrics(
  metrics: Record<string, any>,
  quarterlyData: Record<string, any>
): Record<string, any> {
  const result = { ...quarterlyData };

  for (const [indicator, codes] of sourcesLowestFirst(QUARTERLY_INDICATOR_SOURCES, metrics)) {
    result[indicator] ??= {};

    for (const code of codes) {
      for (const [periodKey, value] of Object.entries(metrics[code] as Record<string, string>)) {
        const [year, quarter] = periodKey.split('_');
        if (!year || !quarter) continue;

        result[indicator][year] ??= {};
        result[indicator][year][quarter] = parseFloat(value);
      }
    }
  }

  return result;
}

/**
 * Overlay crawled annual metrics onto existing data
 */
export function overlayAnnualMetrics(
  yearlyMetrics: Record<string, any>,
  annualData: Record<string, any>
): Record<string, any> {
  const result = { ...annualData };

  for (const [indicator, codes] of sourcesLowestFirst(ANNUAL_INDICATOR_SOURCES, yearlyMetrics)) {
    result[indicator] ??= {};

    for (const code of codes) {
      for (const [year, value] of Object.entries(yearlyMetrics[code] as Record<string, string>)) {
        result[indicator][year] = parseFloat(value);
      }
    }
  }

  return result;
}

/**
 * Sync years between annual and quarterly data
 * Ensures missing years are added with empty quarters
 */
export function syncYearsToQuarterly(
  annualData: Record<string, any>,
  quarterlyData: Record<string, any>
): Record<string, any> {
  const annualYears = new Set<string>();
  const quarterlyYears = new Set<string>();

  // Extract years from annualData
  for (const indicatorData of Object.values(annualData)) {
    if (indicatorData && typeof indicatorData === 'object') {
      Object.keys(indicatorData).forEach((year) => annualYears.add(year));
    }
  }

  // Extract years from quarterlyData
  for (const indicatorData of Object.values(quarterlyData)) {
    if (indicatorData && typeof indicatorData === 'object') {
      Object.keys(indicatorData).forEach((year) => quarterlyYears.add(year));
    }
  }

  // Find years in annual but not in quarterly
  const yearsToAdd = Array.from(annualYears).filter((year) => !quarterlyYears.has(year));

  if (yearsToAdd.length === 0) {
    return quarterlyData;
  }

  const result = { ...quarterlyData };

  for (const year of yearsToAdd) {
    for (const indicatorKey of Object.keys(result)) {
      if (!result[indicatorKey]) {
        result[indicatorKey] = {};
      }
      if (!result[indicatorKey][year]) {
        result[indicatorKey][year] = {
          Q1: null,
          Q2: null,
          Q3: null,
          Q4: null,
        };
      }
    }
  }

  return result;
}

/**
 * Extract outstanding shares per quarter from spreadsheet
 */
export function extractSharesPerQuarter(
  sheet: any,
  sharesRowPosition: number,
  quarterlyColsInfo: Array<{ year: string; quarter: string; col: number }>
): Record<string, Record<string, number>> {
  const sharesPerQuarter: Record<string, Record<string, number>> = {};

  quarterlyColsInfo.forEach(({ year, quarter, col }) => {
    const sharesVal = sheet.getValue(sharesRowPosition, col);
    if (sharesVal !== null && sharesVal !== undefined && !isNaN(Number(sharesVal))) {
      if (!sharesPerQuarter[year]) {
        sharesPerQuarter[year] = {};
      }
      sharesPerQuarter[year][quarter] = Number(sharesVal);
    }
  });

  return sharesPerQuarter;
}

/**
 * Read P/E values from valuation table
 */
export function extractPeValues(
  sheet: any,
  peRowStart: number,
  totalRows: number
): number[] {
  const peValues: number[] = [];

  for (let r = 0; r < totalRows; r++) {
    const peVal = sheet.getValue(peRowStart + r, 0);
    if (peVal !== null && peVal !== undefined && !isNaN(Number(peVal))) {
      peValues.push(Number(peVal));
    }
  }

  return peValues;
}

/**
 * Read input values from spreadsheet input section
 */
export function extractInputValues(sheet: any, valueCol: number): Record<InputFieldName, number> {
  return Object.fromEntries(INPUT_FIELDS.map(field => [
    field,
    Number(sheet.getValue(inputRow(field), valueCol)) || 0,
  ])) as Record<InputFieldName, number>;
}

// ============ PAGE STATE ============

export function createEmptyAnalysisState(symbol: string): AnalysisSheetData {
  return {
    symbol,
    annualData: {},
    quarterlyData: {},
    forecastYears: [],
    forecastQuarters: [],
    peScenarios: [],
    growthOverrides: {},
    sensitivityGrowths: [],
    quarterRanges: [...QUARTER_DATE_RANGES],
    annualRange: ANNUAL_DATE_RANGE,
    tradingDate: '',
    currentPrice: 0,
    outstandingShares: 0,
    max52W: 0,
    min52W: 0,
    revenueGrowth: 0,
    grossMargin: 0,
    netProfitGrowth: 0,
  };
}

/**
 * Build the analysis page state from GET /api/stock/get and the live trading info.
 *
 * Precedence: live trading info > stored snapshot > values saved with the analysis.
 * Financial figures come from the crawled metrics; the saved analysis only adds
 * the user's inputs (assumptions, P/E scenarios, shares per quarter).
 */
export function buildAnalysisState(
  symbol: string,
  data: StockData,
  tradingInfo: TradingInfo | null | undefined,
  today: string
): AnalysisSheetData {
  const state = createEmptyAnalysisState(symbol);

  if (data.periods) {
    const forecasts = processForecasts(data.periods);
    state.forecastYears = forecasts.forecastYears;
    state.forecastQuarters = forecasts.forecastQuarters;
    Object.assign(state, periodRanges(data.periods));
  }

  const snapshot = data.tradingSnapshot;
  if (snapshot) {
    if (snapshot.outstandingShares) state.outstandingShares = snapshot.outstandingShares;
    if (snapshot.lastPrice) state.currentPrice = snapshot.lastPrice;
    if (snapshot.tradingDate) state.tradingDate = snapshot.tradingDate;
  }

  Object.assign(state, liveMarketFields(tradingInfo, today));

  const saved = data.analysis;
  if (saved) {
    if (saved.peScenarios?.length) state.peScenarios = [...saved.peScenarios];
    if (saved.growthOverrides) state.growthOverrides = structuredClone(saved.growthOverrides);
    if (saved.outstandingShares && !state.outstandingShares) state.outstandingShares = saved.outstandingShares;
    if (saved.currentPrice && !state.currentPrice) state.currentPrice = saved.currentPrice;
    if (saved.max52W && !state.max52W) state.max52W = saved.max52W;
    if (saved.min52W && !state.min52W) state.min52W = saved.min52W;
    state.revenueGrowth = saved.revenueGrowth;
    state.grossMargin = saved.grossMargin;
    state.netProfitGrowth = saved.netProfitGrowth;
  }

  if (data.metrics && Object.keys(data.metrics).length > 0) {
    state.quarterlyData = overlayQuarterlyMetrics(data.metrics, state.quarterlyData);
  }
  if (data.yearlyMetrics && Object.keys(data.yearlyMetrics).length > 0) {
    state.annualData = overlayAnnualMetrics(data.yearlyMetrics, state.annualData);
  }

  // Years that only have annual data still get (empty) quarter columns
  state.quarterlyData = syncYearsToQuarterly(state.annualData, state.quarterlyData);

  // No gross margin chosen yet (a 0% margin is never a real forecast): the
  // last 4 reported quarters', where the profile forecasts gross profit
  const type = detectStockType(symbol, state.annualData, state.quarterlyData);
  if (!state.grossMargin && STOCK_PROFILES[type].inputNotes.grossMargin.kind !== 'unused') {
    state.grossMargin = trailingGrossMargin(state.quarterlyData) ?? 0;
  }

  // Shares per quarter are the only per-period figures the user enters;
  // compared with the defaults, which need the crawled equity / BVPS
  // (older saves stored every quarter at the share count of the time)
  const overrides = sharesOverrides(saved?.sharesByQuarter, state.quarterlyData, state.outstandingShares, saved?.outstandingShares);
  if (overrides) state.quarterlyData.outstandingShares = overrides;

  return state;
}

export type MarketFields = Partial<Pick<AnalysisSheetData, 'currentPrice' | 'tradingDate' | 'outstandingShares' | 'min52W' | 'max52W'>>;

/** What the live trading info replaces in the state; figures Vietstock left out (0) are not included */
export function liveMarketFields(tradingInfo: TradingInfo | null | undefined, today: string): MarketFields {
  const fields: MarketFields = {};
  if (!tradingInfo) return fields;
  if (tradingInfo.lastPrice) {
    fields.currentPrice = tradingInfo.lastPrice;
    fields.tradingDate = today;
  }
  if (tradingInfo.outstandingShares) fields.outstandingShares = tradingInfo.outstandingShares;
  if (tradingInfo.min52W) fields.min52W = tradingInfo.min52W;
  if (tradingInfo.max52W) fields.max52W = tradingInfo.max52W;
  return fields;
}

/**
 * Gross margin of the last 4 quarters with both revenue and gross profit:
 * Σ gross profit ÷ Σ revenue, to 4 decimals (12.34%). Null without them.
 */
export function trailingGrossMargin(quarterlyData: Record<string, any>): number | null {
  const quarters: { key: string; revenue: number; grossProfit: number }[] = [];
  for (const [year, byQuarter] of Object.entries(quarterlyData['netRevenue'] ?? {})) {
    for (const [quarter, raw] of Object.entries(byQuarter as Record<string, unknown>)) {
      const gp = quarterlyData['grossProfit']?.[year]?.[quarter];
      if (raw === null || raw === undefined || gp === null || gp === undefined) continue;
      const revenue = Number(raw);
      const grossProfit = Number(gp);
      if (Number.isFinite(revenue) && Number.isFinite(grossProfit)) quarters.push({ key: `${year}_${quarter}`, revenue, grossProfit });
    }
  }
  const last4 = quarters.sort((a, b) => a.key.localeCompare(b.key)).slice(-4);
  const revenue = last4.reduce((sum, q) => sum + q.revenue, 0);
  if (last4.length === 0 || revenue <= 0) return null;
  return Math.round(last4.reduce((sum, q) => sum + q.grossProfit, 0) / revenue * 10_000) / 10_000;
}

/**
 * The year "Add Year" appends: the year after the last one the sheet shows
 * (any indicator counts, since banks have no netRevenue).
 */
export function nextForecastYear(
  annualData: Record<string, any>,
  quarterlyData: Record<string, any>,
  forecastYears: string[]
): string {
  const years = [...extractYearsFromData(annualData), ...extractYearsFromData(quarterlyData), ...forecastYears]
    .map(Number)
    .filter(Number.isFinite);
  return years.length > 0 ? String(Math.max(...years) + 1) : String(new Date().getFullYear());
}

/**
 * Make sure every quarter of a forecast year is marked as a forecast quarter.
 */
export function withForecastYearQuarters(forecastYears: string[], forecastQuarters: string[]): string[] {
  const result = [...forecastQuarters];
  for (const year of forecastYears) {
    for (const q of QUARTERS) {
      if (!result.includes(`${year}_${q}`)) result.push(`${year}_${q}`);
    }
  }
  return result;
}

export interface TradingPlan {
  noteHtml: string;
  entryPrice: number | null;
  targetPrice: number | null;
  stopLoss: number | null;
}

/**
 * What gets saved for a stock: only the user's inputs, not the crawled figures.
 */
export function toSavePayload(state: AnalysisSheetData, plan: TradingPlan): SaveAnalysisPayload {
  return {
    symbol: state.symbol,
    forecastYears: [...state.forecastYears],
    revenueGrowth: state.revenueGrowth,
    grossMargin: state.grossMargin,
    netProfitGrowth: state.netProfitGrowth,
    peScenarios: state.peScenarios.length > 0 ? state.peScenarios : null,
    sharesByQuarter: sharesOverrides(state.quarterlyData['outstandingShares'], state.quarterlyData, state.outstandingShares),
    growthOverrides: cleanGrowthOverrides(state.growthOverrides),
    currentPrice: state.currentPrice || null,
    outstandingShares: state.outstandingShares || null,
    max52W: state.max52W || null,
    min52W: state.min52W || null,
    ...plan,
  };
}

/**
 * Quarters whose share count differs from that quarter's default (derived
 * from equity / BVPS, else the current outstanding shares). Equal values are
 * defaults the sheet showed, not user edits; keeping them would freeze old
 * counts, e.g. MBB before its stock dividend.
 */
export function sharesOverrides(
  sharesByQuarter: Record<string, Record<string, number>> | null | undefined,
  quarterlyData: Record<string, any>,
  currentShares: number,
  /** Default when the analysis was saved */
  savedShares?: number | null
): Record<string, Record<string, number>> | null {
  const result: Record<string, Record<string, number>> = {};
  for (const [year, quarters] of Object.entries(sharesByQuarter ?? {})) {
    for (const [quarter, shares] of Object.entries(quarters ?? {})) {
      const isDefault = shares === defaultShares(quarterlyData, year, quarter, currentShares) || shares === savedShares;
      if (!isDefault) (result[year] ??= {})[quarter] = shares;
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

/** Per-quarter assumptions to save: finite values only, null when there is none */
export function cleanGrowthOverrides(overrides: GrowthOverrides): GrowthOverrides | null {
  const cleaned: GrowthOverrides = {};
  for (const kind of ['revenue', 'grossMargin', 'netProfit'] as GrowthKind[]) {
    const entries = Object.entries(overrides[kind] ?? {}).filter(([, v]) => Number.isFinite(v));
    if (entries.length > 0) cleaned[kind] = Object.fromEntries(entries);
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

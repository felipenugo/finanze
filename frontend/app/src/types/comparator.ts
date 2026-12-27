import type { InstrumentType } from "./index"
import type { BenchmarkId, BenchmarkPoint } from "./benchmark"

export type ComparatorChartMode = "RETURN" | "DRAWDOWN" | "WHAT_IF"

export type ComparatorRangeKey =
  | "1M"
  | "3M"
  | "6M"
  | "YTD"
  | "1Y"
  | "3Y"
  | "5Y"
  | "ALL"

export interface InstrumentHistoryResponse {
  type: InstrumentType
  currency: string
  name?: string | null
  isin?: string | null
  ticker?: string | null
  source?: string | null
  points: BenchmarkPoint[]
}

export type ComparatorItemSpec =
  | {
      id: string
      kind: "BENCHMARK"
      benchmarkId: BenchmarkId
      label: string
      sublabel?: string
    }
  | {
      id: string
      kind: "INSTRUMENT"
      instrumentType: InstrumentType
      isin?: string | null
      ticker?: string | null
      name: string
      label: string
      sublabel?: string
    }

export interface ComparatorLoadedSeries {
  id: string
  kind: "PORTFOLIO" | "BENCHMARK" | "INSTRUMENT"
  label: string
  sublabel?: string
  color: string
  points: BenchmarkPoint[]
}

export interface ComparatorSeriesMetrics {
  id: string
  kind: "PORTFOLIO" | "BENCHMARK" | "INSTRUMENT"
  label: string
  sublabel?: string
  color: string
  totalReturn: number
  cagr: number | null
  spreadPp: number | null
  volatility: number | null
  maxDrawdown: number
  sharpe: number | null
  beta: number | null
  correlation: number | null
  finalWhatIf: number
}

export interface ComparatorChartRow {
  date: string
  ts: number
  [key: string]: number | string
}

export interface ComparatorComputation {
  startDate: string
  endDate: string
  rows: ComparatorChartRow[]
  metrics: ComparatorSeriesMetrics[]
}

export interface ComparatorPreset {
  id: string
  name: string
  items: ComparatorItemSpec[]
}

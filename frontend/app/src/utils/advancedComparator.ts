import type { BenchmarkPoint } from "@/types/benchmark"
import type {
  ComparatorChartRow,
  ComparatorComputation,
  ComparatorLoadedSeries,
  ComparatorRangeKey,
  ComparatorSeriesMetrics,
} from "@/types/comparator"
import type { GainsTimelinePoint } from "@/types/gainsTimeline"

const TRADING_DAYS_PER_YEAR = 252
const MS_PER_DAY = 86_400_000
const DEFAULT_INITIAL_CAPITAL = 10_000

export function comparatorDayTime(day: string): number {
  const [year, month, date] = day.split("-").map(Number)
  return new Date(year, month - 1, date).getTime()
}

export function formatIsoDate(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${date.getFullYear()}-${month}-${day}`
}

export function getComparatorRangeStart(
  range: ComparatorRangeKey,
): string | undefined {
  if (range === "ALL") return undefined
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  if (range === "1M") date.setMonth(date.getMonth() - 1)
  else if (range === "3M") date.setMonth(date.getMonth() - 3)
  else if (range === "6M") date.setMonth(date.getMonth() - 6)
  else if (range === "YTD") date.setMonth(0, 1)
  else if (range === "1Y") date.setFullYear(date.getFullYear() - 1)
  else if (range === "3Y") date.setFullYear(date.getFullYear() - 3)
  else if (range === "5Y") date.setFullYear(date.getFullYear() - 5)
  return formatIsoDate(date)
}

function isValidPositive(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0
}

function returnFlows(point: GainsTimelinePoint): number {
  return point.net_return_flows ?? point.net_contributions
}

function buildLookup(points: BenchmarkPoint[]) {
  const valid = points.filter(p => isValidPositive(p.value))
  let cursor = -1
  return {
    firstDate: valid.length > 0 ? valid[0].date : null,
    lastDate: valid.length > 0 ? valid[valid.length - 1].date : null,
    valid,
    reset() {
      cursor = -1
    },
    valueAt(date: string): number | null {
      while (cursor + 1 < valid.length && valid[cursor + 1].date <= date) {
        cursor++
      }
      return cursor >= 0 ? valid[cursor].value : null
    },
  }
}

function computeStats(
  dailyReturns: number[],
  referenceReturns: number[] | null,
  totalReturn: number,
  spanDays: number,
): Pick<
  ComparatorSeriesMetrics,
  "cagr" | "volatility" | "sharpe" | "beta" | "correlation"
> {
  const cagr =
    spanDays >= 30 && 1 + totalReturn > 0
      ? Math.pow(1 + totalReturn, 365.25 / spanDays) - 1
      : null

  const n = dailyReturns.length
  if (n < 3) {
    return {
      cagr,
      volatility: null,
      sharpe: null,
      beta: null,
      correlation: null,
    }
  }

  const mean = dailyReturns.reduce((acc, r) => acc + r, 0) / n
  let varianceSum = 0
  for (let i = 0; i < n; i++) {
    const diff = dailyReturns[i] - mean
    varianceSum += diff * diff
  }
  const sampleStd = Math.sqrt(varianceSum / (n - 1))
  const volatility =
    sampleStd > 0 ? sampleStd * Math.sqrt(TRADING_DAYS_PER_YEAR) : 0
  const sharpe =
    sampleStd > 1e-10
      ? (mean / sampleStd) * Math.sqrt(TRADING_DAYS_PER_YEAR)
      : null

  let beta: number | null = null
  let correlation: number | null = null
  if (referenceReturns && referenceReturns.length === n) {
    const refMean = referenceReturns.reduce((acc, r) => acc + r, 0) / n
    let covSum = 0
    let refVarSum = 0
    for (let i = 0; i < n; i++) {
      const dx = dailyReturns[i] - mean
      const dy = referenceReturns[i] - refMean
      covSum += dx * dy
      refVarSum += dy * dy
    }
    if (refVarSum > 1e-12) {
      beta = covSum / refVarSum
      if (varianceSum > 1e-12) {
        correlation = covSum / Math.sqrt(varianceSum * refVarSum)
      }
    }
  }

  return { cagr, volatility, sharpe, beta, correlation }
}

export function buildMultiSeriesComparison(options: {
  portfolioId?: string
  portfolioLabel?: string
  portfolioColor?: string
  portfolioPoints?: GainsTimelinePoint[] | null
  includePortfolio?: boolean
  observedUntil?: string | null
  externalSeries: ComparatorLoadedSeries[]
  fromDate?: string
  toDate?: string
  initialCapital?: number
}): ComparatorComputation | null {
  const {
    portfolioId = "PORTFOLIO",
    portfolioLabel = "Portfolio",
    portfolioColor = "hsl(var(--chart-1))",
    portfolioPoints,
    includePortfolio = true,
    observedUntil,
    externalSeries,
    fromDate,
    toDate,
    initialCapital = DEFAULT_INITIAL_CAPITAL,
  } = options

  const validPortfolio =
    includePortfolio && portfolioPoints?.length
      ? portfolioPoints.filter(
          (p): p is GainsTimelinePoint & { index: number } =>
            isValidPositive(p.index) &&
            (!fromDate || p.date >= fromDate) &&
            (!toDate || p.date <= toDate) &&
            (!observedUntil || p.date <= observedUntil),
        )
      : []

  const lookups = externalSeries
    .map(series => ({
      series,
      lookup: buildLookup(series.points),
    }))
    .filter(entry => entry.lookup.firstDate !== null)

  const hasPortfolio = validPortfolio.length >= 2
  if (!hasPortfolio && lookups.length === 0) return null

  const candidateStarts: string[] = []
  if (hasPortfolio) {
    candidateStarts.push(validPortfolio[0].date)
  }
  for (const { lookup } of lookups) {
    if (fromDate && lookup.firstDate! <= fromDate) {
      candidateStarts.push(fromDate)
    } else {
      candidateStarts.push(lookup.firstDate!)
    }
  }
  const commonStart = candidateStarts.reduce((a, b) => (a > b ? a : b))

  const candidateEnds: string[] = []
  if (hasPortfolio) {
    candidateEnds.push(validPortfolio[validPortfolio.length - 1].date)
  }
  for (const { lookup } of lookups) {
    if (lookup.lastDate) candidateEnds.push(lookup.lastDate)
  }
  if (candidateEnds.length === 0) return null
  let commonEnd = hasPortfolio
    ? validPortfolio[validPortfolio.length - 1].date
    : candidateEnds.reduce((a, b) => (a > b ? a : b))
  if (toDate && toDate < commonEnd) commonEnd = toDate
  if (lookups.length > 0) {
    const maxExternalEnd = lookups.reduce(
      (max, item) =>
        item.lookup.lastDate! > max ? item.lookup.lastDate! : max,
      lookups[0].lookup.lastDate!,
    )
    if (hasPortfolio && maxExternalEnd < commonEnd) {
      commonEnd = maxExternalEnd
    }
  }
  if (commonStart > commonEnd) return null

  const dateSet = new Set<string>()
  const portfolioByDate = new Map<
    string,
    GainsTimelinePoint & { index: number }
  >()
  if (hasPortfolio) {
    for (const p of validPortfolio) {
      if (p.date >= commonStart && p.date <= commonEnd) {
        dateSet.add(p.date)
        portfolioByDate.set(p.date, p)
      }
    }
  } else {
    for (const { lookup } of lookups) {
      for (const p of lookup.valid) {
        if (p.date >= commonStart && p.date <= commonEnd) {
          dateSet.add(p.date)
        }
      }
    }
  }

  const dates = Array.from(dateSet).sort()
  if (dates.length < 2) return null

  const allSpecs: {
    id: string
    kind: "PORTFOLIO" | "BENCHMARK" | "INSTRUMENT"
    label: string
    sublabel?: string
    color: string
  }[] = []
  if (hasPortfolio) {
    allSpecs.push({
      id: portfolioId,
      kind: "PORTFOLIO",
      label: portfolioLabel,
      color: portfolioColor,
    })
  }
  for (const { series } of lookups) {
    allSpecs.push({
      id: series.id,
      kind: series.kind,
      label: series.label,
      sublabel: series.sublabel,
      color: series.color,
    })
  }

  const startValues = new Map<string, number>()
  const prevValues = new Map<string, number>()
  const peakValues = new Map<string, number>()
  const whatIfValues = new Map<string, number>()
  const maxDrawdowns = new Map<string, number>()
  const dailyReturnsBySeries = new Map<string, number[]>()

  for (const spec of allSpecs) {
    maxDrawdowns.set(spec.id, 0)
    dailyReturnsBySeries.set(spec.id, [])
  }
  for (const { lookup } of lookups) {
    lookup.reset()
  }

  const rows: ComparatorChartRow[] = []
  let previousFlow = 0
  let lastPortfolioPoint: (GainsTimelinePoint & { index: number }) | null = null

  for (const date of dates) {
    const portfolioPoint: (GainsTimelinePoint & { index: number }) | null =
      hasPortfolio
        ? (portfolioByDate.get(date) ?? lastPortfolioPoint)
        : null
    if (portfolioPoint) lastPortfolioPoint = portfolioPoint

    const stepValues = new Map<string, number>()
    if (hasPortfolio && portfolioPoint) {
      stepValues.set(portfolioId, portfolioPoint.index)
    }
    for (const { series, lookup } of lookups) {
      const val = lookup.valueAt(date) ?? prevValues.get(series.id) ?? null
      if (val != null && val > 0) {
        stepValues.set(series.id, val)
      }
    }

    if (stepValues.size < allSpecs.length) {
      continue
    }

    const isFirstRow = rows.length === 0
    const currentFlow = portfolioPoint ? returnFlows(portfolioPoint) : 0
    const deltaFlow = isFirstRow ? 0 : currentFlow - previousFlow
    previousFlow = currentFlow

    const baseInitialMoney =
      hasPortfolio && portfolioPoint ? portfolioPoint.value : initialCapital

    const row: ComparatorChartRow = {
      date,
      ts: comparatorDayTime(date),
    }

    for (const spec of allSpecs) {
      const val = stepValues.get(spec.id)!
      if (isFirstRow) {
        startValues.set(spec.id, val)
        prevValues.set(spec.id, val)
        peakValues.set(spec.id, val)
        whatIfValues.set(spec.id, baseInitialMoney)
      } else {
        const prev = prevValues.get(spec.id)!
        const dailyRet = val / prev - 1
        dailyReturnsBySeries.get(spec.id)!.push(dailyRet)

        const nextPeak = Math.max(peakValues.get(spec.id)!, val)
        peakValues.set(spec.id, nextPeak)

        if (spec.kind === "PORTFOLIO" && portfolioPoint) {
          whatIfValues.set(spec.id, portfolioPoint.value)
        } else {
          const prevWhatIf = whatIfValues.get(spec.id)!
          whatIfValues.set(spec.id, (prevWhatIf * val) / prev + deltaFlow)
        }
        prevValues.set(spec.id, val)
      }

      const startVal = startValues.get(spec.id)!
      const peakVal = peakValues.get(spec.id)!
      const cumRet = val / startVal - 1
      const drawdown = val / peakVal - 1
      if (drawdown < maxDrawdowns.get(spec.id)!) {
        maxDrawdowns.set(spec.id, drawdown)
      }

      row[`ret_${spec.id}`] = cumRet
      row[`dd_${spec.id}`] = drawdown
      row[`val_${spec.id}`] = whatIfValues.get(spec.id)!
    }

    rows.push(row)
  }

  if (rows.length < 2) return null

  const firstRow = rows[0]
  const lastRow = rows[rows.length - 1]
  const spanDays = Math.max(1, (lastRow.ts - firstRow.ts) / MS_PER_DAY)

  const referenceSpec =
    allSpecs.find(s => s.kind === "BENCHMARK") ??
    allSpecs.find(s => s.kind !== "PORTFOLIO") ??
    allSpecs[0]
  const referenceReturns =
    dailyReturnsBySeries.get(referenceSpec.id) ?? null
  const portfolioFinalReturn = hasPortfolio
    ? Number(lastRow[`ret_${portfolioId}`] ?? 0)
    : null

  const metrics: ComparatorSeriesMetrics[] = allSpecs.map(spec => {
    const totalReturn = Number(lastRow[`ret_${spec.id}`] ?? 0)
    const dailyRets = dailyReturnsBySeries.get(spec.id) ?? []
    const stats = computeStats(
      dailyRets,
      spec.id === referenceSpec.id ? null : referenceReturns,
      totalReturn,
      spanDays,
    )
    return {
      id: spec.id,
      kind: spec.kind,
      label: spec.label,
      sublabel: spec.sublabel,
      color: spec.color,
      totalReturn,
      cagr: stats.cagr,
      spreadPp:
        portfolioFinalReturn != null && spec.id !== portfolioId
          ? (portfolioFinalReturn - totalReturn) * 100
          : null,
      volatility: stats.volatility,
      maxDrawdown: maxDrawdowns.get(spec.id) ?? 0,
      sharpe: stats.sharpe,
      beta: spec.id === referenceSpec.id ? 1 : stats.beta,
      correlation: spec.id === referenceSpec.id ? 1 : stats.correlation,
      finalWhatIf: Number(lastRow[`val_${spec.id}`] ?? 0),
    }
  })

  return {
    startDate: firstRow.date,
    endDate: lastRow.date,
    rows,
    metrics,
  }
}

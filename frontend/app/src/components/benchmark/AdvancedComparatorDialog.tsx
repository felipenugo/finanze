import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import {
  ArrowDown,
  ArrowUp,
  Bookmark,
  Check,
  Eye,
  EyeOff,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react"
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts"

import { Button } from "@/components/ui/Button"
import { LoadingSpinner } from "@/components/ui/LoadingSpinner"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/Popover"
import { Sensitive } from "@/components/ui/Sensitive"
import { useI18n } from "@/i18n"
import {
  formatCurrency,
  formatDate,
  formatPercentTick,
  formatSignedNumber,
  formatSignedPercent,
} from "@/lib/formatters"
import { cn } from "@/lib/utils"
import {
  getBenchmarkHistory,
  getGainsTimeline,
  getInstrumentHistory,
  getInstruments,
} from "@/services/api"
import { InstrumentType, type InstrumentInfo } from "@/types"
import {
  BENCHMARK_IDS,
  type BenchmarkCurrency,
  type BenchmarkId,
  type BenchmarkPoint,
} from "@/types/benchmark"
import type {
  ComparatorChartMode,
  ComparatorItemSpec,
  ComparatorLoadedSeries,
  ComparatorPreset,
  ComparatorRangeKey,
  ComparatorSeriesMetrics,
} from "@/types/comparator"
import type {
  GainsTimeline,
  GainsTimelineQuery,
} from "@/types/gainsTimeline"
import {
  buildMultiSeriesComparison,
  comparatorDayTime,
  getComparatorRangeStart,
} from "@/utils/advancedComparator"
import { isBenchmarkCurrency } from "@/utils/benchmarkComparison"

const PRESETS_STORAGE_KEY = "finanze-comparator-presets-v1"
const MAX_COMPARISON_SERIES = 6

const SERIES_PALETTE = [
  "#f59e0b",
  "#10b981",
  "#a855f7",
  "#ef4444",
  "#06b6d4",
  "#ec4899",
]

const RANGE_OPTIONS: ComparatorRangeKey[] = [
  "1M",
  "3M",
  "6M",
  "YTD",
  "1Y",
  "3Y",
  "5Y",
  "ALL",
]

type SearchFilterType = "ALL" | InstrumentType
type SortField =
  | "totalReturn"
  | "cagr"
  | "spreadPp"
  | "volatility"
  | "maxDrawdown"
  | "sharpe"
  | "beta"
  | "finalWhatIf"

const ISIN_REGEX = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/i

function loadStoredPresets(): ComparatorPreset[] {
  try {
    const raw = localStorage.getItem(PRESETS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveStoredPresets(presets: ComparatorPreset[]): void {
  try {
    localStorage.setItem(PRESETS_STORAGE_KEY, JSON.stringify(presets))
  } catch {
    /* ignore */
  }
}

interface SeriesFetchEntry {
  points: BenchmarkPoint[] | null
  loading: boolean
  error: boolean
}

export interface AdvancedComparatorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  currency: string
  portfolioLabel?: string
  initialTimeline?: GainsTimeline | null
  portfolioQuery?: GainsTimelineQuery | null
  initialBenchmarkId?: BenchmarkId | null
  initialRange?: ComparatorRangeKey
}

export function AdvancedComparatorDialog({
  open,
  onOpenChange,
  currency,
  portfolioLabel,
  initialTimeline,
  portfolioQuery,
  initialBenchmarkId,
  initialRange = "1Y",
}: AdvancedComparatorDialogProps) {
  const { t, locale } = useI18n()
  const activeCurrency: BenchmarkCurrency = isBenchmarkCurrency(currency)
    ? currency
    : "EUR"

  const [mode, setMode] = useState<ComparatorChartMode>("RETURN")
  const [range, setRange] = useState<ComparatorRangeKey>(initialRange)
  const [customFrom, setCustomFrom] = useState("")
  const [customTo, setCustomTo] = useState("")
  const [includePortfolio, setIncludePortfolio] = useState(true)
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(() => new Set())

  const [items, setItems] = useState<ComparatorItemSpec[]>(() => {
    const startBenchmarks: BenchmarkId[] = initialBenchmarkId
      ? [initialBenchmarkId]
      : ["SP500", "MSCI_WORLD"]
    return startBenchmarks.map(bid => ({
      id: `BENCHMARK:${bid}`,
      kind: "BENCHMARK",
      benchmarkId: bid,
      label: t.benchmarks.names[bid],
    }))
  })

  const [portfolioTimeline, setPortfolioTimeline] =
    useState<GainsTimeline | null>(initialTimeline ?? null)
  const [portfolioLoading, setPortfolioLoading] = useState(false)

  const [seriesData, setSeriesData] = useState<
    Record<string, SeriesFetchEntry>
  >({})
  const seriesCacheRef = useRef<Map<string, BenchmarkPoint[]>>(new Map())

  const [searchQuery, setSearchQuery] = useState("")
  const [searchFilter, setSearchFilter] = useState<SearchFilterType>("ALL")
  const [searchResults, setSearchResults] = useState<InstrumentInfo[]>([])
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)

  const [presets, setPresets] = useState<ComparatorPreset[]>(loadStoredPresets)
  const [presetName, setPresetName] = useState("")

  const [sortBy, setSortBy] = useState<SortField>("totalReturn")
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc")

  useEffect(() => {
    if (!open) return
    if (initialTimeline && !portfolioQuery) {
      setPortfolioTimeline(initialTimeline)
    }
  }, [open, initialTimeline, portfolioQuery])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false)
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [open, onOpenChange])

  const effectiveFrom = useMemo(() => {
    if (customFrom || customTo) return customFrom || undefined
    return getComparatorRangeStart(range)
  }, [range, customFrom, customTo])

  const effectiveTo = useMemo(() => {
    if (customFrom || customTo) return customTo || undefined
    return undefined
  }, [customFrom, customTo])

  useEffect(() => {
    if (!open) return
    if (!portfolioQuery) {
      setPortfolioTimeline(initialTimeline ?? null)
      return
    }

    let cancelled = false
    setPortfolioLoading(true)
    getGainsTimeline({
      ...portfolioQuery,
      base_currency: activeCurrency,
      from_date: effectiveFrom,
      to_date: effectiveTo,
    })
      .then(res => {
        if (!cancelled) setPortfolioTimeline(res)
      })
      .catch(() => {
        if (!cancelled && initialTimeline) {
          setPortfolioTimeline(initialTimeline)
        }
      })
      .finally(() => {
        if (!cancelled) setPortfolioLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, portfolioQuery, activeCurrency, effectiveFrom, effectiveTo, initialTimeline])

  useEffect(() => {
    if (!open) return
    let cancelled = false

    items.forEach(item => {
      const cacheKey = `${item.id}|${activeCurrency}`
      const cachedPoints = seriesCacheRef.current.get(cacheKey)
      if (cachedPoints) {
        setSeriesData(prev => {
          if (prev[item.id]?.points === cachedPoints && !prev[item.id]?.loading)
            return prev
          return {
            ...prev,
            [item.id]: { points: cachedPoints, loading: false, error: false },
          }
        })
        return
      }

      setSeriesData(prev => ({
        ...prev,
        [item.id]: {
          points: prev[item.id]?.points ?? null,
          loading: true,
          error: false,
        },
      }))

      const promise =
        item.kind === "BENCHMARK"
          ? getBenchmarkHistory(item.benchmarkId, activeCurrency).then(
              res => res.points,
            )
          : getInstrumentHistory({
              type: item.instrumentType,
              currency: activeCurrency,
              isin: item.isin,
              ticker: item.ticker,
              name: item.name,
            }).then(res => res.points)

      promise
        .then(points => {
          seriesCacheRef.current.set(cacheKey, points)
          if (!cancelled) {
            setSeriesData(prev => ({
              ...prev,
              [item.id]: { points, loading: false, error: false },
            }))
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSeriesData(prev => ({
              ...prev,
              [item.id]: { points: null, loading: false, error: true },
            }))
          }
        })
    })

    return () => {
      cancelled = true
    }
  }, [open, items, activeCurrency])

  useEffect(() => {
    if (!open) return
    const trimmed = searchQuery.trim()
    if (trimmed.length < 2) {
      setSearchResults([])
      setSearchLoading(false)
      return
    }

    let cancelled = false
    setSearchLoading(true)
    const timer = window.setTimeout(async () => {
      const isIsin = ISIN_REGEX.test(trimmed)
      const typesToQuery: InstrumentType[] =
        searchFilter === "ALL"
          ? [InstrumentType.MUTUAL_FUND, InstrumentType.ETF]
          : [searchFilter]

      try {
        const responses = await Promise.allSettled(
          typesToQuery.map(insType =>
            getInstruments({
              type: insType,
              isin: isIsin ? trimmed.toUpperCase() : undefined,
              name: isIsin ? undefined : trimmed,
            }),
          ),
        )
        if (cancelled) return

        const seen = new Set<string>()
        const merged: InstrumentInfo[] = []
        responses.forEach((res, idx) => {
          if (res.status !== "fulfilled") return
          const fallbackType = typesToQuery[idx]
          for (const entry of res.value.entries ?? []) {
            const entryType = entry.type || fallbackType
            const key = `${entryType}:${(entry.isin || entry.symbol || entry.name || "").toUpperCase()}`
            if (!key || seen.has(key)) continue
            seen.add(key)
            merged.push({ ...entry, type: entryType })
          }
        })
        setSearchResults(merged.slice(0, 20))
      } catch {
        if (!cancelled) setSearchResults([])
      } finally {
        if (!cancelled) setSearchLoading(false)
      }
    }, 320)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [open, searchQuery, searchFilter])

  const toggleBenchmark = useCallback(
    (bid: BenchmarkId) => {
      const id = `BENCHMARK:${bid}`
      setItems(prev => {
        if (prev.some(item => item.id === id)) {
          return prev.filter(item => item.id !== id)
        }
        if (prev.length >= MAX_COMPARISON_SERIES) return prev
        return [
          ...prev,
          {
            id,
            kind: "BENCHMARK",
            benchmarkId: bid,
            label: t.benchmarks.names[bid],
          },
        ]
      })
    },
    [t.benchmarks.names],
  )

  const addInstrument = useCallback((entry: InstrumentInfo) => {
    const keyPart = (entry.isin || entry.symbol || entry.name || "").trim()
    if (!keyPart) return
    const id = `INSTRUMENT:${entry.type}:${keyPart.toUpperCase()}`
    setItems(prev => {
      if (prev.some(item => item.id === id)) return prev
      if (prev.length >= MAX_COMPARISON_SERIES) return prev
      const displayName = (entry.name || keyPart).trim()
      const sublabel = entry.isin || entry.symbol || undefined
      return [
        ...prev,
        {
          id,
          kind: "INSTRUMENT",
          instrumentType: entry.type,
          isin: entry.isin,
          ticker: entry.symbol,
          name: displayName,
          label: displayName,
          sublabel,
        },
      ]
    })
    setSearchOpen(false)
    setSearchQuery("")
  }, [])

  const removeItem = useCallback((id: string) => {
    setItems(prev => prev.filter(item => item.id !== id))
    setHiddenIds(prev => {
      if (!prev.has(id)) return prev
      const next = new Set(prev)
      next.delete(id)
      return next
    })
  }, [])

  const toggleVisibility = useCallback((id: string) => {
    setHiddenIds(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const saveCurrentPreset = useCallback(() => {
    const clean = presetName.trim()
    if (!clean || items.length === 0) return
    const nextPreset: ComparatorPreset = {
      id: `${Date.now()}`,
      name: clean,
      items,
    }
    const updated = [...presets, nextPreset]
    setPresets(updated)
    saveStoredPresets(updated)
    setPresetName("")
  }, [presetName, items, presets])

  const deletePreset = useCallback(
    (presetId: string) => {
      const updated = presets.filter(p => p.id !== presetId)
      setPresets(updated)
      saveStoredPresets(updated)
    },
    [presets],
  )

  const loadedExternalSeries = useMemo<ComparatorLoadedSeries[]>(() => {
    const list: ComparatorLoadedSeries[] = []
    items.forEach((item, idx) => {
      const entry = seriesData[item.id]
      const points = entry?.points
      if (!points || points.length === 0) return
      list.push({
        id: item.id,
        kind: item.kind,
        label: item.label,
        sublabel: item.sublabel,
        color: SERIES_PALETTE[idx % SERIES_PALETTE.length],
        points,
      })
    })
    return list
  }, [items, seriesData])

  const hasPortfolioPoints = Boolean(
    portfolioTimeline?.points?.some(p => p.index != null),
  )

  const computation = useMemo(() => {
    const visibleExternal = loadedExternalSeries.filter(
      s => !hiddenIds.has(s.id),
    )
    const showPortfolio =
      includePortfolio && hasPortfolioPoints && !hiddenIds.has("PORTFOLIO")

    return buildMultiSeriesComparison({
      portfolioId: "PORTFOLIO",
      portfolioLabel: portfolioLabel || t.benchmarks.yourInvestments,
      portfolioColor: "hsl(var(--chart-1))",
      portfolioPoints: portfolioTimeline?.points,
      includePortfolio: showPortfolio,
      observedUntil: portfolioTimeline?.observed_until,
      externalSeries: visibleExternal,
      fromDate: effectiveFrom,
      toDate: effectiveTo,
    })
  }, [
    loadedExternalSeries,
    hiddenIds,
    includePortfolio,
    hasPortfolioPoints,
    portfolioLabel,
    t.benchmarks.yourInvestments,
    portfolioTimeline,
    effectiveFrom,
    effectiveTo,
  ])

  const sortedMetrics = useMemo(() => {
    if (!computation) return []
    const list = [...computation.metrics]
    list.sort((a, b) => {
      const av = a[sortBy]
      const bv = b[sortBy]
      if (av == null && bv == null) return 0
      if (av == null) return 1
      if (bv == null) return -1
      return sortDir === "desc" ? bv - av : av - bv
    })
    return list
  }, [computation, sortBy, sortDir])

  const handleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortDir(prev => (prev === "desc" ? "asc" : "desc"))
    } else {
      setSortBy(field)
      setSortDir("desc")
    }
  }

  const formatAxisDate = useCallback(
    (ts: number) => {
      const date = new Date(ts)
      if (Number.isNaN(date.getTime())) return ""
      const sameYear = date.getFullYear() === new Date().getFullYear()
      return formatDate(date, locale, {
        month: "short",
        day: "numeric",
        ...(sameYear ? {} : { year: "2-digit" }),
      })
    },
    [locale],
  )

  const dataKeyPrefix =
    mode === "RETURN" ? "ret_" : mode === "DRAWDOWN" ? "dd_" : "val_"

  const anyLoading =
    portfolioLoading || items.some(item => seriesData[item.id]?.loading)

  const instrumentTypeBadge = (insType: InstrumentType) => {
    if (insType === InstrumentType.MUTUAL_FUND)
      return t.comparator.types.MUTUAL_FUND
    if (insType === InstrumentType.ETF) return t.comparator.types.ETF
    return t.comparator.types.STOCK
  }

  if (!open || typeof document === "undefined") return null

  return createPortal(
    <div
      className="fixed inset-0 z-[18040] flex items-center justify-center bg-black/60 p-2 sm:p-4 backdrop-blur-[2px]"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onOpenChange(false)
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t.comparator.title}
        className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <SlidersHorizontal className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-semibold truncate">
                {t.comparator.title}
              </h2>
              <p className="text-xs text-muted-foreground hidden sm:block">
                {t.comparator.subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 text-xs"
                >
                  <Bookmark className="h-3.5 w-3.5" />
                  <span>{t.comparator.presets}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="z-[18060] w-72 p-3 space-y-3"
              >
                <div className="space-y-1.5">
                  <p className="text-xs font-medium">
                    {t.comparator.savePreset}
                  </p>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={presetName}
                      onChange={e => setPresetName(e.target.value)}
                      placeholder={t.comparator.presetPlaceholder}
                      className="h-8 flex-1 rounded-md border border-input bg-background px-2.5 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                      onKeyDown={e => {
                        if (e.key === "Enter") saveCurrentPreset()
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 px-2.5 text-xs"
                      disabled={!presetName.trim() || items.length === 0}
                      onClick={saveCurrentPreset}
                    >
                      {t.common.save}
                    </Button>
                  </div>
                </div>
                {presets.length > 0 && (
                  <div className="space-y-1 border-t border-border pt-2">
                    {presets.map(preset => (
                      <div
                        key={preset.id}
                        className="flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted/60"
                      >
                        <button
                          type="button"
                          className="flex-1 truncate text-left font-medium"
                          onClick={() => setItems(preset.items)}
                        >
                          {preset.name}
                        </button>
                        <button
                          type="button"
                          onClick={() => deletePreset(preset.id)}
                          className="text-muted-foreground hover:text-destructive"
                          aria-label={t.common.delete}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </PopoverContent>
            </Popover>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 w-8 p-0"
              onClick={() => onOpenChange(false)}
              aria-label={t.common.close}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5">
          <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3 sm:p-4">
            <div className="flex flex-col lg:flex-row gap-3">
              <div className="relative flex-1">
                <div className="flex items-center gap-1.5 rounded-md border border-input bg-background px-2.5 focus-within:ring-1 focus-within:ring-ring">
                  <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchQuery}
                    onFocus={() => setSearchOpen(true)}
                    onChange={e => {
                      setSearchQuery(e.target.value)
                      setSearchOpen(true)
                    }}
                    placeholder={t.comparator.searchPlaceholder}
                    className="h-9 w-full bg-transparent text-xs sm:text-sm focus:outline-none"
                  />
                  {searchLoading && <LoadingSpinner size="sm" />}
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery("")
                        setSearchResults([])
                      }}
                      className="text-muted-foreground hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                {searchOpen && searchQuery.trim().length >= 2 && (
                  <div className="absolute left-0 right-0 top-10 z-30 max-h-64 overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg">
                    {searchLoading && searchResults.length === 0 ? (
                      <div className="flex items-center justify-center gap-2 py-4 text-xs text-muted-foreground">
                        <LoadingSpinner size="sm" />
                        <span>{t.comparator.searching}</span>
                      </div>
                    ) : searchResults.length === 0 ? (
                      <p className="py-4 text-center text-xs text-muted-foreground">
                        {t.comparator.noResults}
                      </p>
                    ) : (
                      searchResults.map(entry => {
                        const keyPart = (
                          entry.isin ||
                          entry.symbol ||
                          entry.name ||
                          ""
                        ).toUpperCase()
                        const entryId = `INSTRUMENT:${entry.type}:${keyPart}`
                        const alreadyAdded = items.some(i => i.id === entryId)
                        return (
                          <button
                            key={entryId}
                            type="button"
                            disabled={
                              alreadyAdded ||
                              items.length >= MAX_COMPARISON_SERIES
                            }
                            onClick={() => addInstrument(entry)}
                            className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                  {instrumentTypeBadge(entry.type)}
                                </span>
                                <span className="font-medium truncate">
                                  {entry.name || entry.isin || entry.symbol}
                                </span>
                              </div>
                              <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted-foreground">
                                {entry.isin && <span>ISIN: {entry.isin}</span>}
                                {entry.symbol && (
                                  <span>Ticker: {entry.symbol}</span>
                                )}
                                {entry.currency && (
                                  <span>{entry.currency}</span>
                                )}
                              </div>
                            </div>
                            {alreadyAdded ? (
                              <Check className="h-4 w-4 shrink-0 text-primary" />
                            ) : (
                              <Plus className="h-4 w-4 shrink-0 text-muted-foreground" />
                            )}
                          </button>
                        )
                      })
                    )}
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    "ALL",
                    InstrumentType.MUTUAL_FUND,
                    InstrumentType.ETF,
                    InstrumentType.STOCK,
                  ] as const
                ).map(filterOpt => (
                  <button
                    key={filterOpt}
                    type="button"
                    onClick={() => setSearchFilter(filterOpt)}
                    className={cn(
                      "h-8 rounded-md px-2.5 text-xs font-medium transition-colors",
                      searchFilter === filterOpt
                        ? "bg-primary text-primary-foreground"
                        : "bg-background border border-border text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {filterOpt === "ALL"
                      ? t.comparator.types.ALL
                      : instrumentTypeBadge(filterOpt)}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-[11px] font-medium text-muted-foreground mr-1">
                {t.comparator.quickBenchmarks}:
              </span>
              {BENCHMARK_IDS.map(bid => {
                const active = items.some(
                  item => item.id === `BENCHMARK:${bid}`,
                )
                return (
                  <button
                    key={bid}
                    type="button"
                    onClick={() => toggleBenchmark(bid)}
                    className={cn(
                      "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
                      active
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-background text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {active ? (
                      <Check className="h-3 w-3" />
                    ) : (
                      <Plus className="h-3 w-3" />
                    )}
                    {t.benchmarks.names[bid]}
                  </button>
                )
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
              {hasPortfolioPoints && (
                <div
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs font-medium",
                    (!includePortfolio || hiddenIds.has("PORTFOLIO")) &&
                      "opacity-50",
                  )}
                >
                  <span className="h-2.5 w-2.5 rounded-full bg-[hsl(var(--chart-1))]" />
                  <span>{portfolioLabel || t.benchmarks.yourInvestments}</span>
                  <button
                    type="button"
                    onClick={() => setIncludePortfolio(v => !v)}
                    className="ml-0.5 text-muted-foreground hover:text-foreground"
                    title={t.comparator.toggleSeries}
                  >
                    {includePortfolio ? (
                      <Eye className="h-3.5 w-3.5" />
                    ) : (
                      <EyeOff className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              )}

              {items.map((item, idx) => {
                const color = SERIES_PALETTE[idx % SERIES_PALETTE.length]
                const state = seriesData[item.id]
                const isHidden = hiddenIds.has(item.id)
                const isEmpty =
                  !state?.loading &&
                  !state?.error &&
                  state?.points != null &&
                  state.points.length === 0
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-1 text-xs",
                      isHidden && "opacity-45",
                    )}
                  >
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: color }}
                    />
                    <span className="max-w-[160px] truncate font-medium">
                      {item.label}
                    </span>
                    {item.sublabel && (
                      <span className="text-[10px] text-muted-foreground">
                        ({item.sublabel})
                      </span>
                    )}
                    {state?.loading && (
                      <LoadingSpinner size="sm" className="h-3 w-3" />
                    )}
                    {(state?.error || isEmpty) && (
                      <span title={t.comparator.seriesUnavailable}>
                        <TriangleAlert className="h-3.5 w-3.5 text-amber-500" />
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => toggleVisibility(item.id)}
                      className="text-muted-foreground hover:text-foreground"
                      title={t.comparator.toggleSeries}
                    >
                      {isHidden ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => removeItem(item.id)}
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={t.common.delete}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              {(["RETURN", "DRAWDOWN", "WHAT_IF"] as const).map(m => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={cn(
                    "rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                    mode === m
                      ? "bg-background text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t.comparator.modes[m]}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/30 px-2 py-1">
                {RANGE_OPTIONS.map(rk => {
                  const active = !customFrom && !customTo && range === rk
                  return (
                    <button
                      key={rk}
                      type="button"
                      onClick={() => {
                        setRange(rk)
                        setCustomFrom("")
                        setCustomTo("")
                      }}
                      className={cn(
                        "rounded px-2 py-0.5 text-[11px] font-medium uppercase transition-colors",
                        active
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {rk}
                    </button>
                  )
                })}
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                <input
                  type="date"
                  value={customFrom}
                  onChange={e => setCustomFrom(e.target.value)}
                  aria-label={t.comparator.fromDate}
                  className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                />
                <span className="text-muted-foreground">–</span>
                <input
                  type="date"
                  value={customTo}
                  onChange={e => setCustomTo(e.target.value)}
                  aria-label={t.comparator.toDate}
                  className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                />
                {(customFrom || customTo) && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomFrom("")
                      setCustomTo("")
                    }}
                    className="text-xs text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
            {computation ? (
              <>
                <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                  <span>
                    {formatDate(
                      new Date(comparatorDayTime(computation.startDate)),
                      locale,
                    )}{" "}
                    –{" "}
                    {formatDate(
                      new Date(comparatorDayTime(computation.endDate)),
                      locale,
                    )}
                  </span>
                  {anyLoading && (
                    <span className="inline-flex items-center gap-1.5">
                      <LoadingSpinner size="sm" className="h-3 w-3" />
                      {t.evolutionChart.loading}
                    </span>
                  )}
                </div>
                <div className="h-64 sm:h-80 lg:h-[360px]">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart
                      data={computation.rows}
                      margin={{ top: 10, right: 8, left: 4, bottom: 0 }}
                    >
                      <CartesianGrid
                        vertical={false}
                        stroke="hsl(var(--foreground))"
                        strokeDasharray="3 3"
                        strokeOpacity={0.08}
                      />
                      <XAxis
                        dataKey="ts"
                        type="number"
                        scale="time"
                        domain={["dataMin", "dataMax"]}
                        height={28}
                        tick={{ fontSize: 11 }}
                        tickLine={false}
                        axisLine={{
                          stroke: "hsl(var(--border))",
                          strokeWidth: 1,
                        }}
                        tickMargin={8}
                        minTickGap={48}
                        tickFormatter={formatAxisDate}
                      />
                      <YAxis
                        orientation="right"
                        width={56}
                        domain={["auto", "auto"]}
                        tick={{ fontSize: 10 }}
                        tickLine={false}
                        axisLine={false}
                        tickFormatter={val =>
                          mode === "WHAT_IF"
                            ? formatCurrency(Number(val), locale, activeCurrency)
                            : formatPercentTick(Number(val), locale)
                        }
                      />
                      {mode !== "WHAT_IF" && (
                        <ReferenceLine
                          y={0}
                          stroke="hsl(var(--muted-foreground))"
                          strokeOpacity={0.45}
                        />
                      )}
                      <Tooltip
                        content={({ active, payload }) => {
                          if (!active || !payload?.length) return null
                          const row = payload[0].payload as Record<
                            string,
                            number | string
                          >
                          const sortedEntries = [...computation.metrics]
                            .map(m => ({
                              metric: m,
                              val: Number(
                                row[`${dataKeyPrefix}${m.id}`] ?? 0,
                              ),
                            }))
                            .sort((a, b) => b.val - a.val)

                          return (
                            <div className="min-w-[220px] rounded-lg border border-border bg-background/95 px-3 py-2.5 text-xs shadow-xl backdrop-blur">
                              <p className="mb-1.5 font-semibold">
                                {formatDate(
                                  new Date(Number(row.ts)),
                                  locale,
                                )}
                              </p>
                              <div className="space-y-1">
                                {sortedEntries.map(({ metric, val }) => (
                                  <div
                                    key={metric.id}
                                    className="flex items-center justify-between gap-4"
                                  >
                                    <span className="flex items-center gap-1.5 min-w-0">
                                      <span
                                        className="h-2 w-2 shrink-0 rounded-full"
                                        style={{
                                          backgroundColor: metric.color,
                                        }}
                                      />
                                      <span className="truncate max-w-[140px]">
                                        {metric.label}
                                      </span>
                                    </span>
                                    <span className="font-semibold tabular-nums">
                                      {mode === "WHAT_IF" ? (
                                        <Sensitive>
                                          {formatCurrency(
                                            val,
                                            locale,
                                            activeCurrency,
                                          )}
                                        </Sensitive>
                                      ) : (
                                        formatSignedPercent(val, locale, 2)
                                      )}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )
                        }}
                      />
                      {computation.metrics.map(m => (
                        <Line
                          key={m.id}
                          type="monotone"
                          dataKey={`${dataKeyPrefix}${m.id}`}
                          name={m.label}
                          stroke={m.color}
                          strokeWidth={m.kind === "PORTFOLIO" ? 2.5 : 2}
                          strokeDasharray={
                            m.kind === "BENCHMARK" ? "5 4" : undefined
                          }
                          dot={false}
                          isAnimationActive={false}
                        />
                      ))}
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : (
              <div className="flex h-64 flex-col items-center justify-center gap-2 text-center text-sm text-muted-foreground">
                {anyLoading ? (
                  <span className="inline-flex items-center gap-2">
                    <LoadingSpinner size="sm" />
                    {t.evolutionChart.loading}
                  </span>
                ) : (
                  <span>{t.comparator.emptyComparison}</span>
                )}
              </div>
            )}
          </div>

          {sortedMetrics.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2.5">{t.comparator.columns.series}</th>
                    {(
                      [
                        ["totalReturn", t.comparator.columns.totalReturn],
                        ["cagr", t.comparator.columns.cagr],
                        ["spreadPp", t.comparator.columns.spread],
                        ["volatility", t.comparator.columns.volatility],
                        ["maxDrawdown", t.comparator.columns.maxDrawdown],
                        ["sharpe", t.comparator.columns.sharpe],
                        ["beta", t.comparator.columns.betaCorr],
                        ["finalWhatIf", t.comparator.columns.whatIf],
                      ] as [SortField, string][]
                    ).map(([field, label]) => (
                      <th key={field} className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => handleSort(field)}
                          className="inline-flex items-center justify-end gap-1 hover:text-foreground"
                        >
                          <span>{label}</span>
                          {sortBy === field &&
                            (sortDir === "desc" ? (
                              <ArrowDown className="h-3 w-3" />
                            ) : (
                              <ArrowUp className="h-3 w-3" />
                            ))}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {sortedMetrics.map((m: ComparatorSeriesMetrics) => (
                    <tr
                      key={m.id}
                      className={cn(
                        "hover:bg-muted/30",
                        m.kind === "PORTFOLIO" && "bg-primary/5 font-medium",
                      )}
                    >
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: m.color }}
                          />
                          <div className="min-w-0">
                            <p className="truncate max-w-[200px] font-medium">
                              {m.label}
                            </p>
                            {m.sublabel && (
                              <p className="text-[10px] text-muted-foreground">
                                {m.sublabel}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2.5 text-right tabular-nums font-medium",
                          m.totalReturn > 0
                            ? "text-green-600 dark:text-green-400"
                            : m.totalReturn < 0
                              ? "text-red-600 dark:text-red-400"
                              : "",
                        )}
                      >
                        {formatSignedPercent(m.totalReturn, locale, 2)}
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2.5 text-right tabular-nums",
                          m.cagr != null && m.cagr > 0
                            ? "text-green-600 dark:text-green-400"
                            : m.cagr != null && m.cagr < 0
                              ? "text-red-600 dark:text-red-400"
                              : "text-muted-foreground",
                        )}
                      >
                        {m.cagr != null
                          ? formatSignedPercent(m.cagr, locale, 2)
                          : "—"}
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2.5 text-right tabular-nums",
                          m.spreadPp != null && m.spreadPp > 0
                            ? "text-green-600 dark:text-green-400"
                            : m.spreadPp != null && m.spreadPp < 0
                              ? "text-red-600 dark:text-red-400"
                              : "text-muted-foreground",
                        )}
                      >
                        {m.spreadPp != null
                          ? t.benchmarks.percentagePoints.replace(
                              "{value}",
                              formatSignedNumber(m.spreadPp, locale, 1),
                            )
                          : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {m.volatility != null
                          ? formatPercentTick(m.volatility, locale)
                          : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-red-600 dark:text-red-400">
                        {formatSignedPercent(m.maxDrawdown, locale, 2)}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {m.sharpe != null ? m.sharpe.toFixed(2) : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                        {m.beta != null && m.correlation != null
                          ? `${m.beta.toFixed(2)} / ${m.correlation.toFixed(2)}`
                          : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-medium">
                        <Sensitive>
                          {formatCurrency(
                            m.finalWhatIf,
                            locale,
                            activeCurrency,
                          )}
                        </Sensitive>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

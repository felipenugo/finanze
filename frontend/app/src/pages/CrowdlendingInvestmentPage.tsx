import React, { useMemo, useState } from "react"
import { motion } from "framer-motion"
import { useNavigate } from "react-router-dom"
import { ArrowLeft, Layers, Percent, TrendingUp } from "lucide-react"
import { useI18n } from "@/i18n"
import { useFinancialData } from "@/context/FinancialDataContext"
import { useAppContext } from "@/context/AppContext"
import { Card, CardContent } from "@/components/ui/Card"
import { EmptyState } from "@/components/ui/EmptyState"
import { Button } from "@/components/ui/Button"
import { LoadingSpinner } from "@/components/ui/LoadingSpinner"
import { FormattedMarketValue } from "@/components/ui/FormattedMarketValue"
import { Sensitive } from "@/components/ui/Sensitive"
import { PinAssetButton } from "@/components/ui/PinAssetButton"
import { CategoryGoalButton } from "@/components/goals/CategoryGoalButton"
import { EntityBadge } from "@/components/ui/EntityBadge"
import { InvestmentFilters } from "@/components/InvestmentFilters"
import { InvestmentDistributionChart } from "@/components/InvestmentDistributionChart"
import { InvestmentEvolutionTimeline } from "@/components/InvestmentEvolutionTimeline"
import { formatCurrency } from "@/lib/formatters"
import { fadeListContainer, fadeListItem } from "@/lib/animations"
import { addToFilter } from "@/lib/addToFilter"
import { convertCurrency } from "@/utils/financialDataUtils"
import { getIconForAssetType } from "@/utils/dashboardUtils"
import {
  ProductType,
  type Crowdlending,
  type CrowdlendingDistribution,
} from "@/types/position"
import type { EntityOrigin } from "@/types"
import type { GainsTimelineQuery } from "@/types/gainsTimeline"

const DISTRIBUTION_BUCKETS = [
  { key: "active", color: "#10b981" },
  { key: "gracePeriod", color: "#3b82f6" },
  { key: "late1_15", color: "#f59e0b" },
  { key: "late16_30", color: "#f97316" },
  { key: "late31_60", color: "#ea580c" },
  { key: "recovery", color: "#8b5cf6" },
  { key: "default", color: "#ef4444" },
  { key: "badDebt", color: "#991b1b" },
] as const

type DistributionBucketKey = (typeof DISTRIBUTION_BUCKETS)[number]["key"]

interface CrowdlendingPosition {
  id: string
  entity: string
  entityId: string
  entityOrigin: EntityOrigin | null
  total: number
  convertedTotal: number
  weightedInterestRate: number
  currency: string
  distribution: CrowdlendingDistribution | null
  loansCount: number | null
}

function getBucketCount(
  distribution: CrowdlendingDistribution | null,
): number | null {
  if (!distribution) return null
  if (
    distribution.total &&
    typeof distribution.total.count === "number" &&
    distribution.total.count > 0
  ) {
    return distribution.total.count
  }
  let sum = 0
  let hasAny = false
  for (const { key } of DISTRIBUTION_BUCKETS) {
    const bucket = distribution[key]
    if (bucket && typeof bucket.count === "number") {
      sum += bucket.count
      hasAny = true
    }
  }
  return hasAny ? sum : null
}

export default function CrowdlendingInvestmentPage() {
  const { t, locale } = useI18n()
  const navigate = useNavigate()
  const { positionsData, isLoading } = useFinancialData()
  const { settings, exchangeRates, entities } = useAppContext()
  const defaultCurrency = settings.general.defaultCurrency

  const [selectedEntities, setSelectedEntities] = useState<string[]>([])
  const [chartView, setChartView] = useState<"status" | "entity">("status")
  const [isEvolutionExpanded, setIsEvolutionExpanded] = useState(true)

  const allPositions = useMemo<CrowdlendingPosition[]>(() => {
    if (!positionsData?.positions) return []

    const list: CrowdlendingPosition[] = []

    Object.values(positionsData.positions)
      .flat()
      .forEach(entityPosition => {
        const product = entityPosition.products[ProductType.CROWDLENDING] as
          | Crowdlending
          | undefined
        if (!product || !("total" in product)) return
        const total = Number(product.total ?? 0)
        if (!Number.isFinite(total) || total <= 0) return

        const entityId = entityPosition.entity?.id
        if (!entityId) return

        const currency = product.currency || defaultCurrency
        const convertedTotal = convertCurrency(
          total,
          currency,
          defaultCurrency,
          exchangeRates,
        )
        const distribution =
          product.distribution && typeof product.distribution === "object"
            ? (product.distribution as CrowdlendingDistribution)
            : null

        list.push({
          id: product.id || `${entityId}-${currency}`,
          entity: entityPosition.entity?.name || t.common.unknown,
          entityId,
          entityOrigin: entityPosition.entity?.origin ?? null,
          total,
          convertedTotal,
          weightedInterestRate: Number(product.weighted_interest_rate ?? 0),
          currency,
          distribution,
          loansCount: getBucketCount(distribution),
        })
      })

    return list.sort((a, b) => b.convertedTotal - a.convertedTotal)
  }, [positionsData, defaultCurrency, exchangeRates, t.common.unknown])

  const filteredEntities = useMemo(() => {
    const ids = new Set(allPositions.map(p => p.entityId))
    return entities.filter(e => ids.has(e.id))
  }, [entities, allPositions])

  const filteredPositions = useMemo(() => {
    if (selectedEntities.length === 0) return allPositions
    const selectedSet = new Set(selectedEntities)
    return allPositions.filter(p => selectedSet.has(p.entityId))
  }, [allPositions, selectedEntities])

  const totalValue = useMemo(
    () => filteredPositions.reduce((sum, p) => sum + p.convertedTotal, 0),
    [filteredPositions],
  )

  const weightedAverageInterest = useMemo(() => {
    if (totalValue <= 0) return 0
    const weightedSum = filteredPositions.reduce(
      (sum, p) => sum + p.convertedTotal * (p.weightedInterestRate * 100),
      0,
    )
    return weightedSum / totalValue
  }, [filteredPositions, totalValue])

  const estimatedAnnualReturn = useMemo(
    () => totalValue * (weightedAverageInterest / 100),
    [totalValue, weightedAverageInterest],
  )

  const totalLoansCount = useMemo(() => {
    let sum = 0
    let hasAny = false
    for (const p of filteredPositions) {
      if (p.loansCount != null) {
        sum += p.loansCount
        hasAny = true
      }
    }
    return hasAny ? sum : null
  }, [filteredPositions])

  const statusChartData = useMemo(() => {
    const totals = new Map<
      DistributionBucketKey,
      { value: number; count: number; color: string }
    >()

    for (const position of filteredPositions) {
      if (!position.distribution) continue
      for (const { key, color } of DISTRIBUTION_BUCKETS) {
        const bucket = position.distribution[key]
        if (!bucket) continue
        const rawVal = Number(bucket.total ?? 0)
        if (!Number.isFinite(rawVal) || rawVal <= 0) continue
        const converted = convertCurrency(
          rawVal,
          position.currency,
          defaultCurrency,
          exchangeRates,
        )
        const existing = totals.get(key)
        if (existing) {
          existing.value += converted
          existing.count += Number(bucket.count ?? 0)
        } else {
          totals.set(key, {
            value: converted,
            count: Number(bucket.count ?? 0),
            color,
          })
        }
      }
    }

    const totalBucketValue = Array.from(totals.values()).reduce(
      (sum, item) => sum + item.value,
      0,
    )

    return DISTRIBUTION_BUCKETS.map(({ key }) => {
      const entry = totals.get(key)
      if (!entry || entry.value <= 0) return null
      return {
        name: t.investments.crowdlending.statuses[key],
        value: entry.value,
        color: entry.color,
        percentage:
          totalBucketValue > 0 ? (entry.value / totalBucketValue) * 100 : 0,
        currency: defaultCurrency,
      }
    }).filter((item): item is NonNullable<typeof item> => item !== null)
  }, [
    filteredPositions,
    defaultCurrency,
    exchangeRates,
    t.investments.crowdlending.statuses,
  ])

  const entityChartData = useMemo(() => {
    const palette = [
      "#ec4899",
      "#8b5cf6",
      "#3b82f6",
      "#10b981",
      "#f59e0b",
      "#06b6d4",
    ]
    return filteredPositions.map((position, index) => ({
      name: position.entity,
      value: position.convertedTotal,
      color: palette[index % palette.length],
      percentage:
        totalValue > 0 ? (position.convertedTotal / totalValue) * 100 : 0,
      currency: defaultCurrency,
    }))
  }, [filteredPositions, totalValue, defaultCurrency])

  const hasStatusDistribution = statusChartData.length > 0
  const effectiveChartView =
    hasStatusDistribution && chartView === "status" ? "status" : "entity"
  const activeChartData =
    effectiveChartView === "status" ? statusChartData : entityChartData

  const gainsQuery = useMemo<GainsTimelineQuery>(
    () => ({
      assets: [{ product_type: ProductType.CROWDLENDING }],
      base_currency: defaultCurrency,
      calculation_mode: "SNAPSHOTS",
      entities: selectedEntities.length > 0 ? selectedEntities : undefined,
    }),
    [defaultCurrency, selectedEntities],
  )

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <LoadingSpinner size="lg" />
      </div>
    )
  }

  return (
    <motion.div
      variants={fadeListContainer}
      initial="hidden"
      animate="show"
      className="space-y-6 pb-6"
    >
      <motion.div variants={fadeListItem} className="space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-4">
            <Button
              variant="ghost"
              size="sm"
              className="p-1 h-8 w-8"
              onClick={() => navigate("/investments")}
            >
              <ArrowLeft size={20} />
            </Button>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold">{t.common.crowdlending}</h1>
              <PinAssetButton assetId="crowdlending" />
              {filteredPositions.length === 0 && (
                <CategoryGoalButton
                  filtered={selectedEntities.length > 0}
                  onlyIfSet
                  productType={ProductType.CROWDLENDING}
                  label={t.common.crowdlending}
                />
              )}
            </div>
          </div>
        </div>
      </motion.div>

      <motion.div variants={fadeListItem}>
        <InvestmentFilters
          filteredEntities={filteredEntities}
          selectedEntities={selectedEntities}
          onEntitiesChange={setSelectedEntities}
          showClearFilters={false}
          hideLabelOnMobile
        />
      </motion.div>

      <motion.div variants={fadeListItem}>
        {filteredPositions.length === 0 ? (
          <>
            <Card className="hidden md:block overflow-hidden">
              <EmptyState
                iconNode={getIconForAssetType(
                  ProductType.CROWDLENDING,
                  "h-5 w-5",
                )}
                title={t.investments.crowdlending.emptyTitle}
                className="py-16"
              />
            </Card>
            <EmptyState
              iconNode={getIconForAssetType(
                ProductType.CROWDLENDING,
                "h-5 w-5",
              )}
              title={t.investments.crowdlending.emptyTitle}
              className="py-16 md:hidden"
            />
          </>
        ) : (
          <div className="space-y-6">
            <Card className="-mx-6 rounded-none border-x-0">
              <CardContent className="pt-6">
                <div className="grid gap-6 lg:grid-cols-2 lg:items-stretch">
                  <InvestmentDistributionChart
                    data={activeChartData}
                    title={t.common.distribution}
                    locale={locale}
                    currency={defaultCurrency}
                    hideLegend
                    containerClassName="overflow-visible w-full"
                    variant="bare"
                    toggleConfig={
                      hasStatusDistribution
                        ? {
                            activeView: effectiveChartView,
                            onViewChange: view =>
                              setChartView(view as "status" | "entity"),
                            options: [
                              {
                                value: "status",
                                label: t.investments.crowdlending.byStatus,
                              },
                              {
                                value: "entity",
                                label: t.investments.crowdlending.byEntity,
                              },
                            ],
                          }
                        : undefined
                    }
                    headerAction={
                      <CategoryGoalButton
                        filtered={selectedEntities.length > 0}
                        productType={ProductType.CROWDLENDING}
                        label={t.common.crowdlending}
                      />
                    }
                    badges={[
                      {
                        icon: <Layers className="h-3 w-3" />,
                        value:
                          totalLoansCount != null
                            ? `${totalLoansCount} ${t.investments.crowdlending.loans}`
                            : `${filteredPositions.length} ${filteredPositions.length === 1 ? t.investments.asset : t.investments.assets}`,
                      },
                      ...(weightedAverageInterest > 0
                        ? [
                            {
                              icon: <Percent className="h-3 w-3" />,
                              value: `${weightedAverageInterest.toFixed(2)}% ${t.investments.annually}`,
                              sensitive: true,
                            },
                            {
                              icon: <TrendingUp className="h-3 w-3" />,
                              value: formatCurrency(
                                estimatedAnnualReturn,
                                locale,
                                defaultCurrency,
                              ),
                              sensitive: true,
                            },
                          ]
                        : []),
                    ]}
                    centerContent={{
                      rawValue: totalValue,
                      infoRows: [
                        {
                          label: t.dashboard.investedAmount,
                          value: formatCurrency(
                            totalValue,
                            locale,
                            defaultCurrency,
                          ),
                        },
                        ...(estimatedAnnualReturn > 0
                          ? [
                              {
                                label: t.investments.crowdlending.estimatedAnnualReturn,
                                value: formatCurrency(
                                  estimatedAnnualReturn,
                                  locale,
                                  defaultCurrency,
                                ),
                              },
                            ]
                          : []),
                      ],
                    }}
                  />
                  <div className="min-w-0 flex flex-col">
                    <InvestmentEvolutionTimeline
                      supportsGains={false}
                      query={gainsQuery}
                      currency={defaultCurrency}
                      currentValue={totalValue}
                      expanded={isEvolutionExpanded}
                      onExpandedChange={setIsEvolutionExpanded}
                    />
                    <p className="mt-2 px-6 text-[11px] text-muted-foreground lg:px-0 lg:pl-6">
                      {t.investments.crowdlending.snapshotHint}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>

            <div className="space-y-4">
              {filteredPositions.map(position => {
                const percentageOfTotal =
                  totalValue > 0
                    ? (position.convertedTotal / totalValue) * 100
                    : 0
                const interestPct = position.weightedInterestRate * 100
                const annualReturn =
                  position.convertedTotal * position.weightedInterestRate

                const buckets = position.distribution
                  ? DISTRIBUTION_BUCKETS.map(({ key, color }) => {
                      const bucket = position.distribution?.[key]
                      if (!bucket) return null
                      const rawTotal = Number(bucket.total ?? 0)
                      const count = Number(bucket.count ?? 0)
                      if (
                        (!Number.isFinite(rawTotal) || rawTotal <= 0) &&
                        count <= 0
                      ) {
                        return null
                      }
                      const share =
                        position.total > 0
                          ? (rawTotal / position.total) * 100
                          : 0
                      return {
                        key,
                        color,
                        label: t.investments.crowdlending.statuses[key],
                        total: rawTotal,
                        count,
                        share,
                      }
                    }).filter((b): b is NonNullable<typeof b> => b !== null)
                  : []

                return (
                  <Card key={position.id} className="overflow-hidden">
                    <CardContent className="p-4 sm:p-6 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 flex-wrap">
                          <EntityBadge
                            name={position.entity}
                            origin={position.entityOrigin}
                            onClick={() =>
                              addToFilter(
                                selectedEntities,
                                setSelectedEntities,
                                position.entityId,
                              )
                            }
                          />
                          {interestPct > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 px-2.5 py-0.5 text-xs font-medium">
                              <Percent className="h-3 w-3" />
                              <Sensitive>
                                {interestPct.toFixed(2)}%{" "}
                                {t.investments.annually}
                              </Sensitive>
                            </span>
                          )}
                          {position.loansCount != null && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
                              <Layers className="h-3 w-3" />
                              {position.loansCount}{" "}
                              {t.investments.crowdlending.loans}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-col sm:items-end">
                          <Sensitive>
                            <span className="text-lg font-bold">
                              <FormattedMarketValue
                                value={formatCurrency(
                                  position.convertedTotal,
                                  locale,
                                  defaultCurrency,
                                )}
                                locale={locale}
                              />
                            </span>
                          </Sensitive>
                          {position.currency !== defaultCurrency && (
                            <Sensitive>
                              <span className="text-xs text-muted-foreground">
                                {formatCurrency(
                                  position.total,
                                  locale,
                                  position.currency,
                                )}
                              </span>
                            </Sensitive>
                          )}
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <span>{percentageOfTotal.toFixed(1)}%</span>
                            {annualReturn > 0 && (
                              <>
                                <span>·</span>
                                <Sensitive>
                                  <span className="text-emerald-600 dark:text-emerald-400">
                                    +
                                    {formatCurrency(
                                      annualReturn,
                                      locale,
                                      defaultCurrency,
                                    )}
                                    /{t.investments.annually}
                                  </span>
                                </Sensitive>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      {buckets.length > 0 && (
                        <div className="space-y-3 pt-2 border-t border-border">
                          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide">
                            {t.investments.crowdlending.loanDistribution}
                          </p>
                          <div className="flex h-2 w-full overflow-hidden rounded-full bg-muted">
                            {buckets.map(bucket => (
                              <div
                                key={bucket.key}
                                style={{
                                  width: `${Math.max(bucket.share, 0.5)}%`,
                                  backgroundColor: bucket.color,
                                }}
                                title={`${bucket.label}: ${bucket.share.toFixed(1)}%`}
                              />
                            ))}
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                            {buckets.map(bucket => (
                              <div
                                key={bucket.key}
                                className="flex items-center justify-between gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span
                                    className="h-2.5 w-2.5 rounded-full shrink-0"
                                    style={{ backgroundColor: bucket.color }}
                                  />
                                  <div className="min-w-0">
                                    <p className="font-medium truncate">
                                      {bucket.label}
                                    </p>
                                    <p className="text-[11px] text-muted-foreground">
                                      {bucket.count}{" "}
                                      {t.investments.crowdlending.loans} ·{" "}
                                      {bucket.share.toFixed(1)}%
                                    </p>
                                  </div>
                                </div>
                                <Sensitive>
                                  <span className="font-semibold tabular-nums shrink-0">
                                    {formatCurrency(
                                      bucket.total,
                                      locale,
                                      position.currency,
                                    )}
                                  </span>
                                </Sensitive>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                )
              })}
            </div>
          </div>
        )}
      </motion.div>
    </motion.div>
  )
}

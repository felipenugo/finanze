from bisect import bisect_left, bisect_right
from datetime import date, datetime, timedelta
import logging
from typing import Optional

from dateutil.tz import tzlocal

from application.ports.exchange_rate_storage import ExchangeRateStorage
from application.ports.historic_exchange_rate_provider import (
    HistoricExchangeRateProvider,
)
from application.ports.instrument_history_provider import InstrumentHistoryProvider
from application.ports.instrument_info_provider import InstrumentInfoProvider
from application.ports.instrument_price_history_port import InstrumentPriceHistoryPort
from application.use_cases.instrument_history_common import InstrumentHistoryLoader
from domain.dezimal import Dezimal
from domain.global_position import ProductType
from domain.instrument import InstrumentDataRequest, InstrumentType
from domain.instrument_history import (
    InstrumentSeriesPoint,
    InstrumentSeriesQuery,
    InstrumentSeriesResult,
)
from domain.money import in_main_units
from domain.use_cases.get_instrument_history import GetInstrumentHistory

_DEFAULT_LOOKBACK_YEARS = 10
_WINDOW_PAD_DAYS = 7


class GetInstrumentHistoryImpl(GetInstrumentHistory):
    def __init__(
        self,
        instrument_history_provider: Optional[InstrumentHistoryProvider],
        instrument_price_history: Optional[InstrumentPriceHistoryPort],
        instrument_info_provider: Optional[InstrumentInfoProvider],
        historic_exchange_rate_provider: Optional[HistoricExchangeRateProvider],
        exchange_rate_storage: Optional[ExchangeRateStorage] = None,
    ):
        self._history = InstrumentHistoryLoader(
            instrument_history_provider, instrument_price_history
        )
        self._info = instrument_info_provider
        self._fx = historic_exchange_rate_provider
        self._exchange_rate_storage = exchange_rate_storage
        self._log = logging.getLogger(__name__)

    async def execute(self, query: InstrumentSeriesQuery) -> InstrumentSeriesResult:
        target_currency = (query.currency or "").strip().upper()
        if len(target_currency) != 3 or not target_currency.isalpha():
            raise ValueError(f"Unsupported currency: {query.currency}")

        ins_type = InstrumentType(query.instrument_type)
        isin = (query.isin or "").strip().upper() or None
        ticker = (query.ticker or "").strip() or None
        name = (query.name or "").strip() or None
        if not isin and not ticker and not name:
            raise ValueError("At least one of isin, ticker, or name is required")

        if query.from_date and query.to_date and query.from_date > query.to_date:
            raise ValueError("from_date must be before or equal to to_date")

        info = await self._resolve_info(ins_type, isin, ticker, name)
        resolved_name = (info.name if info and info.name else name) or isin or ticker
        resolved_ticker = (info.symbol if info and info.symbol else ticker) or None
        native_currency = (
            (info.currency or "").strip().upper()
            if info and info.currency
            else None
        )

        product_type = (
            ProductType.FUND
            if ins_type == InstrumentType.MUTUAL_FUND
            else ProductType.STOCK_ETF
        )
        asset_key = isin or resolved_ticker or ticker or (name or "")
        request_currency = (
            target_currency
            if ins_type == InstrumentType.ETF and isin
            else (native_currency or target_currency)
        )
        data_request = InstrumentDataRequest(
            type=ins_type,
            isin=isin,
            ticker=resolved_ticker or ticker,
            name=resolved_name,
            currency=request_currency,
        )

        today = datetime.now(tzlocal()).date()
        yesterday = today - timedelta(days=1)
        window_end = min(query.to_date, yesterday) if query.to_date else yesterday
        if query.from_date:
            fetch_start = query.from_date - timedelta(days=_WINDOW_PAD_DAYS)
        else:
            fetch_start = date(today.year - _DEFAULT_LOOKBACK_YEARS, 1, 1)

        if fetch_start > window_end:
            return InstrumentSeriesResult(
                instrument_type=ins_type.value,
                currency=target_currency,
                name=resolved_name,
                isin=isin,
                ticker=resolved_ticker,
                source=None,
                points=[],
            )

        raw_points = await self._history.history(
            InstrumentHistoryLoader.price_key(product_type, asset_key),
            data_request,
            fetch_start,
            window_end,
            yesterday,
        )
        if not raw_points:
            return InstrumentSeriesResult(
                instrument_type=ins_type.value,
                currency=target_currency,
                name=resolved_name,
                isin=isin,
                ticker=resolved_ticker,
                source=None,
                points=[],
            )

        converted_points, source = await self._convert_series(
            raw_points, native_currency, target_currency
        )
        sliced = self._slice_window(converted_points, query.from_date, query.to_date)

        return InstrumentSeriesResult(
            instrument_type=ins_type.value,
            currency=target_currency,
            name=resolved_name,
            isin=isin,
            ticker=resolved_ticker,
            source=source,
            points=sliced,
        )

    async def _resolve_info(
        self,
        ins_type: InstrumentType,
        isin: Optional[str],
        ticker: Optional[str],
        name: Optional[str],
    ):
        if self._info is None:
            return None
        try:
            return await self._info.get_info(
                InstrumentDataRequest(
                    type=ins_type,
                    isin=isin,
                    ticker=ticker,
                    name=name,
                )
            )
        except Exception:
            self._log.debug("Could not resolve instrument info for %s/%s", isin, ticker)
            return None

    async def _convert_series(
        self,
        raw_points,
        native_currency: Optional[str],
        target_currency: str,
    ) -> tuple[list[InstrumentSeriesPoint], Optional[str]]:
        currencies_needed: set[str] = {target_currency}
        normalized: list[tuple[date, Dezimal, str, Optional[str]]] = []
        last_source: Optional[str] = None

        for point in raw_points:
            source_name = (point.source or "").lower() or None
            if source_name:
                last_source = source_name
            raw_curr = point.currency or native_currency or target_currency
            if source_name == "finect" and native_currency:
                raw_curr = native_currency
            price, quote_curr = in_main_units(point.price, raw_curr)
            if price <= 0 or len(quote_curr) != 3 or not quote_curr.isalpha():
                continue
            currencies_needed.add(quote_curr)
            normalized.append((point.date, price, quote_curr, source_name))

        historic_rates = None
        if len(currencies_needed) > 1 and self._fx is not None:
            try:
                historic_rates = await self._fx.get_historic_rates(currencies_needed)
            except Exception:
                self._log.warning("Could not load historic FX rates for comparator")

        fallback_rates = None
        if len(currencies_needed) > 1 and self._exchange_rate_storage is not None:
            try:
                fallback_rates = await self._exchange_rate_storage.get()
            except Exception:
                fallback_rates = None

        series: list[InstrumentSeriesPoint] = []
        for day, price, quote_curr, _ in normalized:
            if quote_curr == target_currency:
                series.append(InstrumentSeriesPoint(date=day, value=price))
                continue

            converted: Optional[Dezimal] = None
            if historic_rates is not None:
                src_u = historic_rates.units_per_eur(quote_curr, day)
                tgt_u = historic_rates.units_per_eur(target_currency, day)
                if src_u and tgt_u:
                    converted = price / src_u * tgt_u

            if converted is None and fallback_rates:
                direct = (fallback_rates.get(quote_curr) or {}).get(target_currency)
                if direct:
                    converted = price * Dezimal(str(direct))
                else:
                    eur_to_src = (fallback_rates.get("EUR") or {}).get(quote_curr)
                    eur_to_tgt = (fallback_rates.get("EUR") or {}).get(target_currency)
                    if eur_to_src and eur_to_tgt:
                        converted = (
                            price / Dezimal(str(eur_to_src)) * Dezimal(str(eur_to_tgt))
                        )

            if converted is not None and converted > 0:
                series.append(
                    InstrumentSeriesPoint(date=day, value=round(converted, 6))
                )

        return series, last_source

    @staticmethod
    def _slice_window(
        points: list[InstrumentSeriesPoint],
        from_date: Optional[date],
        to_date: Optional[date],
    ) -> list[InstrumentSeriesPoint]:
        if not points:
            return []
        days = [p.date for p in points]
        start = 0
        if from_date is not None:
            start = max(bisect_left(days, from_date) - 1, 0)
        end = len(points)
        if to_date is not None:
            end = bisect_right(days, to_date)
        return points[start:end]

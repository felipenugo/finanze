from datetime import date
from unittest.mock import AsyncMock

import pytest

from application.use_cases.get_instrument_history import GetInstrumentHistoryImpl
from domain.dezimal import Dezimal
from domain.exchange_rate import HistoricExchangeRateSeries, HistoricExchangeRates
from domain.instrument import InstrumentInfo, InstrumentType
from domain.instrument_history import InstrumentPricePoint, InstrumentSeriesQuery


@pytest.mark.asyncio
async def test_get_instrument_history_converts_fund_series_with_historic_fx():
    history_provider = AsyncMock()
    history_provider.get_history.return_value = (
        [
            InstrumentPricePoint(
                date=date(2025, 1, 2),
                price=Dezimal("100"),
                currency="USD",
                source="finect",
            ),
            InstrumentPricePoint(
                date=date(2025, 1, 3),
                price=Dezimal("110"),
                currency="USD",
                source="finect",
            ),
        ],
        "fund-123",
        "finect",
    )
    info_provider = AsyncMock()
    info_provider.get_info.return_value = InstrumentInfo(
        name="Global Equity Fund",
        currency="USD",
        type=InstrumentType.MUTUAL_FUND,
        price=Dezimal("110"),
        isin="LU0123456789",
    )
    fx_provider = AsyncMock()
    fx_provider.get_historic_rates.return_value = HistoricExchangeRates(
        series={
            "USD": HistoricExchangeRateSeries(
                days=(date(2025, 1, 2), date(2025, 1, 3)),
                units_per_eur=(Dezimal("1.25"), Dezimal("1.10")),
            )
        }
    )

    use_case = GetInstrumentHistoryImpl(
        instrument_history_provider=history_provider,
        instrument_price_history=None,
        instrument_info_provider=info_provider,
        historic_exchange_rate_provider=fx_provider,
    )
    result = await use_case.execute(
        InstrumentSeriesQuery(
            instrument_type="MUTUAL_FUND",
            currency="EUR",
            isin="LU0123456789",
            from_date=date(2025, 1, 2),
            to_date=date(2025, 1, 3),
        )
    )

    assert result.name == "Global Equity Fund"
    assert result.currency == "EUR"
    assert result.source == "finect"
    assert len(result.points) == 2
    assert result.points[0].date == date(2025, 1, 2)
    assert result.points[0].value == Dezimal("80")
    assert result.points[1].date == date(2025, 1, 3)
    assert result.points[1].value == Dezimal("100")

from datetime import date

from domain.instrument import InstrumentType
from domain.instrument_history import InstrumentSeriesQuery
from domain.use_cases.get_instrument_history import GetInstrumentHistory
from quart import jsonify, request


def _invalid(message: str):
    return jsonify({"code": "INVALID_REQUEST", "message": message}), 400


async def instrument_history(get_instrument_history_uc: GetInstrumentHistory):
    raw_type = (request.args.get("type") or "").strip().upper()
    if not raw_type:
        return _invalid("type is required.")
    try:
        ins_type = InstrumentType(raw_type)
    except ValueError:
        return _invalid(f"Invalid instrument type: {raw_type}")

    currency = (request.args.get("currency") or "").strip().upper()
    if len(currency) != 3 or not currency.isalpha():
        return _invalid("A valid 3-letter currency is required.")

    isin = (request.args.get("isin") or "").strip().upper() or None
    ticker = (request.args.get("ticker") or "").strip() or None
    name = (request.args.get("name") or "").strip() or None
    if not isin and not ticker and not name:
        return _invalid("At least one of isin, ticker, or name is required.")

    from_date_param = request.args.get("from_date")
    to_date_param = request.args.get("to_date")
    try:
        from_date = date.fromisoformat(from_date_param) if from_date_param else None
        to_date = date.fromisoformat(to_date_param) if to_date_param else None
    except ValueError:
        return _invalid("Invalid date format. Use YYYY-MM-DD.")
    if from_date and to_date and from_date > to_date:
        return _invalid("from_date must be before or equal to to_date")

    result = await get_instrument_history_uc.execute(
        InstrumentSeriesQuery(
            instrument_type=ins_type.value,
            currency=currency,
            isin=isin,
            ticker=ticker,
            name=name,
            from_date=from_date,
            to_date=to_date,
        )
    )
    return jsonify(
        {
            "type": result.instrument_type,
            "currency": result.currency,
            "name": result.name,
            "isin": result.isin,
            "ticker": result.ticker,
            "source": result.source,
            "points": [
                {"date": point.date.isoformat(), "value": point.value}
                for point in result.points
            ],
        }
    ), 200

import abc

from domain.instrument_history import InstrumentSeriesQuery, InstrumentSeriesResult


class GetInstrumentHistory(metaclass=abc.ABCMeta):
    @abc.abstractmethod
    async def execute(self, query: InstrumentSeriesQuery) -> InstrumentSeriesResult:
        raise NotImplementedError

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import Any

from synoda.connectors.types import ConnectionResult, ConnectorInfo, SyncContext, SyncResult


class Connector(ABC):
    """Read-only operator contract. Write operations go through the action executor only."""

    info: ConnectorInfo

    @abstractmethod
    def validate_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
        """Validate and normalize operator-provided settings without performing network I/O."""

    @abstractmethod
    async def verify_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        """Check that the remote service is reachable and credentials are accepted."""

    @abstractmethod
    async def sync(self, ctx: SyncContext) -> SyncResult:
        """Fetch a bounded page of raw items. The cursor advances only after raw rows commit."""

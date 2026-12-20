from __future__ import annotations

from synoda.connectors.base import Connector
from synoda.connectors.bitrix import Bitrix24Connector
from synoda.connectors.demo import DemoConnector
from synoda.connectors.ics import IcsConnector
from synoda.connectors.imap import ImapConnector
from synoda.connectors.mcp import McpConnector
from synoda.connectors.telegram import TelegramConnector
from synoda.connectors.types import ConnectorInfo
from synoda.connectors.webhook import WEBHOOK_INFO, validate_webhook_connection
from synoda.core.errors import AppValidationError


class WebhookConnector(Connector):
    """Placeholder class for metadata/validation. Webhook uses push ingress, not polling."""

    info = WEBHOOK_INFO

    def validate_connection(self, config, credentials):  # type: ignore[no-untyped-def]
        return validate_webhook_connection(config, credentials)

    async def verify_connection(self, config, credentials):  # type: ignore[no-untyped-def]
        return None

    async def sync(self, ctx):  # type: ignore[no-untyped-def]
        raise AppValidationError("Webhook-источник не поддерживает polling.")


_CONNECTORS: dict[str, Connector] = {
    "demo": DemoConnector(),
    "webhook": WebhookConnector(),
    "imap": ImapConnector(),
    "bitrix24": Bitrix24Connector(),
    "ics": IcsConnector(),
    "mcp": McpConnector(),
    "telegram": TelegramConnector(),
}


def get_connector(connector_type: str) -> Connector:
    connector = _CONNECTORS.get(connector_type)
    if connector is None:
        raise AppValidationError(f"Неизвестный тип интеграции: {connector_type}")
    return connector


def connector_infos() -> list[ConnectorInfo]:
    return [connector.info for connector in _CONNECTORS.values()]


def connector_types() -> list[str]:
    return list(_CONNECTORS)

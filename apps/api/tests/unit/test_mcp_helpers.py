from __future__ import annotations

from datetime import UTC, datetime

import pytest

from synoda.connectors.mcp import (
    _extract_tasks,
    _find_task_list,
    _parse_due,
    _select_tool,
)
from synoda.core.errors import IntegrationError


def test_auto_tool_selection_prefers_read_task_tools() -> None:
    tools = [
        {"name": "create_task", "description": "Create a task"},
        {"name": "update_task", "description": "Update a task"},
        {"name": "tasks_list", "description": "List tasks in a workspace"},
        {"name": "list_issues", "description": "List issues in a project"},
    ]
    assert _select_tool(tools, "auto") == "tasks_list"
    assert _select_tool([{"name": "list_issues", "description": "List issues in a project"}], "auto") == "list_issues"
    assert _select_tool(tools, "list_issues") == "list_issues"
    with pytest.raises(IntegrationError) as missing:
        _select_tool(tools, "unknown_tool")
    assert missing.value.code == "MCP_TOOL_NOT_FOUND"
    assert "tasks_list" in missing.value.message
    with pytest.raises(IntegrationError) as required:
        _select_tool(tools[:2], "auto")
    assert required.value.code == "MCP_TOOL_REQUIRED"


def test_task_extraction_structured_json_and_path() -> None:
    structured = {"result": {"tasks": [{"id": "1", "title": "A"}]}}
    assert _find_task_list(structured) == [{"id": "1", "title": "A"}]
    assert _extract_tasks({"structuredContent": structured}, {}, 10) == [{"id": "1", "title": "A"}]
    assert _extract_tasks({"structuredContent": structured}, {"result_path": "result.tasks"}, 10) == [
        {"id": "1", "title": "A"}
    ]
    assert _extract_tasks({"structuredContent": {"result": {"tasks": []}}}, {"result_path": "result.tasks"}, 10) == []

    text_payload = {"content": [{"type": "text", "text": '{"items": [{"id": "2", "title": "B"}]}'}]}
    assert _extract_tasks(text_payload, {}, 10) == [{"id": "2", "title": "B"}]
    with pytest.raises(IntegrationError) as no_tasks:
        _extract_tasks({"structuredContent": {"message": "no tasks here"}}, {}, 10)
    assert no_tasks.value.code == "MCP_NO_TASK_LIST"
    with pytest.raises(IntegrationError) as tool_error:
        _extract_tasks({"isError": True, "content": [{"type": "text", "text": "permission denied"}]}, {}, 10)
    assert tool_error.value.code == "MCP_TOOL_ERROR"


def test_mcp_due_date_parsing() -> None:
    assert _parse_due("2026-12-21") == datetime(2026, 12, 21, 12, tzinfo=UTC)
    assert _parse_due("2026-12-21T09:30:00Z") == datetime(2026, 12, 21, 9, 30, tzinfo=UTC)
    assert _parse_due(1766300000) is not None
    assert _parse_due("not-a-date") is None
    assert _parse_due(None) is None

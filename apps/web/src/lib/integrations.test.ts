import { describe, expect, it } from 'vitest';
import {
  buildConnectorPayload,
  connectorValuesToStrings,
  initialConnectorValues,
} from './integrations';
import type { ConnectorField } from './types';

const mcpFields: ConnectorField[] = [
  { name: 'server_url', label: 'URL MCP-сервера', type: 'text', required: true, placeholder: 'https://mcp.example.com/mcp' },
  { name: 'tool_name', label: 'Инструмент', type: 'text', required: true, default: 'auto' },
  { name: 'tool_arguments', label: 'Аргументы', type: 'textarea', default: '{}', hint: 'JSON-объект' },
  { name: 'field_map', label: 'Поля', type: 'textarea' },
  { name: 'max_items', label: 'Максимум', type: 'number', default: 200 },
  { name: 'token_prefix', label: 'Префикс токена', type: 'text', default: 'Bearer ' },
  { name: 'api_token', label: 'Токен', type: 'password', required: false, secret: true },
];

describe('connector textarea support', () => {
  it('prefills defaults (including textarea JSON) for new connectors', () => {
    const values = initialConnectorValues(mcpFields, null);
    expect(values.server_url).toBe('');
    expect(values.tool_name).toBe('auto');
    expect(values.tool_arguments).toBe('{}');
    expect(values.field_map).toBe('');
    expect(values.max_items).toBe('200');
    expect(values.token_prefix).toBe('Bearer ');
    expect(values.api_token).toBe('');
  });

  it('renders saved structured config as editable JSON for reauthorization', () => {
    const values = initialConnectorValues(mcpFields, {
      server_url: 'https://mcp.example.com/mcp',
      tool_name: 'auto',
      tool_arguments: { limit: 100 },
      field_map: { due: 'due_date' },
      max_items: 50,
    });
    expect(JSON.parse(values.tool_arguments)).toEqual({ limit: 100 });
    expect(JSON.parse(values.field_map)).toEqual({ due: 'due_date' });
    expect(values.max_items).toBe('50');
  });

  it('keeps textarea values in config and number fields as numbers', () => {
    const built = buildConnectorPayload(mcpFields, {
      server_url: 'https://mcp.example.com/mcp',
      tool_name: 'tasks_list',
      tool_arguments: '{"limit": 20}',
      field_map: '',
      max_items: '250',
      token_prefix: 'Bearer ',
      api_token: 'secret-token',
    });
    expect(built.errors).toEqual({});
    expect(built.config).toEqual({
      server_url: 'https://mcp.example.com/mcp',
      tool_name: 'tasks_list',
      tool_arguments: '{"limit": 20}',
      max_items: 250,
      token_prefix: 'Bearer ',
    });
    expect(built.credentials).toEqual({ api_token: 'secret-token' });
  });

  it('reports a missing required field and omits empty optional fields', () => {
    const built = buildConnectorPayload(mcpFields, { tool_name: 'auto', max_items: '', tool_arguments: '{}' });
    expect(built.errors.server_url).toBeTruthy();
    expect(built.config).toEqual({ tool_name: 'auto', tool_arguments: '{}' });
    expect(built.credentials).toEqual({});
  });

  it('serializes arbitrary saved objects as pretty JSON', () => {
    expect(connectorValuesToStrings({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(connectorValuesToStrings(null)).toBe('');
  });
});

import type { ConnectorField } from './types';

export type ConnectorValue = string | number;
export type ConnectorPayload = Record<string, ConnectorValue>;

export interface BuiltConnectorPayload {
  config: ConnectorPayload;
  credentials: Record<string, string>;
  errors: Record<string, string>;
}

export function connectorValuesToStrings(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  // Structured connector options (for example MCP tool_arguments / field_map)
  // are edited as JSON text in textarea fields.
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return '';
    }
  }
  return '';
}

/** Initial form values: defaults for new connections, saved non-secret config for reauthorization. */
export function initialConnectorValues(
  fields: ConnectorField[],
  existingConfig?: Record<string, unknown> | null,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    if (!field.secret && existingConfig && field.name in existingConfig) {
      values[field.name] = connectorValuesToStrings(existingConfig[field.name]);
    } else if (!field.secret && field.default !== undefined && field.default !== null) {
      values[field.name] = connectorValuesToStrings(field.default);
    } else {
      values[field.name] = '';
    }
  }
  return values;
}

/** Splits fields into config (non-secret) and credentials (secret) and coerces numbers. */
export function buildConnectorPayload(
  fields: ConnectorField[],
  values: Record<string, string>,
): BuiltConnectorPayload {
  const config: ConnectorPayload = {};
  const credentials: Record<string, string> = {};
  const errors: Record<string, string> = {};

  for (const field of fields) {
    const value = values[field.name] ?? '';
    const raw = value.trim();
    // Whitespace is meaningful for multiline JSON editors and for fields whose
    // template default/placeholder deliberately includes it (MCP "Bearer ").
    // Ordinary text values are trimmed for safer backend validation.
    const keepWhitespace =
      field.type === 'textarea' ||
      (typeof field.default === 'string' && field.default !== field.default.trim()) ||
      (typeof field.placeholder === 'string' && field.placeholder !== field.placeholder.trim());
    if (!raw) {
      if (field.required) errors[field.name] = 'Заполните обязательное поле';
      continue;
    }
    if (field.type === 'number') {
      const num = Number(raw);
      if (!Number.isFinite(num)) {
        errors[field.name] = 'Введите число';
        continue;
      }
      if (field.secret) credentials[field.name] = String(num);
      else config[field.name] = num;
    } else if (field.secret) {
      credentials[field.name] = raw;
    } else {
      config[field.name] = keepWhitespace ? value : raw;
    }
  }
  return { config, credentials, errors };
}

/** Checks that a URL is safe to put into an anchor href. */
export function safeExternalUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.toString();
  } catch {
    // not a valid URL
  }
  return null;
}

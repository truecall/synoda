import type { ConnectorField } from '../../lib/types';
import { Field } from '../../components/ui';

/**
 * Dynamic connector form fields driven by ConnectorInfo.fields from the API.
 * Secret fields render as password inputs; their values never leave this form
 * except in the `credentials` part of the create/reauthorize request.
 */
export function ConnectorFields({
  fields,
  values,
  onChange,
  errors = {},
  idPrefix,
  secretHint = 'Секрет не показывается после сохранения и не возвращается API.',
}: {
  fields: ConnectorField[];
  values: Record<string, string>;
  onChange: (name: string, value: string) => void;
  errors?: Record<string, string>;
  idPrefix: string;
  secretHint?: string;
}) {
  return (
    <div className="connector-fields">
      {fields.map((field) => {
        const inputId = `${idPrefix}-${field.name}`;
        const value = values[field.name] ?? '';
        const isSelect = field.type === 'select';
        const isTextarea = field.type === 'textarea';
        const inputType =
          field.type === 'password' ? 'password' : field.type === 'number' ? 'number' : 'text';
        const options = Array.isArray(field.options) ? field.options : [];
        const hint = field.secret ? secretHint : field.hint;
        return (
          <Field
            key={field.name}
            label={field.label}
            required={Boolean(field.required)}
            optional={!field.required}
            error={errors[field.name] ?? null}
            hint={hint}
          >
            {isSelect ? (
              <select
                id={inputId}
                className="input"
                value={value}
                onChange={(event) => onChange(field.name, event.target.value)}
                required={Boolean(field.required)}
              >
                {!field.required && <option value="">Не задано</option>}
                {options.map((option) => (
                  <option key={String(option)} value={String(option)}>
                    {String(option)}
                  </option>
                ))}
              </select>
            ) : isTextarea ? (
              <textarea
                id={inputId}
                className="input"
                rows={3}
                value={value}
                onChange={(event) => onChange(field.name, event.target.value)}
                placeholder={field.placeholder}
                required={Boolean(field.required)}
                autoComplete="off"
                spellCheck={false}
              />
            ) : (
              <input
                id={inputId}
                className="input"
                type={inputType}
                value={value}
                onChange={(event) => onChange(field.name, event.target.value)}
                placeholder={field.placeholder}
                required={Boolean(field.required)}
                autoComplete="off"
                spellCheck={false}
                step={field.type === 'number' ? 'any' : undefined}
              />
            )}
          </Field>
        );
      })}
    </div>
  );
}

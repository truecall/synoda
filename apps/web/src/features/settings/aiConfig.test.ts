import { describe, expect, it } from 'vitest';
import type { AiProviderTemplate, AiRoutesPayload } from '../../lib/types';
import {
  assignAiRole,
  clearAiRole,
  clearAllAiRoutes,
  parseOptionalCost,
  roleChangeNote,
  templateDraft,
} from './aiConfig';

function template(overrides: Partial<AiProviderTemplate> = {}): AiProviderTemplate {
  return {
    id: 'openai',
    label: 'OpenAI',
    description: 'GPT via API',
    protocol: 'openai_compatible',
    protocol_label: 'OpenAI Chat Completions',
    base_url: 'https://api.openai.com/v1',
    default_model: 'gpt-4.1-mini',
    models: ['gpt-4.1-mini', 'gpt-4.1'],
    api_key_required: true,
    api_key_placeholder: 'sk-...',
    is_local: false,
    docs_url: 'https://platform.openai.com/docs',
    ...overrides,
  };
}

const routes = (primary: string | null, fallback: string | null): AiRoutesPayload => ({
  primary_provider_id: primary,
  fallback_provider_id: fallback,
});

describe('templateDraft', () => {
  it('prefills an external template from provider metadata', () => {
    expect(templateDraft(template())).toEqual({
      name: 'OpenAI',
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      protocol: 'openai_compatible',
      location: 'external',
    });
  });

  it('marks a local template as local and keeps the Anthropic protocol', () => {
    const draft = templateDraft(
      template({
        id: 'anthropic',
        label: 'Anthropic Claude',
        protocol: 'anthropic',
        base_url: 'https://api.anthropic.com/v1',
        default_model: 'claude-sonnet-4-20250514',
        is_local: true,
        api_key_required: false,
      }),
    );
    expect(draft.protocol).toBe('anthropic');
    expect(draft.location).toBe('local');
    expect(draft.name).toBe('Anthropic Claude');
    expect(draft.model).toBe('claude-sonnet-4-20250514');
  });
});

describe('assignAiRole', () => {
  it('replaces the primary while preserving a different fallback', () => {
    const result = assignAiRole(routes('openai', 'anthropic'), 'deepseek', 'primary');
    expect(result).toMatchObject({
      primary_provider_id: 'deepseek',
      fallback_provider_id: 'anthropic',
      changed: true,
      clearedPrimary: false,
      clearedFallback: false,
    });
    expect(roleChangeNote(result, 'DeepSeek')).toBeNull();
  });

  it('clears the fallback when that provider is promoted to primary', () => {
    const result = assignAiRole(routes('openai', 'deepseek'), 'deepseek', 'primary');
    expect(result.primary_provider_id).toBe('deepseek');
    expect(result.fallback_provider_id).toBeNull();
    expect(result.clearedFallback).toBe(true);
    expect(result.clearedPrimary).toBe(false);
    expect(roleChangeNote(result, 'DeepSeek')).toContain('резервный маршрут снят');
  });

  it('clears the primary when that provider is demoted to fallback', () => {
    const result = assignAiRole(routes('openai', 'anthropic'), 'openai', 'fallback');
    expect(result.primary_provider_id).toBeNull();
    expect(result.fallback_provider_id).toBe('openai');
    expect(result.clearedPrimary).toBe(true);
    expect(roleChangeNote(result, 'OpenAI')).toContain('основной маршрут снят');
  });

  it('replaces a different fallback and keeps the primary', () => {
    const result = assignAiRole(routes('openai', 'anthropic'), 'deepseek', 'fallback');
    expect(result).toMatchObject({
      primary_provider_id: 'openai',
      fallback_provider_id: 'deepseek',
      changed: true,
      clearedPrimary: false,
      clearedFallback: false,
    });
  });

  it('is a no-op when the provider already holds the requested role', () => {
    const result = assignAiRole(routes('openai', 'anthropic'), 'openai', 'primary');
    expect(result.changed).toBe(false);
    expect(result.primary_provider_id).toBe('openai');
    expect(result.fallback_provider_id).toBe('anthropic');
    expect(roleChangeNote(result, 'OpenAI')).toBeNull();
  });

  it('heals a cached payload that lists the same id in both roles', () => {
    const result = assignAiRole(routes('openai', 'openai'), 'deepseek', 'fallback');
    expect(result.primary_provider_id).toBe('openai');
    expect(result.fallback_provider_id).toBe('deepseek');
  });
});

describe('clearing routes', () => {
  it('removes one provider from its slot without touching the other slot', () => {
    const result = clearAiRole(routes('openai', 'anthropic'), 'openai');
    expect(result).toMatchObject({
      primary_provider_id: null,
      fallback_provider_id: 'anthropic',
      changed: true,
      clearedPrimary: true,
    });
  });

  it('clears all route assignments', () => {
    const result = clearAllAiRoutes(routes('openai', 'anthropic'));
    expect(result).toMatchObject({
      primary_provider_id: null,
      fallback_provider_id: null,
      changed: true,
      clearedPrimary: true,
      clearedFallback: true,
    });
    expect(clearAllAiRoutes(routes(null, null)).changed).toBe(false);
  });
});

describe('parseOptionalCost', () => {
  it('treats an empty value as not specified', () => {
    expect(parseOptionalCost('  ')).toEqual({ value: null, error: null });
  });

  it('accepts numbers and comma decimals', () => {
    expect(parseOptionalCost('0.15')).toEqual({ value: 0.15, error: null });
    expect(parseOptionalCost('2,5')).toEqual({ value: 2.5, error: null });
    expect(parseOptionalCost('0')).toEqual({ value: 0, error: null });
  });

  it('rejects negative, non-numeric and too large values', () => {
    expect(parseOptionalCost('-1').error).not.toBeNull();
    expect(parseOptionalCost('abc').error).not.toBeNull();
    expect(parseOptionalCost('100001').error).not.toBeNull();
  });
});

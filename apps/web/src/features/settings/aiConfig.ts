import type { QueryClient } from '@tanstack/react-query';
import type {
  AiProviderProtocol,
  AiProviderRole,
  AiProviderTemplate,
  AiRoutesPayload,
} from '../../lib/types';

export const AI_PROTOCOL_OPTIONS: Array<{ value: AiProviderProtocol; label: string }> = [
  { value: 'openai_compatible', label: 'OpenAI-compatible · /chat/completions' },
  { value: 'anthropic', label: 'Anthropic Messages API · /messages' },
];

export interface AiTemplateDraft {
  name: string;
  base_url: string;
  model: string;
  protocol: AiProviderProtocol;
  location: 'external' | 'local';
}

/** Values prefilled in the add-provider wizard when a template is selected. */
export function templateDraft(template: AiProviderTemplate): AiTemplateDraft {
  return {
    name: template.label,
    base_url: template.base_url,
    model: template.default_model,
    protocol: template.protocol,
    location: template.is_local ? 'local' : 'external',
  };
}

export interface AiRouteChangeResult extends AiRoutesPayload {
  changed: boolean;
  clearedPrimary: boolean;
  clearedFallback: boolean;
}

function normalizeRoutes(current: AiRoutesPayload): AiRoutesPayload {
  const primary = current.primary_provider_id || null;
  let fallback = current.fallback_provider_id || null;
  // The backend rejects the same provider in both roles. Normalize defensively
  // so an inconsistent cached payload cannot be sent back verbatim.
  if (primary && fallback === primary) fallback = null;
  return { primary_provider_id: primary, fallback_provider_id: fallback };
}

function resultFrom(
  before: AiRoutesPayload,
  after: AiRoutesPayload,
  assignedProviderId?: string,
): AiRouteChangeResult {
  return {
    ...after,
    changed:
      before.primary_provider_id !== after.primary_provider_id ||
      before.fallback_provider_id !== after.fallback_provider_id,
    clearedPrimary:
      assignedProviderId !== undefined
        ? before.primary_provider_id === assignedProviderId && after.primary_provider_id === null
        : before.primary_provider_id !== null && after.primary_provider_id === null,
    clearedFallback:
      assignedProviderId !== undefined
        ? before.fallback_provider_id === assignedProviderId && after.fallback_provider_id === null
        : before.fallback_provider_id !== null && after.fallback_provider_id === null,
  };
}

/**
 * Computes the complete next route pair for assigning a provider to a role.
 * Old incumbents simply become saved providers. Assigning a provider to the
 * opposite role clears its previous role, so one id never fills both slots.
 */
export function assignAiRole(
  current: AiRoutesPayload,
  providerId: string,
  role: 'primary' | 'fallback',
): AiRouteChangeResult {
  const before = normalizeRoutes(current);
  const next = { ...before };
  if (role === 'primary') {
    next.primary_provider_id = providerId;
    if (next.fallback_provider_id === providerId) next.fallback_provider_id = null;
  } else {
    next.fallback_provider_id = providerId;
    if (next.primary_provider_id === providerId) next.primary_provider_id = null;
  }
  return resultFrom(before, next, providerId);
}

/** Removes one provider from whichever route slot it occupies; others are preserved. */
export function clearAiRole(current: AiRoutesPayload, providerId: string): AiRouteChangeResult {
  const before = normalizeRoutes(current);
  const next: AiRoutesPayload = {
    primary_provider_id: before.primary_provider_id === providerId ? null : before.primary_provider_id,
    fallback_provider_id: before.fallback_provider_id === providerId ? null : before.fallback_provider_id,
  };
  return resultFrom(before, next, providerId);
}

/** Removes both database route assignments without deleting saved providers. */
export function clearAllAiRoutes(current: AiRoutesPayload): AiRouteChangeResult {
  const before = normalizeRoutes(current);
  return resultFrom(before, { primary_provider_id: null, fallback_provider_id: null });
}

/** Human explanation when assigning a role had to clear the opposite slot. */
export function roleChangeNote(result: AiRouteChangeResult, providerName: string): string | null {
  if (result.clearedFallback) {
    return `«${providerName}» был резервным и стал основным — резервный маршрут снят, чтобы один провайдер не занимал две роли.`;
  }
  if (result.clearedPrimary) {
    return `«${providerName}» был основным и стал резервным — основной маршрут снят. Назначьте нового основного провайдера.`;
  }
  return null;
}

export interface ParsedCost {
  value: number | null;
  error: string | null;
}

/** Empty cost means "not specified"; comma decimals are accepted for convenience. */
export function parseOptionalCost(raw: string): ParsedCost {
  const cleaned = raw.trim().replace(',', '.');
  if (!cleaned) return { value: null, error: null };
  const value = Number(cleaned);
  if (!Number.isFinite(value) || value < 0 || value > 100_000) {
    return { value: null, error: 'Введите число от 0 до 100 000 или оставьте поле пустым.' };
  }
  return { value, error: null };
}

export function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

export function protocolOptionsWithTemplate(
  template: AiProviderTemplate | null | undefined,
): Array<{ value: string; label: string }> {
  const options: Array<{ value: string; label: string }> = [...AI_PROTOCOL_OPTIONS];
  if (template && template.protocol && !options.some((option) => option.value === template.protocol)) {
    options.push({ value: template.protocol, label: template.protocol_label || template.protocol });
  }
  return options;
}

/** Invalidates global provider caches and workspace-scoped AI status consumers. */
export function invalidateAiQueries(queryClient: QueryClient, workspaceId: string | null): void {
  const keys: Array<readonly unknown[]> = [['ai-settings'], ['models'], ['me']];
  if (workspaceId) {
    keys.push(['dashboard', workspaceId], ['threads', workspaceId], ['usage', workspaceId]);
  }
  void Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
}

export function roleLabel(role: AiProviderRole): string {
  if (role === 'primary') return 'Основной';
  if (role === 'fallback') return 'Резервный';
  return 'Пока не использовать';
}

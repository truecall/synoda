export interface PageMeta {
  title: string;
  section: string;
}

const PAGES: Record<string, PageMeta> = {
  '/': { title: 'Главная', section: 'Обзор' },
  '/inbox': { title: 'Входящие', section: 'Поток' },
  '/calendar': { title: 'Календарь', section: 'Ритм недели' },
  '/tasks': { title: 'Задачи', section: 'Ритм недели' },
  '/assistant': { title: 'Ассистент', section: 'Интеллект' },
  '/approvals': { title: 'Согласования', section: 'Интеллект' },
  '/observations': { title: 'Наблюдения', section: 'Интеллект' },
  '/memory': { title: 'Память', section: 'Интеллект' },
  '/integrations': { title: 'Интеграции', section: 'Система' },
  '/settings': { title: 'Настройки', section: 'Система' },
};

export function pageMeta(pathname: string): PageMeta {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PAGES[normalized] ?? { title: 'Страница не найдена', section: 'SYNODA' };
}

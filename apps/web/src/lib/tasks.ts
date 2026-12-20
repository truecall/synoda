import { localDayKey } from './dates';
import type { Priority, Task } from './types';

export type TaskGroupKey = 'overdue' | 'today' | 'soon' | 'later' | 'no_due';

export interface TaskGroup {
  key: TaskGroupKey;
  label: string;
  hint: string;
  items: Task[];
}

const PRIORITY_WEIGHT: Record<Priority, number> = { critical: 0, high: 1, normal: 2, low: 3 };

export function compareTasks(a: Task, b: Task): number {
  const aDue = a.due_at ? new Date(a.due_at).getTime() : Number.POSITIVE_INFINITY;
  const bDue = b.due_at ? new Date(b.due_at).getTime() : Number.POSITIVE_INFINITY;
  if (aDue !== bDue) return aDue - bDue;
  const weight = (PRIORITY_WEIGHT[a.priority] ?? 9) - (PRIORITY_WEIGHT[b.priority] ?? 9);
  if (weight !== 0) return weight;
  return a.title.localeCompare(b.title, 'ru');
}

/**
 * Groups open tasks by their due date relative to the user's local day:
 * Просрочено / Сегодня / Скоро (7 дней) / Позже / Без срока.
 */
export function groupOpenTasks(tasks: Task[], timeZone: string, now: Date = new Date()): TaskGroup[] {
  const groups: Record<TaskGroupKey, Task[]> = {
    overdue: [],
    today: [],
    soon: [],
    later: [],
    no_due: [],
  };
  const nowMs = now.getTime();
  const todayKey = localDayKey(now, timeZone);
  const sevenDaysLater = nowMs + 7 * 86_400_000;

  for (const task of tasks) {
    if (task.status === 'done') continue;
    if (!task.due_at) {
      groups.no_due.push(task);
      continue;
    }
    const dueMs = new Date(task.due_at).getTime();
    if (Number.isNaN(dueMs)) {
      groups.no_due.push(task);
      continue;
    }
    if (task.overdue || dueMs < nowMs) {
      groups.overdue.push(task);
    } else if (localDayKey(dueMs, timeZone) === todayKey) {
      groups.today.push(task);
    } else if (dueMs <= sevenDaysLater) {
      groups.soon.push(task);
    } else {
      groups.later.push(task);
    }
  }

  for (const key of Object.keys(groups) as TaskGroupKey[]) {
    groups[key].sort(compareTasks);
  }

  return [
    { key: 'overdue', label: 'Просрочено', hint: 'Срок уже прошёл', items: groups.overdue },
    { key: 'today', label: 'Сегодня', hint: 'Срок сегодня', items: groups.today },
    { key: 'soon', label: 'Скоро', hint: 'В ближайшие 7 дней', items: groups.soon },
    { key: 'later', label: 'Позже', hint: 'После ближайшей недели', items: groups.later },
    { key: 'no_due', label: 'Без срока', hint: 'Можно выбрать момент', items: groups.no_due },
  ];
}

export function doneTasks(tasks: Task[]): Task[] {
  return tasks
    .filter((task) => task.status === 'done')
    .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
}

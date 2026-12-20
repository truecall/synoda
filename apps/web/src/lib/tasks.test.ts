import { describe, expect, it } from 'vitest';
import { doneTasks, groupOpenTasks } from './tasks';
import type { Task } from './types';

function makeTask(id: string, dueAt: string | null, extra: Partial<Task> = {}): Task {
  return {
    id,
    workspace_id: 'workspace',
    source_account_id: null,
    source_name: 'SYNODA',
    source_type: 'local',
    external_id: null,
    is_local: true,
    title: `Задача ${id}`,
    description: '',
    status: 'todo',
    due_at: dueAt,
    owner_name: null,
    origin_url: null,
    priority: 'normal',
    overdue: false,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...extra,
  };
}

const NOW = new Date('2026-12-20T12:00:00.000Z');

describe('groupOpenTasks', () => {
  it('puts open tasks into overdue / today / soon / later / no due', () => {
    const tasks = [
      makeTask('overdue', '2026-12-20T11:00:00.000Z'),
      makeTask('today', '2026-12-20T18:00:00.000Z'),
      makeTask('soon', '2026-12-23T10:00:00.000Z'),
      makeTask('later', '2027-01-05T10:00:00.000Z'),
      makeTask('none', null),
      makeTask('done', '2026-12-19T10:00:00.000Z', { status: 'done' }),
    ];

    const groups = groupOpenTasks(tasks, 'UTC', NOW);
    expect(groups.map((group) => group.label)).toEqual([
      'Просрочено',
      'Сегодня',
      'Скоро',
      'Позже',
      'Без срока',
    ]);
    expect(groups.map((group) => group.items.map((task) => task.id))).toEqual([
      ['overdue'],
      ['today'],
      ['soon'],
      ['later'],
      ['none'],
    ]);
    // Completed tasks never leak into open-task groups.
    expect(groups.flatMap((group) => group.items).some((task) => task.id === 'done')).toBe(false);
  });

  it('sorts tasks by due date, then priority, inside a group', () => {
    const tasks = [
      makeTask('later-normal', '2026-12-25T15:00:00.000Z', { priority: 'normal' }),
      makeTask('sooner-low', '2026-12-22T12:00:00.000Z', { priority: 'low' }),
      makeTask('sooner-critical', '2026-12-22T12:00:00.000Z', { priority: 'critical' }),
    ];
    const soon = groupOpenTasks(tasks, 'UTC', NOW).find((group) => group.key === 'soon');
    expect(soon?.items.map((task) => task.id)).toEqual([
      'sooner-critical',
      'sooner-low',
      'later-normal',
    ]);
  });

  it('uses the user timezone to decide what "today" means', () => {
    // 10:00 UTC on Dec 21 is 15:00 in Yekaterinburg (UTC+5) — still "today" locally,
    // while in UTC it would already be tomorrow.
    const now = new Date('2026-12-20T20:00:00.000Z');
    const tasks = [makeTask('local-today', '2026-12-21T10:00:00.000Z')];
    const localGroups = groupOpenTasks(tasks, 'Asia/Yekaterinburg', now);
    const utcGroups = groupOpenTasks(tasks, 'UTC', now);
    expect(localGroups.find((group) => group.key === 'today')?.items.map((task) => task.id)).toEqual([
      'local-today',
    ]);
    expect(utcGroups.find((group) => group.key === 'today')?.items).toEqual([]);
    expect(utcGroups.find((group) => group.key === 'soon')?.items.map((task) => task.id)).toEqual([
      'local-today',
    ]);
  });
});

describe('doneTasks', () => {
  it('returns only completed tasks, newest update first', () => {
    const tasks = [
      makeTask('open', null),
      makeTask('old-done', null, { status: 'done', updated_at: '2026-12-10T10:00:00.000Z' }),
      makeTask('new-done', null, { status: 'done', updated_at: '2026-12-18T10:00:00.000Z' }),
    ];
    expect(doneTasks(tasks).map((task) => task.id)).toEqual(['new-done', 'old-done']);
  });
});

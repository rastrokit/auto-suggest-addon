import type { CoreTask, TimeEntryRecordDTO } from '@rastrokit/sdk'
import { describe, expect, it } from 'vitest'

import {
  detectRecurringHabits,
  extractFrequentHistoryTaskIds,
  isExpectedWorkday,
} from './habit-detector'

function makeTask(taskId: string, title: string): CoreTask {
  return {
    workspaceId: 'ws-1',
    connectionInstanceId: 'conn-1',
    dataSourceId: 'redmine',
    taskId,
    title,
    status: { id: '1', name: 'In Progress' },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
  }
}

function makeEntry(
  id: string,
  taskId: string,
  date: string,
  status: 'finished' | 'suggestion' = 'finished',
  activityId?: string,
): TimeEntryRecordDTO {
  return {
    id,
    taskId,
    activityId,
    timeSpentSeconds: 600,
    status,
    source: 'manual',
    startDate: `${date}T12:00:00.000Z`,
    endDate: `${date}T12:10:00.000Z`,
    createdAt: `${date}T12:10:00.000Z`,
    updatedAt: `${date}T12:10:00.000Z`,
  } as unknown as TimeEntryRecordDTO
}

describe('detectRecurringHabits', () => {
  const tasks = [
    makeTask('100', 'Alinhamento recorrente'),
    makeTask('200', 'Revisao semanal de quarta'),
    makeTask('300', 'Sugestao ignorada'),
    makeTask('400', 'Tarefa pontual'),
  ]

  it('detects daily and weekday habits only from non-suggestion entries', () => {
    const history: TimeEntryRecordDTO[] = [
      makeEntry('1', '100', '2026-12-11', 'finished', 'act-meeting'),
      makeEntry('2', '100', '2026-12-14', 'finished', 'act-meeting'),
      makeEntry('3', '100', '2026-12-15', 'finished', 'act-meeting'),
      makeEntry('4', '100', '2026-12-16', 'finished', 'act-meeting'),
      makeEntry('7', '400', '2026-12-15', 'finished'),
      makeEntry('8', '300', '2026-12-11', 'suggestion'),
      makeEntry('9', '300', '2026-12-14', 'suggestion'),
      makeEntry('10', '300', '2026-12-15', 'suggestion'),
      makeEntry('11', '300', '2026-12-16', 'suggestion'),
    ]

    const habits = detectRecurringHabits('2026-12-17', history, tasks)
    const habitIds = habits.map((h) => h.task.taskId)

    expect(habitIds).toContain('100')
    expect(habitIds).not.toContain('300')
    expect(habitIds).not.toContain('400')

    const daily = habits.find((h) => h.task.taskId === '100')
    expect(daily?.reason).toBe('daily_habit')
    expect(daily?.activityId).toBe('act-meeting')
  })

  it('evaluates isExpectedWorkday, extractFrequentHistoryTaskIds, weekly habits, and edge guards', () => {
    expect(detectRecurringHabits('2026-12-17', [], tasks)).toEqual([])
    expect(detectRecurringHabits('2026-12-17', [makeEntry('1', '100', '2026-12-16')], [])).toEqual([])

    expect(isExpectedWorkday('2026-12-19', [])).toBe(false)
    expect(isExpectedWorkday('2026-12-17', [])).toBe(true)

    const saturdayEntries: TimeEntryRecordDTO[] = [
      makeEntry('s0', '100', '2026-12-12', 'suggestion'),
      makeEntry('s1', '100', '2026-12-12', 'finished'),
    ]
    expect(isExpectedWorkday('2026-12-19', saturdayEntries)).toBe(true)

    const invalidDateEntry = {
      id: 'inv',
      taskId: '',
      status: 'finished',
      createdAt: 'bad',
    } as unknown as TimeEntryRecordDTO

    const weeklyHistory: TimeEntryRecordDTO[] = [
      invalidDateEntry,
      { id: 'sugg', taskId: '100', status: 'suggestion', startDate: '2026-12-03T10:00:00.000Z' } as unknown as TimeEntryRecordDTO,
      { id: 'notask', taskId: '', status: 'finished', createdAt: '2026-12-01T10:00:00.000Z' } as unknown as TimeEntryRecordDTO,
      makeEntry('w1', '200', '2026-12-03', 'finished', 'act-a'),
      makeEntry('w2', '200', '2026-12-10', 'finished', 'act-b'),
      makeEntry('w3', '200', '2026-12-10', 'finished', 'act-b'),
      makeEntry('w4', '999', '2026-12-04', 'finished'),
      makeEntry('w5', '100', '2026-12-14', 'finished'),
      makeEntry('w6', '100', '2026-12-15', 'finished'),
      makeEntry('w7', '100', '2026-12-16', 'finished'),
    ]

    expect(extractFrequentHistoryTaskIds(weeklyHistory, '2026-12-17')).toEqual([
      '200',
      '100',
    ])

    const habits = detectRecurringHabits('2026-12-17', weeklyHistory, tasks)
    const weekly = habits.find((h) => h.task.taskId === '200')
    expect(weekly?.reason).toBe('weekly_habit')
    expect(weekly?.activityId).toBe('act-b')

    const insufficientDays = detectRecurringHabits(
      '2026-12-17',
      [makeEntry('d1', '100', '2026-12-16')],
      tasks,
    )
    expect(insufficientDays).toEqual([])
  })
})

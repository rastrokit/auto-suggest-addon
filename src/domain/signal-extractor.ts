import type { AddonObserverTimelineItem, AddonSettingScalarValue } from '@rastrokit/sdk'

import { stripDurationAnnotations } from './noise-filter'
import type { TimelineSignalEvent } from './types'

const HASH_ISSUE_PATTERN = /(?:^|[^\w])#(\d{3,10})\b/g
const KEY_ISSUE_PATTERN = /\b([A-Z][A-Z0-9]{1,9}-\d{1,8})\b/g

function pushUnique(target: string[], value: string): void {
  const trimmed = value.trim()

  if (!target.includes(trimmed)) {
    target.push(trimmed)
  }
}

function extractIdsFromText(text: string, target: string[]): void {
  HASH_ISSUE_PATTERN.lastIndex = 0
  let hashMatch = HASH_ISSUE_PATTERN.exec(text)

  while (hashMatch !== null) {
    if (hashMatch[1] !== undefined) {
      pushUnique(target, hashMatch[1])
    }

    hashMatch = HASH_ISSUE_PATTERN.exec(text)
  }

  KEY_ISSUE_PATTERN.lastIndex = 0
  let keyMatch = KEY_ISSUE_PATTERN.exec(text)

  while (keyMatch !== null) {
    if (keyMatch[1] !== undefined) {
      pushUnique(target, keyMatch[1])
    }

    keyMatch = KEY_ISSUE_PATTERN.exec(text)
  }
}

function readStringMetadata(
  metadata: Readonly<Record<string, AddonSettingScalarValue>> | undefined,
  key: string,
): string {
  if (metadata === undefined) {
    return ''
  }

  const raw = metadata[key]

  if (typeof raw === 'string') {
    return raw.trim()
  }

  if (typeof raw === 'number') {
    return String(raw)
  }

  return ''
}

export function extractTimelineSignal(
  addonId: string,
  addonName: string,
  item: AddonObserverTimelineItem,
): TimelineSignalEvent | null {
  const startedAtMs = Date.parse(item.startedAt)
  const endedAtMs = Date.parse(item.endedAt)

  if (Number.isNaN(startedAtMs) || Number.isNaN(endedAtMs)) {
    return null
  }

  if (endedAtMs < startedAtMs) {
    return null
  }

  const subtitle = item.subtitle !== undefined ? item.subtitle.trim() : ''
  const groupId = item.eventGroup !== undefined ? item.eventGroup.id.trim() : ''
  const groupLabel = item.eventGroup !== undefined ? item.eventGroup.label.trim() : ''

  const explicitTaskIds: string[] = []
  extractIdsFromText(item.title, explicitTaskIds)
  extractIdsFromText(subtitle, explicitTaskIds)

  const metadataTaskId = readStringMetadata(item.metadata, 'taskId')
  const metadataIssueId = readStringMetadata(item.metadata, 'issueId')
  const metadataCorrelationKey = readStringMetadata(item.metadata, 'correlationKey')

  if (metadataTaskId.length > 0) {
    pushUnique(explicitTaskIds, metadataTaskId)
  }

  if (metadataIssueId.length > 0) {
    pushUnique(explicitTaskIds, metadataIssueId)
  }

  if (metadataCorrelationKey.length > 0) {
    extractIdsFromText(metadataCorrelationKey, explicitTaskIds)
  }

  const contextKeys: string[] = [`addon:${addonId}`]

  if (groupId.length > 0) {
    pushUnique(contextKeys, `group:${groupId}`)
  }

  const repository = readStringMetadata(item.metadata, 'repository')

  if (repository.length > 0) {
    pushUnique(contextKeys, `repo:${repository.toLowerCase()}`)
  }

  const branch = readStringMetadata(item.metadata, 'branch')

  if (branch.length > 0) {
    extractIdsFromText(branch, explicitTaskIds)
    pushUnique(contextKeys, `branch:${branch.toLowerCase()}`)
  }

  const project = readStringMetadata(item.metadata, 'project')

  if (project.length > 0) {
    pushUnique(contextKeys, `project:${project.toLowerCase()}`)
  }

  const cleanSubtitle = stripDurationAnnotations(subtitle)
  const textParts = [item.title.trim(), cleanSubtitle, groupLabel, repository, branch, project].filter(
    (part) => part.length > 0,
  )

  return {
    itemId: item.itemId,
    addonId,
    addonName,
    title: item.title.trim(),
    subtitle,
    groupId,
    groupLabel,
    startedAtMs,
    endedAtMs,
    durationSeconds: Math.max(0, Math.round((endedAtMs - startedAtMs) / 1000)),
    explicitTaskIds,
    contextKeys,
    searchText: textParts.join(' '),
  }
}

import type { AcceptanceItem, TroubleshootingItem } from './lab'

export interface RolloutMission {
  chapterId: string
  outcome: string
  prerequisites: string[]
  buildState: string
}

export interface RolloutRecap {
  gainedCapability: string
  unresolvedBoundary: string
  nextChapterId: string
  nextTitle: string
}

export interface RolloutEntry {
  mission: RolloutMission
  acceptance: AcceptanceItem[]
  troubleshooting: TroubleshootingItem[]
  recap: RolloutRecap
}

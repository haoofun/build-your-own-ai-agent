export type EvidenceProvenance = 'expected' | 'simulated' | 'observed'

export interface DiffLine {
  type: 'added' | 'removed' | 'context'
  text: string
}

export interface LabStep {
  id: string
  file: string
  anchor: string
  title: string
  why: string
  sourceRef: string
  evidenceRef?: string
  diff: DiffLine[]
}

export interface SourceArtifact {
  id: string
  path: string
  language: string
  content: string
  stage: string
}

export interface RunData {
  id: string
  command: string
  provenance: EvidenceProvenance
  expectedOutput?: string
  observedOutput?: string
  environment?: string
  executedAt?: string
  note?: string
}

export interface AcceptanceItem {
  id: string
  statement: string
  kind: 'behavior' | 'reflection'
  evidenceRef?: string
  successCriteria?: string
}

export interface TroubleshootingItem {
  id: string
  symptom: string
  cause: string
  check: string
  fix: string
  stepRef?: string
}

import type { TranscriptSegment } from './transcriptionModel'

const SAFE_FILLER_PATTERN = '(?:嗯+|呃+|额+|唔+)'
const COMMA_PATTERN = '[，,、…]+'

export function cleanTranscriptFillers(segments: TranscriptSegment[]): { segments: TranscriptSegment[]; removedCount: number } {
  const fillerOnly = new RegExp(`^(?:\\s|[，,、。.!！?？；;：:\u2026]|${SAFE_FILLER_PATTERN})+$`)
  const atStart = new RegExp(`^\\s*${SAFE_FILLER_PATTERN}\\s*${COMMA_PATTERN}\\s*`, 'g')
  const afterPunctuation = new RegExp(`([，,、。.!！?？；;：:\u2026])\\s*${SAFE_FILLER_PATTERN}\\s*${COMMA_PATTERN}\\s*`, 'g')
  let removedCount = 0

  const cleaned = segments.flatMap((segment) => {
    if (segment.text.trim() && fillerOnly.test(segment.text.trim())) {
      removedCount += 1
      return []
    }

    let nextText = segment.text.replace(atStart, () => {
      removedCount += 1
      return ''
    })
    nextText = nextText.replace(afterPunctuation, (_, punctuation: string) => {
      removedCount += 1
      return punctuation
    })
    return [{ ...segment, text: nextText }]
  })

  return {
    segments: cleaned.map((segment, ordinal) => ({ ...segment, ordinal })),
    removedCount,
  }
}

export function displaySpeakerLabel(speaker: string | null): string {
  if (!speaker) return '未标记说话人'
  const match = /^SPEAKER_(\d+)$/.exec(speaker)
  if (!match) return speaker
  const index = Number(match[1])
  return index >= 0 && index < 26 ? `说话人 ${String.fromCharCode(65 + index)}` : speaker
}

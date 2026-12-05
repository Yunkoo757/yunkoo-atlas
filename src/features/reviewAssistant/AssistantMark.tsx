export type AssistantPhase = 'idle' | 'thinking' | 'answered'

export function AssistantMark({ phase = 'idle' }: { phase?: AssistantPhase }) {
  return <span aria-hidden="true" className="assistant-mark" data-phase={phase}>
    <span className="assistant-mark-face">
      <span className="assistant-mark-eyes"><i /><i /></span>
      <i className="assistant-mark-smile" />
    </span>
    <i className="assistant-mark-glint" />
  </span>
}

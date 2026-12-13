import { useRef, useState } from 'react'

import {
  profileUpdateFrom,
  type ProfessionalMaterialProfile,
  type ProfessionalMaterialProfileUpdate,
} from './professionalMaterialsModel'

type Edits = Partial<ProfessionalMaterialProfileUpdate>

// Only fields owned by this form survive an archive refresh. A clean policy
// field must always come from the latest persisted profile, not an old draft.
function differences(values: Edits, baseline: ProfessionalMaterialProfileUpdate): Edits {
  return Object.fromEntries(Object.entries(values).filter(([field, value]) => {
    const previous = baseline[field as keyof ProfessionalMaterialProfileUpdate]
    if (Array.isArray(value) && Array.isArray(previous)) {
      return value.length !== previous.length || value.some((item, index) => item !== previous[index])
    }
    return value !== previous
  }))
}

export function useArchiveProfileDraft(profile: ProfessionalMaterialProfile | null) {
  const [edits, setEdits] = useState<Edits>({})
  const revision = useRef(0)
  const saving = useRef(false)
  const persisted = profile && profileUpdateFrom(profile)
  const draft = persisted && { ...persisted, ...edits }

  function edit(next: ProfessionalMaterialProfileUpdate) {
    if (!draft || !persisted) return
    revision.current += 1
    // Reverting to the old server value during a save is an explicit edit:
    // the submitted value may already differ from that old baseline.
    if (saving.current) {
      const changed = differences(next, draft)
      setEdits((current) => ({ ...current, ...changed }))
    } else {
      setEdits(differences(next, persisted))
    }
  }

  function beginSave() {
    if (!draft || saving.current) return null
    saving.current = true
    const submittedAt = revision.current
    return {
      acknowledge() {
        setEdits((current) => differences(current, draft))
        return submittedAt === revision.current
      },
      finish() { saving.current = false },
    }
  }

  return { draft, edit, beginSave }
}

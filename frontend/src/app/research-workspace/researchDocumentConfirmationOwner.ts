import { documentConfirmationTransport } from '../../api/m5ResearchDelivery'
import type { ResearchDocumentReadOwner } from './researchDocumentReadOwner'

type ConfirmationResponse = {
  transport: ReturnType<typeof documentConfirmationTransport>
  isRetired: () => boolean
}

export async function withDocumentConfirmationOwner(
  ownResponse: ResearchDocumentReadOwner,
  attempt: (response: ConfirmationResponse) => Promise<void>,
) {
  // Reuse the private session lease to retire only the response. The server
  // still owns the effect of an approval once its request has been dispatched.
  const lease = ownResponse('background', ({ signal, isRetired }) =>
    attempt({ transport: documentConfirmationTransport(signal), isRetired }),
  )
  try {
    await lease.result
  } catch (failure) {
    if (!lease.isRetired()) throw failure
  }
}

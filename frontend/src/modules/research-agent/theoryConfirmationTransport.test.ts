import { afterEach, describe, expect, it, vi } from 'vitest'
import { confirmPresentedTheoryPlan, readTheoryConfirmationCapability } from './researchAgentApi'

const shown={
  proposal_id:'5473d3e1-c23f-47ee-b1ae-c177653f21bb',
  proposal_hash:'sha256:'+'3'.repeat(64),
  source_run_id:'f6fded1b-a5fb-4dd7-b29c-55d593097d2e',
  source_turn_id:'f60a7517-1d3d-455a-ab41-6e0237b8bc1f',
  match_run_id:'e8a82efa-9bff-5010-a856-c6c6ef0385b3',
  match_snapshot_version:1,
  knowledge_release_id:'synthetic-release',
}
const command={conversationId:'scope/conversation',taskId:'scope/task',
  shown,idempotencyKey:'dcd5b6dd-1c62-4306-a61e-ebdffa777393'}
const established={receipt_id:'285a23bd-fd0a-579f-a71a-d20c9dabb0cb',
  confirmed_at:'2026-12-04T12:00:00Z',revoked_at:null}
const path='/api/agent/conversations/scope%2Fconversation/theory-plan-confirmation-receipts'
function json(value:unknown,status=200){
  return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}})
}
afterEach(()=>vi.unstubAllGlobals())
describe('server-declared theory confirmation',()=>{
  it.each([true,false])('preserves an explicit enabled=%s without deriving permission from display',async enabled=>{
    const fetch=vi.fn(async (_: RequestInfo|URL,_init:RequestInit)=>json({enabled}))
    vi.stubGlobal('fetch',fetch)
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).resolves.toBe(enabled)
    expect(fetch).toHaveBeenCalledTimes(1)
    const [url,init]=fetch.mock.calls[0]
    expect(new URL(String(url)).pathname).toBe(path+'/capability')
    expect(new URL(String(url)).searchParams.get('task_id')).toBe('scope/task')
    expect(init).toMatchObject({method:'GET',credentials:'include',cache:'no-store'})
  })

  it('does not interpret an old server 404 or malformed JSON as explicit legacy off',async ()=>{
    const fetch=vi.fn().mockResolvedValueOnce(json({},404)).mockResolvedValueOnce(json({enabled:'false'}))
    vi.stubGlobal('fetch',fetch)
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).rejects.toThrow()
    await expect(readTheoryConfirmationCapability(command.conversationId,command.taskId)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps exact shown provenance and the caller-owned key, for 201 and same-key 200',async ()=>{
    const fetch=vi.fn().mockResolvedValueOnce(json(established,201)).mockResolvedValueOnce(json(established))
    vi.stubGlobal('fetch',fetch)
    const expected={kind:'recorded',receiptId:established.receipt_id,confirmedAt:established.confirmed_at}
    await expect(confirmPresentedTheoryPlan(command)).resolves.toEqual(expected)
    await expect(confirmPresentedTheoryPlan(command)).resolves.toEqual(expected)
    expect(fetch).toHaveBeenCalledTimes(2)
    for(const [url, init] of fetch.mock.calls){
      expect(new URL(String(url)).pathname).toBe(path)
      expect(init).toMatchObject({method:'POST',credentials:'include'})
      expect(new Headers(init.headers).get('Idempotency-Key')).toBe(command.idempotencyKey)
      expect(JSON.parse(String(init.body))).toEqual({task_id:command.taskId,message:'确认',shown})
    }
  })

  it.each([404,409,422,503])('does not retry or fall back on rejected HTTP %i',async status=>{
    const fetch=vi.fn(async ()=>json({},status))
    vi.stubGlobal('fetch',fetch)
    await expect(confirmPresentedTheoryPlan(command)).resolves.toEqual({kind:'rejected',status})
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('does not consider a malformed or revoked outcome to be recorded',async ()=>{
    const fetch=vi.fn(async ()=>json({...established,revoked_at:'2026-12-04T13:00:00Z'}))
    vi.stubGlobal('fetch',fetch)
    await expect(confirmPresentedTheoryPlan(command)).rejects.toThrow()
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('won’t dispatch after its account/view owner cancels',async ()=>{
    const fetch=vi.fn()
    const controller=new AbortController()
    controller.abort()
    vi.stubGlobal('fetch',fetch)
    await expect(confirmPresentedTheoryPlan(command,controller.signal)).rejects.toMatchObject({name:'AbortError'})
    expect(fetch).not.toHaveBeenCalled()
  })
})
